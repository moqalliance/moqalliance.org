import type { APIRoute } from "astro";
import { getDemoqedDownload } from "../../../../../data/demoqed-2026-downloads";
import { streamDemoqedDownload } from "../../../../../lib/demoqed-2026-download-stream";

export const prerender = false;

const handleDownload: APIRoute = async ({ params: { slug, variant }, request }) => {
	const record = slug && variant ? getDemoqedDownload(slug, variant) : undefined;
	return streamDemoqedDownload(record, request);
};

export const GET = handleDownload;
export const HEAD = handleDownload;
