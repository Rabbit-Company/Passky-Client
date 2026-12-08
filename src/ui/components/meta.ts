import { cx, h } from "../dom.ts";

/**
 * Parts with a thin bar between them. Each part draws its bar on its left, and the row is pulled left by one
 * bar and gap and clipped, so a part that wraps to the start of a line never shows a bar there. A centered row
 * cannot be pulled left, so there only the first part leaves its bar out.
 */
export function metaLine(parts: (string | null | undefined)[], className = ""): HTMLElement {
	const shown = parts.filter((part): part is string => !!part);
	// How the parts line up belongs on the row of parts, everything else on the paragraph.
	const layout = className.split(/\s+/).filter((name) => /^(justify-|flex-nowrap$)/.test(name));
	const centered = layout.includes("justify-center");

	return h(
		"p",
		{ class: cx("min-w-0 overflow-hidden", className) },
		h(
			"span",
			{
				class: cx(
					!centered && "-ml-[calc(0.5rem+1px)]",
					"flex min-w-0 items-center gap-x-2 gap-y-0.5",
					!layout.includes("flex-nowrap") && "flex-wrap",
					...layout,
				),
			},
			shown.map((part) =>
				h(
					"span",
					{
						class: cx(
							"flex min-w-0 items-center gap-2 before:h-3 before:w-px before:shrink-0 before:bg-current before:opacity-30 before:content-['']",
							centered && "first:before:hidden",
						),
					},
					h("span", { class: "min-w-0 truncate" }, part),
				),
			),
		),
	);
}
