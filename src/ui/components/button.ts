import { cx, h } from "../dom.ts";
import { icon, type IconName } from "../icons.ts";

export type ButtonVariant = "primary" | "soft" | "secondary" | "danger" | "ghost" | "danger-ghost";

export interface ButtonOptions {
	label: string;
	variant?: ButtonVariant;
	icon?: IconName;
	iconOnly?: boolean;
	type?: "button" | "submit";
	size?: "sm" | "md" | "lg";
	full?: boolean;
	disabled?: boolean;
	onClick?: (event: MouseEvent) => void;
}

const variants: Record<ButtonVariant, string> = {
	primary: "bg-indigo-600 text-white shadow-xs hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400",
	soft: "bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200 ring-inset hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/30 dark:hover:bg-indigo-500/25",
	secondary:
		"bg-white text-gray-900 shadow-xs ring-1 ring-gray-300 ring-inset hover:bg-gray-50 dark:bg-white/5 dark:text-white dark:ring-white/10 dark:hover:bg-white/10",
	danger: "bg-red-600 text-white shadow-xs hover:bg-red-500 dark:bg-red-500 dark:hover:bg-red-400",
	ghost: "text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-white",
	"danger-ghost": "text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-500/10 dark:hover:text-red-300",
};

const sizes = {
	sm: "gap-1.5 rounded-md px-2.5 py-1.5 text-sm",
	md: "gap-2 rounded-lg px-3.5 py-2 text-sm",
	lg: "gap-2 rounded-lg px-4 py-2.5 text-base",
};

export function button(options: ButtonOptions): HTMLButtonElement {
	const size = options.size ?? "md";
	// A large icon button is a square as tall as a text field, so it lines up next to one.
	const largeSquare = options.iconOnly && size === "lg";
	const square = options.iconOnly ? (size === "sm" ? "p-1.5" : "p-2") : "";

	return h(
		"button",
		{
			type: options.type ?? "button",
			disabled: options.disabled ?? false,
			title: options.iconOnly ? options.label : "",
			attrs: { "aria-label": options.iconOnly ? options.label : undefined },
			class: cx(
				"inline-flex shrink-0 cursor-pointer items-center justify-center font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
				largeSquare ? "size-10 rounded-lg" : sizes[size],
				!largeSquare && square,
				options.full && "w-full",
				variants[options.variant ?? "primary"],
			),
			on: options.onClick ? { click: options.onClick } : {},
		},
		options.icon ? icon(options.icon, size === "lg" ? "size-5" : "size-4") : null,
		options.iconOnly ? null : options.label,
	);
}

export function setBusy(element: HTMLButtonElement, busy: boolean, label?: string): void {
	element.disabled = busy;
	element.setAttribute("aria-busy", String(busy));
	if (label !== undefined) {
		const text = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
		if (text) text.textContent = label;
	}
}
