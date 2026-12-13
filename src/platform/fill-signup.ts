export type SignupFillOutcome = "filled" | "no-fields" | "wrong-page";

/**
 * Fills a sign-up form: the new password in every field that asks for it, and the username or email. Runs inside the
 * website, so it can not use anything outside this function. The form is the one with the `data-passky-create` mark.
 */
export function fillSignup(username: string, password: string, expectedHost: string, email = ""): SignupFillOutcome {
	const host = location.hostname.toLowerCase().replace(/^www\./, "");
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
	if ((location.protocol !== "https:" && !local) || host !== expectedHost) return "wrong-page";

	const tokens = (input: HTMLInputElement) => (input.dataset.passkyAutocomplete ?? input.autocomplete).toLowerCase().trim().split(/\s+/);
	const hint = (input: HTMLInputElement) => {
		const parts = tokens(input);
		return parts.at(-1) === "webauthn" ? (parts.at(-2) ?? "webauthn") : (parts.at(-1) ?? "");
	};
	const group = (input: HTMLInputElement) => {
		const parts = tokens(input);
		const named = parts[0]?.startsWith("section-") ? parts[0] : "";
		const address = parts.find((part) => part === "shipping" || part === "billing") ?? "";
		return `${named} ${address}`;
	};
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

	const untyped = (input: HTMLInputElement) => !known(hint(input));

	const inputs = [...document.querySelectorAll<HTMLInputElement>("input")];
	const marked = inputs.find((input) => input.dataset.passkyCreate !== undefined);
	for (const input of inputs) delete input.dataset.passkyCreate;

	const newPasswords = inputs.filter((input) => input.type === "password" && usable(input) && (hint(input) === "new-password" || untyped(input)));
	const sameForm = (first: HTMLInputElement) => newPasswords.filter((input) => input.form === first.form && group(input) === group(first));
	const firstOf = (candidates: HTMLInputElement[]) =>
		candidates.find((input) => hint(input) === "new-password") ?? candidates.find((input) => sameForm(input).length === 2);
	const start = (marked && newPasswords.includes(marked) ? marked : undefined) ?? firstOf(newPasswords.filter(onScreen)) ?? firstOf(newPasswords);
	if (!start) return "no-fields";

	const write = (input: HTMLInputElement, value: string) => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		if (setter) setter.call(input, value);
		else input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
		input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		input.dispatchEvent(new FocusEvent("blur"));
	};

	const names = inputs.filter(
		(input) => input.form === start.form && group(input) === group(start) && ["text", "email", ""].includes(input.type) && usable(input),
	);
	const emails = names.filter(
		(input) => hint(input) === "email" || (untyped(input) && (input.type === "email" || /e.?mail/i.test(`${input.name} ${input.id}`))),
	);
	const users = names.filter(
		(input) =>
			!emails.includes(input) && (hint(input) === "username" || (untyped(input) && /user|login|account|identifier/i.test(`${input.name} ${input.id}`))),
	);
	const fillAll = (fields: HTMLInputElement[], value: string) => {
		if (value) for (const field of fields) if (field.value !== value) write(field, value);
	};
	const lone = !email && username.includes("@");
	fillAll(emails, email || (lone ? username : ""));
	if (!lone || emails.length === 0) fillAll(users, username);
	for (const field of sameForm(start)) write(field, password);
	return "filled";
}
