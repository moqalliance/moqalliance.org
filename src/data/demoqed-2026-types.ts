/**
 * Typed data contract for DEMOQED 2026 talks, chapters, summaries, and transcripts.
 *
 * `src/data/demoqed-2026-talks.ts` exports:
 *   - `demoqedEvent: DemoqedEvent`
 *   - `demoqedTalks: DemoqedTalk[]`
 */

export interface DemoqedEvent {
	/** Event display name, e.g. "DEMOQED 2026" */
	name: string;
	/** Full date label, e.g. "October 8, 2026" */
	date: string;
	/** Compact date & city label, e.g. "Oct 8 · SF" */
	dateShort: string;
	/** City/region, e.g. "San Francisco" */
	location: string;
	/** Venue name, e.g. "Alamo Drafthouse" */
	venue: string;
	/** Short playlist overview copy */
	description: string;
	/** Path to the main conference page, e.g. "/demoqed-2026" */
	conferencePath: string;
	/** Path to the playlist index page, e.g. "/demoqed-2026/videos" */
	playlistPath: string;
	/** Canonical site origin, e.g. "https://moqalliance.org" */
	siteOrigin: string;
}

export interface DemoqedSpeaker {
	/** Full speaker name */
	name: string;
	/** Company, project, or affiliation */
	company?: string;
	/** Optional role or title */
	role?: string;
	/** Public path or URL to portrait image (e.g. "/demoqed-2026/mike-english.webp") */
	image?: string;
	/** Optional CSS object-position for portrait framing (e.g. "center top") */
	imagePosition?: string;
}

export interface DemoqedChapter {
	/** Optional stable anchor ID for the chapter (auto-derived if omitted) */
	id?: string;
	/** Meaningful chapter title */
	title: string;
	/** Accurate chapter start time in seconds (supports decimals) */
	startSeconds: number;
	/** Optional chapter end time in seconds; inferred from next chapter or duration if omitted */
	endSeconds?: number;
	/** Concise chapter summary displayed in the Summary tab */
	summary?: string;
}

export interface DemoqedTranscriptCue {
	/** Optional unique cue identifier */
	id?: string;
	/** Accurate cue start time in seconds (supports decimals) */
	startSeconds: number;
	/** Cue end time in seconds, from the published WebVTT */
	endSeconds: number;
	/** Optional speaker attribution for this cue */
	speaker?: string;
	/** Corrected transcript text for this cue */
	text: string;
}

export interface DemoqedTalk {
	/** URL-safe slug used in `/demoqed-2026/videos/<slug>` */
	slug: string;
	/** 1-based agenda order (1..8) determining playlist ordering and conference agenda linking */
	order: number;
	/** Talk title (conference agenda controls titles) */
	title: string;
	/** One or more speakers presenting this talk */
	speakers: DemoqedSpeaker[];
	/** Concise 1–2 sentence description for cards, headers, and meta description */
	shortDescription: string;
	/** Optional longer About paragraphs; falls back to `[shortDescription]` when omitted */
	about?: string[];
	/** High-level summary shown at the top of the Summary tab */
	summaryOverview?: string;
	/** Optional key takeaways bullet list shown in the Summary tab */
	keyTakeaways?: string[];
	/** Total video duration in seconds */
	durationSeconds: number;
	/** Primary playback URL (v1 HLS master playlist hosted on R2) */
	videoUrl: string;
	/** Optional 16:9 poster/thumbnail image URL or public path */
	posterUrl?: string;
	/** WebVTT captions URL used for transcript downloads and fallback captions */
	captionsUrl: string;
	/** Meaningful timed chapters in chronological order */
	chapters: DemoqedChapter[];
	/** Accurate timestamped corrected transcript cues in chronological order */
	transcript: DemoqedTranscriptCue[];
	/** Optional DEMOQED color-wheel accent hue (0–360); defaults by agenda order */
	accentHue?: number;
}
