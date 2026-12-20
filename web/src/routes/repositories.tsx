// The Repositories screen of the Workspace (desktop shell spec 5.13). The
// route exists from the thin sidebar on (spec 5.15). The Workspace task
// builds the table of the screen.
import { BlocksIcon } from "lucide-react"

import { PageHeader } from "@/components/page"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"

export function RepositoriesScreen() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Repositories" />
      <Empty data-slot="repositories-empty">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BlocksIcon />
          </EmptyMedia>
          <EmptyTitle>No repository table yet</EmptyTitle>
          <EmptyDescription>
            The repositories of your threads will show here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  )
}
