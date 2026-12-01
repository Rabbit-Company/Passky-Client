import { emptyEntry } from "@rabbit-company/passky-api";

import {
  PasskeyError,
  callerRpId,
  createPasskey,
  matchingPasskeys,
  rpIdFor,
  signPasskey,
  type PasskeyCaller,
  type StoredPasskey,
} from "../../core/passkey.ts";
import type {
  PasskeyAnswer,
  PasskeyRequest,
} from "../../extension/passkey-messages.ts";
import type { WaitingPasskey } from "../../platform/platform.ts";
import { button, setBusy } from "../components/button.ts";
import type { Context } from "../context.ts";
import { h, replace } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { passkeyAvatar, readPasskey } from "./passkey-item.ts";

export interface PasskeyChannel {
  load(): Promise<{
    request: PasskeyRequest;
    origin: string;
    rpId?: string;
    clientDataHash?: string;
    app?: string;
  } | null>;
  answer(answer: PasskeyAnswer): void;
}

function storedPasskeys(context: Context): StoredPasskey[] {
  return context
    .account!.entries.filter((entry) => entry.kind === "passkey")
    .flatMap((entry) => readPasskey(entry.data) ?? []);
}

function siteCard(site: string, origin: string): HTMLElement {
  return h(
    "div",
    {
      class:
        "flex items-center gap-3 rounded-xl bg-gray-50 p-3 dark:bg-white/5",
    },
    h(
      "div",
      {
        class:
          "flex size-10 shrink-0 items-center justify-center rounded-xl bg-white text-gray-500 ring-1 ring-gray-900/5 dark:bg-gray-900 dark:text-gray-400 dark:ring-white/10",
      },
      icon("globe-alt", "size-5"),
    ),
    h(
      "div",
      { class: "min-w-0" },
      h("p", { class: "truncate text-sm font-semibold" }, site),
      h(
        "p",
        { class: "truncate text-xs text-gray-500 dark:text-gray-400" },
        origin,
      ),
    ),
  );
}

export function passkeyChoice(
  passkey: StoredPasskey,
  use: () => Promise<void>,
  failed: () => void,
): HTMLButtonElement {
  const pick: HTMLButtonElement = h(
    "button",
    {
      type: "button",
      class:
        "flex w-full items-center gap-3 rounded-xl bg-white p-3 text-left ring-1 ring-gray-200 transition-colors ring-inset hover:bg-gray-50 disabled:opacity-50 dark:bg-transparent dark:ring-white/10 dark:hover:bg-white/5",
      on: {
        click: async () => {
          pick.disabled = true;
          try {
            await use();
          } catch {
            failed();
            pick.disabled = false;
          }
        },
      },
    },
    passkeyAvatar(),
    h(
      "div",
      { class: "min-w-0" },
      h(
        "p",
        { class: "truncate text-sm font-semibold" },
        passkey.userDisplayName || passkey.userName,
      ),
      h(
        "p",
        { class: "truncate text-xs text-gray-500 dark:text-gray-400" },
        passkey.userName,
      ),
    ),
  );
  return pick;
}

export function passkeyOffer(
  context: Context,
  waiting: WaitingPasskey,
): HTMLElement | null {
  let site: string;
  try {
    site = rpIdFor(waiting.origin, waiting.request.options.rpId);
  } catch {
    return null;
  }
  const matches = matchingPasskeys(
    storedPasskeys(context),
    waiting.request.options,
    waiting.origin,
  );
  if (matches.length === 0) return null;

  const problem = h("p", {
    class: "mt-2 text-xs text-red-600 dark:text-red-400",
    attrs: { role: "alert" },
  });
  problem.hidden = true;
  const sign = async (passkey: StoredPasskey) =>
    waiting.answer({
      status: "ok",
      response: await signPasskey(
        passkey,
        waiting.request.options,
        waiting.origin,
      ),
    });

  return h(
    "section",
    {
      class:
        "border-b border-gray-200 bg-sky-50/70 px-4 py-3 dark:border-white/10 dark:bg-sky-500/5",
      attrs: { "aria-label": t("passkeyOffer", { site }) },
    },
    h(
      "p",
      {
        class:
          "flex items-center gap-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300",
      },
      icon("finger-print", "size-4"),
      t("passkeyOffer", { site }),
    ),
    h(
      "div",
      { class: "mt-2 space-y-1.5" },
      matches.map((passkey) =>
        passkeyChoice(
          passkey,
          () => sign(passkey),
          () => {
            problem.textContent = t("passkeyFailed");
            problem.hidden = false;
          },
        ),
      ),
    ),
    problem,
  );
}

export function passkeyApproval(
  context: Context,
  channel: PasskeyChannel,
): HTMLElement {
  const body = h("div", { class: "space-y-4" });
  const problem = h("p", {
    class: "text-sm text-red-600 dark:text-red-400",
    attrs: { role: "alert" },
  });
  problem.hidden = true;
  let finished = false;

  const finish = (answer: PasskeyAnswer) => {
    if (finished) return;
    finished = true;
    channel.answer(answer);
  };
  const other = () =>
    button({
      label: t("passkeyUseOther"),
      variant: "secondary",
      full: true,
      onClick: () => finish({ status: "fallback" }),
    });
  const fail = (message: string) => {
    problem.textContent = message;
    problem.hidden = false;
  };

  const renderCreate = (
    request: Extract<PasskeyRequest, { kind: "create" }>,
    origin: PasskeyCaller,
    shown: string,
    site: string,
  ) => {
    const save = button({
      label: t("passkeySave"),
      icon: "finger-print",
      full: true,
      onClick: async () => {
        setBusy(save, true);
        try {
          const { passkey, response } = await createPasskey(
            request.options,
            origin,
            storedPasskeys(context),
          );
          await context.account!.add(
            emptyEntry({
              website: passkey.rpId,
              username: passkey.userName,
              kind: "passkey",
              data: JSON.stringify(passkey),
            }),
          );
          finish({ status: "ok", response });
        } catch (caught) {
          if (caught instanceof PasskeyError && caught.problem === "excluded")
            return finish({
              status: "error",
              name: "InvalidStateError",
              message: t("passkeyExists"),
            });
          fail(t("passkeyFailed"));
          setBusy(save, false);
        }
      },
    });

    replace(
      body,
      passkeyAvatar("size-14"),
      h(
        "h1",
        { class: "text-lg font-bold tracking-tight" },
        t("passkeySaveTitle"),
      ),
      h(
        "p",
        { class: "text-sm text-gray-600 dark:text-gray-300" },
        t("passkeySaveText", { site, user: request.options.user.name }),
      ),
      siteCard(site, shown),
      context.account!.capabilities.itemTypes
        ? save
        : h(
            "p",
            { class: "text-sm text-amber-700 dark:text-amber-400" },
            t("passkeyUnsupportedServer"),
          ),
      problem,
      other(),
    );
  };

  const renderGet = (
    request: Extract<PasskeyRequest, { kind: "get" }>,
    origin: PasskeyCaller,
    site: string,
  ) => {
    const matches = matchingPasskeys(
      storedPasskeys(context),
      request.options,
      origin,
    );
    const choice = (passkey: StoredPasskey) =>
      passkeyChoice(
        passkey,
        async () =>
          finish({
            status: "ok",
            response: await signPasskey(passkey, request.options, origin),
          }),
        () => fail(t("passkeyFailed")),
      );

    replace(
      body,
      passkeyAvatar("size-14"),
      h(
        "h1",
        { class: "text-lg font-bold tracking-tight" },
        t("passkeySignInTitle"),
      ),
      matches.length > 0
        ? h(
            "p",
            { class: "text-sm text-gray-600 dark:text-gray-300" },
            t("passkeySignInText", { site }),
          )
        : h(
            "p",
            { class: "text-sm text-gray-600 dark:text-gray-300" },
            t("passkeyNone", { site }),
          ),
      h("div", { class: "space-y-2" }, matches.map(choice)),
      problem,
      other(),
    );
  };

  void channel.load().then((loaded) => {
    if (!loaded)
      return replace(
        body,
        h(
          "p",
          { class: "text-sm text-gray-600 dark:text-gray-300" },
          t("passkeyGone"),
        ),
      );
    const caller: PasskeyCaller = {
      origin: loaded.origin,
      rpId: loaded.rpId,
      clientDataHash: loaded.clientDataHash,
    };
    let site: string;
    try {
      site = callerRpId(
        caller,
        loaded.request.kind === "get"
          ? loaded.request.options.rpId
          : loaded.request.options.rp.id,
      );
    } catch {
      return finish({ status: "fallback" });
    }
    if (loaded.request.kind === "create")
      renderCreate(loaded.request, caller, loaded.app ?? loaded.origin, site);
    else renderGet(loaded.request, caller, site);
  });

  return h(
    "main",
    { class: "flex min-h-full flex-col bg-white px-6 py-5 dark:bg-gray-950" },
    h(
      "header",
      { class: "flex items-center gap-2" },
      h("img", { src: "assets/logo.svg", alt: "", class: "size-5" }),
      h(
        "span",
        { class: "text-sm font-semibold text-gray-700 dark:text-gray-300" },
        t("appName"),
      ),
    ),
    h(
      "div",
      { class: "flex flex-1 items-center py-6" },
      h("div", { class: "mx-auto w-full max-w-sm" }, body),
    ),
  );
}
