import {
  contactQrUsername,
  type FolderSummary,
  type Role,
  type SharedFolder,
  type SharingClient,
  type StoredEntry,
} from "@rabbit-company/passky-api";

import { imageFrom, readQrImage } from "../../core/qr-image.ts";
import { button } from "../components/button.ts";
import { confirmDialog, formDialog } from "../components/dialog.ts";
import { passwordField, selectField, textField } from "../components/fields.ts";
import { openMenu, type MenuItem } from "../components/menu.ts";
import { toast } from "../components/toast.ts";
import { qrCode } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { h, replace } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { card, pageHeader } from "./shell.ts";
import {
  editEntry,
  entryDetail,
  itemAvatar,
  itemSubtitle,
  newItemChoices,
  type ItemTarget,
} from "./vault.ts";

type Invite = Exclude<Role, "owner">;

const roleLabels: Record<Role, string> = {
  owner: t("roleOwner"),
  editor: t("roleEditor"),
  viewer: t("roleViewer"),
};

function failing<T>(work: Promise<T>): Promise<T> {
  return work.catch((caught) =>
    Promise.reject(new Error(describeError(caught))),
  );
}

function muted(text: string): HTMLElement {
  return h(
    "p",
    { class: "mt-2 text-sm text-gray-600 dark:text-gray-400" },
    text,
  );
}

function warning(text: string): HTMLElement {
  return h(
    "div",
    {
      class:
        "mt-3 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20",
      attrs: { role: "status" },
    },
    icon("exclamation-triangle", "size-5 shrink-0"),
    h("span", {}, text),
  );
}

function badge(text: string): HTMLElement {
  return h(
    "span",
    {
      class:
        "rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 dark:bg-white/10 dark:text-gray-300",
    },
    text,
  );
}

function heading(title: string, action?: HTMLElement | null): HTMLElement {
  return h(
    "div",
    { class: "flex min-h-8 items-center justify-between gap-4" },
    h("h2", { class: "text-base font-semibold" }, title),
    action ?? null,
  );
}

function withPassword(
  title: string,
  text: string,
  confirm: string,
  action: (password: string) => Promise<void>,
  danger = false,
): void {
  const password = passwordField({
    label: t("masterPassword"),
    name: "password",
  });
  formDialog({
    title,
    text,
    confirm,
    danger,
    fields: [password.root],
    onSubmit: () => failing(action(password.value())),
  });
}

function addContactDialog(
  client: SharingClient,
  onAdded: () => void,
  username = "",
): void {
  const name = textField({
    label: t("username"),
    name: "contact",
    value: username,
    autocomplete: "off",
  });
  const code = textField({
    label: t("contactCode"),
    name: "code",
    hint: t("contactCodeHint"),
    autocomplete: "off",
    monospace: true,
    inputMode: "numeric",
  });
  const qrInput = h("input", {
    type: "file",
    accept: "image/*",
    hidden: true,
    name: "qr-image",
  });
  code.root
    .querySelector("label")
    ?.append(
      button({
        label: t("readQrCode"),
        icon: "qr-code",
        variant: "secondary",
        size: "sm",
        onClick: () => qrInput.click(),
      }),
    );
  code.root.append(qrInput);

  const form = formDialog({
    title: t("addContact"),
    text: t("addContactText"),
    confirm: t("addContact"),
    fields: [name.root, code.root],
    onSubmit: async (error) => {
      const person = name.value().trim().toLowerCase();
      if (!(await failing(client.verifyContact(person, code.value())))) {
        error.show(t("contactMismatch", { username: person }));
        return false;
      }
      toast(t("contactAdded", { username: person }));
      onAdded();
    },
  });

  const applyQr = async (image: Blob | null) => {
    if (!image) return;
    code.setError(null);
    const text = await readQrImage(image).catch(() => null);
    if (!text) return code.setError(t("qrNotFound"));

    const owner = contactQrUsername(text);
    if (!owner) return code.setError(t("qrNotContact"));
    const typed = name.value().trim().toLowerCase();
    if (typed && typed !== owner)
      return code.setError(t("qrOtherContact", { username: owner }));

    name.input.value = owner;
    code.input.value = text;
    form.requestSubmit();
  };

  qrInput.addEventListener("change", () => {
    void applyQr(qrInput.files?.[0] ?? null);
    qrInput.value = "";
  });
  const dialog: HTMLElement = form.closest("dialog") ?? form;
  dialog.addEventListener("paste", (event) => {
    const image = imageFrom(event.clipboardData);
    if (!image) return;
    event.preventDefault();
    void applyQr(image);
  });
  dialog.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
  dialog.addEventListener("drop", (event) => {
    const image = imageFrom(event.dataTransfer);
    if (!image) return;
    event.preventDefault();
    void applyQr(image);
  });
}

function rolePicker(
  client: SharingClient,
  current: Map<string, Invite>,
): { root: HTMLElement; chosen(): { username: string; role: Invite }[] } {
  const chosen = new Map(current);
  const rows = client.contacts.map((username) =>
    h(
      "div",
      { class: "flex items-center justify-between gap-3" },
      h("span", { class: "text-sm font-medium" }, username),
      selectField<string>({
        label: username,
        name: `role-${username}`,
        value: chosen.get(username) ?? "none",
        choices: [
          { value: "none", label: t("roleNone") },
          { value: "viewer", label: t("roleViewer") },
          { value: "editor", label: t("roleEditor") },
        ],
        onChange: (value) =>
          value === "none"
            ? chosen.delete(username)
            : chosen.set(username, value as Invite),
      }),
    ),
  );

  return {
    root: h(
      "div",
      { class: "space-y-3" },
      h("p", { class: "text-sm font-medium" }, t("membersTitle")),
      rows.length > 0
        ? h("div", { class: "space-y-2" }, ...rows)
        : muted(t("noContactsToInvite")),
    ),
    chosen: () => [...chosen].map(([username, role]) => ({ username, role })),
  };
}

function membersDialog(
  client: SharingClient,
  folder: SharedFolder,
  onSaved: () => void,
): void {
  const current = new Map(
    folder.members
      .filter((member) => member.role !== "owner")
      .map((member) => [member.username, member.role as Invite]),
  );
  const picker = rolePicker(client, current);

  formDialog({
    title: t("manageMembers"),
    confirm: t("save"),
    fields: [picker.root],
    onSubmit: async () => {
      const rotated = await failing(
        client.changeMembers(folder.folderId, picker.chosen()),
      );
      toast(
        rotated ? t("membersRotated") : t("membersSaved"),
        "success",
        rotated ? 9000 : 3500,
      );
      onSaved();
    },
  });
}

function newFolderDialog(
  client: SharingClient,
  onCreated: (folderId: string) => void,
): void {
  const name = textField({
    label: t("folderName"),
    name: "folder",
    autocomplete: "off",
    maxLength: 64,
  });
  const picker = rolePicker(client, new Map());

  formDialog({
    title: t("newSharedFolder"),
    confirm: t("newSharedFolder"),
    fields: [name.root, picker.root],
    onSubmit: async () => {
      const folderId = await failing(
        client.create(name.value().trim(), picker.chosen()),
      );
      toast(t("folderCreated"));
      onCreated(folderId);
    },
  });
}

export function sharingView(context: Context): HTMLElement {
  const account = context.account!;
  const content = h("div", { class: "space-y-6" }, muted(t("sharingLoading")));
  const header = pageHeader(t("sharing"), t("sharingIntro"));
  const page = h(
    "div",
    { class: "mx-auto max-w-2xl space-y-6 p-4 sm:p-8" },
    header,
    content,
  );
  const root = h("div", {}, page);
  const store = context.platform.store;
  let client: SharingClient | null = null;

  const remember = () => account.rememberSharing(store);

  const show = (...children: (HTMLElement | null)[]) => {
    if (page.parentElement !== root) replace(root, page);
    header.hidden = false;
    replace(content, ...children);
  };

  const setup = () =>
    show(
      card(
        h(
          "div",
          { class: "flex items-center gap-3" },
          h(
            "div",
            {
              class:
                "flex size-10 items-center justify-center rounded-lg bg-indigo-600 text-white",
            },
            icon("user-group"),
          ),
          h("h2", { class: "text-base font-semibold" }, t("sharingSetUp")),
        ),
        muted(t("sharingSetUpText")),
        h(
          "div",
          { class: "mt-5" },
          button({
            label: t("sharingSetUp"),
            icon: "shield-check",
            onClick: () =>
              withPassword(
                t("sharingSetUp"),
                t("sharingSetUpText"),
                t("sharingSetUp"),
                async (password) => {
                  client = await account.setUpSharing(password, store);
                  await overview();
                },
              ),
          }),
        ),
      ),
    );

  const codeCard = (sharing: SharingClient) => {
    const qr = h(
      "div",
      { class: "mt-4 flex justify-center", hidden: true },
      qrCode(sharing.contactQr),
    );
    return card(
      heading(t("contactCodeTitle")),
      muted(t("contactCodeText")),
      h(
        "p",
        {
          class:
            "mt-4 rounded-xl bg-gray-50 px-4 py-3 text-center font-mono text-lg tracking-wider sm:text-xl dark:bg-white/5",
          attrs: { "aria-label": t("contactCodeTitle") },
        },
        sharing.contactCode,
      ),
      h(
        "div",
        { class: "mt-3 flex flex-wrap gap-2" },
        button({
          label: t("copyCode"),
          icon: "clipboard-document",
          variant: "secondary",
          size: "sm",
          onClick: () =>
            void context.copySecret(sharing.contactCode, t("contactCode")),
        }),
        button({
          label: t("showQr"),
          icon: "qr-code",
          variant: "secondary",
          size: "sm",
          onClick: () => (qr.hidden = !qr.hidden),
        }),
      ),
      qr,
    );
  };

  const contactsCard = (sharing: SharingClient) =>
    card(
      heading(
        t("contactsTitle"),
        button({
          label: t("addContact"),
          icon: "plus",
          size: "sm",
          onClick: () => addContactDialog(sharing, () => void overview()),
        }),
      ),
      muted(t("contactsText")),
      sharing.contacts.length === 0
        ? h("p", { class: "mt-4 text-sm text-gray-500" }, t("contactsEmpty"))
        : h(
            "ul",
            {
              class: "mt-4 divide-y divide-gray-100 dark:divide-white/5",
              attrs: { role: "list" },
            },
            ...sharing.contacts.map((username) =>
              h(
                "li",
                { class: "flex items-center justify-between gap-3 py-2" },
                h(
                  "span",
                  { class: "flex items-center gap-2 text-sm font-medium" },
                  icon("check-circle", "size-5 text-emerald-500"),
                  username,
                ),
                button({
                  label: t("removeContact"),
                  icon: "trash",
                  iconOnly: true,
                  variant: "ghost",
                  size: "sm",
                  onClick: () =>
                    confirmDialog({
                      title: t("removeContact"),
                      text: t("removeContactText", { username }),
                      confirm: t("removeContact"),
                      danger: true,
                      onConfirm: async () => {
                        await failing(sharing.forgetContact(username));
                        await remember();
                        await overview();
                      },
                    }),
                }),
              ),
            ),
          ),
    );

  const folderRow = (sharing: SharingClient, folder: FolderSummary) => {
    const invitation = !folder.accepted && folder.owner !== sharing.me.username;
    const title = folder.name ?? t("invitationFrom", { owner: folder.owner });
    const details: (HTMLElement | null)[] = [];

    if (folder.problem === "UNVERIFIED_CONTACT") {
      details.push(
        muted(t("verifyOwner", { owner: folder.owner })),
        h(
          "div",
          { class: "mt-3" },
          button({
            label: t("verifyOwnerButton", { owner: folder.owner }),
            size: "sm",
            onClick: () =>
              addContactDialog(sharing, () => void overview(), folder.owner),
          }),
        ),
      );
    } else if (folder.problem !== null) {
      details.push(
        warning(
          `${t("folderUnverified")} ${describeError({ code: folder.problem })}`,
        ),
      );
    } else if (invitation) {
      details.push(
        h(
          "div",
          { class: "flex gap-2" },
          button({
            label: t("acceptInvitation"),
            size: "sm",
            onClick: () =>
              void failing(sharing.accept(folder.folderId))
                .then(remember)
                .then(overview)
                .catch((caught) => toast(caught.message, "error")),
          }),
          button({
            label: t("declineInvitation"),
            size: "sm",
            variant: "secondary",
            onClick: () =>
              void failing(sharing.leave(folder.folderId))
                .then(remember)
                .then(overview)
                .catch((caught) => toast(caught.message, "error")),
          }),
        ),
      );
    }

    const openable = folder.problem === null && !invitation;
    const summary = h(
      "div",
      { class: "flex min-w-0 flex-1 items-center gap-3" },
      h(
        "div",
        {
          class:
            "flex size-10 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300",
        },
        icon(folder.problem ? "exclamation-triangle" : "folder"),
      ),
      h(
        "div",
        { class: "min-w-0" },
        h("p", { class: "truncate text-sm font-semibold" }, title),
        h(
          "p",
          { class: "mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400" },
          folder.owner === sharing.me.username
            ? t("membersCount", { count: folder.members.length })
            : `${folder.owner} (${roleLabels[folder.role]})`,
        ),
      ),
    );

    return h(
      "li",
      { class: "py-3" },
      openable
        ? h(
            "button",
            {
              type: "button",
              class:
                "-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg p-2 text-left hover:bg-gray-50 dark:hover:bg-white/5",
              on: { click: () => void openFolder(folder.folderId) },
            },
            summary,
            icon("chevron-right", "size-5 text-gray-400"),
          )
        : summary,
      details.length > 0 ? h("div", { class: "mt-3 ml-13" }, ...details) : null,
    );
  };

  const foldersCard = (sharing: SharingClient, folders: FolderSummary[]) =>
    card(
      heading(
        t("sharedFolders"),
        button({
          label: t("newSharedFolder"),
          icon: "plus",
          size: "sm",
          onClick: () =>
            newFolderDialog(
              sharing,
              (folderId) => void remember().then(() => openFolder(folderId)),
            ),
        }),
      ),
      folders.length === 0
        ? h(
            "p",
            { class: "mt-4 text-sm text-gray-500" },
            t("sharedFoldersEmpty"),
          )
        : h(
            "ul",
            {
              class: "mt-3 divide-y divide-gray-100 dark:divide-white/5",
              attrs: { role: "list" },
            },
            ...folders.map((folder) => folderRow(sharing, folder)),
          ),
    );

  const overview = async (): Promise<void> => {
    const sharing = client!;
    const folders = await sharing.folders();
    await remember();
    show(
      codeCard(sharing),
      foldersCard(sharing, folders),
      contactsCard(sharing),
      h(
        "div",
        { class: "flex justify-end" },
        button({
          label: t("stopSharing"),
          variant: "ghost",
          size: "sm",
          onClick: () =>
            withPassword(
              t("stopSharing"),
              t("stopSharingText"),
              t("stopSharing"),
              async (password) => {
                await account.stopSharing(password, store);
                client = null;
                setup();
              },
              true,
            ),
        }),
      ),
    );
  };

  const openFolder = async (folderId: string): Promise<void> => {
    const sharing = client!;
    let folder: SharedFolder;
    try {
      folder = await sharing.open(folderId);
      await remember();
    } catch (caught) {
      toast(describeError(caught), "error", 6000);
      return overview();
    }

    const owner = folder.owner === sharing.me.username;
    const canEdit = folder.role !== "viewer";
    const reload = () => void openFolder(folderId);

    type SharedItem = SharedFolder["entries"][number];
    const stored = (item: SharedItem): StoredEntry => ({
      ...item.entry,
      id: 0,
      updatedAt: item.updatedAt,
    });
    const saved = () => {
      toast(t("sharingSaved"));
      void remember().then(reload);
    };
    const target = (item?: SharedItem): ItemTarget => ({
      personal: false,
      save: (value) =>
        item
          ? failing(sharing.updateItem(folderId, item.uid, value))
          : failing(sharing.addItem(folderId, value)),
    });
    const editable = (item: SharedItem) =>
      canEdit && item.entry.kind !== "passkey";
    const edit = (item: SharedItem) =>
      editEntry(context, stored(item), saved, undefined, "", target(item));
    const remove = (item: SharedItem) =>
      confirmDialog({
        title: t("delete"),
        text: item.entry.website,
        confirm: t("delete"),
        danger: true,
        onConfirm: async () => {
          await failing(sharing.deleteItem(folderId, item.uid));
          await remember();
          reload();
        },
      });

    const showItem = (item: SharedItem) => {
      replace(
        root,
        entryDetail(context, stored(item), null, {
          back: reload,
          standalone: true,
          edit: editable(item) ? () => edit(item) : undefined,
          remove: canEdit ? () => remove(item) : undefined,
        }),
      );
      root.scrollIntoView({ block: "start" });
    };

    const itemActions = (item: SharedItem): MenuItem[] => [
      ...(item.entry.kind === "login" && item.entry.username
        ? [
            {
              label: t("copyUsername"),
              icon: "user" as const,
              onSelect: () =>
                void context.copySecret(item.entry.username, t("username")),
            },
          ]
        : []),
      ...(editable(item)
        ? [
            {
              label: t("editItem"),
              icon: "pencil-square" as const,
              onSelect: () => edit(item),
            },
          ]
        : []),
      ...(canEdit
        ? [
            {
              label: t("delete"),
              icon: "trash" as const,
              onSelect: () => remove(item),
            },
          ]
        : []),
    ];

    const itemRow = (item: SharedItem) => {
      const actions = itemActions(item);
      const more = button({
        label: t("moreActions"),
        icon: "ellipsis-vertical",
        iconOnly: true,
        variant: "ghost",
        size: "sm",
        onClick: () => openMenu(more, t("moreActions"), actions),
      });
      more.setAttribute("aria-haspopup", "menu");

      return h(
        "li",
        { class: "flex items-center gap-1 py-1" },
        h(
          "button",
          {
            type: "button",
            class:
              "-ml-2 flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left hover:bg-gray-50 dark:hover:bg-white/5",
            on: { click: () => showItem(item) },
          },
          itemAvatar(context, item.entry),
          h(
            "div",
            { class: "min-w-0 flex-1" },
            h(
              "p",
              { class: "truncate text-sm font-semibold" },
              item.entry.website,
            ),
            h(
              "p",
              {
                class:
                  "mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400",
              },
              itemSubtitle(item.entry),
            ),
            h(
              "p",
              {
                class:
                  "mt-0.5 truncate text-xs text-gray-400 dark:text-gray-500",
              },
              t("changedBy", { author: item.author }),
            ),
          ),
        ),
        item.entry.kind === "login" && item.entry.password
          ? button({
              label: t("copyPassword"),
              icon: "clipboard-document",
              iconOnly: true,
              variant: "ghost",
              size: "sm",
              onClick: () =>
                void context.copySecret(item.entry.password, t("password")),
            })
          : null,
        actions.length > 0 ? more : null,
      );
    };

    const addButton = button({
      label: t("addSharedItem"),
      icon: "plus",
      size: "sm",
      onClick: () =>
        openMenu(
          addButton,
          t("newItem"),
          newItemChoices(context, saved, "", target()),
        ),
    });
    addButton.setAttribute("aria-haspopup", "menu");

    show(
      h(
        "div",
        {},
        button({
          label: t("back"),
          icon: "arrow-left",
          variant: "ghost",
          size: "sm",
          onClick: () =>
            void overview().then(() => root.scrollIntoView({ block: "start" })),
        }),
      ),
      card(
        h(
          "div",
          { class: "flex items-center gap-3" },
          h(
            "div",
            {
              class:
                "flex size-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-400",
            },
            icon("folder"),
          ),
          h(
            "div",
            { class: "min-w-0" },
            h(
              "h2",
              { class: "truncate text-lg font-semibold" },
              folder.name ?? "",
            ),
            h(
              "p",
              { class: "text-sm text-gray-500 dark:text-gray-400" },
              t("membersCount", { count: folder.members.length }),
            ),
          ),
        ),
        h(
          "div",
          { class: "mt-4 flex flex-wrap gap-2" },
          ...folder.members.map((member) =>
            badge(`${member.username} (${roleLabels[member.role]})`),
          ),
        ),
        canEdit || owner
          ? h(
              "div",
              { class: "mt-5 flex flex-wrap gap-2" },
              canEdit ? addButton : null,
              owner
                ? button({
                    label: t("manageMembers"),
                    icon: "user-group",
                    variant: "secondary",
                    size: "sm",
                    onClick: () => membersDialog(sharing, folder, reload),
                  })
                : null,
            )
          : null,
        canEdit ? null : muted(t("viewOnly")),
        folder.damaged.length > 0
          ? warning(t("damagedItems", { count: folder.damaged.length }))
          : null,
        h(
          "div",
          { class: "mt-5 border-t border-gray-100 pt-2 dark:border-white/5" },
          folder.entries.length === 0
            ? h(
                "p",
                { class: "pt-3 text-sm text-gray-500" },
                t("sharedItemsEmpty"),
              )
            : h(
                "ul",
                {
                  class: "divide-y divide-gray-100 dark:divide-white/5",
                  attrs: { role: "list" },
                },
                ...folder.entries.map(itemRow),
              ),
        ),
      ),
      h(
        "div",
        { class: "flex justify-end" },
        owner
          ? button({
              label: t("deleteFolder"),
              variant: "ghost",
              size: "sm",
              onClick: () =>
                confirmDialog({
                  title: t("deleteFolder"),
                  text: t("deleteFolderText", { name: folder.name ?? "" }),
                  confirm: t("deleteFolder"),
                  danger: true,
                  onConfirm: async () => {
                    await failing(sharing.delete(folderId));
                    await remember();
                    await overview();
                  },
                }),
            })
          : button({
              label: t("leaveFolder"),
              variant: "ghost",
              size: "sm",
              onClick: () =>
                confirmDialog({
                  title: t("leaveFolder"),
                  text: t("leaveFolderText", { name: folder.name ?? "" }),
                  confirm: t("leaveFolder"),
                  danger: true,
                  onConfirm: async () => {
                    await failing(sharing.leave(folderId));
                    await remember();
                    await overview();
                  },
                }),
            }),
      ),
    );
    header.hidden = true;
    root.scrollIntoView({ block: "start" });
  };

  const start = async () => {
    if (!account.supportsSharing)
      return show(
        card(
          muted(
            account.capabilities.itemTypes
              ? t("sharingUpgradeFirst")
              : t("sharingUnavailable"),
          ),
        ),
      );

    try {
      client = await account.sharing(store);
    } catch (caught) {
      return show(card(warning(describeError(caught))));
    }
    if (!client) return setup();
    await overview();
  };

  void start();
  return root;
}
