import type { StoredEntry } from "@rabbit-company/passky-api";

import type { StoredPasskey } from "../../core/passkey.ts";
import { button } from "../components/button.ts";
import type { Context } from "../context.ts";
import { cx, h } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";
import {
  detailActions,
  detailBack,
  detailField,
  folderLink,
  type DetailActions,
} from "./vault.ts";

export function readPasskey(data: string): StoredPasskey | null {
  try {
    const value = JSON.parse(data) as Partial<StoredPasskey>;
    const text = (field: keyof StoredPasskey) =>
      typeof value[field] === "string";
    return text("rpId") &&
      text("credentialId") &&
      text("userHandle") &&
      text("privateKey") &&
      typeof value.algorithm === "number"
      ? (value as StoredPasskey)
      : null;
  } catch {
    return null;
  }
}

export function passkeyAvatar(size = "size-10"): HTMLElement {
  return h(
    "div",
    {
      class: cx(
        "flex shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
        size,
      ),
      attrs: { "aria-hidden": "true" },
    },
    icon("finger-print", size === "size-10" ? "size-5" : "size-7"),
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
}

export function passkeyDetail(
  context: Context,
  entry: StoredEntry,
  actions: DetailActions,
): HTMLElement {
  const passkey = readPasskey(entry.data);
  const created = passkey ? formatDate(passkey.created) : "";

  return h(
    "article",
    { class: "mx-auto max-w-2xl p-4 sm:p-8" },
    detailBack(actions),
    h(
      "header",
      { class: "flex flex-col gap-4 sm:flex-row sm:items-center" },
      h(
        "div",
        { class: "flex min-w-0 flex-1 items-center gap-4" },
        passkeyAvatar("size-14"),
        h(
          "div",
          { class: "min-w-0 flex-1" },
          h(
            "h2",
            { class: "truncate text-xl font-bold tracking-tight" },
            entry.website,
          ),
          h(
            "p",
            { class: "mt-0.5 text-sm text-gray-500 dark:text-gray-400" },
            t("passkey"),
          ),
          folderLink(
            entry,
            actions,
            "mt-0.5 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white",
          ),
        ),
      ),
      detailActions(context, entry, null, actions),
    ),
    h(
      "div",
      { class: "mt-8 space-y-3" },
      passkey
        ? null
        : h(
            "div",
            {
              class:
                "flex gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300",
            },
            icon("exclamation-triangle", "size-5 shrink-0"),
            t("passkeyDamaged"),
          ),
      detailField(context, t("website"), entry.website),
      entry.username
        ? detailField(context, t("username"), entry.username)
        : null,
      created ? detailField(context, t("passkeyCreated"), created) : null,
      entry.message
        ? detailField(context, t("note"), entry.message, { multiline: true })
        : null,
      h(
        "div",
        {
          class:
            "flex gap-3 rounded-xl bg-gray-50 p-3 text-sm text-gray-600 dark:bg-white/5 dark:text-gray-400",
        },
        icon("shield-check", "size-5 shrink-0"),
        t("passkeyExplained"),
      ),
    ),
  );
}
