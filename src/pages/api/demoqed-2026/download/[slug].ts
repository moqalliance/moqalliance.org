import type { APIRoute } from "astro";
import { getDemoqedOriginalDownload } from "../../../../data/demoqed-2026-downloads";
import { streamDemoqedDownload } from "../../../../lib/demoqed-2026-download-stream";

export const prerender = false;

const handleDownload: APIRoute = async ({ params: { slug }, request }) => {
	const record = slug ? getDemoqedOriginalDownload(slug) : undefined;
	return streamDemoqedDownload(record, request);
};

export const GET = handleDownload;
export const HEAD = handleDownload;
