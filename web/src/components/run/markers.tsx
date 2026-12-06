import { Link } from "@tanstack/react-router"

import { Marker, MarkerContent } from "@/components/ui/marker"

import type { RunLink } from "@/api/transcript"

/**
 * AI Elements: Marker. A line that says where the run started or ended. A
 * marker with a link opens the run that it names, as the failed run of a
 * retry.
 */
export function MarkerRow({ text, link }: { text: string; link?: RunLink }) {
  return (
    <Marker variant="separator" className="text-xs">
      <MarkerContent>
        {link === undefined ? (
          text
        ) : (
          <Link
            to="/runs/$runId"
            params={{ runId: link.runId }}
            className="rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {text}
          </Link>
        )}
      </MarkerContent>
    </Marker>
  )
}
