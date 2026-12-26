// The server door of the chat package: `@jrnxf/tiller/chat/server`. The
// mapper turns SDK messages into events, and the stream sends the events of
// one session to a client. The app keeps its storage, its routes and its
// auth, and gives the stream an EventLog. The sniff and the disposition of
// a stored file, and the content of a user message, serve the host and the
// runner alike.

export {
  createEventMapper,
  initialMapperState,
  isAgentTool,
  MAX_LIVE_AGENTS,
  type CostWeight,
  type EventMapper,
  type MapperState,
  type WeightedTokens,
} from "./mapper"
export { disposition } from "./disposition"
export {
  MARK_STACK,
  nameBreaksLine,
  nameHasSeparator,
  plainName,
  quotedLine,
} from "./name"
export {
  formatBytes,
  imageBlock,
  messageContent,
  messageText,
  type ImageBlock,
  type MessageAttachments,
  type TextBlock,
  type UserContent,
} from "./message"
export {
  imageTypeOf,
  MAGIC_BYTES,
  sniff,
  type ImageType,
  type Sniffed,
} from "./sniff"
export {
  CLOSED_IDLE_SECONDS,
  formatFrame,
  sseResponse,
  type IdleTimeoutServer,
  type SseFrame,
  type SseOptions,
  type SseStream,
} from "./sse"
export {
  lastEventId,
  openSession,
  type EndState,
  type EventLog,
  type LoggedEvent,
  type LogNotice,
  type OpenBlock,
  type OpenState,
  type OpenToolOutput,
  type Replay,
  type SessionStreamOptions,
  type SessionWriter,
} from "./stream"
