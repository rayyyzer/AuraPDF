import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { SvgAnnotationLayer, ERASER_CURSOR_CSS } from "./SvgAnnotationLayer"
import { LinkOverlayLayer } from "./LinkOverlayLayer"
import { FormFieldLayer, type FormFieldDraftValue } from "./FormFieldLayer"
import { getCanvasSurfaceFilter, getSurfaceBackdropClass } from "./pageSurface"
import { NativePdfEngine } from "../../services/pdf/engine"
import { useAppStore } from "../../stores/useAppStore"
import type { FormFieldDto, FormFieldUpdate } from "../../types"
import { selectionText } from "../../services/pdf/selectionText"
import {
  isUnreadable,
  normalizeTextSelectionRects,
  type TextSelection,
  type TextSelectionSegment,
  type UnifiedTextSegment,
} from "../../services/pdf/text"
import {
  pdfBoxToViewport,
  viewportRectToAnnotationRect,
} from "../../utils/coordinates"

const BASE_W = 520
const BASE_H = 720

export function computeRenderScale(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
): number {
  const dpr = window.devicePixelRatio || 1
  const rawScale = (zoom / 100) * dpr
  const basePageW = Math.max(1, viewportWidth / Math.max(0.1, zoom / 100))
  const basePageH = Math.max(1, viewportHeight / Math.max(0.1, zoom / 100))
  const maxScaleByPixels = Math.sqrt(15_000_000 / (basePageW * basePageH))
  const maxScaleByDim = 15_360 / Math.max(basePageW, basePageH)
  return Math.max(
    0.05,
    Math.min(rawScale, 9.75, maxScaleByPixels, maxScaleByDim),
  )
}

function drawPdfBitmapToCanvas(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
): boolean {
  const context = canvas.getContext("2d", { alpha: false })
  if (!context || bytes.byteLength < 8) return false
  const dataView = new DataView(bytes.buffer, bytes.byteOffset, 8)
  const w = dataView.getUint32(0, true)
  const h = dataView.getUint32(4, true)
  if (!w || !h || bytes.byteLength < 8 + w * h * 4) return false

  const pixels = new Uint8ClampedArray(
    bytes.buffer,
    bytes.byteOffset + 8,
    w * h * 4,
  )
  const decoded = new ImageData(pixels as any, w, h)
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  context.putImageData(decoded, 0, 0)
  return true
}

const MemoizedTextLayer = memo(function MemoizedTextLayer({
  textLayerData,
  viewport,
}: {
  textLayerData: any[] | null
  viewport: any
}) {
  if (!textLayerData || textLayerData.length === 0) return null

  return (
    <>
      {textLayerData.map((seg, i) => {
        const box = pdfBoxToViewport(viewport, seg)
        const fontSize = Math.max(6, box.height * 0.85)
        const charLen = Math.max(1, (seg.text || "").length)
        const estGlyphW = charLen * fontSize * 0.54
        const extraSpace =
          seg.source === "ocr" && box.width > estGlyphW
            ? (box.width - estGlyphW) / charLen
            : 0
        const isOcr = seg.source === "ocr"
        const pad = isOcr ? 2 : 0
        const displayText = seg.text + (isOcr ? " " : "")
      
  return (
          <span
            key={seg.id || i}
            style={{
              position: "absolute",
              left: box.left - pad,
              top: box.top - pad,
              width: box.width + pad * 2,
              height: box.height + pad * 2,
              fontSize,
              letterSpacing: extraSpace > 0 ? `${extraSpace}px` : undefined,
              color: "transparent",
              whiteSpace: "pre",
              cursor: "text",
              userSelect: "text",
              lineHeight: 1,
              fontFamily: "sans-serif",
            }}
            data-text-source={seg.source}
            data-text-segment-id={seg.id}
            data-segment-index={i}
          >
            {displayText}
          </span>
        )
      })}
    </>
  )
})

export const PageCard = memo(function PageCard({
  docId,
  index,
  zoom,
  rotation,
  isCurrent,
  priority = 10,
  onMeasure,
  searchMatches,
  activeMatch,
  activeTool,
  onTextSelection,
  activeSelection,
  onNavigateToPage,
  onNotice,
  formDraftValues,
  onFormFieldChange,
  onFormFieldsDetected,
  onInspectSignatures,
}: {
  docId: string
  index: number
  zoom: number
  rotation: number
  isCurrent: boolean
  priority?: number
  onMeasure?: (index: number, baseW: number, baseH: number) => void
  searchMatches?: any[]
  activeMatch?: { page: number; boundIndex: number } | null
  activeTool?: string
  onTextSelection?: (selection: TextSelection | null) => void
  activeSelection?: TextSelection | null
  onNavigateToPage?: (page: number) => void
  onNotice?: (message: string, isError?: boolean) => void
  formDraftValues?: Record<string, FormFieldDraftValue>
  onFormFieldChange?: (
    update: FormFieldUpdate,
    affectedUpdates?: FormFieldUpdate[],
  ) => void
  onFormFieldsDetected?: (pageIndex: number, fields: FormFieldDto[]) => void
  onInspectSignatures?: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const renderTaskRef = useRef<any>(null)
  const renderGenerationRef = useRef(0)
  const [textLayerData, setTextLayerData] =
    useState<UnifiedTextSegment[] | null>(null)
  const [pageLoadError, setPageLoadError] = useState<string | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [dragSelection, setDragSelection] = useState<{
    start: { x: number; y: number }
    end: { x: number; y: number }
    segments: UnifiedTextSegment[]
  } | null>(null)
  const selectingRef = useRef(false)
  const justFinishedDragRef = useRef(false)
  const selectionPointerIdRef = useRef<number | null>(null)
  const selectionStartRef = useRef<{ x: number; y: number } | null>(null)
  const dragSelectionRef = useRef<typeof dragSelection>(null)

  const onMeasureRef = useRef(onMeasure)
  onMeasureRef.current = onMeasure
  const pageAppearance = useAppStore((state) => state.pageAppearance)
  const canvasSurfaceFilter = getCanvasSurfaceFilter(pageAppearance)

  const [meta, setMeta] = useState<any>(
    () => NativePdfEngine.getCachedPageMeta(docId, index) ?? null,
  )
  // Track which doc|page bitmap is currently painted on canvas so same-page zoom/rotation
  // changes keep the previous frame visible until the crisp render swaps in, while switching
  // to an uncached page never lingers the previous page's image.
  const renderedKeyRef = useRef<string | null>(null)
  // Pages fade in instead of popping once the bitmap lands.
  const [canvasVisible, setCanvasVisible] = useState(false)

  const viewport = useMemo(() => {
    if (!meta) return null
    const scale = zoom / 100
    const isLandscape = rotation === 90 || rotation === 270
    return {
      width: isLandscape ? meta.height * scale : meta.width * scale,
      height: isLandscape ? meta.width * scale : meta.height * scale,
      scale,
      rotation,
    }
  }, [meta, zoom, rotation])

  useLayoutEffect(() => {
    const syncMeta = NativePdfEngine.getCachedPageMeta(docId, index)
    if (syncMeta) {
      setMeta(syncMeta)
      const baseViewport = NativePdfEngine.getViewport(syncMeta, 1, 0)
      onMeasureRef.current?.(index, baseViewport.width, baseViewport.height)
    } else {
      setMeta(null)
    }
  }, [docId, index])

  useLayoutEffect(() => {
    if (!viewport || !canvasRef.current) return
    const pageKey = `${docId}|${index}`
    const scale = computeRenderScale(viewport.width, viewport.height, zoom)
    const cached = NativePdfEngine.getBestCachedRender(
      docId,
      index,
      scale,
      rotation,
    )
    if (renderedKeyRef.current !== pageKey) {
      if (cached && drawPdfBitmapToCanvas(canvasRef.current, cached.bytes)) {
        renderedKeyRef.current = pageKey
        setCanvasVisible(true)
      } else {
        renderedKeyRef.current = null
        setCanvasVisible(false)
      }
      return
    }
    if (!canvasVisible && cached && drawPdfBitmapToCanvas(canvasRef.current, cached.bytes)) {
      renderedKeyRef.current = pageKey
      setCanvasVisible(true)
    }
  }, [viewport, docId, index, zoom, rotation, canvasVisible])

  useEffect(() => {
    let active = true
    const pageNum = index + 1
    setTextLayerData(null)
    setDragSelection(null)
    setPageLoadError(null)

    async function loadMetaAndText() {
      if (!docId || !active) return

      try {
        const m =
          NativePdfEngine.getCachedPageMeta(docId, index) ??
          (await NativePdfEngine.getPageMeta(docId, index))
        if (!active) return
        setMeta(m)

        if (onMeasureRef.current) {
          const baseViewport = NativePdfEngine.getViewport(m, 1, 0)
          onMeasureRef.current(index, baseViewport.width, baseViewport.height)
        }

        // Fetch text layer (native, or direct background OCR if scanned/handwritten, or cached SQLite)
        NativePdfEngine.getHybridTextLayer(docId, index)
          .then((textLayer) => {
            if (!active) return
            setTextLayerData(textLayer || [])
          })
          .catch((err) => {
            if (active) {
              console.warn(`Text layer unavailable for page ${pageNum}:`, err)
              setTextLayerData([])
            }
          })
      } catch (err: any) {
        if (active) {
          setPageLoadError(`Unable to load page ${pageNum}`)
          console.error(`Error loading page ${pageNum}:`, err)
        }
      }
    }

    const unsubscribeTextUpdate = NativePdfEngine.subscribeTextLayerUpdate(
      (updatedDocId, updatedPageIndex, segments) => {
        if (active && updatedDocId === docId && updatedPageIndex === index) {
          setTextLayerData(segments || [])
        }
      },
    )

    loadMetaAndText()

    return () => {
      active = false
      unsubscribeTextUpdate()
    }
  }, [docId, index])

  useEffect(() => {
    let active = true
    if (!viewport || !canvasRef.current) return
    setRenderError(null)

    const canvas = canvasRef.current
    const generation = ++renderGenerationRef.current

    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel()
      } catch {}
    }

    const abortController = new AbortController()
    renderTaskRef.current = { cancel: () => abortController.abort() }

    const scale = computeRenderScale(viewport.width, viewport.height, zoom)

    void NativePdfEngine.renderPage(
      docId,
      index,
      scale,
      rotation,
      priority,
      abortController.signal,
    )
      .then((bytes) => {
        if (
          !active ||
          abortController.signal.aborted ||
          generation !== renderGenerationRef.current
        )
          return

        if (!drawPdfBitmapToCanvas(canvas, bytes)) {
          throw new Error("Invalid PDF bitmap")
        }
        renderedKeyRef.current = `${docId}|${index}`
        setCanvasVisible(true)
      })
      .catch((err) => {
        if (err?.name === "AbortError") return
        if (
          active &&
          !abortController.signal.aborted &&
          generation === renderGenerationRef.current
        ) {
          console.error(`Native render failed for docId ${docId}:`, String(err))
          setRenderError(`Unable to render page ${index + 1}`)
        }
      })

    return () => {
      active = false
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {}
      }
    }
  }, [viewport, docId, index, zoom, rotation, priority])

  const segmentViewportRect = (segment: UnifiedTextSegment) => {
    const box = pdfBoxToViewport(viewport, segment)
    return {
      x: box.left,
      y: box.top,
      width: box.width,
      height: box.height,
    }
  }

  // Only recognised text becomes selectable. `unreadable` segments keep their boxes so the
  // reader can point at them, but they never pretend to be words.
  const readableSegments = useMemo(
    () =>
      (textLayerData || []).filter(
        (segment) => !isUnreadable(segment) && (segment.text || "").trim().length > 0,
      ),
    [textLayerData],
  )

  const hasSelectableWords = readableSegments.length > 0

  const isSelectInteraction =
    !activeTool || activeTool === "select" || activeTool === "text"

  // Unified geometric spatial selection across both native and OCR layers in select/text modes.
  const canSpatialSelect = isSelectInteraction && hasSelectableWords

  const buildSelectionFromSegments = (
    ordered: UnifiedTextSegment[],
    selectionMode: "native" | "spatial",
  ): TextSelection => {
    const text = selectionText(
      ordered
        .map((segment) => {
          const box = segmentViewportRect(segment)
          const trimmed = (segment.text || "").trim()
          if (!trimmed) return null
          return {
            text: trimmed,
            // Viewport y grows downwards; the helper expects PDF orientation.
            x: box.x,
            y: -box.y,
            width: box.width,
            height: box.height,
          }
        })
        .filter(
          (item): item is { text: string; x: number; y: number; width: number; height: number } =>
            Boolean(item),
        ),
    )
    const segments: TextSelectionSegment[] = ordered.map((segment) => {
      const box = segmentViewportRect(segment)
      return {
        text: segment.text,
        source: segment.source,
        segmentId: segment.id,
        viewportBounds: box,
        bounds: viewport
          ? viewportRectToAnnotationRect(viewport, box)
          : {
              x: segment.x,
              y: segment.y,
              width: segment.width,
              height: segment.height,
            },
      }
    })
    return {
      docId,
      page: index + 1,
      text,
      segments,
      sources: [...new Set(segments.map((segment) => segment.source))],
      selectionMode,
    }
  }

  const groupSegmentsIntoLines = () => {
    interface LineGroup {
      yMid: number
      yTop: number
      yBottom: number
      items: Array<{
        segment: UnifiedTextSegment
        box: { x: number; y: number; width: number; height: number }
      }>
    }

    const lines: LineGroup[] = []
    for (const segment of readableSegments) {
      const box = segmentViewportRect(segment)
      if (box.width <= 0 || box.height <= 0) continue
      const yMid = box.y + box.height / 2
      const lineTol = Math.max(6, box.height * 0.45)

      const targetLine = lines.find((l) => Math.abs(l.yMid - yMid) <= lineTol)
      if (targetLine) {
        targetLine.items.push({ segment, box })
        targetLine.yTop = Math.min(targetLine.yTop, box.y)
        targetLine.yBottom = Math.max(targetLine.yBottom, box.y + box.height)
        targetLine.yMid = (targetLine.yTop + targetLine.yBottom) / 2
      } else {
        lines.push({
          yMid,
          yTop: box.y,
          yBottom: box.y + box.height,
          items: [{ segment, box }],
        })
      }
    }

    lines.sort((a, b) => a.yMid - b.yMid)
    for (const line of lines) {
      line.items.sort((a, b) => a.box.x - b.box.x)
    }
    return lines
  }

  const selectWordOrLineAtPoint = (
    point: { x: number; y: number },
    granularity: "word" | "line",
  ) => {
    if (!canSpatialSelect || readableSegments.length === 0) return
    const items = readableSegments
      .map((segment) => ({ segment, box: segmentViewportRect(segment) }))
      .filter(({ box }) => box.width > 0 && box.height > 0)
    if (items.length === 0) return

    // Prefer exact hit; fallback to nearest word within 12px.
    let hit = items.find(
      ({ box }) =>
        point.x >= box.x - 4 &&
        point.x <= box.x + box.width + 4 &&
        point.y >= box.y - 4 &&
        point.y <= box.y + box.height + 4,
    )
    if (!hit) {
      let bestDist = 14
      for (const item of items) {
        const dx =
          point.x < item.box.x
            ? item.box.x - point.x
            : point.x > item.box.x + item.box.width
              ? point.x - (item.box.x + item.box.width)
              : 0
        const dy =
          point.y < item.box.y
            ? item.box.y - point.y
            : point.y > item.box.y + item.box.height
              ? point.y - (item.box.y + item.box.height)
              : 0
        const dist = Math.hypot(dx, dy)
        if (dist < bestDist) {
          bestDist = dist
          hit = item
        }
      }
    }
    if (!hit) return

    window.getSelection()?.removeAllRanges()

    if (granularity === "word") {
      onTextSelection?.(buildSelectionFromSegments([hit.segment], "spatial"))
      return
    }

    const lines = groupSegmentsIntoLines()
    const targetLine = lines.find((line) =>
      line.items.some((item) => item.segment === hit!.segment),
    )
    if (!targetLine) {
      onTextSelection?.(buildSelectionFromSegments([hit.segment], "spatial"))
      return
    }

    // Respect column gaps on triple-click so clicking a table cell selects that column cell's run.
    const lineH = Math.max(10, targetLine.yBottom - targetLine.yTop)
    const gapThresh = Math.max(24, lineH * 1.8)
    const hitIdx = targetLine.items.findIndex((i) => i.segment === hit!.segment)
    let leftIdx = hitIdx
    let rightIdx = hitIdx
    while (leftIdx > 0) {
      const prev = targetLine.items[leftIdx - 1]
      const curr = targetLine.items[leftIdx]
      if (curr.box.x - (prev.box.x + prev.box.width) > gapThresh) break
      leftIdx--
    }
    while (rightIdx < targetLine.items.length - 1) {
      const curr = targetLine.items[rightIdx]
      const next = targetLine.items[rightIdx + 1]
      if (next.box.x - (curr.box.x + curr.box.width) > gapThresh) break
      rightIdx++
    }
    const lineSegments = targetLine.items
      .slice(leftIdx, rightIdx + 1)
      .map((item) => item.segment)
    onTextSelection?.(buildSelectionFromSegments(lineSegments, "spatial"))
  }

  const updateDragSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    const pageElement = event.currentTarget
    const rect = pageElement.getBoundingClientRect()
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    const start = selectionStartRef.current
    if (!start) return
    if (Math.hypot(point.x - start.x, point.y - start.y) < 4) {
      return
    }
    window.getSelection()?.removeAllRanges()
    if (readableSegments.length === 0) return

    const lines = groupSegmentsIntoLines()
    if (lines.length === 0) return

    // Determine dragging trajectory (forward vs backward)
    const isForward =
      point.y > start.y + 6 ||
      (Math.abs(point.y - start.y) <= 6 && point.x >= start.x)

    const fromPt = isForward ? start : point
    const toPt = isForward ? point : start

    const findClosestLineIdx = (y: number) => {
      let closestIdx = 0
      let closestDist = Infinity
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]
        if (y >= l.yTop && y <= l.yBottom) return i
        const dist = Math.min(Math.abs(y - l.yTop), Math.abs(y - l.yBottom))
        if (dist < closestDist) {
          closestDist = dist
          closestIdx = i
        }
      }
      return closestIdx
    }

    const startLineIdx = findClosestLineIdx(fromPt.y)
    const endLineIdx = findClosestLineIdx(toPt.y)
    let firstLineIdx = Math.min(startLineIdx, endLineIdx)
    let lastLineIdx = Math.max(startLineIdx, endLineIdx)

    // Measure vertical proximity so drags purely in blank page margins use 2D box intersection
    // instead of snapping onto distant lines.
    const distYToLine = (y: number, lineIdx: number) => {
      const l = lines[lineIdx]
      if (y >= l.yTop - 6 && y <= l.yBottom + 6) return 0
      return Math.min(Math.abs(y - l.yTop), Math.abs(y - l.yBottom))
    }
    const startLineDist = distYToLine(fromPt.y, startLineIdx)
    const endLineDist = distYToLine(toPt.y, endLineIdx)

    let activeLines = lines.slice(firstLineIdx, lastLineIdx + 1)

    // Column/table detection: if all spanned lines share a clear vertical gutter and both
    // endpoints stay on the same side of that gutter, restrict selection to that column.
    if (activeLines.length >= 1) {
      const intervals = activeLines
        .flatMap((l) => l.items.map((it) => [it.box.x, it.box.x + it.box.width] as const))
        .sort((a, b) => a[0] - b[0])
      const avgH =
        activeLines.reduce((sum, l) => sum + Math.max(8, l.yBottom - l.yTop), 0) /
        Math.max(1, activeLines.length)
      const colGapThresh = Math.max(18, avgH * 1.35)
      const mergedBands: Array<[number, number]> = []
      for (const [x0, x1] of intervals) {
        const last = mergedBands[mergedBands.length - 1]
        if (!last || x0 - last[1] >= colGapThresh) {
          mergedBands.push([x0, x1])
        } else {
          last[1] = Math.max(last[1], x1)
        }
      }
      if (mergedBands.length > 1) {
        const bounds: Array<[number, number]> = []
        for (let b = 0; b < mergedBands.length; b++) {
          const leftBound =
            b === 0
              ? -Infinity
              : (mergedBands[b - 1][1] + mergedBands[b][0]) * 0.5
          const rightBound =
            b === mergedBands.length - 1
              ? Infinity
              : (mergedBands[b][1] + mergedBands[b + 1][0]) * 0.5
          bounds.push([leftBound, rightBound])
        }
        const startBand = bounds.findIndex(([lo, hi]) => fromPt.x >= lo && fromPt.x < hi)
        const endBand = bounds.findIndex(([lo, hi]) => toPt.x >= lo && toPt.x < hi)
        if (startBand !== -1 && startBand === endBand) {
          const [colMinX, colMaxX] = bounds[startBand]
          const colLines = activeLines
            .map((l) => {
              const filteredItems = l.items.filter((it) => {
                const cx = it.box.x + it.box.width * 0.5
                return cx >= colMinX && cx < colMaxX
              })
              if (filteredItems.length === 0) return null
              return { ...l, items: filteredItems }
            })
            .filter((l): l is NonNullable<typeof l> => Boolean(l))
          if (colLines.length > 0) {
            activeLines = colLines
          }
        }
      }
    }

    const matchedSegments: UnifiedTextSegment[] = []

    const dragBox = {
      minX: Math.min(start.x, point.x) - 3,
      maxX: Math.max(start.x, point.x) + 3,
      minY: Math.min(start.y, point.y) - 3,
      maxY: Math.max(start.y, point.y) + 3,
    }

    if (startLineDist > 30 && endLineDist > 30) {
      // Margin / sparse diagram drag: use 2D rubber-band intersection.
      for (const l of lines) {
        for (const it of l.items) {
          if (
            it.box.x + it.box.width >= dragBox.minX &&
            it.box.x <= dragBox.maxX &&
            it.box.y + it.box.height >= dragBox.minY &&
            it.box.y <= dragBox.maxY
          ) {
            matchedSegments.push(it.segment)
          }
        }
      }
    } else if (activeLines.length === 1) {
      const line = activeLines[0]
      const minX = Math.min(fromPt.x, toPt.x)
      const maxX = Math.max(fromPt.x, toPt.x)
      for (const item of line.items) {
        if (item.box.x + item.box.width >= minX && item.box.x <= maxX) {
          matchedSegments.push(item.segment)
        }
      }
    } else {
      for (let i = 0; i < activeLines.length; i++) {
        const line = activeLines[i]
        if (i === 0) {
          for (const item of line.items) {
            if (item.box.x + item.box.width >= fromPt.x) {
              matchedSegments.push(item.segment)
            }
          }
        } else if (i === activeLines.length - 1) {
          for (const item of line.items) {
            if (item.box.x <= toPt.x) {
              matchedSegments.push(item.segment)
            }
          }
        } else {
          for (const item of line.items) {
            matchedSegments.push(item.segment)
          }
        }
      }
    }

    const nextSelection = { start, end: point, segments: matchedSegments }
    dragSelectionRef.current = nextSelection
    setDragSelection(nextSelection)
  }

  useEffect(() => {
    if (!activeSelection) {
      dragSelectionRef.current = null
      setDragSelection(null)
    }
  }, [activeSelection])

  const finishDragSelection = () => {
    selectingRef.current = false
    selectionPointerIdRef.current = null
    const selection = dragSelectionRef.current
    dragSelectionRef.current = null
    setDragSelection(null)
    if (!selection || selection.segments.length === 0) {
      onTextSelection?.(null)
      return
    }
    justFinishedDragRef.current = true
    window.setTimeout(() => {
      justFinishedDragRef.current = false
    }, 120)
    onTextSelection?.(buildSelectionFromSegments(selection.segments, "spatial"))
  }

  const handleNativeTextSelection = () => {
    if (justFinishedDragRef.current) {
      justFinishedDragRef.current = false
      return
    }
    if (activeTool && activeTool !== "select" && activeTool !== "text") return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || readableSegments.length === 0) {
      onTextSelection?.(null)
      return
    }
    const selectedText = selection.toString().trim()
    if (!selectedText) {
      onTextSelection?.(null)
      return
    }

    const matchedSegments: UnifiedTextSegment[] = []
    const textLayerEl = textLayerRef.current
    let rangeClientRects: Array<{
      x: number
      y: number
      width: number
      height: number
    }> = []

    if (textLayerEl) {
      try {
        const range = selection.getRangeAt(0)
        const layerRect = textLayerEl.getBoundingClientRect()
        rangeClientRects = Array.from(range.getClientRects())
          .map((cr) => ({
            x: cr.left - layerRect.left,
            y: cr.top - layerRect.top,
            width: cr.width,
            height: cr.height,
          }))
          .filter((cr) => cr.width > 0.5 && cr.height > 0.5)
      } catch {}

      const spans = textLayerEl.querySelectorAll<HTMLElement>(
        "[data-segment-index]",
      )
      for (const spanEl of spans) {
        if (selection.containsNode(spanEl, true)) {
          const idx = Number(spanEl.dataset.segmentIndex)
          if (!Number.isNaN(idx) && readableSegments[idx]) {
            matchedSegments.push(readableSegments[idx])
          }
        }
      }
    }

    if (matchedSegments.length === 0 && textLayerEl && rangeClientRects.length) {
      for (const seg of readableSegments) {
        const box = segmentViewportRect(seg)
        const overlaps = rangeClientRects.some(
          (cr) =>
            box.x < cr.x + cr.width &&
            box.x + box.width > cr.x &&
            box.y < cr.y + cr.height &&
            box.y + box.height > cr.y,
        )
        if (overlaps) {
          matchedSegments.push(seg)
        }
      }
    }

    if (matchedSegments.length > 0) {
      const seenIds = new Set<string>()
      const uniqueMatched: UnifiedTextSegment[] = []
      for (const seg of matchedSegments) {
        const key = seg.id || `${seg.x}_${seg.y}`
        if (!seenIds.has(key)) {
          seenIds.add(key)
          uniqueMatched.push(seg)
        }
      }
      const segments: TextSelectionSegment[] = uniqueMatched.map(
        (segment) => {
          const rawBox = segmentViewportRect(segment)
          let clippedBox = rawBox

          if (rangeClientRects.length > 0 && viewport) {
            const lineRects = rangeClientRects.filter((cr) => {
              const vOverlap =
                Math.min(rawBox.y + rawBox.height, cr.y + cr.height) -
                Math.max(rawBox.y, cr.y)
              const hOverlap =
                Math.min(rawBox.x + rawBox.width, cr.x + cr.width) -
                Math.max(rawBox.x, cr.x)
            
  return (
                vOverlap > Math.min(rawBox.height, cr.height) * 0.25 &&
                hOverlap > 0
              )
            })
            if (lineRects.length > 0) {
              const minCrX = Math.min(...lineRects.map((cr) => cr.x))
              const maxCrX = Math.max(...lineRects.map((cr) => cr.x + cr.width))
              const left = Math.max(rawBox.x, minCrX)
              const right = Math.min(rawBox.x + rawBox.width, maxCrX)
              if (right - left >= 2) {
                clippedBox = {
                  x: left,
                  y: rawBox.y,
                  width: right - left,
                  height: rawBox.height,
                }
              }
            }
          }

          const pdfBounds = viewport
            ? viewportRectToAnnotationRect(viewport, clippedBox)
            : {
                x: segment.x,
                y: segment.y,
                width: segment.width,
                height: segment.height,
              }

          return {
            text: segment.text,
            source: segment.source,
            segmentId: segment.id,
            viewportBounds: clippedBox,
            bounds: pdfBounds,
          }
        },
      )
      onTextSelection?.({
        docId,
        page: index + 1,
        text: selectedText,
        segments,
        sources: [...new Set(segments.map((s) => s.source))],
        selectionMode: "native",
      })
    } else {
      onTextSelection?.(null)
    }
  }


  /**
   * Normalized highlight overlay rectangles shown both during a spatial drag and after
   * pointer release for spatial/OCR/double-click selections.
   */
  const selectionOverlayRects = useMemo(() => {
    if (!viewport) return []
    const isCurrentActive =
      Boolean(activeSelection) &&
      activeSelection!.docId === docId &&
      activeSelection!.page === index + 1 &&
      activeSelection!.segments.length > 0

    const sourceBoxes =
      dragSelection && dragSelection.segments.length > 0
        ? dragSelection.segments.map((seg) => segmentViewportRect(seg))
        : isCurrentActive && activeSelection!.selectionMode !== "native"
          ? activeSelection!.segments.map((seg) => {
              const box = pdfBoxToViewport(viewport, seg.bounds)
              return {
                x: box.left,
                y: box.top,
                width: box.width,
                height: box.height,
              }
            })
          : []

    if (sourceBoxes.length === 0) return []
    return normalizeTextSelectionRects(sourceBoxes)
  }, [viewport, dragSelection, activeSelection, docId, index])

  if (!viewport) {
    const isLandscape = rotation === 90 || rotation === 270
    const w = BASE_W * (zoom / 100)
    const h = BASE_H * (zoom / 100)
  
  return (
      <div
        style={{ width: isLandscape ? h : w, height: isLandscape ? w : h }}
        className="page-skeleton flex items-center justify-center shadow-md shrink-0"
      >
        <span className="text-muted-foreground text-xs">
          {pageLoadError ?? `Loading page ${index + 1}...`}
        </span>
      </div>
    )
  }


  return (
    <div
      style={{
        width: viewport.width,
        height: viewport.height,
        minWidth: viewport.width,
        minHeight: viewport.height,
        cursor:
          activeTool === "eraser"
            ? ERASER_CURSOR_CSS
            : canSpatialSelect
              ? "text"
              : undefined,
      }}
      className="relative flex items-center justify-center shrink-0"
      data-page-index={index}
      data-page-width={viewport.width}
      data-page-height={viewport.height}
      data-rotation={viewport.rotation}
      onPointerDown={(event) => {
        if (event.pointerType === "touch") return
        if (event.button !== 0 || !canSpatialSelect || readableSegments.length === 0)
          return
        const targetEl = event.target as HTMLElement | null
        if (
          targetEl?.closest(
            "a, button, input, textarea, select, [data-link-overlay], [data-form-field], [data-form-field-type], [data-form-field-layer], [data-selection-popover]",
          )
        ) {
          return
        }
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {}
        selectingRef.current = true
        selectionPointerIdRef.current = event.pointerId
        const rect = event.currentTarget.getBoundingClientRect()
        selectionStartRef.current = {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        }
        dragSelectionRef.current = null
        setDragSelection(null)
        onTextSelection?.(null)
      }}
      onPointerMove={(event) => {
        if (canSpatialSelect && selectingRef.current)
          updateDragSelection(event)
      }}
      onPointerUp={(event) => {
        if (canSpatialSelect && selectingRef.current) {
          updateDragSelection(event)
          const hadDragSegments =
            (dragSelectionRef.current?.segments.length ?? 0) > 0
          if (activeTool === "text" || hadDragSegments) {
            finishDragSelection()
          } else {
            selectingRef.current = false
            selectionPointerIdRef.current = null
            dragSelectionRef.current = null
            setDragSelection(null)
          }
          if (
            selectionPointerIdRef.current !== null &&
            event.currentTarget.hasPointerCapture(selectionPointerIdRef.current)
          ) {
            event.currentTarget.releasePointerCapture(
              selectionPointerIdRef.current,
            )
          }
          selectionStartRef.current = null
        }
      }}
      onPointerCancel={() => {
        selectingRef.current = false
        selectionStartRef.current = null
        dragSelectionRef.current = null
        setDragSelection(null)
        onTextSelection?.(null)
      }}
      onDoubleClick={(event) => {
        if (!canSpatialSelect) return
        const targetEl = event.target as HTMLElement | null
        if (
          targetEl?.closest(
            "a, button, input, textarea, select, [data-link-overlay], [data-form-field], [data-form-field-type], [data-form-field-layer], [data-selection-popover]",
          )
        ) {
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        selectWordOrLineAtPoint(
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          "word",
        )
      }}
      onClick={(event) => {
        if (event.detail !== 3 || !canSpatialSelect) return
        const targetEl = event.target as HTMLElement | null
        if (
          targetEl?.closest(
            "a, button, input, textarea, select, [data-link-overlay], [data-form-field], [data-form-field-type], [data-form-field-layer], [data-selection-popover]",
          )
        ) {
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        selectWordOrLineAtPoint(
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          "line",
        )
      }}
    >
      <div
        style={{ width: viewport.width, height: viewport.height }}
        data-annotation-surface="true"
        data-active-tool={activeTool || "select"}
        data-page-appearance={pageAppearance}
        className={`annotation-surface ${
          canvasVisible ? getSurfaceBackdropClass(pageAppearance) : "page-skeleton"
        } overflow-hidden relative flex flex-col rounded-[2px] transition-[box-shadow,ring-color] duration-200 ${
          isCurrent
            ? "shadow-[0_12px_44px_-10px_rgba(0,0,0,0.85),0_4px_16px_rgba(0,0,0,0.6)] ring-1 ring-white/15 [.light_&]:shadow-[0_10px_28px_-6px_rgba(15,23,42,0.16),0_2px_8px_rgba(15,23,42,0.08)] [.light_&]:ring-black/10"
            : "shadow-[0_8px_32px_-8px_rgba(0,0,0,0.7),0_2px_8px_rgba(0,0,0,0.5)] ring-1 ring-white/10 [.light_&]:shadow-[0_8px_24px_-6px_rgba(15,23,42,0.14),0_2px_6px_rgba(15,23,42,0.06)] [.light_&]:ring-black/8"
        }`}
      >
        <canvas
          ref={canvasRef}
          style={{
            width: viewport.width,
            height: viewport.height,
            opacity: canvasVisible ? 1 : 0,
            filter: canvasSurfaceFilter,
            transition: "opacity 160ms var(--ease-out), filter 160ms var(--ease-out)",
          }}
          className="block absolute inset-0 z-0 pointer-events-none"
        />
        {renderError && (
          <div
            data-page-render-error="true"
            className={`absolute inset-0 z-20 flex items-center justify-center px-4 text-center text-xs ${
              pageAppearance === "dark"
                ? "bg-[#16181d]/92 text-red-400"
                : pageAppearance === "sepia"
                  ? "bg-[#f5eee0]/92 text-red-800"
                  : "bg-card/92 text-[var(--status-danger)]"
            }`}
          >
            {renderError}
          </div>
        )}
        <div
          ref={textLayerRef}
          data-has-custom-selection={
            selectionOverlayRects.length > 0 ? "true" : undefined
          }
          className="textLayer absolute inset-0 z-10"
          style={{
            width: viewport.width,
            height: viewport.height,
            mixBlendMode: pageAppearance === "dark" ? "normal" : "multiply",
            pointerEvents:
              activeTool === "eraser" ||
              (activeTool && activeTool !== "select" && activeTool !== "text")
                ? "none"
                : "auto",
          }}
          onMouseUp={handleNativeTextSelection}
        >
          {searchMatches
            ?.find((m) => m.page === index)
            ?.bounds?.map((seg: any, i: number) => {
              const box = pdfBoxToViewport(viewport, seg)
              const isActive =
                activeMatch &&
                activeMatch.page === index &&
                activeMatch.boundIndex === i
              const isDarkPage = pageAppearance === "dark"

              return (
                <div
                  key={"match" + i}
                  style={{
                    position: "absolute",
                    left: box.left,
                    top: box.top,
                    width: box.width,
                    height: box.height,
                    background: isDarkPage
                      ? isActive
                        ? "rgba(245, 158, 11, 0.32)"
                        : "rgba(250, 204, 21, 0.22)"
                      : isActive
                        ? "rgba(245, 158, 11, 0.65)"
                        : "rgba(246, 216, 96, 0.45)",
                    border: isDarkPage
                      ? isActive
                        ? "1.5px solid #FBBF24"
                        : "1px solid rgba(250, 204, 21, 0.55)"
                      : isActive
                        ? "1.5px solid rgba(217, 119, 6, 0.95)"
                        : "1px solid rgba(234, 179, 8, 0.4)",
                    boxShadow: isActive
                      ? isDarkPage
                        ? "0 0 8px rgba(251, 191, 36, 0.45)"
                        : "0 0 10px rgba(245, 158, 11, 0.7)"
                      : "none",
                    pointerEvents: "none",
                    borderRadius: 2,
                    zIndex: isActive ? 15 : 12,
                    transition:
                      "background-color 150ms var(--ease-micro), border-color 150ms var(--ease-micro), box-shadow 150ms var(--ease-micro)",
                  }}
                />
              )
            })}
          <MemoizedTextLayer
            textLayerData={readableSegments}
            viewport={viewport}
          />
        </div>
        {selectionOverlayRects.map((rect, rIdx) => (
          <div
            key={`selection-rect-${rIdx}`}
            className="text-selection-highlight pointer-events-none absolute z-[14] rounded-[2px] transition-opacity duration-100"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              backgroundColor:
                pageAppearance === "dark"
                  ? "rgba(56, 189, 248, 0.34)"
                  : "rgba(56, 189, 248, 0.24)",
            }}
          />
        ))}
        {onNavigateToPage && (
          <LinkOverlayLayer
            docId={docId}
            pageIndex={index}
            viewport={viewport}
            activeTool={activeTool || "select"}
            onNavigateToPage={onNavigateToPage}
            onNotice={onNotice}
          />
        )}
        <FormFieldLayer
          docId={docId}
          pageIndex={index}
          viewport={viewport}
          activeTool={activeTool || "select"}
          pageAppearance={pageAppearance}
          draftValues={formDraftValues}
          onFieldChange={onFormFieldChange}
          onFieldsDetected={onFormFieldsDetected}
          onInspectSignatures={onInspectSignatures}
        />
        <SvgAnnotationLayer
          key={`${docId}-${index}`}
          docId={docId}
          page={index + 1}
          viewport={viewport}
          activeTool={activeTool || "select"}
        />
      </div>
    </div>
  )
})
