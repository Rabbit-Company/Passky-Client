import { expect, test } from "bun:test";

import { openDialog } from "../../src/ui/components/dialog.ts";
import { toast } from "../../src/ui/components/toast.ts";

test("toasts stay above modal backdrops as dialogs open and close", async () => {
	document.body.replaceChildren();
	toast("Before the dialog");
	const region = document.querySelector<HTMLElement>("[role=status]")!;
	const first = openDialog({ title: "First", content: document.createElement("div") });
	expect(region.parentElement).toBe(first.element);

	toast("Inside the dialog");
	const second = openDialog({ title: "Second", content: document.createElement("div") });
	expect(region.parentElement).toBe(second.element);
	expect(region.textContent).toContain("Inside the dialog");

	second.close();
	await Bun.sleep(0);
	expect(region.parentElement).toBe(first.element);
	first.close();
	await Bun.sleep(0);
	expect(region.parentElement).toBe(document.body);
});

test("a toast created inside a modal joins that modal", async () => {
	document.body.replaceChildren();
	const dialog = openDialog({ title: "Generate password", content: document.createElement("div") });
	toast("Password generated");
	const region = document.querySelector<HTMLElement>("[role=status]")!;
	expect(region.parentElement).toBe(dialog.element);
	expect(region.textContent).toContain("Password generated");
	dialog.close();
	await Bun.sleep(0);
	expect(region.parentElement).toBe(document.body);
});
