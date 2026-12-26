// "Trust this folder?" (thread screens spec 5.13, issues 06 and 12): before
// the first thread in a folder that the owner has not trusted, and after
// "Add a repository" of the Repositories screen. "Cancel" sends nothing.
import * as React from "react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

export function TrustDialog({
  folder,
  action,
  slot,
  pending,
  error,
  onCancel,
  onTrust,
}: {
  /** The folder to trust. Null: the dialog is closed. */
  folder: string | null
  /** The label of the trust button: "Trust and start" or "Trust and add". */
  action: string
  /** The `data-slot` of the dialog. */
  slot: string
  /** The mark is on its way to the runner. */
  pending: boolean
  /** The refusal of the runner that keeps the dialog open. */
  error: string | null
  onCancel: () => void
  onTrust: (folder: string) => void
}) {
  // The path stays while the dialog closes, so its text does not jump.
  const [shown, setShown] = React.useState(folder)
  if (folder !== null && folder !== shown) setShown(folder)
  return (
    <AlertDialog
      open={folder !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent data-slot={slot}>
        <AlertDialogHeader>
          <AlertDialogTitle>Trust this folder?</AlertDialogTitle>
          <code className="block rounded-md bg-muted px-2 py-1.5 text-left font-mono text-xs break-all">
            {shown}
          </code>
          <AlertDialogDescription>
            The agent runs the hooks and the MCP servers of this repository on
            its first turn. Only trust a folder whose code you know.
          </AlertDialogDescription>
          {error !== null && (
            <p
              role="alert"
              data-slot={`${slot}-error`}
              className="text-sm text-destructive"
            >
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            autoFocus
            disabled={pending}
            onClick={() => {
              if (folder !== null) onTrust(folder)
            }}
          >
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
