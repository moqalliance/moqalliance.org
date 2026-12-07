import type { DemoqedDownloadRecord } from "../data/demoqed-2026-downloads";

const FORWARDED_REQUEST_HEADERS = [
	"range",
	"if-range",
	"if-none-match",
	"if-modified-since",
] as const;

const PASSTHROUGH_STATUSES = new Set([200, 206, 304, 416]);

function plainError(status: number, message: string): Response {
	return new Response(message, {
		status,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function matchesIfRange(validator: string, headers: Headers): boolean {
	if (validator.startsWith('"')) return validator === headers.get("etag");
	return validator === headers.get("last-modified");
}

export async function streamDemoqedDownload(
	record: DemoqedDownloadRecord | undefined,
	request: Request,
): Promise<Response> {
	if (!record) {
		return plainError(404, "Recording not found.");
	}

	const upstreamHeaders = new Headers({ "Accept-Encoding": "identity" });
	for (const name of FORWARDED_REQUEST_HEADERS) {
		if (request.method !== "GET" && (name === "range" || name === "if-range")) continue;
		const value = request.headers.get(name);
		if (value) {
			upstreamHeaders.set(name, value);
		}
	}

	const fetchMedia = () => fetch(record.upstreamUrl, {
		method: request.method,
		headers: upstreamHeaders,
		redirect: "manual",
	});
	let upstream: Response;
	try {
		upstream = await fetchMedia();
		const ifRange = upstreamHeaders.get("if-range");
		if (
			ifRange !== null &&
			(upstream.status === 206 || upstream.status === 416) &&
			!matchesIfRange(ifRange, upstream.headers)
		) {
			// R2 can return a range even when the client's saved copy is stale.
			await upstream.body?.cancel().catch(() => {});
			upstreamHeaders.delete("range");
			upstreamHeaders.delete("if-range");
			upstream = await fetchMedia();
		}
	} catch (err) {
		console.error(`Failed to reach upstream recording for ${record.slug} (${record.variant}):`, err);
		return plainError(502, "Unable to reach media storage.");
	}

	if (!PASSTHROUGH_STATUSES.has(upstream.status)) {
		await upstream.body?.cancel().catch(() => {});
		if (upstream.status === 404) {
			return plainError(404, "Recording object not found.");
		}
		console.error(
			`Unexpected upstream status ${upstream.status} for ${record.slug} (${record.variant})`,
		);
		return plainError(502, "Unexpected response from media storage.");
	}

	const headers = new Headers({
		"Accept-Ranges": upstream.headers.get("accept-ranges") ?? "bytes",
		"Cache-Control": "private, no-transform",
		"Content-Disposition": `attachment; filename="${record.filename}"`,
		"Vary": "Range",
		"X-Content-Type-Options": "nosniff",
	});
	for (const name of ["etag", "last-modified", "content-range"]) {
		const value = upstream.headers.get(name);
		if (value) headers.set(name, value);
	}
	if (upstream.ok) {
		headers.set("Content-Type", upstream.headers.get("content-type") ?? record.contentType);
		const contentLength = upstream.headers.get("content-length");
		if (contentLength) headers.set("Content-Length", contentLength);
	} else if (upstream.status === 416 && !headers.has("Content-Range") && record.sizeBytes !== null) {
		headers.set("Content-Range", `bytes */${record.sizeBytes}`);
	}

	// Pass the ReadableStream straight through without buffering in Worker memory.
	const sendBody = request.method === "GET" && upstream.ok;
	if (!sendBody) await upstream.body?.cancel().catch(() => {});
	return new Response(sendBody ? upstream.body : null, { status: upstream.status, headers });
}
