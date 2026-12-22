/* global document, localStorage, window */
// Sets the theme and the chat width before the first paint, so a dark page
// never flashes light and the thread column never jumps.
// It is a file and not an inline script, because the CSP blocks inline
// scripts. src/lib/theme.ts and src/lib/chat-width.ts own the same keys and
// keep them current after load.
;(function () {
  var choice = "system"
  try {
    var held = localStorage.getItem("theme")
    if (held === "light" || held === "dark") choice = held
  } catch {
    // A blocked storage leaves the system theme.
  }
  var dark =
    choice === "dark" ||
    (choice === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches)
  var root = document.documentElement
  root.classList.toggle("dark", dark)
  try {
    var width = localStorage.getItem("chat-width")
    if (width === "wide" || width === "full") root.dataset.chatWidth = width
  } catch {
    // A blocked storage leaves the default width.
  }
})()
