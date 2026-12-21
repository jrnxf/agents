import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"

import { NotificationsSetting } from "@/components/notifications-setting"
import { PageHeader, SectionLabel } from "@/components/page"
import { RepositoryMarksSetting } from "@/components/repository-marks-setting"
import { SettingRow } from "@/components/settings-row"
import { ThreadDefaultsSetting } from "@/components/thread-defaults-setting"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { PairHubLine } from "@/components/workspace/parts"
import { readsHost } from "@/lib/shell"
import { setTheme, useTheme, type Theme } from "@/lib/theme"

const themes = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
] as const

function ThemeSetting() {
  const theme = useTheme()
  return (
    <SettingRow
      data-slot="theme-setting"
      title="Theme"
      description="System follows the setting of this device."
    >
      <RadioGroup
        aria-label="Theme"
        value={theme}
        onValueChange={(value) => setTheme(value as Theme)}
        render={<SegmentedControl size="sm" />}
      >
        {themes.map((t) => (
          <Radio.Root
            key={t.value}
            value={t.value}
            data-theme-option={t.value}
            render={<SegmentedControlItem />}
          >
            <t.icon />
            {t.label}
          </Radio.Root>
        ))}
      </RadioGroup>
    </SettingRow>
  )
}

/**
 * The settings: the theme, the new thread defaults and the notifications of
 * this browser, and the marks of the repositories.
 */
export function SettingsScreen() {
  return (
    <div data-screen="settings" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Settings" />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <div className="flex max-w-xl flex-col gap-6">
          <section>
            <SectionLabel>Appearance</SectionLabel>
            <div className="mt-2 rounded-xl border bg-card">
              <ThemeSetting />
            </div>
          </section>
          <section>
            <SectionLabel>New threads</SectionLabel>
            <div className="mt-2 rounded-xl border bg-card">
              <ThreadDefaultsSetting />
            </div>
          </section>
          <section>
            <SectionLabel>Notifications</SectionLabel>
            <div className="mt-2 rounded-xl border bg-card">
              {readsHost ? (
                <NotificationsSetting />
              ) : (
                <PairHubLine className="px-3.5 py-3" />
              )}
            </div>
          </section>
          <section>
            <SectionLabel>Repositories</SectionLabel>
            <div className="mt-2 rounded-xl border bg-card">
              {readsHost ? (
                <RepositoryMarksSetting />
              ) : (
                <PairHubLine className="px-3.5 py-3" />
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
