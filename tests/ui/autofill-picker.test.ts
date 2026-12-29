import { describe, expect, test } from "bun:test";
import { emptyEntry, type Entry, type StoredEntry } from "@rabbit-company/passky-api";

import { autofillPicker } from "../../src/ui/views/autofill-picker.ts";
import type { Context } from "../../src/ui/context.ts";
import { testPlatform } from "./support.ts";

function picker(
	request: { domain: string | null; package: string | null; label?: string; asksEmail?: boolean; entryId?: string },
	options: { itemTypes?: boolean; apps?: string[]; email?: string } = {},
) {
	const entries = ["burrowgate.org", "uptime-monitor.org", "example.com"].map(
		(website, index) =>
			({
				...emptyEntry({
					website,
					username: `user${index}`,
					password: `Pass-${index}`,
					data:
						index === 2 && options.apps ? JSON.stringify({ apps: options.apps }) : index === 0 && options.email ? JSON.stringify({ email: options.email }) : "",
				}),
				id: index + 1,
			}) as StoredEntry,
	);
	const filled: string[][] = [];
	const updated: { id: number; value: Entry }[] = [];
	const platform = testPlatform({
		autofill: {
			request: async () => null,
			fill: async (username, password) => void filled.push([username, password]),
			enabled: async () => true,
			setup: async () => undefined,
		},
	});
	const account = {
		entries,
		capabilities: { itemTypes: options.itemTypes ?? true },
		update: async (id: number, value: Entry) => void updated.push({ id, value }),
	};
	const context = {
		account,
		platform,
		settings: { websiteIcons: false },
	} as unknown as Context;
	const root = autofillPicker(context, request);
	document.body.replaceChildren(root);
	const names = () => [...root.querySelectorAll("li p:first-child")].map((name) => name.textContent);
	const pick = async (name: string) => {
		[...root.querySelectorAll<HTMLButtonElement>("li button")].find((row) => row.textContent?.includes(name))!.click();
		await Bun.sleep(10);
	};
	const approve = async () => {
		document.querySelector<HTMLDialogElement>("dialog[open]")!.querySelector("form")!.requestSubmit();
		await Bun.sleep(10);
	};
	return { root, filled, updated, names, pick, approve };
}

describe("the autofill picker", () => {
	test("shows only the logins of the site that asked and fills the chosen one", async () => {
		const { filled, updated, names, pick } = picker({
			domain: "burrowgate.org",
			package: "com.android.chrome",
		});
		expect(names()).toEqual(["burrowgate.org"]);
		await pick("burrowgate.org");
		expect(filled).toEqual([["user0", "Pass-0"]]);
		expect(updated).toEqual([]);
	});

	test("fills a login tapped above the iOS keyboard right away, and only for its own website", async () => {
		const tapped = picker({ domain: "burrowgate.org", package: null, entryId: "1" });
		await Bun.sleep(10);
		expect(tapped.filled).toEqual([["user0", "Pass-0"]]);

		for (const entryId of ["2", "99"]) {
			const other = picker({ domain: "burrowgate.org", package: null, entryId });
			await Bun.sleep(10);
			expect(other.filled).toEqual([]);
			expect(other.names()).toEqual(["burrowgate.org"]);
		}
	});

	test("fills the email when the app asks for one", async () => {
		for (const asksEmail of [true, false]) {
			const { filled, pick } = picker({ domain: "burrowgate.org", package: "com.android.chrome", asksEmail }, { email: "ana@burrowgate.org" });
			await pick("burrowgate.org");
			expect(filled).toEqual([[asksEmail ? "ana@burrowgate.org" : "user0", "Pass-0"]]);
		}
	});

	test("ignores a website that another app shows inside itself", async () => {
		const { root, names, pick, approve, filled, updated } = picker({
			domain: "burrowgate.org",
			package: "com.example.reader",
		});

		expect(names()).toEqual(["burrowgate.org", "uptime-monitor.org", "example.com"]);
		expect(root.querySelector("header")!.textContent).toContain("com.example.reader");
		expect(root.querySelector("header")!.textContent).not.toContain("burrowgate.org");
		expect(root.textContent).toContain("Passky will remember your choice.");

		await pick("burrowgate.org");
		expect(filled).toEqual([]);
		expect(document.querySelector("dialog[open]")!.textContent).toContain("com.example.reader");
		expect(document.querySelector("dialog[open]")!.textContent).toContain("burrowgate.org");
		await approve();
		expect(JSON.parse(updated[0]!.value.data)).toEqual({
			apps: ["com.example.reader"],
		});
		expect(filled).toEqual([["user0", "Pass-0"]]);
	});

	test("matches an app by its remembered logins even when it shows another website", () => {
		const { names } = picker({ domain: "burrowgate.org", package: "com.example.app" }, { apps: ["com.example.app"] });
		expect(names()).toEqual(["example.com"]);
	});

	test("shows every login with search when an app asks for the first time", () => {
		const { root, names } = picker({
			domain: null,
			package: "org.burrowgate.android",
			label: "GitHub",
		});
		expect(names()).toEqual(["burrowgate.org", "uptime-monitor.org", "example.com"]);
		expect(root.querySelector("header")!.textContent).toContain("GitHub");
		expect(root.querySelector("header")!.textContent).toContain("org.burrowgate.android");
		expect(root.textContent).toContain("Passky will remember your choice.");

		const search = root.querySelector<HTMLInputElement>("input[type=search]")!;
		search.value = "uptime";
		search.dispatchEvent(new Event("input"));
		expect(names()).toEqual(["uptime-monitor.org"]);
	});

	test("remembers the app on the chosen login before filling", async () => {
		const { filled, updated, pick, approve } = picker({
			domain: null,
			package: "org.burrowgate.android",
		});
		await pick("uptime-monitor.org");
		expect(filled).toEqual([]);
		await approve();

		expect(updated).toHaveLength(1);
		expect(updated[0]!.id).toBe(2);
		expect(JSON.parse(updated[0]!.value.data)).toEqual({
			apps: ["org.burrowgate.android"],
		});
		expect((updated[0]!.value as Partial<StoredEntry>).id).toBeUndefined();
		expect(filled).toEqual([["user1", "Pass-1"]]);
	});

	test("offers remembered logins first and does not save them again", async () => {
		const { root, updated, names, pick } = picker({ domain: null, package: "com.example.app" }, { apps: ["com.example.app"] });
		expect(names()).toEqual(["example.com"]);
		expect(root.textContent).not.toContain("Passky will remember your choice.");
		await pick("example.com");
		expect(updated).toEqual([]);
	});

	test("never remembers a browser or saves on servers without item types", async () => {
		const browser = picker({ domain: null, package: "com.android.chrome" });
		await browser.pick("burrowgate.org");
		expect(browser.updated).toEqual([]);

		const legacy = picker({ domain: null, package: "org.burrowgate.android" }, { itemTypes: false });
		await legacy.pick("burrowgate.org");
		await legacy.approve();
		expect(legacy.updated).toEqual([]);
		expect(legacy.filled).toEqual([["user0", "Pass-0"]]);
	});

	test("cancelling an app fill keeps the password private", async () => {
		const chosen = picker({ domain: null, package: "com.example.reader" });
		await chosen.pick("burrowgate.org");
		document.querySelector<HTMLDialogElement>("dialog[open]")!.close();
		expect(chosen.filled).toEqual([]);
		expect(chosen.updated).toEqual([]);
	});
});
