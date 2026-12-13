import { FIELD_NAME_MAX, FIELD_VALUE_MAX, customFields, withCustomFields, type CustomField } from "../../core/custom-fields.ts";
import { normalizeDate } from "../../core/identities.ts";
import { h, replace } from "../dom.ts";
import { t } from "../i18n.ts";
import { button } from "./button.ts";
import { checkbox, inputClass, passwordField, selectField, textField } from "./fields.ts";

export interface CustomFieldsEditor {
	root: HTMLElement;
	/** Puts the fields into the new `data` of the item. */
	apply(data: string): string;
}

interface Row {
	root: HTMLElement;
	focus(): void;
	value(): CustomField;
}

interface Control {
	root: HTMLElement;
	value(): string;
	/** Puts dots in place of the value, with a button that shows it. */
	conceal(hidden: boolean): void;
}

type FieldType = NonNullable<CustomField["type"]> | "text";

const options = (value: string) => ({ label: t("fieldValue"), name: "field-value", value, autocomplete: "off", required: false, compact: true });
const limit = (value: string) => Math.max(FIELD_VALUE_MAX, value.length);

function singleLine(text: string): Control {
	const value = text.replace(/\s*[\r\n]+\s*/g, " ");
	const line = passwordField({ ...options(value), maxLength: limit(value) });
	const eye = line.root.querySelector<HTMLButtonElement>("button")!;
	return {
		root: line.root,
		value: line.value,
		conceal: (hidden) => {
			line.reveal(!hidden);
			eye.hidden = !hidden;
		},
	};
}

function maskedControl(text: string, type: "multiline" | "date"): Control {
	const lines = textField(type === "multiline" ? { ...options(text), multiline: true, maxLength: limit(text) } : { ...options(text), type: "date" });
	const mask = h("div", { class: `${inputClass} ${type === "multiline" ? "min-h-24 " : ""}font-mono`, attrs: { "aria-hidden": "true" } }, "••••••••");
	let hidden = false;
	let revealed = false;
	const show = () => {
		const concealed = hidden && !revealed;
		lines.input.hidden = concealed;
		lines.input.style.display = concealed ? "none" : "";
		mask.hidden = !concealed;
		mask.style.display = concealed ? "" : "none";
		reveal.hidden = !hidden;
		reveal.textContent = concealed ? t("show") : t("hide");
	};
	const reveal = button({
		label: t("show"),
		variant: "ghost",
		size: "sm",
		onClick: () => {
			revealed = !revealed;
			show();
			if (revealed) lines.input.focus();
		},
	});
	lines.input.addEventListener("blur", (event) => {
		if (!hidden || !lines.value() || (event as FocusEvent).relatedTarget === reveal) return;
		revealed = false;
		show();
	});
	lines.input.after(mask);
	return {
		root: h("div", { class: "space-y-3" }, lines.root, reveal),
		value: lines.value,
		conceal: (next) => {
			hidden = next;
			// An empty one has nothing to hide, and has to be typed first.
			revealed = lines.value() === "";
			show();
		},
	};
}

function multiline(text: string): Control {
	return maskedControl(text, "multiline");
}

function date(text: string): Control {
	return maskedControl(normalizeDate(text), "date");
}

const controls: Record<FieldType, (value: string) => Control> = { text: singleLine, multiline, date };

function fieldRow(field: CustomField, remove: (row: Row) => void): Row {
	const name = textField({ label: t("fieldName"), name: "field-name", value: field.name, required: false, compact: true, maxLength: FIELD_NAME_MAX });
	const hidden = checkbox({ label: t("fieldHidden"), name: "field-hidden", checked: field.hidden });
	const slot = h("div");
	let type: FieldType = field.type ?? "text";
	// What was typed before the type changed, so that changing it back by itself loses nothing.
	let typed = field.value;
	let control: Control;
	let shown: string;

	const show = () => {
		control = controls[type](typed);
		shown = control.value();
		control.conceal(hidden.input.checked);
		replace(slot, control.root);
	};
	show();
	hidden.input.addEventListener("change", () => control.conceal(hidden.input.checked));

	const kind = selectField<FieldType>({
		label: t("fieldType"),
		name: "field-type",
		value: type,
		compact: true,
		choices: [
			{ value: "text", label: t("fieldSingleLine") },
			{ value: "multiline", label: t("fieldMultiline") },
			{ value: "date", label: t("fieldDate") },
		],
		onChange: (next) => {
			if (control.value() !== shown) typed = control.value();
			type = next;
			show();
		},
	});

	const row: Row = {
		root: h(
			"div",
			{
				class: "space-y-3 rounded-lg bg-gray-50 p-3 ring-1 ring-gray-900/10 dark:bg-white/5 dark:ring-white/10",
				attrs: { role: "group", "aria-label": t("customField") },
			},
			h("div", { class: "grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]" }, name.root, kind),
			slot,
			h(
				"div",
				{ class: "flex items-center justify-between gap-2" },
				hidden.root,
				button({ label: t("removeField"), icon: "trash", iconOnly: true, variant: "ghost", size: "sm", onClick: () => remove(row) }),
			),
		),
		focus: () => name.input.focus(),
		value: () => ({
			name: name.value().trim(),
			value: control.value(),
			hidden: hidden.input.checked,
			...(type === "text" ? {} : { type }),
		}),
	};
	return row;
}

/** Lets people add fields of their own to an item, below the ones every item of its type has. */
export function customFieldsEditor(data: string): CustomFieldsEditor {
	const rows: Row[] = [];
	const list = h("div", { class: "space-y-3" });
	const add = button({
		label: t("addField"),
		icon: "plus",
		variant: "secondary",
		size: "sm",
		onClick: () => append({ name: "", value: "", hidden: false }).focus(),
	});
	const update = () => void (list.hidden = rows.length === 0);
	const remove = (row: Row) => {
		rows.splice(rows.indexOf(row), 1);
		row.root.remove();
		update();
		add.focus();
	};
	const append = (field: CustomField): Row => {
		const row = fieldRow(field, remove);
		rows.push(row);
		list.append(row.root);
		update();
		return row;
	};
	for (const field of customFields(data)) append(field);
	update();

	return {
		root: h("div", { class: "space-y-3" }, h("p", { class: "text-sm/6 font-medium text-gray-900 dark:text-white" }, t("customFields")), list, add),
		apply: (next) =>
			withCustomFields(
				next,
				rows
					.map((row) => row.value())
					.filter(({ name, value }) => name || value.trim())
					.map((field) => ({ ...field, name: field.name || t("customField") })),
			),
	};
}
