import { describe, expect, test } from "bun:test";

import {
  cardBrand,
  cardData,
  cardExpired,
  expiryLabel,
  formatCardNumber,
  lastFour,
  luhnValid,
  noteData,
  readCard,
  readNote,
} from "../src/core/cards.ts";

describe("payment cards", () => {
  test("recognise the brand from the number", () => {
    expect(cardBrand("4242 4242 4242 4242")).toBe("visa");
    expect(cardBrand("5555555555554444")).toBe("mastercard");
    expect(cardBrand("2223003122003222")).toBe("mastercard");
    expect(cardBrand("378282246310005")).toBe("amex");
    expect(cardBrand("6011111111111117")).toBe("discover");
    expect(cardBrand("3056930009020004")).toBe("diners");
    expect(cardBrand("3566002020360505")).toBe("jcb");
    expect(cardBrand("6200000000000005")).toBe("unionpay");
    expect(cardBrand("1234")).toBe("unknown");
  });

  test("check numbers with the Luhn rule", () => {
    expect(luhnValid("4242 4242 4242 4242")).toBe(true);
    expect(luhnValid("378282246310005")).toBe(true);
    expect(luhnValid("4242 4242 4242 4241")).toBe(false);
    expect(luhnValid("42424")).toBe(false);
    expect(luhnValid("abcd efgh ijkl mnop")).toBe(false);
  });

  test("format and shorten numbers", () => {
    expect(formatCardNumber("4242424242424242")).toBe("4242 4242 4242 4242");
    expect(formatCardNumber("378282246310005")).toBe("3782 822463 10005");
    expect(lastFour("4242-4242-4242-1234")).toBe("1234");
  });

  test("show the expiry and notice expired cards", () => {
    const now = new Date("2026-11-30T12:00:00Z");
    expect(expiryLabel({ expMonth: "3", expYear: "27" })).toBe("03/27");
    expect(cardExpired({ expMonth: "10", expYear: "2026" }, now)).toBe(true);
    expect(cardExpired({ expMonth: "11", expYear: "2026" }, now)).toBe(false);
    expect(cardExpired({ expMonth: "", expYear: "" }, now)).toBe(false);
  });

  test("store clean values and read damaged data safely", () => {
    const stored = cardData({
      cardholder: " Ana Novak ",
      number: "4242 4242 4242 4242",
      expMonth: "3",
      expYear: "27",
      cvv: " 123 ",
      pin: "",
    });
    expect(readCard(stored)).toEqual({
      cardholder: "Ana Novak",
      number: "4242424242424242",
      expMonth: "03",
      expYear: "2027",
      cvv: "123",
      pin: "",
    });
    expect(readCard("not json")).toEqual({
      cardholder: "",
      number: "",
      expMonth: "",
      expYear: "",
      cvv: "",
      pin: "",
    });
  });
});

describe("secure notes", () => {
  test("keep their text", () => {
    expect(readNote(noteData("Wi-Fi: hunter2\nAlarm: 1234"))).toBe(
      "Wi-Fi: hunter2\nAlarm: 1234",
    );
    expect(readNote("broken")).toBe("");
  });
});
