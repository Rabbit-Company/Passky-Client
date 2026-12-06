import logo from "../assets/logo.svg" with { type: "text" };
import { svg } from "../ui/dom.ts";

const shape = /<path class="cls-4" d="([^"]+)"/.exec(logo)?.[1] ?? "";
if (!shape) throw new Error("Passky logo path is missing");

export function brandMark(): SVGSVGElement {
	return svg(
		"svg",
		{ viewBox: "0 0 2400 2400", "aria-hidden": "true", focusable: "false" },
		svg(
			"defs",
			{},
			svg(
				"linearGradient",
				{ id: "passky-brand-gradient", x1: 1787.7739, y1: 717.6735, x2: 703.8149, y2: 2025.4936, gradientUnits: "userSpaceOnUse" },
				svg("stop", { offset: ".1513", "stop-color": "#648fff" }),
				svg("stop", { offset: ".4191", "stop-color": "#3f66ff" }),
				svg("stop", { offset: "1", "stop-color": "#1c36ff" }),
			),
		),
		svg("path", { d: shape, fill: "url(#passky-brand-gradient)" }),
	);
}
