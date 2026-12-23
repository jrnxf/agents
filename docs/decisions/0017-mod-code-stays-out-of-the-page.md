# 0017: Mod code stays out of the app page

Status: the owner approved the final recommendations of a research review on 2026-12-22. Before that, a second review by another model checked the research. This record sets a direction. Nothing is built.

## Question

Can a third party later add themes, layouts, commands and UI panels to the app, in the spirit of the herdr desktop app? And what does the project fix now, before any mod work starts?

## The data

The counts of rival products were read by a research agent from public pages on one day, 2026-12-22. Only the herdr counts were checked a second time.

| Fact | Where |
|---|---|
| A herdr mod is a folder with `main.js` and `mod.json`. A layout is one JSON file. "Nothing in the default interface is special": the shipped panels use the same API as a mod | The herdr-app repository, [github.com/herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) |
| "A mod is trusted JavaScript running inside Herdr." A mod can run programs, read files and use the network with no prompt | herdr [docs/security.md](https://github.com/herdrdev/herdr-app/blob/master/docs/security.md) |
| A herdr mod does not touch the DOM. The script describes native elements, and the app draws them | The herdr-app repository |
| The data and command API of a herdr mod is a type file of 564 lines. The UI kit is a second type file of about 22,400 lines | [api/released/herdr.d.ts](https://github.com/herdrdev/herdr-app/blob/master/api/released/herdr.d.ts), [api/released/gpui-kit.d.ts](https://github.com/herdrdev/herdr-app/blob/master/api/released/gpui-kit.d.ts), counted on 2026-12-22 |
| In one herdr install that was counted, each mod is program code, not a data file | The same install |
| 2,481 public GitHub repositories carry the topic `herdr-mod` (1,544) or `herdr-layout` (937). The first commit of herdr-app is from 2026-10-16. herdr shares mods as plain folders, a recipe file and a topic index, with no upload and no review | The GitHub API on 2026-12-22, [herdr.dev/gallery](https://herdr.dev/gallery/) |
| VS Code: "Extensions have no access to the DOM", so the team can "continue to improve the DOM of VS Code without breaking existing extensions" | [VS Code, extension capabilities](https://code.visualstudio.com/api/extension-capabilities/overview) |
| VS Code calls its framed webviews "resource heavy" and says to use them "sparingly" | [VS Code, webview guide](https://code.visualstudio.com/api/extension-guides/webview) |
| Mozilla, 2015: "It's not uncommon for Firefox development to be delayed because of broken add-ons." The same post plans to retire the legacy add-on system | [The Future of Developing Firefox Add-ons](https://blog.mozilla.org/addons/2015/08/21/the-future-of-developing-firefox-add-ons/) |
| Grafana 13 moved to React 19. Its guide names a React internal as "the most likely cause of plugin loading issues" | [Grafana, migrate 12.x to 13.x](https://grafana.com/developers/plugin-tools/migration-guides/update-from-grafana-versions/migrate-12_x-to-13_x) |
| Grafana added a sandbox inside the page in 2023. It removes it in version 13.4 | [Grafana, frontend sandbox](https://grafana.com/docs/grafana/latest/administration/plugin-management/plugin-frontend-sandbox/), [its removal notice](https://grafana.com/whats-next/2026-10-27-the-plugin-frontend-sandbox-is-now-deprecated-and-will-be-removed-in-grafana-v134/) |
| Figma first ran plugins in the page behind a shim. "Several independent vulnerabilities" could let code escape. Figma then moved plugins to a separate JS engine, and that worked | [How we built the Figma plugin system](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/), [An update on plugin security](https://www.figma.com/blog/an-update-on-plugin-security/) |
| Figma: "audits can produce false negatives". A 2024 study of 52,880 VS Code extensions found about 5.6% with suspicious behavior | The Figma update above, [arXiv 2411.07479](https://arxiv.org/abs/2411.07479) |
| Obsidian: "Obsidian cannot reliably restrict plugins to specific permissions" | [Obsidian, plugin security](https://obsidian.md/help/plugin-security) |
| Zed runs extensions as WASM with capability grants. Its docs show no API for a UI panel | [Zed, capabilities](https://zed.dev/docs/extensions/capabilities) |
| Shopify and Raycast run extension code apart from the app, and the app draws a tree that the extension describes. The library of Shopify "makes no formal security guarantees" | [Shopify, remote rendering](https://shopify.engineering/remote-rendering-ui-extensibility), [remote-dom](https://github.com/Shopify/remote-dom), [Raycast, how the API works](https://www.raycast.com/blog/how-raycast-api-extensions-work) |
| MCP Apps is a stable standard since 2026-01-26: a framed page that speaks JSON-RPC over `postMessage` with its host. Its display modes are inline, fullscreen and picture-in-picture | [MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx), [announcement](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/) |
| Catalog sizes: pi 5,938 packages, herdr 2,481 topic repositories, Orca 1,440 plugins, Paseo 1,040 plugins. Three of the four largest catalogs (pi, herdr, Paseo) run extension code with full trust | [pi extensions](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md), [Orca plugins](https://orca.dev/plugins), [Paseo plugins](https://paseo.sh/docs/plugins) |
| Orca splits plugins three ways: data plugins that run no code, sandboxed panels, and workers with "full access to your computer". "The current version keeps running until you approve the change." Its docs do not say how a panel is drawn | [Orca plugins](https://orca.dev/plugins) |
| Themes lead the reactions in each tracker that was searched: Claude Code terminal themes 135, Claude Code desktop themes 113, Codex color theme 110 | The public issue trackers of Claude Code and Codex, read on 2026-12-22 |
| The app page policy is `script-src 'self'`, and `frame-src 'none'` on the desktop | `desktop/main/scheme.ts` |
| "The renderer never gets the credential." The page still calls the hub through the app, and the hub starts agents on each paired machine | `docs/specs/sign-in/spec.md`, section 5.7 |
| The tool server of the runner accepts a call only inside a live turn of an agent | `docs/specs/thread-tools/spec.md`, section 5.3 |
| The notes page frame blocks each script of the page, and a message from it "never sends" a note | `docs/specs/notes/spec.md`, section 5.5 |
| The Mac menu reads its keys from the key table: `menuKeys()`. The 8 command names still sit in three files, and the palette keeps its own list | `web/src/lib/keys.ts`, `web/src/components/shell.tsx` |
| The phone gets a native UI in React Native. The project is self-host only. Themes are left out of the first build | Decisions 0008 and 0013 |

## Decision

**Mod code never runs inside the app page.** Both reviews agree. A mod in the page can act with the owner's sign-in, through the app, on each paired machine. It can start an agent, and an agent runs code on a runner. A mod with access to the DOM and to React internals also locks the app's code in place: a change to the DOM or to React can break each mod. VS Code and Mozilla say so in their own words, and Grafana 13 shows it for React.

**How a mod that runs code draws its UI stays open on purpose.** The two candidates are:

- A framed page with a message bridge. The mod is a small web page in a frame. It asks the app for data and sends commands through named messages.
- A tree that the app draws from the mod's description. The mod runs apart from the page and describes its UI. The app draws it with its own parts. This is the shape of herdr.

No measurement exists for either one in this app, and no deadline forces a pick. The notes page frame sets no deadline: it runs one script of the app and blocks the scripts of the page, and a mod needs the opposite.

**Two separate choices, not one.** One choice is who draws the pixels: the mod in its own frame, or the app. The other is what the mod code may do. herdr gives a mod the full powers of the user, and still the app draws its UI. So "trusted" does not mean "touches the DOM", and "drawn by the app" does not mean "safe". This record keeps the two choices apart, and a later record must answer each one.

**The test that decides it later.** The test uses two real mods of the owner: a thread sidebar and a board that a key opens. Each one is built both ways in the real desktop app, as a framed page and as an app-drawn tree. The test measures start time, added memory, repeated opening and key handling. Panels that are only data cannot pass this test, because the owner's mods are programs. So a tier that runs code will be needed.

**The order when the work starts:**

1. Themes as files.
2. Commands and keys as data.
3. Layout as data.
4. Panels that run code.
5. Sharing.

The first three steps run no third-party code. Decision 0013 leaves themes out of the first build, and that holds. When mod work starts, themes come first: they lead the requests, and a theme runs no code.

**Sharing.** Plain folders, a recipe file that an agent can build the mod again from, and a GitHub topic index. No service and no review. The app pins the installed revision, keeps the version before it, and asks the owner before a mod gets a new power. The owner picked this in the review.

## Six points for later

| Point | Why it matters | When |
|---|---|---|
| Narrow data and actions | A mod gets named summaries and named actions, not a wide "read the thread" or "run any command". The power to approve and the power to send stay apart | The rule holds from now |
| A mod that needs the runner outside a live turn | The tool server of the runner accepts a call only inside a live turn of an agent. A panel lives longer than a turn, so it needs its own way to prove what it may do | Costly to add later |
| Agent-side extensions stay separate from UI mods | Tools, drivers, triggers and skills each have their own life cycle. An install of a theme must never install code on the runner | Separate from the first day |
| State, reset and rollback | Mod state needs a name space for each mod, copy and workspace. A safe start, a reset and a step back must exist before the app loads outside code. herdr has a key for this that no mod can rebind | Cheap to plan now. It must exist before the first outside code loads |
| Stable ids, not DOM selectors | A logical id for each command and panel survives a redesign. A public DOM selector brings back the coupling that froze Firefox and Grafana | A habit from now, in `AGENTS.md` |
| Tools for the agent that writes a mod | A schema, an example, a check command and a screenshot command matter more at first than a gallery. herdr ships these | With the first mod |

## The options

How a mod that runs code draws its UI:

| Option | Who draws the pixels | Why it lost, or stays open |
|---|---|---|
| A trusted module in the page | The mod, anywhere in the window | Ruled out. It can act with the owner's sign-in on each machine. A React upgrade or a refactor can break each mod. It cannot run in the native phone app. The page policy must open. Paseo, pi and Obsidian work this way, with the most power and the least API to design. herdr trusts its mods as fully, but its app draws their UI |
| A framed page with a message bridge | The mod, in its own frame | Open. The mod holds no sign-in, and the same page runs in a web view on the phone. An agent writes plain HTML well. A frame cannot restyle a built-in part, and its memory cost here is not measured |
| A tree that the app draws | The app | Open. A mod looks native on each device, React Native too. Each part that the app offers is a promise on two UIs, the largest API to design and to keep |
| No panel API: a custom frontend only | The person's own frontend | Not a mod tier. It exists today, because the wire is plain (decision 0011) and the chat parts are registry items (decision 0005). A person must own a whole frontend to add one panel |

How much goes into the plan now:

| Option | Why it lost, or won |
|---|---|
| This record only, with stable ids as a habit | Picked. It keeps what the research found and builds nothing that waits for a use |
| This record, plus four seams as issues: a command registry, a token contract, a panel list and one bridge shape | The menu already reads its keys from the key table. The notes frame sets no deadline. Decision 0013 leaves themes out of the first build. Three of the four seams lost their reason |
| This record, and build the command registry and the panel list now | A registry for four panel sections is early |
| Nothing | The research would live only outside the repository |

How mods are stored and shared:

| Option | Why it lost, or won |
|---|---|
| Plain folders, a recipe and a GitHub topic index | Picked. No service to run, which fits decision 0013. An agent can read each file before an install. A recipe survives an API change, because an agent builds it again |
| npm packages | An install runs package scripts, each mod needs a build step, and npm supply-chain attacks apply directly |
| A reviewed central list | The project must staff the review, and Figma says that a review misses attacks |

## Consequences

- Not built now: a command registry, a token contract, a panel list and a mod bridge. Each waits for mod work to become a priority.
- The notes page frame (`docs/specs/notes/`) stays narrow. It is not a base for mods. A mod frame may later share its checks, not its powers.
- Each command and panel that someone touches gets a stable logical id, and no app code depends on a DOM selector of another part. `AGENTS.md` holds this habit.
- A future mod tier that runs code needs a way for a panel to call the runner outside a live turn. Nothing plans it yet.

## What is not verified

- The cost of a frame in this app. Nobody measured memory or paint time for a frame in this shell.
- The frame policy. A `srcdoc` frame already loads under `frame-src 'none'`, and `desktop/e2e/shell.spec.ts` proves it. A frame with its own origin, as MCP Apps asks of a web host, needs a second scheme on the desktop and a second origin on a hub. Nobody proved it.
- How small a set of app-drawn parts can be and still build the owner's sidebar. The herdr UI kit is a general one. No data shows the size of a smaller one.
- The backend half of a mod. A herdr mod runs programs. Here the equivalent is a tool on the runner. MCP Apps gives a page a tool call to its own server. Nobody designed this part.
- A place outside the chat for MCP Apps. Its display modes are inline, fullscreen and picture-in-picture. A sidebar place and live thread data would be additions of this project.
- How Orca draws its sandboxed panels. Its docs do not say.
- The counts of rival products. A research agent read them from public pages on one day. Only the herdr counts were checked twice.
- Cause and size. No data shows why a catalog grows. The link between "no sandbox" and a large catalog is a correlation in the six catalogs that the research counted.
- The time estimates in the research. They have no measured basis.

## What can reverse it

- The measured test of the two real mods. It picks between the framed page and the app-drawn tree. It cannot bring back the trusted module in the page.
- An app with no sign-in that reaches other machines, for example one local app for one person, as herdr is. The main reason against code in the page then goes away. The reason of coupling to the DOM stays.
