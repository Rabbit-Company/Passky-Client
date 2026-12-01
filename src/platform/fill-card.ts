import type { FillOutcome } from "./fill.ts";

export interface CardFill {
  cardholder: string;
  number: string;
  expMonth: string;
  expYear: string;
  cvv: string;
}

export function fillCardFields(
  card: CardFill | null,
  expectedHost: string,
): FillOutcome | "has-fields" | "no-card-fields" {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const host = location.hostname.toLowerCase().replace(/^www\./, "");
  if (location.protocol !== "https:" && !local) return "wrong-page";
  if (
    expectedHost &&
    host !== expectedHost &&
    !host.endsWith(`.${expectedHost}`)
  )
    return "wrong-page";

  const elements: (HTMLInputElement | HTMLSelectElement)[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const element of root.querySelectorAll("*")) {
      if (
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement
      )
        elements.push(element);
      if (element.shadowRoot) collect(element.shadowRoot);
    }
  };
  collect(document);

  const usable = (element: HTMLInputElement | HTMLSelectElement) => {
    if (
      element.disabled ||
      (element instanceof HTMLInputElement &&
        (element.readOnly ||
          ["hidden", "checkbox", "radio", "submit", "button"].includes(
            element.type,
          )))
    )
      return false;
    if (element.getAttribute("aria-hidden") === "true") return false;
    const style = getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      Number.parseFloat(style.opacity) === 0
    )
      return false;
    const box = element.getBoundingClientRect();
    return box.width >= 4 && box.height >= 4;
  };

  const autocomplete = (element: HTMLInputElement | HTMLSelectElement) =>
    (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
  const words = (element: HTMLInputElement | HTMLSelectElement) =>
    `${element.name} ${element.id} ${element.getAttribute("placeholder") ?? ""} ${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("data-testid") ?? ""}`.toLowerCase();

  const candidates = elements.filter(usable);
  const find = (token: string, pattern: RegExp, exclude?: RegExp) =>
    candidates.find((element) => autocomplete(element).includes(token)) ??
    candidates.find(
      (element) =>
        pattern.test(words(element)) &&
        !(exclude && exclude.test(words(element))),
    );

  const number = find(
    "cc-number",
    /card.?num|cc.?num|cardnumber|credit.?card|card.?no\b|kartennummer|numero.?de.?tarjeta/,
    /cvc|cvv|csc|security|exp|name|holder/,
  );
  if (card === null) return number ? "has-fields" : "no-card-fields";
  if (!number) return "no-fields";

  const name = find(
    "cc-name",
    /card.?holder|holder.?name|name.?on.?card|cc.?name|nameoncard/,
  );
  const combined = find(
    "cc-exp",
    /mm\s*\/\s*yy|exp(iry|iration)?.?date|valid.?thru/,
    /month|year/,
  );
  const month = find(
    "cc-exp-month",
    /exp.*(month|mm)|card.?month|cc.?month|\bmm\b|ablaufmonat/,
  );
  const year = find(
    "cc-exp-year",
    /exp.*(year|yy)|card.?year|cc.?year|\byy(yy)?\b|ablaufjahr/,
  );
  const security = find(
    "cc-csc",
    /cvc|cvv|csc|security.?code|card.?code|cvn|verification/,
  );

  const set = (
    element: HTMLInputElement | HTMLSelectElement | undefined,
    value: string,
    choices: string[] = [value],
  ) => {
    if (!element || !value) return;
    if (element instanceof HTMLSelectElement) {
      const wanted = choices.map((choice) => choice.toLowerCase());
      const option = [...element.options].find(
        (candidate) =>
          wanted.includes(candidate.value.toLowerCase()) ||
          wanted.includes(candidate.text.trim().toLowerCase()),
      );
      if (!option) return;
      element.value = option.value;
    } else {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      element.focus();
      if (setter) setter.call(element, value);
      else element.value = value;
    }
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    if (element instanceof HTMLInputElement) element.blur();
  };

  const monthPadded = card.expMonth.padStart(2, "0");
  const shortYear = card.expYear.slice(-2);
  set(name, card.cardholder);
  set(number, card.number);
  if (combined && card.expMonth && card.expYear) {
    const longYear =
      /yyyy|jjjj|aaaa/.test(words(combined)) ||
      (combined instanceof HTMLInputElement && combined.maxLength === 7);
    set(combined, `${monthPadded}/${longYear ? card.expYear : shortYear}`);
  } else {
    set(month, monthPadded, [monthPadded, String(Number(card.expMonth))]);
    set(year, card.expYear, [card.expYear, shortYear]);
  }
  set(security, card.cvv);

  return "filled";
}
