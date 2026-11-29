import { expect, test } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
test.use({ baseURL: process.env.E2E_BASE_URL })

// iOS takes the Home Screen icon only from an apple-touch-icon PNG. It does
// not use an SVG icon or the manifest icons.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect([...bytes.subarray(0, 8)]).toEqual(PNG)
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

test("the page links a 180 px apple-touch-icon PNG", async ({
  page,
  request,
}) => {
  await page.goto("/")
  const link = page.locator('link[rel="apple-touch-icon"]')
  await expect(link).toHaveAttribute("href", "/apple-touch-icon.png")
  const response = await request.get("/apple-touch-icon.png")
  expect(response.ok()).toBe(true)
  expect(response.headers()["content-type"]).toContain("image/png")
  expect(pngSize(await response.body())).toEqual({ width: 180, height: 180 })
})

test("the manifest lists 192 and 512 px PNG icons that are served", async ({
  request,
}) => {
  const manifest = (await (
    await request.get("/manifest.webmanifest")
  ).json()) as { icons: { src: string; sizes: string; type: string }[] }
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((i) => i.sizes === `${size}x${size}`)
    expect(icon?.type).toBe("image/png")
    const response = await request.get(icon!.src)
    expect(response.ok()).toBe(true)
    expect(pngSize(await response.body())).toEqual({
      width: size,
      height: size,
    })
  }
})
