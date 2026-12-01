import { describe, expect, test } from "bun:test";

import {
  passkeyBroker,
  validRequest,
} from "../src/extension/passkey-broker.ts";
import {
  PASSKEY_SITES_KEY,
  POPUP_PORT,
  REQUEST_PORT,
  WINDOW_PORT,
  type PasskeyAnswer,
} from "../src/extension/passkey-messages.ts";
import type { ExtensionPort } from "../src/platform/extension-api.ts";
import { fakeExtension } from "./support/extension.ts";

const page = { url: "https://github.com/login", frameId: 0, tab: { id: 7 } };
const extensionPage = {
  url: "chrome-extension://passky-id/index.html?view=passkey",
};
const getRequest = {
  kind: "get",
  options: { rpId: "github.com", challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ" },
};
const createRequest = {
  kind: "create",
  options: {
    rp: { id: "github.com", name: "GitHub" },
    user: { id: "dXNlcg", name: "octocat" },
    challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  },
};

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await Bun.sleep(0);
}

function answers(port: ExtensionPort): PasskeyAnswer[] {
  const received: PasskeyAnswer[] = [];
  port.onMessage.addListener(
    (message) => void received.push(message as PasskeyAnswer),
  );
  return received;
}

function setup(sites: string[] = ["github.com"]) {
  const fake = fakeExtension();
  fake.session.set(PASSKEY_SITES_KEY, sites);
  passkeyBroker(fake.api);

  const ask = (
    request: unknown,
    sender: ExtensionPort["sender"] = page,
    origin = "https://github.com",
  ) => {
    const port = fake.connectFrom(REQUEST_PORT, sender);
    const received = answers(port);
    port.postMessage({ request, origin });
    return { port, received };
  };

  const openWindow = async (from: ExtensionPort["sender"] = extensionPage) => {
    const [id, url] = [...fake.windows][0]!;
    const requestId = new URL(url).searchParams.get("request")!;
    const port = fake.connectFrom(WINDOW_PORT, from);
    const received: { type: string; request?: unknown; origin?: string }[] = [];
    port.onMessage.addListener(
      (message) => void received.push(message as (typeof received)[number]),
    );
    port.postMessage({ type: "hello", id: requestId });
    await settle();
    return { id, requestId, port, received };
  };

  return { fake, ask, openWindow };
}

describe("the passkey broker", () => {
  test("lets the browser handle sign-ins on sites without a Passky passkey", async () => {
    const { fake, ask } = setup(["gitlab.com"]);
    const { received } = ask(getRequest);
    await settle();

    expect(received).toEqual([{ status: "fallback" }]);
    expect(fake.windows.size).toBe(0);
  });

  test("opens one approval window and passes its answer back to the page", async () => {
    const { fake, ask, openWindow } = setup();
    const { received } = ask(getRequest);
    await settle();
    expect(fake.windows.size).toBe(1);

    const window = await openWindow();
    expect(window.received).toEqual([
      { type: "request", request: getRequest, origin: "https://github.com" },
    ]);

    const response = {
      id: "abc",
      rawId: "abc",
      type: "public-key",
      response: {},
    };
    window.port.postMessage({
      type: "answer",
      id: window.requestId,
      answer: { status: "ok", response },
    });
    await settle();

    expect(received).toEqual([{ status: "ok", response } as PasskeyAnswer]);
    expect(fake.windows.size).toBe(0);
  });

  test("always offers to save new passkeys", async () => {
    const { fake, ask } = setup([]);
    ask(createRequest);
    await settle();
    expect(fake.windows.size).toBe(1);
  });

  test("falls back when the approval window is closed", async () => {
    const { fake, ask } = setup();
    const { received } = ask(getRequest);
    await settle();

    await fake.api.windows.remove([...fake.windows.keys()][0]!);
    await settle();
    expect(received).toEqual([{ status: "fallback" }]);
  });

  test("refuses pages that lie about their origin, frames and foreign sites", async () => {
    const { fake, ask } = setup();
    const lying = ask(getRequest, page, "https://evil.example");
    const framed = ask(getRequest, { ...page, frameId: 3 });
    const foreign = ask({
      ...getRequest,
      options: { ...getRequest.options, rpId: "gitlab.com" },
    });
    const plain = ask(
      getRequest,
      { ...page, url: "http://github.com/login" },
      "http://github.com",
    );
    const broken = ask({ kind: "get", options: { challenge: 42 } });
    await settle();

    for (const attempt of [lying, framed, foreign, plain, broken])
      expect(attempt.received).toEqual([{ status: "fallback" }]);
    expect(fake.windows.size).toBe(0);
  });

  test("only listens to its own approval window", async () => {
    const { fake, ask } = setup();
    const { received } = ask(getRequest);
    await settle();

    const requestId = new URL([...fake.windows.values()][0]!).searchParams.get(
      "request",
    )!;
    const impostor = fake.connectFrom(WINDOW_PORT, {
      url: "https://github.com/login",
      frameId: 0,
      tab: { id: 7 },
    });
    expect(() =>
      impostor.postMessage({
        type: "answer",
        id: requestId,
        answer: { status: "ok", response: { forged: true } },
      }),
    ).toThrow("disconnected");
    await settle();

    expect(received).toEqual([]);
  });

  test("closes the window when the page goes away", async () => {
    const { fake, ask } = setup();
    const { port } = ask(getRequest);
    await settle();
    expect(fake.windows.size).toBe(1);

    port.disconnect();
    await settle();
    expect(fake.windows.size).toBe(0);
  });
});

describe("passkey autofill requests", () => {
  const conditional = { ...getRequest, conditional: true };
  const popup = { url: "chrome-extension://passky-id/index.html" };

  const askPopup = async (
    fake: ReturnType<typeof fakeExtension>,
    tabId: number,
    from: ExtensionPort["sender"] = popup,
  ) => {
    const port = fake.connectFrom(POPUP_PORT, from);
    const received: {
      type: string;
      waiting: { id: string; origin: string } | null;
    }[] = [];
    port.onMessage.addListener(
      (message) => void received.push(message as (typeof received)[number]),
    );
    port.postMessage({ type: "waiting", tabId });
    await settle();
    return { port, received };
  };

  test("wait for the popup without opening a window", async () => {
    const { fake, ask } = setup();
    const { received } = ask(conditional);
    await settle();
    expect(fake.windows.size).toBe(0);
    expect(received).toEqual([]);

    const shown = await askPopup(fake, 7);
    expect(shown.received[0]!.waiting).toMatchObject({
      origin: "https://github.com",
    });

    const response = {
      id: "abc",
      rawId: "abc",
      type: "public-key",
      response: {},
    };
    shown.port.postMessage({
      type: "answer",
      id: shown.received[0]!.waiting!.id,
      answer: { status: "ok", response },
    });
    await settle();
    expect(received).toEqual([{ status: "ok", response } as PasskeyAnswer]);
    expect((await askPopup(fake, 7)).received[0]!.waiting).toBeNull();
  });

  test("are not offered for other tabs, sites without passkeys or pages posing as the popup", async () => {
    const { fake, ask } = setup();
    ask(conditional);
    await settle();

    expect((await askPopup(fake, 8)).received[0]!.waiting).toBeNull();
    const impostor = fake.connectFrom(POPUP_PORT, {
      url: "chrome-extension://passky-id/index.html",
      tab: { id: 7 },
    });
    expect(() => impostor.postMessage({ type: "waiting", tabId: 7 })).toThrow(
      "disconnected",
    );

    const other = setup(["gitlab.com"]);
    const declined = other.ask(conditional);
    await settle();
    expect(declined.received).toEqual([{ status: "fallback" }]);
  });

  test("stop waiting when the page goes away and ignore keep alive pings", async () => {
    const { fake, ask } = setup();
    const { port, received } = ask(conditional);
    await settle();
    port.postMessage({ ping: true });
    await settle();
    expect(received).toEqual([]);

    port.disconnect();
    await settle();
    expect((await askPopup(fake, 7)).received[0]!.waiting).toBeNull();
  });
});

describe("passkey requests from pages", () => {
  test("must have the expected shape", () => {
    expect(validRequest(getRequest)).toBe(true);
    expect(validRequest(createRequest)).toBe(true);
    expect(
      validRequest({
        kind: "get",
        options: { challenge: "x", allowCredentials: [{ id: 1 }] },
      }),
    ).toBe(false);
    expect(
      validRequest({
        kind: "create",
        options: { challenge: "x", rp: {}, user: { id: "a" } },
      }),
    ).toBe(false);
    expect(validRequest({ kind: "delete", options: { challenge: "x" } })).toBe(
      false,
    );
    expect(validRequest(null)).toBe(false);
  });
});

describe("pages asking again and again", () => {
  test("keep one approval window per tab and let the earlier request fall back", async () => {
    const { fake, ask } = setup([]);
    const asked = Array.from({ length: 20 }, () => ask(createRequest));
    await settle();

    expect(fake.windows.size).toBe(1);
    expect(
      asked
        .slice(0, -1)
        .every(
          ({ received }) =>
            received.length === 1 && received[0]!.status === "fallback",
        ),
    ).toBe(true);
    expect(asked.at(-1)!.received).toEqual([]);
  });

  test("do not close the window of another tab", async () => {
    const { fake, ask } = setup([]);
    const first = ask(createRequest);
    ask(createRequest, { ...page, tab: { id: 8 } });
    await settle();

    expect(fake.windows.size).toBe(2);
    expect(first.received).toEqual([]);
  });

  test("cannot use a shared hosting suffix as the site", async () => {
    const { fake, ask } = setup(["github.io"]);
    const create = ask(
      {
        ...createRequest,
        options: {
          ...createRequest.options,
          rp: { id: "github.io", name: "All of GitHub Pages" },
        },
      },
      { ...page, url: "https://alice.github.io/" },
      "https://alice.github.io",
    );
    const get = ask(
      { ...getRequest, options: { ...getRequest.options, rpId: "github.io" } },
      { ...page, url: "https://mallory.github.io/", tab: { id: 9 } },
      "https://mallory.github.io",
    );
    await settle();

    expect(create.received).toEqual([{ status: "fallback" }]);
    expect(get.received).toEqual([{ status: "fallback" }]);
    expect(fake.windows.size).toBe(0);
  });
});
