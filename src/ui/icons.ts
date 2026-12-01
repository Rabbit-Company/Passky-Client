import { svg } from "./dom.ts";
import { iconPaths, type IconName } from "./icons.generated.ts";

export type { IconName };

export function icon(name: IconName, className = "size-5"): SVGSVGElement {
  const paths = iconPaths[name].map((d) =>
    svg("path", { d, "stroke-linecap": "round", "stroke-linejoin": "round" }),
  );

  return svg(
    "svg",
    {
      class: className,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.5,
      "aria-hidden": "true",
    },
    ...paths,
  );
}
