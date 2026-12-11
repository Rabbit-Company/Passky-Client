/**
 * A small, strict XML reader for files other password managers export.
 * It reads elements, attributes, text and CDATA, and refuses document types,
 * so no entity can expand or reach outside the file.
 */

export class XmlError extends Error {}

export interface XmlElement {
	name: string;
	attributes: Record<string, string>;
	children: (XmlElement | string)[];
}

const MAX_DEPTH = 256;
const NAME = /[A-Za-z_][\w.:-]*/y;
const ATTRIBUTE = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const named = new Map([
	["lt", "<"],
	["gt", ">"],
	["amp", "&"],
	["quot", '"'],
	["apos", "'"],
]);

function decode(text: string): string {
	return text.replace(/&([^;&\s]{1,10});/g, (_, entity: string) => {
		const known = named.get(entity);
		if (known !== undefined) return known;
		const code = /^#x[0-9a-f]+$/i.test(entity) ? parseInt(entity.slice(2), 16) : /^#\d+$/.test(entity) ? Number(entity.slice(1)) : NaN;
		if (!Number.isInteger(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new XmlError("entity");
		return String.fromCodePoint(code);
	});
}

function text(source: string): string {
	if (/&(?![^;&\s]{1,10};)/.test(source)) throw new XmlError("ampersand");
	return decode(source);
}

export function parseXml(source: string): XmlElement {
	const input = source.startsWith("\ufeff") ? source.slice(1) : source;
	const stack: XmlElement[] = [];
	let root: XmlElement | null = null;
	let index = 0;

	const skipTo = (end: string) => {
		const at = input.indexOf(end, index);
		if (at < 0) throw new XmlError("unclosed");
		index = at + end.length;
		return at;
	};

	while (index < input.length) {
		const open = input.indexOf("<", index);
		const chunk = input.slice(index, open < 0 ? input.length : open);
		if (stack.length > 0) {
			if (chunk) stack.at(-1)!.children.push(text(chunk));
		} else if (chunk.trim()) throw new XmlError("text outside the root");
		if (open < 0) break;
		index = open;

		if (input.startsWith("<!--", index)) {
			index += 4;
			skipTo("-->");
		} else if (input.startsWith("<![CDATA[", index)) {
			if (stack.length === 0) throw new XmlError("CDATA outside the root");
			const start = index + 9;
			const end = skipTo("]]>");
			stack.at(-1)!.children.push(input.slice(start, end));
		} else if (input.startsWith("<?", index)) {
			index += 2;
			skipTo("?>");
		} else if (input.startsWith("<!", index)) {
			throw new XmlError("document types are not allowed");
		} else if (input.startsWith("</", index)) {
			NAME.lastIndex = index + 2;
			const name = NAME.exec(input)?.[0];
			const element = stack.pop();
			if (!name || !element || element.name !== name) throw new XmlError("mismatched end tag");
			index = NAME.lastIndex;
			const close = /\s*>/y;
			close.lastIndex = index;
			if (!close.test(input)) throw new XmlError("end tag");
			index = close.lastIndex;
		} else {
			NAME.lastIndex = index + 1;
			const name = NAME.exec(input)?.[0];
			if (!name) throw new XmlError("tag name");
			index = NAME.lastIndex;
			// No prototype, so an attribute called __proto__ is just an attribute.
			const element: XmlElement = { name, attributes: Object.create(null) as Record<string, string>, children: [] };
			for (;;) {
				ATTRIBUTE.lastIndex = index;
				const attribute = ATTRIBUTE.exec(input);
				if (!attribute) break;
				element.attributes[attribute[1]!] = text(attribute[2] ?? attribute[3] ?? "");
				index = ATTRIBUTE.lastIndex;
			}
			const close = /\s*(\/?)>/y;
			close.lastIndex = index;
			const end = close.exec(input);
			if (!end) throw new XmlError("start tag");
			index = close.lastIndex;

			if (stack.length > 0) stack.at(-1)!.children.push(element);
			else if (root) throw new XmlError("more than one root");
			else root = element;
			if (!end[1]) {
				if (stack.length >= MAX_DEPTH) throw new XmlError("too deep");
				stack.push(element);
			}
		}
	}

	if (!root || stack.length > 0) throw new XmlError("incomplete");
	return root;
}

/** The child elements with this name, or all of them. */
export function elements(parent: XmlElement | undefined, name?: string): XmlElement[] {
	return (parent?.children ?? []).filter((child): child is XmlElement => typeof child !== "string" && (name === undefined || child.name === name));
}

export function element(parent: XmlElement | undefined, name: string): XmlElement | undefined {
	return elements(parent, name)[0];
}

/** The text directly inside an element. */
export function textOf(node: XmlElement | undefined): string {
	return (node?.children ?? []).filter((child) => typeof child === "string").join("");
}
