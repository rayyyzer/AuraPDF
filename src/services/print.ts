import { NativePdfEngine } from "./pdf/engine"
import { pointsToSmoothSvgPath } from "../components/reader/annotationGeometry"
import { pdfBoxToViewport, pdfToViewport } from "../utils/coordinates"

const PRINT_ROOT_ID = "velapdf-print-root"
const PRINT_STYLE_ID = "velapdf-print-page-style"
const MAX_PRINT_PIXEL_EDGE = 3600
let activePrintCleanup: (() => void) | null = null

export type PrintOrientation = "auto" | "portrait" | "landscape"

export interface PrintPagesOptions {
  docTitle?: string
  rotation?: number
  scale?: number
  orientation?: PrintOrientation
  onAfterPrint?: () => void
}

/**
 * Prints PDF pages through a dedicated zero-margin print root.
 *
 * The reader virtualises pages, so only the visible ones are in the DOM; calling
 * `window.print()` directly prints whatever chrome and one or two pages happen to be
 * mounted. Instead the requested pages are rendered at print DPI, composited with
 * vector annotations, and fitted cleanly onto `@page { margin: 0 }` sheets so Chromium
 * never stamps default date/"Vela PDF" headers over the document.
 */
export interface PrintableAnnotation {
  type: string
  page: number
  color?: string
  fillColor?: string
  opacity?: number
  points?: { x: number; y: number }[]
  rects?: { x: number; y: number; width: number; height: number }[]
  rect?: { x: number; y: number; width: number; height: number }
  shapeType?: string
  strokeWidth?: number
  x?: number
  y?: number
  width?: number
  height?: number
  fontSize?: number
  note?: string
  text?: string
}

export async function renderPrintablePageCanvas(
  docId: string,
  pageIndex: number,
  annotations: PrintableAnnotation[] = [],
  options: { scale?: number; rotation?: number } = {},
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number } | null> {
  const targetScale = options.scale ?? 2.2
  const rotation = ((options.rotation ?? 0) % 360 + 360) % 360

  let effectiveScale = targetScale
  let meta: { width: number; height: number } | null = null
  try {
    meta = await NativePdfEngine.getPageMeta(docId, pageIndex)
    const longestEdge = Math.max(meta.width, meta.height, 1)
    if (longestEdge * effectiveScale > MAX_PRINT_PIXEL_EDGE) {
      effectiveScale = Math.max(0.5, MAX_PRINT_PIXEL_EDGE / longestEdge)
    }
  } catch {
    meta = null
  }

  let bytes: Uint8Array
  try {
    bytes = await NativePdfEngine.renderPage(
      docId,
      pageIndex,
      effectiveScale,
      rotation,
      100,
    )
  } catch (error) {
    console.warn(`[PRINT] Page ${pageIndex + 1} could not be rendered:`, error)
    return null
  }

  if (bytes.byteLength < 8) return null
  const header = new DataView(bytes.buffer, bytes.byteOffset, 8)
  const width = header.getUint32(0, true)
  const height = header.getUint32(4, true)
  if (!width || !height || bytes.byteLength < 8 + width * height * 4) {
    return null
  }

  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", { alpha: false })
  if (!context) return null
  const pixels = new Uint8ClampedArray(
    bytes.buffer,
    bytes.byteOffset + 8,
    width * height * 4,
  )
  // Same cast the page renderer uses: the buffer view is a plain ArrayBuffer at runtime.
  context.putImageData(new ImageData(pixels as any, width, height), 0, 0)

  const pageAnnotations = annotations.filter(
    (annotation) => annotation.page === pageIndex + 1,
  )
  if (pageAnnotations.length > 0 && meta) {
    const viewport = NativePdfEngine.getViewport(meta, effectiveScale, rotation)
    drawAnnotations(context, pageAnnotations, {
      ...viewport,
      scale:
        rotation === 90 || rotation === 270
          ? width / Math.max(1, meta.height)
          : width / Math.max(1, meta.width),
    })
  }

  return { canvas, width, height }
}

function drawAnnotations(
  context: CanvasRenderingContext2D,
  pageAnnotations: PrintableAnnotation[],
  viewport: { width: number; height: number; scale: number; rotation: number },
) {
  const k = viewport.scale || 1

  for (const annotation of pageAnnotations) {
    const colour = annotation.color || "#F6D860"
    context.save()
    context.globalAlpha =
      typeof annotation.opacity === "number" ? annotation.opacity : 0.42

    if (annotation.type === "highlight") {
      const points = annotation.points
      if (points && points.length > 1) {
        const viewportPoints = points.map((point) => {
          const [vx, vy] = pdfToViewport(viewport, point.x, point.y)
          return { x: vx, y: vy }
        })
        context.strokeStyle = colour
        context.lineCap = "butt"
        context.lineJoin = "round"
        context.lineWidth = (annotation.strokeWidth ?? 16) * k
        context.stroke(new Path2D(pointsToSmoothSvgPath(viewportPoints)))
      } else if (annotation.rects?.length) {
        context.fillStyle = colour
        for (const rect of annotation.rects) {
          const box = pdfBoxToViewport(viewport, rect)
          context.fillRect(box.left, box.top, box.width, box.height)
        }
      }
    } else if (
      annotation.type === "underline" ||
      annotation.type === "strikethrough"
    ) {
      context.strokeStyle = colour
      context.lineWidth = Math.max(1, 1.8 * k)
      for (const rect of annotation.rects || []) {
        const y =
          annotation.type === "underline"
            ? rect.y
            : rect.y + rect.height * 0.48
        const [x1, y1] = pdfToViewport(viewport, rect.x, y)
        const [x2, y2] = pdfToViewport(viewport, rect.x + rect.width, y)
        context.beginPath()
        context.moveTo(x1, y1)
        context.lineTo(x2, y2)
        context.stroke()
      }
    } else if (annotation.type === "pen") {
      context.globalAlpha = 1
      context.strokeStyle = colour
      context.lineCap = "round"
      context.lineJoin = "round"
      context.lineWidth = Math.max(1, (annotation.strokeWidth ?? 2) * k)
      const points = annotation.points || []
      if (points.length > 1) {
        context.beginPath()
        const [fx, fy] = pdfToViewport(viewport, points[0].x, points[0].y)
        context.moveTo(fx, fy)
        for (const point of points.slice(1)) {
          const [nx, ny] = pdfToViewport(viewport, point.x, point.y)
          context.lineTo(nx, ny)
        }
        context.stroke()
      }
    } else if (annotation.type === "shape" && annotation.rect) {
      context.globalAlpha = 1
      const [x1, y1] = pdfToViewport(viewport, annotation.rect.x, annotation.rect.y)
      const [x2, y2] = pdfToViewport(
        viewport,
        annotation.rect.x + annotation.rect.width,
        annotation.rect.y + annotation.rect.height,
      )
      const x = Math.min(x1, x2)
      const y = Math.min(y1, y2)
      const w = Math.abs(x2 - x1)
      const h = Math.abs(y2 - y1)
      const sw = Math.max(1, (annotation.strokeWidth ?? 2) * k)
      context.strokeStyle = colour
      context.lineWidth = sw

      if (annotation.shapeType === "line") {
        context.lineCap = "round"
        context.beginPath()
        context.moveTo(x1, y1)
        context.lineTo(x2, y2)
        context.stroke()
      } else if (annotation.shapeType === "circle") {
        context.beginPath()
        context.ellipse(
          x + w / 2,
          y + h / 2,
          Math.max(2, w / 2),
          Math.max(2, h / 2),
          0,
          0,
          Math.PI * 2,
        )
        if (annotation.fillColor) {
          context.fillStyle = annotation.fillColor
          context.fill()
        }
        context.stroke()
      } else {
        context.beginPath()
        context.roundRect(x, y, w, h, 2 * k)
        if (annotation.fillColor) {
          context.fillStyle = annotation.fillColor
          context.fill()
        }
        context.stroke()
      }
    } else if (
      annotation.type === "text" &&
      typeof annotation.x === "number" &&
      typeof annotation.y === "number"
    ) {
      context.globalAlpha = 1
      const [x, y] = pdfToViewport(viewport, annotation.x, annotation.y)
      const boxWidth = (annotation.width ?? 240) * k
      const boxHeight = (annotation.height ?? 80) * k
      context.fillStyle = "rgba(255,253,248,0.82)"
      context.strokeStyle = "rgba(40,38,34,0.35)"
      context.lineWidth = Math.max(1, k)
      context.beginPath()
      context.roundRect(x, y, boxWidth, boxHeight, 3 * k)
      context.fill()
      context.stroke()
      const fontSize = (annotation.fontSize ?? 14) * k
      context.fillStyle = annotation.color || "#18181b"
      context.font = `${Math.round(fontSize)}px sans-serif`
      const lines = String(annotation.text ?? "").split("\n")
      lines.forEach((line, index) => {
        context.fillText(line, x + 8 * k, y + (20 + index * 18) * k)
      })
    } else if (
      annotation.type === "note" &&
      typeof annotation.x === "number" &&
      typeof annotation.y === "number"
    ) {
      context.globalAlpha = 1
      const [cx, cy] = pdfToViewport(viewport, annotation.x, annotation.y)
      const size = 24 * k
      const left = cx - size / 2
      const top = cy - size / 2
      context.fillStyle = colour
      context.strokeStyle = "rgba(120,90,20,0.9)"
      context.lineWidth = Math.max(1, k)
      context.beginPath()
      context.roundRect(left, top, size, size, 5 * k)
      context.fill()
      context.stroke()
      if (annotation.note) {
        context.fillStyle = "rgba(0,0,0,0.65)"
        context.font = `${Math.round(8 * k)}px sans-serif`
        context.fillText(
          annotation.note.slice(0, 32),
          left + size + 4 * k,
          top + size * 0.62,
        )
      }
    }

    context.restore()
  }
}

function canvasToPrintUrl(canvas: HTMLCanvasElement): Promise<{ url: string; revoke: boolean }> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve({ url: URL.createObjectURL(blob), revoke: true })
        } else {
          resolve({ url: canvas.toDataURL("image/png"), revoke: false })
        }
      },
      "image/png",
    )
  })
}

export async function printPages(
  docId: string,
  pageIndexes: number[],
  annotations: PrintableAnnotation[] = [],
  options: number | PrintPagesOptions = {},
): Promise<number> {
  const opts: PrintPagesOptions =
    typeof options === "number" ? { scale: options } : options
  const targetScale = opts.scale ?? 2.2
  const rotation = ((opts.rotation ?? 0) % 360 + 360) % 360
  const requestedOrientation: PrintOrientation = opts.orientation ?? "auto"

  if (activePrintCleanup) {
    activePrintCleanup()
  }

  const root =
    document.getElementById(PRINT_ROOT_ID) ??
    (() => {
      const element = document.createElement("div")
      element.id = PRINT_ROOT_ID
      document.body.appendChild(element)
      return element
    })()

  root.innerHTML = ""
  const objectUrls: string[] = []
  const decodeTasks: Promise<void>[] = []
  let rendered = 0
  let landscapeCount = 0
  let portraitCount = 0

  for (const pageIndex of pageIndexes) {
    const renderedPage = await renderPrintablePageCanvas(
      docId,
      pageIndex,
      annotations,
      { scale: targetScale, rotation },
    )
    if (!renderedPage) continue

    const { canvas, width, height } = renderedPage
    const isLandscapePage = width > height
    if (isLandscapePage) landscapeCount += 1
    else portraitCount += 1

    const sheet = document.createElement("div")
    sheet.className = "velapdf-print-page"
    sheet.dataset.pageOrientation = isLandscapePage ? "landscape" : "portrait"
    const image = document.createElement("img")
    const { url, revoke } = await canvasToPrintUrl(canvas)
    if (revoke) objectUrls.push(url)
    image.src = url
    image.alt = `Page ${pageIndex + 1}`
    decodeTasks.push(image.decode().catch(() => undefined))
    sheet.appendChild(image)
    root.appendChild(sheet)
    rendered += 1
  }

  if (rendered === 0) return 0

  const effectiveOrientation: "landscape" | "portrait" =
    requestedOrientation === "auto"
      ? landscapeCount > portraitCount
        ? "landscape"
        : "portrait"
      : requestedOrientation
  const hasMixedOrientations =
    requestedOrientation === "auto" && landscapeCount > 0 && portraitCount > 0

  root.dataset.orientation = effectiveOrientation

  let styleEl = document.getElementById(
    PRINT_STYLE_ID,
  ) as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = document.createElement("style")
    styleEl.id = PRINT_STYLE_ID
    document.head.appendChild(styleEl)
  }
  styleEl.textContent = `
@media print {
  @page {
    size: ${effectiveOrientation};
    margin: 0 !important;
  }
  ${
    hasMixedOrientations
      ? `
  @page velapdf-landscape { size: landscape; margin: 0 !important; }
  @page velapdf-portrait { size: portrait; margin: 0 !important; }
  .velapdf-print-page[data-page-orientation="landscape"] { page: velapdf-landscape; }
  .velapdf-print-page[data-page-orientation="portrait"] { page: velapdf-portrait; }
  `
      : ""
  }
}`

  await Promise.all(decodeTasks)
  // Let layout settle so the print dialog sees final image sizes.
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))

  const previousTitle = document.title
  if (opts.docTitle?.trim()) {
    document.title = opts.docTitle.trim()
  }

  const cleanup = () => {
    if (activePrintCleanup === cleanup) {
      activePrintCleanup = null
    }
    document.title = previousTitle
    root.innerHTML = ""
    delete root.dataset.orientation
    document.getElementById(PRINT_STYLE_ID)?.remove()
    for (const url of objectUrls) {
      URL.revokeObjectURL(url)
    }
    window.removeEventListener("afterprint", cleanup)
    opts.onAfterPrint?.()
  }
  activePrintCleanup = cleanup
  window.addEventListener("afterprint", cleanup)

  window.print()
  return rendered
}
