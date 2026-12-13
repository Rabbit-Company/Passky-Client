export type FillOutcome = "filled" | "filled-code" | "no-fields" | "wrong-page";

export function fillCredentials(username: string, password: string, expectedHost: string, code = "", email = ""): FillOutcome {
	const host = location.hostname.toLowerCase().replace(/^www\./, "");
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
	if (location.protocol !== "https:" && !local) return "wrong-page";
	if (host !== expectedHost) return "wrong-page";

	const inputs: HTMLInputElement[] = [];
	const collect = (root: Document | ShadowRoot) => {
		for (const element of root.querySelectorAll("*")) {
			if (element instanceof HTMLInputElement) inputs.push(element);
			if (element.shadowRoot) collect(element.shadowRoot);
		}
	};
	collect(document);

	const usable = (input: HTMLInputElement) => {
		if (input.disabled || input.readOnly) return false;
		// The style of a field already has what it inherits, and a visible one can be in a hidden box.
		if (["hidden", "collapse"].includes(getComputedStyle(input).visibility)) return false;
		const box = input.getBoundingClientRect();
		let { top, bottom } = box;
		let fixed = false;
		for (let current: Element | null = input; current;) {
			if (current.getAttribute("aria-hidden") === "true" || current.hasAttribute("inert")) return false;
			const style = getComputedStyle(current);
			if (style.display === "none" || Number.parseFloat(style.opacity) <= 0.01) return false;
			const scrolls = current !== input && current !== document.scrollingElement && /auto|scroll/.test(style.overflowY);
			if (!fixed && scrolls && current.scrollHeight > current.clientHeight) {
				// Scrolling this box can bring the field to where the box is.
				const frame = current.getBoundingClientRect();
				if (bottom - frame.top + current.scrollTop <= 0) return false;
				({ top, bottom } = frame);
			}
			if (style.position === "fixed") fixed = true;
			current = current.parentElement ?? (current.getRootNode() instanceof ShadowRoot ? (current.getRootNode() as ShadowRoot).host : null);
		}
		// Further down or up is fine when people can scroll there. Fields moved off the page are traps.
		const reachable = fixed ? Math.min(bottom, window.innerHeight) - Math.max(top, 0) >= 4 : bottom + window.scrollY > 0;
		return box.width >= 4 && box.height >= 4 && Math.min(box.right, window.innerWidth) - Math.max(box.left, 0) >= 4 && reachable;
	};
	/** In view right now. When there is a choice, such a field wins over one further down the page. */
	const onScreen = (element: HTMLInputElement) => {
		const box = element.getBoundingClientRect();
		return Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0) >= 4;
	};
	// Websites also write things like "nope" here, which say nothing about the field.
	const known = (role: string) =>
		/^(?:name|honorific-(?:prefix|suffix)|(?:given|additional|family)-name|nickname|organization(?:-title)?|username|(?:new|current)-password|one-time-code|street-address|address-(?:line[1-3]|level[1-4])|country(?:-name)?|postal-code|cc-[a-z-]+|transaction-(?:currency|amount)|language|bday(?:-(?:day|month|year))?|sex|url|photo|tel(?:-[a-z-]+)?|email|impp)$/.test(
			role,
		);

	const words = (input: HTMLInputElement) => `${input.name} ${input.id} ${input.placeholder} ${input.getAttribute("aria-label") ?? ""}`.toLowerCase();
	const roleOf = (input: HTMLInputElement) => {
		const tokens = (input.dataset.passkyAutocomplete ?? input.autocomplete).toLowerCase().trim().split(/\s+/);
		return tokens.at(-1) === "webauthn" ? (tokens.at(-2) ?? "webauthn") : (tokens.at(-1) ?? "");
	};
	const sectionOf = (input: HTMLInputElement) => {
		const tokens = (input.dataset.passkyAutocomplete ?? input.autocomplete).toLowerCase().trim().split(/\s+/);
		const named = tokens[0]?.startsWith("section-") ? tokens[0] : "";
		const address = tokens.find((token) => token === "shipping" || token === "billing") ?? "";
		return `${named} ${address}`;
	};

	// A field that asks for an email only. "Username or email" takes either, and gets the username.
	const asksEmail = (input: HTMLInputElement) => {
		const role = roleOf(input);
		const text = `${input.name} ${input.id} ${input.placeholder} ${input.getAttribute("aria-label") ?? ""}`;
		return input.type === "email" || role === "email" || (/e.?mail/i.test(text) && !/user(?!.?e.?mail)/i.test(text));
	};

	const passwordScore = (input: HTMLInputElement) => {
		if (input.type !== "password") return 0;
		const text = words(input);
		const role = roleOf(input);
		if (known(role) && role !== "current-password" && role !== "new-password") return 0;
		let score = 10;
		if (role === "current-password") score += 50;
		if (role === "new-password") {
			const form = input.form;
			const formText = form ? `${new URL(form.action, location.href).pathname} ${form.id} ${form.name}` : "";
			if (!/login|sign.?in|authenticate/i.test(formText) || /register|sign.?up|create|reset|forgot|change.?password/i.test(formText)) score -= 40;
		}
		if (/confirm|repeat|retype|again/.test(text)) score -= 60;
		if (/new|register|signup/.test(text)) score -= 25;
		if (/login|current|password/.test(text)) score += 10;
		return score;
	};

	const usernameScore = (input: HTMLInputElement) => {
		if (!["text", "email", "tel", ""].includes(input.type) || input.maxLength === 1) return 0;
		const text = words(input);
		const role = roleOf(input);
		// Some websites sign people in with a phone number or call the account a name.
		const loose = /^(?:tel|tel-national|name|nickname)$/.test(role);
		if (known(role) && !loose && role !== "username" && role !== "email") return 0;
		let score = 5;
		if (role === "username") score += 50;
		if (role === "email") score += 40;
		if (input.type === "email") score += 25;
		if (/user|login|email|account|identifier/.test(text)) score += 20;
		if (/search|query|first.?name|last.?name|phone|code|otp|captcha/.test(text)) score -= 50;
		return score;
	};

	const codeScore = (input: HTMLInputElement) => {
		if (!["text", "tel", "number", ""].includes(input.type)) return 0;
		const text = words(input);
		const role = roleOf(input);
		if (known(role) && role !== "one-time-code") return 0;
		let score = 0;
		if (role === "one-time-code") score += 60;
		if (/otp|totp|2fa|two.?factor|mfa|one.?time|verification|auth\w*.?code|security.?code|token/.test(text)) score += 30;
		if (input.inputMode === "numeric" || input.type === "tel" || input.type === "number") score += 5;
		if (input.maxLength === 6 || input.maxLength === 8) score += 10;
		if (/user|e.?mail|login|search|phone/.test(text)) score -= 40;
		return score >= 30 ? score : 0;
	};

	const best = (candidates: HTMLInputElement[], score: (input: HTMLInputElement) => number) => {
		let chosen: HTMLInputElement | null = null;
		let top = 0;
		for (const input of candidates) {
			const value = score(input);
			if (value > top) [chosen, top] = [input, value];
		}
		return chosen;
	};

	/** A field without any hint scores 5, which is not enough to win over a better one further down. */
	const preferred = (candidates: HTMLInputElement[], score: (input: HTMLInputElement) => number) => {
		const seen = best(candidates.filter(onScreen), score);
		return seen && score(seen) > 5 ? seen : best(candidates, score);
	};

	const visible = inputs.filter(usable);
	const passwordField = preferred(visible, passwordScore);
	const scope = passwordField?.form ? visible.filter((input) => input.form === passwordField.form) : visible;
	const usernameField = (passwordField && !onScreen(passwordField) ? best : preferred)(
		scope.filter(
			(input) =>
				!passwordField || (sectionOf(input) === sectionOf(passwordField) && input.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING),
		),
		usernameScore,
	);
	const anchor = passwordField ?? usernameField;
	const codeScope = anchor ? visible.filter((input) => input.form === anchor.form && sectionOf(input) === sectionOf(anchor)) : visible;

	const taken = (input: HTMLInputElement) => input === usernameField || input === passwordField;
	const codeField = code
		? best(
				codeScope.filter((input) => !taken(input) && input.maxLength !== 1),
				codeScore,
			)
		: null;
	const digitBoxes = (() => {
		if (!code || codeField) return [];

		const groups = new Map<Node | null, HTMLInputElement[]>();
		for (const input of codeScope) {
			if (taken(input) || input.maxLength !== 1 || !["text", "tel", "number", ""].includes(input.type)) continue;
			const key = input.form ?? input.parentElement?.parentElement ?? null;
			groups.set(key, [...(groups.get(key) ?? []), input]);
		}

		return [...groups.values()].find((group) => group.length >= code.length)?.slice(0, code.length) ?? [];
	})();

	const write = (input: HTMLInputElement, value: string) => {
		input.focus();
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		if (setter) setter.call(input, value);
		else input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
	};

	const fillsUsername = Boolean(usernameField && username);
	if (!passwordField && !fillsUsername && !codeField && digitBoxes.length === 0) return "no-fields";
	if (usernameField && username) write(usernameField, email && asksEmail(usernameField) ? email : username);
	if (passwordField) write(passwordField, password);
	if (codeField) write(codeField, code);
	digitBoxes.forEach((box, index) => write(box, code[index]!));

	return codeField || digitBoxes.length > 0 ? "filled-code" : "filled";
}
