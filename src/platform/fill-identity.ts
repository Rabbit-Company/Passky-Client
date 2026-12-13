/** What an identity puts into a page. Document numbers are left out, so no website gets them without the person knowing. */
export interface IdentityFill {
	firstName: string;
	middleName: string;
	lastName: string;
	email: string;
	phone: string;
	company: string;
	address1: string;
	address2: string;
	city: string;
	state: string;
	postalCode: string;
	/** Two letters, or the name as typed when the country is not known. */
	country: string;
	/** The three letters of the country and other names for it, in lower case with only letters and digits. */
	countryNames: string[];
	/** YYYY-MM-DD */
	birthdate: string;
}

export type IdentityFillOutcome = "filled" | "no-fields" | "wrong-page";
export type IdentityFieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * Fills the name, contact and address fields of one form. With "find" it gives the fields it would fill, without any
 * when the page does not ask for an identity. The form is the one with the `data-passky-identity` mark, or else the one
 * that asks for the most. Runs inside the website, so it can not use anything outside this function.
 */
export function fillIdentityFields(identity: "find", expectedHost: string, source?: Element): IdentityFieldElement[];
export function fillIdentityFields(identity: "check", expectedHost: string): "has-fields" | "no-fields";
export function fillIdentityFields(identity: IdentityFill, expectedHost: string): Promise<IdentityFillOutcome>;
export function fillIdentityFields(
	identity: IdentityFill | "find" | "check",
	expectedHost: string,
	source?: Element,
): IdentityFieldElement[] | "has-fields" | "no-fields" | Promise<IdentityFillOutcome> {
	type Element_ = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
	type Kind =
		| "name"
		| "firstName"
		| "middleName"
		| "lastName"
		| "email"
		| "phone"
		| "dialCode"
		| "company"
		| "address"
		| "address1"
		| "houseNumber"
		| "address2"
		| "city"
		| "state"
		| "postalCode"
		| "country"
		| "birthdate"
		| "birthDay"
		| "birthMonth"
		| "birthYear";
	type Found = { element: Element_; kind: Kind; section: string; national: boolean; countryCode: boolean };

	const host = location.hostname.toLowerCase().replace(/^www\./, "");
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
	const allowed = (location.protocol === "https:" || local) && (!expectedHost || host === expectedHost);

	const plain = (text: string) =>
		text
			.normalize("NFD")
			.replace(/[^\p{L}\p{N}]/gu, "")
			.toLowerCase();
	const spaced = (text: string) =>
		text
			.replace(/([a-z])([A-Z])/g, "$1 $2")
			.normalize("NFD")
			.replace(/\p{Mn}/gu, "")
			.toLowerCase()
			.replace(/ß/g, "ss")
			.replace(/[&+]/g, " and ")
			.replace(/[^\p{L}\p{N}]+/gu, " ");

	const usable = (element: Element_) => {
		if (element.disabled) return false;
		if (!(element instanceof HTMLSelectElement) && element.readOnly) return false;
		if (element instanceof HTMLInputElement && !["text", "email", "tel", "number", "search", "date", ""].includes(element.type)) return false;
		// The style of a field already has what it inherits, and a visible one can be in a hidden box.
		if (["hidden", "collapse"].includes(getComputedStyle(element).visibility)) return false;
		const box = element.getBoundingClientRect();
		let { top, bottom } = box;
		let fixed = false;
		for (let current: Element | null = element; current;) {
			if (current.getAttribute("aria-hidden") === "true" || current.hasAttribute("inert")) return false;
			const style = getComputedStyle(current);
			if (style.display === "none" || Number.parseFloat(style.opacity) <= 0.01) return false;
			const scrolls = current !== element && current !== document.scrollingElement && /auto|scroll/.test(style.overflowY);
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
	const onScreen = (element: Element_) => {
		const box = element.getBoundingClientRect();
		return Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0) >= 4;
	};
	// Websites also write things like "nope" here, which say nothing about the field.
	const known = (role: string) =>
		/^(?:name|honorific-(?:prefix|suffix)|(?:given|additional|family)-name|nickname|organization(?:-title)?|username|(?:new|current)-password|one-time-code|street-address|address-(?:line[1-3]|level[1-4])|country(?:-name)?|postal-code|cc-[a-z-]+|transaction-(?:currency|amount)|language|bday(?:-(?:day|month|year))?|sex|url|photo|tel(?:-[a-z-]+)?|email|impp)$/.test(
			role,
		);

	const standard: Record<string, Kind> = {
		name: "name",
		"given-name": "firstName",
		"additional-name": "middleName",
		"family-name": "lastName",
		email: "email",
		tel: "phone",
		"tel-national": "phone",
		"tel-country-code": "dialCode",
		organization: "company",
		"street-address": "address",
		"address-line1": "address1",
		"address-line2": "address2",
		"address-level2": "city",
		"address-level1": "state",
		"postal-code": "postalCode",
		country: "country",
		"country-name": "country",
		bday: "birthdate",
		"bday-day": "birthDay",
		"bday-month": "birthMonth",
		"bday-year": "birthYear",
	};
	const other =
		/\b(user ?name|user ?id|login|nick ?name|pass ?word|geslo|passwort|mot de passe|search|suche|iskanje|recherche|coupon|promo|voucher|discount|gift|captcha|otp|iban|bic|swift|vat|tax|ust|ddv|davcna|siret|tva|card|cc|cvc|cvv|kartica|karte|ssn|passport|url|website|subject|zadeva|betreff|message|file)\b/;
	// The order matters, such as a postal code before a city and an email address before an address.
	const patterns: [Kind, RegExp][] = [
		["email", /\be ?mail\b|\be ?posta\b|\bcourriel\b|\bcorreo\b/],
		["postalCode", /\b(zip|zip ?code|post ?code|postal|postal ?code|plz|postleitzahl|postna ?stevilka|postna|code ?postal|codigo ?postal|cap)\b/],
		["dialCode", /\b(dial|calling|phone ?country|tel ?country|country ?calling) ?(code)?\b(?=.*code|.*prefix)|\b(phone|tel) ?prefix\b|\bvorwahl\b/],
		[
			"phone",
			/\b(phone|phone ?number|tele?phone|tel|mobile|mobil|handy|telefon|telefonnummer|telefonska|gsm|cell|cellphone|portable|telefono|cellulare|movil)\b/,
		],
		["houseNumber", /\b(house|building|street) ?(number|no|nr|num)\b|\bhaus ?(nummer|nr)\b|\bhisna ?(stevilka|st)\b|\bnumero ?(de )?(rue|civico)\b/],
		["address2", /\baddress ?(line ?)?2\b|\baddr ?2\b|\bstreet ?2\b|\b(apt|apartment|suite|unit|floor|adresszusatz|complement|stanovanje|appartement)\b/],
		["country", /\b(country|land|drzava|pays|pais|paese|country ?code)\b/],
		["state", /\b(state|province|region|county|bundesland|regija|pokrajina|provincia)\b/],
		["city", /\b(city|town|locality|suburb|stadt|ort|wohnort|kraj|mesto|posta|ville|ciudad|citta|comune)\b/],
		["company", /\b(company|organi[sz]ation|firma|firmenname|unternehmen|podjetje|naziv podjetja|entreprise|societe|empresa|azienda)\b/],
		["firstName", /\b(first|given|fore) ?name\b|\bf ?name\b|\bvorname\b|\bprenom\b|^ime$|\bnombre\b(?!.*(complet|apellid))/],
		["middleName", /\b(middle|additional|second) ?name\b|\bzweiter vorname\b|\bsrednje ime\b/],
		["lastName", /\b(last|family) ?name\b|\bl ?name\b|\bsurname\b|\bnachname\b|\bfamilienname\b|\bpriimek\b|\bnom de famille\b|\bapellidos?\b|\bcognome\b/],
		["name", /\b(full|your|contact|recipient|customer|shipping|billing|delivery) ?name\b|^name$|\bime in priimek\b|\bvor und nachname\b|\bnom complet\b|^nom$/],
		[
			"address1",
			/\b(address|street ?address|address ?(line ?)?1|addr|addr ?1|street|street ?1|strasse|anschrift|adresse|naslov|ulica|rue|direccion|calle|indirizzo|via)\b/,
		],
	];
	const streetAndNumber =
		/\b(street|strasse|str|ulica|rue|via|calle|address|adresse|naslov)\b.* (and|und|in|et|y|e) .*\b(number|no|nr|hausnummer|hisna|numero|stevilka)\b/;
	const bothNames = /\bime in priimek\b|\bvor und nachname\b|\bnom et prenom\b|\bprenom et nom\b|\bfirst and last name\b/;

	const labels = (element: Element_) => {
		const own = [...(element.labels ?? [])].map((label) => {
			// A label around its field also holds the text of the field, such as every country of a menu.
			const copy = label.cloneNode(true) as HTMLElement;
			for (const inner of copy.querySelectorAll("select, textarea, script, style")) inner.remove();
			return copy.textContent ?? "";
		});
		return own.join(" ").slice(0, 100);
	};

	const kindOf = (element: Element_): Omit<Found, "element"> | null => {
		const hint = element.dataset.passkyAutocomplete ?? element.getAttribute("autocomplete") ?? "";
		const tokens = hint.toLowerCase().split(/\s+/).filter(Boolean);
		const role = tokens.at(-1) === "webauthn" ? (tokens.at(-2) ?? "webauthn") : (tokens.at(-1) ?? "");
		// Each one on its own, so an exact "name" is still found next to a longer label.
		const texts = [labels(element), element.getAttribute("aria-label") ?? "", element.getAttribute("placeholder") ?? "", element.name, element.id]
			.map((text) => spaced(text).trim())
			.filter(Boolean);
		const section = tokens[0]?.startsWith("section-") ? tokens[0] : "";
		const worded = /\b(shipping|delivery|billing|invoice)\b/.exec(spaced(`${element.name} ${element.id}`))?.[1];
		const address =
			tokens.find((token) => token === "shipping" || token === "billing") ??
			(worded ? (worded === "shipping" || worded === "delivery" ? "shipping" : "billing") : "");
		const place = `${section} ${address}`.trim();
		const result = (kind: Kind) => ({ kind, section: place, national: role === "tel-national", countryCode: role === "country" });

		if (standard[role]) return result(standard[role]);
		if (known(role)) return null;
		if (element instanceof HTMLInputElement && element.type === "date")
			return texts.some((text) => /\b(birth|birthday|birthdate|dob|geburts(datum|tag)|rojstv[ao]|datum rojstva|naissance)\b/.test(text))
				? result("birthdate")
				: null;
		if (texts.some((text) => other.test(text.replace(/\be ?mail address\b/g, "email")))) return null;
		if (element instanceof HTMLInputElement && element.type === "email") return result("email");
		if (texts.some((text) => bothNames.test(text))) return result("name");
		if (element instanceof HTMLInputElement && texts.some((text) => streetAndNumber.test(text) && !/\b(postal|postna|zip|phone|telefon)\b/.test(text)))
			return result("address1");
		for (const [kind, pattern] of patterns) {
			if (!texts.some((text) => pattern.test(text))) continue;
			if (element instanceof HTMLTextAreaElement) return kind === "address1" ? result("address") : null;
			if (element instanceof HTMLSelectElement && !["country", "state", "city", "dialCode"].includes(kind)) return null;
			return result(kind);
		}
		return element instanceof HTMLInputElement && element.type === "tel" ? result("phone") : null;
	};

	const collect = (): Found[] => {
		const elements: Element_[] = [];
		const look = (root: Document | ShadowRoot) => {
			for (const element of root.querySelectorAll("*")) {
				if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) elements.push(element);
				if (element.shadowRoot) look(element.shadowRoot);
			}
		};
		look(document);
		return elements.flatMap((element) => {
			const found = kindOf(element);
			return found && usable(element) ? [{ element, ...found }] : [];
		});
	};

	/** Contact forms and shops ask for a name or a street. A newsletter or a filter by city does not need an identity. */
	const asks = (fields: Found[]) => {
		const kinds = new Set(fields.map((field) => field.kind));
		const who = ["name", "firstName", "lastName", "address", "address1"].some((kind) => kinds.has(kind as Kind));
		return kinds.size >= 2 && who;
	};

	const placeKinds = new Set<Kind>(["address", "address1", "houseNumber", "address2", "city", "state", "postalCode", "country"]);
	const kindCount = (fields: Found[]) => new Set(fields.map((field) => field.kind)).size;
	const inView = (fields: Found[]) => fields.some((field) => onScreen(field.element));
	/** The fields to fill: one form, and in it one of the addresses. */
	const choose = (all: Found[], marked: Element | undefined): Found[] => {
		const start = marked ? all.find((field) => field.element === marked) : undefined;
		if (marked && !start) return [];
		const forms = [...new Set(all.map((field) => field.element.form))].map((form) => all.filter((field) => field.element.form === form));
		const fields = start
			? all.filter((field) => field.element.form === start.element.form)
			: (forms.filter(asks).sort((a, b) => Number(inView(b)) - Number(inView(a)) || kindCount(b) - kindCount(a))[0] ?? []);
		if (!asks(fields)) return [];

		const places = fields.filter((field) => placeKinds.has(field.kind));
		const section =
			start?.section || (places.some((field) => !field.section) ? "" : (places[0]?.section ?? fields.find((field) => field.section)?.section ?? ""));
		const near = fields.filter((field) => !field.section || field.section === section);
		// Without names for its sections, a page that repeats a name or a street has come to its next address.
		const runs: Found[][] = [[]];
		for (const field of near) {
			const repeats = runs.at(-1)!.some((other) => other.kind === field.kind);
			if (repeats && (placeKinds.has(field.kind) || ["name", "firstName", "lastName"].includes(field.kind))) runs.push([]);
			runs.at(-1)!.push(field);
		}
		const run = (start && runs.find((fields) => fields.includes(start))) || runs[0]!;
		const placed = run.some((field) => placeKinds.has(field.kind));
		const chosen: Found[] = [];
		for (const field of [...run, ...near.filter((field) => !run.includes(field) && (!placed || !placeKinds.has(field.kind)))])
			// The email is often asked for twice.
			if (field.kind === "email" || field === start || !chosen.some((other) => other.kind === field.kind)) chosen.push(field);
		return chosen;
	};

	if (identity === "find") return allowed ? choose(collect(), source).map((field) => field.element) : [];
	if (identity === "check") return allowed && choose(collect(), undefined).length > 0 ? "has-fields" : "no-fields";

	const fill = async (): Promise<IdentityFillOutcome> => {
		if (!allowed) return "wrong-page";
		const start = document.querySelector("[data-passky-identity]") ?? undefined;
		const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

		const countries = (() => {
			const names = [identity.country, ...identity.countryNames];
			const languages = [document.documentElement.lang, navigator.language, "en", "de", "fr", "es", "it", "sl", "hr"].filter(Boolean);
			for (const language of languages) {
				try {
					names.push(new Intl.DisplayNames([language], { type: "region" }).of(identity.country) ?? "");
				} catch {}
			}
			return [...new Set(names.filter(Boolean))];
		})();
		const shownCountry = countries[1 + identity.countryNames.length] ?? identity.country;

		const [, dial = "", national = ""] = /^\+(\d{1,3})[\s./()-]+(.+)$/.exec(identity.phone.trim()) ?? [];
		const [year = "", month = "", day = ""] = identity.birthdate.split("-");
		const street =
			/^(?<street>.*?\p{L}.*?)[\s,]+(?<number>\d+\s?\p{L}?(?:\s?[/-]\s?\d+\s?\p{L}?)?)$/u.exec(identity.address1)?.groups ??
			/^(?<number>\d+\p{L}?)[\s,]+(?<street>.*\p{L}.*)$/u.exec(identity.address1)?.groups;

		const wanted = (field: Found, fields: Found[]): string[] => {
			const has = (kind: Kind) => fields.some((item) => item.kind === kind);
			const full = [identity.firstName, identity.middleName, identity.lastName].filter(Boolean).join(" ");
			switch (field.kind) {
				case "name":
					// A field called just "name" next to one for the last name asks for the first name.
					return [has("lastName") && !has("firstName") ? identity.firstName : full];
				case "phone":
					return [(field.national || has("dialCode")) && national ? national : identity.phone];
				case "dialCode":
					return dial ? [`+${dial}`, dial, `00${dial}`] : [];
				case "address":
					return [
						field.element instanceof HTMLTextAreaElement && !has("address2")
							? [identity.address1, identity.address2].filter(Boolean).join("\n")
							: identity.address1,
					];
				case "address1": {
					const line = has("houseNumber") && street ? street.street! : identity.address1;
					return [line];
				}
				case "houseNumber":
					return [street?.number ?? ""];
				case "country":
					return field.element instanceof HTMLSelectElement ? countries : [field.countryCode ? identity.country : shownCountry];
				case "birthdate":
					return [field.element instanceof HTMLInputElement && field.element.type === "date" ? identity.birthdate : ""];
				case "birthDay":
					return [day, String(Number(day))];
				case "birthMonth":
					return [month, String(Number(month))];
				case "birthYear":
					return [year];
				default:
					return [identity[field.kind]];
			}
		};

		/** The choice of a menu, by its text or value, or by a longer text that has the wanted words in it. */
		const optionFor = (menu: HTMLSelectElement, kind: Kind, choices: string[]) => {
			const options = [...menu.options].filter((option) => !option.disabled);
			if (kind === "dialCode") {
				const code = choices[0]!;
				return (
					options.find((option) => choices.includes(option.value.trim())) ??
					options.find((option) =>
						option.text
							.replace(/[^+\d ]/g, " ")
							.split(/\s+/)
							.includes(code),
					)
				);
			}
			const names = choices.map(plain).filter(Boolean);
			const region = kind === "state" && identity.country ? plain(`${identity.country}${choices[0]}`) : "";
			const exact = options.find((option) => [option.value, option.text].map(plain).some((text) => text && (names.includes(text) || text === region)));
			if (exact) return exact;
			const words = choices.filter((choice) => choice.length > 3).map((choice) => ` ${spaced(choice).trim()} `);
			return options
				.filter((option) => words.some((word) => ` ${spaced(option.text).trim()} `.includes(word)))
				.sort((a, b) => a.text.length - b.text.length)[0];
		};

		const write = (field: Found, fields: Found[]): boolean => {
			const { element, kind } = field;
			const choices = wanted(field, fields).filter(Boolean);
			if (choices.length === 0) return false;
			let value = choices[0]!;
			if (element instanceof HTMLSelectElement) {
				const option = optionFor(element, kind, choices);
				if (!option) return false;
				if (option.selected) return true;
				value = option.value;
			} else if (element.maxLength > 0 && value.length > element.maxLength) {
				if (kind === "country" && element.maxLength <= 3) value = identity.country.length === 2 ? identity.country : "";
				else if (kind === "phone" || kind === "postalCode") value = value.replace(/[\s()./-]/g, "");
				if (!value || value.length > element.maxLength) return false;
			}
			if (element.value === value) return true;
			const type = element instanceof HTMLSelectElement ? HTMLSelectElement : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
			const setter = Object.getOwnPropertyDescriptor(type.prototype, "value")?.set;
			element.focus({ preventScroll: true });
			if (setter) setter.call(element, value);
			else element.value = value;
			element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
			element.dispatchEvent(new Event("change", { bubbles: true }));
			element.blur();
			return true;
		};

		let fields = choose(collect(), start);
		if (fields.length === 0) return "no-fields";
		const scope = fields[0]!.element.form;
		const address = fields.find((field) => placeKinds.has(field.kind) && field.section)?.section ?? "";
		const again = () => {
			const all = collect().filter((field) => field.element.form === scope && (!field.section || !address || field.section === address));
			const kept = start?.isConnected ? start : undefined;
			return choose(all, kept);
		};

		let filled = false;
		// Many shops rebuild the rest of the address when the country changes.
		const country = fields.find((field) => field.kind === "country");
		if (country) {
			const before = country.element.value;
			filled = write(country, fields);
			if (country.element.value !== before) {
				await wait(350);
				const now = again();
				if (now.length > 0) fields = now;
			}
		}
		for (const field of fields) if (field !== country && field.element !== country?.element) filled = write(field, fields) || filled;
		if (country) {
			await wait(350);
			const now = again();
			for (const field of now) if (!field.element.value || (field.element instanceof HTMLSelectElement && field.kind === "state")) write(field, now);
		}
		start?.removeAttribute("data-passky-identity");
		return filled ? "filled" : "no-fields";
	};
	return fill();
}
