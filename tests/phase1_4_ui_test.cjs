/**
 * Automated UI, Interaction & Visual Verification for Vela PDF Phases 1-4
 * Tests: Dark / AMOLED / Light themes, Inline Password Unlock, Hyperlinks & Selection/Drag safety,
 * Navigation History (Back/Forward + Alt+Arrow), Interactive AcroForm Overlays & Save Modal,
 * Visual Page Organizer Modal, Embedded Inspector & Signatures, and Resizable Split View.
 */
const { chromium } = require("playwright")
const { spawn } = require("child_process")
const fs = require("fs")
const path = require("path")

const TEST_PORT = 9588
const BASE_URL = `http://localhost:${TEST_PORT}`
const SCREENSHOT_DIR = path.join(__dirname, "screenshots")

if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
}

async function launchChromium() {
  for (const channel of [undefined, "msedge", "chrome"]) {
    try {
      return await chromium.launch({ headless: true, ...(channel ? { channel } : {}) })
    } catch {}
  }
  throw new Error("No Chromium/Edge/Chrome browser binary available for Playwright")
}

async function waitForServer(page, url) {
  for (let i = 0; i < 40; i += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 2000 })
      return
    } catch {
      await new Promise((r) => setTimeout(r, 350))
    }
  }
  throw new Error(`Timed out waiting for Vite preview server at ${url}`)
}

function installTauriMockScript() {
  window.__mockOpenedUris = []
  window.__mockSavedForms = []
  window.__mockUnlockTriggered = false

  const makeRenderedPageBuffer = (docId, pageIndex, scale) => {
    const w = Math.max(240, Math.round(595 * scale))
    const h = Math.max(320, Math.round(842 * scale))
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, w, h)

    // Subtle header rule and typographic layout for realistic preview
    ctx.fillStyle = "#0f172a"
    ctx.font = `600 ${Math.round(18 * scale)}px Georgia, serif`
    ctx.fillText(
      docId === "2"
        ? `Research Paper on Typography — Page ${pageIndex + 1}`
        : `Vela PDF Interactive Workspace — Page ${pageIndex + 1}`,
      Math.round(48 * scale),
      Math.round(72 * scale),
    )

    ctx.strokeStyle = "#cbd5e1"
    ctx.lineWidth = Math.max(1, scale)
    ctx.beginPath()
    ctx.moveTo(Math.round(48 * scale), Math.round(92 * scale))
    ctx.lineTo(w - Math.round(48 * scale), Math.round(92 * scale))
    ctx.stroke()

    ctx.fillStyle = "#334155"
    ctx.font = `${Math.round(11.5 * scale)}px system-ui, sans-serif`
    const lines = [
      "Section 1.2: Document Navigation, Form Fields & Embedded Verification",
      "Click internal destination links to jump cleanly with full Alt+Left/Right history.",
      "Hold and drag across text to select passages without triggering hyperlink navigation.",
    ]
    lines.forEach((line, idx) => {
      ctx.fillText(line, Math.round(48 * scale), Math.round((130 + idx * 24) * scale))
    })

    if (pageIndex === 0 && docId !== "2") {
      // Visual cues matching overlaid PDF link & form rects
      ctx.fillStyle = "#0284c7"
      ctx.fillText(
        "Jump to Section 3 (Page 3)  ↗",
        Math.round(48 * scale),
        Math.round(220 * scale),
      )
      ctx.fillText(
        "Open external reference: https://example.com",
        Math.round(270 * scale),
        Math.round(220 * scale),
      )

      ctx.fillStyle = "#1e293b"
      ctx.fillText("Applicant Name:", Math.round(48 * scale), Math.round(268 * scale))
      ctx.fillText("Project Notes:", Math.round(48 * scale), Math.round(328 * scale))
      ctx.fillText("Approve release checklist", Math.round(74 * scale), Math.round(437 * scale))
      ctx.fillText("Standard tier", Math.round(74 * scale), Math.round(473 * scale))
      ctx.fillText("Enterprise tier", Math.round(204 * scale), Math.round(473 * scale))
      ctx.fillText("Department (locked combo):", Math.round(48 * scale), Math.round(508 * scale))
      ctx.fillText("Authorized Signer:", Math.round(48 * scale), Math.round(574 * scale))
    }

    const rgba = ctx.getImageData(0, 0, w, h).data
    const out = new Uint8Array(8 + w * h * 4)
    const header = new DataView(out.buffer)
    header.setUint32(0, w, true)
    header.setUint32(4, h, true)
    for (let i = 0; i < rgba.length; i += 4) {
      out[8 + i] = rgba[i + 2]
      out[8 + i + 1] = rgba[i + 1]
      out[8 + i + 2] = rgba[i]
      out[8 + i + 3] = rgba[i + 3]
    }
    return out.buffer
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
  }

  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (cmd, args = {}) => {
      if (cmd === "consume_launch_queue") return []
      if (cmd === "get_db_url") return null
      if (cmd.startsWith("plugin:sql|")) {
        throw new Error("Mock browser fallback to localStorage")
      }
      if (cmd.startsWith("plugin:event|")) return 1
      if (cmd === "plugin:window|is_fullscreen") return false
      if (cmd.startsWith("plugin:window|")) return null

      if (cmd === "pdf_inspect_path") {
        const p = String(args.path || "Document.pdf")
        return {
          path: p,
          name: p.split(/[\\/]/).pop() || "Document.pdf",
          size: 1456128,
          modifiedAt: 1700000000,
        }
      }

      if (cmd === "pdf_open") {
        const isSecondDoc =
          /Typography|research-paper|mock-sample-2/i.test(`${args.path || ""} ${args.id || ""}`) ||
          args.id === window.__secondaryDocId
        if (isSecondDoc) {
          window.__secondaryDocId = args.id
        } else if (!window.__primaryDocId) {
          window.__primaryDocId = args.id
        }
        const forceLocked = window.localStorage.getItem("vela:testRequirePassword") === "1"
        if (forceLocked && !isSecondDoc) {
          if (!args.password) {
            throw "PASSWORD_PROTECTED: This document requires a password"
          }
          if (args.password !== "secret123") {
            throw "INCORRECT_PASSWORD: The entered password is incorrect"
          }
        }
        return { id: args.id, num_pages: isSecondDoc ? 12 : 5 }
      }

      if (cmd === "pdf_close") return null
      if (cmd === "pdf_get_page_meta") return { width: 595, height: 842 }

      if (cmd === "pdf_render_page") {
        const isSecond = args.id === window.__secondaryDocId
        return makeRenderedPageBuffer(
          isSecond ? "2" : "1",
          Number(args.pageIndex || 0),
          Number(args.scale || 1),
        )
      }

      if (cmd === "pdf_render_thumbnail") {
        const isSecond = /Typography|research-paper|mock-sample-2/i.test(String(args.path || ""))
        const forceLocked = window.localStorage.getItem("vela:testRequirePassword") === "1"
        if (forceLocked && !isSecond) {
          throw "PASSWORD_PROTECTED"
        }
        const maxWidth = Number(args.maxWidth || 160)
        const scale = Math.max(0.25, maxWidth / 595)
        return makeRenderedPageBuffer(
          isSecond ? "2" : "1",
          Number(args.pageIndex || 0),
          scale,
        )
      }

      if (cmd === "pdf_get_outline") {
        return [
          { title: "1. Overview & Architecture", page_index: 0, level: 0 },
          { title: "2. Form Processing", page_index: 1, level: 0 },
          { title: "3. Navigation & Links", page_index: 2, level: 0 },
        ]
      }

      if (cmd === "pdf_get_text_layer") {
        const p = Number(args.pageIndex || 0)
        return [
          {
            id: `${args.id}:native:${p}:0`,
            text: "Jump to Section 3 (Page 3)",
            x: 48,
            y: 620,
            width: 175,
            height: 16,
            source: "native",
          },
          {
            id: `${args.id}:native:${p}:1`,
            text: "Vela PDF precision rendering text layer sample.",
            x: 48,
            y: 710,
            width: 310,
            height: 16,
            source: "native",
          },
        ]
      }

      if (cmd === "pdf_get_ocr_text_layer") return []

      if (cmd === "pdf_get_page_links") {
        if (Number(args.pageIndex) !== 0 || args.id === window.__secondaryDocId) return []
        return [
          {
            x: 46,
            y: 616,
            width: 185,
            height: 20,
            kind: "page",
            target_page: 3,
            uri: null,
          },
          {
            x: 268,
            y: 616,
            width: 240,
            height: 20,
            kind: "uri",
            target_page: null,
            uri: "https://example.com",
          },
        ]
      }

      if (cmd === "pdf_open_external_uri") {
        window.__mockOpenedUris.push(args.uri)
        return null
      }

      if (cmd === "pdf_get_page_form_fields") {
        if (Number(args.pageIndex) !== 0 || args.id === window.__secondaryDocId) return []
        return [
          {
            annotation_index: 10,
            name: "Applicant Name",
            field_type: "text",
            x: 48,
            y: 536,
            width: 240,
            height: 26,
            value: "A R Muhammad Rayhan",
            default_value: "",
            multiline: false,
            checked: false,
            read_only: false,
            required: true,
            group_value: null,
            options: [],
          },
          {
            annotation_index: 11,
            name: "Project Notes",
            field_type: "text",
            x: 48,
            y: 444,
            width: 340,
            height: 56,
            value: "Phase 3 AcroForm verification",
            default_value: "",
            multiline: true,
            checked: false,
            read_only: false,
            required: false,
            group_value: null,
            options: [],
          },
          {
            annotation_index: 12,
            name: "Approve release",
            field_type: "checkbox",
            x: 48,
            y: 400,
            width: 18,
            height: 18,
            value: "Off",
            default_value: "Off",
            multiline: false,
            checked: false,
            read_only: false,
            required: false,
            group_value: null,
            options: [],
          },
          {
            annotation_index: 13,
            name: "plan_tier",
            field_type: "radio",
            x: 48,
            y: 364,
            width: 18,
            height: 18,
            value: "Standard",
            default_value: "Standard",
            multiline: false,
            checked: true,
            read_only: false,
            required: false,
            group_value: "Standard",
            options: [],
          },
          {
            annotation_index: 14,
            name: "plan_tier",
            field_type: "radio",
            x: 178,
            y: 364,
            width: 18,
            height: 18,
            value: "Enterprise",
            default_value: "Standard",
            multiline: false,
            checked: false,
            read_only: false,
            required: false,
            group_value: "Enterprise",
            options: [],
          },
          {
            annotation_index: 15,
            name: "Department",
            field_type: "combobox",
            x: 48,
            y: 296,
            width: 210,
            height: 26,
            value: "Engineering",
            default_value: "Engineering",
            multiline: false,
            checked: false,
            read_only: true,
            required: false,
            group_value: null,
            options: [
              { index: 0, label: "Engineering", selected: true },
              { index: 1, label: "Design", selected: false },
            ],
          },
          {
            annotation_index: 16,
            name: "Authorized Signer",
            field_type: "signature",
            x: 48,
            y: 220,
            width: 220,
            height: 36,
            value: "",
            default_value: "",
            multiline: false,
            checked: false,
            read_only: false,
            required: false,
            group_value: null,
            options: [],
          },
        ]
      }

      if (cmd === "pdf_save_form_fields") {
        window.__mockSavedForms.push(args)
        return {
          id: args.id,
          num_pages: 5,
          skipped_fields: ["Department (read-only)"],
        }
      }

      if (cmd === "pdf_inspect_document") {
        return {
          annotations: [
            {
              page_number: 1,
              annotation_index: 1,
              annotation_type: "Text",
              contents: "Verify coordinate mapping on zoomed viewports. Popup reply: Verified by QA.",
              creator: "Elena Vance",
              modification_date: "2026-11-12T10:15:00Z",
              creation_date: "2026-11-12T10:00:00Z",
              x: 110,
              y: 660,
              width: 24,
              height: 24,
              color_hex: "#fbbf24",
            },
            {
              page_number: 2,
              annotation_index: 2,
              annotation_type: "Highlight",
              contents: "Atomic writes prevent partial output files on failure.",
              creator: "Marcus Chen",
              modification_date: "2026-11-13T16:40:00Z",
              creation_date: "2026-11-13T16:40:00Z",
              x: 48,
              y: 700,
              width: 280,
              height: 18,
              color_hex: "#38bdf8",
            },
          ],
          signatures: [
            {
              page_number: 1,
              field_name: "Authorized Signer",
              has_appearance: true,
              reason: "Document release approval",
              signing_date: "2026-11-14T11:30:00Z",
              mdp_permission: "NoChangesAllowed",
              byte_length: 4096,
              modified_date: "2026-11-14T11:30:00Z",
              status_label: "Signature dictionary present (metadata only)",
            },
          ],
        }
      }

      if (cmd === "pdf_search") return []
      return null
    },
  }
}

async function runSuite() {
  const server = spawn(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["vite", "preview", "--port", String(TEST_PORT), "--strictPort"],
    { cwd: path.resolve(__dirname, ".."), stdio: "ignore", shell: true },
  )

  const browser = await launchChromium()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await page.addInitScript(installTauriMockScript)

  const pageErrors = []
  page.on("pageerror", (err) => {
    pageErrors.push(err.message)
    console.error("PAGE ERROR:", err.message)
  })

  let failures = 0
  const check = (name, passed, details = "") => {
    console.log(`  ${passed ? "ok  " : "FAIL"} ${name}${details ? ` (${details})` : ""}`)
    if (!passed) failures += 1
  }

  try {
    await waitForServer(page, BASE_URL)
    await page.waitForTimeout(900)

    // 1. Test AMOLED theme on Dashboard & Reader
    console.log("\n[1/6] Testing AMOLED & Light themes...")
    await page.evaluate(() => {
      localStorage.setItem("vela:themeMode", "dark")
      localStorage.setItem("vela:amoled", "true")
      localStorage.removeItem("vela:testRequirePassword")
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForTimeout(900)

    const isAmoled = await page.evaluate(() =>
      document.documentElement.classList.contains("amoled"),
    )
    check("AMOLED class applied to documentElement", isAmoled)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "30-amoled-dashboard.png") })

    // Open Reader -> verify AMOLED reader
    await page.locator("button:has-text('Resume Reading')").first().click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "31-amoled-reader.png") })

    // Switch back to regular Dark mode for balanced dark verification
    await page.evaluate(() => {
      localStorage.setItem("vela:amoled", "false")
      localStorage.setItem("vela:themeMode", "dark")
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForTimeout(1000)

    // 2. Password Protection & Unlock UI
    console.log("\n[2/6] Testing Inline Password Unlock...")
    await page.evaluate(() => {
      localStorage.setItem("vela:testRequirePassword", "1")
      localStorage.removeItem("vela:mock_storage")
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForTimeout(900)
    await page.waitForSelector('[data-encrypted-thumbnail="true"]', { timeout: 5000 })
    check(
      "encrypted PDF displays dedicated lock cover on Dashboard",
      (await page.locator('[data-encrypted-thumbnail="true"]').count()) >= 1,
    )
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "31b-encrypted-dashboard.png") })
    await page.locator("button:has-text('Resume Reading')").first().click()
    await page.waitForTimeout(900)

    const pwDialog = page.locator('[aria-label="Unlock password-protected PDF"]')
    check("inline password unlock UI rendered", (await pwDialog.count()) === 1)
    check(
      "bottom HUD hidden while document is password-locked",
      (await page.locator('button[title*="Zoom in"]').count()) === 0,
    )
    check(
      "document-only toolbar controls hidden while locked",
      (await page.locator('button[title="Organize pages (reorder, rotate, split, merge)"]').count()) === 0,
    )

    const pwInput = page.locator('input[aria-label="Document password"]')
    check("password input masked by default", (await pwInput.getAttribute("type")) === "password")

    await page.locator('button[aria-label="Show password"]').click()
    check("show password toggles to text", (await pwInput.getAttribute("type")) === "text")
    await page.locator('button[aria-label="Hide password"]').click()
    check("hide password restores password masking", (await pwInput.getAttribute("type")) === "password")

    // Wrong password attempt
    await pwInput.fill("wrong-pass")
    await pwInput.press("Enter")
    await page.waitForTimeout(450)
    const errorVisible = await page.evaluate(() =>
      /incorrect password/i.test(document.body.innerText),
    )
    check("incorrect password shows inline error without closing tab", errorVisible && (await pwDialog.count()) === 1)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "33-password-unlock-error.png") })

    // Correct password unlock
    await pwInput.fill("secret123")
    await pwInput.press("Enter")
    await page.waitForTimeout(1200)
    check("correct password unlocks document into reader", (await pwDialog.count()) === 0)
    await page.evaluate(() => localStorage.removeItem("vela:testRequirePassword"))

    // 3. Hyperlinks, Navigation History & Interactive Forms
    console.log("\n[3/6] Testing Hyperlinks, Navigation History & AcroForm Controls...")
    const textField = page.locator('input[aria-label="Applicant Name"]').first()
    const checkBox = page.locator('input[aria-label="Approve release"]').first()
    check("AcroForm text field and checkbox mounted on page", (await textField.count()) === 1 && (await checkBox.count()) === 1)

    await textField.fill("Dr. A. R. Rayhan")
    await checkBox.click()
    await page.waitForTimeout(250)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "34-forms-and-links-overlay.png") })

    const saveFormBtn = page.locator('button[title="Save filled or flattened form PDF"]').first()
    const saveFormText = await saveFormBtn.innerText().catch(() => "")
    check("Save Form badge tracks edited fields", saveFormText.includes("Save Form"))

    // Open Save Form modal & inspect
    await saveFormBtn.click()
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "35-save-form-modal.png") })
    await page.keyboard.press("Escape")
    await page.waitForTimeout(250)

    // Switch to Highlighter and assert form/link pointer isolation
    await page.keyboard.press("h")
    await page.waitForTimeout(200)
    const fieldPointerEventsWhileHighlighting = await textField.evaluate(
      (el) => getComputedStyle(el).pointerEvents,
    )
    check(
      "annotation tool disables form pointer interception",
      fieldPointerEventsWhileHighlighting === "none",
      fieldPointerEventsWhileHighlighting,
    )
    await page.keyboard.press("v")
    await page.waitForTimeout(200)

    // Verify unified spatial drag selection keeps highlight rects rendered and opens popover
    const bodyTextSpan = page.locator(".textLayer [data-segment-index]").nth(1)
    const spanBox = await bodyTextSpan.boundingBox()
    if (spanBox) {
      await page.mouse.move(spanBox.x + 4, spanBox.y + spanBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(spanBox.x + Math.min(180, spanBox.width - 4), spanBox.y + spanBox.height / 2, { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(220)
    }
    const highlightRects = await page.locator(".text-selection-highlight").count()
    const selectionPopoverCount = await page.locator('[data-selection-popover="true"]').count()
    check(
      "Spatial drag selection renders persistent .text-selection-highlight and popover",
      highlightRects >= 1 && selectionPopoverCount === 1,
      `rects=${highlightRects}, popover=${selectionPopoverCount}`,
    )
    await page.keyboard.press("Escape")
    await page.waitForTimeout(150)
    const clearedHighlights = await page.locator(".text-selection-highlight").count()
    check("Escape clears spatial selection highlight", clearedHighlights === 0, `remaining=${clearedHighlights}`)

    // Test external link & internal link + drag safety
    const extLink = page.locator('[aria-label*="example.com"]').first()
    const intLink = page.locator('[aria-label*="Page 3"]').first()
    check("internal and external links mounted", (await intLink.count()) === 1 && (await extLink.count()) === 1)

    // Drag across internal link (> 10px) -> must NOT navigate away from page 1
    const linkBox = await intLink.boundingBox()
    if (linkBox) {
      await page.mouse.move(linkBox.x + 4, linkBox.y + linkBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(linkBox.x + 60, linkBox.y + linkBox.height / 2, { steps: 5 })
      await page.mouse.up()
      await page.waitForTimeout(200)
    }
    await page.evaluate(() => window.getSelection()?.removeAllRanges())

    // Test safe external link click
    await extLink.click()
    await page.waitForTimeout(200)
    const openedUris = await page.evaluate(() => window.__mockOpenedUris || [])
    check("external https link invokes pdf_open_external_uri", openedUris.includes("https://example.com"))

    // Now clean click internal link -> navigates to page 3
    if (linkBox) {
      await intLink.click()
      await page.waitForTimeout(450)
    }
    // Wake auto-hiding top toolbar and verify arrow pill is removed while Alt+Left/Right still work
    await page.mouse.move(200, 56)
    await page.waitForTimeout(450)
    const backHistBtn = page.locator('button[aria-label="Back in navigation history"]')
    const fwdHistBtn = page.locator('button[aria-label="Forward in navigation history"]')
    check(
      "top-left Back/Forward history pill removed from toolbar",
      (await backHistBtn.count()) === 0 && (await fwdHistBtn.count()) === 0,
    )
    const readCurrentPage = async () =>
      page.evaluate(() => {
        const inputs = Array.from(document.querySelectorAll("input.font-mono"))
        return inputs.length > 0 ? inputs[inputs.length - 1].value : ""
      })
    const pageAfterLink = await readCurrentPage()
    check("internal link navigated to page 3", pageAfterLink === "3", `page=${pageAfterLink}`)
    await page.keyboard.press("Alt+ArrowLeft")
    await page.waitForTimeout(350)
    const pageAfterBack = await readCurrentPage()
    check("Alt+ArrowLeft navigates Back to page 1", pageAfterBack === "1", `page=${pageAfterBack}`)
    await page.keyboard.press("Alt+ArrowRight")
    await page.waitForTimeout(350)
    const pageAfterFwd = await readCurrentPage()
    check("Alt+ArrowRight advances Forward to page 3", pageAfterFwd === "3", `page=${pageAfterFwd}`)

    // 4. Visual Page Organizer Modal
    console.log("\n[4/6] Testing Visual Page Organizer Modal...")
    await page.mouse.move(720, 56)
    await page.waitForTimeout(350)
    await page.locator('button[title="Organize pages (reorder, rotate, split, merge)"]').click()
    await page.waitForTimeout(700)
    const organizerDialog = page.locator('[role="dialog"][aria-label*="Organize"]')
    check("Page Organizer dialog opened", (await organizerDialog.count()) >= 1)

    const thumbCards = organizerDialog.locator('[data-organizer-page-uid]')
    await thumbCards.nth(0).click()
    await thumbCards.nth(1).click({ modifiers: ["Control"] })
    await page.waitForTimeout(200)
    const selectedText = await organizerDialog.evaluate((el) => el.innerText)
    check("Page Organizer supports multi-selection", selectedText.includes("2 selected"))

    const rotateRightBtn = organizerDialog.locator('button[title="Rotate selected right 90°"]').first()
    if (await rotateRightBtn.count()) {
      await rotateRightBtn.click()
      await page.waitForTimeout(200)
    }

    // Test smooth pointer drag-and-drop reordering in Page Organizer (drag card #3 onto card #1)
    await thumbCards.nth(2).click()
    await page.waitForTimeout(150)
    const card0Box = await thumbCards.nth(0).boundingBox()
    const card2Box = await thumbCards.nth(2).boundingBox()
    if (card0Box && card2Box) {
      await page.mouse.move(card2Box.x + card2Box.width / 2, card2Box.y + card2Box.height / 2)
      await page.mouse.down()
      await page.mouse.move(card0Box.x + card0Box.width * 0.35, card0Box.y + card0Box.height * 0.5, {
        steps: 10,
      })
      await page.mouse.up()
      await page.waitForTimeout(250)
    }
    const firstCardAfterDrag = await thumbCards.nth(0).innerText()
    check(
      "Page Organizer smooth pointer drag reorders pages",
      firstCardAfterDrag.includes("was p.3"),
      firstCardAfterDrag.replace(/\s+/g, " ").trim(),
    )

    // Select last page alone and remove it from sequence
    await thumbCards.nth(4).click()
    await page.waitForTimeout(150)
    const deleteBtn = organizerDialog.locator('button[title="Delete selected pages"]').first()
    await deleteBtn.click()
    await page.waitForTimeout(250)
    check("Delete selected removes page from sequence", (await thumbCards.count()) === 4)

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "36-page-organizer-dark.png") })
    await page.keyboard.press("Escape")
    await page.waitForTimeout(300)

    // 4b. Organize Icon Distinction & Continuous Mode Zoom Stability
    console.log("\n[4b/6] Testing Organize Icon & Continuous Mode Zoom Stability...")
    await page.mouse.move(720, 56)
    await page.waitForTimeout(250)
    const organizePathCount = await page
      .locator('button[title="Organize pages (reorder, rotate, split, merge)"] svg path')
      .count()
    check(
      "Organize Pages icon uses layered document paths instead of 2x2 grid",
      organizePathCount >= 3,
      `paths=${organizePathCount}`,
    )

    await page.locator('[data-menu-trigger="view"]').first().click()
    await page.waitForTimeout(200)
    await page
      .locator('[data-menu-container="view"] button')
      .filter({ hasText: /^Continuous/ })
      .first()
      .click()
    await page.waitForTimeout(450)

    await page.keyboard.press("Control+g")
    await page.waitForTimeout(150)
    await page.keyboard.type("3")
    await page.keyboard.press("Enter")
    await page.waitForTimeout(550)

    const measurePageCard = async (pageIdx) =>
      page.evaluate((idx) => {
        const card = document.querySelector(`[data-page-index="${idx}"]`)
        if (!card) return null
        const rect = card.getBoundingClientRect()
        const canvas = card.querySelector("canvas")
        const surface = card.querySelector(".annotation-surface")
        return {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          canvasWidth: canvas ? canvas.width : 0,
          canvasHeight: canvas ? canvas.height : 0,
          surfaceBg: surface ? getComputedStyle(surface).backgroundColor : "",
        }
      }, pageIdx)

    const page3Before = await measurePageCard(2)
    check(
      "Continuous mode scrolled to and rendered page 3 before zoom",
      Boolean(
        page3Before &&
          page3Before.width > 100 &&
          page3Before.height > 100 &&
          page3Before.canvasWidth > 0 &&
          page3Before.bottom > 80 &&
          page3Before.top < 860,
      ),
      JSON.stringify(page3Before),
    )

    await page.mouse.move(720, 865)
    await page.waitForTimeout(250)
    const zoomInBtn = page.locator('button[title*="Zoom in"]').first()
    if (await zoomInBtn.count()) {
      await zoomInBtn.click()
      await page.waitForTimeout(180)
      await zoomInBtn.click()
      await page.waitForTimeout(220)
    }

    const p3Mid = await measurePageCard(2)
    if (p3Mid) {
      await page.mouse.move(p3Mid.left + p3Mid.width / 2, Math.max(180, Math.min(700, p3Mid.top + 120)))
      await page.keyboard.down("Control")
      await page.mouse.wheel(0, -180)
      await page.waitForTimeout(140)
      await page.mouse.wheel(0, -180)
      await page.keyboard.up("Control")
      await page.waitForTimeout(450)
    }

    const page3After = await measurePageCard(2)
    check(
      "Continuous mode zoom keeps page 3 mounted, visible, wider, and rendered without disappearing",
      Boolean(
        page3Before &&
          page3After &&
          page3After.width > page3Before.width + 20 &&
          page3After.height > page3Before.height + 20 &&
          page3After.canvasWidth > 0 &&
          page3After.bottom > 80 &&
          page3After.top < 860,
      ),
      `before=${JSON.stringify(page3Before)} after=${JSON.stringify(page3After)}`,
    )

    await page.mouse.move(720, 56)
    await page.waitForTimeout(250)
    await page.locator('[data-menu-trigger="view"]').first().click()
    await page.waitForTimeout(200)
    await page
      .locator('[data-menu-container="view"] button')
      .filter({ hasText: /^Single page/ })
      .first()
      .click()
    await page.waitForTimeout(350)

    // 5. Slim Resizable Left Sidebar (Pages & Bookmarks only) & Standalone Digital Signatures Modal
    console.log("\n[5/6] Testing Resizable Sidebar & Standalone Signature Modal...")
    const sidebarToggle = page.locator('button[title="Pages & Bookmarks (P)"]').first()
    await sidebarToggle.click()
    await page.waitForTimeout(300)

    const sidebarEl = page.locator('[data-reader-sidebar="true"]').first()
    const initialSidebarWidth = await sidebarEl.evaluate((el) => Math.round(el.getBoundingClientRect().width))
    check("Reader sidebar defaults to slim 184px width", initialSidebarWidth === 184, `got ${initialSidebarWidth}`)

    const sidebarTabInfo = await sidebarEl.evaluate((el) => {
      const buttons = Array.from(el.querySelectorAll('button')).slice(0, 3)
      const labels = buttons.map((b) => (b.textContent || "").trim())
      const headerEl = el.querySelector('[data-sidebar-header="true"]') || buttons[2]?.parentElement
      const headerRight = headerEl?.getBoundingClientRect().right ?? 0
      const rects = buttons.map((b) => b.getBoundingClientRect())
      const fits =
        rects.length === 3 &&
        rects[0].left >= 0 &&
        rects[2].right <= headerRight + 1 &&
        rects[1].left >= rects[0].right - 0.5 &&
        rects[2].left >= rects[1].right - 0.5
      return { labels, fits }
    })
    check(
      "Reader sidebar shows only Pages & Bookmarks (+ Close) without Markup/Outline",
      sidebarTabInfo.labels[0] === "Pages" &&
        sidebarTabInfo.labels[1] === "Bookmarks" &&
        sidebarTabInfo.fits,
      JSON.stringify(sidebarTabInfo),
    )

    // Verify dynamic thumbnail width fills slim sidebar cleanly
    const initialThumbWidth = await sidebarEl.locator("canvas").first().evaluate((el) => Math.round(el.getBoundingClientRect().width))
    check(
      "Thumbnails scale dynamically to fill slim sidebar",
      initialThumbWidth >= 145 && initialThumbWidth <= 165,
      `got ${initialThumbWidth}`,
    )

    // Drag resize handle right by +70px and verify width & thumbnails grow
    const resizeHandle = page.locator('[data-sidebar-resize-handle="true"]').first()
    const handleBox = await resizeHandle.boundingBox()
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 70, handleBox.y + handleBox.height / 2, { steps: 5 })
    await page.mouse.up()
    await page.waitForTimeout(200)
    const resizedSidebarWidth = await sidebarEl.evaluate((el) => Math.round(el.getBoundingClientRect().width))
    check("Dragging sidebar handle resizes sidebar smoothly", resizedSidebarWidth >= 240, `got ${resizedSidebarWidth}`)

    // Double-click handle resets sidebar width back to 184px
    const newHandleBox = await resizeHandle.boundingBox()
    await page.mouse.dblclick(newHandleBox.x + newHandleBox.width / 2, newHandleBox.y + newHandleBox.height / 2)
    await page.waitForTimeout(200)
    const resetSidebarWidth = await sidebarEl.evaluate((el) => Math.round(el.getBoundingClientRect().width))
    check("Double-clicking sidebar handle resets width to 184px", resetSidebarWidth === 184, `got ${resetSidebarWidth}`)

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "38-sidebar-slim.png") })

    // Close sidebar before Split View so Split View panes start uncluttered
    await page.locator('button[title="Close sidebar"]').first().click()
    await page.waitForTimeout(250)

    // 6. Resizable Split View & Light Theme Verification
    console.log("\n[6/6] Testing Split View & Light Theme...")
    // First open second document in library so we have 2 tabs ready for split comparison
    await page.locator('button[title="Back to library (Esc)"]').click()
    await page.waitForTimeout(450)
    const secondCard = page.getByText(/Research Paper on Typography/).first()
    await secondCard.click()
    await page.waitForTimeout(1000)

    const dockedHeaderOk = await page.evaluate(() => {
      const h = document.querySelector("header")
      if (!h) return false
      return getComputedStyle(h).position === "relative"
    })
    check("Top toolbar is docked in normal mode (no Page 1 overlap)", dockedHeaderOk)

    await page.locator('button[title="Side-by-side Split View"]').click()
    await page.waitForTimeout(900)

    const syncPillBtn = page.locator('button[title="Synchronize page navigation between left and right panes"]')
    const swapPillBtn = page.locator('header button[aria-label="Swap left and right PDFs"]').first()
    check(
      "Split View workspace controls rendered in header",
      (await syncPillBtn.count()) === 1 && (await swapPillBtn.count()) === 1,
    )

    const visibleHeaderCount = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("header")).filter((el) => {
        const st = window.getComputedStyle(el)
        const r = el.getBoundingClientRect()
        return st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity) > 0.1 && r.height > 8
      }).length
    })
    check("Split View renders single unified navigation bar", visibleHeaderCount === 1, `headers=${visibleHeaderCount}`)
    check(
      "Split View omits redundant 50/50 & duplicate Exit Split buttons",
      (await page.locator('button[title="Reset split to 50 / 50"]').count()) === 0 &&
        (await page.locator('button:has-text("Exit Split")').count()) === 0 &&
        (await page.locator('button[title="Exit Split View"]').count()) === 1,
    )

    const backBtnText = (await page.locator('button[title="Back to library (Esc)"]').first().innerText()).trim()
    check("Reader back button omits redundant filename", backBtnText.length === 0, `text="${backBtnText}"`)

    const tabOverflowOk = await page.evaluate(() => {
      const strip = document.querySelector('[data-tab-strip="true"]')
      if (!strip) return false
      return strip.scrollWidth <= strip.clientWidth + 1
    })
    check("Tab strip fits open documents without horizontal scrollbar", tabOverflowOk)

    const readSplitTabTitles = async () =>
      page.evaluate(() => {
        const tabs = Array.from(document.querySelectorAll('[data-tab-strip="true"] [role="tab"]'))
        let left = ""
        let right = ""
        for (const tab of tabs) {
          const text = (tab.textContent || "").trim()
          const title = tab.getAttribute("title") || text
          if (/^L·R/.test(text)) {
            left = title
            right = title
          } else if (/^L/.test(text)) {
            left = title
          } else if (/^R/.test(text)) {
            right = title
          }
        }
        return { left, right }
      })

    // Test Quick Swap swaps Left and Right tab badges cleanly
    const beforeSwap = await readSplitTabTitles()
    await swapPillBtn.click()
    await page.waitForTimeout(450)
    const afterSwap = await readSplitTabTitles()
    check(
      "Quick Swap swaps Left and Right documents",
      afterSwap.left === beforeSwap.right &&
        afterSwap.right === beforeSwap.left &&
        afterSwap.left !== beforeSwap.left,
      `(${beforeSwap.left}, ${beforeSwap.right}) -> (${afterSwap.left}, ${afterSwap.right})`,
    )
    // Ensure Left=Typography (12 pages) and Right=doc0 (5 pages) for Asymmetric Sync test
    if (!/Typography/i.test(afterSwap.left)) {
      await swapPillBtn.click()
      await page.waitForTimeout(450)
    }

    // Test Per-Pane Floating HUD Hover Isolation: let HUDs auto-hide, then hover ONLY Left bottom edge
    await page.mouse.move(720, 300)
    const waitHideRes = await page
      .waitForFunction(
        () => {
          const getEffectiveOpacity = (el) => {
            let op = 1
            for (let cur = el; cur && cur !== document.body; cur = cur.parentElement) {
              op *= Number(getComputedStyle(cur).opacity)
            }
            return op
          }
          const zoomBtns = Array.from(document.querySelectorAll('button[title*="Zoom in"]'))
          if (zoomBtns.length < 2) return false
          return zoomBtns.every((btn) => getEffectiveOpacity(btn) < 0.1)
        },
        null,
        { timeout: 6000 },
      )
      .then(() => true)
      .catch(() => false)
    if (!waitHideRes) {
      const diag = await page.evaluate(() =>
        Array.from(document.querySelectorAll('button[title*="Zoom in"]')).map((btn) => {
          let op = 1
          const chain = []
          for (let cur = btn; cur && cur !== document.body; cur = cur.parentElement) {
            const o = Number(getComputedStyle(cur).opacity)
            op *= o
            if (o < 1 || String(cur.className).includes("opacity")) {
              chain.push({ cls: String(cur.className).slice(0, 60), op: o })
            }
          }
          return { x: Math.round(btn.getBoundingClientRect().left), op, chain }
        }),
      )
      console.log("HUD waitHideRes timeout diag:", JSON.stringify(diag))
    }
    await page.mouse.move(280, 868)
    await page.waitForTimeout(350)
    const hudIsolation = await page.evaluate(() => {
      const getEffectiveOpacity = (el) => {
        let op = 1
        for (let cur = el; cur && cur !== document.body; cur = cur.parentElement) {
          op *= Number(getComputedStyle(cur).opacity)
        }
        return op
      }
      const zoomBtns = Array.from(document.querySelectorAll('button[title*="Zoom in"]'))
      return zoomBtns.map((btn) => ({
        x: Math.round(btn.getBoundingClientRect().left),
        opacity: getEffectiveOpacity(btn),
      }))
    })
    const leftHud = hudIsolation.find((h) => h.x < 720)
    const rightHud = hudIsolation.find((h) => h.x >= 720)
    check(
      "Hovering Left pane bottom HUD isolates Left from Right",
      Boolean(waitHideRes && leftHud && rightHud && leftHud.opacity > 0.5 && rightHud.opacity < 0.1),
      `hid=${waitHideRes}, left=${leftHud?.opacity}, right=${rightHud?.opacity}`,
    )

    // Test Asymmetric Sync On: shorter Right PDF (5 pages) must NOT bottleneck longer Left PDF (12 pages)
    const syncBtn = page.locator('button[title="Synchronize page navigation between left and right panes"]')
    await syncBtn.click()
    await page.waitForTimeout(250)
    await page.mouse.move(280, 868)
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      document.querySelectorAll('button[title*="Zoom in"]').forEach((btn, idx) => {
        let cur = btn.parentElement
        while (cur && !cur.querySelector("input")) cur = cur.parentElement
        const inp = cur?.querySelector("input")
        if (inp) inp.setAttribute("data-hud-page-input", String(idx))
      })
    })
    const leftHudInput = page.locator('input[data-hud-page-input="0"]')
    const rightHudInput = page.locator('input[data-hud-page-input="1"]')
    const hasHudInputs = (await leftHudInput.count()) === 1 && (await rightHudInput.count()) === 1
    if (hasHudInputs) {
      await leftHudInput.fill("7")
      await leftHudInput.press("Enter")
      await page.waitForTimeout(550)
      const leftSyncedVal = Number(await leftHudInput.inputValue())
      const rightClampedVal = Number(await rightHudInput.inputValue())
      check(
        "Asymmetric Sync On advances longer PDF past shorter PDF max page",
        leftSyncedVal === 7 && rightClampedVal === 5,
        `left=${leftSyncedVal}/12, right=${rightClampedVal}/5`,
      )
      await leftHudInput.fill("1")
      await leftHudInput.press("Enter")
      await page.waitForTimeout(400)
    } else {
      check("Asymmetric Sync On advances longer PDF past shorter PDF max page", false, "HUD page inputs not found")
    }
    await syncBtn.click()
    await page.waitForTimeout(200)

    // Test independent zoom on right pane while left stays unchanged (hover bottom HUD in both panes)
    await page.mouse.move(320, 868)
    await page.waitForTimeout(200)
    await page.mouse.move(1100, 868)
    await page.waitForTimeout(350)
    const zoomLabelsBefore = await page.locator("text=/%$/").allInnerTexts()
    const rightZoomIn = page.locator('[aria-label="Zoom in"], button[title*="Zoom in"]').nth(1)
    if (await rightZoomIn.count()) {
      await rightZoomIn.click()
      await page.waitForTimeout(250)
    }
    const zoomLabelsAfter = await page.locator("text=/%$/").allInnerTexts()
    check(
      "Split panes zoom independently",
      zoomLabelsBefore.length >= 2 &&
        zoomLabelsAfter.length >= 2 &&
        zoomLabelsBefore[0] === zoomLabelsAfter[0] &&
        zoomLabelsBefore[zoomLabelsBefore.length - 1] !==
          zoomLabelsAfter[zoomLabelsAfter.length - 1],
      `${zoomLabelsBefore.join(",")} -> ${zoomLabelsAfter.join(",")}`,
    )

    // Test Ctrl+Wheel over Left split pane zooms ONLY Left pane (leaving Right pane zoom unchanged)
    await page.mouse.move(280, 420)
    await page.waitForTimeout(200)
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, -140)
    await page.keyboard.up("Control")
    await page.waitForTimeout(300)
    const zoomLabelsAfterWheel = await page.locator("text=/%$/").allInnerTexts()
    check(
      "Ctrl+Wheel zooms only hovered split pane",
      zoomLabelsAfter.length >= 2 &&
        zoomLabelsAfterWheel.length >= 2 &&
        zoomLabelsAfterWheel[0] !== zoomLabelsAfter[0] &&
        zoomLabelsAfterWheel[zoomLabelsAfterWheel.length - 1] ===
          zoomLabelsAfter[zoomLabelsAfter.length - 1],
      `${zoomLabelsAfter.join(",")} -> ${zoomLabelsAfterWheel.join(",")}`,
    )

    // Test Focus Mode (F) hides & restores Split View chrome cleanly
    await page.keyboard.press("f")
    await page.waitForTimeout(480)
    const hiddenInFocus = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("header")).filter((el) => {
        const st = window.getComputedStyle(el)
        const r = el.getBoundingClientRect()
        return (
          st.display !== "none" &&
          st.visibility !== "hidden" &&
          Number(st.opacity) > 0.1 &&
          r.height > 8 &&
          r.bottom > 0
        )
      }).length
    })
    await page.keyboard.press("f")
    await page.waitForTimeout(480)
    const restoredAfterFocus = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("header")).filter((el) => {
        const st = window.getComputedStyle(el)
        const r = el.getBoundingClientRect()
        return (
          st.display !== "none" &&
          st.visibility !== "hidden" &&
          Number(st.opacity) > 0.1 &&
          r.height > 8 &&
          r.bottom > 0
        )
      }).length
    })
    check(
      "Focus Mode (F) toggles chrome in Split View",
      hiddenInFocus === 0 && restoredAfterFocus === 1,
      `hidden=${hiddenInFocus}, restored=${restoredAfterFocus}`,
    )

    // Drag resizable splitter divider (use upper 25% of track so centered ⇄ swap button isn't hit) and double-click to reset to 50/50
    const splitter = page.locator('[role="separator"][aria-label="Resize split panes"]')
    const spBox = await splitter.boundingBox()
    const leftRatioBefore = Number(await splitter.getAttribute("aria-valuenow"))
    if (spBox) {
      await page.mouse.move(spBox.x + spBox.width / 2, spBox.y + spBox.height * 0.25)
      await page.mouse.down()
      await page.mouse.move(spBox.x + 140, spBox.y + spBox.height * 0.25, { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(250)
    }
    const leftRatioAfter = Number(await splitter.getAttribute("aria-valuenow"))
    check("Split View divider resizes panes on drag", leftRatioAfter > leftRatioBefore + 3, `${leftRatioBefore}% -> ${leftRatioAfter}%`)

    await page.mouse.move(spBox.x + spBox.width / 2, spBox.y + spBox.height * 0.25)
    await splitter.dblclick({ position: { x: spBox.width / 2, y: Math.round(spBox.height * 0.25) } })
    await page.waitForTimeout(250)
    const leftRatioReset = Number(await splitter.getAttribute("aria-valuenow"))
    check("Split View divider double-click resets panes to 50 / 50", leftRatioReset === 50, `${leftRatioReset}%`)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "40-split-view-dark.png") })

    // Verify Light Theme on Split View + Page Organizer (tabs remain persisted across reload)
    await page.evaluate(() => {
      localStorage.setItem("vela:themeMode", "light")
      localStorage.setItem("vela:amoled", "false")
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForTimeout(1000)
    await page.locator('button[title="Side-by-side Split View"]').click()
    await page.waitForTimeout(800)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "41-split-view-light.png") })
    await page.locator('button[title="Exit Split View"]').click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "32-light-reader.png") })

    await page.locator('button[title="Organize pages (reorder, rotate, split, merge)"]').click()
    await page.waitForTimeout(600)
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "37-page-organizer-light.png") })

    check("zero uncaught page exceptions", pageErrors.length === 0, `${pageErrors.length} errors`)
  } finally {
    await browser.close().catch(() => {})
    server.kill()
  }

  if (failures > 0) {
    console.error(`\n${failures} Phase 1-4 UI test(s) failed`)
    process.exit(1)
  }
  console.log("\nAll Phase 1-4 UI & visual checks passed!")
}

runSuite().catch((err) => {
  console.error(err)
  process.exit(1)
})
