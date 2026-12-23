import { CLAUDE_PROVIDER } from "@jrnxf/agents/chat/client"

import { fakeAcpProviders } from "./acp-agents"

import type { FakeModule } from "./http"

export const fakeModels = [
  { value: "", label: "Default" },
  ...CLAUDE_PROVIDER.models,
].map((model) => ({
  ...model,
  efforts: ["low", "medium", "high", "xhigh", "max"],
}))

export const providersModule: FakeModule = {
  name: "providers",
  handle(request, url, store) {
    if (url.pathname !== "/v1/providers" || request.method !== "GET")
      return null
    return Response.json({
      providers: [
        { ...CLAUDE_PROVIDER, defaultModel: "", models: fakeModels },
        ...fakeAcpProviders(store),
      ],
    })
  },
}
