"""Package the archive transcript as the English SDH rendition of an HLS talk."""

from html import escape
import json
import math
from pathlib import Path
import re


TRANSCRIPTS = Path(__file__).resolve().parents[1] / "src/data/demoqed-2026-transcripts"
GROUP = 'SUBTITLES="english-sdh"'


def timestamp(seconds: float) -> str:
    minutes, millis = divmod(round(seconds * 1000), 60_000)
    hours, minutes = divmod(minutes, 60)
    seconds, millis = divmod(millis, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"


def cue_block(index: int, cue: dict) -> str:
    start = timestamp(cue["startSeconds"])
    end = timestamp(cue["endSeconds"])
    text = escape(cue["text"], quote=False)
    if speaker := cue.get("speaker"):
        text = f"<v {escape(speaker, quote=False)}>{text}</v>"
    return f"{index}\n{start} --> {end}\n{text}\n\n"


def peak_bit_rate(segments: list[tuple[float, int]], target: int) -> int:
    peak = 0
    for start in range(len(segments)):
        elapsed = bits = 0
        for index in range(start, len(segments)):
            duration, size = segments[index]
            elapsed += duration
            if elapsed > 1.5 * target:
                break
            bits += size * 8
            if elapsed >= 0.5 * target:
                peak = max(peak, math.ceil(bits / elapsed))
    return peak


def write_captions(
    talk_directory: Path,
    slug: str,
    segment_durations: list[float],
    first_video_pts_90k: int = 0,
) -> None:
    """Match video segment boundaries and keep original cue times across boundaries."""
    master = talk_directory / "master.m3u8"
    master_lines = master.read_text(encoding="utf-8").splitlines()
    if any(line.startswith("#EXT-X-MEDIA:TYPE=SUBTITLES,") for line in master_lines):
        raise ValueError(f"{master} already has a subtitle rendition")
    cues = json.loads((TRANSCRIPTS / f"{slug}.json").read_text(encoding="utf-8"))["transcript"]
    target = math.floor(max(segment_durations) + 0.5)
    playlist = [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        f"#EXT-X-TARGETDURATION:{target}",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
    ]
    captions = talk_directory / "hls/captions"
    captions.mkdir(parents=True, exist_ok=True)
    pts = first_video_pts_90k % (1 << 33)
    header = f"WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:{pts}\n\n"
    elapsed = 0.0
    stats = []
    written_cues = set()
    for index, duration in enumerate(segment_durations):
        end = elapsed + duration
        # HLS WebVTT keeps the complete cue in each segment that it overlaps.
        matching = [
            (cue_index, cue)
            for cue_index, cue in enumerate(cues, start=1)
            if cue["startSeconds"] < round(end, 6) and cue["endSeconds"] > round(elapsed, 6)
        ]
        written_cues.update(cue_index for cue_index, _ in matching)
        data = (header + "".join(cue_block(*entry) for entry in matching)).encode("utf-8")
        filename = f"{index:04}.vtt"
        (captions / filename).write_bytes(data)
        stats.append((duration, len(data)))
        playlist.extend([f"#EXTINF:{duration:.6f},", filename])
        elapsed = end
    if len(written_cues) != len(cues):
        raise ValueError(f"{slug}: transcript contains cues outside the video duration")
    playlist.append("#EXT-X-ENDLIST")
    (captions / "index.m3u8").write_text("\n".join(playlist) + "\n", encoding="utf-8")

    peak = peak_bit_rate(stats, target)
    average = math.ceil(sum(size for _, size in stats) * 8 / elapsed)
    subtitle_tag = (
        "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"english-sdh\",NAME=\"English (CC)\","
        "LANGUAGE=\"en\",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,"
        "CHARACTERISTICS=\"public.accessibility.transcribes-spoken-dialog,"
        "public.accessibility.describes-music-and-sound\",URI=\"hls/captions/index.m3u8\""
    )
    def add_caption_bandwidth(match: re.Match) -> str:
        rate = average if match[1] == "AVERAGE-BANDWIDTH" else peak
        return f"{match[1]}={int(match[2]) + rate}"

    streams = [index for index, line in enumerate(master_lines) if line.startswith("#EXT-X-STREAM-INF:")]
    if not streams:
        raise ValueError(f"{master} has no variants")
    for index in streams:
        # The declared bandwidth is the sum of each playable rendition's rate.
        line = re.sub(r"\b(AVERAGE-BANDWIDTH|BANDWIDTH)=(\d+)", add_caption_bandwidth, master_lines[index])
        master_lines[index] = f"{line},{GROUP}"
    master_lines.insert(streams[0], subtitle_tag)
    master.write_text("\n".join(master_lines) + "\n", encoding="utf-8")
