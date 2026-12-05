import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  TriangleAlertIcon,
} from "lucide-react"
import type {
  PushDevicesResponse,
  PushKeyResponse,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
} from "@platform/http/api-types"

import { api } from "@/api/client"
import { refresh } from "@/api/refresh"
import { Toggle } from "@/components/ui/toggle"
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

const devicesKey = ["push", "devices"] as const

// How long the page waits for the service worker. `ready` never settles when
// the registration failed, so the wait has a bound.
const registrationWaitMs = 5000

/** The active registration, or null when the worker did not start in time. */
async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const none = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), registrationWaitMs)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, none])
  } finally {
    clearTimeout(timer)
  }
}

/** False when the subscription was made with another VAPID key. */
function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const held = subscription.options.applicationServerKey
  // A browser that does not tell the key gets the benefit of the doubt.
  if (held == null) return true
  const want = keyBytes(publicKey)
  const have = new Uint8Array(held)
  return have.length === want.length && have.every((v, i) => v === want[i])
}

/** Tells the service about a subscription. The route is an upsert by endpoint. */
async function postSubscription(subscription: PushSubscription) {
  // toJSON() has the endpoint and the two keys that the route reads.
  await api.post<PushSubscribeResponse>(
    "/api/push/subscriptions",
    subscription.toJSON()
  )
}

/** Ends a subscription of the browser, and the row of the service for it. */
async function dropSubscription(subscription: PushSubscription) {
  await api
    .delete<PushUnsubscribeResponse>("/api/push/subscriptions", {
      endpoint: subscription.endpoint,
    })
    .catch(() => undefined)
  await subscription.unsubscribe()
}

type SubscriptionState =
  { kind: "unavailable" } | { kind: "ready"; on: boolean }

/**
 * The state of this browser, made to match the service. A subscription with
 * an old key goes. One that stays is posted again, so the row of the service
 * is the one of this browser. When the post fails the query fails, and the
 * row does not say "on".
 */
async function readState(publicKey: string): Promise<SubscriptionState> {
  const registration = await activeRegistration()
  if (registration === null) return { kind: "unavailable" }
  const held = await registration.pushManager.getSubscription()
  if (held === null) return { kind: "ready", on: false }
  if (!sameKey(held, publicKey)) {
    await dropSubscription(held)
    return { kind: "ready", on: false }
  }
  await postSubscription(held)
  return { kind: "ready", on: true }
}

// The foot of the sidebar. It renders only with a row in it, so a service
// with push off shows no empty bordered strip. With no device to take a
// push, a warning stands above the row: every alert is lost then, and
// nothing else shows it (host test, 2026-12-04).
function Foot({
  children,
  noDevice,
}: {
  children: React.ReactNode
  noDevice: boolean
}) {
  return (
    <div data-slot="sidebar-foot" className="shrink-0 border-t p-2">
      {noDevice && (
        <p
          role="status"
          data-slot="notifications-no-device"
          className="mb-1 flex gap-2 rounded-md bg-attn-soft px-2 py-1.5 text-xs leading-4.5 text-attn"
        >
          <TriangleAlertIcon className="mt-px size-4 shrink-0" />
          <span>
            No device gets alerts. Turn on notifications on your phone.
          </span>
        </p>
      )}
      {children}
    </div>
  )
}

const rowClass =
  "flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"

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
    queryKey: ["push", "subscription", key.data?.publicKey ?? null],
    queryFn: () => readState(key.data?.publicKey ?? ""),
    enabled: supported && key.data?.publicKey != null,
    staleTime: Infinity,
    retry: false,
  })
  const devices = useQuery({
    queryKey: devicesKey,
    queryFn: ({ signal }) =>
      api.get<PushDevicesResponse>("/api/push/devices", signal),
    // readState posts the subscription that this browser holds again, so
    // the count waits for it. Else a first count of 0 shows the warning for
    // a device that the post adds a moment later.
    enabled:
      key.data?.publicKey != null && (!supported || !subscription.isPending),
    // A push service can drop a device at any send.
    refetchInterval: 60_000,
    retry: false,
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
      const registration = await activeRegistration()
      if (registration === null) {
        throw new Error("The service worker did not start.")
      }
      let made = await registration.pushManager.getSubscription()
      // A subscription of another key cannot get a push from this service.
      if (made !== null && !sameKey(made, publicKey)) {
        await dropSubscription(made)
        made = null
      }
      made ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      })
      await postSubscription(made)
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ["push", "subscription"] })
      await refresh(client, devicesKey)
    },
  })

  const turnOff = useMutation({
    mutationFn: async () => {
      const registration = await activeRegistration()
      const current = await registration?.pushManager.getSubscription()
      if (current == null) return
      await api.delete<PushUnsubscribeResponse>("/api/push/subscriptions", {
        endpoint: current.endpoint,
      })
      await current.unsubscribe()
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ["push", "subscription"] })
      await refresh(client, devicesKey)
    },
  })

  // Push is off at the service, or the answer is not here yet: no row, so
  // nothing shifts when it comes.
  const publicKey = key.data?.publicKey
  if (publicKey === undefined || publicKey === null) return null
  // The count comes with the first read too, so the warning does not push
  // the row down after it shows. A failed count shows no warning. The
  // subscription read comes first (see the devices query).
  if (devices.isPending) return null
  // A failed refetch keeps the old data, so an error hides the warning too.
  const noDevice = !devices.isError && devices.data?.count === 0

  if (!supported) {
    return (
      <Foot noDevice={noDevice}>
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
      <Foot noDevice={noDevice}>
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

  // A failed read is "off": the owner can turn it on, which tries again.
  const on = subscription.data?.kind === "ready" && subscription.data.on
  const busy = turnOn.isPending || turnOff.isPending
  // The first read of the subscription is quick and local. The row waits
  // for it, so the label never flips from "on" to "off".
  if (subscription.isPending) return null
  if (subscription.data?.kind === "unavailable") {
    return (
      <Foot noDevice={noDevice}>
        <p
          data-slot="notifications-note"
          className={cn(rowClass, "text-xs text-muted-foreground", className)}
        >
          <BellOffIcon className="size-4 shrink-0" />
          <span>
            Notifications could not start. Reload the page to try again.
          </span>
        </p>
      </Foot>
    )
  }
  const failed = turnOn.isError || turnOff.isError || subscription.isError
  return (
    <Foot noDevice={noDevice}>
      <div className={cn("flex flex-col gap-0.5", className)}>
        <Toggle
          data-slot="notifications-button"
          pressed={on}
          disabled={busy}
          onPressedChange={(next) =>
            next ? turnOn.mutate(publicKey) : turnOff.mutate()
          }
          className={cn(
            rowClass,
            "h-8 justify-start gap-2 font-normal hover:bg-sidebar-accent aria-pressed:bg-transparent"
          )}
        >
          {on ? (
            <BellRingIcon className="size-4 text-muted-foreground" />
          ) : (
            <BellIcon className="size-4 text-muted-foreground" />
          )}
          {on ? "Notifications on" : "Turn on notifications"}
        </Toggle>
        {failed && (
          <p role="alert" className="px-2 text-xs text-destructive">
            {subscription.isError && !turnOn.isError && !turnOff.isError
              ? "The service did not take the subscription. Try again."
              : "The change did not work. Try again."}
          </p>
        )}
      </div>
    </Foot>
  )
}
