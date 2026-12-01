export function normalizeWebsite(value: string): string {
  let website = value
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^www\./i, "");

  while (website.endsWith("/")) website = website.slice(0, -1);

  return website.replace(/\s+/g, "-");
}

export function hostname(website: string): string | null {
  const candidate = normalizeWebsite(website)
    .split(/[/?#]/, 1)[0]!
    .toLowerCase();
  const host = candidate.replace(/:\d+$/, "");

  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
    host,
  ) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
    ? host
    : null;
}

export function websiteUrl(website: string): string | null {
  const host = hostname(website);
  if (!host) return null;

  const rest = normalizeWebsite(website).slice(host.length);

  return `https://${host}${rest.startsWith(":") || rest.startsWith("/") ? rest : ""}`;
}

export function initials(website: string): string {
  const host = hostname(website) ?? normalizeWebsite(website);
  const name =
    host
      .split(".")
      .find(
        (part) =>
          part.length > 0 &&
          !["www", "app", "login", "accounts"].includes(part),
      ) ?? host;

  return (name[0] ?? "?").toUpperCase();
}
