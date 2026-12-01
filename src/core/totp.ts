import { generateTOTP } from "@rabbit-company/totp";

export interface OtpSettings {
  secret: string;
  digits: number;
  period: number;
  algorithm: "SHA-1" | "SHA-256" | "SHA-512";
  issuer: string;
  account: string;
}

const algorithms: Record<string, OtpSettings["algorithm"]> = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA512: "SHA-512",
};

function base32(value: string): string | null {
  const secret = value.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();

  return /^[A-Z2-7]{16,128}$/.test(secret) ? secret : null;
}

export function parseOtp(input: string): OtpSettings | null {
  const value = input.trim();
  if (!value) return null;

  if (!/^otpauth:\/\//i.test(value)) {
    const secret = base32(value);
    return secret
      ? {
          secret,
          digits: 6,
          period: 30,
          algorithm: "SHA-1",
          issuer: "",
          account: "",
        }
      : null;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.host.toLowerCase() !== "totp") return null;

  const secret = base32(url.searchParams.get("secret") ?? "");
  const digits = Number(url.searchParams.get("digits") ?? 6);
  const period = Number(url.searchParams.get("period") ?? 30);
  const algorithm =
    algorithms[(url.searchParams.get("algorithm") ?? "SHA1").toUpperCase()];

  if (
    !secret ||
    !algorithm ||
    ![6, 7, 8].includes(digits) ||
    !Number.isInteger(period) ||
    period < 10 ||
    period > 300
  )
    return null;

  const label = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  const [labelIssuer, account] = label.includes(":")
    ? [label.slice(0, label.indexOf(":")), label.slice(label.indexOf(":") + 1)]
    : ["", label];

  return {
    secret,
    digits,
    period,
    algorithm,
    issuer: url.searchParams.get("issuer") ?? labelIssuer,
    account: account.trim(),
  };
}

export async function otpCode(
  settings: OtpSettings,
  now = Date.now(),
): Promise<{ code: string; remaining: number }> {
  const code = await generateTOTP(settings.secret, {
    digits: settings.digits,
    algorithm: settings.algorithm,
    timeStep: settings.period,
    timestamp: now,
  });
  const remaining =
    settings.period - (Math.floor(now / 1000) % settings.period);

  return { code, remaining };
}

export function otpSuggestion(settings: OtpSettings): {
  website: string;
  username: string;
} {
  return { website: settings.issuer.trim(), username: settings.account.trim() };
}
