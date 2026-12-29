import { generatorLimits, passphraseLimits, type GeneratorKind, type GeneratorOptions, type PassphraseSeparator } from "../../core/generator.ts";
import { cx, h, replace } from "../dom.ts";
import { t, type MessageKey } from "../i18n.ts";

type Flag = "uppercase" | "numbers" | "symbols" | "capitalize" | "wordNumber";

const passwordFlags: { key: Flag; label: string; name: MessageKey }[] = [
	{ key: "uppercase", label: "A-Z", name: "uppercase" },
	{ key: "numbers", label: "0-9", name: "numbers" },
	{ key: "symbols", label: "!@#", name: "symbols" },
];

const passphraseFlags: { key: Flag; label: string; name: MessageKey }[] = [
	{ key: "capitalize", label: "Aa", name: "capitalize" },
	{ key: "wordNumber", label: "0-9", name: "wordNumber" },
];

/** Separators that are a visible character show it. A space and no separator show their name. */
const separators: { value: PassphraseSeparator; symbol?: string; name: MessageKey }[] = [
	{ value: "-", symbol: "-", name: "separatorHyphen" },
	{ value: ".", symbol: ".", name: "separatorDot" },
	{ value: "_", symbol: "_", name: "separatorUnderscore" },
	{ value: " ", name: "separatorSpace" },
	{ value: "", name: "separatorNone" },
];

const kinds: { value: GeneratorKind; name: MessageKey }[] = [
	{ value: "password", name: "generatorPassword" },
	{ value: "passphrase", name: "generatorPassphrase" },
];

const chipClass = (on: boolean, extra = "") =>
	cx(
		"rounded-lg px-3 py-1.5 text-sm font-semibold ring-1 transition-colors ring-inset",
		extra,
		on
			? "bg-indigo-600 text-white ring-indigo-600 dark:bg-indigo-500 dark:ring-indigo-500"
			: "text-gray-500 ring-gray-300 hover:bg-gray-50 dark:text-gray-400 dark:ring-white/15 dark:hover:bg-white/5",
	);

export function generatorControls(
	initial: GeneratorOptions,
	onChange: (options: GeneratorOptions) => void,
	maxLength: number = generatorLimits.max,
): { root: HTMLElement; options(): GeneratorOptions } {
	const options = { ...initial };
	const changed = () => onChange({ ...options });

	const slider = (name: string, label: MessageKey, key: "length" | "words", min: number, max: number) => {
		const value = h("output", { class: "w-9 text-right text-sm font-semibold tabular-nums" }, String(options[key]));
		const input = h("input", {
			type: "range",
			name,
			min: String(min),
			max: String(Math.max(min, max)),
			value: String(options[key]),
			class: "min-w-0 flex-1 cursor-pointer accent-indigo-600",
			attrs: { "aria-label": t(label) },
			on: {
				input: () => {
					options[key] = Number(input.value);
					value.textContent = input.value;
					changed();
				},
			},
		});
		return h("div", { class: "flex items-center gap-3" }, h("span", { class: "text-sm font-medium text-gray-700 dark:text-gray-300" }, t(label)), input, value);
	};

	const chip = (flag: { key: Flag; label: string; name: MessageKey }) => {
		const element = h("button", { type: "button", title: t(flag.name), attrs: { "aria-label": t(flag.name) } }, flag.label);
		const render = () => {
			element.setAttribute("aria-pressed", String(options[flag.key]));
			element.className = chipClass(options[flag.key], "min-w-14 font-mono");
		};
		element.addEventListener("click", () => {
			options[flag.key] = !options[flag.key];
			render();
			changed();
		});
		render();
		return element;
	};

	/** A row of buttons where exactly one is chosen, read out as radio buttons. */
	const choice = <T>(label: MessageKey, items: { value: T; text: string; name: string }[], current: () => T, choose: (value: T) => void, extra = "") => {
		const buttons = items.map((item) =>
			h(
				"button",
				{
					type: "button",
					title: item.name,
					attrs: { role: "radio", "aria-label": item.name },
					on: {
						click: () => {
							choose(item.value);
							render();
						},
					},
				},
				item.text,
			),
		);
		const render = () =>
			buttons.forEach((button, index) => {
				const on = items[index]!.value === current();
				button.setAttribute("aria-checked", String(on));
				button.className = chipClass(on, extra);
			});
		render();
		return h("div", { class: "flex flex-wrap gap-2", attrs: { role: "radiogroup", "aria-label": t(label) } }, buttons);
	};

	const body = h("div", { class: "space-y-3" });
	const renderBody = () =>
		replace(
			body,
			...(options.kind === "passphrase"
				? [
						slider("generator-words", "words", "words", passphraseLimits.min, passphraseLimits.max),
						h("div", { class: "flex flex-wrap gap-2", attrs: { role: "group", "aria-label": t("generatorOptions") } }, passphraseFlags.map(chip)),
						choice(
							"separator",
							separators.map((item) => ({ value: item.value, text: item.symbol ?? t(item.name), name: t(item.name) })),
							() => options.separator,
							(separator) => {
								options.separator = separator;
								changed();
							},
							"min-w-10 font-mono",
						),
					]
				: [
						slider("generator-length", "length", "length", generatorLimits.min, maxLength),
						h("div", { class: "flex flex-wrap gap-2", attrs: { role: "group", "aria-label": t("characters") } }, passwordFlags.map(chip)),
					]),
		);

	const kindSwitch = choice(
		"generatorKind",
		kinds.map((kind) => ({ value: kind.value, text: t(kind.name), name: t(kind.name) })),
		() => options.kind,
		(kind) => {
			if (options.kind === kind) return;
			options.kind = kind;
			renderBody();
			changed();
		},
		"flex-1",
	);
	kindSwitch.classList.replace("flex-wrap", "flex-nowrap");

	renderBody();
	const root = h("div", { class: "space-y-3" }, kindSwitch, body);

	return { root, options: () => ({ ...options }) };
}

/** Colors digits and symbols. For a passphrase it also lets a line break after each separator, so words stay whole. */
export function coloredPassword(password: string, words = false): HTMLElement[] {
	return [...password].flatMap((character) => {
		const letter = /[a-z]/i.test(character);
		const span = h(
			"span",
			{
				class: /\d/.test(character) ? "text-indigo-600 dark:text-indigo-400" : letter ? "" : "text-rose-600 dark:text-rose-400",
			},
			character,
		);
		return words && !letter && !/\d/.test(character) ? [span, h("wbr")] : [span];
	});
}
