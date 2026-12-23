// The tiller brand: the Unfurl leaf and the drawn wordmark. The paths are
// copied from the brand files, never redrawn. The leaf takes the brand moss
// green of the theme (--brand in index.css). The wordmark takes the text
// color, so it stays neutral.
import { cn } from "@/lib/utils"

import type { AppIcon } from "../../../desktop/contract"

/** The two paths of the leaf, in a 256 x 256 box. */
function LeafPaths() {
  return (
    <>
      <path d="M32 224V128A96 96 0 0 1 128 32H224A116.063291139 116.063291139 0 0 1 144.08 114.56A114 114 0 0 0 62 224Z" />
      <path d="M90 224A86 86 0 0 1 151.92 141.44A144.063291139 144.063291139 0 0 0 224 93.23079251V128A96 96 0 0 1 128 224Z" />
    </>
  )
}

/** The six letters of the wordmark, in a 533 x 256 box. */
function WordmarkPaths() {
  return (
    <>
      <g transform="translate(16 40)">
        <path d="M28 16H56V60H84V88H56V130A18 18 0 0 0 74 148H86V176H74A46 46 0 0 1 28 130V88H0V60H28Z" />
      </g>
      <g transform="translate(108 40)">
        <path d="M8 60H36V176H8ZM8 12H36V40H8Z" />
      </g>
      <g transform="translate(160 40)">
        <path d="M8 0H36V134A14 14 0 0 0 50 148H56V176H50A42 42 0 0 1 8 134Z" />
      </g>
      <g transform="translate(226 40)">
        <path d="M8 0H36V134A14 14 0 0 0 50 148H56V176H50A42 42 0 0 1 8 134Z" />
      </g>
      <g transform="translate(294 40)">
        <path
          fillRule="evenodd"
          d="M108.896551724 160.75862069A62 62 0 0 1 2 118A62 62 0 0 1 64 56A62 62 0 0 1 124.398675482 132H33.01613323A34 34 0 0 0 88.620689655 141.448275862ZM33.01613323 104A34 34 0 0 1 94.98386677 104Z"
        />
      </g>
      <g transform="translate(430 40)">
        <path d="M8 60H36V72.553443215A75 75 0 0 1 83 56H87V84H83A47 47 0 0 0 36 131V176H8Z" />
      </g>
    </>
  )
}

/** The leaf alone, in the brand green. It is decoration: no label. */
export function Leaf({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 256 256"
      aria-hidden
      fill="currentColor"
      className={cn("text-brand", className)}
    >
      <LeafPaths />
    </svg>
  )
}

/** The colors of each app icon: the tile, then the leaf. */
const APP_ICON_COLORS = {
  "dark-on-green": ["#c2de67", "#171717"],
  "green-on-dark": ["#171717", "#c2de67"],
  "white-on-dark": ["#171717", "#fafafa"],
} as const satisfies Record<AppIcon, readonly [string, string]>

/**
 * One app icon as a small tile, in the box of the favicon (web/public). It is
 * decoration: the control that holds it gives the name. On a dark theme, a
 * faint ring keeps the edge of a dark tile.
 */
export function AppIconTile({
  icon,
  className,
}: {
  icon: AppIcon
  className?: string
}) {
  const [tile, leaf] = APP_ICON_COLORS[icon]
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <rect width="32" height="32" rx="7" fill={tile} />
      <svg x="5" y="5" width="22" height="22" viewBox="32 32 192 192">
        <g fill={leaf}>
          <LeafPaths />
        </g>
      </svg>
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="6.25"
        fill="none"
        strokeWidth="1.5"
        className="stroke-transparent dark:stroke-white/10"
      />
    </svg>
  )
}

/**
 * The lockup: the leaf, then the wordmark, in one 829 x 256 box. The leaf
 * starts 32 units into the box, so the -ml-0.75 lines the leaf up with the
 * text of the rows under it at h-6.
 */
export function Lockup({ className }: { className?: string }) {
  return (
    <svg
      data-slot="lockup"
      viewBox="0 0 829 256"
      role="img"
      aria-label="tiller"
      fill="currentColor"
      className={cn("-ml-0.75 h-6 w-auto shrink-0 text-foreground", className)}
    >
      <g className="text-brand">
        <LeafPaths />
      </g>
      <g transform="translate(280 0)">
        <WordmarkPaths />
      </g>
    </svg>
  )
}
