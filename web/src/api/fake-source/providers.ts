import { CLAUDE_PROVIDER } from "@jrnxf/agents/chat/client"

import type { FakeModule } from "./http"

export const providersModule: FakeModule = {
  name: "providers",
  handle(request, url) {
    if (url.pathname !== "/v1/providers" || request.method !== "GET")
      return null
    const models = [{ value: "", label: "Default" }, ...CLAUDE_PROVIDER.models]
    return Response.json({
      providers: [
        {
          ...CLAUDE_PROVIDER,
          defaultModel: "",
          models: models.map((model) => ({
            ...model,
            efforts: ["low", "medium", "high", "xhigh", "max"],
          })),
        },
      ],
    })
  },
}
