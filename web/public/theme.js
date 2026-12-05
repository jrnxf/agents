/* global document, localStorage, window */
// Sets the theme before the first paint, so a dark page never flashes light.
// It is a file and not an inline script, because the CSP blocks inline
// scripts. src/lib/theme.ts owns the same key and keeps it current after load.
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
})()
