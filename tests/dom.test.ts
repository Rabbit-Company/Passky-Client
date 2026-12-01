import { describe, expect, test } from "bun:test";

import {
  append,
  apply,
  cx,
  h,
  isSafeUrl,
  replace,
  svg,
} from "../src/ui/dom.ts";
import { icon } from "../src/ui/icons.ts";

const payloads = [
  "<img src=x onerror=alert(1)>",
  "x'onerror='alert(1)'",
  '"><script>alert(1)</script>',
  "<svg onload=alert(1)>",
  "javascript:alert(1)",
  "{{constructor.constructor('alert(1)')()}}",
];

describe("h", () => {
  test.each(payloads)("renders %p as text", (payload) => {
    const element = h(
      "div",
      { class: "row", title: payload },
      payload,
      h("span", {}, payload),
    );

    expect(element.textContent).toBe(payload + payload);
    expect(element.querySelector("img, script, svg")).toBeNull();
    expect(element.children).toHaveLength(1);
    expect(element.title).toBe(payload);
  });

  test("sets properties, attributes, data and listeners", () => {
    let clicks = 0;
    const input = h("input", {
      type: "password",
      value: "secret",
      attrs: {
        "aria-label": "Password",
        autocomplete: "off",
        required: true,
        hidden: false,
      },
      dataset: { id: "4" },
      on: { click: () => (clicks += 1) },
    });

    input.click();

    expect(input.type).toBe("password");
    expect(input.value).toBe("secret");
    expect(input.getAttribute("aria-label")).toBe("Password");
    expect(input.hasAttribute("required")).toBe(true);
    expect(input.hasAttribute("hidden")).toBe(false);
    expect(input.dataset.id).toBe("4");
    expect(clicks).toBe(1);
  });

  test("flattens children and skips empty ones", () => {
    const list = h(
      "ul",
      {},
      [h("li", {}, "a"), [h("li", {}, "b"), false, null, undefined]],
      3,
    );

    expect(list.textContent).toBe("ab3");
    expect(list.childNodes).toHaveLength(3);
  });

  test.each(["innerHTML", "outerHTML", "srcdoc", "onclick", "onerror"])(
    "refuses the %s property",
    (property) => {
      expect(() =>
        h("div", { [property]: "<img src=x onerror=alert(1)>" }),
      ).toThrow("not allowed");
    },
  );

  test.each(["onclick", "OnError", "onload"])(
    "refuses the %s attribute",
    (attribute) => {
      expect(() => h("div", { attrs: { [attribute]: "alert(1)" } })).toThrow(
        "not allowed",
      );
    },
  );

  test.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "vbscript:x",
    "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml;base64,AAAA",
  ])("refuses the link %p", (url) => {
    expect(() => h("a", { href: url })).toThrow("Unsafe URL");
    expect(() => h("img", { attrs: { src: url } })).toThrow("Unsafe URL");
  });

  test.each([
    "https://passky.org",
    "http://localhost:8080",
    "mailto:info@passky.org",
    "/settings",
    "#vault",
    "data:image/png;base64,iVBORw0KGgo=",
  ])("allows the link %p", (url) => {
    expect(isSafeUrl(url)).toBe(true);
    expect(h("a", { href: url }).getAttribute("href")).toBe(url);
  });
});

describe("helpers", () => {
  test("replace swaps all children", () => {
    const parent = h("div", {}, "old", h("b", {}, "old"));
    replace(parent, "new");

    expect(parent.textContent).toBe("new");
    expect(parent.childNodes).toHaveLength(1);
  });

  test("append and apply work on existing elements", () => {
    const parent = apply(document.createElement("section"), { class: "box" });
    append(parent, "a", h("i", {}, "b"));

    expect(parent.className).toBe("box");
    expect(parent.textContent).toBe("ab");
  });

  test("cx joins only real class names", () => {
    expect(cx("a", false, null, undefined, "", "b")).toBe("a b");
  });

  test("svg refuses event attributes", () => {
    expect(() => svg("svg", { onload: "alert(1)" })).toThrow("not allowed");
  });

  test("icons are built from path data", () => {
    const key = icon("key", "size-6");

    expect(key.tagName.toLowerCase()).toBe("svg");
    expect(key.getAttribute("class")).toBe("size-6");
    expect(key.querySelectorAll("path").length).toBeGreaterThan(0);
    expect(key.getAttribute("aria-hidden")).toBe("true");
  });
});
