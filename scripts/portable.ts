// Packs the portable Windows app:
//   bun run portable   after building the Windows app, which the release workflow does with `tauri build`,
//                      writes dist/portable/Passky_<version>_x64-portable.zip
// The zip holds Passky.exe and portable.txt. With that file beside it, Passky keeps everything it stores in a "data"
// folder beside itself (see src-tauri/src/profile.rs), so it needs no installer and runs from a USB drive.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** The file that makes Passky portable. It must be the PORTABLE_MARKER of src-tauri/src/profile.rs. */
export const marker = "portable.txt";

/** What portable.txt says. People open it to learn what the download is, so it is written for them. */
export const note = [
	"Passky, the portable app",
	"",
	"This file makes Passky portable. While it is beside Passky.exe, Passky keeps everything it stores in the",
	'"data" folder beside it and not on the computer. Move this whole folder, for example to a USB drive, and',
	"Passky comes along with its settings.",
	"",
	"Good to know:",
	"",
	"- Only use Passky on computers you trust. A computer you do not control can record your master password",
	"  as you type it.",
	"- The data folder holds what Passky remembers between starts. Sign out before you lend the drive to",
	"  someone.",
	"- Windows Hello belongs to one computer, so the portable Passky is unlocked with the master password.",
	"- Passky tells you about new versions. To update, download the new portable zip and replace Passky.exe",
	"  with the new one. Keep the data folder.",
	"- Passky needs WebView2, which Windows 11 and an up to date Windows 10 already have.",
	"- Delete this file and Passky keeps its data on this computer, like an installed copy.",
	"",
].join("\r\n");

export interface ZipFile {
	name: string;
	data: Uint8Array;
}

/** A zip of these files. `at` is the time each file gets. */
export function zip(files: readonly ZipFile[], at = new Date()): Uint8Array {
	const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
	const date = ((Math.max(at.getFullYear(), 1980) - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
	const parts: Uint8Array[] = [];
	const directory: Uint8Array[] = [];
	let offset = 0;

	for (const file of files) {
		const name = new TextEncoder().encode(file.name);
		const packed = Bun.deflateSync(file.data as Uint8Array<ArrayBuffer>);
		// What both headers of a file share: version 2.0, names in UTF-8, deflate, then the time, checksum and sizes.
		const shared = new DataView(new ArrayBuffer(26));
		shared.setUint16(0, 20, true);
		shared.setUint16(2, 0x0800, true);
		shared.setUint16(4, 8, true);
		shared.setUint16(6, time, true);
		shared.setUint16(8, date, true);
		shared.setUint32(10, Bun.hash.crc32(file.data), true);
		shared.setUint32(14, packed.length, true);
		shared.setUint32(18, file.data.length, true);
		shared.setUint16(22, name.length, true);

		const local = new Uint8Array(30 + name.length);
		new DataView(local.buffer).setUint32(0, 0x04034b50, true);
		local.set(new Uint8Array(shared.buffer), 4);
		local.set(name, 30);

		const entry = new Uint8Array(46 + name.length);
		const view = new DataView(entry.buffer);
		view.setUint32(0, 0x02014b50, true);
		view.setUint16(4, 20, true);
		entry.set(new Uint8Array(shared.buffer), 6);
		view.setUint32(42, offset, true);
		entry.set(name, 46);

		parts.push(local, packed);
		directory.push(entry);
		offset += local.length + packed.length;
	}

	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(
		12,
		directory.reduce((size, entry) => size + entry.length, 0),
		true,
	);
	end.setUint32(16, offset, true);

	return Buffer.concat([...parts, ...directory, new Uint8Array(end.buffer)]);
}

/** The files of the portable download. */
export function portableFiles(executable: Uint8Array): ZipFile[] {
	return [
		{ name: "Passky.exe", data: executable },
		{ name: marker, data: new TextEncoder().encode(note) },
	];
}

if (import.meta.main) {
	const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string;
	const executable = join(root, "src-tauri", "target", "release", "passky.exe");
	if (!existsSync(executable)) throw new Error(`Build the app first: ${executable} is missing.`);

	const output = join(root, "dist", "portable");
	rmSync(output, { recursive: true, force: true });
	mkdirSync(output, { recursive: true });
	const file = join(output, `Passky_${version}_x64-portable.zip`);
	writeFileSync(file, zip(portableFiles(readFileSync(executable))));
	console.log(`Wrote ${file}.`);
}
