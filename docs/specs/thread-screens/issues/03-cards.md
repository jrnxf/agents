# The approval card and the question card

Status: built in PR 462.

Issue 11 added live questions. Claude receives a note on a denial only.

Wave 2. Spec: [the screens of a thread](../spec.md), sections 5.4 and 5.14.

## What

1. The approval card at the end of the conversation: "Wants to run" with the tool name, the question, the effect, the fields, and for a `pr.open` card the pull request and the size of the changes. Each part shows only when the event fills it. A runner approval of a Claude tool fills only the question and the effect, and the effect can be empty. Build on `web/src/components/chat/approval-card.tsx`.
2. The answers: "Approve" and "Deny" with no `options`, else one button for each option in the order of the list. A note field opens from the card, and the note goes in the `note` of `approval.answer`. The Claude driver gives the note of a deny to the agent, and the note of an approve to no agent yet (spec section 5.4).
3. A click sends `approval.answer`. The buttons show as pending until `approval.update` comes. Then the card becomes a system line: "You approved `pr.open`. It runs now." or "You denied this step." A deny does not end the turn. A `cancelled` update gives "The turn ended before you answered." A `not_used` update gives "You approved `pr.open`. The agent did not use it."
4. The question card as a part that takes props: "Question", the question, one button for each choice, and a text field for an answer of the owner's own. No stream fills it until the drivers spec adds the event (section 5.14). Issue 11 replaces it with the card on the `question` event.
5. The card reads the open card view model of issue 04. Do not add a second one.

## Why

A card is the most common reason the owner opens a thread. It answers in place, so the owner does not lose the place in the conversation.

## Acceptance check

- An approval of the fake source shows its card. A click sends `approval.answer`, and the card becomes a line only after `approval.update`.
- An approval with options shows one button for each option.
- An approval with an empty effect and no fields shows no empty rows.
- The question card renders from props with three choices and the text field.
- `bun preflight` passes.

## Tests

1. "an answered approval card stays open" (a browser test: answer in place, the card becomes a line. Score it in the pull request)

The unit test of the open card view model is in issue 04.

## Dependencies

Issues 01 and 04. Issue 01 adds the command path of the fake source with its receipts, which `approval.answer` uses.
