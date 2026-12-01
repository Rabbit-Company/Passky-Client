import type { Platform } from "../platform/platform.ts";

export class SecretClipboard {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private copied: string | null = null;

  constructor(
    private readonly platform: Pick<Platform, "copy" | "clearClipboard"> &
      Partial<Pick<Platform, "backgroundClipboard">>,
  ) {}

  async copy(text: string, clearAfterSeconds: number): Promise<void> {
    await this.platform.copy(text);
    clearTimeout(this.timer);
    this.copied = text;
    this.timer = setTimeout(() => void this.clear(), clearAfterSeconds * 1000);
    await this.platform.backgroundClipboard
      ?.schedule(text, clearAfterSeconds)
      .catch(() => undefined);
  }

  async clear(): Promise<void> {
    clearTimeout(this.timer);
    if (this.copied === null) return;

    const expected = this.copied;
    this.copied = null;
    await this.platform.clearClipboard(expected).catch(() => undefined);
  }
}
