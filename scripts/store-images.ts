// Draws the store images from the icon and the screenshots:
//   bun run store-images   writes
//     snap/local/banner.png                 Snap Store banner (3:1), upload it under Listing on snapcraft.io
//     docs/store/chromium/screenshot-*.png  Chrome Web Store screenshots (1280x800)
//     docs/store/chromium/small-tile.png    Chrome Web Store small promo tile (440x280)
//     docs/store/chromium/marquee.png       Chrome Web Store marquee promo tile (1400x560)
//     fastlane/metadata/android/en-US/images/  Google Play and F-Droid feature graphic (1024x500), phone screenshots
//                                              (1080x1920) and 7 and 10 inch tablet screenshots (1920x1080, 2560x1440)
//     docs/store/microsoft/                 Microsoft Store screenshots (2560x1600), poster art (1440x2160), box art
//                                           (2160x2160) and app tile icon (300x300)
// Run bun run screenshots first when the interface changed. Needs rsvg-convert and ImageMagick.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const font = "Adwaita Sans, Cantarell, Inter, Noto Sans, sans-serif";
const darkest = "#151c4f";

interface Picture {
	href: string;
	width: number;
	height: number;
	/** The part of the picture to show, in its own pixels. */
	crop?: { x: number; y: number; width: number; height: number };
}

interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

function dataUri(path: string, type: string): string {
	return `data:${type};base64,${readFileSync(join(root, path)).toString("base64")}`;
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let ids = 0;

/** The brand gradient with a soft glow around a point given in fractions of the size. */
function background(width: number, height: number, glow: { x: number; y: number }): string {
	const id = ++ids;
	return `<defs>
		<linearGradient id="background${id}" x1="0" y1="0" x2="1" y2="1">
			<stop offset="0" stop-color="${darkest}"/>
			<stop offset="0.55" stop-color="#1f2f8a"/>
			<stop offset="1" stop-color="#2a43b8"/>
		</linearGradient>
		<radialGradient id="glow${id}" cx="${glow.x}" cy="${glow.y}" r="0.45">
			<stop offset="0" stop-color="#6d83ff" stop-opacity="0.45"/>
			<stop offset="1" stop-color="#6d83ff" stop-opacity="0"/>
		</radialGradient>
	</defs>
	<rect width="${width}" height="${height}" fill="url(#background${id})"/>
	<rect width="${width}" height="${height}" fill="url(#glow${id})"/>`;
}

/** A screenshot with rounded corners, a thin edge and a shadow, optionally tilted. */
function screenshot(picture: Picture, box: Box, radius: number, tilt = 0): string {
	const id = ++ids;
	const crop = picture.crop ?? { x: 0, y: 0, width: picture.width, height: picture.height };
	const rect = `x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="${radius}"`;
	return `<defs>
		<clipPath id="rounded${id}"><rect ${rect}/></clipPath>
		<filter id="shadow${id}" x="-20%" y="-20%" width="140%" height="140%">
			<feDropShadow dx="0" dy="${radius}" stdDeviation="${radius * 1.4}" flood-color="#05081f" flood-opacity="0.6"/>
		</filter>
	</defs>
	<g transform="rotate(${tilt} ${box.x + box.width / 2} ${box.y + box.height / 2})">
		<rect ${rect} fill="#0b0f24" filter="url(#shadow${id})"/>
		<g clip-path="url(#rounded${id})">
			<svg x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" viewBox="${crop.x} ${crop.y} ${crop.width} ${crop.height}" preserveAspectRatio="xMidYMin slice">
				<image width="${picture.width}" height="${picture.height}" xlink:href="${picture.href}"/>
			</svg>
		</g>
		<rect ${rect} fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2"/>
	</g>`;
}

function text(content: string, x: number, y: number, size: number, options: { weight?: number; color?: string; anchor?: string } = {}): string {
	return `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${options.weight ?? 500}" fill="${options.color ?? "#ffffff"}" text-anchor="${options.anchor ?? "start"}">${escape(content)}</text>`;
}

function svg(width: number, height: number, body: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${body}\n</svg>\n`;
}

/** The icon, the name and up to two lines of tagline. */
function brand(icon: string, x: number, y: number, scale: number, tagline: string[]): string {
	return [
		`<image x="${x}" y="${y}" width="${150 * scale}" height="${150 * scale}" xlink:href="${icon}"/>`,
		text("Passky", x + 185 * scale, y + 110 * scale, 112 * scale, { weight: 700 }),
		...tagline.map((line, index) => text(line, x + 6 * scale, y + (250 + index * 62) * scale, 48 * scale, { color: "#c7d0ff" })),
	].join("\n");
}

/** A Chrome Web Store screenshot: a caption over a large screenshot that runs off the bottom edge. */
function captioned(caption: string, picture: Picture): string {
	const width = 1280;
	const height = 800;
	const shot = { x: 120, y: 150, width: 1040, height: 1040 * ((picture.crop?.height ?? picture.height) / (picture.crop?.width ?? picture.width)) };
	return svg(
		width,
		height,
		[background(width, height, { x: 0.5, y: 0.6 }), text(caption, width / 2, 96, 46, { weight: 700, anchor: "middle" }), screenshot(picture, shot, 16)].join(
			"\n",
		),
	);
}

/** A Chrome Web Store screenshot of the toolbar popup next to a caption. */
function popup(caption: string[], detail: string[], picture: Picture): string {
	const width = 1280;
	const height = 800;
	return svg(
		width,
		height,
		[
			background(width, height, { x: 0.72, y: 0.5 }),
			...caption.map((line, index) => text(line, 120, 300 + index * 62, 52, { weight: 700 })),
			...detail.map((line, index) => text(line, 122, 300 + caption.length * 62 + 40 + index * 42, 30, { color: "#c7d0ff" })),
			screenshot(picture, { x: 760, y: 70, width: 400, height: 640 }, 18),
		].join("\n"),
	);
}

export interface StoreImage {
	path: string;
	width: number;
	height: number;
	svg: string;
}

export function storeImages(): StoreImage[] {
	const icon = dataUri("flatpak/com.rabbit_company.passky.svg", "image/svg+xml");
	const picture = (path: string, width: number, height: number, crop?: Picture["crop"]): Picture => ({ href: dataUri(path, "image/png"), width, height, crop });
	const vaultDark = picture("docs/images/vault-dark.png", 2560, 1600);
	const vaultLight = picture("docs/images/vault-light.png", 2560, 1600);
	const sharing = picture("docs/images/sharing-dark.png", 2560, 1600);
	const sharingLight = picture("docs/images/sharing-light.png", 2560, 1600);
	const compactDark = picture("docs/images/compact-dark.png", 800, 1280);
	const compactLight = picture("docs/images/compact-light.png", 800, 1280);
	// The Flathub screenshot without its window frame.
	const generator = picture("flatpak/screenshots/generator.png", 2104, 1498, { x: 52, y: 120, width: 2000, height: 1250 });

	const banner = (() => {
		const width = 2160;
		const height = 720;
		return svg(
			width,
			height,
			[
				background(width, height, { x: 0.72, y: 0.55 }),
				screenshot(vaultDark, { x: 1150, y: 130, width: 1040, height: 650 }, 22, -3),
				brand(icon, 190, 190, 1, ["Your passwords, passkeys and keys", "in one encrypted vault"]),
			].join("\n"),
		);
	})();

	const marquee = (() => {
		const width = 1400;
		const height = 560;
		return svg(
			width,
			height,
			[
				background(width, height, { x: 0.75, y: 0.55 }),
				screenshot(vaultDark, { x: 720, y: 110, width: 800, height: 500 }, 18, -3),
				brand(icon, 100, 150, 0.72, ["Your passwords, passkeys and keys", "in one encrypted vault"]),
			].join("\n"),
		);
	})();

	const featureGraphic = (() => {
		const width = 1024;
		const height = 500;
		return svg(
			width,
			height,
			[
				background(width, height, { x: 0.75, y: 0.55 }),
				screenshot(compactDark, { x: 640, y: 70, width: 300, height: 480 }, 16, -3),
				brand(icon, 70, 120, 0.62, ["Your passwords, passkeys", "and keys in one vault"]),
			].join("\n"),
		);
	})();

	const smallTile = (() => {
		const width = 440;
		const height = 280;
		return svg(
			width,
			height,
			[
				background(width, height, { x: 0.5, y: 0.4 }),
				`<image x="${width / 2 - 48}" y="48" width="96" height="96" xlink:href="${icon}"/>`,
				text("Passky", width / 2, 196, 52, { weight: 700, anchor: "middle" }),
				text("Secure password manager", width / 2, 236, 22, { color: "#c7d0ff", anchor: "middle" }),
			].join("\n"),
		);
	})();

	/** A picture filling the whole image, cropped where it has a crop. */
	const full = (picture: Picture, width: number, height: number, align = "xMidYMid") => {
		const crop = picture.crop ?? { x: 0, y: 0, width: picture.width, height: picture.height };
		return svg(
			width,
			height,
			`<svg width="${width}" height="${height}" viewBox="${crop.x} ${crop.y} ${crop.width} ${crop.height}" preserveAspectRatio="${align} slice"><image width="${picture.width}" height="${picture.height}" xlink:href="${picture.href}"/></svg>`,
		);
	};

	/** A Google Play phone screenshot: a caption over the compact window. Play takes only 9:16. */
	const phone = (caption: string[], picture: Picture) => {
		const width = 1080;
		const height = 1920;
		return svg(
			width,
			height,
			[
				background(width, height, { x: 0.5, y: 0.65 }),
				...caption.map((line, index) => text(line, width / 2, 190 + index * 84, 68, { weight: 700, anchor: "middle" })),
				screenshot(picture, { x: 120, y: 440, width: 840, height: 1344 }, 36),
			].join("\n"),
		);
	};

	/** The icon and the name in the middle, for the Microsoft Store logos. */
	const centeredBrand = (width: number, iconSize: number, iconY: number, nameSize: number, tagline: string[], taglineSize: number) =>
		[
			`<image x="${width / 2 - iconSize / 2}" y="${iconY}" width="${iconSize}" height="${iconSize}" xlink:href="${icon}"/>`,
			text("Passky", width / 2, iconY + iconSize + nameSize * 1.25, nameSize, { weight: 700, anchor: "middle" }),
			...tagline.map((line, index) =>
				text(line, width / 2, iconY + iconSize + nameSize * 1.25 + taglineSize * (1.9 + index * 1.35), taglineSize, { color: "#c7d0ff", anchor: "middle" }),
			),
		].join("\n");

	const poster = (() => {
		const width = 1440;
		const height = 2160;
		return svg(
			width,
			height,
			[
				background(width, height, { x: 0.5, y: 0.7 }),
				centeredBrand(width, 240, 170, 150, ["Your passwords, passkeys", "and keys in one vault"], 66),
				screenshot(compactDark, { x: 320, y: 1000, width: 800, height: 1280 }, 32),
			].join("\n"),
		);
	})();

	const boxArt = (() => {
		const size = 2160;
		return svg(size, size, [background(size, size, { x: 0.5, y: 0.4 }), centeredBrand(size, 760, 470, 260, [], 0)].join("\n"));
	})();

	const tileIcon = (() => {
		const size = 300;
		return svg(size, size, [background(size, size, { x: 0.5, y: 0.4 }), `<image x="45" y="45" width="210" height="210" xlink:href="${icon}"/>`].join("\n"));
	})();

	const chromium = "docs/store/chromium";
	const microsoft = "docs/store/microsoft";
	const fdroid = "fastlane/metadata/android/en-US/images";
	return [
		{ path: "snap/local/banner.png", width: 2160, height: 720, svg: banner },
		{ path: `${chromium}/screenshot-1-vault.png`, width: 1280, height: 800, svg: captioned("Everything in one encrypted vault", vaultDark) },
		{
			path: `${chromium}/screenshot-2-popup.png`,
			width: 1280,
			height: 800,
			svg: popup(["Fill in logins", "from the toolbar"], ["Logins, two factor codes and", "payment cards, on any website"], compactDark),
		},
		{ path: `${chromium}/screenshot-3-sharing.png`, width: 1280, height: 800, svg: captioned("Share folders with people you verified", sharing) },
		{ path: `${chromium}/screenshot-4-generator.png`, width: 1280, height: 800, svg: captioned("Strong passwords in one click", generator) },
		{ path: `${chromium}/screenshot-5-light.png`, width: 1280, height: 800, svg: captioned("Light or dark, as you like", vaultLight) },
		{ path: `${chromium}/small-tile.png`, width: 440, height: 280, svg: smallTile },
		{ path: `${chromium}/marquee.png`, width: 1400, height: 560, svg: marquee },
		{ path: `${fdroid}/featureGraphic.png`, width: 1024, height: 500, svg: featureGraphic },
		{ path: `${fdroid}/phoneScreenshots/1-vault-dark.png`, width: 1080, height: 1920, svg: phone(["Everything in one", "encrypted vault"], compactDark) },
		{ path: `${fdroid}/phoneScreenshots/2-vault-light.png`, width: 1080, height: 1920, svg: phone(["Light or dark,", "as you like"], compactLight) },
		// Tablets get the wide layout. Play takes only 16:9, so the bottom of the window is cut off.
		...(
			[
				["sevenInchScreenshots", 1920, 1080],
				["tenInchScreenshots", 2560, 1440],
			] as const
		).flatMap(([folder, width, height]) =>
			(
				[
					["1-vault", vaultDark],
					["2-sharing", sharing],
					["3-generator", generator],
					["4-light", vaultLight],
				] as const
			).map(([name, picture]) => ({ path: `${fdroid}/${folder}/${name}.png`, width, height, svg: full(picture, width, height, "xMidYMin") })),
		),
		{ path: `${microsoft}/screenshot-1-vault.png`, width: 2560, height: 1600, svg: full(vaultDark, 2560, 1600) },
		{ path: `${microsoft}/screenshot-2-sharing.png`, width: 2560, height: 1600, svg: full(sharing, 2560, 1600) },
		{ path: `${microsoft}/screenshot-3-generator.png`, width: 2560, height: 1600, svg: full(generator, 2560, 1600) },
		{ path: `${microsoft}/screenshot-4-light.png`, width: 2560, height: 1600, svg: full(vaultLight, 2560, 1600) },
		{ path: `${microsoft}/screenshot-5-sharing-light.png`, width: 2560, height: 1600, svg: full(sharingLight, 2560, 1600) },
		{ path: `${microsoft}/poster-art.png`, width: 1440, height: 2160, svg: poster },
		{ path: `${microsoft}/box-art.png`, width: 2160, height: 2160, svg: boxArt },
		{ path: `${microsoft}/app-tile-icon.png`, width: 300, height: 300, svg: tileIcon },
	];
}

function run(command: string[]): void {
	const result = Bun.spawnSync(command);
	if (result.exitCode !== 0) throw new Error(`${command[0]} failed: ${result.stderr.toString()}`);
}

if (import.meta.main) {
	const temporary = mkdtempSync(join(tmpdir(), "passky-store-"));
	try {
		for (const image of storeImages()) {
			const output = join(root, image.path);
			mkdirSync(dirname(output), { recursive: true });
			const svgPath = join(temporary, "image.svg");
			const rendered = join(temporary, "image.png");
			writeFileSync(svgPath, image.svg);
			run(["rsvg-convert", "--width", String(image.width), "--height", String(image.height), "--output", rendered, svgPath]);
			// The stores want 24-bit PNG without an alpha channel.
			run(["magick", rendered, "-background", darkest, "-alpha", "remove", "-alpha", "off", `PNG24:${output}`]);
			const size = statSync(output).size;
			if (size > 2 * 1024 * 1024) throw new Error(`${image.path} is ${size} bytes. The stores take at most 2 MB.`);
			console.log(`Wrote ${image.path} (${image.width}x${image.height}, ${Math.round(size / 1024)} KB).`);
		}
	} finally {
		rmSync(temporary, { recursive: true, force: true });
	}
}
