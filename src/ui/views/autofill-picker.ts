import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import {
  browserPackages,
  loginApps,
  rememberableApp,
  withLoginApps,
} from "../../core/login-apps.ts";
import { matchesPage, readPage } from "../../core/site-match.ts";
import type { AutofillRequest } from "../../platform/platform.ts";
import { backLayer } from "../back.ts";
import { avatar } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { h, replace } from "../dom.ts";
import { t } from "../i18n.ts";

async function remember(
  context: Context,
  entry: StoredEntry,
  app: string,
): Promise<void> {
  const account = context.account!;
  if (!account.capabilities.itemTypes || loginApps(entry.data).includes(app))
    return;

  const value = emptyEntry({
    ...entry,
    data: withLoginApps(entry.data, [...loginApps(entry.data), app]),
  });
  delete (value as Partial<StoredEntry>).id;
  await account.update(entry.id, value).catch(() => undefined);
}

export function autofillPicker(
  context: Context,
  request: AutofillRequest,
): HTMLElement {
  const logins = context.account!.entries.filter(
    (entry) => entry.kind === "login",
  );
  const fromBrowser =
    request.package !== null && browserPackages.has(request.package);
  const domain = fromBrowser ? request.domain : null;
  const page = domain ? readPage(`https://${domain}`) : null;
  const app = page
    ? null
    : rememberableApp(request.package)
      ? request.package
      : null;
  const matching = page
    ? logins.filter((entry) => matchesPage(entry.website, page))
    : app
      ? logins.filter((entry) => loginApps(entry.data).includes(app))
      : [];
  const list = h("ul", {
    class: "divide-y divide-gray-200 dark:divide-white/10",
    attrs: { role: "list" },
  });
  const hint = h("p", { class: "text-xs text-gray-500 dark:text-gray-400" });
  const search = h("input", {
    type: "search",
    placeholder: t("autofillSearch"),
    class:
      "w-full rounded-lg bg-white px-3 py-2 text-sm ring-1 ring-gray-300 dark:bg-white/5 dark:ring-white/10",
  });
  let busy = false;

  const choose = async (entry: StoredEntry) => {
    if (busy) return;
    busy = true;
    if (app) await remember(context, entry, app);
    await context.platform.autofill
      ?.fill(entry.username, entry.password)
      .catch(() => undefined);
    busy = false;
  };

  const row = (entry: StoredEntry) =>
    h(
      "li",
      {},
      h(
        "button",
        {
          type: "button",
          class:
            "flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50 dark:hover:bg-white/5",
          on: { click: () => void choose(entry) },
        },
        avatar(entry.website, context.settings.websiteIcons, "size-9"),
        h(
          "div",
          { class: "min-w-0" },
          h("p", { class: "truncate text-sm font-semibold" }, entry.website),
          h(
            "p",
            { class: "truncate text-xs text-gray-500 dark:text-gray-400" },
            entry.username,
          ),
        ),
      ),
    );

  const render = () => {
    const query = search.value.trim().toLowerCase();
    const shown = query
      ? logins.filter((entry) =>
          `${entry.website} ${entry.username}`.toLowerCase().includes(query),
        )
      : matching.length > 0
        ? matching
        : logins;
    hint.textContent =
      app && !shown.some((entry) => matching.includes(entry))
        ? t("autofillRemember")
        : "";
    hint.hidden = hint.textContent === "";
    replace(
      list,
      shown.length > 0
        ? shown.map(row)
        : h(
            "li",
            {
              class:
                "px-4 py-6 text-center text-sm text-gray-500 dark:text-gray-400",
            },
            t("autofillNothing"),
          ),
    );
  };

  let releaseSearch: (() => void) | null = null;
  search.addEventListener("input", () => {
    if (search.value && !releaseSearch) {
      releaseSearch = backLayer(() => {
        releaseSearch = null;
        search.value = "";
        search.blur();
        render();
      });
    } else if (!search.value && releaseSearch) {
      releaseSearch();
      releaseSearch = null;
    }
    render();
  });
  render();

  return h(
    "main",
    { class: "flex h-full flex-col bg-gray-50 dark:bg-gray-950" },
    h(
      "header",
      { class: "space-y-3 border-b border-gray-200 p-4 dark:border-white/10" },
      h(
        "div",
        {},
        h("h1", { class: "text-lg font-bold" }, t("autofillTitle")),
        h(
          "p",
          { class: "truncate text-sm text-gray-500 dark:text-gray-400" },
          domain ?? request.package ?? "",
        ),
      ),
      search,
      hint,
    ),
    h("div", { class: "relative flex-1 overflow-y-auto" }, list),
  );
}
