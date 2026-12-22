// The access paths of the hub (sign-in spec 5.10): the devices, the paired
// runners and the pairings, for Settings → Devices, the Machines screen and
// the pairing sheet (spec 5.11). Each answer is parsed with the schemas of
// `chat/protocol/access.ts`, so a field of a newer hub costs no screen.
//
// The browser build reads the hub on its own origin, with its cookie. The
// shell reads no hub until it has a paired one (sign-in issue 10).
import {
  deviceListSchema,
  deviceRowSchema,
  pairingSchema,
  pairingStatusSchema,
  runnerAccessListSchema,
  type AccessKind,
  type DeviceClient,
  type DeviceRow,
  type Pairing,
  type PairingStatus,
  type RunnerAccessRow,
} from "@jrnxf/agents/chat/protocol"
import {
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

import { api } from "@/api/client"
import { readsHost } from "@/lib/shell"

/** The app reads a hub: the browser build, on the origin of the hub. */
export const readsHub = readsHost

/** The words of each client. A client of a newer hub reads "Device". */
export const CLIENT_LABEL: Record<DeviceClient | "unknown", string> = {
  browser: "Browser",
  "mac-app": "Mac app",
  "phone-app": "Phone app",
  unknown: "Device",
}

export const devicesKey = ["access", "devices"] as const
export const runnersAccessKey = ["access", "runners"] as const

/** `GET /v1/devices`: each device that can reach the hub. */
export const devicesQuery = queryOptions({
  queryKey: devicesKey,
  queryFn: async ({ signal }): Promise<DeviceRow[]> =>
    deviceListSchema.parse(await api.get("/v1/devices", signal)).devices,
})

/** `GET /v1/runners/access`: each runner paired with the hub. */
export const runnersAccessQuery = queryOptions({
  queryKey: runnersAccessKey,
  queryFn: async ({ signal }): Promise<RunnerAccessRow[]> =>
    runnerAccessListSchema.parse(await api.get("/v1/runners/access", signal))
      .runners,
})

const devicePath = (id: string) => `/v1/devices/${encodeURIComponent(id)}`
const pairingPath = (id: string) => `/v1/pairings/${encodeURIComponent(id)}`

/** `PATCH /v1/devices/:id`. The answer is the new row. */
export function useRenameDevice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) =>
      deviceRowSchema.parse(await api.patch(devicePath(id), { name })),
    onSuccess: (row) => {
      client.setQueryData<DeviceRow[]>(devicesKey, (rows) =>
        rows?.map((each) => (each.id === row.id ? row : each)),
      )
    },
  })
}

/**
 * `DELETE /v1/devices/:id`. The hub closes each stream of that device. A
 * removal of the device that asks is a sign out, which the caller handles.
 */
export function useRemoveDevice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.delete<undefined>(devicePath(id)),
    onSuccess: (_, id) => {
      client.setQueryData<DeviceRow[]>(devicesKey, (rows) =>
        rows?.filter((each) => each.id !== id),
      )
    },
  })
}

/** `DELETE /v1/runners/:id/access`: the runner can open no line again. */
export function useRemoveRunner() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (runner: string) =>
      api.delete<undefined>(`/v1/runners/${encodeURIComponent(runner)}/access`),
    onSuccess: (_, runner) => {
      client.setQueryData<RunnerAccessRow[]>(runnersAccessKey, (rows) =>
        rows?.filter((each) => each.runner !== runner),
      )
    },
  })
}

/** `POST /v1/pairings`: a new pairing, with its code and its link. */
export async function createPairing(
  kind: AccessKind,
  signal?: AbortSignal,
): Promise<Pairing> {
  return pairingSchema.parse(await api.post("/v1/pairings", { kind }, signal))
}

/** `GET /v1/pairings/:id`: open, used (and by whom) or ended. No code. */
export async function readPairing(
  id: string,
  signal?: AbortSignal,
): Promise<PairingStatus> {
  return pairingStatusSchema.parse(await api.get(pairingPath(id), signal))
}

/** `DELETE /v1/pairings/:id`: ends an open pairing. */
export function endPairing(id: string): Promise<undefined> {
  return api.delete<undefined>(pairingPath(id))
}

/** After a pairing is used, the lists read again to show the new row. */
export function refreshAccess(client: QueryClient, kind: AccessKind): void {
  void client.invalidateQueries({
    queryKey: kind === "device" ? devicesKey : runnersAccessKey,
  })
}
