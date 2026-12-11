import { describe, expect, test } from "bun:test";

import { element, elements, parseXml, textOf, XmlError } from "../src/core/xml.ts";

describe("parseXml", () => {
	test("reads elements, attributes, text, entities and CDATA", () => {
		const root = parseXml(
			'\ufeff<?xml version="1.0" encoding="utf-8"?>\n<!-- export -->\n<Root a="1" b=\'x &amp; y\'><Item>Tom &lt;&amp;&gt; &quot;Jerry&apos; &#65;&#x42;</Item><Empty /><Raw><![CDATA[<b>&amp;</b>]]></Raw></Root>',
		);

		expect(root.name).toBe("Root");
		expect(root.attributes).toEqual({ a: "1", b: "x & y" });
		expect(textOf(element(root, "Item"))).toBe("Tom <&> \"Jerry' AB");
		expect(element(root, "Empty")?.children).toEqual([]);
		expect(textOf(element(root, "Raw"))).toBe("<b>&amp;</b>");
		expect(elements(root).map((child) => child.name)).toEqual(["Item", "Empty", "Raw"]);
	});

	test("keeps whitespace and new lines inside text", () => {
		expect(textOf(parseXml("<Value>  line 1\n\tline 2 </Value>"))).toBe("  line 1\n\tline 2 ");
	});

	test.each([
		["a document type", '<!DOCTYPE x [<!ENTITY e "boom">]><x>&e;</x>'],
		["an unknown entity", "<x>&nope;</x>"],
		["a bare ampersand", "<x>a & b</x>"],
		["an entity outside Unicode", "<x>&#x110000;</x>"],
		["a mismatched end tag", "<a><b></a></b>"],
		["an unclosed element", "<a><b></b>"],
		["two roots", "<a/><b/>"],
		["text outside the root", "hello<a/>"],
		["no root at all", "   "],
		["an unclosed comment", "<a><!-- </a>"],
		["an entity named after an object property", "<x>&__proto__;</x>"],
		["toString as an entity", "<x>&toString;</x>"],
	])("refuses %s", (_name, source) => {
		expect(() => parseXml(source)).toThrow(XmlError);
	});

	test("keeps an attribute called __proto__ as a plain attribute", () => {
		const { attributes } = parseXml('<x __proto__="1" constructor="2"/>');

		expect(Object.getPrototypeOf(attributes)).toBeNull();
		expect(Object.entries(attributes)).toEqual([
			["__proto__", "1"],
			["constructor", "2"],
		]);
	});

	test("refuses nesting deeper than any real export", () => {
		expect(() => parseXml("<a>".repeat(300) + "</a>".repeat(300))).toThrow(XmlError);
		expect(parseXml("<a>".repeat(200) + "</a>".repeat(200)).name).toBe("a");
	});
});
