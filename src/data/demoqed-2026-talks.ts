import originals from "./demoqed-2026-originals.json";
import type { DemoqedEvent, DemoqedTalk } from "./demoqed-2026-types";

export const demoqedEvent: DemoqedEvent = {
	name: "DEMOQED 2026",
	date: "October 8, 2026",
	dateShort: "Oct 8 · San Francisco",
	location: "San Francisco",
	venue: "Alamo Drafthouse",
	description: "Eight talks and demos from the DEMOQED 2026 Media over QUIC conference in San Francisco.",
	conferencePath: "/demoqed-2026",
	playlistPath: "/demoqed-2026/videos",
	siteOrigin: "https://moqalliance.org",
};

type RecordingContent = Pick<DemoqedTalk, "chapters" | "transcript">;
type RecordingDetails = Omit<
	DemoqedTalk,
	keyof RecordingContent | "order" | "videoUrl" | "captionsUrl" | "durationSeconds"
>;

const recordings: RecordingDetails[] = [
	{
		slug: "aman-sharma-konstantin-tsoy",
		title: "Shipping MoQ for Instagram and Facebook Live Ingest",
		speakers: [
			{ name: "Aman Sharma", company: "Meta", image: "/demoqed-2026/aman-sharma.webp" },
			{ name: "Konstantin Tsoy", company: "Meta", image: "/demoqed-2026/konstantin-tsoy.webp" },
		],
		shortDescription: "How Meta moved Instagram and Facebook Live ingest from RUSH to Media over QUIC.",
		summaryOverview: "Sharma and Tsoy trace Meta’s path from its QUIC-based RUSH protocol to MoQ at the app-to-edge hop. They explain how they mapped media to MoQ objects, kept the existing live backend running, designed a TCP fallback with QMUX, and rolled out the change through controlled experiments.",
		accentHue: 325,
	},
	{
		slug: "mike-english",
		title: "Ham radio? And MoQ?",
		speakers: [{ name: "Mike English", company: "Cloudflare", image: "/demoqed-2026/mike-english.webp" }],
		shortDescription: "An introduction to amateur radio and a demo that carries radio signals to browser listeners over MoQ.",
		summaryOverview: "English starts with the physics and practices behind amateur radio, then shows how to publish signals from software-defined radio receivers as named MoQ tracks. A relay sits between the receivers and browser listeners and decoders.",
		accentHue: 105,
	},
	{
		slug: "david-von-wrangel",
		title: "MoQ beyond media",
		speakers: [{ name: "David von Wrangel", company: "Evolve Robotics", image: "/demoqed-2026/david-von-wrangel.webp" }],
		shortDescription: "How Evolve Robotics uses MoQ for teleoperation, 3D point clouds, control commands, and backend events.",
		summaryOverview: "Von Wrangel shows how a robot and operator can exchange much more than audio and video over MoQ. The system sends the coarse point-cloud data first, puts control authority into the broadcast path so the robot can reject stale commands, and routes backend events through tracks.",
		accentHue: 55,
	},
	{
		slug: "sam-bhattacharyya",
		title: "State of WebCodecs in 2026",
		speakers: [{ name: "Sam Bhattacharyya", company: "Katana Video", image: "/demoqed-2026/sam-bhattacharyya.webp" }],
		shortDescription: "A practical tour of WebCodecs, browser codec support, and what both mean for MoQ applications.",
		summaryOverview: "Bhattacharyya works from compression fundamentals to browser encoding, decoding, and a MoQ publishing workflow. He then uses browser support data and hardware comparisons to explain why codec choice depends on the users and devices an application serves.",
		accentHue: 145,
	},
	{
		slug: "vanessa-pyne",
		title: "Do you even bench bro? - Livestreaming a LaserDisc to benchmark MoQ vs HLS",
		speakers: [{ name: "Vanessa Pyne", company: "Daily", image: "/demoqed-2026/vanessa-pyne.webp" }],
		shortDescription: "A LaserDisc broadcast compares MoQ and HLS and asks what a latency benchmark can really tell you.",
		summaryOverview: "Pyne puts the same analog source through two streaming paths, shows the live feeds and timing measurements, and compares encoder-to-glass latency. She uses the experiment to examine what a benchmark measures and how a chart can change the story people take away.",
		accentHue: 205,
	},
	{
		slug: "will-law",
		title: "I'm streaming MOQ - huh?",
		speakers: [{ name: "Will Law", company: "Akamai Technologies", image: "/demoqed-2026/will-law.webp" }],
		shortDescription: "Why MoQ Transport needs media formats, and how MSF and CMSF map streaming media onto it.",
		summaryOverview: "Law separates MOQT’s transport responsibilities from what a streaming format defines. He covers MSF catalogs, track metadata, and the media timeline, then shows how CMSF adds CMAF packaging and demonstrates a working player.",
		accentHue: 265,
	},
	{
		slug: "alan-frindell",
		title: "Scaling the OpenMOQ MOQX Relay",
		speakers: [{ name: "Alan Frindell", company: "Atomic Quokka", image: "/demoqed-2026/alan-frindell.webp", imagePosition: "center top" }],
		shortDescription: "How OpenMOQ’s MOQX relay scales fan-out across CPU cores while keeping latency low.",
		summaryOverview: "Frindell compares relay threading designs and measures their tradeoffs in CPU, latency, and subscriber capacity. He explains why per-thread local forwarders scale well and why even copying the payload can help when threads contend for the same cache lines.",
		accentHue: 25,
	},
	{
		slug: "luke-curley",
		title: "Voice AI with MoQ",
		speakers: [{ name: "Luke Curley", company: "moq.pro", image: "/demoqed-2026/luke-curley.webp" }],
		shortDescription: "What voice AI needs from its network, and how MoQ can handle loss without stalling a conversation.",
		summaryOverview: "Curley traces the delays in a voice AI turn and shows how network loss compounds them. His diagrams explore backfilling missing input for transcription, frontfilling synthesized speech, and abandoning old data when returning to real time matters more than delivery.",
		accentHue: 165,
	},
];

const mediaRoot = "https://media.moqalliance.org/demoqed-2026";
const originalBySlug = new Map(originals.map((original) => [original.slug, original]));

const published = import.meta.glob<RecordingContent>("./demoqed-2026-transcripts/*.json", {
	eager: true,
	import: "default",
});

export const demoqedTalks: DemoqedTalk[] = recordings.map((recording, index) => {
	const content = published[`./demoqed-2026-transcripts/${recording.slug}.json`];
	const original = originalBySlug.get(recording.slug);
	if (!content || !original) {
		throw new Error(`Missing transcript or original metadata for "${recording.slug}".`);
	}
	return {
		...recording,
		...content,
		durationSeconds: original.durationSeconds,
		order: index + 1,
		posterUrl: `/demoqed-2026/posters/${recording.slug}.jpg`,
		videoUrl: `${mediaRoot}/v1/${recording.slug}/master-audio-sync.m3u8`,
		captionsUrl: `${mediaRoot}/${recording.slug}.vtt`,
	};
});
