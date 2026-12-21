// The two chips under the field of the new thread page (thread screens spec
// 5.13): the repository, a menu of folders with a search and "Choose a
// folder" last, and the place, where the thread runs.
import {
  ChevronDownIcon,
  FolderOpenIcon,
  LaptopIcon,
  ServerIcon,
} from "lucide-react"
import * as React from "react"

import { RepoMark } from "@/components/repo-mark"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"

import type { RepositoryItem, RunsOn } from "@jrnxf/agents/chat/client"

/** The chevron of a chip, as the picks of the composer draw it. */
function Chevron() {
  return <ChevronDownIcon aria-hidden className="size-3 opacity-60" />
}

/** An item of the menu: a folder, or "Choose a folder". */
type MenuItem = RepositoryItem & { choose?: true }

const CHOOSE: MenuItem = { folder: "", label: "Choose a folder", choose: true }

/** The search matches the label and the folder. "Choose a folder" stays. */
function matches(item: MenuItem, query: string): boolean {
  if (item.choose === true) return true
  const text = query.trim().toLowerCase()
  return (
    text === "" ||
    item.label.toLowerCase().includes(text) ||
    item.folder.toLowerCase().includes(text)
  )
}

/** The repository chip. */
export function RepositoryChip({
  items,
  value,
  onPick,
  onChoose,
}: {
  items: readonly RepositoryItem[]
  value: RepositoryItem | null
  onPick: (item: RepositoryItem) => void
  /** Opens the folder dialog. Null: the window has no dialog. */
  onChoose: (() => void) | null
}) {
  const all = React.useMemo<MenuItem[]>(
    () => (onChoose === null ? [...items] : [...items, CHOOSE]),
    [items, onChoose],
  )
  return (
    <Combobox<MenuItem>
      items={all}
      value={value}
      onValueChange={(item) => {
        if (item === null) return
        if (item.choose === true) onChoose?.()
        else onPick(item)
      }}
      filter={matches}
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) =>
        a.folder === b.folder && a.choose === b.choose
      }
      autoHighlight
    >
      <ComboboxTrigger
        data-slot="new-thread-repository"
        title="Change the repository"
        render={
          <InputGroupButton
            size="pick"
            data-need={value === null ? "" : undefined}
            className="min-w-0"
          />
        }
      >
        {value === null ? (
          <FolderOpenIcon aria-hidden />
        ) : (
          <RepoMark name={value.label} />
        )}
        <span className="truncate">{value?.label ?? "Pick a folder"}</span>
        <Chevron />
      </ComboboxTrigger>
      <ComboboxPopup side="top" align="start" sideOffset={8} className="w-80">
        <ComboboxSearch
          placeholder="Search folders"
          aria-label="Search folders"
        />
        <ComboboxEmpty>No folder has this name.</ComboboxEmpty>
        <ComboboxList>
          {(item: MenuItem) =>
            item.choose === true ? (
              <React.Fragment key="choose">
                {items.length > 0 && (
                  <div role="separator" className="-mx-1 my-1 h-px bg-border" />
                )}
                <ComboboxItem value={item} data-slot="new-thread-choose-folder">
                  <FolderOpenIcon
                    aria-hidden
                    className="size-4 text-muted-foreground"
                  />
                  Choose a folder
                </ComboboxItem>
              </React.Fragment>
            ) : (
              <ComboboxItem key={item.folder} value={item} title={item.folder}>
                <RepoMark name={item.label} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{item.label}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {item.folder}
                  </span>
                </span>
              </ComboboxItem>
            )
          }
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}

const PLACES: Record<RunsOn, { label: string; icon: React.ReactNode }> = {
  mac: { label: "This Mac", icon: <LaptopIcon aria-hidden /> },
  host: { label: "Host", icon: <ServerIcon aria-hidden /> },
}

/**
 * The place chip: the runner that will own the thread. "Host" shows only
 * when a host runner speaks the protocol (decision 0014, item 4).
 */
export function PlaceChip({
  value,
  choices,
  onPick,
}: {
  value: RunsOn
  choices: readonly RunsOn[]
  onPick: (value: RunsOn) => void
}) {
  const place = PLACES[value]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title="Change where it runs"
        render={
          <InputGroupButton
            size="pick"
            data-slot="new-thread-place"
            className="min-w-0"
          />
        }
      >
        {place.icon}
        <span className="truncate">{place.label}</span>
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Runs on</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next: RunsOn) => onPick(next)}
          >
            {choices.map((choice) => (
              <DropdownMenuRadioItem key={choice} value={choice} closeOnClick>
                {PLACES[choice].icon}
                {PLACES[choice].label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
