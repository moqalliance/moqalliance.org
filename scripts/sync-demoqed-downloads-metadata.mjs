#!/usr/bin/env node
/**
 * Sync and verify DEMOQED 2026 v1 download metadata (`src/data/demoqed-2026-downloads-v1.json`).
 *
 * Original sizes & durations are shared with the site via `src/data/demoqed-2026-originals.json`.
 *
 * Sync mode (default):
 *   Reads canonical packaging output (`OUT/downloads.json`), validates shape and
 *   actual `stat().size` of each completed local output file, flags completed local
 *   talks absent from `OUT/downloads.json`, and atomically writes
 *   `src/data/demoqed-2026-downloads-v1.json`. Rejects incomplete metadata unless
 *   `--allow-partial` is passed for local dev visibility.
 *
 * Check mode (`--check`, wired into `npm run build`):
 *   Reports missing/invalid checked-in metadata and stale local mirror files before
 *   making any network requests, then verifies live public R2 HEAD status (200),
 *   exact `Content-Length`, `Content-Type`, and `Accept-Ranges: bytes` for all 8
 *   originals and all 32 generated variants.
 *
 * Usage:
 *   node scripts/sync-demoqed-downloads-metadata.mjs [path/to/downloads.json] [--allow-partial]
 *   node scripts/sync-demoqed-downloads-metadata.mjs --check [path/to/downloads.json]
 */

import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MEDIA_ROOT = "https://media.moqalliance.org/demoqed-2026";
const MEDIA_V1_ROOT = `${MEDIA_ROOT}/v1`;
const MAX_DURATION_DRIFT_SECONDS = 0.5;
const R2_TIMEOUT_MS = 15_000;
const R2_CONCURRENCY = 4;
const R2_RETRIES = 1;

const VARIANTS = [
	{ key: "1080p", file: "1080p.mp4", contentType: "video/mp4" },
	{ key: "720p", file: "720p.mp4", contentType: "video/mp4" },
	{ key: "480p", file: "480p.mp4", contentType: "video/mp4" },
	{ key: "audio", file: "audio.m4a", contentType: "audio/mp4" },
];
const VARIANT_KEYS = VARIANTS.map(({ key }) => key);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const originalsPath = path.join(repoRoot, "src/data/demoqed-2026-originals.json");
const targetPath = path.join(repoRoot, "src/data/demoqed-2026-downloads-v1.json");
const defaultOutRoot =
	process.env.DEMOQED_MEDIA_OUT || path.resolve(repoRoot, "..", "demoqed-media-v1");

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isPositiveInt = (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isPositiveNum = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

async function statOrNull(filePath) {
	try {
		return await stat(filePath);
	} catch (err) {
		if (err?.code === "ENOENT") return null;
		throw err;
	}
}

async function readJson(filePath) {
	return JSON.parse(await readFile(filePath, "utf8"));
}

async function loadOriginals() {
	const list = await readJson(originalsPath);
	if (!Array.isArray(list) || list.length !== 8) {
		throw new Error(`Expected 8 original entries in ${originalsPath}`);
	}
	const seen = new Set();
	for (const entry of list) {
		if (!isPlainObject(entry) || typeof entry.slug !== "string" || !entry.slug || seen.has(entry.slug)) {
			throw new Error(`Invalid or duplicate original slug in ${originalsPath}`);
		}
		if (!isPositiveInt(entry.sizeBytes) || !isPositiveNum(entry.durationSeconds)) {
			throw new Error(`Invalid original sizeBytes/durationSeconds for "${entry.slug}" in ${originalsPath}`);
		}
		seen.add(entry.slug);
	}
	return list;
}

function validateManifestShape(parsed, originals, label) {
	if (!isPlainObject(parsed)) {
		return { normalized: {}, missing: [], errors: [`${label}: expected a top-level JSON object`] };
	}
	const originalsBySlug = new Map(originals.map((o) => [o.slug, o]));
	const errors = [];
	const missing = [];
	const normalized = {};

	for (const slug of Object.keys(parsed)) {
		if (!originalsBySlug.has(slug)) {
			errors.push(`${label}: unknown slug "${slug}"`);
		}
	}

	for (const { slug, durationSeconds: origDur } of originals) {
		const slugEntry = parsed[slug];
		if (slugEntry === undefined) {
			for (const key of VARIANT_KEYS) missing.push(`${slug}.${key}`);
			continue;
		}
		if (!isPlainObject(slugEntry)) {
			errors.push(`${label} ${slug}: expected object`);
			continue;
		}
		for (const key of Object.keys(slugEntry)) {
			if (!VARIANT_KEYS.includes(key)) {
				errors.push(`${label} ${slug}.${key}: unknown variant`);
			}
		}

		const normalizedSlug = {};
		for (const key of VARIANT_KEYS) {
			const meta = slugEntry[key];
			if (meta === undefined) {
				missing.push(`${slug}.${key}`);
				continue;
			}
			if (!isPlainObject(meta)) {
				errors.push(`${label} ${slug}.${key}: expected object`);
				continue;
			}
			if (!isPositiveInt(meta.bytes)) {
				errors.push(`${label} ${slug}.${key}: invalid bytes ${JSON.stringify(meta.bytes)}`);
				continue;
			}
			if (!isPositiveNum(meta.durationSeconds)) {
				errors.push(`${label} ${slug}.${key}: invalid durationSeconds ${JSON.stringify(meta.durationSeconds)}`);
				continue;
			}
			if (Math.abs(meta.durationSeconds - origDur) > MAX_DURATION_DRIFT_SECONDS) {
				errors.push(
					`${label} ${slug}.${key}: durationSeconds ${meta.durationSeconds}s drifts from original ${origDur}s`,
				);
				continue;
			}
			normalizedSlug[key] = {
				bytes: meta.bytes,
				durationSeconds: Number(meta.durationSeconds.toFixed(3)),
			};
		}
		if (Object.keys(normalizedSlug).length > 0) {
			normalized[slug] = normalizedSlug;
		}
	}

	return { normalized, missing, errors };
}

async function verifyLocalFiles(manifest, originals, outRoot, requirePresent, errors) {
	const v1Root = path.join(outRoot, "demoqed-2026", "v1");
	for (const { slug } of originals) {
		const pubDir = path.join(v1Root, slug);
		const pubStat = await statOrNull(pubDir);
		const slugEntry = manifest[slug];

		if (requirePresent && pubStat?.isDirectory() && !slugEntry) {
			errors.push(
				`${slug}: completed local output exists at ${pubDir} but is missing from packaging manifest (run package_demoqed_media.py --refresh-downloads-json --slugs ${slug})`,
			);
			continue;
		}
		if (!slugEntry) continue;

		for (const { key, file } of VARIANTS) {
			const meta = slugEntry[key];
			if (!meta) continue;
			const filePath = path.join(pubDir, "downloads", file);
			const fileStat = await statOrNull(filePath);
			if (!fileStat?.isFile()) {
				if (requirePresent) {
					errors.push(`${slug}.${key}: completed local file missing at ${filePath}`);
				}
				continue;
			}
			if (fileStat.size !== meta.bytes) {
				errors.push(
					`${slug}.${key}: stale byte count (manifest=${meta.bytes}, actual file ${filePath}=${fileStat.size})`,
				);
			}
		}
	}
}

async function mapPool(items, limit, fn) {
	const results = new Array(items.length);
	let cursor = 0;
	async function worker() {
		while (cursor < items.length) {
			const idx = cursor++;
			results[idx] = await fn(items[idx]);
		}
	}
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

async function verifyLiveHead(label, url, expectedBytes, expectedMime) {
	let res;
	for (let attempt = 0; attempt <= R2_RETRIES; attempt++) {
		try {
			res = await fetch(url, {
				method: "HEAD",
				redirect: "manual",
				headers: { "Accept-Encoding": "identity" },
				signal: AbortSignal.timeout(R2_TIMEOUT_MS),
			});
			if (res.status < 500 || attempt === R2_RETRIES) break;
		} catch (err) {
			if (attempt === R2_RETRIES) return `${label}: HEAD ${url} failed (${err.message})`;
		}
	}
	if (res.status !== 200) {
		return `${label}: HEAD ${url} returned HTTP ${res.status} (expected 200)`;
	}
	const rawLen = res.headers.get("content-length") ?? "";
	if (!/^[1-9]\d*$/.test(rawLen) || Number(rawLen) !== expectedBytes) {
		return `${label}: stale/unexpected Content-Length ${JSON.stringify(rawLen)} on ${url} (expected ${expectedBytes})`;
	}
	const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
	if (mime !== expectedMime) {
		return `${label}: unexpected Content-Type ${JSON.stringify(mime)} on ${url} (expected ${expectedMime})`;
	}
	const acceptRanges = (res.headers.get("accept-ranges") ?? "").toLowerCase();
	if (!acceptRanges.split(",").map((s) => s.trim()).includes("bytes")) {
		return `${label}: missing Accept-Ranges: bytes on ${url}`;
	}
	return null;
}

async function runSync(originals, sourcePath, outRoot, allowPartial) {
	let parsed;
	try {
		parsed = await readJson(sourcePath);
	} catch (err) {
		console.error(`Unable to load ${sourcePath}: ${err.message}`);
		process.exitCode = 1;
		return;
	}

	const { normalized, missing, errors } = validateManifestShape(parsed, originals, sourcePath);
	await verifyLocalFiles(normalized, originals, outRoot, true, errors);

	if (errors.length > 0) {
		console.error(`Refusing to sync due to ${errors.length} validation/staleness error(s):`);
		for (const err of errors) console.error(`  - ${err}`);
		process.exitCode = 1;
		return;
	}

	const totalVariants = originals.length * VARIANTS.length;
	if (missing.length > 0 && !allowPartial) {
		console.error(
			`Refusing to write incomplete metadata (${totalVariants - missing.length}/${totalVariants} present; ${missing.length} missing):`,
		);
		for (const item of missing) console.error(`  - ${item}`);
		console.error("Pass --allow-partial for local dev visibility while remaining encodes finish.");
		process.exitCode = 1;
		return;
	}

	const tmpPath = `${targetPath}.${process.pid}.tmp`;
	await writeFile(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
	try {
		await rename(tmpPath, targetPath);
	} catch (err) {
		await unlink(tmpPath).catch(() => {});
		throw err;
	}

	const slugCount = Object.keys(normalized).length;
	const variantCount = Object.values(normalized).reduce((n, entry) => n + Object.keys(entry).length, 0);
	console.log(
		`Synced ${variantCount}/${totalVariants} stat-verified download entries across ${slugCount}/${originals.length} talks to ${path.relative(repoRoot, targetPath)}.`,
	);
	if (missing.length > 0) {
		console.warn(
			`Partial sync written (${missing.length}/${totalVariants} still missing; strict production check remains fail-closed).`,
		);
	}
}

async function runCheck(originals, outRoot) {
	let parsed;
	try {
		parsed = await readJson(targetPath);
	} catch (err) {
		console.error(`DEMOQED download check FAILED: ${err.message}`);
		process.exitCode = 1;
		return;
	}

	const relTarget = path.relative(repoRoot, targetPath);
	const { normalized, missing, errors } = validateManifestShape(parsed, originals, relTarget);
	if (missing.length > 0) {
		errors.unshift(...missing.map((item) => `${relTarget} ${item}: missing metadata`));
	}

	if ((await statOrNull(path.join(outRoot, "demoqed-2026", "v1")))?.isDirectory()) {
		await verifyLocalFiles(normalized, originals, outRoot, false, errors);
	}

	// Report missing/invalid/stale local metadata immediately before making network requests.
	if (errors.length > 0) {
		console.error(`DEMOQED 2026 download metadata check FAILED (${errors.length} issue(s)):`);
		for (const err of errors) console.error(`  - ${err}`);
		process.exitCode = 1;
		return;
	}

	const headTasks = [
		...originals.map(({ slug, sizeBytes }) => ({
			label: `${slug}.original`,
			url: `${MEDIA_ROOT}/${slug}.mp4`,
			bytes: sizeBytes,
			mime: "video/mp4",
		})),
		...originals.flatMap(({ slug }) =>
			VARIANTS.map(({ key, file, contentType }) => ({
				label: `${slug}.${key}`,
				url: `${MEDIA_V1_ROOT}/${slug}/downloads/${file}`,
				bytes: normalized[slug][key].bytes,
				mime: contentType,
			})),
		),
	];

	const headErrors = (
		await mapPool(headTasks, R2_CONCURRENCY, (t) => verifyLiveHead(t.label, t.url, t.bytes, t.mime))
	).filter(Boolean);

	if (headErrors.length > 0) {
		console.error(`DEMOQED 2026 live R2 download check FAILED (${headErrors.length} issue(s)):`);
		for (const err of headErrors) console.error(`  - ${err}`);
		process.exitCode = 1;
		return;
	}

	console.log(
		`OK: ${originals.length * VARIANTS.length}/${originals.length * VARIANTS.length} generated variants + ` +
			`${originals.length}/${originals.length} originals verified against ${relTarget} and live R2 HEAD.`,
	);
}

async function main() {
	const args = process.argv.slice(2);
	const checkOnly = args.includes("--check");
	const allowPartial = args.includes("--allow-partial");
	const unknown = args.filter((a) => a.startsWith("--") && a !== "--check" && a !== "--allow-partial");
	const positional = args.filter((a) => !a.startsWith("--"));

	if (unknown.length > 0 || positional.length > 1 || (checkOnly && allowPartial)) {
		console.error(
			"Usage: node scripts/sync-demoqed-downloads-metadata.mjs [path/to/downloads.json] [--allow-partial | --check]",
		);
		process.exitCode = 1;
		return;
	}

	const originals = await loadOriginals();
	const resolved = positional[0]
		? path.resolve(positional[0])
		: path.join(path.resolve(defaultOutRoot), "downloads.json");
	const sourcePath = resolved.endsWith(".json") ? resolved : path.join(resolved, "downloads.json");
	const outRoot = resolved.endsWith(".json") ? path.dirname(resolved) : resolved;

	if (checkOnly) {
		await runCheck(originals, outRoot);
	} else {
		await runSync(originals, sourcePath, outRoot, allowPartial);
	}
}

await main();
