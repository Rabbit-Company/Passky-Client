import { FolderError, type VaultFolders } from "../../src/core/vault-storage.ts";
import { S3Error } from "../../src/vault-sync/index.ts";

export interface MemoryFolders extends VaultFolders {
	/** The files by path, as they are "on disk" on every device that the folder is carried to. */
	files: Map<string, string>;
	/** What the file dialog gives next. Null stands for a dialog that was closed. */
	chosen: string | null;
	/** The names of the vaults a place was asked for. */
	asked: string[];
	/** Every read and write, as `read path` and `write path`. */
	requests: string[];
	/** The folder is gone until it is set back, as a drive that was unplugged. */
	unplugged: boolean;
}

const tagOf = (text: string): string => Bun.hash(text).toString(36);

/** A folder that some other program carries between devices, kept in memory, with the rules of the app. */
export function memoryFolders(files = new Map<string, string>()): MemoryFolders {
	const folders: MemoryFolders = {
		files,
		chosen: null,
		asked: [],
		requests: [],
		unplugged: false,
		async choose(vault) {
			folders.asked.push(vault);
			return folders.chosen;
		},
		open(path) {
			const reach = (what: string) => {
				folders.requests.push(`${what} ${path}`);
				if (folders.unplugged) throw new FolderError("No such file or directory");
			};
			return {
				async check() {
					reach("check");
				},
				async read(known) {
					reach("read");
					const text = files.get(path);
					if (text === undefined) return null;
					return known === tagOf(text) ? "unchanged" : { text, tag: tagOf(text) };
				},
				async write(text, replaces) {
					reach("write");
					const current = files.get(path);
					if ((current === undefined) !== (replaces === null) || (current !== undefined && tagOf(current) !== replaces)) throw new S3Error("changed");
					files.set(path, text);
					return tagOf(text);
				},
				async remove() {
					reach("remove");
					files.delete(path);
				},
			};
		},
	};
	return folders;
}
