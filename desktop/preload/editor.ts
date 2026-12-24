import {
  type Editor,
  type OpenInEditorResult,
  type ShellApi,
} from "../contract"
import { invoke } from "./invoke"

export const editorCalls: Pick<ShellApi, "listEditors" | "openInEditor"> = {
  listEditors: () => invoke("listEditors") as Promise<Editor[]>,
  openInEditor: (request) =>
    invoke("openInEditor", request) as Promise<OpenInEditorResult>,
}
