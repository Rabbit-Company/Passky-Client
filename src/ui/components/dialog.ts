import { backLayer } from "../back.ts";
import { h, type Child } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { icon, type IconName } from "../icons.ts";
import { button, setBusy } from "./button.ts";
import { formError } from "./fields.ts";

export interface DialogHandle {
  element: HTMLDialogElement;
  close(): void;
}

export function openDialog(options: {
  title: string;
  content: Child;
  wide?: boolean;
  onClose?: () => void;
}): DialogHandle {
  const close = () => {
    if (element.open) element.close();
  };

  const element = h(
    "dialog",
    {
      class: `m-auto w-[calc(100%-2rem)] animate-dialog rounded-2xl bg-white p-0 text-gray-900 shadow-2xl ring-1 ring-gray-900/5 dark:bg-gray-900 dark:text-gray-100 dark:ring-white/10 ${options.wide ? "max-w-2xl" : "max-w-lg"}`,
      attrs: { "aria-labelledby": "dialog-title" },
      on: {
        close: () => {
          release();
          element.remove();
          options.onClose?.();
        },
        click: (event) => {
          if (event.target === element) close();
        },
      },
    },
    h(
      "div",
      { class: "p-6" },
      h(
        "div",
        { class: "mb-5 flex items-start justify-between gap-4" },
        h(
          "h2",
          { id: "dialog-title", class: "text-lg font-semibold" },
          options.title,
        ),
        button({
          label: t("cancel"),
          icon: "x-mark",
          iconOnly: true,
          variant: "ghost",
          size: "sm",
          onClick: close,
        }),
      ),
      options.content,
    ),
  );

  document.body.append(element);
  element.showModal();
  const release = backLayer(close);

  return { element, close };
}

export function confirmDialog(options: {
  title: string;
  text: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  icon?: IconName;
  extra?: HTMLElement;
  canConfirm?: () => boolean;
  onConfirm: () => Promise<void>;
}): DialogHandle {
  const error = formError();
  const confirm = button({
    label: options.confirm,
    variant: options.danger ? "danger" : "primary",
    type: "submit",
  });
  let handle: DialogHandle;

  const form = h(
    "form",
    {
      class: "space-y-5",
      on: {
        submit: async (event) => {
          event.preventDefault();
          if (options.canConfirm && !options.canConfirm()) return;

          setBusy(confirm, true);
          error.show(null);
          try {
            await options.onConfirm();
            handle.close();
          } catch (caught) {
            error.show(
              caught instanceof Error ? caught.message : String(caught),
            );
            setBusy(confirm, false);
          }
        },
      },
    },
    h(
      "div",
      { class: "flex gap-4" },
      options.icon
        ? h(
            "div",
            {
              class: `flex size-10 shrink-0 items-center justify-center rounded-full ${options.danger ? "bg-red-100 text-red-600 dark:bg-red-500/10 dark:text-red-400" : "bg-indigo-100 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-400"}`,
            },
            icon(options.icon, "size-5"),
          )
        : null,
      h(
        "p",
        { class: "text-sm text-gray-600 dark:text-gray-300" },
        options.text,
      ),
    ),
    options.extra ?? null,
    error.root,
    h(
      "div",
      { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
      button({
        label: options.cancel ?? t("cancel"),
        variant: "secondary",
        onClick: () => handle.close(),
      }),
      confirm,
    ),
  );

  handle = openDialog({ title: options.title, content: form });

  return handle;
}

export function formDialog(options: {
  title: string;
  text?: string;
  confirm: string;
  danger?: boolean;
  fields: HTMLElement[];
  onSubmit: (error: ReturnType<typeof formError>) => Promise<boolean | void>;
}): HTMLFormElement {
  const error = formError();
  const submit = button({
    label: options.confirm,
    variant: options.danger ? "danger" : "primary",
    type: "submit",
  });
  let handle: ReturnType<typeof openDialog>;

  const form = h(
    "form",
    {
      class: "space-y-4",
      on: {
        submit: async (event) => {
          event.preventDefault();
          setBusy(submit, true);
          error.show(null);
          try {
            if ((await options.onSubmit(error)) !== false) handle.close();
          } catch (caught) {
            error.show(
              caught instanceof Error ? caught.message : describeError(caught),
            );
          }
          setBusy(submit, false);
        },
      },
    },
    options.text
      ? h(
          "p",
          { class: "text-sm text-gray-600 dark:text-gray-300" },
          options.text,
        )
      : null,
    ...options.fields,
    error.root,
    h(
      "div",
      { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
      button({
        label: t("cancel"),
        variant: "secondary",
        onClick: () => handle.close(),
      }),
      submit,
    ),
  );

  handle = openDialog({ title: options.title, content: form });
  return form;
}
