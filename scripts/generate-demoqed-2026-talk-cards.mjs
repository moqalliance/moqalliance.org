import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import twitterText from "twitter-text";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fontDirectory = path.join(root, "scripts", "fonts");
const campaignFile = process.argv[2] ?? "campaigns/demoqed-2026-talks.json";

// Force Pango to use Fontconfig with the repo's bundled Anton + DM Mono fonts
// so output is deterministic across macOS and Linux.
process.env.PANGOCAIRO_BACKEND = "fc";
process.env.FONTCONFIG_FILE = "fonts.conf";
process.env.FONTCONFIG_PATH = fontDirectory;

const { default: sharp } = await import("sharp");
const campaign = JSON.parse(await readFile(path.resolve(root, campaignFile), "utf8"));
const outputDirectory = path.resolve(root, campaign.outputDirectory);
const campaignsDirectory = path.join(root, "campaigns");
const publicDirectory = path.join(root, "public");
const srcDirectory = path.join(root, "src");
const markerName = ".social-campaign.json";
const generationDirectory = `${outputDirectory}.tmp-${process.pid}`;
const backupDirectory = `${outputDirectory}.backup-${process.pid}`;

// Safety guard: talk cards must live in a dedicated source folder inside the repo,
// strictly outside public/ and src/ route trees so they are never published on the site.
if (
	outputDirectory === publicDirectory ||
	outputDirectory.startsWith(`${publicDirectory}${path.sep}`)
) {
	throw new Error("Talk card outputDirectory must be outside public/");
}
if (
	outputDirectory === srcDirectory ||
	outputDirectory.startsWith(`${srcDirectory}${path.sep}`)
) {
	throw new Error("Talk card outputDirectory must be outside src/");
}
if (!outputDirectory.startsWith(`${campaignsDirectory}${path.sep}`)) {
	throw new Error("Talk card outputDirectory must be a subfolder inside campaigns/");
}

const escapeXml = (value) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");

const formatOrder = (order) => String(order).padStart(2, "0");

const formatTimestamp = (seconds) => {
	const clamped = Math.max(0, Math.floor(seconds));
	const hours = Math.floor(clamped / 3600);
	const minutes = Math.floor((clamped % 3600) / 60);
	const secs = clamped % 60;
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
	}
	return `${minutes}:${String(secs).padStart(2, "0")}`;
};

const textLines = ({ lines, x, y, size, lineHeight, family, fill, weight = 400, letterSpacing = 0 }) =>
	lines
		.map(
			(line, index) =>
				`<text x="${x}" y="${y + index * lineHeight}" fill="${fill}" font-family="${family}" font-size="${size}" font-weight="${weight}"${letterSpacing ? ` letter-spacing="${letterSpacing}"` : ""}>${escapeXml(line)}</text>`,
		)
		.join("");

const hashtags = (items) => items.map((item) => `#${item}`).join(" ");
const xMetrics = (copy) => twitterText.parseTweet(copy);
const speakerNames = (card, conjunction = " and ") =>
	card.speakers.map((speaker) => speaker.name).join(conjunction);
const talkUrl = (card) =>
	`${campaign.event.siteOrigin}${campaign.event.playlistPath}/${encodeURIComponent(card.slug)}`;

// Official MoQ Alliance circular Q-dots emblem (from public/logo.svg, viewBox 0 0 64 64)
const moqEmblem = ({ x, y, size, color }) => {
	const scale = size / 64;
	return `
	<g transform="translate(${x}, ${y}) scale(${scale})">
		<circle cx="32" cy="10" r="5" fill="${color}"/>
		<circle cx="47.56" cy="16.44" r="5" fill="${color}"/>
		<circle cx="54" cy="32" r="5" fill="${color}"/>
		<circle cx="32" cy="54" r="5" fill="${color}"/>
		<circle cx="16.44" cy="47.56" r="5" fill="${color}"/>
		<circle cx="10" cy="32" r="5" fill="${color}"/>
		<circle cx="16.44" cy="16.44" r="5" fill="${color}"/>
		<line x1="42.17" y1="42.17" x2="52.78" y2="52.78" stroke="${color}" stroke-width="10" stroke-linecap="round"/>
	</g>`;
};

const brand = ({ x, y, size, accent }) => `
	<text x="${x}" y="${y}" font-family="Anton" font-size="${size}" font-weight="400" letter-spacing="2">
		<tspan fill="${campaign.theme.paper}">${escapeXml(campaign.brand.prefix)}</tspan><tspan fill="${accent}">${escapeXml(campaign.brand.highlight)}</tspan><tspan fill="${campaign.theme.paper}">${escapeXml(campaign.brand.suffix)}</tspan>
	</text>`;

const makeXCopy = (card) =>
	`Watch "${card.title}" by ${speakerNames(card)} (${card.company}) from ${campaign.event.name}.

${card.summary}

${talkUrl(card)}

${hashtags(campaign.campaign.xHashtags)}`;

const makeLinkedInCopy = (card) =>
	`Watch "${card.title}" by ${speakerNames(card)} of ${card.company} from ${campaign.event.name} (${formatTimestamp(card.durationSeconds)}).

${card.summary}

Watch the talk and explore chapters + transcript: ${talkUrl(card)}

${hashtags(campaign.campaign.linkedinHashtags)}`;

const measureText = async ({ text, size, family, weight = 400, letterSpacing = 0 }) => {
	const svg = `<svg width="2400" height="320" xmlns="http://www.w3.org/2000/svg"><text x="10" y="${Math.round(size * 1.4)}" font-family="${family}" font-size="${size}" font-weight="${weight}" letter-spacing="${letterSpacing}">${escapeXml(text)}</text></svg>`;
	const { info } = await sharp(Buffer.from(svg))
		.trim()
		.png()
		.toBuffer({ resolveWithObject: true });
	return { width: info.width, height: info.height };
};

const stillGeometry = (platform) =>
	platform === "x"
		? { left: 70, top: 158, width: 1060, height: 596 }
		: { left: 622, top: 136, width: 528, height: 297 };

const makeBackground = ({ width, height, accent, watermarkSize, watermarkY, glowCx, glowCy }) => `
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
	<defs>
		<radialGradient id="glow" cx="${glowCx}" cy="${glowCy}" r="68%">
			<stop offset="0" stop-color="${accent}" stop-opacity="0.18"/>
			<stop offset="0.48" stop-color="#14121a" stop-opacity="0.72"/>
			<stop offset="1" stop-color="${campaign.theme.ink}"/>
		</radialGradient>
		<pattern id="lines" width="42" height="42" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
			<line x1="0" y1="0" x2="0" y2="42" stroke="${campaign.theme.paper}" stroke-opacity="0.025" stroke-width="2"/>
		</pattern>
	</defs>
	<rect width="${width}" height="${height}" fill="${campaign.theme.ink}"/>
	<rect width="${width}" height="${height}" fill="url(#glow)"/>
	<rect width="${width}" height="${height}" fill="url(#lines)"/>
	<circle cx="${width - 36}" cy="56" r="245" fill="none" stroke="${accent}" stroke-opacity="0.11" stroke-width="68"/>
	<text x="${width - 14}" y="${watermarkY}" fill="${campaign.theme.paper}" fill-opacity="0.026" font-family="Anton" font-size="${watermarkSize}" font-weight="400" text-anchor="end">MOQ</text>
</svg>`;

const xLayoutPositions = (card) => {
	const layout = card.layouts.x;
	const lineCount = layout.titleLines.length;
	const hasSummary = layout.summaryLines.length > 0;
	let titleY;
	if (lineCount === 1) {
		titleY = 838;
	} else if (lineCount === 2) {
		titleY = hasSummary ? 822 : 842;
	} else {
		titleY = 826;
	}
	const titleBottom = titleY + (lineCount - 1) * layout.lineHeight;
	const summaryY = lineCount === 1 ? titleBottom + 46 : titleBottom + 36;
	const summaryLineHeight = 30;
	const summaryBottom = hasSummary
		? summaryY + (layout.summaryLines.length - 1) * summaryLineHeight
		: titleBottom;
	return { titleY, titleBottom, summaryY, summaryLineHeight, summaryBottom };
};

const linkedInLayoutPositions = (card) => {
	const layout = card.layouts.linkedin;
	const lineCount = layout.titleLines.length;
	const hasSummary = layout.summaryLines.length > 0;
	const titleY = lineCount === 3 ? 186 : 204;
	const titleBottom = titleY + (lineCount - 1) * layout.lineHeight;
	const summaryY = lineCount === 3 ? titleBottom + 42 : titleBottom + 48;
	const summaryLineHeight = 27;
	const summaryBottom = hasSummary
		? summaryY + (layout.summaryLines.length - 1) * summaryLineHeight
		: titleBottom;
	return { titleY, titleBottom, summaryY, summaryLineHeight, summaryBottom };
};

const makeXOverlay = (card, frame) => {
	const layout = card.layouts.x;
	const pos = xLayoutPositions(card);
	const displayedNames = speakerNames(card, " + ").toUpperCase();
	const speakerSize = layout.speakerSize ?? 62;
	const orderLabel = `${formatOrder(card.order)}/${formatOrder(campaign.cards.length)}`;
	const durationLabel = formatTimestamp(card.durationSeconds);

	const summarySvg = layout.summaryLines.length
		? textLines({
				lines: layout.summaryLines,
				x: 70,
				y: pos.summaryY,
				size: 22,
				lineHeight: pos.summaryLineHeight,
				family: "DM Mono",
				fill: campaign.theme.copy,
				weight: 400,
			})
		: "";

	const ctaWidth = 200;
	const ctaHeight = 40;
	const ctaX = frame.left + 18;
	const ctaY = frame.top + frame.height - ctaHeight - 18;

	const durationBadgeW = durationLabel.length <= 4 ? 76 : 88;
	const durationBadgeX = frame.left + frame.width - durationBadgeW - 18;
	const badgeY = frame.top + 18;

	return `
<svg width="1200" height="1200" viewBox="0 0 1200 1200" xmlns="http://www.w3.org/2000/svg">
	<defs>
		<linearGradient id="stillFade" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0" stop-color="${campaign.theme.ink}" stop-opacity="0"/>
			<stop offset="1" stop-color="${campaign.theme.ink}" stop-opacity="0.62"/>
		</linearGradient>
	</defs>

	${brand({ x: 70, y: 92, size: 68, accent: card.accent })}
	<text x="72" y="132" fill="${card.accent}" font-family="DM Mono" font-size="20" font-weight="500" letter-spacing="3">${escapeXml(`${campaign.campaign.label} · ${orderLabel}`)}</text>

	<text x="1074" y="74" fill="${campaign.theme.paper}" font-family="DM Mono" font-size="21" font-weight="400" text-anchor="end">${escapeXml(`${campaign.event.dateShort} / ${campaign.event.location.toUpperCase()}`)}</text>
	<text x="1074" y="106" fill="${campaign.theme.muted}" font-family="DM Mono" font-size="18" font-weight="400" text-anchor="end">${escapeXml(campaign.event.subject)}</text>
	${moqEmblem({ x: 1090, y: 60, size: 40, color: campaign.theme.paper })}

	<rect x="${frame.left}" y="${frame.top + frame.height - 96}" width="${frame.width}" height="96" fill="url(#stillFade)"/>
	<rect x="${frame.left}" y="${frame.top}" width="${frame.width}" height="${frame.height}" fill="none" stroke="${card.accent}" stroke-width="4"/>

	<rect x="${durationBadgeX}" y="${badgeY}" width="${durationBadgeW}" height="34" rx="4" fill="${campaign.theme.ink}" fill-opacity="0.82" stroke="${campaign.theme.paper}" stroke-opacity="0.22" stroke-width="1"/>
	<text x="${durationBadgeX + durationBadgeW / 2}" y="${badgeY + 23}" fill="${campaign.theme.paper}" font-family="DM Mono" font-size="17" font-weight="500" text-anchor="middle">${escapeXml(durationLabel)}</text>

	<rect x="${ctaX}" y="${ctaY}" width="${ctaWidth}" height="${ctaHeight}" rx="4" fill="${card.accent}"/>
	<polygon points="${ctaX + 18},${ctaY + 11} ${ctaX + 18},${ctaY + 29} ${ctaX + 33},${ctaY + 20}" fill="${campaign.theme.ink}"/>
	<text x="${ctaX + 44}" y="${ctaY + 27}" fill="${campaign.theme.ink}" font-family="DM Mono" font-size="19" font-weight="500" letter-spacing="2">${escapeXml(campaign.campaign.cta)}</text>

	${textLines({
		lines: layout.titleLines,
		x: 70,
		y: pos.titleY,
		size: layout.titleSize,
		lineHeight: layout.lineHeight,
		family: "Anton",
		fill: campaign.theme.paper,
		weight: 400,
	})}

	${summarySvg}

	<line x1="70" y1="980" x2="1130" y2="980" stroke="${campaign.theme.paper}" stroke-opacity="0.24" stroke-width="2"/>
	<line x1="70" y1="980" x2="230" y2="980" stroke="${card.accent}" stroke-width="4"/>

	<text x="70" y="1052" fill="${campaign.theme.paper}" font-family="Anton" font-size="${speakerSize}" font-weight="400">${escapeXml(displayedNames)}</text>
	<text x="72" y="1094" fill="${card.accent}" font-family="DM Mono" font-size="25" font-weight="500" letter-spacing="2.5">${escapeXml(card.company.toUpperCase())}</text>

	<text x="70" y="1148" fill="${campaign.theme.muted}" font-family="DM Mono" font-size="21" font-weight="400">${escapeXml(campaign.event.venueShort)}</text>
	<text x="1130" y="1148" fill="${campaign.theme.paper}" font-family="DM Mono" font-size="21" font-weight="400" text-anchor="end">${escapeXml(campaign.event.displayUrl)}</text>
</svg>`;
};

const makeLinkedInOverlay = (card, frame) => {
	const layout = card.layouts.linkedin;
	const pos = linkedInLayoutPositions(card);
	const displayedNames = speakerNames(card, " + ").toUpperCase();
	const speakerSize = layout.speakerSize ?? 52;
	const orderLabel = `${formatOrder(card.order)}/${formatOrder(campaign.cards.length)}`;
	const durationLabel = formatTimestamp(card.durationSeconds);

	const summarySvg = layout.summaryLines.length
		? textLines({
				lines: layout.summaryLines,
				x: 50,
				y: pos.summaryY,
				size: 18,
				lineHeight: pos.summaryLineHeight,
				family: "DM Mono",
				fill: campaign.theme.copy,
				weight: 400,
			})
		: "";

	const ctaWidth = 156;
	const ctaHeight = 32;
	const ctaX = frame.left + 14;
	const ctaY = frame.top + frame.height - ctaHeight - 14;

	const durationBadgeW = durationLabel.length <= 4 ? 64 : 74;
	const durationBadgeX = frame.left + frame.width - durationBadgeW - 14;
	const badgeY = frame.top + 14;

	return `
<svg width="1200" height="627" viewBox="0 0 1200 627" xmlns="http://www.w3.org/2000/svg">
	<defs>
		<linearGradient id="stillFade" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0" stop-color="${campaign.theme.ink}" stop-opacity="0"/>
			<stop offset="1" stop-color="${campaign.theme.ink}" stop-opacity="0.62"/>
		</linearGradient>
	</defs>

	${brand({ x: 50, y: 72, size: 54, accent: card.accent })}
	<text x="52" y="106" fill="${card.accent}" font-family="DM Mono" font-size="17" font-weight="500" letter-spacing="2.5">${escapeXml(`${campaign.campaign.label} · ${orderLabel}`)}</text>

	<text x="1102" y="60" fill="${campaign.theme.paper}" font-family="DM Mono" font-size="19" font-weight="400" text-anchor="end">${escapeXml(`${campaign.event.dateShort} / ${campaign.event.location.toUpperCase()}`)}</text>
	<text x="1102" y="88" fill="${campaign.theme.muted}" font-family="DM Mono" font-size="16" font-weight="400" text-anchor="end">${escapeXml(campaign.event.subject)}</text>
	${moqEmblem({ x: 1116, y: 49, size: 34, color: campaign.theme.paper })}

	${textLines({
		lines: layout.titleLines,
		x: 50,
		y: pos.titleY,
		size: layout.titleSize,
		lineHeight: layout.lineHeight,
		family: "Anton",
		fill: campaign.theme.paper,
		weight: 400,
	})}

	${summarySvg}

	<rect x="${frame.left}" y="${frame.top + frame.height - 64}" width="${frame.width}" height="64" fill="url(#stillFade)"/>
	<rect x="${frame.left}" y="${frame.top}" width="${frame.width}" height="${frame.height}" fill="none" stroke="${card.accent}" stroke-width="4"/>

	<rect x="${durationBadgeX}" y="${badgeY}" width="${durationBadgeW}" height="28" rx="4" fill="${campaign.theme.ink}" fill-opacity="0.82" stroke="${campaign.theme.paper}" stroke-opacity="0.22" stroke-width="1"/>
	<text x="${durationBadgeX + durationBadgeW / 2}" y="${badgeY + 19}" fill="${campaign.theme.paper}" font-family="DM Mono" font-size="15" font-weight="500" text-anchor="middle">${escapeXml(durationLabel)}</text>

	<rect x="${ctaX}" y="${ctaY}" width="${ctaWidth}" height="${ctaHeight}" rx="4" fill="${card.accent}"/>
	<polygon points="${ctaX + 14},${ctaY + 9} ${ctaX + 14},${ctaY + 23} ${ctaX + 26},${ctaY + 16}" fill="${campaign.theme.ink}"/>
	<text x="${ctaX + 35}" y="${ctaY + 22}" fill="${campaign.theme.ink}" font-family="DM Mono" font-size="15" font-weight="500" letter-spacing="1.5">${escapeXml(campaign.campaign.cta)}</text>

	<line x1="50" y1="464" x2="1150" y2="464" stroke="${campaign.theme.paper}" stroke-opacity="0.24" stroke-width="2"/>
	<line x1="50" y1="464" x2="592" y2="464" stroke="${card.accent}" stroke-width="4"/>

	<text x="50" y="534" fill="${campaign.theme.paper}" font-family="Anton" font-size="${speakerSize}" font-weight="400">${escapeXml(displayedNames)}</text>
	<text x="52" y="578" fill="${card.accent}" font-family="DM Mono" font-size="22" font-weight="500" letter-spacing="2">${escapeXml(card.company.toUpperCase())}</text>
	<text x="1150" y="578" fill="${campaign.theme.paper}" font-family="DM Mono" font-size="20" font-weight="400" text-anchor="end">${escapeXml(campaign.event.displayUrl)}</text>
</svg>`;
};

const prepareStill = async (card, width, height) => {
	const stillPath = path.resolve(root, card.still);
	const pipeline = sharp(stillPath);
	if (card.stillCrop) {
		pipeline.extract(card.stillCrop);
	}
	return pipeline
		.resize(width, height, {
			fit: "cover",
			position: card.stillPosition ?? "centre",
			kernel: sharp.kernel.lanczos3,
		})
		.modulate({ brightness: 1.04, saturation: 1.07 })
		.linear(1.06, -8)
		.sharpen({ sigma: 0.6 })
		.png()
		.toBuffer();
};

const validateCampaign = async () => {
	if (campaign.schemaVersion !== 1) throw new Error("Unsupported talk campaign schemaVersion");
	if (campaign.cards?.length !== 8) throw new Error("Expected exactly 8 DEMOQED 2026 talk cards");
	if (campaign.campaign.xHashtags.length > 2) throw new Error("X campaigns may use at most 2 hashtags");
	if (
		campaign.campaign.linkedinHashtags.length < 3 ||
		campaign.campaign.linkedinHashtags.length > 5
	) {
		throw new Error("LinkedIn campaigns must use 3 to 5 hashtags");
	}

	const slugs = new Set();
	for (const card of campaign.cards) {
		if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(card.slug)) {
			throw new Error(`Invalid slug: ${card.slug}`);
		}
		if (slugs.has(card.slug)) throw new Error(`Duplicate slug: ${card.slug}`);
		slugs.add(card.slug);

		const realStill = await realpath(path.resolve(root, card.still));
		if (!realStill.startsWith(`${path.join(publicDirectory, "demoqed-2026", "posters")}${path.sep}`)) {
			throw new Error(`${card.slug}: still must come from verified posters under public/demoqed-2026/posters/`);
		}

		// Verify title lines reconstruct the exact talk title (case-insensitive whitespace normalized)
		const normalizedTitle = card.title.toUpperCase().replace(/\s+/g, " ").trim();
		for (const platform of ["x", "linkedin"]) {
			const joined = card.layouts[platform].titleLines.join(" ").replace(/\s+/g, " ").trim();
			if (joined !== normalizedTitle) {
				throw new Error(
					`${card.slug} (${platform}) titleLines mismatch:\n  got:      "${joined}"\n  expected: "${normalizedTitle}"`,
				);
			}
		}

		const xCopy = makeXCopy(card);
		const linkedInCopy = makeLinkedInCopy(card);
		const parsedX = xMetrics(xCopy);
		if (!parsedX.valid) {
			throw new Error(`${card.slug}: X copy exceeds 280 weighted characters (${parsedX.weightedLength})`);
		}
		if (linkedInCopy.length > 3000) {
			throw new Error(`${card.slug}: LinkedIn copy exceeds 3,000 characters (${linkedInCopy.length})`);
		}
		if (linkedInCopy.split("\n", 1)[0].length > 150) {
			throw new Error(
				`${card.slug}: LinkedIn opening line exceeds 150 characters (${linkedInCopy.split("\n", 1)[0].length})`,
			);
		}
	}
};

const validateGeometry = async () => {
	const xUrl = await measureText({ text: campaign.event.displayUrl, size: 21, family: "DM Mono" });
	const xVenue = await measureText({ text: campaign.event.venueShort, size: 21, family: "DM Mono" });
	if (70 + xVenue.width + 36 > 1130 - xUrl.width) {
		throw new Error("X venue overlaps event URL");
	}

	const liUrl = await measureText({ text: campaign.event.displayUrl, size: 20, family: "DM Mono" });

	for (const card of campaign.cards) {
		const displayedNames = speakerNames(card, " + ").toUpperCase();
		const orderLabel = `${formatOrder(card.order)}/${formatOrder(campaign.cards.length)}`;
		const checks = [
			{
				label: "X kicker",
				text: `${campaign.campaign.label} · ${orderLabel}`,
				size: 20,
				family: "DM Mono",
				weight: 500,
				letterSpacing: 3,
				maxWidth: 480,
			},
			...card.layouts.x.titleLines.map((text) => ({
				label: "X title",
				text,
				size: card.layouts.x.titleSize,
				family: "Anton",
				weight: 400,
				maxWidth: 1060,
			})),
			...card.layouts.x.summaryLines.map((text) => ({
				label: "X summary",
				text,
				size: 22,
				family: "DM Mono",
				weight: 400,
				maxWidth: 1060,
			})),
			{
				label: "X speaker name",
				text: displayedNames,
				size: card.layouts.x.speakerSize ?? 62,
				family: "Anton",
				weight: 400,
				maxWidth: 1060,
			},
			...card.layouts.linkedin.titleLines.map((text) => ({
				label: "LinkedIn title",
				text,
				size: card.layouts.linkedin.titleSize,
				family: "Anton",
				weight: 400,
				maxWidth: 542,
			})),
			...card.layouts.linkedin.summaryLines.map((text) => ({
				label: "LinkedIn summary",
				text,
				size: 18,
				family: "DM Mono",
				weight: 400,
				maxWidth: 542,
			})),
			{
				label: "LinkedIn speaker name",
				text: displayedNames,
				size: card.layouts.linkedin.speakerSize ?? 52,
				family: "Anton",
				weight: 400,
				maxWidth: 1090,
			},
		];

		for (const check of checks) {
			const measured = await measureText(check);
			if (measured.width > check.maxWidth) {
				throw new Error(
					`${card.slug} ${check.label} "${check.text}" is ${measured.width}px wide; max ${check.maxWidth}px`,
				);
			}
		}

		const xPos = xLayoutPositions(card);
		if (xPos.titleY - card.layouts.x.titleSize * 0.78 < 766) {
			throw new Error(`${card.slug}: X title overlaps video frame`);
		}
		if (xPos.summaryBottom > 956) {
			throw new Error(`${card.slug}: X copy (${xPos.summaryBottom}) exceeds vertical region (max 956)`);
		}

		const liPos = linkedInLayoutPositions(card);
		if (liPos.titleY - card.layouts.linkedin.titleSize * 0.78 < 134) {
			throw new Error(`${card.slug}: LinkedIn title overlaps header`);
		}
		if (liPos.summaryBottom > 438) {
			throw new Error(`${card.slug}: LinkedIn copy (${liPos.summaryBottom}) exceeds vertical region (max 438)`);
		}

		const liCompany = await measureText({
			text: card.company.toUpperCase(),
			size: 22,
			family: "DM Mono",
			weight: 500,
			letterSpacing: 2,
		});
		if (52 + liCompany.width + 36 > 1150 - liUrl.width) {
			throw new Error(`${card.slug}: LinkedIn company overlaps event URL`);
		}
	}
};

const renderCard = async ({ card, platform }) => {
	const isX = platform === "x";
	const width = 1200;
	const height = isX ? 1200 : 627;
	const frame = stillGeometry(platform);
	const stillBuffer = await prepareStill(card, frame.width, frame.height);
	const background = makeBackground({
		width,
		height,
		accent: card.accent,
		watermarkSize: isX ? 360 : 250,
		watermarkY: isX ? 965 : 605,
		glowCx: isX ? "72%" : "78%",
		glowCy: isX ? "34%" : "42%",
	});
	const overlay = isX ? makeXOverlay(card, frame) : makeLinkedInOverlay(card, frame);
	const outPath = path.join(generationDirectory, platform, `${card.slug}.png`);

	await sharp(Buffer.from(background))
		.composite([
			{ input: stillBuffer, left: frame.left, top: frame.top },
			{ input: Buffer.from(overlay), left: 0, top: 0 },
		])
		.png({ compressionLevel: 9 })
		.toFile(outPath);
};

const makeCopyDocument = () => {
	const sections = campaign.cards.map((card) => {
		const xCopy = makeXCopy(card);
		const linkedInCopy = makeLinkedInCopy(card);
		const names = speakerNames(card);
		const duration = formatTimestamp(card.durationSeconds);

		const xAlt = `Square ${campaign.event.name} talk recording card (${formatOrder(card.order)}/08, ${duration}) for ${names} of ${card.company}. Features a ${card.stillAlt}, framed in ${card.accentName} with a Watch Talk badge on a black background with DEMOQED and MoQ Alliance branding, and cream headline text reading "${card.title}".`;
		const linkedInAlt = `Landscape ${campaign.event.name} talk recording card (${formatOrder(card.order)}/08, ${duration}) for ${names} of ${card.company}. Features a ${card.stillAlt}, framed in ${card.accentName} with a Watch Talk badge alongside cream headline text reading "${card.title}" on a black background with DEMOQED and MoQ Alliance branding.`;

		if (xAlt.length > 1000) throw new Error(`${card.slug}: X alt text exceeds 1,000 characters`);
		if (linkedInAlt.length > 1000) throw new Error(`${card.slug}: LinkedIn alt text exceeds 1,000 characters`);

		return `## ${formatOrder(card.order)}. ${names} / ${card.company}

- **Slug:** \`${card.slug}\`
- **Talk URL:** ${talkUrl(card)}
- **Runtime:** ${duration}

### X (${xMetrics(xCopy).weightedLength}/280 weighted characters)

${xCopy}

**Image:** \`x/${card.slug}.png\` (1200x1200)

**Alt text:** ${xAlt}

### LinkedIn (${linkedInCopy.length}/3,000 characters)

${linkedInCopy}

**Image:** \`linkedin/${card.slug}.png\` (1200x627)

**Alt text:** ${linkedInAlt}`;
	});

	return `# ${campaign.event.name} ${campaign.campaign.name}

Generated from \`${campaignFile}\` via \`scripts/generate-demoqed-2026-talk-cards.mjs\`.
These ready-to-share social cards live in source control outside \`public/\` and site routes and are intentionally not linked on the website.

${sections.join("\n\n---\n\n")}
`;
};

await validateCampaign();
await validateGeometry();

const markerPath = path.join(outputDirectory, markerName);
const outputEntry = await lstat(outputDirectory).catch((error) => {
	if (error.code === "ENOENT") return null;
	throw error;
});
if (outputEntry?.isSymbolicLink()) {
	throw new Error("Talk card outputDirectory cannot be a symbolic link");
}
const outputExists = Boolean(outputEntry);

if (outputExists) {
	const marker = JSON.parse(
		await readFile(markerPath, "utf8").catch((error) => {
			if (error.code === "ENOENT") {
				throw new Error(`Refusing to replace unowned output directory: ${campaign.outputDirectory}`);
			}
			throw error;
		}),
	);
	if (marker.campaignId !== campaign.id) {
		throw new Error(`Output directory belongs to campaign ${marker.campaignId}`);
	}
}

await rm(generationDirectory, { recursive: true, force: true });
await rm(backupDirectory, { recursive: true, force: true });
await Promise.all([
	mkdir(path.join(generationDirectory, "x"), { recursive: true }),
	mkdir(path.join(generationDirectory, "linkedin"), { recursive: true }),
]);

try {
	await Promise.all(
		campaign.cards.flatMap((card) => [
			renderCard({ card, platform: "x" }),
			renderCard({ card, platform: "linkedin" }),
		]),
	);

	await Promise.all([
		writeFile(path.join(generationDirectory, "copy.md"), makeCopyDocument()),
		writeFile(
			path.join(generationDirectory, markerName),
			`${JSON.stringify({ campaignId: campaign.id, generator: "scripts/generate-demoqed-2026-talk-cards.mjs" }, null, 2)}\n`,
		),
	]);

	if (outputExists) await rename(outputDirectory, backupDirectory);
	try {
		await rename(generationDirectory, outputDirectory);
	} catch (error) {
		if (outputExists) await rename(backupDirectory, outputDirectory);
		throw error;
	}
	await rm(backupDirectory, { recursive: true, force: true });
} catch (error) {
	await rm(generationDirectory, { recursive: true, force: true });
	throw error;
}

console.log(
	`Generated ${campaign.cards.length} X (1200x1200) and ${campaign.cards.length} LinkedIn (1200x627) talk cards in ${path.relative(root, outputDirectory)}`,
);
