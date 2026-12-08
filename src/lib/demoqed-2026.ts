import { demoqedEvent } from "../data/demoqed-2026-talks";
import type { DemoqedSpeaker } from "../data/demoqed-2026-types";

/** Zero-padded agenda number, e.g. 1 -> "01". */
export function formatOrder(order: number): string {
	return String(order).padStart(2, "0");
}

/** Human-readable timestamp like `0:00`, `4:12`, or `1:05:47`. */
export function formatTimestamp(seconds: number): string {
	const clamped = Math.max(0, Math.floor(seconds));
	const hours = Math.floor(clamped / 3600);
	const minutes = Math.floor((clamped % 3600) / 60);
	const secs = clamped % 60;
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
	}
	return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function getTalkHref(slug: string): string {
	return `${demoqedEvent.playlistPath}/${encodeURIComponent(slug)}`;
}

export function formatSpeakers(speakers: readonly DemoqedSpeaker[]): string {
	return speakers.map((s) => s.name).join(", ");
}

export function formatCompanies(speakers: readonly DemoqedSpeaker[]): string {
	return [...new Set(speakers.map((s) => s.company).filter(Boolean))].join(" · ");
}

/** Human-readable decimal file size (e.g. `1.78 GB`, `142 MB`, `8.4 MB`). */
export function formatFileSize(bytes: number): string {
	if (bytes >= 1_000_000_000) {
		return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
	}
	if (bytes >= 10_000_000) {
		return `${Math.round(bytes / 1_000_000)} MB`;
	}
	if (bytes >= 1_000_000) {
		return `${(bytes / 1_000_000).toFixed(1)} MB`;
	}
	if (bytes >= 1_000) {
		return `${Math.round(bytes / 1_000)} KB`;
	}
	return `${bytes} B`;
}
