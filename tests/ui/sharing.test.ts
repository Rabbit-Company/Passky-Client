import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Passky, createKdf, emptyEntry, type SharingClient } from "@rabbit-company/passky-api";

import { noteData } from "../../src/core/cards.ts";
import { passwordHistory, rememberPassword } from "../../src/core/item-history.ts";

import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const password = "4d7f2a9c1e8b";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };

setDefaultTimeout(120_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

async function until(check: () => boolean, timeout = 20_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(25);
	}
}

const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const label = (element: Element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => label(candidate) === name);

function type(scope: ParentNode, selector: string, value: string): void {
	const input = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submit(fill: (dialog: HTMLDialogElement) => void): Promise<HTMLDialogElement> {
	await until(() => openDialog() !== null);
	const dialog = openDialog()!;
	fill(dialog);
	dialog.querySelector("form")!.requestSubmit();
	return dialog;
}

async function apiUser(name: string): Promise<{ username: string; sharing: SharingClient }> {
	counter += 1;
	const username = `${name}ui${counter}`;
	const passky = new Passky(server.url);
	await passky.register({
		username,
		email: `${username}@example.com`,
		password,
		kdf: createKdf(fast),
	});
	const session = (await passky.signIn(username, password)).session!;
	return { username, sharing: await session.setUpSharing(password) };
}

async function appUser(name: string): Promise<{ username: string; root: HTMLElement; context: Context }> {
	counter += 1;
	const username = `${name}ui${counter}`;
	await new Passky(server.url).register({
		username,
		email: `${username}@example.com`,
		password,
		kdf: createKdf(fast),
	});

	const root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform(), "10.0.0");
	buttonNamed(root, "Custom server")!.click();
	type(root, "input[name=server]", server.url);
	type(root, "input[name=username]", username);
	type(root, "input[name=password]", password);
	root.querySelector("form")!.requestSubmit();
	await until(() => context.account !== null && !context.account.locked);
	context.show({ name: "main", section: "sharing" });

	return { username, root, context };
}

test.skipIf(serverMissing)("sets up sharing, verifies a contact, shares a folder and shows the other side's item", async () => {
	const ana = await appUser("ana");
	const bob = await apiUser("bob");

	await until(() => buttonNamed(ana.root, "Set up sharing") !== undefined);
	buttonNamed(ana.root, "Set up sharing")!.click();
	await submit((dialog) => type(dialog, "input[name=password]", password));
	await until(() => ana.root.textContent!.includes("Your contact code"));

	const code = ana.root.querySelector("[aria-label='Your contact code']")!.textContent!;
	expect(code).toMatch(/^\d{5}( \d{5}){5}$/);

	buttonNamed(ana.root, "Add contact")!.click();
	const refused = await submit((dialog) => {
		type(dialog, "input[name=contact]", "nobody.here");
		type(dialog, "input[name=code]", bob.sharing.contactCode);
	});
	await until(() => refused.textContent!.includes("nobody.here has not set up sharing on this server."));
	type(refused, "input[name=contact]", bob.username);
	type(refused, "input[name=code]", "00000 00000 00000 00000 00000 00000");
	refused.querySelector("form")!.requestSubmit();
	await until(() => refused.textContent!.includes("The code does not match"));
	type(refused, "input[name=code]", bob.sharing.contactCode);
	refused.querySelector("form")!.requestSubmit();
	await until(() => openDialog() === null && ana.root.textContent!.includes(bob.username));

	buttonNamed(ana.root, "New shared folder")!.click();
	await submit((dialog) => {
		type(dialog, "input[name=folder]", "Family");
		const role = dialog.querySelector<HTMLSelectElement>(`select[name=role-${bob.username}]`)!;
		role.value = "editor";
		role.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await until(() => buttonNamed(ana.root, "Manage members") !== undefined);
	// Each member chip shows the name and the role as separate parts.
	const chips = [...ana.root.querySelectorAll("p")].map((line) => [...line.querySelectorAll(".truncate")].map((part) => part.textContent));
	expect(chips).toContainEqual([bob.username, "Can edit"]);

	expect(await bob.sharing.verifyContact(ana.username, code)).toBe(true);
	const folder = (await bob.sharing.folders())[0]!;
	expect(folder.name).toBe("Family");
	await bob.sharing.accept(folder.folderId);
	await bob.sharing.addItem(
		folder.folderId,
		emptyEntry({
			website: "bank.example",
			username: "ana.novak",
			password: "9f3b7c21d6e4",
		}),
	);

	buttonNamed(ana.root, "Back")!.click();
	await until(
		() => ana.root.textContent!.includes("Your contact code") && [...ana.root.querySelectorAll("li button")].some((row) => row.textContent?.includes("Family")),
	);
	[...ana.root.querySelectorAll<HTMLButtonElement>("li button")].find((row) => row.textContent?.includes("Family"))!.click();
	await until(() => ana.root.textContent!.includes("bank.example"));
	expect(ana.root.textContent).toContain(`Changed by ${bob.username}`);
});

test.skipIf(serverMissing)("keeps an invitation from an unverified owner closed until the owner is verified", async () => {
	const ana = await appUser("ana");
	const carol = await apiUser("carol");
	await until(() => buttonNamed(ana.root, "Set up sharing") !== undefined);
	buttonNamed(ana.root, "Set up sharing")!.click();
	await submit((dialog) => type(dialog, "input[name=password]", password));
	await until(() => ana.root.textContent!.includes("Your contact code"));
	const code = ana.root.querySelector("[aria-label='Your contact code']")!.textContent!;

	expect(await carol.sharing.verifyContact(ana.username, code)).toBe(true);
	await carol.sharing.create("Secrets", [{ username: ana.username, role: "viewer" }]);

	ana.context.show({ name: "main", section: "vault" });
	ana.context.show({ name: "main", section: "sharing" });
	await until(() => ana.root.textContent!.includes(`Invitation from ${carol.username}`));
	expect(ana.root.textContent).toContain(`Verify ${carol.username} to open this invitation.`);
	expect(ana.root.textContent).not.toContain("Secrets");
	expect(buttonNamed(ana.root, "Accept")).toBeUndefined();

	buttonNamed(ana.root, `Verify ${carol.username}`)!.click();
	await submit((dialog) => type(dialog, "input[name=code]", carol.sharing.contactCode));
	await until(() => ana.root.textContent!.includes("Secrets") && buttonNamed(ana.root, "Accept") !== undefined);
});

test.skipIf(serverMissing)("adds a secure note to a shared folder and opens a member's note", async () => {
	const ana = await appUser("ana");
	const bob = await apiUser("bob");
	await until(() => buttonNamed(ana.root, "Set up sharing") !== undefined);
	buttonNamed(ana.root, "Set up sharing")!.click();
	await submit((dialog) => type(dialog, "input[name=password]", password));
	await until(() => ana.root.textContent!.includes("Your contact code"));
	const code = ana.root.querySelector("[aria-label='Your contact code']")!.textContent!;

	expect(await bob.sharing.verifyContact(ana.username, code)).toBe(true);
	const folderId = await bob.sharing.create("Home", [{ username: ana.username, role: "editor" }]);
	await bob.sharing.addItem(
		folderId,
		emptyEntry({
			website: "Alarm code",
			kind: "note",
			data: noteData("Front door 4417"),
		}),
	);

	ana.context.show({ name: "main", section: "vault" });
	ana.context.show({ name: "main", section: "sharing" });
	await until(() => buttonNamed(ana.root, `Verify ${bob.username}`) !== undefined);
	buttonNamed(ana.root, `Verify ${bob.username}`)!.click();
	await submit((dialog) => type(dialog, "input[name=code]", bob.sharing.contactCode));
	await until(() => buttonNamed(ana.root, "Accept") !== undefined);
	buttonNamed(ana.root, "Accept")!.click();
	await until(() => [...ana.root.querySelectorAll("li button")].some((row) => row.textContent?.includes("Home")));
	[...ana.root.querySelectorAll<HTMLButtonElement>("li button")].find((row) => row.textContent?.includes("Home"))!.click();

	await until(() => buttonNamed(ana.root, "Add item") !== undefined);
	buttonNamed(ana.root, "Add item")!.click();
	await until(() => document.querySelector("[role=menuitem]") !== null);
	[...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((item) => item.textContent?.trim() === "Secure note")!.click();
	await submit((dialog) => {
		expect(dialog.querySelector("[name=folder-choice], [name=folder]")).toBeNull();
		type(dialog, "input[name=note-title]", "Garage");
		type(dialog, "textarea[name=note-text]", "Remote is in the drawer");
	});
	await until(() => ana.root.textContent!.includes("Garage"));

	const garage = (await bob.sharing.open(folderId)).entries.find((item) => item.entry.website === "Garage")!;
	expect(garage.entry.kind).toBe("note");
	expect(garage.author).toBe(ana.username);

	[...ana.root.querySelectorAll<HTMLButtonElement>("li button")].find((row) => row.textContent?.includes("Alarm code"))!.click();
	await until(() => ana.root.textContent!.includes("Front door 4417"));
	expect(buttonNamed(ana.root, "Back")).toBeDefined();
});

test.skipIf(serverMissing)("shares a copy of a vault item into a shared folder", async () => {
	const ana = await appUser("ana");
	const bob = await apiUser("bob");
	await until(() => buttonNamed(ana.root, "Set up sharing") !== undefined);
	buttonNamed(ana.root, "Set up sharing")!.click();
	await submit((dialog) => type(dialog, "input[name=password]", password));
	await until(() => ana.root.textContent!.includes("Your contact code"));
	const code = ana.root.querySelector("[aria-label='Your contact code']")!.textContent!;

	expect(await bob.sharing.verifyContact(ana.username, code)).toBe(true);
	const folderId = await bob.sharing.create("Family", [{ username: ana.username, role: "editor" }]);
	ana.context.show({ name: "main", section: "vault" });
	ana.context.show({ name: "main", section: "sharing" });
	await until(() => buttonNamed(ana.root, `Verify ${bob.username}`) !== undefined);
	buttonNamed(ana.root, `Verify ${bob.username}`)!.click();
	await submit((dialog) => type(dialog, "input[name=code]", bob.sharing.contactCode));
	await until(() => buttonNamed(ana.root, "Accept") !== undefined);
	buttonNamed(ana.root, "Accept")!.click();
	await until(() => [...ana.root.querySelectorAll("li button")].some((row) => row.textContent?.includes("Family")));

	await ana.context.account!.add(
		emptyEntry({
			website: "router.example",
			username: "admin",
			password: "7c2d4b9e1f06",
			folder: "Home",
			favorite: true,
		}),
	);
	// The password was changed before sharing, so the login remembers the one it had.
	const router = () => ana.context.account!.entries.find((entry) => entry.website === "router.example")!;
	await ana.context.account!.update(router().id, { ...router(), password: "3e8a5f1c9b27" });
	expect(passwordHistory(router().data).map((old) => old.password)).toEqual(["7c2d4b9e1f06"]);

	ana.context.show({ name: "main", section: "vault" });
	await until(() => [...ana.root.querySelectorAll("li button")].some((row) => row.textContent?.includes("router.example")));
	[...ana.root.querySelectorAll<HTMLButtonElement>("li button")].find((row) => row.textContent?.includes("router.example"))!.click();
	await until(() => buttonNamed(ana.root, "Share") !== undefined);
	expect(ana.root.textContent).toContain("Password history");
	buttonNamed(ana.root, "Share")!.click();
	await submit((dialog) => expect(dialog.querySelector<HTMLSelectElement>("select[name=shared-folder]")!.selectedOptions[0]!.textContent).toBe("Family"));
	await until(() => openDialog() === null);

	const shared = (await bob.sharing.open(folderId)).entries.find((item) => item.entry.website === "router.example")!;
	expect(shared.entry.password).toBe("3e8a5f1c9b27");
	expect(shared.entry.folder).toBe("");
	expect(shared.entry.favorite).toBe(false);
	expect(shared.author).toBe(ana.username);
	expect(ana.context.account!.entries.some((entry) => entry.website === "router.example")).toBe(true);

	// The earlier password stays with its owner: the people of the folder get the login as it is now.
	expect(shared.entry.data).not.toContain("7c2d4b9e1f06");
	expect(passwordHistory(shared.entry.data)).toEqual([]);
	expect(passwordHistory(router().data)).toHaveLength(1);

	// A shared login that came with earlier passwords anyway, as from another client, does not show them.
	await bob.sharing.addItem(
		folderId,
		emptyEntry({ website: "camera.example", username: "operator", password: "9a4c7e2b5d18", data: rememberPassword("", [], "1f6b3d8a0c57", "9a4c7e2b5d18") }),
	);
	const rowNamed = (name: string) => [...ana.root.querySelectorAll<HTMLButtonElement>("li button")].find((row) => row.textContent?.includes(name));
	ana.context.show({ name: "main", section: "vault" });
	ana.context.show({ name: "main", section: "sharing" });
	await until(() => rowNamed("Family") !== undefined);
	rowNamed("Family")!.click();
	await until(() => rowNamed("camera.example") !== undefined);
	rowNamed("camera.example")!.click();
	await until(() => ana.root.textContent!.includes("operator"));
	expect(ana.root.textContent).not.toContain("Password history");
	expect(ana.root.innerHTML).not.toContain("1f6b3d8a0c57");
});
