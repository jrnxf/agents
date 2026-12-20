// The sources of the thread list of the page (desktop shell spec 5.4). The
// shell reads the runner of this Mac through the bridge. The browser build
// reads the host threads of the service, with no runner (issue 05 item 2).
// A dev build adds the fake source of the page as its runner, so the sidebar
// and the thread view show the same threads.
import {
  browserSources,
  shellSources,
  type SourceConfig,
} from "@jrnxf/agents/chat/client"

/** The base path of the source of the page. No request leaves the page. */
export const PAGE_SOURCE = "/page-source"

export function pageSources(
  origin: string,
  build: { dev: boolean; inShell: boolean },
): SourceConfig[] {
  if (build.dev) {
    const page: SourceConfig = {
      key: "runner",
      kind: "runner",
      baseUrl: `${origin}${PAGE_SOURCE}`,
    }
    return build.inShell ? [page] : [...browserSources(origin), page]
  }
  return build.inShell ? shellSources(origin) : browserSources(origin)
}
