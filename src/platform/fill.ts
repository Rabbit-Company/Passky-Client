export type FillOutcome = "filled" | "filled-code" | "no-fields" | "wrong-page";

export function fillCredentials(
  username: string,
  password: string,
  expectedHost: string,
  code = "",
): FillOutcome {
  const host = location.hostname.toLowerCase().replace(/^www\./, "");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  if (location.protocol !== "https:" && !local) return "wrong-page";
  if (host !== expectedHost && !host.endsWith(`.${expectedHost}`))
    return "wrong-page";

  const inputs: HTMLInputElement[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const element of root.querySelectorAll("*")) {
      if (element instanceof HTMLInputElement) inputs.push(element);
      if (element.shadowRoot) collect(element.shadowRoot);
    }
  };
  collect(document);

  const usable = (input: HTMLInputElement) => {
    if (
      input.disabled ||
      input.readOnly ||
      input.getAttribute("aria-hidden") === "true"
    )
      return false;
    const style = getComputedStyle(input);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      Number.parseFloat(style.opacity) === 0
    )
      return false;
    const box = input.getBoundingClientRect();
    return box.width >= 4 && box.height >= 4;
  };

  const words = (input: HTMLInputElement) =>
    `${input.name} ${input.id} ${input.placeholder} ${input.getAttribute("aria-label") ?? ""}`.toLowerCase();

  const passwordScore = (input: HTMLInputElement) => {
    if (input.type !== "password") return 0;
    const text = words(input);
    const autocomplete = input.autocomplete.toLowerCase();
    let score = 10;
    if (autocomplete.includes("current-password")) score += 50;
    if (autocomplete.includes("new-password")) score -= 40;
    if (/confirm|repeat|retype|again/.test(text)) score -= 60;
    if (/new|register|signup/.test(text)) score -= 25;
    if (/login|current|password/.test(text)) score += 10;
    return score;
  };

  const usernameScore = (input: HTMLInputElement) => {
    if (
      !["text", "email", "tel", ""].includes(input.type) ||
      input.maxLength === 1
    )
      return 0;
    const text = words(input);
    const autocomplete = input.autocomplete.toLowerCase();
    let score = 5;
    if (autocomplete.includes("username")) score += 50;
    if (autocomplete.includes("email")) score += 40;
    if (input.type === "email") score += 25;
    if (/user|login|email|account|identifier/.test(text)) score += 20;
    if (/search|query|first.?name|last.?name|phone|code|otp|captcha/.test(text))
      score -= 50;
    return score;
  };

  const codeScore = (input: HTMLInputElement) => {
    if (!["text", "tel", "number", ""].includes(input.type)) return 0;
    const text = words(input);
    let score = 0;
    if (input.autocomplete.toLowerCase().includes("one-time-code")) score += 60;
    if (
      /otp|totp|2fa|two.?factor|mfa|one.?time|verification|auth\w*.?code|security.?code|token/.test(
        text,
      )
    )
      score += 30;
    if (
      input.inputMode === "numeric" ||
      input.type === "tel" ||
      input.type === "number"
    )
      score += 5;
    if (input.maxLength === 6 || input.maxLength === 8) score += 10;
    if (/user|e.?mail|login|search|phone/.test(text)) score -= 40;
    return score >= 30 ? score : 0;
  };

  const best = (
    candidates: HTMLInputElement[],
    score: (input: HTMLInputElement) => number,
  ) => {
    let chosen: HTMLInputElement | null = null;
    let top = 0;
    for (const input of candidates) {
      const value = score(input);
      if (value > top) [chosen, top] = [input, value];
    }
    return chosen;
  };

  const visible = inputs.filter(usable);
  const passwordField = best(visible, passwordScore);
  const scope = passwordField?.form
    ? visible.filter((input) => input.form === passwordField.form)
    : visible;
  const usernameField = best(
    scope.filter(
      (input) =>
        !passwordField ||
        input.compareDocumentPosition(passwordField) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    ),
    usernameScore,
  );

  const taken = (input: HTMLInputElement) =>
    input === usernameField || input === passwordField;
  const codeField = code
    ? best(
        visible.filter((input) => !taken(input) && input.maxLength !== 1),
        codeScore,
      )
    : null;
  const digitBoxes = (() => {
    if (!code || codeField) return [];

    const groups = new Map<Node | null, HTMLInputElement[]>();
    for (const input of visible) {
      if (
        taken(input) ||
        input.maxLength !== 1 ||
        !["text", "tel", "number", ""].includes(input.type)
      )
        continue;
      const key = input.form ?? input.parentElement?.parentElement ?? null;
      groups.set(key, [...(groups.get(key) ?? []), input]);
    }

    return (
      [...groups.values()]
        .find((group) => group.length >= code.length)
        ?.slice(0, code.length) ?? []
    );
  })();

  const write = (input: HTMLInputElement, value: string) => {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const fillsUsername = Boolean(usernameField && username);
  if (!passwordField && !fillsUsername && !codeField && digitBoxes.length === 0)
    return "no-fields";
  if (usernameField && username) write(usernameField, username);
  if (passwordField) write(passwordField, password);
  if (codeField) write(codeField, code);
  digitBoxes.forEach((box, index) => write(box, code[index]!));

  return codeField || digitBoxes.length > 0 ? "filled-code" : "filled";
}
