/* global document, localStorage, window */
// Sets the theme, the chat width and the favicon before the first paint, so
// a dark page never flashes light, the thread column never jumps, and the
// tab never shows the default icon in place of the chosen one.
// It is a file and not an inline script, because the CSP blocks inline
// scripts. src/lib/theme.ts, src/lib/chat-width.ts and src/lib/app-icon.ts own
// the same keys and keep them current after load.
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
  try {
    var icon = localStorage.getItem("app-icon")
    var link = document.querySelector('link[rel="icon"]')
    // The icons but the default, from APP_ICONS of desktop/contract.ts. A
    // script with no build step cannot import it: src/theme.test.ts fails
    // when the two lists differ.
    if (link && (icon === "green-on-dark" || icon === "white-on-dark")) {
      link.href = "/favicon-" + icon + ".svg"
    }
  } catch {
    // A blocked storage leaves the default icon.
  }
})()
