# Tests

A test is code that the next person must read, run and keep green. Each one must pay for that. This file is the bar.

## The question

Before you add a test, write down the bug it catches. Use one sentence, in the words of a user or the owner: "a run that is killed during a write sends the mail two times". If you cannot write that sentence, do not add the test.

## A test earns its place when all five hold

1. **It guards a behavior that someone relies on.** A plausible bug in the product makes it fail. The bug is one that no other test catches.
2. **It asserts an outcome.** Assert rows in the database, an HTTP status or body, the events of a run, or what a user sees and can do. Do not assert a class name, a computed style, a pixel size, the text of a message that no caller reads, the call count of an internal helper, or the shape of a private object.
3. **It sits at the lowest level that can prove it.** Use a pure unit test before an integration test, and an integration test before a browser test. Prove one rule in one place.
4. **It can fail.** It does not compare a constant with itself, read back the input it passed in, test the type system, test a fake or a test helper, or loop over an empty list.
5. **It is deterministic.** It waits for a state, not for a time. A test that fails some of the time is a defect (spec section 13).

## Browser tests have a higher bar

A Playwright test is slow, and the browser adds timing. Add one only for:

- A critical flow from end to end: a trigger starts a run, the run streams, a control acts on it (cancel, steer, approve or deny, retry), the run survives a reload or a restart, the phone approval.
- A rule that only a browser can check, on every screen at one time: the axe scan, the keyboard walk and the no-blue rule (criteria 24 and 25).

Do not add a browser test for:

- A label, a button or an empty state that shows.
- Copy text.
- A layout, a position or a size.
- What a native `<button>`, `<input>` or `<textarea>` does by itself.
- A pure view model. Test it in `web/src/api/*.test.ts`.
- One flow that runs again for each theme and width when the flow has no theme or width logic.

## What to test instead of the screen

- A view model that turns API data into what a screen shows: a unit test, for each branch that has real logic (time zones, folding, failure classes, budget states).
- A formatter: one table test, with the edge cases only (zero, a unit boundary, a negative value). Not one test for each input.

## Copy

Copy is not a contract. Assert copy only when it is a contract: a sentence the spec fixes ("started late at 07:04", criterion 3), a mail subject, or a web push payload.

## A bug fix

A bug fix starts with a test that shows the bug as a user sees it (spec section 13). That test is the exception to the browser bar: keep it when the bug lived in the browser.

## A review checks

- The pull request names the bug for each new test.
- No new test breaks a rule above.
- A deleted test does not remove the only line of coverage of a product line. Compare `bun test --coverage` before and after.
