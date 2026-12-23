import { AppIconTile } from "@/components/brand"
import {
  ChoiceControl,
  SettingRow,
  type Choice,
} from "@/components/settings-row"
import { setAppIcon, useAppIcon, type AppIcon } from "@/lib/app-icon"
import { shell } from "@/lib/shell"

const tile = (icon: AppIcon) => <AppIconTile icon={icon} className="size-4.5" />

const icons: readonly Choice<AppIcon>[] = [
  {
    value: "dark-on-green",
    label: "Dark on green",
    title: "Dark on green",
    icon: tile("dark-on-green"),
  },
  {
    value: "green-on-dark",
    label: "Green on dark",
    title: "Green on dark",
    icon: tile("green-on-dark"),
  },
  {
    value: "white-on-dark",
    label: "White on dark",
    title: "White on dark",
    icon: tile("white-on-dark"),
  },
]

/**
 * "App icon" (desktop shell spec 5.25): the Dock tile in the Mac app, the
 * favicon in a browser. The line under it says where the icon shows.
 */
export function AppIconSetting() {
  const icon = useAppIcon()
  return (
    <SettingRow
      data-slot="app-icon-setting"
      title="App icon"
      description={
        shell
          ? "The Dock shows it while tiller runs. Finder keeps the default."
          : "The browser tab shows it. A Home Screen app keeps the icon it had when you added it."
      }
    >
      <ChoiceControl
        label="App icon"
        value={icon}
        choices={icons}
        onChange={setAppIcon}
      />
    </SettingRow>
  )
}
