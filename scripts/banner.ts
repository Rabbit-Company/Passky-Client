// Draws the Snap Store banner from the icon and the dark vault screenshot:
//   bun run banner   writes snap/local/banner.png (3:1, upload it under Listing on snapcraft.io)
// Run bun run screenshots first when the interface changed. Needs rsvg-convert.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const width = 2160;
const height = 720;
const tagline = ["Your passwords, passkeys and keys", "in one encrypted vault"];

const dataUri = (path: string, type: string) => `data:${type};base64,${readFileSync(join(root, path)).toString("base64")}`;

/** The banner as SVG. The text and icon stay in the middle 1800 pixels, which narrow screens still show. */
export function bannerSvg(icon: string, screenshot: string): string {
	const shot = { x: 1150, y: 130, width: 1040, height: 650 };
	return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
	<defs>
		<linearGradient id="background" x1="0" y1="0" x2="1" y2="1">
			<stop offset="0" stop-color="#151c4f"/>
			<stop offset="0.55" stop-color="#1f2f8a"/>
			<stop offset="1" stop-color="#2a43b8"/>
		</linearGradient>
		<radialGradient id="glow" cx="0.72" cy="0.55" r="0.45">
			<stop offset="0" stop-color="#6d83ff" stop-opacity="0.45"/>
			<stop offset="1" stop-color="#6d83ff" stop-opacity="0"/>
		</radialGradient>
		<clipPath id="rounded">
			<rect x="${shot.x}" y="${shot.y}" width="${shot.width}" height="${shot.height}" rx="22"/>
		</clipPath>
		<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
			<feDropShadow dx="0" dy="24" stdDeviation="30" flood-color="#05081f" flood-opacity="0.6"/>
		</filter>
	</defs>
	<rect width="${width}" height="${height}" fill="url(#background)"/>
	<rect width="${width}" height="${height}" fill="url(#glow)"/>
	<g transform="rotate(-3 ${shot.x + shot.width / 2} ${shot.y + shot.height / 2})">
		<rect x="${shot.x}" y="${shot.y}" width="${shot.width}" height="${shot.height}" rx="22" fill="#0b0f24" filter="url(#shadow)"/>
		<image x="${shot.x}" y="${shot.y}" width="${shot.width}" height="${shot.height}" preserveAspectRatio="xMidYMin slice" clip-path="url(#rounded)" xlink:href="${screenshot}"/>
		<rect x="${shot.x}" y="${shot.y}" width="${shot.width}" height="${shot.height}" rx="22" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2"/>
	</g>
	<image x="190" y="190" width="150" height="150" xlink:href="${icon}"/>
	<text x="375" y="300" font-family="Adwaita Sans, Cantarell, Inter, Noto Sans, sans-serif" font-size="112" font-weight="700" fill="#ffffff">Passky</text>
	${tagline
		.map(
			(line, index) =>
				`<text x="196" y="${440 + index * 62}" font-family="Adwaita Sans, Cantarell, Inter, Noto Sans, sans-serif" font-size="48" font-weight="500" fill="#c7d0ff">${line}</text>`,
		)
		.join("\n\t")}
</svg>
`;
}

if (import.meta.main) {
	const svg = bannerSvg(dataUri("flatpak/com.rabbit_company.passky.svg", "image/svg+xml"), dataUri("docs/images/vault-dark.png", "image/png"));
	const folder = join(root, "snap", "local");
	mkdirSync(folder, { recursive: true });
	const output = join(folder, "banner.png");
	const temporary = mkdtempSync(join(tmpdir(), "passky-banner-"));
	const svgPath = join(temporary, "banner.svg");
	writeFileSync(svgPath, svg);
	const result = Bun.spawnSync(["rsvg-convert", "--width", String(width), "--height", String(height), "--output", output, svgPath]);
	rmSync(temporary, { recursive: true, force: true });
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	const size = statSync(output).size;
	if (size > 2 * 1024 * 1024) throw new Error(`The banner is ${size} bytes. The Snap Store takes at most 2 MB.`);
	console.log(`Wrote snap/local/banner.png (${width}x${height}, ${Math.round(size / 1024)} KB).`);
}
