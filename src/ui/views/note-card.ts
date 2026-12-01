import {
  emptyEntry,
  validateEntry,
  type Entry,
  type StoredEntry,
} from "@rabbit-company/passky-api";

import {
  brandNames,
  cardBrand,
  cardData,
  cardExpired,
  cardDigits,
  expiryLabel,
  formatCardNumber,
  lastFour,
  luhnValid,
  normalizeMonth,
  normalizeYear,
  noteData,
  readCard,
  readNote,
  type CardData,
} from "../../core/cards.ts";
import { button, setBusy } from "../components/button.ts";
import { openDialog } from "../components/dialog.ts";
import {
  formError,
  passwordField,
  textField,
  toggle,
} from "../components/fields.ts";
import { metaLine } from "../components/meta.ts";
import type { Context } from "../context.ts";
import { cx, h, replace } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { confirmMasterPassword } from "./key-item.ts";
import {
  detailActions,
  detailBack,
  detailField,
  folderLink,
  folderPicker,
  itemTimes,
  vaultTarget,
  type DetailActions,
  type ItemTarget,
} from "./vault.ts";

const NOTE_LIMIT = 30_000;

export function noteAvatar(size = "size-10"): HTMLElement {
  return h(
    "div",
    {
      class: cx(
        "flex shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
        size,
      ),
      attrs: { "aria-hidden": "true" },
    },
    icon("document-text", size === "size-10" ? "size-5" : "size-7"),
  );
}

export function cardAvatar(size = "size-10"): HTMLElement {
  return h(
    "div",
    {
      class: cx(
        "flex shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
        size,
      ),
      attrs: { "aria-hidden": "true" },
    },
    icon("credit-card", size === "size-10" ? "size-5" : "size-7"),
  );
}

export function cardSummary(card: CardData): string {
  const digits = lastFour(card.number);
  return digits
    ? `${brandNames[cardBrand(card.number)]} •••• ${digits}`
    : brandNames.unknown;
}

function header(
  entry: StoredEntry,
  avatar: HTMLElement,
  meta: HTMLElement,
  context: Context,
  actions: DetailActions,
): HTMLElement {
  return h(
    "header",
    { class: "flex flex-col gap-4 sm:flex-row sm:items-center" },
    h(
      "div",
      { class: "flex min-w-0 flex-1 items-center gap-4" },
      avatar,
      h(
        "div",
        { class: "min-w-0 flex-1" },
        h(
          "h2",
          { class: "truncate text-xl font-bold tracking-tight" },
          entry.website,
        ),
        meta,
        folderLink(
          entry,
          actions,
          "mt-0.5 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white",
        ),
      ),
    ),
    detailActions(context, entry, null, actions),
  );
}

function article(
  actions: DetailActions,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  return h(
    "article",
    { class: "mx-auto max-w-2xl p-4 sm:p-8" },
    detailBack(actions),
    ...children,
  );
}

export function noteDetail(
  context: Context,
  entry: StoredEntry,
  actions: DetailActions,
): HTMLElement {
  const text = readNote(entry.data);
  return article(
    actions,
    header(
      entry,
      noteAvatar("size-14"),
      h(
        "p",
        { class: "mt-0.5 text-sm text-gray-500 dark:text-gray-400" },
        t("secureNote"),
      ),
      context,
      actions,
    ),
    h(
      "div",
      { class: "mt-8 space-y-3" },
      text
        ? detailField(context, t("note"), text, { multiline: true })
        : h(
            "p",
            { class: "text-sm text-gray-500 dark:text-gray-400" },
            t("noteEmpty"),
          ),
      itemTimes(entry),
    ),
  );
}

export function cardDetail(
  context: Context,
  entry: StoredEntry,
  actions: DetailActions,
  revealed = false,
): HTMLElement {
  const card = readCard(entry.data);
  const expiry = expiryLabel(card);
  const expired = cardExpired(card);
  const secrets = h("div", { class: "space-y-3" });

  const showSecrets = () =>
    replace(
      secrets,
      detailField(context, t("cardNumber"), formatCardNumber(card.number)),
      card.cvv
        ? detailField(context, t("cardCvv"), card.cvv, { secret: true })
        : null,
      card.pin
        ? detailField(context, t("cardPin"), card.pin, { secret: true })
        : null,
    );

  const reveal = button({
    label: t("cardShow"),
    icon: "lock-open",
    variant: "secondary",
    onClick: async () => {
      if (await confirmMasterPassword(context)) showSecrets();
    },
  });

  if (revealed) showSecrets();
  else
    replace(
      secrets,
      h(
        "div",
        {
          class:
            "flex flex-wrap items-center justify-between gap-3 rounded-xl bg-gray-50 p-4 dark:bg-white/5",
        },
        h(
          "p",
          { class: "text-sm text-gray-600 dark:text-gray-300" },
          t("cardHidden"),
        ),
        reveal,
      ),
    );

  return article(
    actions,
    header(
      entry,
      cardAvatar("size-14"),
      metaLine(
        [cardSummary(card), expiry ? t("cardExpires", { date: expiry }) : null],
        cx(
          "mt-0.5 text-sm",
          expired
            ? "text-red-600 dark:text-red-400"
            : "text-gray-500 dark:text-gray-400",
        ),
      ),
      context,
      actions,
    ),
    h(
      "div",
      { class: "mt-8 space-y-3" },
      expired
        ? h(
            "div",
            {
              class:
                "flex gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300",
            },
            icon("exclamation-triangle", "size-5 shrink-0"),
            t("cardExpired"),
          )
        : null,
      card.cardholder
        ? detailField(context, t("cardholder"), card.cardholder)
        : null,
      expiry ? detailField(context, t("cardExpiry"), expiry) : null,
      secrets,
      entry.message
        ? detailField(context, t("note"), entry.message, { multiline: true })
        : null,
      itemTimes(entry),
    ),
  );
}

function dialogShell(
  title: string,
  form: HTMLFormElement,
): ReturnType<typeof openDialog> {
  return openDialog({ title, content: form });
}

function saving(
  target: ItemTarget,
  value: Entry,
  done: () => void,
  dialog: () => ReturnType<typeof openDialog>,
  error: ReturnType<typeof formError>,
  save: HTMLButtonElement,
): Promise<void> {
  setBusy(save, true, t("saving"));
  return target.save(value).then(
    () => {
      dialog().close();
      done();
    },
    (caught) => {
      error.show(describeError(caught));
      setBusy(save, false, t("save"));
    },
  );
}

export function editNote(
  context: Context,
  entry: StoredEntry | null,
  done: () => void,
  initialFolder = "",
  target = vaultTarget(context, entry),
): void {
  const title = textField({
    label: t("noteTitle"),
    name: "note-title",
    value: entry?.website ?? "",
    maxLength: 100,
  });
  const body = textField({
    label: t("note"),
    name: "note-text",
    value: entry ? readNote(entry.data) : "",
    multiline: true,
    required: false,
    maxLength: NOTE_LIMIT,
  });
  body.input.classList.add("min-h-48");
  const folder = folderPicker(context.account!, entry?.folder ?? initialFolder);
  let favorite = entry?.favorite ?? false;
  const error = formError();
  const save = button({ label: t("save"), type: "submit" });
  let dialog: ReturnType<typeof openDialog>;

  const form = h(
    "form",
    {
      class: "space-y-5",
      on: {
        submit: (event) => {
          event.preventDefault();
          error.show(null);
          const value = emptyEntry({
            website: title.value().trim(),
            message: "",
            folder: folder.value().trim(),
            favorite,
            kind: "note",
            data: noteData(body.value()),
          });
          if (value.website.length < 2)
            return title.setError(t("noteTitleRequired"));
          if (validateEntry(value) !== null)
            return error.show(t("errorInvalidField"));
          void saving(target, value, done, () => dialog, error, save);
        },
      },
    },
    title.root,
    body.root,
    target.personal ? folder.root : null,
    target.personal
      ? toggle({
          label: t("favorite"),
          checked: favorite,
          onChange: (checked) => (favorite = checked),
        })
      : null,
    error.root,
    h(
      "div",
      { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
      button({
        label: t("cancel"),
        variant: "secondary",
        onClick: () => dialog.close(),
      }),
      save,
    ),
  );

  dialog = dialogShell(entry ? t("editNote") : t("addNote"), form);
  queueMicrotask(() => title.input.focus());
}

export async function editCard(
  context: Context,
  entry: StoredEntry | null,
  done: () => void,
  initialFolder = "",
  confirmed = false,
  target = vaultTarget(context, entry),
): Promise<void> {
  if (entry && !confirmed && !(await confirmMasterPassword(context))) return;

  const card = entry ? readCard(entry.data) : readCard("");
  const name = textField({
    label: t("cardName"),
    name: "card-name",
    value: entry?.website ?? "",
    placeholder: t("cardNamePlaceholder"),
    required: false,
    showOptional: true,
    maxLength: 100,
  });
  const cardholder = textField({
    label: t("cardholder"),
    name: "cardholder",
    value: card.cardholder,
    autocomplete: "off",
    required: false,
    showOptional: true,
    maxLength: 100,
  });
  const number = textField({
    label: t("cardNumber"),
    name: "card-number",
    value: card.number ? formatCardNumber(card.number) : "",
    inputMode: "numeric",
    monospace: true,
    maxLength: 23,
  });
  const expiry = textField({
    label: t("cardExpiry"),
    name: "card-expiry",
    value: expiryLabel(card),
    placeholder: "MM/YY",
    inputMode: "numeric",
    required: false,
    showOptional: true,
    maxLength: 7,
  });
  const cvv = passwordField({
    label: t("cardCvv"),
    name: "card-cvv",
    value: card.cvv,
    autocomplete: "off",
    required: false,
    showOptional: true,
    maxLength: 4,
  });
  const pin = passwordField({
    label: t("cardPin"),
    name: "card-pin",
    value: card.pin,
    autocomplete: "off",
    required: false,
    showOptional: true,
    maxLength: 12,
  });
  const folder = folderPicker(context.account!, entry?.folder ?? initialFolder);
  const message = textField({
    label: t("note"),
    name: "message",
    value: entry?.message ?? "",
    multiline: true,
    required: false,
    maxLength: 5000,
  });
  let favorite = entry?.favorite ?? false;
  const error = formError();
  const save = button({ label: t("save"), type: "submit" });
  let dialog: ReturnType<typeof openDialog>;
  let acceptedUnusualNumber = "";

  const form = h(
    "form",
    {
      class: "space-y-5",
      on: {
        submit: (event) => {
          event.preventDefault();
          for (const field of [name, number, expiry, cvv, pin])
            field.setError(null);
          error.show(null);

          const digits = cardDigits(number.value());
          if (!/^\d{12,19}$/.test(digits))
            return number.setError(t("cardNumberInvalid"));
          if (!luhnValid(digits) && acceptedUnusualNumber !== digits) {
            acceptedUnusualNumber = digits;
            return number.setError(t("cardNumberUnusual"));
          }

          const [monthText = "", yearText = ""] = expiry
            .value()
            .trim()
            .split(/\s*\/\s*/);
          const expMonth = normalizeMonth(monthText);
          const expYear = normalizeYear(yearText);
          if (expiry.value().trim() && (!expMonth || expYear.length !== 4))
            return expiry.setError(t("cardExpiryInvalid"));
          if (cvv.value() && !/^\d{3,4}$/.test(cvv.value()))
            return cvv.setError(t("cardCvvInvalid"));

          const details: CardData = {
            cardholder: cardholder.value(),
            number: digits,
            expMonth,
            expYear,
            cvv: cvv.value(),
            pin: pin.value(),
          };
          const value = emptyEntry({
            website: name.value().trim() || cardSummary(details),
            message: message.value(),
            folder: folder.value().trim(),
            favorite,
            kind: "card",
            data: cardData(details),
          });
          if (validateEntry(value) !== null)
            return error.show(t("errorInvalidField"));
          void saving(target, value, done, () => dialog, error, save);
        },
      },
    },
    name.root,
    cardholder.root,
    number.root,
    h("div", { class: "grid grid-cols-2 gap-4" }, expiry.root, cvv.root),
    pin.root,
    target.personal ? folder.root : null,
    message.root,
    target.personal
      ? toggle({
          label: t("favorite"),
          checked: favorite,
          onChange: (checked) => (favorite = checked),
        })
      : null,
    error.root,
    h(
      "div",
      { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
      button({
        label: t("cancel"),
        variant: "secondary",
        onClick: () => dialog.close(),
      }),
      save,
    ),
  );

  dialog = dialogShell(entry ? t("editCard") : t("addCard"), form);
  queueMicrotask(() => (entry ? name : number).input.focus());
}
