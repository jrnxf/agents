import { describe, expect, test } from "bun:test"

import {
  draftValue,
  itemIssue,
  keyIssue,
  parseDraft,
  sizeIssue,
  sizeLine,
  valueBytes,
  type DraftInput,
} from "./store-edit"

const draft: DraftInput = {
  type: null,
  str: "",
  num: "",
  bool: true,
  items: [""],
  fields: [{ name: "", value: "" }],
  json: false,
  text: "",
}

const feeds = [
  "https://bun.com/rss.xml",
  "https://github.com/anthropics/claude-code/releases.atom",
  "https://developers.cloudflare.com/changelog/rss/workers.xml",
  "https://simonwillison.net/atom/everything/",
]

describe("valueBytes", () => {
  test("counts compact JSON in UTF-8 bytes, as the service does", () => {
    expect(valueBytes(feeds)).toBe(192)
    expect(valueBytes(["https://bun.com/rss.xml"])).toBe(27)
    expect(valueBytes("é")).toBe(4)
  })
})

describe("parseDraft", () => {
  test("a missing comma names its line, its column and the cause", () => {
    const text = [
      "[",
      '  "https://bun.com/rss.xml",',
      '  "https://simonwillison.net/atom/everything/"',
      '  "https://tanstack.com/blog/rss.xml"',
      "]",
    ].join("\n")
    const result = parseDraft(text)
    expect(result).toMatchObject({ ok: false, line: 4, column: 3 })
    expect(result.ok === false && text[result.offset]).toBe('"')
    expect(draftValue({ ...draft, type: "array", json: true, text })).toEqual({
      ok: false,
      issue:
        "Not valid JSON. Line 4, column 3: a comma is missing before this item.",
    })
    // Valid text gives its value.
    expect(parseDraft('[\n  "a"\n]')).toEqual({ ok: true, value: ["a"] })
    expect(parseDraft("null")).toEqual({ ok: true, value: null })
    // The first error wins over a later comment.
    const first = parseDraft('{"a": 1 "b": 2}\n// x')
    expect(first).toMatchObject({ ok: false, line: 1, column: 9 })
    expect(first.ok ? null : first.cause).toBe(
      "a comma is missing before this item",
    )
  })

  test("each class of error has its own cause", () => {
    // The same class gives the same cause. A different class gives another.
    const classes: Record<string, string[]> = {
      "no value": ["", "[1,]"],
      "no colon": ['{"a" 1}'],
      "no field name": ["{a: 1}"],
      "open list": ["[1"],
      "open object": ['{"a": 1'],
      "text after value": ["1 2"],
      "open string": ['"abc'],
      comment: ["// note\n1", "[1, // x\n2]"],
      "not a value": ["[1, x]"],
    }
    const causes = new Map<string, string>()
    for (const [name, texts] of Object.entries(classes)) {
      for (const text of texts) {
        const result = parseDraft(text)
        expect(result.ok).toBe(false)
        if (result.ok) continue
        expect(result.cause).not.toBe("")
        const seen = causes.get(name)
        if (seen !== undefined) expect(result.cause).toBe(seen)
        else causes.set(name, result.cause)
      }
    }
    expect(new Set(causes.values()).size).toBe(Object.keys(classes).length)
  })
})

describe("draftValue", () => {
  test("a number takes digits, a sign, a point and an exponent only", () => {
    const number = (num: string) =>
      draftValue({ ...draft, type: "number", num })
    expect(number(" -1.5e3 ")).toEqual({ ok: true, value: -1500 })
    expect(number(".5")).toEqual({ ok: true, value: 0.5 })
    expect(number("")).toMatchObject({ ok: false, issue: "Enter a number." })
    // Number() takes these, but they are not JSON numbers.
    for (const text of ["0x10", "Infinity", "1e999", "1,000", "+1"]) {
      expect(number(text).ok).toBe(false)
    }
  })

  test("an object needs a name for each field, used once", () => {
    const object = (fields: DraftInput["fields"]) =>
      draftValue({ ...draft, type: "object", fields })
    expect(
      object([
        { name: "a", value: "1" },
        { name: "", value: "" },
      ]),
    ).toEqual({ ok: true, value: { a: "1" } })
    expect(object([{ name: "", value: "x" }])).toMatchObject({ ok: false })
    expect(
      object([
        { name: "a", value: "1" },
        { name: "a", value: "2" },
      ]),
    ).toEqual({ ok: false, issue: "Two fields have the name a." })
  })

  test("JSON of the wrong type, no type and empty items", () => {
    expect(
      draftValue({ ...draft, type: "object", json: true, text: "[1]" }),
    ).toEqual({ ok: false, issue: "This JSON is not an object." })
    expect(draftValue(draft).ok).toBe(false)
    expect(
      draftValue({ ...draft, type: "array", items: ["a", "", "b"] }),
    ).toEqual({ ok: true, value: ["a", "b"] })
  })
})

describe("sizeLine", () => {
  test("shows near the limit only, and over the limit says how much to remove", () => {
    const big = "x".repeat(71_202)
    const issue = sizeIssue(big) ?? ""
    expect(issue).toContain("71,204")
    expect(issue).toContain("65,536")
    expect(issue).toContain("5,668")
    expect(sizeIssue("x")).toBeNull()
    expect(sizeLine(big)).toEqual({ text: issue, error: true })
    expect(sizeLine(feeds)).toBeNull()
    expect(sizeLine("x".repeat(60_000))).toMatchObject({ error: false })
  })
})

describe("itemIssue", () => {
  const message = "This item is not a URL. Start it with https:// or http://."

  test("an http or https URL passes, and an empty item waits", () => {
    expect(itemIssue("https://bun.com/rss.xml", feeds)).toBeNull()
    expect(itemIssue("http://example.com", [])).toBeNull()
    expect(itemIssue("", feeds)).toBeNull()
    // An item that looks like a URL needs a scheme.
    expect(itemIssue("bun.com/rss.xml", [])).toBe(message)
    expect(itemIssue("www.example.com", [])).toBe(message)
    expect(itemIssue("ftp://example.com/feed", [])).toBe(message)
    expect(itemIssue("https://", [])).toBe(message)
    // In a list of URLs, every item must be a URL.
    expect(itemIssue("not a feed", feeds)).toBe(message)
  })

  test("a list of plain words has no URL check", () => {
    expect(itemIssue("evt_9f31c2", ["evt_1", "evt_2"])).toBeNull()
    // A colon, a dot or a file name alone does not make a URL.
    for (const plain of ["note: check later", "id:42", "notes.txt", "1.2.3"]) {
      expect(itemIssue(plain, [plain])).toBeNull()
    }
  })
})

describe("keyIssue", () => {
  test("a key has 1 to 200 characters and is new", () => {
    expect(keyIssue("feeds", [])).toBeNull()
    expect(keyIssue("", [])).toBe("Give the key a name.")
    expect(keyIssue("k".repeat(201), [])).toBe(
      "The key is longer than 200 characters.",
    )
    expect(keyIssue("feeds", ["feeds"])).toBe(
      "The store has this key. Open its row to change it.",
    )
  })
})
