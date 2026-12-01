import type { StoredEntry } from "@rabbit-company/passky-api";

import { matchesPage, readPage, type Page } from "../../core/site-match.ts";
import { otpCode, parseOtp } from "../../core/totp.ts";
import { hostname } from "../../core/website.ts";
import type { BrowserTab } from "../../platform/platform.ts";
import { button, setBusy } from "../components/button.ts";
import { toast } from "../components/toast.ts";
import type { Context } from "../context.ts";
import { h } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { avatar } from "../components/visuals.ts";
import { readCard } from "../../core/cards.ts";
import { confirmMasterPassword } from "./key-item.ts";
import { cardAvatar, cardSummary } from "./note-card.ts";

export interface CurrentPage {
  tab: BrowserTab;
  page: Page;
}

export async function currentPage(
  context: Context,
): Promise<CurrentPage | null> {
  const tab = await context.platform.currentTab().catch(() => null);
  const page = tab ? readPage(tab.url) : null;

  return tab && page ? { tab, page } : null;
}

export function suggestions(
  entries: readonly StoredEntry[],
  current: CurrentPage | null,
): StoredEntry[] {
  return current
    ? entries.filter(
        (entry) =>
          entry.kind === "login" && matchesPage(entry.website, current.page),
      )
    : [];
}

export async function fillEntry(
  current: CurrentPage,
  entry: StoredEntry,
  close: () => void = () => window.close(),
  copyCode: (code: string) => Promise<void> = (code) =>
    navigator.clipboard.writeText(code).catch(() => undefined),
): Promise<void> {
  const host = hostname(entry.website);

  if (!current.page.secure) return void toast(t("fillInsecure"), "error", 6000);
  if (!host || !matchesPage(entry.website, current.page))
    return void toast(t("fillWrongPage"), "error", 6000);

  const otp = entry.otp ? parseOtp(entry.otp) : null;
  const code = otp ? (await otpCode(otp)).code : "";
  const outcome = await current.tab
    .fill(entry.username, entry.password, host, code)
    .catch(() => "failed" as const);
  if (outcome === "filled" && code) await copyCode(code);
  if (outcome === "filled" || outcome === "filled-code") return close();

  toast(
    outcome === "no-fields"
      ? t("fillNoFields")
      : outcome === "wrong-page"
        ? t("fillWrongPage")
        : t("fillFailed"),
    "error",
    6000,
  );
}

export function fillButton(
  current: CurrentPage,
  entry: StoredEntry,
  options: { size?: "sm" | "md" } = {},
): HTMLButtonElement {
  const element = button({
    label: t("fill"),
    size: options.size ?? "sm",
    onClick: async (event) => {
      event.stopPropagation();
      setBusy(element, true);
      await fillEntry(current, entry);
      setBusy(element, false);
    },
  });
  element.setAttribute("aria-label", t("fillFor", { website: entry.website }));

  return element;
}

export function suggestionBlock(
  context: Context,
  current: CurrentPage,
  matches: StoredEntry[],
  select: (id: number) => void,
): HTMLElement {
  return h(
    "section",
    {
      class:
        "border-b border-gray-200 bg-indigo-50/60 px-4 py-3 dark:border-white/10 dark:bg-indigo-500/5",
      attrs: { "aria-label": t("suggestedFor", { host: current.page.host }) },
    },
    h(
      "p",
      {
        class:
          "flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300",
      },
      icon("globe-alt", "size-4"),
      t("suggestedFor", { host: current.page.host }),
    ),
    current.page.secure
      ? null
      : h(
          "p",
          { class: "mt-2 text-xs text-amber-700 dark:text-amber-300" },
          t("fillInsecure"),
        ),
    h(
      "ul",
      { class: "mt-2 space-y-1" },
      matches.map((entry) =>
        h(
          "li",
          {
            class:
              "flex items-center gap-3 rounded-lg bg-white px-3 py-2 ring-1 ring-gray-900/5 dark:bg-white/5 dark:ring-white/10",
          },
          h(
            "button",
            {
              type: "button",
              class: "flex min-w-0 flex-1 items-center gap-3 text-left",
              on: { click: () => select(entry.id) },
            },
            avatar(entry.website, context.settings.websiteIcons, "size-8"),
            h(
              "div",
              { class: "min-w-0" },
              h(
                "p",
                { class: "truncate text-sm font-semibold" },
                entry.website,
              ),
              h(
                "p",
                { class: "truncate text-xs text-gray-500 dark:text-gray-400" },
                entry.username,
              ),
            ),
          ),
          current.page.secure ? fillButton(current, entry) : null,
        ),
      ),
    ),
  );
}

let cardsConfirmed = false;

export async function fillCard(
  context: Context,
  current: CurrentPage,
  entry: StoredEntry,
  close: () => void = () => window.close(),
): Promise<void> {
  if (!current.page.secure) return void toast(t("fillInsecure"), "error", 6000);
  if (!current.tab.fillCard) return void toast(t("fillFailed"), "error", 6000);
  if (!cardsConfirmed && !(await confirmMasterPassword(context))) return;
  cardsConfirmed = true;

  const card = readCard(entry.data);
  const outcome = await current.tab
    .fillCard(
      {
        cardholder: card.cardholder,
        number: card.number,
        expMonth: card.expMonth,
        expYear: card.expYear,
        cvv: card.cvv,
      },
      current.page.host,
    )
    .catch(() => "failed" as const);
  if (outcome === "filled") return close();
  toast(
    outcome === "no-fields"
      ? t("cardFillNoFields")
      : outcome === "wrong-page"
        ? t("fillWrongPage")
        : t("fillFailed"),
    "error",
    8000,
  );
}

export function cardFillBlock(
  context: Context,
  current: CurrentPage,
  cards: StoredEntry[],
): HTMLElement {
  return h(
    "section",
    {
      class:
        "border-b border-gray-200 bg-emerald-50/60 px-4 py-3 dark:border-white/10 dark:bg-emerald-500/5",
      attrs: { "aria-label": t("cardFillFor", { host: current.page.host }) },
    },
    h(
      "p",
      {
        class:
          "flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300",
      },
      icon("credit-card", "size-4"),
      t("cardFillFor", { host: current.page.host }),
    ),
    h(
      "ul",
      { class: "mt-2 space-y-1" },
      cards.map((entry) => {
        const fill = button({
          label: t("fill"),
          size: "sm",
          onClick: async () => {
            setBusy(fill, true);
            await fillCard(context, current, entry);
            setBusy(fill, false);
          },
        });
        fill.setAttribute(
          "aria-label",
          t("cardFillWith", { card: entry.website }),
        );
        return h(
          "li",
          {
            class:
              "flex items-center gap-3 rounded-lg bg-white px-3 py-2 ring-1 ring-gray-900/5 dark:bg-white/5 dark:ring-white/10",
          },
          cardAvatar("size-8"),
          h(
            "div",
            { class: "min-w-0 flex-1" },
            h("p", { class: "truncate text-sm font-semibold" }, entry.website),
            h(
              "p",
              { class: "truncate text-xs text-gray-500 dark:text-gray-400" },
              cardSummary(readCard(entry.data)),
            ),
          ),
          fill,
        );
      }),
    ),
  );
}
