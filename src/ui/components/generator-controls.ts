import {
  generatorLimits,
  type GeneratorOptions,
} from "../../core/generator.ts";
import { cx, h } from "../dom.ts";
import { t } from "../i18n.ts";

type Flag = "uppercase" | "numbers" | "symbols";

const flags: {
  key: Flag;
  label: string;
  name: "uppercase" | "numbers" | "symbols";
}[] = [
  { key: "uppercase", label: "A-Z", name: "uppercase" },
  { key: "numbers", label: "0-9", name: "numbers" },
  { key: "symbols", label: "!@#", name: "symbols" },
];

export function generatorControls(
  initial: GeneratorOptions,
  onChange: (options: GeneratorOptions) => void,
): { root: HTMLElement; options(): GeneratorOptions } {
  const options = { ...initial };
  const lengthValue = h(
    "output",
    { class: "w-9 text-right text-sm font-semibold tabular-nums" },
    String(options.length),
  );

  const slider = h("input", {
    type: "range",
    name: "generator-length",
    min: String(generatorLimits.min),
    max: String(generatorLimits.max),
    value: String(options.length),
    class: "min-w-0 flex-1 cursor-pointer accent-indigo-600",
    attrs: { "aria-label": t("length") },
    on: {
      input: () => {
        options.length = Number(slider.value);
        lengthValue.textContent = slider.value;
        onChange({ ...options });
      },
    },
  });

  const chip = (flag: (typeof flags)[number]) => {
    const element = h(
      "button",
      {
        type: "button",
        title: t(flag.name),
        attrs: { "aria-label": t(flag.name) },
      },
      flag.label,
    );
    const render = () => {
      element.setAttribute("aria-pressed", String(options[flag.key]));
      element.className = cx(
        "min-w-14 rounded-lg px-3 py-1.5 font-mono text-sm font-semibold ring-1 transition-colors ring-inset",
        options[flag.key]
          ? "bg-indigo-600 text-white ring-indigo-600 dark:bg-indigo-500 dark:ring-indigo-500"
          : "text-gray-500 ring-gray-300 hover:bg-gray-50 dark:text-gray-400 dark:ring-white/15 dark:hover:bg-white/5",
      );
    };
    element.addEventListener("click", () => {
      options[flag.key] = !options[flag.key];
      render();
      onChange({ ...options });
    });
    render();
    return element;
  };

  const root = h(
    "div",
    { class: "space-y-3" },
    h(
      "div",
      { class: "flex items-center gap-3" },
      h(
        "span",
        { class: "text-sm font-medium text-gray-700 dark:text-gray-300" },
        t("length"),
      ),
      slider,
      lengthValue,
    ),
    h(
      "div",
      {
        class: "flex flex-wrap gap-2",
        attrs: { role: "group", "aria-label": t("characters") },
      },
      flags.map(chip),
    ),
  );

  return { root, options: () => ({ ...options }) };
}

export function coloredPassword(password: string): HTMLElement[] {
  return [...password].map((character) =>
    h(
      "span",
      {
        class: /\d/.test(character)
          ? "text-indigo-600 dark:text-indigo-400"
          : /[a-z]/i.test(character)
            ? ""
            : "text-rose-600 dark:text-rose-400",
      },
      character,
    ),
  );
}
