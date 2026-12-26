// The settings dialog (settings dialog spec, sections 3 to 5): a section
// list in three groups and one pane, over the page that shows. Its place is
// the `settings` search parameter (`./use-settings`). A wide window shows
// the list beside the pane. A phone shows the list, then pushes a section
// over it.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useNavigate } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { loadAcpAgents } from "@/api/acp-agents"
import { queryClient } from "@/api/queries"
import {
  SETTINGS_DIALOG_ID,
  settingsSections,
  type SettingsSectionId,
} from "@/components/nav"
import { parentOf, type SettingsPlace } from "@/components/settings/location"
import {
  useSettings,
  useSettingsPlace,
} from "@/components/settings/use-settings"
import { navRow } from "@/components/thin-sidebar"
import {
  DialogPanelBody,
  DialogPanelContent,
  DialogPanelHeader,
  DialogPanelNav,
  DialogPanelNavLabel,
  DialogPanelPhoneBar,
  DialogPanelPhoneGroup,
} from "@/components/ui/dialog-panel"
import { useIsPhone } from "@/hooks/use-media-query"
import {
  ApprovalsSection,
  DevicesSection,
  GeneralSection,
  NotificationsSection,
  ProvidersSection,
  sectionShows,
  ShortcutSection,
} from "@/routes/settings"

const CLOSE = "Close settings"

type SectionPane = {
  /** The body of the pane: the groups of the section. */
  Body: () => React.ReactNode
  /** The actions at the right of the pane header. */
  Actions?: () => React.ReactNode
}

/**
 * The sections that still open their Workspace screen, until settings
 * dialog issue 02 moves them into the pane.
 */
const screenOf: Partial<Record<SettingsSectionId, string>> = {
  machines: "/machines",
  repositories: "/repositories",
  usage: "/usage",
}

/** The place for automations issue 19: the row, the id and an empty pane. */
function AutomationsSection() {
  return (
    <p
      data-slot="automations-section"
      className="text-ui leading-5 text-muted-foreground"
    >
      The limits and the defaults of automations come here.
    </p>
  )
}

const panes: Partial<Record<SettingsSectionId, SectionPane>> = {
  general: { Body: GeneralSection },
  notifications: { Body: NotificationsSection },
  approvals: { Body: ApprovalsSection },
  shortcut: { Body: ShortcutSection },
  providers: { Body: ProvidersSection },
  automations: { Body: AutomationsSection },
  devices: { Body: DevicesSection },
}

function paneOf(section: SettingsSectionId): SectionPane {
  return panes[section] ?? { Body: GeneralSection }
}

/** The sections that have content in this build, in their order. */
function shownSections() {
  return settingsSections.filter((section) => {
    const shows = (sectionShows as Partial<Record<string, () => boolean>>)[
      section.id
    ]
    return shows === undefined || shows()
  })
}

const groups = ["App", "Where work runs", "Account"] as const

/** The section a wide window shows for a place: General for the list. */
function wideSection(place: SettingsPlace): SettingsSectionId {
  return place.kind === "list" ? "general" : place.section
}

function labelOf(id: SettingsSectionId): string {
  return settingsSections.find((section) => section.id === id)?.label ?? id
}

/**
 * Picks a section from the list: a section in the pane moves there, and a
 * section that still has its screen opens it, which closes the dialog.
 */
function usePickSection() {
  const settings = useSettings()
  const navigate = useNavigate()
  return (id: SettingsSectionId) => {
    const to = screenOf[id]
    if (to !== undefined) {
      void navigate({ to })
      return
    }
    settings.go({ kind: "section", section: id, detail: null })
  }
}

function WideList({ active }: { active: SettingsSectionId }) {
  const pick = usePickSection()
  const shown = shownSections()
  return (
    <DialogPanelNav
      title="Settings"
      aria-label="Settings sections"
      data-slot="settings-sections"
    >
      {groups.map((group) => {
        const rows = shown.filter((section) => section.group === group)
        if (rows.length === 0) return null
        return (
          <React.Fragment key={group}>
            <DialogPanelNavLabel>{group}</DialogPanelNavLabel>
            {rows.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-settings-section={id}
                data-active={id === active || undefined}
                aria-current={id === active ? "page" : undefined}
                onClick={() => pick(id)}
                className={navRow}
              >
                <Icon aria-hidden />
                {label}
              </button>
            ))}
          </React.Fragment>
        )
      })}
    </DialogPanelNav>
  )
}

function PhoneList() {
  const pick = usePickSection()
  const shown = shownSections()
  return (
    <nav
      aria-label="Settings sections"
      data-slot="settings-sections"
      className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-3 pb-10"
    >
      {groups.map((group) => {
        const rows = shown.filter((section) => section.group === group)
        if (rows.length === 0) return null
        return (
          <DialogPanelPhoneGroup key={group} label={group}>
            {rows.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-settings-section={id}
                onClick={() => pick(id)}
                className="flex min-h-12 w-full items-center gap-3 px-3.5 text-left text-base outline-none not-last:border-b focus-visible:bg-muted/60 active:bg-muted"
              >
                <Icon aria-hidden className="size-4.5 text-muted-foreground" />
                <span className="flex-1">{label}</span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-4 text-muted-foreground"
                />
              </button>
            ))}
          </DialogPanelPhoneGroup>
        )
      })}
    </nav>
  )
}

function WidePane({ section }: { section: SettingsSectionId }) {
  const settings = useSettings()
  const { Body, Actions } = paneOf(section)
  return (
    <div
      data-settings-pane={section}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <DialogPanelHeader
        title={labelOf(section)}
        closeLabel={CLOSE}
        onClose={settings.close}
      >
        {Actions !== undefined && <Actions />}
      </DialogPanelHeader>
      <DialogPanelBody>
        <Body />
      </DialogPanelBody>
    </div>
  )
}

/** The phone: the list, or a section pushed over it. */
function PhoneSettings({ place }: { place: SettingsPlace }) {
  const settings = useSettings()
  const parent = parentOf(place)
  return (
    <>
      <DialogPanelPhoneBar
        title={place.kind === "list" ? "Settings" : labelOf(place.section)}
        closeLabel={CLOSE}
        onClose={settings.close}
        {...(parent === null
          ? {}
          : {
              back: {
                label: "Settings",
                onBack: () => settings.back(parent),
              },
            })}
      />
      {place.kind === "list" ? (
        <PhoneList />
      ) : (
        <PhonePane section={place.section} />
      )}
    </>
  )
}

function PhonePane({ section }: { section: SettingsSectionId }) {
  const { Body, Actions } = paneOf(section)
  return (
    <div
      data-settings-pane={section}
      className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-3 pb-10"
    >
      {Actions !== undefined && (
        <div className="flex flex-wrap gap-2">
          <Actions />
        </div>
      )}
      <Body />
    </div>
  )
}

/**
 * The dialog. It keeps the last place while it closes, so the pane does not
 * empty during the closing motion.
 */
export function SettingsDialog() {
  const place = useSettingsPlace()
  const settings = useSettings()
  const phone = useIsPhone()
  const popup = React.useRef<HTMLDivElement>(null)
  const [shown, setShown] = React.useState<SettingsPlace | null>(place)
  if (place !== null && place !== shown) setShown(place)
  const open = place !== null
  // The agents of the runner load when the dialog opens, as the loader of
  // the Settings screen did, so Providers has its rows at once.
  React.useEffect(() => {
    if (open) void loadAcpAgents(queryClient)
  }, [open])
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) settings.close()
      }}
    >
      <DialogPanelContent
        ref={popup}
        // The dialog itself takes the focus, so no row shows a focus ring
        // before the owner uses a key. Tab then reaches the list.
        initialFocus={popup}
        tabIndex={-1}
        data-dialog={SETTINGS_DIALOG_ID}
      >
        {shown !== null &&
          (phone ? (
            <PhoneSettings place={shown} />
          ) : (
            <>
              <WideList active={wideSection(shown)} />
              <WidePane section={wideSection(shown)} />
            </>
          ))}
      </DialogPanelContent>
    </DialogPrimitive.Root>
  )
}
