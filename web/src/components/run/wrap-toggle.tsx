import { WrapTextIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"

/**
 * The wrap toggle of a block with long lines (M4 8, E1). The lines scroll
 * sideways until it is pressed. It has the icon, the tooltip and the pressed
 * state of the toggle in the Sources tab.
 */
export function WrapToggle({
  wrap,
  onChange,
}: {
  wrap: boolean
  onChange: (wrap: boolean) => void
}) {
  const label = wrap ? "Do not wrap lines" : "Wrap lines"
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            aria-pressed={wrap}
            className="text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => onChange(!wrap)}
          />
        }
      >
        <WrapTextIcon />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
