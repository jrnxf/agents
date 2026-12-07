import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { AppRouter } from "./router"

const root = document.getElementById("root")
if (!root) throw new Error("The page has no #root element")

// The service worker makes the app installable and shows each push (spec
// 5.12). A browser with no support, or a refusal, leaves the app as it was.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined)
}

createRoot(root).render(
  <StrictMode>
    <AppRouter />
  </StrictMode>,
)
