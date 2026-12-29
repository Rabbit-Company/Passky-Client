import PasswordEntropy from "@rabbit-company/password-entropy";
import { QRCode } from "@rabbit-company/qrcode";

import { iconHost, initials } from "../../core/website.ts";
import { h, svg } from "../dom.ts";
import { t, type MessageKey } from "../i18n.ts";

const avatarColors = ["bg-indigo-500", "bg-sky-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-violet-500", "bg-teal-500", "bg-orange-500"];

/** An item's icon from its website, or a colored letter. A login's name, when it has one, picks the letter and color. */
export function avatar(website: string, withIcon: boolean, size = "size-10", name = ""): HTMLElement {
	const label = name.trim();
	const letter = label ? ([...label][0] ?? "?").toUpperCase() : initials(website);
	const seed = label || website;
	const color = avatarColors[[...seed].reduce((sum, character) => sum + character.charCodeAt(0), 0) % avatarColors.length];
	const fallback = h(
		"span",
		{
			class: `flex ${size} shrink-0 items-center justify-center rounded-xl ${color} text-base font-semibold text-white`,
			attrs: { "aria-hidden": "true" },
		},
		letter,
	);
	const host = iconHost(website);

	if (!withIcon || !host) return fallback;

	const image = h("img", {
		class: `${size} shrink-0 rounded-xl bg-white object-contain p-1.5 ring-1 ring-gray-900/10 dark:ring-white/10`,
		alt: "",
		loading: "lazy",
		referrerPolicy: "no-referrer",
		attrs: {
			src: `https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`,
		},
		on: { error: () => image.replaceWith(fallback) },
	});

	return image;
}

const strengthLevels: { minimum: number; label: MessageKey; color: string }[] = [
	{ minimum: 0, label: "strengthVeryWeak", color: "bg-red-500" },
	{ minimum: 40, label: "strengthWeak", color: "bg-orange-500" },
	{ minimum: 60, label: "strengthFair", color: "bg-amber-500" },
	{ minimum: 75, label: "strengthStrong", color: "bg-emerald-500" },
	{ minimum: 100, label: "strengthVeryStrong", color: "bg-emerald-600" },
];

/** How strong a password is. `known` is its exact strength in bits when it is known, such as for a generated passphrase. */
export function strengthOf(
	password: string,
	known?: number | null,
): {
	bits: number;
	level: number;
	label: string;
	color: string;
} {
	const bits = !password ? 0 : (known ?? PasswordEntropy.calculate(password));
	const level = strengthLevels.findLastIndex((candidate) => bits >= candidate.minimum);
	const chosen = strengthLevels[level]!;

	return { bits, level, label: t(chosen.label), color: chosen.color };
}

export function strengthHint(password: string): MessageKey | null {
	if (!password) return null;
	if (password.length < 12) return "hintTooShort";
	if (/(.)\1\1/.test(password)) return "hintRepeats";

	const bits = strengthOf(password).bits;
	if (bits >= 75) return null;
	const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
	return kinds < 3 ? "hintVariety" : "hintLonger";
}

export function strengthMeter(options: { hints?: boolean } = {}): {
	root: HTMLElement;
	update(password: string, known?: number | null): void;
} {
	const bars = strengthLevels.slice(1).map(() =>
		h("span", {
			class: "h-1.5 flex-1 rounded-full bg-gray-200 transition-colors dark:bg-white/10",
		}),
	);
	const label = h("span", {
		class: "w-24 text-right text-xs font-medium text-gray-500 dark:text-gray-400",
	});
	const hint = h("p", {
		class: "mt-1 text-xs text-gray-500 dark:text-gray-400",
	});
	hint.hidden = true;
	const root = h(
		"div",
		{ attrs: { "aria-live": "polite" } },
		h("div", { class: "flex items-center gap-3" }, h("div", { class: "flex flex-1 gap-1" }, bars), label),
		hint,
	);

	const update = (password: string, known?: number | null) => {
		const strength = strengthOf(password, known);
		bars.forEach(
			(bar, index) =>
				(bar.className = `h-1.5 flex-1 rounded-full transition-colors ${password && index < Math.max(strength.level, 1) ? strength.color : "bg-gray-200 dark:bg-white/10"}`),
		);
		label.textContent = password ? strength.label : "";
		const advice = options.hints ? strengthHint(password) : null;
		hint.hidden = advice === null;
		hint.textContent = advice ? t(advice) : "";
	};
	update("");

	return { root, update };
}

export function qrCode(text: string): SVGSVGElement {
	const modules = QRCode.encode(text).toArray();
	const margin = 2;
	const size = modules.length + margin * 2;
	let path = "";

	modules.forEach((row, y) => row.forEach((dark, x) => dark && (path += `M${x + margin} ${y + margin}h1v1h-1z`)));

	return svg(
		"svg",
		{
			viewBox: `0 0 ${size} ${size}`,
			class: "size-48 rounded-lg bg-white",
			"shape-rendering": "crispEdges",
			role: "img",
			"aria-label": "QR code",
		},
		svg("path", { d: path, fill: "#030712" }),
	);
}
