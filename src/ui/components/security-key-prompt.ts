import type { SecurityKeys } from "../../core/account.ts";
import type {
  KeyStatus,
  NativeSecurityKeys,
} from "../../platform/native-keys.ts";
import { h } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { button, setBusy } from "./button.ts";
import { openDialog } from "./dialog.ts";
import { formError, passwordField } from "./fields.ts";

function statusText(status: KeyStatus): string {
  if (status.kind === "touch") return t("keyTouch");
  if (status.kind === "select") return t("keySelect");
  if (status.kind === "pin") return t("keyPin");
  if (status.kind === "pin-length") return t("keyPinLength");
  return t("keyInsert");
}

async function prompted<T>(
  native: NativeSecurityKeys,
  start: (onStatus: (status: KeyStatus) => void) => Promise<T>,
): Promise<T> {
  const message = h(
    "p",
    {
      class: "text-sm text-gray-600 dark:text-gray-300",
      attrs: { "aria-live": "polite" },
    },
    t("keyInsert"),
  );
  const pin = passwordField({
    label: t("keyPinLabel"),
    name: "key-pin",
    autocomplete: "off",
    required: false,
    showOptional: false,
  });
  const error = formError();
  const submit = button({ label: t("continue"), type: "submit" });
  let finished = false;

  const pinForm = h(
    "form",
    {
      class: "space-y-4",
      hidden: true,
      on: {
        submit: async (event) => {
          event.preventDefault();
          if (!pin.value()) return pin.setError(t("keyPinRequired"));

          setBusy(submit, true);
          error.show(null);
          try {
            await native.pin(pin.value());
            pin.input.value = "";
            pinForm.hidden = true;
            message.textContent = t("keyTouch");
          } catch {
            error.show(t("errorGeneric"));
          }
          setBusy(submit, false);
        },
      },
    },
    pin.root,
    error.root,
    h("div", { class: "flex justify-end" }, submit),
  );

  const dialog = openDialog({
    title: t("keyTitle"),
    content: h(
      "div",
      { class: "space-y-5" },
      h(
        "div",
        { class: "flex items-center gap-4" },
        h(
          "div",
          {
            class:
              "flex size-12 shrink-0 animate-pulse items-center justify-center rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-400",
          },
          icon("finger-print", "size-6"),
        ),
        message,
      ),
      pinForm,
    ),
    onClose: () => {
      if (!finished) void native.cancel();
    },
  });

  const onStatus = (status: KeyStatus) => {
    message.textContent = statusText(status);
    if (status.kind !== "pin") return;

    pinForm.hidden = false;
    error.show(
      status.retry
        ? status.attempts === null
          ? t("keyPinWrong")
          : t("keyPinWrongAttempts", { count: status.attempts })
        : null,
    );
    pin.input.focus();
  };

  try {
    return await start(onStatus);
  } finally {
    finished = true;
    dialog.close();
  }
}

export function promptedSecurityKeys(native: NativeSecurityKeys): SecurityKeys {
  return {
    register: (options, server) =>
      prompted(native, (onStatus) =>
        native.register(server, options, onStatus),
      ),
    authenticate: (options, server) =>
      prompted(native, (onStatus) =>
        native.authenticate(server, options, onStatus),
      ),
  };
}
