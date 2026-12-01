const activityEvents = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

export class IdleTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly reset = () => this.start();

  constructor(
    private minutes: number,
    private readonly onIdle: () => void,
    private readonly target: Pick<
      EventTarget,
      "addEventListener" | "removeEventListener"
    > = window,
  ) {
    for (const event of activityEvents)
      this.target.addEventListener(event, this.reset, {
        passive: true,
      } as AddEventListenerOptions);
    this.start();
  }

  setMinutes(minutes: number): void {
    this.minutes = minutes;
    this.start();
  }

  stop(): void {
    clearTimeout(this.timer);
    for (const event of activityEvents)
      this.target.removeEventListener(event, this.reset);
  }

  private start(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.onIdle, this.minutes * 60_000);
  }
}
