import * as React from "react"

/**
 * One row of the settings page: the name and a line under it on the left,
 * the control on the right. Rows sit in one bordered card for each section.
 */
export function SettingRow({
  title,
  description,
  children,
  ...props
}: {
  title: React.ReactNode
  description?: React.ReactNode
  children: React.ReactNode
} & Omit<React.ComponentProps<"div">, "title">) {
  const id = React.useId()
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-3 not-first:border-t"
      {...props}
    >
      {/* The text keeps 12rem, so on a narrow screen the control wraps under it. */}
      <div className="min-w-0 grow basis-48">
        <p id={id} className="text-[0.8125rem] font-medium">
          {title}
        </p>
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </div>
  )
}
