# The question card

Status: built in PR 475.

PRs 469 and 470 added the protocol and Claude support. Other drivers still need to send questions.

Later wave. Spec: [the screens of a thread](../spec.md), sections 5.4 and 5.14.

## What

1. The `question` event opens the question card in place of the composer. The open card view model (`openCardOf`) reads the event, so the owner label and the thread state agree with the card. The composer keeps its draft and takes focus again when the question closes.
2. One row for each option, with its number, label and description, and a last row "Something else…" for an answer of the owner's own. A `multiSelect` question shows checkboxes. The number keys pick. Esc and "Skip and write a message" send the skip.
3. More than one question: one tab for each question and a Review tab. A pick of one choice moves to the next tab. The arrows, Back, Next and Enter move between tabs. "Send answers" sends one reply for each question.
4. A send is `question.answer`. The card shows as pending until `question.update` comes, and a refusal shows under the card.
5. A closed question leaves its mark in its turn: the answered card ("You answered", each question and its answer, and the description of a single pick), "You skipped the question: <question>", or "The turn ended before you answered."
6. The fake source fills the card: one thread with one question of one choice (after an earlier answered question), one thread with a `multiSelect` question, and one thread with three questions. It answers `question.answer` as the runner does, with the same refusals.

## Why

The agent asks the owner when it cannot choose by itself. A card that takes the place of the composer makes the question the one thing to do, as Claude Code does in the terminal, and the skip keeps the owner free to send a message instead.

## Acceptance check

- Each of the three question threads of the fake source opens its card in place of the composer.
- A number key picks an option. Esc skips, and the composer comes back with focus and the skip line.
- On the three-question thread, the arrows move between the tabs, and "Send answers" leaves "You answered 3 questions" in the turn.
- `bun preflight` passes.

## Tests

1. "a waiting question opens the card in place of the composer"
2. "an answered question leaves its answers, not an open card"
3. "a skipped question leaves the skip line, not an answer"
4. "a question that its turn cancelled shows as unanswered"
5. "the answer of a card with many questions holds one reply for each"

All five are unit tests of the view model in `chat/client/question-card.test.ts`. No browser test: the card has no flow that the unit tests and the check by hand do not cover.

## Dependencies

Issues 01 to 04, and the `question` event of the protocol (protocol question 7.6).
