import type { WindowControls } from "../../platform/platform.ts";
import { h, svg } from "../dom.ts";
import { t } from "../i18n.ts";

const glyphs = {
  minimize: ["M1 5.5h9"],
  maximize: ["M1.5 1.5h8v8h-8z"],
  restore: ["M3.5 1.5h6v6", "M1.5 3.5h6v6h-6z"],
  close: ["M1.5 1.5l8 8", "M9.5 1.5l-8 8"],
} as const;

function glyph(name: keyof typeof glyphs): SVGSVGElement {
  return svg(
    "svg",
    {
      viewBox: "0 0 11 11",
      class: "size-2.5",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1",
      "aria-hidden": "true",
    },
    ...glyphs[name].map((d) => svg("path", { d })),
  );
}

function control(
  label: string,
  name: keyof typeof glyphs,
  onClick: () => void,
  danger = false,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      title: label,
      tabIndex: -1,
      class: danger
        ? "flex h-full w-11 items-center justify-center text-gray-600 transition-colors hover:bg-red-600 hover:text-white active:bg-red-700 dark:text-gray-300"
        : "flex h-full w-11 items-center justify-center text-gray-600 transition-colors hover:bg-gray-100 active:bg-gray-200 dark:text-gray-300 dark:hover:bg-white/10 dark:active:bg-white/5",
      attrs: { "aria-label": label },
      on: { click: onClick },
    },
    glyph(name),
  );
}

export function titleBar(controls: WindowControls): HTMLElement {
  const update = async () => {
    const maximized = await controls.isMaximized().catch(() => false);
    const label = maximized ? t("windowRestore") : t("windowMaximize");
    maximize.title = label;
    maximize.setAttribute("aria-label", label);
    maximize.replaceChildren(glyph(maximized ? "restore" : "maximize"));
  };
  const maximize = control(
    t("windowMaximize"),
    "maximize",
    () => void controls.toggleMaximize(),
  );
  window.addEventListener("resize", () => void update());
  void update();

  return h(
    "header",
    {
      class:
        "flex h-8 shrink-0 items-stretch border-b border-gray-200 bg-white select-none dark:border-white/10 dark:bg-gray-900",
      attrs: { "data-title-bar": "" },
    },
    h("div", { class: "flex-1", attrs: { "data-tauri-drag-region": "" } }),
    h(
      "div",
      { class: "flex" },
      control(t("windowMinimize"), "minimize", () => void controls.minimize()),
      maximize,
      control(t("windowClose"), "close", () => void controls.close(), true),
    ),
  );
}
