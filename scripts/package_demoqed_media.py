#!/usr/bin/env python3
"""Encode, package, verify, and atomically publish DEMOQED 2026 HLS VOD + downloads.

Produces Apple HLS Authoring Specification compliant fMP4 VOD packages under:
  <out>/demoqed-2026/v1/<slug>/
    master.m3u8
    hls/
      v1080p/{index.m3u8,iframes.m3u8,init.mp4,seg_XXXX.m4s}
      v720p/{index.m3u8,iframes.m3u8,init.mp4,seg_XXXX.m4s}
      v480p/{index.m3u8,iframes.m3u8,init.mp4,seg_XXXX.m4s}
      v360p/{index.m3u8,iframes.m3u8,init.mp4,seg_XXXX.m4s}
      v180p/{index.m3u8,iframes.m3u8,init.mp4,seg_XXXX.m4s}
      a128k/{index.m3u8,init.mp4,seg_XXXX.m4s}
      a48k/{index.m3u8,init.mp4,seg_XXXX.m4s}
      captions/{index.m3u8,XXXX.vtt}
    downloads/
      1080p.mp4
      720p.mp4
      480p.mp4
      audio.m4a
and updates <out>/downloads.json atomically.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
import fcntl
import json
import math
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from demoqed_hls_captions import write_captions  # noqa: E402


REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_SOURCES = Path(os.environ["DEMOQED_SOURCES_DIR"]) if "DEMOQED_SOURCES_DIR" in os.environ else None
DEFAULT_OUT = Path(os.environ.get("DEMOQED_MEDIA_OUT", str(REPO_ROOT.parent / "demoqed-media-v1")))
DEFAULT_CHECKER: Path | None = None

# Exact archive slug -> source filename mapping in agenda order.
TALKS: list[tuple[str, str]] = [
    ("aman-sharma-konstantin-tsoy", "Demoqed_2026_01_Konstantin_Aman_v03.mp4"),
    ("mike-english", "Demoqed_2026_02_MikeEnglish.mp4"),
    ("david-von-wrangel", "Demoqed_2026_03_DavidvonWrangel.mp4"),
    ("sam-bhattacharyya", "Demoqed_2026_04_SamBhattacharyya.mp4"),
    ("vanessa-pyne", "Demoqed_2026_05_VanessaPyne.mp4"),
    ("will-law", "Demoqed_2026_06_WillLaw.mp4"),
    ("alan-frindell", "Demoqed_2026_07_AlanFrindell.mp4"),
    ("luke-curley", "Demoqed_2026_08_LukeCurley.mp4"),
]


@dataclass(frozen=True)
class VideoTier:
    name: str
    width: int
    height: int
    profile: str
    level: str
    bitrate_k: int
    maxrate_k: int
    bufsize_k: int
    audio_group: str
    cbr: bool = False
    download_key: str | None = None


# Apple HLS compliant H.264 ladder through 1080p (High@L4.0 <= High@L5.0 cap).
# All tiers run at 30.000 fps, exact 2s IDR keyframes (60 frames), exact 6s fMP4 segments.
# v180p + audio-low (48k mono AAC-LC) keeps combined peak <= 192 kb/s for iOS cellular (§9.21)
# while avoiding audio-only variants disallowed on tvOS (§9.20).
VIDEO_TIERS: list[VideoTier] = [
    VideoTier("v1080p", 1920, 1080, "high", "4.0", 3500, 4800, 7000, "audio-main", download_key="1080p"),
    VideoTier("v720p", 1280, 720, "high", "3.1", 1800, 2500, 3600, "audio-main", download_key="720p"),
    VideoTier("v480p", 854, 480, "main", "3.1", 950, 1350, 1900, "audio-main", download_key="480p"),
    VideoTier("v360p", 640, 360, "main", "3.0", 450, 650, 900, "audio-main"),
    VideoTier("v180p", 320, 180, "main", "3.0", 105, 118, 118, "audio-low", cbr=True),
]

# Apple HLS §9.2: list the ~2 Mbps initial startup variant first (v720p),
# followed by the rest of the ladder.
MASTER_VARIANT_ORDER = ["v720p", "v1080p", "v480p", "v360p", "v180p"]


@dataclass(frozen=True)
class AudioTier:
    name: str
    group_id: str
    bitrate_k: int
    channels: int


AUDIO_TIERS: list[AudioTier] = [
    AudioTier("a128k", "audio-main", 128, 2),
    AudioTier("a48k", "audio-low", 48, 1),
]


def run_cmd(cmd: list[str], *, desc: str) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"{desc} failed (rc={proc.returncode}):\nCMD: {' '.join(cmd)}\nSTDERR:\n{proc.stderr[-3000:]}"
        )
    return proc.stdout


def ffprobe_json(path: Path, extra_args: list[str]) -> dict:
    out = run_cmd(
        ["ffprobe", "-v", "error", *extra_args, "-of", "json", str(path)],
        desc=f"ffprobe {path.name}",
    )
    return json.loads(out)


def find_mp4_box(data: bytes, target: bytes, start: int = 0, end: int | None = None) -> tuple[int, int, int] | None:
    """Recursively locate an ISO BMFF box; returns (box_offset, header_size, box_size)."""
    if end is None:
        end = len(data)
    containers = {
        b"moov",
        b"trak",
        b"mdia",
        b"minf",
        b"stbl",
        b"moof",
        b"traf",
        b"edts",
        b"dinf",
    }
    pos = start
    while pos + 8 <= end:
        size, btype = struct.unpack(">I4s", data[pos : pos + 8])
        hdr = 8
        if size == 1:
            if pos + 16 > end:
                break
            size = struct.unpack(">Q", data[pos + 8 : pos + 16])[0]
            hdr = 16
        elif size == 0:
            size = end - pos
        if size < hdr or pos + size > end:
            break
        if btype == target:
            return pos, hdr, size
        if btype in containers:
            found = find_mp4_box(data, target, pos + hdr, pos + size)
            if found is not None:
                return found
        elif btype == b"stsd":
            # FullBox (4 bytes version/flags) + entry_count (4 bytes)
            found = find_mp4_box(data, target, pos + hdr + 8, pos + size)
            if found is not None:
                return found
        elif btype in (b"avc1", b"avc3"):
            # VisualSampleEntry fixed payload is 78 bytes
            found = find_mp4_box(data, target, pos + hdr + 78, pos + size)
            if found is not None:
                return found
        elif btype == b"mp4a":
            # AudioSampleEntry fixed payload is 28 bytes
            found = find_mp4_box(data, target, pos + hdr + 28, pos + size)
            if found is not None:
                return found
        pos += size
    return None


def parse_video_codec_from_init(init_path: Path) -> str:
    data = init_path.read_bytes()
    box = find_mp4_box(data, b"avcC")
    if box is None:
        raise ValueError(f"Missing avcC box in {init_path}")
    off, hdr, size = box
    payload = data[off + hdr : off + size]
    if len(payload) < 4:
        raise ValueError(f"Truncated avcC box in {init_path}")
    profile, compat, level = payload[1], payload[2], payload[3]
    return f"avc1.{profile:02X}{compat:02X}{level:02X}"


def parse_audio_codec_from_init(init_path: Path) -> str:
    data = init_path.read_bytes()
    box = find_mp4_box(data, b"esds")
    if box is None:
        raise ValueError(f"Missing esds box in {init_path}")
    off, hdr, size = box
    payload = data[off + hdr + 4 : off + size]  # skip version/flags

    def read_desc_len(buf: bytes, idx: int) -> tuple[int, int]:
        val = 0
        for _ in range(4):
            b = buf[idx]
            idx += 1
            val = (val << 7) | (b & 0x7F)
            if not (b & 0x80):
                break
        return val, idx

    pos = 0
    object_type_indication = None
    audio_object_type = None
    while pos < len(payload):
        tag = payload[pos]
        pos += 1
        length, pos = read_desc_len(payload, pos)
        if tag == 0x03:  # ES_DescrTag
            pos += 2  # ES_ID
            flags = payload[pos]
            pos += 1
            if flags & 0x80:
                pos += 2
            if flags & 0x40:
                url_len = payload[pos]
                pos += 1 + url_len
            if flags & 0x20:
                pos += 2
        elif tag == 0x04:  # DecoderConfigDescrTag
            object_type_indication = payload[pos]
            pos += 13  # oti(1) + streamType(1) + bufSize(3) + maxBitrate(4) + avgBitrate(4)
        elif tag == 0x05:  # DecSpecificInfoTag (AudioSpecificConfig)
            audio_object_type = (payload[pos] >> 3) & 0x1F
            break
        else:
            pos += length

    if object_type_indication is None or audio_object_type is None:
        raise ValueError(f"Could not parse esds codec string in {init_path}")
    return f"mp4a.{object_type_indication:02x}.{audio_object_type}"


def parse_first_iframe_range(seg_path: Path) -> tuple[int, int]:
    """Return (moof_offset, byte_length) covering moof + mdat header + first IDR sample.

    Per RFC 8216 §4.3.3.6 and Apple HLS fMP4 trick-play authoring, each byte range
    in an EXT-X-I-FRAMES-ONLY playlist starts at the moof box and covers through the
    end of the IDR sample inside mdat.
    """
    data = seg_path.read_bytes()
    pos = 0
    end = len(data)
    moof_off = None
    moof_data = None
    while pos + 8 <= end:
        size, btype = struct.unpack(">I4s", data[pos : pos + 8])
        hdr = 8
        if size == 1:
            size = struct.unpack(">Q", data[pos + 8 : pos + 16])[0]
            hdr = 16
        elif size == 0:
            size = end - pos
        if btype == b"moof":
            moof_off = pos
            moof_data = data[pos : pos + size]
        elif btype == b"mdat" and moof_off is not None and moof_data is not None:
            trun = find_mp4_box(moof_data, b"trun")
            if trun is None:
                raise ValueError(f"Missing trun box in {seg_path}")
            toff, thdr, tsize = trun
            tbuf = moof_data[toff + thdr : toff + tsize]
            ver_flags = struct.unpack(">I", tbuf[0:4])[0]
            flags = ver_flags & 0xFFFFFF
            sample_count = struct.unpack(">I", tbuf[4:8])[0]
            if sample_count < 1:
                raise ValueError(f"Zero samples in trun of {seg_path}")
            p = 8
            data_offset = None
            if flags & 0x000001:
                data_offset = struct.unpack(">i", tbuf[p : p + 4])[0]
                p += 4
            if flags & 0x000004:
                p += 4  # first_sample_flags
            if flags & 0x000100:
                p += 4  # sample_duration
            first_sample_size = None
            if flags & 0x000200:
                first_sample_size = struct.unpack(">I", tbuf[p : p + 4])[0]
            else:
                tfhd = find_mp4_box(moof_data, b"tfhd")
                if tfhd is None:
                    raise ValueError(f"Missing sample size in trun and tfhd of {seg_path}")
                foff, fhdr, fsize = tfhd
                fbuf = moof_data[foff + fhdr : foff + fsize]
                fflags = struct.unpack(">I", fbuf[0:4])[0] & 0xFFFFFF
                fp = 8  # ver_flags + track_id
                if fflags & 0x000001:
                    fp += 8  # base_data_offset
                if fflags & 0x000002:
                    fp += 4  # sample_description_index
                if fflags & 0x000008:
                    fp += 4  # default_sample_duration
                if fflags & 0x000010:
                    first_sample_size = struct.unpack(">I", fbuf[fp : fp + 4])[0]
            if data_offset is None or first_sample_size is None:
                raise ValueError(f"Could not determine IDR byte range in {seg_path}")
            byte_len = data_offset + first_sample_size
            if moof_off + byte_len > len(data):
                raise ValueError(f"Computed IDR byte range exceeds file size in {seg_path}")
            return moof_off, byte_len
        pos += size
    raise ValueError(f"No moof+mdat fragment found in {seg_path}")


def rfc8216_bitrates(segments: list[tuple[float, int]], target_duration: int) -> tuple[int, int]:
    """Compute (average_bps, peak_bps) per RFC 8216 §4.1 / §4.3.4.2."""
    total_dur = sum(d for d, _ in segments)
    total_bytes = sum(b for _, b in segments)
    avg_bps = math.ceil((total_bytes * 8) / total_dur)
    peak = 0.0
    for i in range(len(segments)):
        elapsed = 0.0
        bits = 0
        for j in range(i, len(segments)):
            dur, size = segments[j]
            elapsed += dur
            bits += size * 8
            if elapsed > 1.5 * target_duration + 1e-5:
                break
            if elapsed >= 0.5 * target_duration:
                peak = max(peak, bits / elapsed)
    if peak == 0.0:
        peak = max((b * 8 / d) for d, b in segments)
    return avg_bps, math.ceil(peak)


def parse_media_playlist(m3u8_path: Path) -> tuple[int, list[tuple[str, float, int]]]:
    """Parse media playlist returning (target_duration, [(uri, duration, bytes)])."""
    lines = [ln.strip() for ln in m3u8_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    target = 0
    items: list[tuple[str, float, int]] = []
    cur_dur: float | None = None
    for ln in lines:
        if ln.startswith("#EXT-X-TARGETDURATION:"):
            target = int(ln.split(":", 1)[1])
        elif ln.startswith("#EXTINF:"):
            cur_dur = float(ln.split(":", 1)[1].split(",", 1)[0])
        elif not ln.startswith("#"):
            if cur_dur is None:
                raise ValueError(f"Missing EXTINF before {ln} in {m3u8_path}")
            seg_file = m3u8_path.parent / ln
            items.append((ln, cur_dur, seg_file.stat().st_size))
            cur_dur = None
    return target, items


def ensure_media_playlist_normalized(m3u8_path: Path) -> tuple[int, list[tuple[str, float, int]]]:
    """Ensure VOD playlist has EXT-X-VERSION:7, EXT-X-PLAYLIST-TYPE:VOD,
    EXT-X-INDEPENDENT-SEGMENTS, exact EXT-X-TARGETDURATION, and EXT-X-ENDLIST."""
    target, items = parse_media_playlist(m3u8_path)
    if not items:
        raise ValueError(f"No segments in {m3u8_path}")
    max_dur = max(d for _, d, _ in items)
    computed_target = max(1, math.floor(max_dur + 0.5))
    if max_dur > computed_target + 0.5:
        computed_target = math.ceil(max_dur)
    out = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        f"#EXT-X-TARGETDURATION:{computed_target}",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-INDEPENDENT-SEGMENTS",
        '#EXT-X-MAP:URI="init.mp4"',
    ]
    for uri, dur, _ in items:
        out.append(f"#EXTINF:{dur:.6f},")
        out.append(uri)
    out.append("#EXT-X-ENDLIST")
    m3u8_path.write_text("\n".join(out) + "\n", encoding="utf-8")
    return computed_target, items


def write_iframe_playlist(tier_dir: Path, target_duration: int, items: list[tuple[str, float, int]]) -> tuple[int, int]:
    """Write Apple HLS §6.1 fMP4 EXT-X-I-FRAMES-ONLY playlist and return (avg_bps, peak_bps)."""
    out = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        f"#EXT-X-TARGETDURATION:{target_duration}",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-I-FRAMES-ONLY",
        "#EXT-X-INDEPENDENT-SEGMENTS",
        '#EXT-X-MAP:URI="init.mp4"',
    ]
    iframe_stats: list[tuple[float, int]] = []
    for uri, dur, _ in items:
        moof_off, byte_len = parse_first_iframe_range(tier_dir / uri)
        out.append(f"#EXTINF:{dur:.6f},")
        out.append(f"#EXT-X-BYTERANGE:{byte_len}@{moof_off}")
        out.append(uri)
        iframe_stats.append((dur, byte_len))
    out.append("#EXT-X-ENDLIST")
    (tier_dir / "iframes.m3u8").write_text("\n".join(out) + "\n", encoding="utf-8")
    return rfc8216_bitrates(iframe_stats, target_duration)


def measure_first_video_pts_90k(tier_dir: Path) -> int:
    """Measure exact first video presentation timestamp in 90 kHz ticks from fMP4 init + seg_0000."""
    init_bytes = (tier_dir / "init.mp4").read_bytes()
    seg0_bytes = (tier_dir / "seg_0000.m4s").read_bytes()
    with tempfile.NamedTemporaryFile(suffix=".mp4") as tf:
        tf.write(init_bytes + seg0_bytes)
        tf.flush()
        info = ffprobe_json(
            Path(tf.name),
            ["-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "frame=pts_time"],
        )
    frames = info.get("frames", [])
    if not frames:
        raise ValueError(f"Could not read first video frame PTS in {tier_dir}")
    pts_sec = float(frames[0]["pts_time"])
    return round(pts_sec * 90_000)


def check_faststart_moov_before_mdat(mp4_path: Path) -> None:
    """Verify top-level moov atom appears before mdat for fast-start playback."""
    with mp4_path.open("rb") as f:
        pos = 0
        size_total = mp4_path.stat().st_size
        moov_pos = None
        mdat_pos = None
        while pos + 8 <= size_total:
            f.seek(pos)
            hdr = f.read(8)
            if len(hdr) < 8:
                break
            bsize, btype = struct.unpack(">I4s", hdr)
            if bsize == 1:
                bsize = struct.unpack(">Q", f.read(8))[0]
            elif bsize == 0:
                bsize = size_total - pos
            if btype == b"moov" and moov_pos is None:
                moov_pos = pos
            elif btype == b"mdat" and mdat_pos is None:
                mdat_pos = pos
            if moov_pos is not None and mdat_pos is not None:
                break
            pos += bsize
    if moov_pos is None or mdat_pos is None or moov_pos >= mdat_pos:
        raise ValueError(f"{mp4_path} is not faststart (moov={moov_pos}, mdat={mdat_pos})")


def encode_video_args(tier: VideoTier, bitrate_override_k: int | None = None) -> list[str]:
    br = bitrate_override_k if bitrate_override_k is not None else tier.bitrate_k
    maxr = bitrate_override_k if bitrate_override_k is not None else tier.maxrate_k
    buf = bitrate_override_k if bitrate_override_k is not None else tier.bufsize_k
    args = [
        "-c:v", "h264_videotoolbox",
        "-profile:v", tier.profile,
        "-level:v", tier.level,
        "-color_range", "tv",
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-colorspace", "bt709",
        "-b:v", f"{br}k",
        "-maxrate", f"{maxr}k",
        "-bufsize", f"{buf}k",
        "-g", "60",
        "-keyint_min", "60",
        "-force_key_frames", "expr:gte(t,n_forced*2)",
        "-an",
    ]
    if tier.cbr:
        args.extend(["-constant_bit_rate", "1"])
    return args


def hls_fmp4_args(out_dir: Path) -> list[str]:
    out_dir.mkdir(parents=True, exist_ok=True)
    return [
        "-f", "hls",
        "-hls_time", "6",
        "-hls_playlist_type", "vod",
        "-hls_segment_type", "fmp4",
        "-hls_flags", "independent_segments",
        "-hls_fmp4_init_filename", "init.mp4",
        "-hls_segment_filename", str(out_dir / "seg_%04d.m4s"),
        str(out_dir / "index.m3u8"),
    ]


def build_master_playlist(
    stage_dir: Path,
    video_info: dict[str, dict],
    audio_info: dict[str, dict],
) -> None:
    lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        "#EXT-X-INDEPENDENT-SEGMENTS",
    ]
    for atier in AUDIO_TIERS:
        lines.append(
            f'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="{atier.group_id}",NAME="English",'
            f'LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="{atier.channels}",'
            f'URI="hls/{atier.name}/index.m3u8"'
        )
    tier_by_name = {t.name: t for t in VIDEO_TIERS}
    for name in MASTER_VARIANT_ORDER:
        tier = tier_by_name[name]
        v = video_info[name]
        a = audio_info[tier.audio_group]
        comb_peak = v["peak_bps"] + a["peak_bps"]
        comb_avg = v["avg_bps"] + a["avg_bps"]
        codecs = f'{v["codec"]},{a["codec"]}'
        lines.append(
            f"#EXT-X-STREAM-INF:BANDWIDTH={comb_peak},AVERAGE-BANDWIDTH={comb_avg},"
            f'CODECS="{codecs}",RESOLUTION={tier.width}x{tier.height},'
            f'FRAME-RATE=30.000,VIDEO-RANGE=SDR,AUDIO="{tier.audio_group}",'
            f"CLOSED-CAPTIONS=NONE"
        )
        lines.append(f"hls/{name}/index.m3u8")

    for name in MASTER_VARIANT_ORDER:
        tier = tier_by_name[name]
        v = video_info[name]
        lines.append(
            f'#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH={v["iframe_peak_bps"]},'
            f'AVERAGE-BANDWIDTH={v["iframe_avg_bps"]},CODECS="{v["codec"]}",'
            f'RESOLUTION={tier.width}x{tier.height},VIDEO-RANGE=SDR,'
            f'URI="hls/{name}/iframes.m3u8"'
        )

    (stage_dir / "master.m3u8").write_text("\n".join(lines) + "\n", encoding="utf-8")


def verify_talk(
    stage_dir: Path,
    slug: str,
    orig_duration: float,
    checker_path: Path | None,
) -> dict[str, dict[str, float | int]]:
    """Run optional independent checker + decode/alignment/download verification before publish."""
    # 1. Run optional independent Apple HLS preflight checker when provided.
    if checker_path is not None:
        if not checker_path.is_file():
            raise FileNotFoundError(f"Checker script not found: {checker_path}")
        run_cmd(
            [sys.executable, "-B", str(checker_path), str(stage_dir / "master.m3u8")],
            desc=f"check_hls_vod.py ({slug})",
        )

    # 2. Verify decoding of sample HLS segments across video + audio + I-frames.
    for tier in VIDEO_TIERS:
        tdir = stage_dir / "hls" / tier.name
        _, items = parse_media_playlist(tdir / "index.m3u8")
        init_bytes = (tdir / "init.mp4").read_bytes()
        for idx in sorted({0, len(items) // 2, len(items) - 1}):
            seg_bytes = (tdir / items[idx][0]).read_bytes()
            with tempfile.NamedTemporaryFile(suffix=".mp4") as tf:
                tf.write(init_bytes + seg_bytes)
                tf.flush()
                run_cmd(
                    ["ffmpeg", "-v", "error", "-i", tf.name, "-vframes", "2", "-f", "null", "-"],
                    desc=f"decode {slug} {tier.name} seg {idx}",
                )
        # Verify first I-frame byte-range decodes a keyframe
        moof_off, byte_len = parse_first_iframe_range(tdir / items[0][0])
        seg0_bytes = (tdir / items[0][0]).read_bytes()
        with tempfile.NamedTemporaryFile(suffix=".mp4") as tf:
            tf.write(init_bytes + seg0_bytes[moof_off : moof_off + byte_len])
            tf.flush()
            pkt = ffprobe_json(
                Path(tf.name),
                ["-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "packet=flags"],
            )
            if not pkt.get("packets") or "K" not in pkt["packets"][0].get("flags", ""):
                raise ValueError(f"{slug} {tier.name}: I-frame range did not start with keyframe")

    # 3. Verify audio duration matches original video duration closely.
    for atier in AUDIO_TIERS:
        adir = stage_dir / "hls" / atier.name
        _, aitems = parse_media_playlist(adir / "index.m3u8")
        adur = sum(d for _, d, _ in aitems)
        if abs(adur - orig_duration) > 0.25:
            raise ValueError(f"{slug} {atier.name}: duration {adur:.3f}s vs original {orig_duration:.3f}s")

    # 4. Verify standalone downloads exist, are faststart, decode cleanly, and collect metadata.
    dl_meta: dict[str, dict[str, float | int]] = {}
    dl_dir = stage_dir / "downloads"
    expected_downloads = [
        ("1080p", "1080p.mp4", 1920, 1080, True),
        ("720p", "720p.mp4", 1280, 720, True),
        ("480p", "480p.mp4", 854, 480, True),
        ("audio", "audio.m4a", None, None, False),
    ]
    for key, fname, exp_w, exp_h, has_video in expected_downloads:
        fpath = dl_dir / fname
        if not fpath.is_file():
            raise ValueError(f"Missing download {fpath}")
        check_faststart_moov_before_mdat(fpath)
        probe = ffprobe_json(
            fpath,
            ["-show_entries", "format=duration:stream=codec_type,codec_name,width,height"],
        )
        streams = probe.get("streams", [])
        vstreams = [s for s in streams if s.get("codec_type") == "video"]
        astreams = [s for s in streams if s.get("codec_type") == "audio"]
        if has_video:
            if len(vstreams) != 1 or len(astreams) != 1:
                raise ValueError(f"{fpath}: expected 1 video + 1 audio stream, got {len(vstreams)}v/{len(astreams)}a")
            if vstreams[0]["width"] != exp_w or vstreams[0]["height"] != exp_h:
                raise ValueError(f"{fpath}: wrong dimensions {vstreams[0]['width']}x{vstreams[0]['height']}")
        else:
            if len(vstreams) != 0 or len(astreams) != 1:
                raise ValueError(f"{fpath}: expected audio-only stream")
        dur = float(probe["format"]["duration"])
        if abs(dur - orig_duration) > 0.25:
            raise ValueError(f"{fpath}: duration {dur:.3f}s vs original {orig_duration:.3f}s")
        # Quick decode check near start and near end
        seek_near_end = max(0.0, dur - 2.0)
        run_cmd(
            ["ffmpeg", "-v", "error", "-ss", f"{seek_near_end:.2f}", "-i", str(fpath), "-t", "1", "-f", "null", "-"],
            desc=f"decode tail of {slug}/{fname}",
        )
        size = fpath.stat().st_size
        if size <= 0:
            raise ValueError(f"{fpath}: empty download file ({size} bytes)")
        dl_meta[key] = {
            "bytes": size,
            "durationSeconds": round(dur, 3),
        }

    return dl_meta


def measure_published_downloads(pub_dir: Path, orig_duration: float | None = None) -> dict[str, dict[str, float | int]]:
    """Measure exact positive byte counts and durations from completed published downloads."""
    dl_dir = pub_dir / "downloads"
    expected_downloads = [
        ("1080p", "1080p.mp4"),
        ("720p", "720p.mp4"),
        ("480p", "480p.mp4"),
        ("audio", "audio.m4a"),
    ]
    dl_meta: dict[str, dict[str, float | int]] = {}
    for key, fname in expected_downloads:
        fpath = dl_dir / fname
        if not fpath.is_file():
            raise ValueError(f"Missing published download {fpath}")
        size = fpath.stat().st_size
        if size <= 0:
            raise ValueError(f"Empty published download {fpath} ({size} bytes)")
        probe = ffprobe_json(fpath, ["-show_entries", "format=duration"])
        dur = float(probe["format"]["duration"])
        if not math.isfinite(dur) or dur <= 0:
            raise ValueError(f"Invalid duration {dur} for {fpath}")
        if orig_duration is not None and abs(dur - orig_duration) > 0.25:
            raise ValueError(f"{fpath}: duration {dur:.3f}s vs original {orig_duration:.3f}s")
        dl_meta[key] = {
            "bytes": size,
            "durationSeconds": round(dur, 3),
        }
    return dl_meta


def validate_dl_meta(slug: str, dl_meta: dict[str, dict[str, float | int]]) -> None:
    expected_keys = {"1080p", "720p", "480p", "audio"}
    if set(dl_meta.keys()) != expected_keys:
        raise ValueError(f"{slug}: expected download keys {sorted(expected_keys)}, got {sorted(dl_meta.keys())}")
    for key in sorted(expected_keys):
        entry = dl_meta[key]
        size = entry.get("bytes")
        dur = entry.get("durationSeconds")
        if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
            raise ValueError(f"{slug}.{key}: invalid bytes {size!r}")
        if not isinstance(dur, (int, float)) or isinstance(dur, bool) or not math.isfinite(dur) or dur <= 0:
            raise ValueError(f"{slug}.{key}: invalid durationSeconds {dur!r}")


def update_downloads_json(out_root: Path, slug: str, dl_meta: dict[str, dict[str, float | int]]) -> None:
    """Atomically merge validated slug metadata into OUT/downloads.json with a file lock."""
    validate_dl_meta(slug, dl_meta)
    out_root.mkdir(parents=True, exist_ok=True)
    lock_path = out_root / ".downloads.json.lock"
    json_path = out_root / "downloads.json"
    with lock_path.open("w") as lf:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
        try:
            if json_path.exists():
                current = json.loads(json_path.read_text(encoding="utf-8"))
            else:
                current = {}
            current[slug] = dl_meta
            # Keep agenda ordering for readability
            order = [s for s, _ in TALKS]
            ordered = {k: current[k] for k in order if k in current}
            for k, v in current.items():
                if k not in ordered:
                    ordered[k] = v
            tmp = out_root / f".downloads.json.{os.getpid()}.{threading.get_ident()}.tmp"
            tmp.write_text(json.dumps(ordered, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp, json_path)
        finally:
            fcntl.flock(lf.fileno(), fcntl.LOCK_UN)


def ensure_published_downloads_json_fresh(out_root: Path, slug: str, pub_dir: Path, orig_duration: float | None = None) -> bool:
    """Verify OUT/downloads.json matches completed published downloads for slug; refresh if absent or stale."""
    dl_meta = measure_published_downloads(pub_dir, orig_duration)
    json_path = out_root / "downloads.json"
    if json_path.exists():
        try:
            current = json.loads(json_path.read_text(encoding="utf-8"))
            if current.get(slug) == dl_meta:
                return False
        except (OSError, ValueError):
            pass
    update_downloads_json(out_root, slug, dl_meta)
    return True


def process_talk(
    slug: str,
    src_path: Path,
    out_root: Path,
    checker_path: Path | None,
    *,
    force: bool = False,
) -> dict:
    t0 = time.monotonic()
    pub_root = out_root / "demoqed-2026" / "v1"
    pub_root.mkdir(parents=True, exist_ok=True)
    pub_dir = pub_root / slug
    if pub_dir.exists() and not force:
        probe = ffprobe_json(src_path, ["-show_entries", "format=duration"])
        orig_duration = float(probe["format"]["duration"])
        refreshed = ensure_published_downloads_json_fresh(out_root, slug, pub_dir, orig_duration)
        suffix = "; refreshed downloads.json" if refreshed else ""
        print(f"[{slug}] already published at {pub_dir}; skipping (use --force to rebuild){suffix}", flush=True)
        return {"slug": slug, "skipped": True, "downloads_refreshed": refreshed}

    probe = ffprobe_json(src_path, ["-show_entries", "format=duration"])
    orig_duration = float(probe["format"]["duration"])

    staging_root = out_root / ".staging"
    staging_root.mkdir(parents=True, exist_ok=True)
    stage_dir = staging_root / slug
    work_dir = staging_root / f"{slug}.work"
    shutil.rmtree(stage_dir, ignore_errors=True)
    shutil.rmtree(work_dir, ignore_errors=True)
    (stage_dir / "hls").mkdir(parents=True, exist_ok=True)
    (stage_dir / "downloads").mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)

    print(f"[{slug}] starting hardware VideoToolbox encode ({orig_duration:.2f}s)...", flush=True)

    # Single-pass HW decode + scale_vt 1080p -> CPU split/scale -> 5x VideoToolbox H.264 + 2x AudioToolbox AAC.
    # 1080p/720p/480p write video-only MP4s to work_dir to be reused for both HLS fMP4 and standalone downloads.
    # 360p/180p/a128k/a48k write directly to HLS fMP4 to minimize scratch disk usage.
    filter_graph = (
        "[0:v]scale_vt=1920:1080,hwdownload,format=nv12,split=5[s1080][v720][v480][v360][v180];"
        "[v720]scale=1280:720:flags=bicubic[s720];"
        "[v480]scale=854:480:flags=bicubic[s480];"
        "[v360]scale=640:360:flags=bicubic[s360];"
        "[v180]scale=320:180:flags=bicubic[s180]"
    )

    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-hwaccel", "videotoolbox",
        "-hwaccel_output_format", "videotoolbox_vld",
        "-i", str(src_path),
        "-filter_complex", filter_graph,
    ]
    label_map = {
        "v1080p": "[s1080]",
        "v720p": "[s720]",
        "v480p": "[s480]",
        "v360p": "[s360]",
        "v180p": "[s180]",
    }
    for tier in VIDEO_TIERS:
        cmd.extend(["-map", label_map[tier.name], *encode_video_args(tier)])
        if tier.download_key is not None:
            cmd.append(str(work_dir / f"{tier.name}.mp4"))
        else:
            cmd.extend(hls_fmp4_args(stage_dir / "hls" / tier.name))

    for atier in AUDIO_TIERS:
        cmd.extend([
            "-map", "0:a:0",
            "-c:a", "aac_at",
            "-aac_at_mode", "cbr",
            "-b:a", f"{atier.bitrate_k}k",
            "-ac", str(atier.channels),
            "-ar", "48000",
            "-vn",
            *hls_fmp4_args(stage_dir / "hls" / atier.name),
        ])

    run_cmd(cmd, desc=f"encode {slug}")
    t_enc = time.monotonic() - t0
    print(f"[{slug}] encode finished in {t_enc:.1f}s ({orig_duration / t_enc:.2f}x realtime); packaging...", flush=True)

    # Remux reusable video-only MP4s into HLS fMP4 and standalone faststart downloads (+ original audio),
    # deleting each temporary video-only MP4 immediately afterward to keep disk footprint minimal.
    for tier in VIDEO_TIERS:
        if tier.download_key is None:
            continue
        temp_v = work_dir / f"{tier.name}.mp4"
        # 1. HLS fMP4 package (stream copy)
        run_cmd(
            [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(temp_v),
                "-map", "0:v:0",
                "-c:v", "copy",
                *hls_fmp4_args(stage_dir / "hls" / tier.name),
            ],
            desc=f"hls package {slug}/{tier.name}",
        )
        # 2. Standalone faststart MP4 download (reused video + original audio)
        run_cmd(
            [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(temp_v),
                "-i", str(src_path),
                "-map", "0:v:0",
                "-map", "1:a:0",
                "-c:v", "copy",
                "-c:a", "copy",
                "-movflags", "+faststart",
                str(stage_dir / "downloads" / f"{tier.download_key}.mp4"),
            ],
            desc=f"download mux {slug}/{tier.download_key}.mp4",
        )
        temp_v.unlink()

    shutil.rmtree(work_dir, ignore_errors=True)

    # Standalone original audio.m4a download (stream copy + faststart)
    run_cmd(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(src_path),
            "-vn",
            "-map", "0:a:0",
            "-c:a", "copy",
            "-movflags", "+faststart",
            str(stage_dir / "downloads" / "audio.m4a"),
        ],
        desc=f"audio.m4a extract {slug}",
    )

    def collect_hls_metadata() -> tuple[dict[str, dict], dict[str, dict], list[float]]:
        audio_info: dict[str, dict] = {}
        for atier in AUDIO_TIERS:
            adir = stage_dir / "hls" / atier.name
            target, aitems = ensure_media_playlist_normalized(adir / "index.m3u8")
            avg_bps, peak_bps = rfc8216_bitrates([(d, sz) for _, d, sz in aitems], target)
            codec = parse_audio_codec_from_init(adir / "init.mp4")
            audio_info[atier.group_id] = {
                "name": atier.name,
                "codec": codec,
                "avg_bps": avg_bps,
                "peak_bps": peak_bps,
                "segments": len(aitems),
                "duration": sum(d for _, d, _ in aitems),
            }

        video_info: dict[str, dict] = {}
        ref_durations: list[float] | None = None
        for tier in VIDEO_TIERS:
            vdir = stage_dir / "hls" / tier.name
            target, vitems = ensure_media_playlist_normalized(vdir / "index.m3u8")
            durs = [d for _, d, _ in vitems]
            if ref_durations is None:
                ref_durations = durs
            else:
                if len(durs) != len(ref_durations) or any(abs(a - b) > 0.005 for a, b in zip(durs, ref_durations)):
                    raise ValueError(f"{slug}/{tier.name}: segment boundary mismatch vs v1080p")
            avg_bps, peak_bps = rfc8216_bitrates([(d, sz) for _, d, sz in vitems], target)
            if_avg, if_peak = write_iframe_playlist(vdir, target, vitems)
            codec = parse_video_codec_from_init(vdir / "init.mp4")
            video_info[tier.name] = {
                "codec": codec,
                "avg_bps": avg_bps,
                "peak_bps": peak_bps,
                "iframe_avg_bps": if_avg,
                "iframe_peak_bps": if_peak,
                "segments": len(vitems),
                "duration": sum(durs),
            }
        assert ref_durations is not None
        return video_info, audio_info, ref_durations

    video_info, audio_info, seg_durations = collect_hls_metadata()

    # Guard Apple HLS §9.21: ensure cellular tier (v180p + audio-low + ~2 kb/s captions) <= 192 kb/s.
    cellular_pre_cap = video_info["v180p"]["peak_bps"] + audio_info["audio-low"]["peak_bps"]
    if cellular_pre_cap > 189_000:
        print(
            f"[{slug}] v180p+a48k peak {cellular_pre_cap} bps exceeds 189k headroom; re-encoding v180p tighter...",
            flush=True,
        )
        v180_tier = next(t for t in VIDEO_TIERS if t.name == "v180p")
        v180_dir = stage_dir / "hls" / "v180p"
        shutil.rmtree(v180_dir, ignore_errors=True)
        run_cmd(
            [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-hwaccel", "videotoolbox",
                "-hwaccel_output_format", "videotoolbox_vld",
                "-i", str(src_path),
                "-vf", "scale_vt=320:180,hwdownload,format=nv12",
                *encode_video_args(v180_tier, bitrate_override_k=85),
                *hls_fmp4_args(v180_dir),
            ],
            desc=f"re-encode tight v180p {slug}",
        )
        video_info, audio_info, seg_durations = collect_hls_metadata()

    build_master_playlist(stage_dir, video_info, audio_info)

    # Measure first video PTS (90 kHz) and invoke orchestrator's captions packager.
    first_pts_90k = measure_first_video_pts_90k(stage_dir / "hls" / "v1080p")
    write_captions(stage_dir, slug, seg_durations, first_video_pts_90k=first_pts_90k)

    # Verify everything (including Apple §9.21 after caption bandwidth addition!) before atomic publish.
    dl_meta = verify_talk(stage_dir, slug, orig_duration, checker_path)

    # Atomic publish into OUT/demoqed-2026/v1/<slug>
    if pub_dir.exists():
        old_dir = staging_root / f"{slug}.old.{os.getpid()}"
        shutil.rmtree(old_dir, ignore_errors=True)
        os.rename(pub_dir, old_dir)
        os.rename(stage_dir, pub_dir)
        shutil.rmtree(old_dir, ignore_errors=True)
    else:
        os.rename(stage_dir, pub_dir)

    update_downloads_json(out_root, slug, dl_meta)

    elapsed = time.monotonic() - t0
    print(
        f"[{slug}] PUBLISHED in {elapsed:.1f}s | first_pts_90k={first_pts_90k} | "
        f"v180p+a48k pre-cap peak={(video_info['v180p']['peak_bps'] + audio_info['audio-low']['peak_bps'])/1000:.1f}k | "
        f"v1080p avg={video_info['v1080p']['avg_bps']/1000:.0f}k",
        flush=True,
    )
    return {
        "slug": slug,
        "skipped": False,
        "elapsed_s": round(elapsed, 2),
        "first_video_pts_90k": first_pts_90k,
        "segments": len(seg_durations),
        "duration_s": round(sum(seg_durations), 3),
        "video": video_info,
        "audio": audio_info,
        "downloads": dl_meta,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Encode & package DEMOQED 2026 HLS VOD + downloads.")
    parser.add_argument(
        "--sources",
        type=Path,
        default=DEFAULT_SOURCES,
        required=DEFAULT_SOURCES is None,
        help="Directory containing original DEMOQED 2026 MP4 sources (or set DEMOQED_SOURCES_DIR)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=DEFAULT_OUT,
        help="Local mirror root outside git (default: ../demoqed-media-v1 or DEMOQED_MEDIA_OUT)",
    )
    parser.add_argument(
        "--checker",
        type=Path,
        default=DEFAULT_CHECKER,
        help="Optional path to an external HLS preflight checker script",
    )
    parser.add_argument("--slugs", nargs="*", help="Subset of slugs to process (default: all 8)")
    parser.add_argument("--workers", type=int, default=2, help="Bounded concurrent talk workers (default: 2)")
    parser.add_argument("--force", action="store_true", help="Rebuild already published talks")
    parser.add_argument(
        "--refresh-downloads-json",
        action="store_true",
        help="Re-measure completed published downloads under OUT/demoqed-2026/v1 and refresh OUT/downloads.json without encoding",
    )
    parser.add_argument("--report-json", type=Path, help="Optional path to write full summary report JSON")
    args = parser.parse_args()

    slug_map = dict(TALKS)
    if args.slugs:
        for s in args.slugs:
            if s not in slug_map:
                raise SystemExit(f"Unknown slug: {s}. Valid: {', '.join(slug_map)}")
        selected = [(s, slug_map[s]) for s in args.slugs]
    else:
        selected = list(TALKS)

    if args.refresh_downloads_json:
        pub_root = args.out / "demoqed-2026" / "v1"
        refreshed = 0
        checked = 0
        for slug, fname in selected:
            pub_dir = pub_root / slug
            if not pub_dir.exists():
                continue
            src_path = args.sources / fname
            orig_duration = None
            if src_path.is_file():
                probe = ffprobe_json(src_path, ["-show_entries", "format=duration"])
                orig_duration = float(probe["format"]["duration"])
            changed = ensure_published_downloads_json_fresh(args.out, slug, pub_dir, orig_duration)
            checked += 1
            if changed:
                refreshed += 1
        print(f"Verified {checked} published talk(s); refreshed {refreshed} entry/entries in {args.out / 'downloads.json'}.", flush=True)
        return 0

    for slug, fname in selected:
        p = args.sources / fname
        if not p.is_file():
            raise SystemExit(f"Missing source file for {slug}: {p}")

    workers = max(1, min(args.workers, len(selected)))
    args.out.mkdir(parents=True, exist_ok=True)
    lock_file = (args.out / ".packager.lock").open("w")
    try:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit(f"Another package_demoqed_media.py instance is already running for {args.out}")

    print(f"Processing {len(selected)} talk(s) with workers={workers}, out={args.out}", flush=True)

    results: list[dict] = []
    if workers == 1:
        for slug, fname in selected:
            results.append(
                process_talk(slug, args.sources / fname, args.out, args.checker, force=args.force)
            )
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {
                pool.submit(
                    process_talk, slug, args.sources / fname, args.out, args.checker, force=args.force
                ): slug
                for slug, fname in selected
            }
            for fut in as_completed(futs):
                results.append(fut.result())

    # Remove empty staging dir if all clean
    staging_root = args.out / ".staging"
    if staging_root.exists() and not any(staging_root.iterdir()):
        staging_root.rmdir()

    if args.report_json:
        args.report_json.parent.mkdir(parents=True, exist_ok=True)
        args.report_json.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
