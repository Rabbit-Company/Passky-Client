import { describe, expect, test } from "bun:test";
import { emptyEntry, type Entry } from "@rabbit-company/passky-api";

import { exportBackup, exportEntries } from "../src/core/exporters.ts";
import {
  ImportError,
  importEntries,
  readBackupFile,
} from "../src/core/importers.ts";

const entries: Entry[] = [
  emptyEntry({
    website: "passky.org",
    username: "testuser",
    password: 'Secret, with "quotes"',
    message: "line one\nline two",
    folder: "Work",
    favorite: true,
    otp: "otpauth://totp/Passky?secret=JBSWY3DPEHPK3PXP",
  }),
  emptyEntry({
    website: "rabbit-company.com/login",
    username: "me@example.com",
    password: "č ž 🔑 日本",
    folder: 'Družina, "doma"',
  }),
  emptyEntry({
    website: "My-Bank",
    username: "<img src=x onerror=alert(1)>",
    password: "x'onerror='alert(1)'",
    message: '=HYPERLINK("x")',
  }),
];

const kept: Record<string, (keyof Entry)[]> = {
  passky: ["folder", "favorite", "otp"],
  bitwarden: ["folder", "favorite", "otp"],
  lastpass: ["folder", "favorite", "otp"],
  keepassxc: ["folder", "otp"],
  dashlane: ["folder", "otp"],
  nordpass: ["folder"],
  keeper: ["folder"],
};

const expectedAfter = (format: string) =>
  entries.map((entry) =>
    emptyEntry({
      website: entry.website,
      username: entry.username,
      password: entry.password,
      message: entry.message,
      ...Object.fromEntries(
        kept[format]!.map((field) => [field, entry[field]]),
      ),
    }),
  );

describe("round trips", () => {
  test.each([
    "passky",
    "bitwarden",
    "lastpass",
    "keepassxc",
    "nordpass",
    "keeper",
    "dashlane",
  ] as const)("%s", (format) => {
    const file = exportEntries(
      format,
      entries,
      new Date("2026-11-28T10:00:00Z"),
    );
    const imported = importEntries(format, file.content);

    expect(imported.skipped).toEqual([]);
    expect(imported.entries).toEqual(expectedAfter(format));
    expect(file.name).toContain("2026-11-28");
  });

  test("writes an encrypted backup in the old Passky format", () => {
    const encrypted = {
      website: "w".repeat(40),
      username: "u".repeat(40),
      password: "p".repeat(40),
      message: "m".repeat(40),
      folder: "f".repeat(40),
      favorite: "s".repeat(40),
      otp: "o".repeat(40),
      kind: "k".repeat(40),
      data: "d".repeat(40),
    };
    const stored = { ...encrypted, id: 4 };
    const backup = JSON.parse(exportBackup([stored]).content);

    expect(backup).toEqual({ encrypted: true, passwords: [encrypted] });
    expect(() => importEntries("passky", JSON.stringify(backup))).toThrow(
      new ImportError("encrypted-backup"),
    );
  });
});

describe("files from other password managers", () => {
  test("LastPass with the totp column added in newer versions", () => {
    const csv =
      "url,username,password,totp,extra,name,grouping,fav\nhttps://www.passky.org/,me,Secret-1,,my note,Passky,,0\n";

    expect(importEntries("lastpass", csv).entries).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
        message: "my note",
      }),
    ]);
  });

  test("LastPass without the totp column, as in the security report", () => {
    const csv =
      'url,username,password,extra,name,grouping,fav\nSecretWebsite-56841,"<img src=x\nonerror=""import(\'http://127.0.0.1:19000/x\')"">",ImportedSecret-56841!,extra,note-56841,Example,0\n';

    expect(importEntries("lastpass", csv).entries).toEqual([
      emptyEntry({
        website: "SecretWebsite-56841",
        username: "<img src=x\nonerror=\"import('http://127.0.0.1:19000/x')\">",
        password: "ImportedSecret-56841!",
        message: "extra",
        folder: "Example",
      }),
    ]);
  });

  test("uses the name when the url is empty", () => {
    const csv = "url,username,password,extra,name\n,me,Secret-1,,Home Wifi\n";

    expect(importEntries("lastpass", csv).entries[0]?.website).toBe(
      "Home-Wifi",
    );
  });

  test("Chromium and Firefox", () => {
    expect(
      importEntries(
        "chromium",
        "name,url,username,password,note\npassky.org,https://passky.org/,me,Secret-1,\n",
      ).entries,
    ).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
      }),
    ]);
    expect(
      importEntries(
        "firefox",
        '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated"\n"https://passky.org","me","Secret-1",,"https://passky.org","{1}","1"\n',
      ).entries,
    ).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
      }),
    ]);
  });

  test("1Password", () => {
    const csv =
      "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nPasskyy,https://passky.org,me,Secret-1,,false,false,,a note\n";

    expect(importEntries("onepassword", csv).entries).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
        message: "a note",
      }),
    ]);
  });

  test("Keeper files without a header", () => {
    const csv = ",Passky,me,Secret-1,https://passky.org,a note\n";

    expect(importEntries("keeper", csv).entries).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
        message: "a note",
      }),
    ]);
  });

  test("Bitwarden JSON with notes on the item", () => {
    const json = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: "Passky",
          notes: "item note",
          login: {
            uris: [{ uri: "https://passky.org" }],
            username: "me",
            password: "Secret-1",
          },
        },
        { type: 2, name: "Secure note", notes: "Alarm code 1234" },
        {
          type: 1,
          name: "No uri",
          login: { username: "you", password: "Secret-2", notes: "login note" },
        },
      ],
    });

    expect(importEntries("bitwarden", json).entries).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
        message: "item note",
      }),
      emptyEntry({
        website: "No-uri",
        username: "you",
        password: "Secret-2",
        message: "login note",
      }),
      emptyEntry({
        website: "Secure note",
        kind: "note",
        data: JSON.stringify({ text: "Alarm code 1234" }),
      }),
    ]);
  });

  test("refuses encrypted Bitwarden exports", () => {
    expect(() =>
      importEntries(
        "bitwarden",
        JSON.stringify({ encrypted: true, items: [] }),
      ),
    ).toThrow(new ImportError("encrypted-backup"));
  });
});

describe("organisation from other password managers", () => {
  test("LastPass groups, favorites and two factor keys", () => {
    const csv =
      "url,username,password,totp,extra,name,grouping,fav\nhttps://passky.org,me,Secret-1,JBSWY3DPEHPK3PXP,,Passky,Work,1\n";

    expect(importEntries("lastpass", csv).entries[0]).toMatchObject({
      folder: "Work",
      favorite: true,
      otp: "JBSWY3DPEHPK3PXP",
    });
  });

  test("Bitwarden folders by id, favorites and two factor keys", () => {
    const json = JSON.stringify({
      encrypted: false,
      folders: [{ id: "f1", name: "Banking" }],
      items: [
        {
          type: 1,
          name: "Bank",
          folderId: "f1",
          favorite: true,
          login: {
            uris: [{ uri: "https://bank.example" }],
            username: "me",
            password: "Secret-1",
            totp: "otpauth://totp/Bank?secret=JBSWY3DPEHPK3PXP",
          },
        },
      ],
    });

    expect(importEntries("bitwarden", json).entries[0]).toMatchObject({
      folder: "Banking",
      favorite: true,
      otp: "otpauth://totp/Bank?secret=JBSWY3DPEHPK3PXP",
    });
  });

  test("KeePassXC groups without the Root prefix", () => {
    const csv =
      '"Group","Title","Username","Password","URL","Notes","TOTP"\n"Root/Email","Mail","me","Secret-1","https://mail.example","",""\n"Root","Other","me","Secret-2","https://other.example","",""\n';

    expect(
      importEntries("keepassxc", csv).entries.map((entry) => entry.folder),
    ).toEqual(["Email", ""]);
  });

  test("1Password favorites and one time passwords", () => {
    const csv =
      "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nPassky,https://passky.org,me,Secret-1,otpauth://totp/P?secret=JBSWY3DPEHPK3PXP,true,false,,\n";

    expect(importEntries("onepassword", csv).entries[0]).toMatchObject({
      favorite: true,
      otp: "otpauth://totp/P?secret=JBSWY3DPEHPK3PXP",
    });
  });

  test("folder names are cleaned and shortened", () => {
    const csv = `url,username,password,grouping\npassky.org,me,Secret-1,"Work\nStuff"\npassky.org,me,Secret-1,${"x".repeat(80)}\npassky.org,me,Secret-1,(none)\n`;

    expect(
      importEntries("lastpass", csv).entries.map((entry) => entry.folder),
    ).toEqual(["Work Stuff", "x".repeat(64), ""]);
  });
});

describe("rows that can not be imported", () => {
  test("are reported with their row number", () => {
    const csv =
      "url,username,password\npassky.org,me,Secret-1\n,,\nexample.com,me\nexample.org,me,x\n";
    const result = importEntries("lastpass", csv);

    expect(result.entries).toHaveLength(1);
    expect(result.skipped).toEqual([
      { row: 3, reason: "missing-fields" },
      { row: 4, reason: "missing-fields" },
      { row: 5, reason: "invalid-entry" },
    ]);
  });

  test.each([
    ["passky", "not json"],
    ["passky", "[]"],
    ["passky", '{"encrypted":false}'],
    ["bitwarden", "{}"],
    ["lastpass", ""],
    ["lastpass", 'url,username,password\n"unterminated\n'],
    ["lastpass", "a,b,c\n1,2,3\n"],
  ] as const)("refuses an invalid %s file %p", (format, content) => {
    expect(() => importEntries(format, content)).toThrow(
      new ImportError("invalid-file"),
    );
  });

  test("ignores fields of the wrong type in Passky files", () => {
    const json = JSON.stringify({
      encrypted: false,
      passwords: [
        { website: 5, username: "me", password: "Secret-1" },
        null,
        { website: "passky.org", username: "me", password: "Secret-1" },
      ],
    });
    const result = importEntries("passky", json);

    expect(result.entries).toEqual([
      emptyEntry({
        website: "passky.org",
        username: "me",
        password: "Secret-1",
        message: "",
      }),
    ]);
    expect(result.skipped.map((skipped) => skipped.row)).toEqual([1, 2]);
  });
});

describe("SSH and PGP key items", () => {
  const sshKey = emptyEntry({
    website: "GitHub deploy key",
    kind: "ssh-key",
    data: JSON.stringify({
      publicKey: "ssh-ed25519 AAAA test",
      privateKey: "",
    }),
    message: "CI only",
  });
  const login = emptyEntry({
    website: "passky.org",
    username: "me",
    password: "secret",
  });

  test("travel through a Passky export and import unchanged", () => {
    const file = exportEntries("passky", [sshKey, login]);
    const { entries, skipped } = importEntries("passky", file.content);

    expect(skipped).toEqual([]);
    expect(entries).toEqual([sshKey, login]);
  });

  test("are left out of exports for other password managers", () => {
    for (const format of [
      "bitwarden",
      "lastpass",
      "keepassxc",
      "nordpass",
      "keeper",
      "dashlane",
    ] as const) {
      const content = exportEntries(format, [sshKey, login]).content;
      expect(content).toContain("passky.org");
      expect(content).not.toContain("GitHub deploy key");
    }
  });

  test("keep their name exactly as written", () => {
    const file = JSON.stringify({
      encrypted: false,
      passwords: [
        {
          website: "My  laptop key",
          username: "",
          password: "",
          message: "",
          kind: "ssh-key",
          data: "{}",
        },
      ],
    });

    expect(importEntries("passky", file).entries[0]).toMatchObject({
      website: "My  laptop key",
      kind: "ssh-key",
    });
  });

  test("fall back to logins for unknown types", () => {
    const file = JSON.stringify({
      encrypted: false,
      passwords: [
        {
          website: "passky.org",
          username: "me",
          password: "secret",
          message: "",
          kind: "credit-card",
          data: "",
        },
      ],
    });

    expect(importEntries("passky", file).entries[0]).toMatchObject({
      kind: "login",
      data: "",
    });
  });

  test("are part of encrypted backups", () => {
    const encrypted = {
      website: "w".repeat(40),
      username: "u".repeat(40),
      password: "p".repeat(40),
      message: "m".repeat(40),
      folder: "",
      favorite: "",
      otp: "",
      kind: "k".repeat(40),
      data: "d".repeat(40),
    };

    expect(readBackupFile(exportBackup([encrypted]).content)).toEqual([
      encrypted,
    ]);
  });
});

describe("dates of imported items", () => {
  test("survive a Passky export and backup", () => {
    const dated = {
      ...emptyEntry({
        website: "passky.org",
        username: "ana",
        password: "pw-1234-5678",
      }),
      createdAt: "2019-03-01T10:00:00.000Z",
      updatedAt: "2021-05-01T10:00:00.000Z",
      passwordChangedAt: "2020-01-01T10:00:00.000Z",
    };
    const reimported = importEntries(
      "passky",
      exportEntries("passky", [dated]).content,
    ).entries[0]!;
    expect(reimported).toMatchObject({
      createdAt: "2019-03-01T10:00:00.000Z",
      updatedAt: "2021-05-01T10:00:00.000Z",
      passwordChangedAt: "2020-01-01T10:00:00.000Z",
    });

    const encrypted = {
      website: "a",
      username: "b",
      password: "c",
      message: "",
      folder: "",
      favorite: "",
      otp: "",
      kind: "",
      data: "",
      createdAt: "2019-03-01T10:00:00.000Z",
    };
    expect(readBackupFile(exportBackup([encrypted]).content)[0]).toMatchObject({
      createdAt: "2019-03-01T10:00:00.000Z",
    });
  });

  test("are dropped when they are impossible instead of failing the import", () => {
    const file = JSON.stringify({
      encrypted: false,
      passwords: [
        {
          website: "passky.org",
          username: "ana",
          password: "pw-1234-5678",
          message: "",
          createdAt: "1990-01-01T00:00:00Z",
          updatedAt: "3000-01-01T00:00:00Z",
          passwordChangedAt: "soon",
        },
      ],
    });
    const entry = importEntries("passky", file).entries[0]!;
    expect(entry.createdAt).toBeUndefined();
    expect(entry.updatedAt).toBeUndefined();
    expect(entry.passwordChangedAt).toBeUndefined();
  });
});

describe("Bitwarden JSON exports", () => {
  async function bitwardenPasskey(
    rpId: string,
    creationDate = "2024-02-02T12:00:00.000Z",
  ) {
    const keys = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(
      await crypto.subtle.exportKey("pkcs8", keys.privateKey),
    );
    const keyValue = btoa(String.fromCharCode(...pkcs8))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    return {
      credentialId: "8b1c9d2e-4f3a-4b5c-9d6e-7f8091a2b3c4",
      keyType: "public-key",
      keyAlgorithm: "ECDSA",
      keyCurve: "P-256",
      keyValue,
      rpId,
      userHandle: "dXNlci1oYW5kbGU",
      userName: "octocat",
      userDisplayName: "Octo Cat",
      counter: "0",
      rpName: rpId,
      discoverable: "true",
      creationDate,
    };
  }

  test("keep the dates of logins", () => {
    const file = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: "GitHub",
          favorite: false,
          creationDate: "2018-06-01T08:00:00.000Z",
          revisionDate: "2023-01-01T08:00:00.000Z",
          login: {
            username: "octocat",
            password: "Secret-1",
            uris: [{ uri: "https://github.com" }],
            passwordRevisionDate: "2021-07-07T07:07:07.000Z",
          },
        },
      ],
    });

    expect(importEntries("bitwarden", file).entries[0]).toMatchObject({
      website: "github.com",
      createdAt: "2018-06-01T08:00:00.000Z",
      updatedAt: "2023-01-01T08:00:00.000Z",
      passwordChangedAt: "2021-07-07T07:07:07.000Z",
    });
  });

  test("bring their passkeys along, next to the password when there is one", async () => {
    const file = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: "GitHub",
          creationDate: "2018-06-01T08:00:00.000Z",
          login: {
            username: "octocat",
            password: "Secret-1",
            uris: [{ uri: "https://github.com" }],
            fido2Credentials: [await bitwardenPasskey("github.com")],
          },
        },
        {
          type: 1,
          name: "Passkey only",
          login: {
            username: "octocat",
            password: null,
            uris: [],
            fido2Credentials: [await bitwardenPasskey("example.com")],
          },
        },
        {
          type: 1,
          name: "Ed25519 passkey",
          login: {
            username: "x",
            password: null,
            fido2Credentials: [
              {
                ...(await bitwardenPasskey("other.com")),
                keyAlgorithm: "EdDSA",
                keyCurve: "Ed25519",
              },
            ],
          },
        },
      ],
    });

    const { entries, skipped } = importEntries("bitwarden", file);
    expect(entries.map((entry) => `${entry.kind} ${entry.website}`)).toEqual([
      "login github.com",
      "passkey github.com",
      "passkey example.com",
    ]);
    expect(skipped).toHaveLength(1);

    const passkey = JSON.parse(entries[1]!.data);
    expect(passkey).toMatchObject({
      rpId: "github.com",
      credentialId: "ixydLk86S1ydbn-AkaKzxA",
      userHandle: "dXNlci1oYW5kbGU",
      userName: "octocat",
      userDisplayName: "Octo Cat",
      algorithm: -7,
      created: "2024-02-02T12:00:00.000Z",
    });
    expect(entries[1]!.createdAt).toBe("2024-02-02T12:00:00.000Z");
  });

  test("give passkeys that still sign in to the site", async () => {
    const { WebAuthn } = await import("@rabbit-company/webauthn");
    const { signPasskey } = await import("../src/core/passkey.ts");
    const credential = await bitwardenPasskey("example.com");
    const file = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: "Example",
          login: {
            username: "octocat",
            password: null,
            fido2Credentials: [credential],
          },
        },
      ],
    });
    const passkey = JSON.parse(
      importEntries("bitwarden", file).entries[0]!.data,
    );

    const keys = await crypto.subtle.importKey(
      "pkcs8",
      Uint8Array.from(
        atob(
          credential.keyValue.replace(/-/g, "+").replace(/_/g, "/") +
            "=".repeat((4 - (credential.keyValue.length % 4)) % 4),
        ),
        (character) => character.charCodeAt(0),
      ),
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", keys);
    const coordinate = (value: string) =>
      Uint8Array.from(
        atob(
          value.replace(/-/g, "+").replace(/_/g, "/") +
            "=".repeat((4 - (value.length % 4)) % 4),
        ),
        (character) => character.charCodeAt(0),
      );
    const cose = new Uint8Array([
      0xa5,
      0x01,
      0x02,
      0x03,
      0x26,
      0x20,
      0x01,
      0x21,
      0x58,
      0x20,
      ...coordinate(jwk.x!),
      0x22,
      0x58,
      0x20,
      ...coordinate(jwk.y!),
    ]);

    const site = new WebAuthn({
      rpId: "example.com",
      rpName: "Example",
      origins: ["https://example.com"],
    });
    const { options, challenge } = site.authenticationOptions({
      allowCredentials: [{ id: passkey.credentialId }],
    });
    const assertion = await signPasskey(
      passkey,
      options,
      "https://example.com",
    );
    const result = await site.verifyAuthentication(assertion, {
      challenge,
      credential: {
        id: passkey.credentialId,
        publicKey: btoa(String.fromCharCode(...cose))
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, ""),
        signCount: 0,
      },
    });
    expect(result.credentialId).toBe(passkey.credentialId);
  });
});

describe("cards and notes from other password managers", () => {
  test("come in from Bitwarden JSON as cards and secure notes", () => {
    const file = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 3,
          name: "Personal Visa",
          notes: "Main card",
          favorite: true,
          creationDate: "2022-02-02T00:00:00.000Z",
          card: {
            cardholderName: "Ana Novak",
            brand: "Visa",
            number: "4242 4242 4242 4242",
            expMonth: "3",
            expYear: "2027",
            code: "123",
          },
        },
        { type: 4, name: "Passport", identity: {} },
      ],
    });
    const { entries } = importEntries("bitwarden", file);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      website: "Personal Visa",
      kind: "card",
      message: "Main card",
      favorite: true,
      createdAt: "2022-02-02T00:00:00.000Z",
    });
    expect(JSON.parse(entries[0]!.data)).toEqual({
      cardholder: "Ana Novak",
      number: "4242424242424242",
      expMonth: "03",
      expYear: "2027",
      cvv: "123",
      pin: "",
    });
  });

  test("survive a Passky export", () => {
    const card = emptyEntry({
      website: "Work Amex",
      kind: "card",
      data: JSON.stringify({
        cardholder: "Ana",
        number: "378282246310005",
        expMonth: "01",
        expYear: "2030",
        cvv: "1234",
        pin: "",
      }),
    });
    const note = emptyEntry({
      website: "Wi-Fi",
      kind: "note",
      data: JSON.stringify({ text: "hunter2" }),
    });
    const { entries } = importEntries(
      "passky",
      exportEntries("passky", [card, note]).content,
    );

    expect(entries.map((entry) => entry.kind)).toEqual(["card", "note"]);
    expect(entries[0]!.data).toBe(card.data);
  });
});
