import {
  generatePassword,
  type GeneratorOptions,
} from "../../core/generator.ts";
import { button } from "../components/button.ts";
import {
  coloredPassword,
  generatorControls,
} from "../components/generator-controls.ts";
import { strengthMeter } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { cx, h, replace } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon, type IconName } from "../icons.ts";
import { card, pageHeader } from "./shell.ts";
import { editEntry } from "./vault.ts";

function iconButton(
  label: string,
  name: IconName,
  onClick: () => void,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      title: label,
      class:
        "rounded-lg p-2 text-gray-500 transition-colors hover:bg-white hover:text-indigo-600 hover:shadow-xs dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-indigo-400",
      attrs: { "aria-label": label },
      on: { click: onClick },
    },
    icon(name, "size-5"),
  );
}

const RECENT_LIMIT = 10;
const recentlyCopied: string[] = [];

export function forgetCopiedPasswords(): void {
  recentlyCopied.length = 0;
}

function remember(password: string): void {
  const existing = recentlyCopied.indexOf(password);
  if (existing >= 0) recentlyCopied.splice(existing, 1);
  recentlyCopied.unshift(password);
  recentlyCopied.length = Math.min(recentlyCopied.length, RECENT_LIMIT);
}

function fontFor(length: number): string {
  if (length <= 24) return "text-xl";
  if (length <= 48) return "text-lg";
  if (length <= 72) return "text-base";
  return "text-sm";
}

export function generatorView(context: Context): HTMLElement {
  let options: GeneratorOptions = { ...context.settings.generator };
  let password = "";
  const meter = strengthMeter();
  const output = h("p", { class: "", attrs: { "aria-live": "polite" } });

  const regenerate = () => {
    password = generatePassword(options);
    replace(output, coloredPassword(password));
    output.className = cx(
      "min-w-0 flex-1 font-mono leading-snug break-all select-all",
      fontFor(password.length),
    );
    meter.update(password);
  };

  const controls = generatorControls(options, (next) => {
    options = next;
    regenerate();
    void context.updateSettings({ generator: next });
  });

  const history = h("div");
  const renderHistory = () =>
    replace(
      history,
      recentlyCopied.length === 0
        ? null
        : card(
            h(
              "div",
              { class: "flex items-baseline justify-between gap-3" },
              h("h2", { class: "text-sm font-semibold" }, t("recentlyCopied")),
              h(
                "p",
                { class: "text-xs text-gray-500 dark:text-gray-400" },
                t("recentlyCopiedText"),
              ),
            ),
            h(
              "ul",
              {
                class: "mt-3 divide-y divide-gray-100 dark:divide-white/5",
                attrs: { "aria-label": t("recentlyCopied") },
              },
              recentlyCopied.map((value) =>
                h(
                  "li",
                  { class: "flex items-center gap-2 py-1.5" },
                  h(
                    "p",
                    { class: "min-w-0 flex-1 truncate font-mono text-sm" },
                    value,
                  ),
                  iconButton(
                    t("copy"),
                    "clipboard-document",
                    () => void context.copySecret(value, t("password")),
                  ),
                ),
              ),
            ),
          ),
    );

  const copy = async () => {
    if (!(await context.copySecret(password, t("password")))) return;
    remember(password);
    renderHistory();
  };

  regenerate();
  renderHistory();

  return h(
    "div",
    { class: "mx-auto max-w-2xl space-y-6 p-4 sm:p-8" },
    pageHeader(t("generator")),
    card(
      h(
        "div",
        {
          class:
            "relative flex h-32 items-center gap-2 overflow-y-auto rounded-xl bg-gray-50 p-4 ring-1 ring-gray-900/5 dark:bg-white/5 dark:ring-white/10",
        },
        output,
        h(
          "div",
          { class: "flex shrink-0 gap-0.5" },
          iconButton(t("regenerate"), "arrow-path", regenerate),
          iconButton(t("copy"), "clipboard-document", () => void copy()),
        ),
      ),
      h("div", { class: "mt-3" }, meter.root),
      h("div", { class: "mt-6" }, controls.root),
      h(
        "div",
        { class: "mt-6 grid gap-3 sm:grid-cols-2" },
        button({
          label: t("copyPassword"),
          icon: "clipboard-document",
          full: true,
          onClick: () => void copy(),
        }),
        button({
          label: t("saveToVault"),
          icon: "plus",
          variant: "secondary",
          full: true,
          onClick: () =>
            editEntry(
              context,
              null,
              () => context.show({ name: "main", section: "vault" }),
              password,
            ),
        }),
      ),
    ),
    history,
  );
}
