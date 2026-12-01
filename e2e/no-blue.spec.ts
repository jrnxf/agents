import { expect, test, type Page } from "@playwright/test"

import {
  baseURL,
  openScreen,
  screens,
  cancelRun,
  seedRuns,
  seedScreens,
  settle,
  themes,
  timeZone,
  type Ids,
} from "./support/audit"

test.use({ baseURL, timezoneId: timeZone })

// What counts as blue (spec 7: "No blue is in the UI").
//
// Hue: the HSL hue of the colour in sRGB is from 190 to 260 degrees. That
// span runs from cyan-blue to the violet next to blue, and it holds the
// blues of the browser: the focus ring, the link colour and the selection.
//
// Strength: the spread of the sRGB channels (largest minus smallest) is at
// least 0.04, that is 10 of 255 levels. A grey has a spread of 0, so the
// neutral theme (oklch with chroma 0) never counts. A spread below 0.04 is a
// grey with a slight cast, which no viewer calls blue. This limit is a
// judgement, not a measured value: no study sets it. HSL saturation would
// be worse here, because it blows up near black and near white where the
// spread is tiny.
//
// A colour with alpha 0 paints nothing and is skipped. Any other alpha counts,
// because a faint blue still tints what is under it.
const HUE_FROM = 190
const HUE_TO = 260
const MIN_SPREAD = 0.04

type Hit = { where: string; property: string; value: string }

// Runs in the page. It reads the computed colours of every element and of
// its ::before, ::after, ::marker and ::placeholder (::selection is read
// from pixels, see the last test, because Chrome gives no stable computed
// style for it), and
// returns those that are blue.
function findBlue(args: {
  root: string | null
  hueFrom: number
  hueTo: number
  minSpread: number
}): Hit[] {
  const { hueFrom, hueTo, minSpread } = args
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!

  type Rgb = [number, number, number, number]
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  const toSrgb = (c: number) =>
    c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  const number = (token: string, scale = 1) =>
    token.endsWith("%") ? (parseFloat(token) / 100) * scale : parseFloat(token)

  function oklab(L: number, a: number, b: number, alpha: number): Rgb {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
    const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
    const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3)
    return [
      clamp(toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
      clamp(toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
      clamp(toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
      alpha,
    ]
  }

  // One colour as sRGB with each channel from 0 to 1, or null.
  function parse(text: string): Rgb | null {
    const match = /^([a-z-]+)\((.*)\)$/.exec(text.trim())
    if (match) {
      const fn = match[1]!
      const [body, alphaText] = match[2]!.split("/").map((p) => p.trim())
      const alpha = alphaText === undefined ? 1 : number(alphaText)
      const parts = body!.split(/[\s,]+/).filter(Boolean)
      if (fn === "rgb" || fn === "rgba") {
        const [r, g, b] = parts.map((p) => number(p, 255) / 255) as [
          number,
          number,
          number,
        ]
        const fourth = parts[3] === undefined ? alpha : number(parts[3])
        return [r, g, b, fourth]
      }
      if (fn === "oklch") {
        const L = number(parts[0]!)
        const C = number(parts[1]!, 0.4)
        const H =
          parts[2] === "none" ? 0 : (parseFloat(parts[2]!) * Math.PI) / 180
        return oklab(L, C * Math.cos(H), C * Math.sin(H), alpha)
      }
      if (fn === "oklab") {
        return oklab(
          number(parts[0]!),
          number(parts[1]!, 0.4),
          number(parts[2]!, 0.4),
          alpha
        )
      }
      if (
        fn === "color" &&
        (parts[0] === "srgb" || parts[0] === "display-p3")
      ) {
        // Display P3 is read as sRGB. The hue changes by a few degrees only.
        const [r, g, b] = parts.slice(1, 4).map((p) => number(p)) as [
          number,
          number,
          number,
        ]
        return [r, g, b, alpha]
      }
    }
    // Any other form (lab, hsl, a keyword): let the browser convert it.
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = "#000"
    ctx.fillStyle = text
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
    return [r! / 255, g! / 255, b! / 255, a! / 255]
  }

  function isBlue(rgb: Rgb): boolean {
    const [r, g, b, alpha] = rgb
    if (alpha < 0.005) return false
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const spread = max - min
    if (spread < minSpread) return false
    let hue: number
    if (max === r) hue = ((g - b) / spread) % 6
    else if (max === g) hue = (b - r) / spread + 2
    else hue = (r - g) / spread + 4
    hue = (hue * 60 + 360) % 360
    return hue >= hueFrom && hue <= hueTo
  }

  // The colours inside a computed value: functions, hex and keywords.
  const colorToken =
    /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]{3,8}\b|\b(?:blue|navy|royalblue|dodgerblue|cornflowerblue|skyblue|steelblue|deepskyblue|lightskyblue|lightblue|mediumblue|darkblue|cadetblue|slateblue|indigo|cyan|aqua|teal|turquoise|highlight|linktext|activetext|visitedtext|accentcolor|accentcolortext|-webkit-link|-webkit-activelink|-webkit-focus-ring-color)\b/gi

  const colorProps = [
    "color",
    "background-color",
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
    "outline-color",
    "text-decoration-color",
    "caret-color",
    "column-rule-color",
    "text-emphasis-color",
    "-webkit-text-stroke-color",
    "accent-color",
    "scrollbar-color",
    "fill",
    "stroke",
    "stop-color",
    "flood-color",
    "lighting-color",
    // Values that hold colours among other things.
    "box-shadow",
    "text-shadow",
    "background-image",
    "border-image-source",
    "filter",
    "mask-image",
  ]
  // The keywords that mean "the colour of the element" and not a colour.
  const skip = new Set(["", "none", "auto", "currentcolor", "normal"])

  const hits: Hit[] = []
  const seen = new Set<string>()
  const describe = (el: Element, pseudo: string) => {
    const id = el.id ? `#${el.id}` : ""
    const slot = el.getAttribute("data-slot")
    const cls = (el.getAttribute("class") ?? "").split(/\s+/).slice(0, 3)
    return `${el.tagName.toLowerCase()}${id}${slot ? `[data-slot=${slot}]` : ""}${cls[0] ? "." + cls.join(".") : ""}${pseudo}`
  }

  function read(el: Element, pseudo: string) {
    const style = getComputedStyle(el, pseudo || null)
    for (const property of colorProps) {
      const value = style.getPropertyValue(property).trim()
      if (skip.has(value.toLowerCase())) continue
      for (const token of value.match(colorToken) ?? []) {
        const rgb = parse(token)
        if (rgb && isBlue(rgb)) {
          const key = `${describe(el, pseudo)}|${property}|${token}`
          if (seen.has(key)) continue
          seen.add(key)
          hits.push({
            where: describe(el, pseudo),
            property,
            value: token,
          })
        }
      }
    }
  }

  const pseudos = ["", "::before", "::after", "::marker", "::placeholder"]
  const roots = args.root
    ? [...document.querySelectorAll(args.root)]
    : [document.documentElement]
  for (const root of roots) {
    for (const el of [root, ...root.querySelectorAll("*")]) {
      for (const pseudo of pseudos) read(el, pseudo)
    }
  }
  return hits
}

async function scan(page: Page, label: string, root: string | null = null) {
  const hits = await page.evaluate(findBlue, {
    root,
    hueFrom: HUE_FROM,
    hueTo: HUE_TO,
    minSpread: MIN_SPREAD,
  })
  expect(hits, `${label} has blue colours`).toEqual([])
}

/**
 * Presses Tab through the page. After each key the focused element has its
 * focus ring on, and the scan reads its colours. A page with no ring colour
 * of its own would show the blue ring of the browser here.
 */
async function scanFocus(page: Page, label: string) {
  const reached = new Set<string>()
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press("Tab")
    const id = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return null
      return `${el.tagName}|${el.textContent?.slice(0, 20)}|${el.getAttribute("aria-label")}`
    })
    if (id === null) break
    if (reached.has(id) && reached.size > 3) {
      // The focus came round to an element that it had.
      await page.evaluate(() =>
        document
          .querySelectorAll("[data-audit-focus]")
          .forEach((el) => el.removeAttribute("data-audit-focus"))
      )
      break
    }
    reached.add(id)
    await scan(page, `${label}, focus ${id}`, "[data-audit-focus]")
    await page.evaluate(() =>
      document
        .querySelectorAll("[data-audit-focus]")
        .forEach((el) => el.removeAttribute("data-audit-focus"))
    )
  }
  expect(reached.size, `${label} has no control to focus`).toBeGreaterThan(0)
}

// The scan must see blue. This page paints blue in each way that the scan
// reads, and the browser draws an unstyled link in its own blue.
test("the scan finds each kind of blue", async ({ page }) => {
  await page.setContent(`
    <style>
      #a { color: oklch(0.6 0.2 250) }
      #b { background-color: rgb(0 0 255 / 0.1) }
      #c { box-shadow: 0 0 0 3px color-mix(in oklab, oklch(0.7 0.15 240) 50%, transparent) }
      #d { outline: 2px solid #0a84ff }
      #e::before { content: "x"; color: hsl(215 80% 50%) }
      #f { background-image: linear-gradient(red, #3b82f6) }
      #g { border: 1px solid lab(50 0 -60) }
    </style>
    <p id="a">a</p><p id="b">b</p><p id="c">c</p><p id="d">d</p>
    <p id="e">e</p><p id="f">f</p><p id="g">g</p><a href="#">link</a>
    <p id="grey" style="color: oklch(0.5 0 0); background: oklch(0.97 0 0)">x</p>
    <p id="red" style="color: oklch(0.55 0.21 27)">x</p>
  `)
  const hits = await page.evaluate(findBlue, {
    root: "body",
    hueFrom: HUE_FROM,
    hueTo: HUE_TO,
    minSpread: MIN_SPREAD,
  })
  const found = new Set(hits.map((hit) => hit.where))
  for (const id of ["a", "b", "c", "d", "e::before", "f", "g"]) {
    expect(
      [...found].some((where) => where.includes(`#${id}`)),
      id
    ).toBe(true)
  }
  expect([...found].some((where) => where.startsWith("a"))).toBe(true)
  expect([...found].some((where) => where.includes("#grey"))).toBe(false)
  expect([...found].some((where) => where.includes("#red"))).toBe(false)
})

let ids: Ids
test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL })
  ids = await seedRuns(request)
  await request.dispose()
})
test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL })
  await cancelRun(request, ids.waiting.id)
  await request.dispose()
})

for (const theme of themes) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme })

    for (const screen of screens) {
      for (const width of screen.widths) {
        test(`${screen.name} at ${width} px has no blue`, async ({ page }) => {
          await seedScreens(page)
          await page.setViewportSize({ width, height: 844 })
          await openScreen(page, screen, ids)
          await scan(page, `${screen.name} at ${width} px`)
          // The focus rings.
          await scanFocus(page, `${screen.name} at ${width} px`)
          // A phone has no hover, so only a wide screen scans the hover
          // colours. Handles, so a control that the live page replaces is
          // skipped.
          if (width < 768) return
          const controls = (
            await page.locator("a:visible, button:visible").elementHandles()
          ).slice(0, 40)
          for (const [i, control] of controls.entries()) {
            const marked = await control
              .hover({ timeout: 1000 })
              .then(() =>
                control.evaluate((el) =>
                  (el as Element).setAttribute("data-audit-focus", "")
                )
              )
              .then(
                () => true,
                () => false
              )
            if (!marked) continue
            await scan(page, `${screen.name}, hover ${i}`, "[data-audit-focus]")
            await control.evaluate((el) =>
              (el as Element).removeAttribute("data-audit-focus")
            )
          }
        })
      }
    }

    test("the command menu has no blue", async ({ page }) => {
      await seedScreens(page)
      await openScreen(page, screens[0]!, ids)
      await page.keyboard.press("ControlOrMeta+k")
      await expect(page.getByRole("option").first()).toBeVisible()
      await settle(page)
      await scan(page, "the command menu")
      await page.keyboard.press("ArrowDown")
      await scan(page, "the command menu, an item highlighted")
    })

    test("the start dialog has no blue", async ({ page }) => {
      await seedScreens(page)
      await openScreen(page, screens[0]!, ids)
      await page.getByRole("button", { name: "Start a run" }).click()
      await expect(page.getByRole("dialog")).toBeVisible()
      await settle(page)
      await scan(page, "the start dialog")
      await scanFocus(page, "the start dialog")
    })

    test("the sidebar sheet has no blue", async ({ page }) => {
      await seedScreens(page)
      await page.setViewportSize({ width: 390, height: 844 })
      await openScreen(page, screens[0]!, ids)
      await page.getByRole("button", { name: "Open the menu" }).first().click()
      await expect(page.locator("[data-slot=sidebar-sheet]")).toBeVisible()
      await settle(page)
      await scan(page, "the sidebar sheet")
    })

    test("the menus of the Runs screen have no blue", async ({ page }) => {
      await seedScreens(page)
      await openScreen(
        page,
        screens.find((s) => s.name === "runs")!,
        ids
      )
      await page.getByRole("button", { name: /^Agent/ }).click()
      await expect(page.getByRole("menu")).toBeVisible()
      await settle(page)
      await scan(page, "the agent menu")
    })

    test("a selected text has no blue", async ({ page }) => {
      await seedScreens(page)
      await openScreen(page, screens[0]!, ids)
      // The highlight of a selection has no stable computed style, so the
      // test reads the pixels of the selected line. The letters are hidden
      // for this read. Some Linux systems (Ubuntu is one) smooth text for the
      // colour stripes of a screen, which puts blue edges on black letters,
      // and those come from the font settings of the machine. The scans above
      // read the colour of the letters. A text colour of ::selection still
      // shows, because it wins over this rule.
      await page.addStyleTag({
        content: "main :is(h1, h2, h3) { color: transparent !important }",
      })
      const box = await page.evaluate(() => {
        const heading = document.querySelector("main h1, main h2, main h3")!
        const range = document.createRange()
        range.selectNodeContents(heading)
        const selection = getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        const { x, y, width, height } = range.getBoundingClientRect()
        return { x, y, width, height }
      })
      const shot = await page.screenshot({ clip: box })
      const found = await page.evaluate(
        async ({ data, hueFrom, hueTo, minSpread }) => {
          const image = new Image()
          image.src = `data:image/png;base64,${data}`
          await image.decode()
          const canvas = document.createElement("canvas")
          canvas.width = image.width
          canvas.height = image.height
          const ctx = canvas.getContext("2d")!
          ctx.drawImage(image, 0, 0)
          const { data: px } = ctx.getImageData(
            0,
            0,
            canvas.width,
            canvas.height
          )
          let blue = 0
          for (let i = 0; i < px.length; i += 4) {
            const [r, g, b] = [px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255]
            const max = Math.max(r, g, b)
            const spread = max - Math.min(r, g, b)
            if (spread < minSpread) continue
            let hue: number
            if (max === r) hue = ((g - b) / spread) % 6
            else if (max === g) hue = (b - r) / spread + 2
            else hue = (r - g) / spread + 4
            hue = (hue * 60 + 360) % 360
            if (hue >= hueFrom && hue <= hueTo) blue++
          }
          return blue
        },
        {
          data: shot.toString("base64"),
          hueFrom: HUE_FROM,
          hueTo: HUE_TO,
          minSpread: MIN_SPREAD,
        }
      )
      expect(found, "blue pixels in a selected heading").toBe(0)
    })
  })
}
