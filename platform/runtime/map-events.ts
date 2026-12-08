// The mapper lives in the chat package (chat/server/mapper.ts). This file
// gives it the price table of agents, so each step of a run gets its part of
// the cost by the weight of its tokens.

import {
  createEventMapper as createChatMapper,
  type EventMapper,
} from "@jrnxf/agents/chat/server"

import { costWeight } from "../budget/prices"

export {
  initialMapperState,
  isAgentTool,
  MAX_LIVE_AGENTS,
  type EventMapper,
  type MapperState,
} from "@jrnxf/agents/chat/server"

export function createEventMapper(
  options: Omit<Parameters<typeof createChatMapper>[0], "costWeight">,
): EventMapper {
  return createChatMapper({ ...options, costWeight })
}
