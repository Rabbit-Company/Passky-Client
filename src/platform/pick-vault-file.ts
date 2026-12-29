import { VAULT_FILE_ENDING, VaultFilesError } from "../core/vault-files.ts";

/** Asks for a vault file through the picker the system has for pages, where the app has none of its own. */
export function pickVaultFile(): Promise<{ name: string; text: string } | null> {
	return new Promise((resolve, reject) => {
		// Any file can be picked: a phone greys out the endings it does not know when a page asks for one.
		const input = document.createElement("input");
		input.type = "file";
		input.hidden = true;
		input.addEventListener("cancel", () => {
			input.remove();
			resolve(null);
		});
		input.addEventListener("change", () => {
			const file = input.files?.[0];
			input.remove();
			if (!file) return resolve(null);
			if (file.size > 256 * 1024 * 1024) return reject(new VaultFilesError("too-large"));
			const name = file.name.endsWith(VAULT_FILE_ENDING) ? file.name.slice(0, -VAULT_FILE_ENDING.length) : file.name;
			file.text().then(
				(text) => resolve({ name, text }),
				() => reject(new VaultFilesError("failed")),
			);
		});
		document.body.append(input);
		input.click();
	});
}
