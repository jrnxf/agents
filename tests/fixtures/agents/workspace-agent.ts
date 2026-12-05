import { z } from "zod"

import { defineAgent } from "@jrnxf/agents/define"

import { workspaceDefinition } from "../workspace-repo"

// The agent of the workspace flow (M4 10): the agent of the workspace
// recordings, with a result that can link a pull request. The fake service
// plays a recording for it that it joins itself (scripts/fake-service.ts).
export default defineAgent({
  ...workspaceDefinition,
  id: "workspace-agent",
  result: z.object({
    sentence: z.string(),
    foldLabel: z.string().optional(),
    url: z.string().optional(),
  }),
})
