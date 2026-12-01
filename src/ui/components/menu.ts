import { backLayer } from "../back.ts";
import { h } from "../dom.ts";
import { icon, type IconName } from "../icons.ts";

export interface MenuItem {
  label: string;
  icon: IconName;
  onSelect: () => void;
}

export function openMenu(
  anchor: HTMLElement,
  label: string,
  items: MenuItem[],
): HTMLElement {
  document.querySelector("[data-menu]")?.remove();

  const close = () => {
    release();
    menu.remove();
    document.removeEventListener("pointerdown", outside, true);
    anchor.setAttribute("aria-expanded", "false");
  };
  const outside = (event: Event) => {
    if (
      !menu.contains(event.target as Node) &&
      event.target !== anchor &&
      !anchor.contains(event.target as Node)
    )
      close();
  };

  const buttons = items.map((item) =>
    h(
      "button",
      {
        type: "button",
        class:
          "flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm font-medium text-gray-700 hover:bg-gray-100 focus:bg-gray-100 focus:outline-none dark:text-gray-200 dark:hover:bg-white/10 dark:focus:bg-white/10",
        attrs: { role: "menuitem" },
        on: {
          click: () => {
            close();
            item.onSelect();
          },
        },
      },
      icon(item.icon, "size-5 text-gray-400"),
      item.label,
    ),
  );

  const menu = h(
    "div",
    {
      class:
        "fixed z-50 min-w-48 rounded-xl bg-white p-1 shadow-lg ring-1 ring-gray-900/10 dark:bg-gray-800 dark:ring-white/10",
      attrs: { role: "menu", "aria-label": label, "data-menu": "" },
      on: {
        keydown: (event) => {
          const index = buttons.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          if (event.key === "Escape") {
            close();
            anchor.focus();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next =
              (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
              buttons.length;
            buttons[next]!.focus();
          } else if (event.key === "Tab") close();
        },
      },
    },
    buttons,
  );

  const box = anchor.getBoundingClientRect();
  document.body.append(menu);
  const width = menu.offsetWidth || 192;
  menu.style.top = `${box.bottom + 6}px`;
  const viewport = Math.min(
    window.innerWidth,
    document.documentElement.clientWidth || window.innerWidth,
  );
  menu.style.left = `${Math.max(8, Math.min(box.right - width, viewport - width - 8))}px`;

  anchor.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", outside, true);
  const release = backLayer(close);
  buttons[0]?.focus();

  return menu;
}
