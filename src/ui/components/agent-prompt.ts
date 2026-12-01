import type { SshAgent, SshAgentPrompt } from "../../platform/platform.ts";
import { h } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { button } from "./button.ts";
import { openDialog } from "./dialog.ts";
import { toggle } from "./fields.ts";

export function showAgentPrompt(agent: SshAgent, prompt: SshAgentPrompt): void {
  let answered = false;
  let remember = false;

  const answer = (allow: boolean) => {
    if (answered) return;
    answered = true;
    void agent
      .answer(prompt.id, allow, allow && remember)
      .catch(() => undefined);
    dialog.close();
  };

  const allow = button({
    label: t("agentAllow"),
    icon: "check",
    onClick: () => answer(true),
  });
  const deny = button({
    label: t("agentDeny"),
    variant: "secondary",
    onClick: () => answer(false),
  });

  const dialog = openDialog({
    title: t("agentPromptTitle"),
    onClose: () => {
      if (!answered) {
        answered = true;
        void agent.answer(prompt.id, false, false).catch(() => undefined);
      }
    },
    content: h(
      "div",
      { class: "space-y-5" },
      h(
        "div",
        { class: "flex gap-4" },
        h(
          "div",
          {
            class:
              "flex size-10 shrink-0 items-center justify-center rounded-full bg-slate-800 text-emerald-300 dark:bg-slate-700",
          },
          icon("command-line", "size-5"),
        ),
        h(
          "div",
          { class: "min-w-0 space-y-1" },
          h(
            "p",
            { class: "text-sm text-gray-700 dark:text-gray-200" },
            t("agentPromptText", {
              program: prompt.program ?? t("agentUnknownProgram"),
              key: prompt.key,
            }),
          ),
          h(
            "p",
            {
              class:
                "truncate font-mono text-xs text-gray-500 dark:text-gray-400",
            },
            prompt.fingerprint,
          ),
        ),
      ),
      toggle({
        label: t("agentRemember"),
        checked: false,
        onChange: (checked) => (remember = checked),
      }),
      h(
        "div",
        { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
        deny,
        allow,
      ),
    ),
  });

  queueMicrotask(() => allow.focus());
}
