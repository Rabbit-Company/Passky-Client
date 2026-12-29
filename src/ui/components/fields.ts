import { cx, h, replace, type Child } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";

/** A compact field swaps the padding instead of adding to it, because the stylesheet order decides between two paddings, not the class order. */
const compactInputClass = (compact: boolean | undefined) => (compact ? inputClass.replace(" py-2 ", " py-1.5 ") : inputClass);

export const inputClass =
	"block w-full rounded-lg bg-white px-3 py-2 text-base text-gray-900 outline-1 -outline-offset-1 outline-gray-300 placeholder:text-gray-400 focus:outline-2 focus:-outline-offset-2 focus:outline-indigo-600 sm:text-sm/6 dark:bg-white/5 dark:text-white dark:outline-white/10 dark:placeholder:text-gray-500 dark:focus:outline-indigo-500 aria-invalid:outline-red-500";

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${(counter += 1)}`;

export interface FieldOptions {
	label: string;
	name: string;
	type?: "text" | "email" | "url" | "password" | "search" | "tel" | "date";
	value?: string;
	placeholder?: string;
	hint?: string;
	autocomplete?: string;
	required?: boolean;
	multiline?: boolean;
	monospace?: boolean;
	inputMode?: "text" | "numeric" | "email" | "url" | "tel";
	maxLength?: number;
	showOptional?: boolean;
	compact?: boolean;
	hintOnFocus?: boolean;
}

export interface Field<T extends HTMLInputElement | HTMLTextAreaElement = HTMLInputElement | HTMLTextAreaElement> {
	root: HTMLElement;
	input: T;
	value(): string;
	setError(message: string | null): void;
}

function wrap(
	options: FieldOptions,
	id: string,
	control: HTMLElement,
): {
	root: HTMLElement;
	setError: (message: string | null) => void;
	describedBy: string;
} {
	const hintId = `${id}-hint`;
	const shownHint = options.compact ? "" : (options.hint ?? "");
	const hintClass = cx("mt-1.5 text-sm text-gray-500 dark:text-gray-400", options.hintOnFocus && "hidden group-focus-within:block");
	const hint = h("p", { id: hintId, class: hintClass }, shownHint);
	hint.hidden = !shownHint;

	const label = h(
		"label",
		{
			htmlFor: id,
			class: options.compact ? "sr-only" : "flex items-baseline justify-between text-sm/6 font-medium text-gray-900 dark:text-white",
		},
		options.label,
		options.required === false && options.showOptional !== false
			? h("span", { class: "text-xs font-normal text-gray-500 dark:text-gray-400" }, t("optional"))
			: null,
	);

	const root = h("div", { class: options.hintOnFocus ? "group" : "" }, label, h("div", { class: options.compact ? "" : "mt-1.5" }, control), hint);

	const setError = (message: string | null) => {
		const input = root.querySelector("input, textarea");
		input?.setAttribute("aria-invalid", String(message !== null));
		hint.hidden = !message && !shownHint;
		hint.className = message ? (options.compact ? "mt-1 text-xs text-red-600 dark:text-red-400" : "mt-1.5 text-sm text-red-600 dark:text-red-400") : hintClass;
		hint.textContent = message ?? shownHint;
	};

	return { root, setError, describedBy: hintId };
}

export function textField(options: FieldOptions): Field {
	const id = nextId(options.name);
	const common = {
		id,
		name: options.name,
		value: options.value ?? "",
		placeholder: options.placeholder ?? (options.compact ? options.label : ""),
		required: options.required ?? true,
		autocomplete: options.autocomplete ?? "off",
		spellcheck: false,
		class: cx(compactInputClass(options.compact), options.monospace && "font-mono", options.multiline && "min-h-24 resize-y"),
		attrs: {
			"aria-describedby": `${id}-hint`,
			autocapitalize: "off",
			inputmode: options.inputMode,
			maxlength: options.maxLength,
		},
	};

	const input = options.multiline ? h("textarea", { ...common, rows: 4 }) : h("input", { ...common, type: options.type ?? "text" });
	const { root, setError } = wrap(options, id, input);

	return { root, input, value: () => input.value, setError };
}

/** The button beside a password field that fills in a generated password. */
export function generateButton(label = t("generate")): HTMLButtonElement {
	return h(
		"button",
		{
			type: "button",
			title: label,
			class: "rounded-md p-1.5 text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400",
			attrs: { "aria-label": label },
		},
		icon("sparkles", "size-5"),
	);
}

export function passwordField(
	options: FieldOptions & {
		onInput?: (value: string) => void;
		extra?: HTMLElement;
	},
): Field<HTMLInputElement> & { reveal(show: boolean): void } {
	const id = nextId(options.name);
	const input = h("input", {
		id,
		name: options.name,
		type: "password",
		value: options.value ?? "",
		placeholder: options.placeholder ?? (options.compact ? options.label : ""),
		required: options.required ?? true,
		autocomplete: options.autocomplete ?? "current-password",
		spellcheck: false,
		class: cx(compactInputClass(options.compact), "pr-20", !options.compact && "font-mono"),
		attrs: {
			"aria-describedby": `${id}-hint`,
			autocapitalize: "off",
			maxlength: options.maxLength,
		},
		on: options.onInput ? { input: () => options.onInput!(input.value) } : {},
	});

	const toggle = h("button", {
		type: "button",
		class: "rounded-md p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200",
	});

	const reveal = (show: boolean) => {
		input.type = show ? "text" : "password";
		toggle.title = show ? t("hide") : t("show");
		toggle.setAttribute("aria-label", toggle.title);
		toggle.setAttribute("aria-pressed", String(show));
		replace(toggle, icon(show ? "eye-slash" : "eye", "size-5"));
	};

	toggle.addEventListener("click", () => reveal(input.type === "password"));
	reveal(false);

	const control = h(
		"div",
		{ class: "relative" },
		input,
		h("div", { class: "absolute inset-y-0 right-1 flex items-center gap-0.5" }, options.extra ?? null, toggle),
	);
	const { root, setError } = wrap(options, id, control);

	return { root, input, value: () => input.value, setError, reveal };
}

export function selectField<T extends string | number>(options: {
	label: string;
	name: string;
	value: T;
	choices: { value: T; label: string }[];
	stacked?: boolean;
	/** Smaller, with the label only for screen readers. */
	compact?: boolean;
	onChange: (value: T) => void;
}): HTMLElement {
	const id = nextId(options.name);
	const select = h(
		"select",
		{
			id,
			name: options.name,
			class: cx(
				compactInputClass(options.compact),
				"col-start-1 row-start-1 cursor-pointer appearance-none pr-8 scheme-light dark:scheme-dark dark:*:bg-gray-800",
			),
			on: {
				change: () => {
					const chosen = options.choices.find((choice) => String(choice.value) === select.value);
					if (chosen) options.onChange(chosen.value);
				},
			},
		},
		options.choices.map((choice) =>
			h(
				"option",
				{
					value: String(choice.value),
					selected: choice.value === options.value,
				},
				choice.label,
			),
		),
	);
	select.value = String(options.value);

	return h(
		"div",
		{ class: options.compact ? "" : options.stacked ? "space-y-1.5" : "flex items-center justify-between gap-4" },
		h(
			"label",
			{
				htmlFor: id,
				class: options.compact ? "sr-only" : "text-sm font-medium text-gray-900 dark:text-white",
			},
			options.label,
		),
		h(
			"div",
			{ class: options.stacked || options.compact ? "grid w-full grid-cols-1" : "grid w-44 shrink-0 grid-cols-1" },
			select,
			icon("chevron-down", "pointer-events-none col-start-1 row-start-1 mr-2.5 size-4 self-center justify-self-end text-gray-500 dark:text-gray-400"),
		),
	);
}

export function switchControl(options: { label?: string; labelledBy?: string; checked: boolean; onChange: (checked: boolean) => void }): HTMLButtonElement {
	const knob = h("span", {
		class: "pointer-events-none inline-block size-5 rounded-full bg-white shadow-sm ring-0 transition-transform",
	});
	const control = h("button", {
		type: "button",
		class: "relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors",
		attrs: {
			role: "switch",
			"aria-labelledby": options.labelledBy,
			"aria-label": options.label,
		},
	});
	control.append(knob);

	let checked = options.checked;
	const render = () => {
		control.setAttribute("aria-checked", String(checked));
		control.classList.toggle("bg-indigo-600", checked);
		control.classList.toggle("bg-gray-200", !checked);
		control.classList.toggle("dark:bg-white/10", !checked);
		knob.classList.toggle("translate-x-5", checked);
		knob.classList.toggle("translate-x-0", !checked);
	};

	control.addEventListener("click", () => {
		checked = !checked;
		render();
		options.onChange(checked);
	});
	render();

	return control;
}

export function toggle(options: { label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void }): HTMLElement {
	const id = nextId("toggle");
	const control = switchControl({
		labelledBy: `${id}-label`,
		checked: options.checked,
		onChange: options.onChange,
	});

	return h(
		"div",
		{ class: "flex items-center justify-between gap-4" },
		h(
			"div",
			{},
			h(
				"p",
				{
					id: `${id}-label`,
					class: "text-sm font-medium text-gray-900 dark:text-white",
				},
				options.label,
			),
			options.description ? h("p", { class: "mt-0.5 text-sm text-gray-500 dark:text-gray-400" }, options.description) : null,
		),
		control,
	);
}

export function checkbox(options: { label: Child; name: string; checked?: boolean }): { root: HTMLElement; input: HTMLInputElement } {
	const id = nextId(options.name);
	const input = h("input", {
		id,
		name: options.name,
		type: "checkbox",
		checked: options.checked ?? false,
		class: "mt-0.5 size-4 shrink-0 cursor-pointer rounded border-gray-300 accent-indigo-600",
	});

	return {
		root: h("div", { class: "flex items-start gap-3" }, input, h("label", { htmlFor: id, class: "text-sm text-gray-700 dark:text-gray-300" }, options.label)),
		input,
	};
}

export function formError(): {
	root: HTMLElement;
	show(message: string | null): void;
} {
	const text = h("p", { class: "text-sm" });
	const root = h(
		"div",
		{
			class: "flex gap-3 rounded-lg bg-red-50 p-3 text-red-700 dark:bg-red-500/10 dark:text-red-300",
			attrs: { role: "alert" },
		},
		icon("exclamation-triangle", "size-5 shrink-0"),
		text,
	);
	root.hidden = true;

	return {
		root,
		show(message) {
			root.hidden = message === null;
			text.textContent = message ?? "";
		},
	};
}
