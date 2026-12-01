import { cx, h } from "../dom.ts";

export function metaLine(
  parts: (string | null | undefined)[],
  className = "",
): HTMLElement {
  const shown = parts.filter((part): part is string => !!part);

  return h(
    "p",
    {
      class: cx(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5",
        className,
      ),
    },
    shown.flatMap((part, index) => [
      index > 0
        ? h("span", {
            class: "h-3 w-px shrink-0 bg-current opacity-30",
            attrs: { "aria-hidden": "true" },
          })
        : null,
      h("span", { class: "min-w-0 truncate" }, part),
    ]),
  );
}
