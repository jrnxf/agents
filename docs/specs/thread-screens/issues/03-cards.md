# The approval card and the question card

Wave 2. Spec: [the screens of a thread](../spec.md), sections 5.4 and 5.14.

## What

1. The approval card at the end of the conversation: "Wants to run" with the tool name, the question, the effect, the fields, and for a `pr.open` card the pull request and the size of the changes. Build on `web/src/components/chat/approval-card.tsx`.
2. The answers: "Approve" and "Deny" with no `options`, else one button for each option in the order of the list. A note field opens from the card.
3. A click sends `approval.answer`. The buttons show as pending until `approval.update` comes. Then the card becomes a system line: "You approved `pr.open`. It runs now." or "You denied this step. The run ended." A `cancelled` update gives "The turn ended before you answered."
4. The question card as a part that takes props: "Question", the question, one button for each choice, and a text field for an answer of the owner's own. No stream fills it until the drivers spec adds the event (section 5.14).
5. A view model in `chat/client/` that gives the open card of a thread. Issue 04 and issue 09 read it.

## Why

A card is the most common reason the owner opens a thread. It answers in place, so the owner does not lose the place in the conversation.

## Acceptance check

- An approval of the fake source shows its card. A click sends `approval.answer`, and the card becomes a line only after `approval.update`.
- An approval with options shows one button for each option.
- The question card renders from props with three choices and the text field.
- `bun preflight` passes.

## Tests

1. "an approval answered on the phone stays open on the Mac" (a browser test: answer in place, the card becomes a line; score it in the pull request)
2. "a cancelled approval keeps its buttons" (a unit test of the open card view model)

## Dependencies

Issue 01.
