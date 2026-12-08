/**
 * Isolated allowlist and metadata for DEMOQED 2026 downloads:
 * - Unmodified 4K original MP4 recordings from `./demoqed-2026-originals.json`
 *   (including Alan Frindell's original, never his legacy fast-start remux),
 *   retaining exact verified byte counts and durations.
 * - Generated v1 MP4 renditions (`1080p`, `720p`, `480p`) and source-AAC audio
 *   (`audio.m4a`) from `./demoqed-2026-downloads-v1.json`, synced via
 *   `npm run sync:demoqed-downloads`.
 *
 * Missing or invalid metadata fails closed in production rather than omitting
 * sizes or hiding renditions.
 */

import originalsJson from "./demoqed-2026-originals.json";
import generatedDownloadsJson from "./demoqed-2026-downloads-v1.json";

const MEDIA_ROOT = "https://media.moqalliance.org/demoqed-2026";
const MEDIA_V1_ROOT = `${MEDIA_ROOT}/v1`;
const DOWNLOAD_BASE = "/api/demoqed-2026/download";
const MAX_DURATION_DRIFT_SECONDS = 0.5;

type DemoqedGeneratedDownloadVariant = "1080p" | "720p" | "480p" | "audio";
export type DemoqedDownloadVariant = "original" | DemoqedGeneratedDownloadVariant;

export interface DemoqedDownloadRecord {
	slug: string;
	variant: DemoqedDownloadVariant;
	label: string;
	detailPrefix: string;
	downloadHref: string;
	filename: string;
	upstreamUrl: string;
	contentType: string;
	sizeBytes: number;
	durationSeconds: number;
}

export interface DemoqedDevDownloadRecord extends Omit<DemoqedDownloadRecord, "sizeBytes"> {
	sizeBytes: number | null;
}

interface GeneratedVariantSpec {
	variant: DemoqedGeneratedDownloadVariant;
	objectFile: string;
	filenameSuffix: string;
	label: string;
	detailPrefix: string;
	contentType: string;
}

const GENERATED_VARIANT_SPECS: readonly GeneratedVariantSpec[] = [
	{
		variant: "1080p",
		objectFile: "1080p.mp4",
		filenameSuffix: "-1080p.mp4",
		label: "Download 1080p video (.mp4)",
		detailPrefix: "1080p MP4",
		contentType: "video/mp4",
	},
	{
		variant: "720p",
		objectFile: "720p.mp4",
		filenameSuffix: "-720p.mp4",
		label: "Download 720p video (.mp4)",
		detailPrefix: "720p MP4",
		contentType: "video/mp4",
	},
	{
		variant: "480p",
		objectFile: "480p.mp4",
		filenameSuffix: "-480p.mp4",
		label: "Download 480p video (.mp4)",
		detailPrefix: "480p MP4",
		contentType: "video/mp4",
	},
	{
		variant: "audio",
		objectFile: "audio.m4a",
		filenameSuffix: "-audio.m4a",
		label: "Download audio (.m4a)",
		detailPrefix: "AAC audio",
		contentType: "audio/mp4",
	},
];

const GENERATED_VARIANT_SET = new Set<string>(GENERATED_VARIANT_SPECS.map((s) => s.variant));
const ARCHIVE_SLUG_SET = new Set<string>(originalsJson.map((o) => o.slug));

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isPositiveByteCount = (v: unknown): v is number =>
	typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isPositiveDuration = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v) && v > 0;

const originalsBySlug: ReadonlyMap<string, DemoqedDownloadRecord> = new Map(
	originalsJson.map(({ slug, sizeBytes, durationSeconds }, index) => {
		if (!isPositiveByteCount(sizeBytes)) {
			throw new Error(`Invalid original sizeBytes for "${slug}": ${String(sizeBytes)}`);
		}
		if (!isPositiveDuration(durationSeconds)) {
			throw new Error(`Invalid original durationSeconds for "${slug}": ${String(durationSeconds)}`);
		}
		const orderPrefix = String(index + 1).padStart(2, "0");
		return [
			slug,
			{
				slug,
				variant: "original",
				label: "Download original video (.mp4)",
				detailPrefix: "Original 4K MP4",
				downloadHref: `${DOWNLOAD_BASE}/${encodeURIComponent(slug)}`,
				filename: `demoqed-2026-${orderPrefix}-${slug}.mp4`,
				upstreamUrl: `${MEDIA_ROOT}/${slug}.mp4`,
				contentType: "video/mp4",
				sizeBytes,
				durationSeconds,
			},
		];
	}),
);

interface ValidatedSlugDownloads {
	orderPrefix: string;
	records: ReadonlyMap<DemoqedDownloadVariant, DemoqedDownloadRecord>;
	issues: readonly string[];
	corruptIssues: readonly string[];
}

const rawGeneratedManifest: unknown = generatedDownloadsJson;

const downloadsBySlug: ReadonlyMap<string, ValidatedSlugDownloads> = new Map(
	originalsJson.map(({ slug }, index) => {
		const orderPrefix = String(index + 1).padStart(2, "0");
		const original = originalsBySlug.get(slug)!;
		const records = new Map<DemoqedDownloadVariant, DemoqedDownloadRecord>([["original", original]]);
		const issues: string[] = [];
		const corruptIssues: string[] = [];

		if (!isPlainObject(rawGeneratedManifest)) {
			const msg = "demoqed-2026-downloads-v1.json must be a JSON object";
			issues.push(msg);
			corruptIssues.push(msg);
			return [slug, { orderPrefix, records, issues, corruptIssues }];
		}

		const slugEntry = rawGeneratedManifest[slug];
		if (slugEntry !== undefined && !isPlainObject(slugEntry)) {
			const msg = `${slug}: expected object in demoqed-2026-downloads-v1.json`;
			issues.push(msg);
			corruptIssues.push(msg);
		} else if (isPlainObject(slugEntry)) {
			for (const key of Object.keys(slugEntry)) {
				if (!GENERATED_VARIANT_SET.has(key)) {
					const msg = `${slug}.${key}: unknown generated download variant`;
					issues.push(msg);
					corruptIssues.push(msg);
				}
			}
		}

		const validSlugEntry = isPlainObject(slugEntry) ? slugEntry : undefined;
		for (const spec of GENERATED_VARIANT_SPECS) {
			const rawEntry = validSlugEntry?.[spec.variant];
			if (rawEntry === undefined) {
				issues.push(`${slug}.${spec.variant}: missing metadata`);
				continue;
			}
			if (!isPlainObject(rawEntry)) {
				const msg = `${slug}.${spec.variant}: expected object metadata`;
				issues.push(msg);
				corruptIssues.push(msg);
				continue;
			}
			const { bytes, durationSeconds } = rawEntry;
			if (!isPositiveByteCount(bytes)) {
				const msg = `${slug}.${spec.variant}: invalid bytes (${JSON.stringify(bytes)}); expected positive integer`;
				issues.push(msg);
				corruptIssues.push(msg);
				continue;
			}
			if (!isPositiveDuration(durationSeconds)) {
				const msg = `${slug}.${spec.variant}: invalid durationSeconds (${JSON.stringify(durationSeconds)}); expected positive number`;
				issues.push(msg);
				corruptIssues.push(msg);
				continue;
			}
			if (Math.abs(durationSeconds - original.durationSeconds) > MAX_DURATION_DRIFT_SECONDS) {
				const msg = `${slug}.${spec.variant}: durationSeconds ${durationSeconds}s drifts from original ${original.durationSeconds}s`;
				issues.push(msg);
				corruptIssues.push(msg);
				continue;
			}
			records.set(spec.variant, {
				slug,
				variant: spec.variant,
				label: spec.label,
				detailPrefix: spec.detailPrefix,
				downloadHref: `${DOWNLOAD_BASE}/${encodeURIComponent(slug)}/${spec.variant}`,
				filename: `demoqed-2026-${orderPrefix}-${slug}${spec.filenameSuffix}`,
				upstreamUrl: `${MEDIA_V1_ROOT}/${slug}/downloads/${spec.objectFile}`,
				contentType: spec.contentType,
				sizeBytes: bytes,
				durationSeconds,
			});
		}

		return [slug, { orderPrefix, records, issues, corruptIssues }];
	}),
);

export const DEMOQED_DOWNLOAD_DISPLAY_ORDER: readonly DemoqedDownloadVariant[] = [
	"1080p",
	"720p",
	"480p",
	"original",
	"audio",
];

// Fail closed at module load in production builds (before Astro streaming SSR can
// flush partial HTML) if any of the 32 generated variants is absent or invalid.
if (!import.meta.env.DEV) {
	const allIssues: string[] = [];
	if (isPlainObject(rawGeneratedManifest)) {
		for (const slug of Object.keys(rawGeneratedManifest)) {
			if (!ARCHIVE_SLUG_SET.has(slug)) {
				allIssues.push(`${slug}: unknown archive slug in demoqed-2026-downloads-v1.json`);
			}
		}
	}
	for (const { slug } of originalsJson) {
		const validated = downloadsBySlug.get(slug);
		if (validated) allIssues.push(...validated.issues);
	}
	if (allIssues.length > 0) {
		throw new Error(
			`DEMOQED 2026 generated download metadata is incomplete or invalid (${allIssues.length} issue(s)):\n` +
				allIssues.map((issue) => `  - ${issue}`).join("\n") +
				`\nRun "npm run sync:demoqed-downloads" after all 32 generated downloads are published.`,
		);
	}
}

export function getDemoqedOriginalDownload(slug: string): DemoqedDownloadRecord | undefined {
	return originalsBySlug.get(slug);
}

export function getDemoqedDownload(slug: string, variant: string): DemoqedDownloadRecord | undefined {
	if (variant === "original") {
		return originalsBySlug.get(slug);
	}
	if (!ARCHIVE_SLUG_SET.has(slug) || !GENERATED_VARIANT_SET.has(variant)) {
		return undefined;
	}
	const validated = downloadsBySlug.get(slug);
	const record = validated?.records.get(variant as DemoqedGeneratedDownloadVariant);
	if (!record) {
		const corruptIssue = validated?.corruptIssues.find((msg) => msg.startsWith(`${slug}.${variant}:`));
		if (import.meta.env.DEV && !corruptIssue && validated?.corruptIssues.length === 0) {
			return undefined;
		}
		const issue =
			corruptIssue ??
			validated?.issues.find((msg) => msg.startsWith(`${slug}.${variant}:`)) ??
			`${slug}.${variant}: missing verified download metadata`;
		throw new Error(
			`DEMOQED 2026 download metadata unavailable for ${slug}/${variant}: ${issue}. ` +
				`Run "npm run sync:demoqed-downloads" after media generation/upload completes.`,
		);
	}
	return record;
}

export function getDemoqedTalkDownloads(slug: string): DemoqedDownloadRecord[] {
	const validated = downloadsBySlug.get(slug);
	if (!validated) return [];
	if (validated.issues.length > 0) {
		throw new Error(
			`DEMOQED 2026 download metadata incomplete or invalid for "${slug}" (${validated.issues.length} issue(s)):\n` +
				validated.issues.map((issue) => `  - ${issue}`).join("\n") +
				`\nRefusing to render downloads without exact positive byte counts. ` +
				`Run "npm run sync:demoqed-downloads" after generated downloads are published.`,
		);
	}
	return DEMOQED_DOWNLOAD_DISPLAY_ORDER.map((variant) => validated.records.get(variant)!);
}

/**
 * Local dev-only helper so `astro dev` can preview talks whose generated encodes
 * have not finished yet without truncating SSR or hiding rendition rows.
 * Still fails closed on corrupt/invalid entries; never used in production builds.
 */
export function getDemoqedTalkDownloadsForDev(slug: string): DemoqedDevDownloadRecord[] {
	const validated = downloadsBySlug.get(slug);
	if (!validated) return [];
	if (validated.corruptIssues.length > 0) {
		throw new Error(
			`DEMOQED 2026 download metadata invalid for "${slug}":\n` +
				validated.corruptIssues.map((issue) => `  - ${issue}`).join("\n"),
		);
	}
	const original = originalsBySlug.get(slug)!;
	return DEMOQED_DOWNLOAD_DISPLAY_ORDER.map((variant) => {
		const record = validated.records.get(variant);
		if (record) return record;
		const spec = GENERATED_VARIANT_SPECS.find((s) => s.variant === variant)!;
		return {
			slug,
			variant: spec.variant,
			label: spec.label,
			detailPrefix: spec.detailPrefix,
			downloadHref: `${DOWNLOAD_BASE}/${encodeURIComponent(slug)}/${spec.variant}`,
			filename: `demoqed-2026-${validated.orderPrefix}-${slug}${spec.filenameSuffix}`,
			upstreamUrl: `${MEDIA_V1_ROOT}/${slug}/downloads/${spec.objectFile}`,
			contentType: spec.contentType,
			sizeBytes: null,
			durationSeconds: original.durationSeconds,
		};
	});
}
