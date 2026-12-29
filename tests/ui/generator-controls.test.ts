import { expect, test } from "bun:test";

import { defaultGeneratorOptions, passphraseLimits, type GeneratorOptions } from "../../src/core/generator.ts";
import { coloredPassword, generatorControls } from "../../src/ui/components/generator-controls.ts";

function setup(initial: GeneratorOptions = defaultGeneratorOptions) {
	const changes: GeneratorOptions[] = [];
	const controls = generatorControls(initial, (next) => changes.push(next));
	const radio = (name: string) => controls.root.querySelector<HTMLButtonElement>(`button[role=radio][aria-label="${name}"]`)!;
	const chip = (name: string) => controls.root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"][aria-pressed]`);
	const slider = (name: string) => controls.root.querySelector<HTMLInputElement>(`input[name=${name}]`);
	return { controls, changes, radio, chip, slider };
}

test("switches between password and passphrase choices without losing either", () => {
	const { controls, changes, radio, chip, slider } = setup();
	expect(radio("Password").getAttribute("aria-checked")).toBe("true");
	expect(slider("generator-length")).not.toBeNull();
	expect(slider("generator-words")).toBeNull();

	chip("Symbols")!.click();
	radio("Passphrase").click();
	expect(radio("Passphrase").getAttribute("aria-checked")).toBe("true");
	expect(radio("Password").getAttribute("aria-checked")).toBe("false");
	expect(slider("generator-length")).toBeNull();
	expect(chip("Symbols")).toBeNull();
	expect(chip("Capital letters")!.getAttribute("aria-pressed")).toBe("true");
	expect(chip("Add a number")!.getAttribute("aria-pressed")).toBe("true");

	radio("Password").click();
	expect(chip("Symbols")!.getAttribute("aria-pressed")).toBe("false");
	expect(controls.options()).toMatchObject({ kind: "password", symbols: false });
	expect(changes.map((change) => change.kind)).toEqual(["password", "passphrase", "password"]);
});

test("changes the passphrase choices", () => {
	const { controls, changes, radio, chip, slider } = setup({ ...defaultGeneratorOptions, kind: "passphrase" });
	const words = slider("generator-words")!;
	expect(words.min).toBe(String(passphraseLimits.min));
	expect(words.max).toBe(String(passphraseLimits.max));
	words.value = "8";
	words.dispatchEvent(new Event("input", { bubbles: true }));
	chip("Capital letters")!.click();
	chip("Add a number")!.click();

	expect(radio("Hyphen").getAttribute("aria-checked")).toBe("true");
	expect(radio("Space").textContent).toBe("Space");
	expect(radio("Dot").textContent).toBe(".");
	radio("Space").click();
	expect(radio("Space").getAttribute("aria-checked")).toBe("true");
	expect(radio("Hyphen").getAttribute("aria-checked")).toBe("false");

	expect(controls.options()).toMatchObject({ kind: "passphrase", words: 8, capitalize: false, wordNumber: false, separator: " " });
	expect(changes.at(-1)).toEqual(controls.options());
});

test("does not report a change when the chosen type is chosen again", () => {
	const { changes, radio } = setup();
	radio("Password").click();
	expect(changes).toHaveLength(0);
});

test("lets a passphrase wrap between words but keeps a password in one piece", () => {
	const breaks = (nodes: HTMLElement[]) => nodes.filter((node) => node.tagName === "WBR").length;
	const phrase = coloredPassword("Lantern.Orbit7.Meadow", true);
	expect(breaks(phrase)).toBe(2);
	expect(phrase.map((node) => node.textContent).join("")).toBe("Lantern.Orbit7.Meadow");
	expect(breaks(coloredPassword("a.b-c_d", false))).toBe(0);
});
