export type Child = Node | string | number | false | null | undefined | Child[];

type EventHandlers = {
  [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void;
};

export interface Props {
  class?: string;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  dataset?: Record<string, string>;
  on?: EventHandlers;
  [property: string]: unknown;
}

const forbiddenProperties = new Set([
  "innerHTML",
  "outerHTML",
  "innerText",
  "outerText",
  "srcdoc",
  "insertAdjacentHTML",
]);
const urlAttributes = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "xlink:href",
  "poster",
  "data",
]);
const safeUrl =
  /^(?:https?:|mailto:|blob:|data:image\/(?:png|jpeg|webp|gif);base64,|[^:]*$)/i;

export function isSafeUrl(value: string): boolean {
  return safeUrl.test(value.trim());
}

function setAttribute(
  element: Element,
  name: string,
  value: string | number | boolean | null | undefined,
): void {
  const attribute = name.toLowerCase();

  if (attribute.startsWith("on"))
    throw new Error(`Event attributes are not allowed: ${name}`);
  if (value === false || value === null || value === undefined)
    return element.removeAttribute(name);

  const text = value === true ? "" : String(value);
  if (urlAttributes.has(attribute) && !isSafeUrl(text))
    throw new Error(`Unsafe URL in ${name}`);

  element.setAttribute(name, text);
}

export function append(parent: Node, ...children: Child[]): void {
  for (const child of children) {
    if (child === false || child === null || child === undefined) continue;
    if (Array.isArray(child)) append(parent, ...child);
    else
      parent.appendChild(
        child instanceof Node ? child : document.createTextNode(String(child)),
      );
  }
}

export function apply<T extends Element>(element: T, props: Props = {}): T {
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;

    if (key === "class") element.setAttribute("class", String(value));
    else if (key === "attrs")
      for (const [name, attribute] of Object.entries(
        value as NonNullable<Props["attrs"]>,
      ))
        setAttribute(element, name, attribute);
    else if (key === "dataset")
      Object.assign((element as unknown as HTMLElement).dataset, value);
    else if (key === "on")
      for (const [event, handler] of Object.entries(value as EventHandlers))
        element.addEventListener(event, handler as EventListener);
    else if (forbiddenProperties.has(key) || key.startsWith("on"))
      throw new Error(`Property is not allowed: ${key}`);
    else if (urlAttributes.has(key.toLowerCase()))
      setAttribute(element, key, value as string);
    else (element as unknown as Record<string, unknown>)[key] = value;
  }

  return element;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = apply(document.createElement(tag), props);
  append(element, ...children);

  return element;
}

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: SVGElement[]
): SVGElementTagNameMap[K] {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs))
    setAttribute(element, name, value);
  element.append(...children);

  return element;
}

export function replace(parent: Element, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, ...children);
}

export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}
