import { Popover } from "@base-ui/react/popover"
import {
  threadReferenceParts as parts,
  type ThreadReference as Reference,
} from "@jrnxf/agents/chat/protocol"
import { useNavigate } from "@tanstack/react-router"
import { Editor, Node, type JSONContent } from "@tiptap/core"
import { history, redo, undo } from "@tiptap/pm/history"
import { keymap } from "@tiptap/pm/keymap"
import { EditorState, Selection } from "@tiptap/pm/state"
import { MessageSquareIcon } from "lucide-react"
import * as React from "react"

import { fieldHeight } from "./composer-frame"
import { chipClass, chipTitle, linkText, pastedText } from "./thread-reference"
import { useThreadTitles } from "@/app/thread-list"
import { cn } from "@/lib/utils"

// A single plain text block, including literal newlines. No HTML paste,
// formatting rules or block joins. A reference occupies one cursor position.
const extensions = [
  Node.create({ name: "doc", topNode: true, content: "paragraph" }),
  Node.create({
    name: "paragraph",
    content: "inline*",
    whitespace: "pre",
    renderHTML: () => ["p", 0],
    parseHTML: () => [{ tag: "p" }],
    addProseMirrorPlugins: () => [
      history(),
      keymap({ "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo }),
    ],
  }),
  Node.create({ name: "text", group: "inline" }),
  Node.create({
    name: "reference",
    inline: true,
    group: "inline",
    atom: true,
    selectable: false,
    addAttributes: () => ({ id: { default: null }, title: { default: null } }),
    renderText: ({ node }) => linkText(node.attrs as Reference),
    renderHTML({ node }) {
      const { id, title } = node.attrs as Reference
      return [
        "a",
        {
          class: chipClass,
          href: `/threads/${id}`,
          "data-reference": id,
          contenteditable: "false",
        },
        [
          "http://www.w3.org/2000/svg svg",
          {
            viewBox: "0 0 24 24",
            class: "size-3 shrink-0 text-muted-foreground",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "aria-hidden": "true",
          },
          ["path", { d: "M4 3h16q2 0 2 2v12q0 2-2 2H7l-5 3V5q0-2 2-2Z" }],
        ],
        ["span", { class: "truncate" }, chipTitle(title)],
      ]
    },
  }),
]

function inline(text: string): JSONContent[] {
  return parts(text).map((part) =>
    typeof part === "string"
      ? { type: "text", text: part }
      : { type: "reference", attrs: part },
  )
}

function draft(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: inline(text) }],
  }
}

function mention(editor: Editor) {
  const { empty, $from } = editor.state.selection
  if (!empty || !editor.isFocused) return null
  const before = $from.parent.textBetween(0, $from.parentOffset, "", "\uFFFC")
  const query = /(?:^|\s)@([^@\s\uFFFC]+)$/.exec(before)?.[1]
  return query === undefined
    ? null
    : { query, from: $from.pos - query.length - 1, to: $from.pos }
}

type Props = {
  fieldRef: React.RefObject<HTMLDivElement | null>
  value: string
  onChange(text: string): void
  submit(): void
  disabled: boolean
  placeholder: string
  label: string
  phone: boolean
  autoFocus?: boolean
  addFiles?(files: File[]): void
  threadId?: string
}

export function ThreadEditor(props: Props) {
  const {
    fieldRef,
    value,
    disabled,
    placeholder,
    label,
    phone,
    autoFocus,
    threadId,
  } = props
  const anchor = React.useRef<HTMLDivElement>(null)
  const editor = React.useRef<Editor | null>(null)
  // The last draft value the sync below applied, so a change of the @ list
  // state does not reset the editor when its text differs from the value.
  const synced = React.useRef<string | null>(null)
  const navigate = useNavigate()
  const titles = useThreadTitles()
  const menu = React.useId()
  const [match, setMatch] = React.useState<ReturnType<typeof mention>>(null)
  const [index, setIndex] = React.useState(0)
  const choices = React.useMemo(() => {
    if (!match || disabled) return []
    const query = match.query.toLowerCase()
    const results: Reference[] = []
    for (const [id, title] of titles) {
      if (id === threadId || !title.toLowerCase().includes(query)) continue
      results.push({ id, title: chipTitle(title) })
      if (results.length === 50) break
    }
    return results
  }, [titles, match, disabled, threadId])
  const active = choices[index] ? index : 0
  const open = choices.length > 0

  function pick(item: Reference) {
    if (!match || !editor.current) return
    editor.current.commands.insertContentAt(match, {
      type: "reference",
      attrs: item,
    })
    editor.current.view.focus()
    setMatch(null)
  }

  function handleKey(event: KeyboardEvent) {
    const item = choices[active]
    if (item && !event.shiftKey) {
      if (event.key === "Escape") {
        setMatch(null)
        return true
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setIndex(
          (active + (event.key === "ArrowDown" ? 1 : -1) + choices.length) %
            choices.length,
        )
        return true
      }
      if (event.key === "Enter" || event.key === "Tab") {
        pick(item)
        return true
      }
    }
    if (event.key !== "Enter") return false
    if (event.shiftKey) {
      const view = editor.current?.view
      if (view) view.dispatch(view.state.tr.insertText("\n").scrollIntoView())
    } else props.submit()
    return true
  }

  // The editor lives for one thread. Keep its selection and undo stack when
  // a stream update changes the available commands or the list of titles.
  const current = React.useRef({ props, titles, handleKey, navigate })
  React.useLayoutEffect(() => {
    current.current = { props, titles, handleKey, navigate }
  })
  React.useLayoutEffect(() => {
    if (!anchor.current) return
    function insertText(data: DataTransfer, pos?: number) {
      if (current.current.props.disabled) return
      const text = data.getData("text/plain").replace(/\r\n?/g, "\n")
      if (!text) return
      const content = inline(
        pastedText(text, current.current.titles, location.origin),
      )
      if (pos === undefined) instance.commands.insertContent(content)
      else instance.commands.insertContentAt(pos, content)
    }
    const instance = new Editor({
      element: anchor.current,
      extensions,
      injectCSS: false,
      content: draft(current.current.props.value),
      editable: !current.current.props.disabled,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": label,
          "aria-multiline": "true",
          "data-slot": "input-group-control",
          class: cn(
            "max-h-48 w-full overflow-y-auto px-4 pt-3.5 pb-1 text-base leading-6 wrap-anywhere whitespace-pre-wrap outline-none pointer-fine:md:text-sm",
            fieldHeight(phone),
          ),
        },
        handleKeyDown: (_, event) =>
          !event.isComposing && current.current.handleKey(event),
        handleDOMEvents: {
          click: (_, event) => {
            if (!(event.target instanceof Element)) return false
            const id = event.target
              .closest("a[data-reference]")
              ?.getAttribute("data-reference")
            if (!id) return false
            event.preventDefault()
            void current.current.navigate({
              to: "/threads/$threadId",
              params: { threadId: id },
            })
            return true
          },
          paste: (_, event) => {
            const data = event.clipboardData
            if (!data) return false
            event.preventDefault()
            if (current.current.props.disabled) return true
            if (data.files.length > 0 && current.current.props.addFiles)
              current.current.props.addFiles(Array.from(data.files))
            else insertText(data)
            return true
          },
          drop: (view, event) => {
            const data = event.dataTransfer
            if (!data) return false
            // ComposerShell handles file drops as the event bubbles.
            if (data.files.length > 0) return true
            // A drag inside this editor is a move: ProseMirror deletes the source.
            if (view.dragging) return false
            event.preventDefault()
            const at = view.posAtCoords({
              left: event.clientX,
              top: event.clientY,
            })
            insertText(data, at?.pos)
            return true
          },
        },
      },
      onUpdate: ({ editor }) =>
        current.current.props.onChange(editor.getText()),
      onSelectionUpdate: ({ editor }) => {
        setMatch(mention(editor))
        setIndex(0)
      },
      onBlur: () => setMatch(null),
    })
    editor.current = instance
    fieldRef.current = instance.view.dom as HTMLDivElement
    if (autoFocus) instance.view.focus()
    return () => {
      fieldRef.current = null
      editor.current = null
      instance.destroy()
    }
  }, [fieldRef, autoFocus, label, phone])

  React.useLayoutEffect(() => {
    const instance = editor.current
    if (!instance) return
    if (instance.isEditable === disabled) instance.setEditable(!disabled, false)
    const dom = instance.view.dom
    dom.setAttribute("aria-disabled", String(disabled))
    dom.setAttribute("aria-placeholder", placeholder)
    if (open) {
      dom.setAttribute("aria-expanded", "true")
      dom.setAttribute("aria-haspopup", "listbox")
      dom.setAttribute("aria-controls", menu)
      dom.setAttribute("aria-activedescendant", `${menu}-${active}`)
      document
        .getElementById(`${menu}-${active}`)
        ?.scrollIntoView({ block: "nearest" })
    } else {
      dom.removeAttribute("aria-expanded")
      dom.removeAttribute("aria-haspopup")
      dom.removeAttribute("aria-controls")
      dom.removeAttribute("aria-activedescendant")
    }
    // Send and Take back replace the draft, including its undo history.
    if (synced.current !== value && instance.getText() !== value) {
      const { schema, plugins } = instance.state
      const doc = schema.nodeFromJSON(draft(value))
      instance.view.updateState(
        EditorState.create({ doc, selection: Selection.atEnd(doc), plugins }),
      )
      setMatch(null)
    }
    synced.current = value
  }, [value, disabled, open, menu, active, placeholder])

  return (
    <div
      // The editor mounts in an effect, after the first layout. The wrapper
      // holds the height of the empty field until then, so the composer has
      // its full height when the conversation first scrolls to its end.
      // Without it, the scroll lands short and jumps once the editor mounts.
      className={cn(
        "relative w-full min-w-0 aria-disabled:opacity-50",
        phone ? "min-h-10.5" : "min-h-15.25",
      )}
      aria-disabled={disabled}
    >
      {!value && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-4 top-3.5 truncate text-base leading-6 text-muted-foreground/80 pointer-fine:md:text-sm"
        >
          {placeholder}
        </span>
      )}
      <div ref={anchor} />
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) setMatch(null)
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchor}
            side="top"
            align="start"
            sideOffset={6}
            className="z-50"
          >
            <Popover.Popup
              initialFocus={false}
              finalFocus={false}
              className="w-72 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
            >
              <div
                role="listbox"
                aria-label="Threads"
                id={menu}
                className="max-h-56 overflow-y-auto"
              >
                {choices.map((item, i) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={item.id}
                    id={`${menu}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-ui aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setIndex(i)}
                    onClick={() => pick(item)}
                  >
                    <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item.title}</span>
                  </button>
                ))}
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
