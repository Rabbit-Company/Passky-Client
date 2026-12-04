// The legal pages on passky.org. They cover the official servers, so the app shows them where those are used.

import type { Context } from "./context.ts";
import { h, type Child } from "./dom.ts";
import { currentLanguage, type Language } from "./i18n.ts";

export type LegalPage = "PrivacyPolicy" | "TermsOfService";

/** The page in Slovenian for Slovenian and in English for every other language. */
export function legalUrl(page: LegalPage, language: Language): string {
	return `https://passky.org/${page}${language === "sl" ? "-sl" : ""}`;
}

export function openLegal(context: Context, page: LegalPage): void {
	void context.platform.openUrl(legalUrl(page, currentLanguage())).catch(() => undefined);
}

/** A link to a legal page that can sit inside a label without ticking its checkbox. */
export function legalLink(context: Context, page: LegalPage, label: string): HTMLButtonElement {
	return h(
		"button",
		{
			class: "font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400",
			attrs: { type: "button" },
			on: {
				click: (event) => {
					event.preventDefault();
					openLegal(context, page);
				},
			},
		},
		label,
	);
}

/** Puts nodes in place of the {name} placeholders of a translated text. */
export function withNodes(text: string, nodes: Record<string, Node>): Child[] {
	return text.split(/\{(\w+)\}/).map((part, index) => (index % 2 === 1 ? (nodes[part] ?? `{${part}}`) : part));
}
