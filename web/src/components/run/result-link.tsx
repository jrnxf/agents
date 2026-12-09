import { ExternalLinkIcon } from "lucide-react"

import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { ResultLink } from "@/api/view"

/**
 * The link of the result of a run (M4 8, E4), such as its pull request. It
 * opens in a new tab, so the run stays open.
 */
export function ResultLinkButton({
  link,
  className,
}: {
  link: ResultLink
  className?: string
}) {
  // Not a Button: Base UI would give the link the role of a button.
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        "gap-2 px-3",
        className,
      )}
    >
      {link.open}
      <ExternalLinkIcon aria-hidden className="text-muted-foreground" />
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}
