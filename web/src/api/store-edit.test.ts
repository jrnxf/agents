import { describe, expect, test } from "bun:test"

import {
  itemIssue,
  keyIssue,
  listItemsMax,
  opensAsList,
  parseDraft,
  rawMeta,
  listMeta,
  sizeIssue,
  valueBytes,
} from "./store-edit"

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

describe("opensAsList", () => {
  test("a short list of strings opens as a list", () => {
    expect(opensAsList(feeds)).toBe(true)
    expect(opensAsList([])).toBe(true)
    expect(opensAsList(Array(listItemsMax).fill("x"))).toBe(true)
  })

  test("a long list, a mixed list and other values open as raw JSON", () => {
    expect(opensAsList(Array(listItemsMax + 1).fill("x"))).toBe(false)
    expect(opensAsList(["a", 1])).toBe(false)
    expect(opensAsList("a")).toBe(false)
    expect(opensAsList({ a: 1 })).toBe(false)
  })
})

describe("parseDraft", () => {
  test("valid text gives its value", () => {
    expect(parseDraft('[\n  "a"\n]')).toEqual({ ok: true, value: ["a"] })
    expect(parseDraft("null")).toEqual({ ok: true, value: null })
  })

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
    expect(rawMeta(result)).toEqual({
      text: "Not valid JSON. Line 4, column 3: a comma is missing before this item.",
      error: true,
    })
  })

  test("other errors have their own words", () => {
    const cause = (text: string) => {
      const result = parseDraft(text)
      return result.ok ? null : result.cause
    }
    expect(cause("")).toBe("a value is missing")
    expect(cause("[1,]")).toBe("a value is missing")
    expect(cause('{"a" 1}')).toBe("a colon is missing after the field name")
    expect(cause("{a: 1}")).toBe("a field name in double quotes is missing")
    expect(cause("[1")).toBe("a ] is missing at the end of the list")
    expect(cause('{"a": 1')).toBe("a } is missing at the end of the object")
    expect(cause("1 2")).toBe("the text goes on after the value")
    expect(cause('"abc')).toBe("a string has no closing quote")
    expect(cause("// note\n1")).toBe("JSON has no comments")
    expect(cause("[1, // x\n2]")).toBe("JSON has no comments")
    expect(cause("[1, x]")).toBe("this is not a JSON value")
  })

  test("the first error wins over a later comment", () => {
    const result = parseDraft('{"a": 1 "b": 2}\n// x')
    expect(result).toMatchObject({ ok: false, line: 1, column: 9 })
    expect(result.ok ? null : result.cause).toBe(
      "a comma is missing before this item"
    )
  })
})

describe("the meta line", () => {
  test("a list counts its items and its size", () => {
    expect(listMeta(feeds)).toEqual({
      text: "4 items, 192 B. The limit is 66 kB.",
      error: false,
    })
    expect(listMeta(["https://bun.com/rss.xml"]).text).toBe(
      "1 item, 27 B. The limit is 66 kB."
    )
  })

  test("raw JSON names the kind of the value", () => {
    const meta = (value: unknown) =>
      rawMeta({ ok: true, value: value as never }).text
    expect(meta(feeds)).toBe(
      "Valid JSON. A list of 4 strings, 192 B. The limit is 66 kB."
    )
    expect(meta(Array(500).fill("x".repeat(29)))).toBe(
      "Valid JSON. A list of 500 strings, 16 kB. The limit is 66 kB."
    )
    expect(meta(["a", 1])).toBe(
      "Valid JSON. A list of 2 items, 7 B. The limit is 66 kB."
    )
    expect(meta({ a: 1 })).toBe(
      "Valid JSON. An object with 1 field, 7 B. The limit is 66 kB."
    )
    expect(meta("x")).toBe("Valid JSON. A string, 3 B. The limit is 66 kB.")
    expect(meta(7)).toBe("Valid JSON. A number, 1 B. The limit is 66 kB.")
    expect(meta(true)).toBe("Valid JSON. A boolean, 4 B. The limit is 66 kB.")
    expect(meta(null)).toBe("Valid JSON. Null, 4 B. The limit is 66 kB.")
  })

  test("a value over the limit says how much to remove", () => {
    const big = "x".repeat(71_202)
    expect(sizeIssue(big)).toBe(
      "The value is 71,204 bytes. The limit is 65,536 bytes. Remove 5,668 bytes."
    )
    expect(sizeIssue("x")).toBeNull()
    expect(rawMeta({ ok: true, value: big })).toEqual({
      text: "The value is 71,204 bytes. The limit is 65,536 bytes. Remove 5,668 bytes.",
      error: true,
    })
    expect(listMeta([big]).error).toBe(true)
  })
})

describe("itemIssue", () => {
  const message = "This item is not a URL. Start it with https:// or http://."

  test("an http or https URL passes, and an empty item waits", () => {
    expect(itemIssue("https://bun.com/rss.xml", feeds)).toBeNull()
    expect(itemIssue("http://example.com", [])).toBeNull()
    expect(itemIssue("", feeds)).toBeNull()
  })

  test("an item that looks like a URL needs a scheme", () => {
    expect(itemIssue("bun.com/rss.xml", [])).toBe(message)
    expect(itemIssue("www.example.com", [])).toBe(message)
    expect(itemIssue("ftp://example.com/feed", [])).toBe(message)
    expect(itemIssue("https://", [])).toBe(message)
  })

  test("in a list of URLs, every item must be a URL", () => {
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
      "The key is longer than 200 characters."
    )
    expect(keyIssue("feeds", ["feeds"])).toBe(
      "The store has this key. Open its row to change it."
    )
  })
})
