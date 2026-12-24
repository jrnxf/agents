// "Open in" of the top bar (desktop shell issue 17): a split button. The
// main part opens the folder of the thread in the app used last, and the
// menu picks another app. ⌘O (`open-in-editor` of the key table) does what
// the main part does. Only the shell shows it, for a thread of this Mac.

import { ChevronDownIcon, CodeIcon, FolderOpenIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useOpenInEditor } from "@/lib/editor"
import { keyAria, keyLabel, keyRow, matchesKey } from "@/lib/keys"
import { openLayer } from "@/lib/shortcut"

import type { Editor } from "../../../../desktop/contract"

/** The icon of an app: its own, or a folder for Finder. */
export function EditorIcon({ editor }: { editor: Editor | undefined }) {
  if (editor?.icon !== null && editor?.icon !== undefined) {
    return <img src={editor.icon} alt="" className="size-4 rounded-xs" />
  }
  return editor?.id === "finder" ? <FolderOpenIcon /> : <CodeIcon />
}

export function OpenInEditor({ thread }: { thread: string }) {
  const { editors, current, open } = useOpenInEditor(thread)
  const chord = keyRow("open-in-editor").chord

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (!matchesKey(event, "open-in-editor")) return
      if (document.querySelector(openLayer) !== null) return
      event.preventDefault()
      open(current)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, current])

  // The list loads once per start. The buttons keep their size meanwhile.
  return (
    <ButtonGroup data-slot="open-in-editor">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              disabled={current === undefined}
              aria-keyshortcuts={keyAria(chord)}
              onClick={() => open(current)}
            />
          }
        >
          <EditorIcon editor={current} />
          Open
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          {current === undefined ? "Open" : `Open in ${current.name}`}
          <Kbd>{keyLabel(chord)}</Kbd>
        </TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Open in another app"
              disabled={current === undefined}
            />
          }
        >
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          {editors.map((editor) => (
            <DropdownMenuItem key={editor.id} onClick={() => open(editor)}>
              <EditorIcon editor={editor} />
              {editor.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}
