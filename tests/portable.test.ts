import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readZipEntry } from "../src/core/zip.ts";
import { marker, note, portableFiles, zip } from "../scripts/portable.ts";

const root = join(import.meta.dir, "..");
const text = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? new Uint8Array());

describe("the portable Windows app", () => {
	test("has the file the app looks for beside itself", () => {
		const profile = readFileSync(join(root, "src-tauri", "src", "profile.rs"), "utf8");
		expect(profile).toContain(`PORTABLE_MARKER: &str = "${marker}"`);
		expect(portableFiles(new Uint8Array()).map((file) => file.name)).toEqual(["Passky.exe", marker]);
	});

	test("explains itself to the person who opens the note", () => {
		for (const said of ["data", "master password", "Windows Hello", "WebView2", "Delete this file"]) expect(note).toContain(said);
		// Notepad on older Windows shows a note without these line endings as one line.
		expect(note.split("\r\n").length).toBeGreaterThan(10);
		expect(note.replaceAll("\r\n", "")).not.toContain("\n");
	});

	test("is released beside the installers", () => {
		const workflow = readFileSync(join(root, ".github", "workflows", "client-release.yml"), "utf8");
		expect(workflow).toContain("bun run portable");
		expect(workflow).toContain("dist/portable/Passky_*_x64-portable.zip");
		expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.portable).toBe("bun run scripts/portable.ts");
	});
});

describe("the zip of the portable app", () => {
	// Bytes that compress well and bytes that do not, as an app holds both.
	const executable = new Uint8Array(200_000);
	for (let index = 0; index < executable.length; index += 1) executable[index] = index < 100_000 ? index % 7 : (index * 2654435761) >>> 24;
	const packed = zip(portableFiles(executable), new Date(2026, 11, 29, 10, 30, 8)) as Uint8Array<ArrayBuffer>;

	test("holds every file as it was", async () => {
		expect(await readZipEntry(packed, "Passky.exe")).toEqual(executable);
		expect(text(await readZipEntry(packed, marker))).toBe(note);
		expect(await readZipEntry(packed, "data")).toBeNull();
		expect(packed.length).toBeLessThan(executable.length);
	});

	test("opens in the system's own unzip", async () => {
		const unzip = Bun.which("unzip");
		if (!unzip) return;
		const file = join(tmpdir(), `passky-portable-test-${process.pid}.zip`);
		await Bun.write(file, packed);
		try {
			const check = Bun.spawnSync([unzip, "-t", file]);
			expect(check.exitCode).toBe(0);
			const listing = Bun.spawnSync([unzip, "-l", file]).stdout.toString();
			expect(listing).toContain("Passky.exe");
			expect(listing).toContain(marker);
			expect(listing).toContain("2026");
			expect(Bun.spawnSync([unzip, "-p", file, marker]).stdout.toString()).toBe(note);
		} finally {
			await Bun.file(file).delete();
		}
	});

	test("keeps names that are not plain letters", async () => {
		const named = zip([{ name: "šifra.txt", data: new TextEncoder().encode("ž") }]) as Uint8Array<ArrayBuffer>;
		expect(text(await readZipEntry(named, "šifra.txt"))).toBe("ž");
	});
});
