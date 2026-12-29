export const narrowQuery = "(max-width: 479px)";

export function neededHeight(root: ParentNode): number | null {
	const content = root.querySelector<HTMLElement>("[data-auth-content]");
	const page = content?.parentElement;
	if (!content || !page) return null;

	const style = getComputedStyle(page);
	return content.getBoundingClientRect().height + (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
}

export interface FormState {
	values: Map<string, string>;
	choices: Map<string, number>;
	focused: string | null;
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const fields = (root: ParentNode) => [...root.querySelectorAll<Field>("input[name], textarea[name], select[name]")];
const radioGroups = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[role=radiogroup][aria-label]")];

export function readForm(root: ParentNode): FormState {
	const values = new Map(fields(root).map((field) => [field.name, field.value]));
	const choices = new Map(
		radioGroups(root).map((group) => [
			group.getAttribute("aria-label")!,
			[...group.querySelectorAll("[role=radio]")].findIndex((radio) => radio.getAttribute("aria-checked") === "true"),
		]),
	);
	const active = document.activeElement;
	const focused = active && root.contains(active) && "name" in active && typeof active.name === "string" ? active.name : null;

	return { values, choices, focused };
}

export function formMode(root: ParentNode): string {
	return [...readForm(root).choices].map(([group, index]) => `${group}=${index}`).join("\n");
}

export function measureModes(root: ParentNode): Map<string, number> {
	const heights = new Map<string, number>();
	const measure = () => {
		const needed = neededHeight(root);
		if (needed !== null) heights.set(formMode(root), needed);
	};

	measure();
	for (const group of radioGroups(root)) {
		const radios = [...group.querySelectorAll<HTMLElement>("[role=radio]")];
		const chosen = radios.findIndex((radio) => radio.getAttribute("aria-checked") === "true");
		for (const [index, radio] of radios.entries()) {
			if (index === chosen) continue;
			radio.click();
			measure();
		}
		radios[chosen]?.click();
	}
	return heights;
}

export function restoreForm(root: ParentNode, state: FormState): void {
	for (const group of radioGroups(root)) {
		const index = state.choices.get(group.getAttribute("aria-label")!);
		if (index !== undefined && index >= 0) group.querySelectorAll<HTMLElement>("[role=radio]")[index]?.click();
	}

	for (const field of fields(root)) {
		const value = state.values.get(field.name);
		if (value === undefined || value === field.value) continue;
		field.value = value;
		field.dispatchEvent(new Event("input", { bubbles: true }));
	}

	if (state.focused)
		queueMicrotask(() =>
			fields(root)
				.find((field) => field.name === state.focused)
				?.focus(),
		);
}
