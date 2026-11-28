import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BellIcon, BellOffIcon, BellRingIcon } from "lucide-react"
import type {
  PushKeyResponse,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
} from "@platform/http/api-types"

import { api } from "@/api/client"
import { cn } from "@/lib/utils"

/** The VAPID key is base64url text. `subscribe` wants its bytes. */
export function keyBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** True when this browser can take a push. An iPhone tab cannot: the app must be on the Home Screen. */
function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  )
}

const keyQuery = {
  queryKey: ["push", "key"] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api.get<PushKeyResponse>("/api/push/key", signal),
  staleTime: Infinity,
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.getSubscription()
}

// The foot of the sidebar. It renders only with a row in it, so a service
// with push off shows no empty bordered strip.
function Foot({ children }: { children: React.ReactNode }) {
  return (
    <div data-slot="sidebar-foot" className="shrink-0 border-t p-2">
      {children}
    </div>
  )
}

const rowClass =
  "flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50"

/**
 * The switch for the notifications of spec 5.12. It asks for the permission,
 * subscribes with the public key of the service, and posts the subscription.
 * With no key (push is off) it shows nothing. With no browser support, or a
 * refused permission, it says why in one line.
 */
export function NotificationsButton({ className }: { className?: string }) {
  const client = useQueryClient()
  const key = useQuery(keyQuery)
  const supported = pushSupported()
  const subscription = useQuery({
    queryKey: ["push", "subscription"],
    queryFn: currentSubscription,
    enabled: supported && key.data?.publicKey != null,
    staleTime: Infinity,
  })
  const [denied, setDenied] = React.useState(
    () => supported && Notification.permission === "denied"
  )

  const turnOn = useMutation({
    mutationFn: async (publicKey: string) => {
      const permission = await Notification.requestPermission()
      if (permission !== "granted") {
        setDenied(permission === "denied")
        return
      }
      const registration = await navigator.serviceWorker.ready
      const made =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }))
      // toJSON() has the endpoint and the two keys that the route reads.
      await api.post<PushSubscribeResponse>(
        "/api/push/subscriptions",
        made.toJSON()
      )
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: ["push", "subscription"] }),
  })

  const turnOff = useMutation({
    mutationFn: async () => {
      const current = await currentSubscription()
      if (current === null) return
      await api.delete<PushUnsubscribeResponse>("/api/push/subscriptions", {
        endpoint: current.endpoint,
      })
      await current.unsubscribe()
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: ["push", "subscription"] }),
  })

  // Push is off at the service, or the answer is not here yet: no row, so
  // nothing shifts when it comes.
  const publicKey = key.data?.publicKey
  if (publicKey === undefined || publicKey === null) return null

  if (!supported) {
    return (
      <Foot>
        <p
          data-slot="notifications-note"
          className={cn(rowClass, "text-xs text-muted-foreground", className)}
        >
          <BellOffIcon className="size-4 shrink-0" />
          <span>
            This browser cannot take notifications. On an iPhone, add the app to
            the Home Screen first.
          </span>
        </p>
      </Foot>
    )
  }

  if (denied) {
    return (
      <Foot>
        <p
          data-slot="notifications-note"
          className={cn(rowClass, "text-xs text-muted-foreground", className)}
        >
          <BellOffIcon className="size-4 shrink-0" />
          <span>
            Notifications are blocked. Allow them in the settings of the
            browser.
          </span>
        </p>
      </Foot>
    )
  }

  const on = subscription.data != null
  const busy = turnOn.isPending || turnOff.isPending
  // The first read of the subscription is quick and local. The row waits
  // for it, so the label never flips from "on" to "off".
  if (subscription.isPending) return null
  const failed = turnOn.isError || turnOff.isError
  return (
    <Foot>
      <div className={cn("flex flex-col gap-0.5", className)}>
        <button
          type="button"
          data-slot="notifications-button"
          aria-pressed={on}
          disabled={busy}
          onClick={() => (on ? turnOff.mutate() : turnOn.mutate(publicKey))}
          className={cn(
            rowClass,
            "h-8 hover:bg-sidebar-accent disabled:opacity-50"
          )}
        >
          {on ? (
            <BellRingIcon className="size-4 text-muted-foreground" />
          ) : (
            <BellIcon className="size-4 text-muted-foreground" />
          )}
          {on ? "Notifications on" : "Turn on notifications"}
        </button>
        {failed && (
          <p role="alert" className="px-2 text-xs text-destructive">
            The change did not work. Try again.
          </p>
        )}
      </div>
    </Foot>
  )
}
