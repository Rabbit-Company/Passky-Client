import { describe, expect, test } from "bun:test";

import { scrollRow } from "../../src/ui/components/scroll-row.ts";

function row(scrollWidth: number, clientWidth: number): HTMLElement {
  const element = document.createElement("div");
  Object.defineProperty(element, "scrollWidth", { value: scrollWidth });
  Object.defineProperty(element, "clientWidth", { value: clientWidth });
  return element;
}

describe("a sideways scrolling row", () => {
  test("fades only the edges that hide more content", () => {
    const element = row(600, 400);
    const update = scrollRow(element);

    update();
    expect(element.hasAttribute("data-fade-start")).toBe(false);
    expect(element.hasAttribute("data-fade-end")).toBe(true);

    element.scrollLeft = 100;
    update();
    expect(element.hasAttribute("data-fade-start")).toBe(true);
    expect(element.hasAttribute("data-fade-end")).toBe(true);

    element.scrollLeft = 200;
    update();
    expect(element.hasAttribute("data-fade-start")).toBe(true);
    expect(element.hasAttribute("data-fade-end")).toBe(false);
  });

  test("does not fade when everything fits", () => {
    const element = row(400, 400);
    scrollRow(element)();

    expect(element.hasAttribute("data-fade-start")).toBe(false);
    expect(element.hasAttribute("data-fade-end")).toBe(false);
  });

  test("turns a normal mouse wheel into sideways scrolling only when it overflows", () => {
    const overflowing = row(600, 400);
    scrollRow(overflowing);
    const wheel = new WheelEvent("wheel", { deltaY: 80, cancelable: true });
    overflowing.dispatchEvent(wheel);
    expect(overflowing.scrollLeft).toBe(80);
    expect(wheel.defaultPrevented).toBe(true);

    const fitting = row(400, 400);
    scrollRow(fitting);
    const passing = new WheelEvent("wheel", { deltaY: 80, cancelable: true });
    fitting.dispatchEvent(passing);
    expect(passing.defaultPrevented).toBe(false);
  });
});
