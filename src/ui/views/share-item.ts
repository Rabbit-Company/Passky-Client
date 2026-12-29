import { emptyEntry, type FolderSummary, type SharingClient, type StoredEntry } from "@rabbit-company/passky-api";

import { confirmDialog, formDialog } from "../components/dialog.ts";
import { selectField } from "../components/fields.ts";
import { toast } from "../components/toast.ts";
import type { Context } from "../context.ts";
import { describeError, t } from "../i18n.ts";
import { withoutOwnersData } from "../../core/item-history.ts";
import { entryTitle } from "../../core/login-name.ts";

function writable(folder: FolderSummary): folder is FolderSummary & { name: string } {
	return folder.accepted && folder.problem === null && folder.role !== "viewer" && folder.name !== null;
}

function sendToSharing(context: Context, text: string): void {
	confirmDialog({
		title: t("shareItemTitle"),
		text,
		confirm: t("openSharing"),
		onConfirm: async () => context.show({ name: "main", section: "sharing" }),
	});
}

export async function shareEntry(context: Context, entry: StoredEntry): Promise<void> {
	const account = context.account!;
	const store = context.platform.store;
	let client: SharingClient | null;
	let folders: (FolderSummary & { name: string })[];

	try {
		client = await account.sharing(store);
		folders = client ? (await client.folders()).filter(writable) : [];
	} catch (caught) {
		return toast(describeError(caught), "error");
	}
	if (!client) return sendToSharing(context, t("shareNeedsSetup"));
	if (folders.length === 0) return sendToSharing(context, t("shareNeedsFolder"));

	const sharing = client;
	let chosen = folders[0]!.folderId;
	const { id: _id, createdAt: _created, updatedAt: _updated, passwordChangedAt: _changed, ...fields } = entry;

	formDialog({
		title: t("shareItemTitle"),
		text: t("shareItemText", { name: entryTitle(entry) }),
		confirm: t("share"),
		fields: [
			selectField({
				label: t("sharedFolder"),
				name: "shared-folder",
				value: chosen,
				choices: folders.map((folder) => ({
					value: folder.folderId,
					label: folder.name,
				})),
				onChange: (value) => (chosen = value),
			}),
		],
		onSubmit: async () => {
			try {
				// The earlier passwords stay with their owner: the people of the folder get the login as it is now.
				await sharing.addItem(chosen, emptyEntry({ ...fields, data: withoutOwnersData(fields.data), folder: "", favorite: false }));
				await account.rememberSharing(store);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			toast(
				t("sharedTo", {
					folder: folders.find((folder) => folder.folderId === chosen)!.name,
				}),
			);
		},
	});
}
