import { PUBLIC_SUFFIXES } from "./public-suffixes.generated.ts";

let rules: Set<string> | null = null;

export function isPublicSuffix(host: string): boolean {
  rules ??= new Set(PUBLIC_SUFFIXES.split("\n"));
  const name = host.toLowerCase().replace(/\.$/, "");
  if (!name.includes(".")) return true;
  if (rules.has(`!${name}`)) return false;
  if (rules.has(name)) return true;

  return rules.has(`*.${name.slice(name.indexOf(".") + 1)}`);
}
