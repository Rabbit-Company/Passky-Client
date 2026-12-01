import type { Context, Section } from "../context.ts";
import { cx, h } from "../dom.ts";
import { t, type MessageKey } from "../i18n.ts";
import { icon, type IconName } from "../icons.ts";

const navigation: {
  section: Section;
  label: MessageKey;
  short: MessageKey;
  icon: IconName;
}[] = [
  { section: "vault", label: "vault", short: "vault", icon: "key" },
  {
    section: "sharing",
    label: "sharing",
    short: "sharing",
    icon: "user-group",
  },
  {
    section: "generator",
    label: "generator",
    short: "generator",
    icon: "sparkles",
  },
  {
    section: "transfer",
    label: "transfer",
    short: "transferShort",
    icon: "arrow-down-tray",
  },
  {
    section: "settings",
    label: "settings",
    short: "settings",
    icon: "cog-6-tooth",
  },
];

function lock(context: Context): void {
  context.account?.lock();
  void context.clipboard.clear();
  context.show({ name: "locked" });
}

export function shell(
  context: Context,
  active: Section,
  content: HTMLElement,
): HTMLElement {
  const account = context.account!;

  const link = (item: (typeof navigation)[number], compact: boolean) =>
    h(
      "button",
      {
        type: "button",
        class: cx(
          compact
            ? "flex flex-1 flex-col items-center gap-1 py-2 text-xs font-medium"
            : "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium",
          item.section === active
            ? compact
              ? "text-indigo-600 dark:text-indigo-400"
              : "bg-gray-100 text-gray-900 dark:bg-white/5 dark:text-white"
            : "text-gray-600 hover:bg-gray-50 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-white",
        ),
        attrs: { "aria-current": item.section === active ? "page" : undefined },
        on: {
          click: () => context.show({ name: "main", section: item.section }),
        },
      },
      icon(item.icon, compact ? "size-6" : "size-5"),
      t(compact ? item.short : item.label),
    );

  const sidebar = h(
    "aside",
    {
      class:
        "hidden w-64 shrink-0 flex-col border-r border-gray-200 bg-white px-4 py-6 lg:flex dark:border-white/10 dark:bg-gray-900",
    },
    h(
      "div",
      { class: "flex items-center gap-3 px-2" },
      h("img", { src: "assets/logo.svg", alt: "", class: "size-8" }),
      h("span", { class: "text-lg font-bold tracking-tight" }, t("appName")),
    ),
    h(
      "nav",
      { class: "mt-8 flex-1 space-y-1", attrs: { "aria-label": t("appName") } },
      navigation.map((item) => link(item, false)),
    ),
    h(
      "div",
      {
        class:
          "flex items-center gap-3 rounded-xl bg-gray-50 p-3 dark:bg-white/5",
      },
      icon("user-circle", "size-8 text-gray-400"),
      h(
        "div",
        { class: "min-w-0 flex-1" },
        h("p", { class: "truncate text-sm font-semibold" }, account.username),
        h(
          "p",
          { class: "truncate text-xs text-gray-500 dark:text-gray-400" },
          new URL(account.server).host,
        ),
      ),
      h(
        "button",
        {
          type: "button",
          title: t("lockNow"),
          class:
            "rounded-md p-1.5 text-gray-500 hover:bg-gray-200 hover:text-gray-900 dark:hover:bg-white/10 dark:hover:text-white",
          attrs: { "aria-label": t("lockNow") },
          on: { click: () => lock(context) },
        },
        icon("lock-closed"),
      ),
    ),
  );

  const topBar = h(
    "header",
    {
      class:
        "flex items-center justify-between border-b border-gray-200 bg-white px-4 py-3 lg:hidden dark:border-white/10 dark:bg-gray-900",
    },
    h(
      "div",
      { class: "flex items-center gap-2" },
      h("img", { src: "assets/logo.svg", alt: "", class: "size-7" }),
      h("span", { class: "font-bold" }, t("appName")),
    ),
    h(
      "div",
      { class: "flex items-center gap-1" },
      context.platform.openInTab
        ? h(
            "button",
            {
              type: "button",
              title: t("openInTab"),
              class:
                "rounded-lg p-1.5 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-white/5",
              attrs: { "aria-label": t("openInTab") },
              on: { click: () => void context.platform.openInTab?.() },
            },
            icon("arrow-top-right-on-square", "size-5"),
          )
        : null,
      h(
        "button",
        {
          type: "button",
          class:
            "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-white/5",
          on: { click: () => lock(context) },
        },
        icon("lock-closed", "size-4"),
        t("lockNow"),
      ),
    ),
  );

  const tabBar = h(
    "nav",
    {
      class:
        "flex border-t border-gray-200 bg-white lg:hidden dark:border-white/10 dark:bg-gray-900",
    },
    navigation.map((item) => link(item, true)),
  );

  return h(
    "div",
    { class: "flex h-full" },
    sidebar,
    h(
      "div",
      { class: "flex min-w-0 flex-1 flex-col" },
      topBar,
      h(
        "main",
        {
          class:
            "relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]",
        },
        content,
      ),
      tabBar,
    ),
  );
}

export function pageHeader(
  title: string,
  description?: string,
  actions?: HTMLElement,
): HTMLElement {
  return h(
    "div",
    { class: "flex flex-wrap items-end justify-between gap-4" },
    h(
      "div",
      {},
      h("h1", { class: "text-2xl font-bold tracking-tight" }, title),
      description
        ? h(
            "p",
            { class: "mt-1 text-sm text-gray-600 dark:text-gray-400" },
            description,
          )
        : null,
    ),
    actions ?? null,
  );
}

export function card(...children: (HTMLElement | null)[]): HTMLElement {
  return h(
    "section",
    {
      class:
        "rounded-2xl bg-white p-4 shadow-xs ring-1 ring-gray-900/5 sm:p-6 dark:bg-gray-900 dark:ring-white/10",
    },
    ...children,
  );
}
