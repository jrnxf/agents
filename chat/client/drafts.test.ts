import { expect, test } from "bun:test"

import { draftStore } from "./drafts"
import { memoryStorage } from "./threads"

// The risk (decision 0013, the test list of the phone): the owner types half
// a message, goes back to the list, opens another thread and comes back, or
// the phone drops the page in the background. The draft must still be there.
test("the draft stays after the owner opens another thread", () => {
  const storage = memoryStorage()
  const drafts = draftStore(storage)
  drafts.write("thread-a", { text: "Check the date header at" })
  drafts.write("thread-b", { text: "Merge it" })
  expect(drafts.read("thread-a").text).toBe("Check the date header at")
  expect(drafts.read("thread-b").text).toBe("Merge it")

  // The page loads again, as after the phone dropped it.
  const later = draftStore(storage)
  expect(later.read("thread-a").text).toBe("Check the date header at")

  // A sent message empties the field, and the draft goes.
  later.write("thread-a", { text: "" })
  expect(draftStore(storage).read("thread-a").text).toBe("")
  expect(draftStore(storage).read("thread-b").text).toBe("Merge it")
})

// The risk: two tabs of the app. A draft that one tab sent must not come
// back when the other tab writes its own draft.
test("a sent draft stays gone when another tab writes", () => {
  const storage = memoryStorage()
  const first = draftStore(storage)
  const second = draftStore(storage)
  first.write("thread-a", { text: "Check the date header at" })
  second.write("thread-b", { text: "Merge it" })
  first.write("thread-a", { text: "" })
  second.write("thread-b", { text: "Merge it now" })
  expect(second.read("thread-a").text).toBe("")
  expect(draftStore(storage).read("thread-a").text).toBe("")
  expect(draftStore(storage).read("thread-b").text).toBe("Merge it now")
})
