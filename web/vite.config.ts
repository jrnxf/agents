import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The service listens here by default. `/api` carries the JSON routes and the
// SSE streams, so one proxy rule covers both.
const service = `http://127.0.0.1:${process.env.LISTEN_PORT ?? "3000"}`

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src"),
      // Only for types, which the build erases. The alias keeps a value
      // import from this path working too.
      "@platform": resolve(import.meta.dirname, "../platform"),
    },
  },
  server: {
    proxy: { "/api": service },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Inline nothing: the CSP of the service allows `data:` for images only.
    assetsInlineLimit: 0,
  },
})
