import { Marker, MarkerContent } from "@/components/ui/marker"

import type * as React from "react"

/**
 * AI Elements: Marker. A line that says where a part of the chat started or
 * ended. The host can put a link in it.
 */
export function MarkerRow({ children }: { children: React.ReactNode }) {
  return (
    <Marker variant="separator" className="text-xs">
      <MarkerContent>{children}</MarkerContent>
    </Marker>
  )
}
