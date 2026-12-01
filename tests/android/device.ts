export const PACKAGE = "com.rabbitcompany.passky";

export function adb(...args: string[]): string {
  const result = Bun.spawnSync(["adb", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return result.stdout.toString().trim();
}

export function shell(command: string): string {
  return adb("shell", command);
}

export async function sleep(milliseconds: number): Promise<void> {
  await Bun.sleep(milliseconds);
}

function screen(): string {
  shell("uiautomator dump /sdcard/ui.xml");
  return shell("cat /sdcard/ui.xml");
}

function boundsOf(xml: string, text: string): [number, number] | null {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `text="${escaped}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`,
  ).exec(xml);
  if (!match) return null;
  const [left, top, right, bottom] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  return [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
}

export async function waitForText(
  text: string,
  timeout = 20_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (boundsOf(screen(), text)) return;
    await sleep(500);
  }
  throw new Error(`The screen never showed "${text}"`);
}

export async function tapText(text: string, timeout = 20_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const point = boundsOf(screen(), text);
    if (point) {
      shell(`input tap ${point[0]} ${point[1]}`);
      return;
    }
    await sleep(500);
  }
  throw new Error(`Nothing to tap named "${text}"`);
}

export function touchFinger(finger = 1): void {
  adb("emu", "finger", "touch", String(finger));
}

export async function touchWhenAsked(finger = 1): Promise<void> {
  await waitForText("Unlock Passky", 30_000);
  await sleep(500);
  touchFinger(finger);
}

export function foreground(): string {
  return (
    /u0 ([^ /]+)/.exec(
      shell("dumpsys activity activities | grep -m1 topResumedActivity"),
    )?.[1] ?? ""
  );
}

export async function waitForForeground(
  packageName: string,
  timeout = 20_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (foreground() === packageName) return;
    await sleep(300);
  }
  throw new Error(
    `${packageName} never came to the front (now ${foreground()})`,
  );
}

export class Page {
  private constructor(
    private readonly socket: WebSocket,
    readonly port: number,
  ) {}

  static async open(
    socketName: string,
    port: number,
    urlPart = "",
  ): Promise<Page> {
    adb("forward", `tcp:${port}`, `localabstract:${socketName}`);
    const started = Date.now();
    while (Date.now() - started < 20_000) {
      try {
        const pages = (await (
          await fetch(`http://127.0.0.1:${port}/json`)
        ).json()) as {
          type: string;
          url: string;
          webSocketDebuggerUrl: string;
        }[];
        const page = pages.find(
          (candidate) =>
            candidate.type === "page" && candidate.url.includes(urlPart),
        );
        if (page) {
          const socket = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            socket.onopen = resolve;
            socket.onerror = reject;
          });
          return new Page(socket, port);
        }
      } catch {}
      await sleep(500);
    }
    throw new Error(`No debuggable page on ${socketName}`);
  }

  private next = 0;

  evaluate<T>(expression: string): Promise<T> {
    const id = (this.next += 1);
    return new Promise((resolve, reject) => {
      const listener = (event: MessageEvent) => {
        const data = JSON.parse(String(event.data));
        if (data.id !== id) return;
        this.socket.removeEventListener("message", listener);
        if (data.result?.exceptionDetails)
          reject(
            new Error(
              data.result.exceptionDetails.exception?.description ??
                "evaluation failed",
            ),
          );
        else resolve(data.result?.result?.value as T);
      };
      this.socket.addEventListener("message", listener);
      this.socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });
  }

  async waitFor(expression: string, timeout = 20_000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (
        await this.evaluate<boolean>(`Boolean(${expression})`).catch(
          () => false,
        )
      )
        return;
      await sleep(300);
    }
    throw new Error(`Page never satisfied: ${expression}`);
  }

  close(): void {
    this.socket.close();
    adb("forward", "--remove", `tcp:${this.port}`);
  }
}

export function passkyPid(): string {
  return shell(`pidof ${PACKAGE}`);
}
