import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type {
  PushKeyResponse,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
} from "@platform/http/api-types"

import { api } from "@/api/client"
import { SettingRow } from "@/components/settings-row"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"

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

/**
 * The push key and the state of this browser. The shell calls it too, so the
 * subscription is posted again on each page load, and not only when the
 * settings page opens.
 */
export function usePushState() {
  const key = useQuery(keyQuery)
  const supported = pushSupported()
  const subscription = useQuery({
    queryKey: ["push", "subscription", key.data?.publicKey ?? null],
    queryFn: () => readState(key.data?.publicKey ?? ""),
    enabled: supported && key.data?.publicKey != null,
    staleTime: Infinity,
    retry: false,
  })
  return { key, supported, subscription }
}

function failed(title: string) {
  toast.add({ title, description: "Try again.", timeout: 8_000 })
}

const title = "Push notifications"
const what = "An alert on this device when a run waits for you."

/**
 * The switch for the notifications of spec 5.12, a row of the settings page.
 * It asks for the permission, subscribes with the public key of the service,
 * and posts the subscription. When the switch cannot act, the row says why.
 */
export function NotificationsSetting() {
  const client = useQueryClient()
  const { key, supported, subscription } = usePushState()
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
    onError: () => failed("Notifications did not turn on"),
    onSettled: () =>
      client.invalidateQueries({ queryKey: ["push", "subscription"] }),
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
    onError: () => failed("Notifications did not turn off"),
    onSettled: () =>
      client.invalidateQueries({ queryKey: ["push", "subscription"] }),
  })

  const publicKey = key.data?.publicKey
  // Why the switch cannot act, if it cannot.
  const blocked =
    publicKey === null
      ? "Push is off on this service."
      : !supported
        ? "This browser cannot take them. On an iPhone, add the app to the Home Screen first."
        : denied
          ? "Blocked. Allow them in the settings of the browser."
          : subscription.data?.kind === "unavailable"
            ? "They could not start. Reload the page to try again."
            : null

  // A failed read is "off": the owner can turn it on, which tries again.
  const on = subscription.data?.kind === "ready" && subscription.data.on
  // While the key or the state loads, the row keeps its shape with a
  // disabled switch, so nothing shifts when the answer comes.
  const loading = key.isPending || (blocked === null && subscription.isPending)
  return (
    <SettingRow
      data-slot="notifications-setting"
      title={title}
      description={
        blocked ??
        (subscription.isError ? (
          <span role="alert" className="text-destructive">
            The service did not take the subscription. Turn them on to try
            again.
          </span>
        ) : (
          what
        ))
      }
    >
      <Switch
        aria-label={title}
        checked={blocked === null && on}
        disabled={
          loading || blocked !== null || turnOn.isPending || turnOff.isPending
        }
        onCheckedChange={(next) => {
          if (publicKey == null) return
          if (next) turnOn.mutate(publicKey)
          else turnOff.mutate()
        }}
      />
    </SettingRow>
  )
}
