import { useState, useEffect, useLayoutEffect, useCallback } from "react"
import { useShallow } from "zustand/react/shallow"
import { useAnnotationStore } from "../../stores/useAnnotationStore"
import { isTauriContext } from "../../services/tauri"
import { NativePdfEngine } from "../../services/pdf/engine"
import { selectionText } from "../../services/pdf/selectionText"
import {
  isUnreadable,
  normalizeTextSelectionRects,
  type TextSelection,
  type TextSelectionSegment,
} from "../../services/pdf/text"
import { pdfBoxToViewport } from "../../utils/coordinates"
import type { ViewMode } from "../../types"

export type AnnotateTool =
  | "select"
  | "highlight"
  | "pen"
  | "shape"
  | "text"
  | "note"
  | "eraser"

export interface SelectionAnchor {
  x: number
  y: number
  placement: "above" | "below"
  arrowOffset: number
}

interface UseReaderAnnotationsParams {
  docId: string | undefined
  zoom: number
  rotation: number
  viewMode: ViewMode
  showThumbs: boolean
  page: number
  containerRef: React.RefObject<HTMLDivElement | null>
  onNotice?: (message: string, isError?: boolean) => void
}

export function useReaderAnnotations({
  docId,
  zoom,
  rotation,
  viewMode,
  showThumbs,
  page,
  containerRef,
  onNotice,
}: UseReaderAnnotationsParams) {
  const [activeTool, setActiveTool] = useState<AnnotateTool>("select")
  const [textSelection, setTextSelection] = useState<TextSelection | null>(null)
  const [isReReadingOcr, setIsReReadingOcr] = useState(false)
  const [selectionAnchor, setSelectionAnchor] =
    useState<SelectionAnchor | null>(null)

  const {
    addAnnotation,
    loadAnnotations,
    undo: undoAnnotations,
    redo: redoAnnotations,
    toolSettings,
    setToolSettings,
  } = useAnnotationStore(
    useShallow((state) => ({
      addAnnotation: state.addAnnotation,
      loadAnnotations: state.loadAnnotations,
      undo: state.undo,
      redo: state.redo,
      toolSettings: state.toolSettings,
      setToolSettings: state.setToolSettings,
    })),
  )

  const clearSelection = useCallback(() => {
    setTextSelection(null)
    setSelectionAnchor(null)
    window.getSelection()?.removeAllRanges()
  }, [])

  const handleTextSelection = useCallback((selection: TextSelection | null) => {
    setTextSelection(selection)
  }, [])

  const handleReReadSelectionOcr = useCallback(async () => {
    if (!textSelection || !docId || !isTauriContext() || isReReadingOcr) return
    if (textSelection.segments.length === 0) return

    const minX = Math.min(...textSelection.segments.map((s) => s.bounds.x))
    const minY = Math.min(...textSelection.segments.map((s) => s.bounds.y))
    const maxX = Math.max(
      ...textSelection.segments.map((s) => s.bounds.x + s.bounds.width),
    )
    const maxY = Math.max(
      ...textSelection.segments.map((s) => s.bounds.y + s.bounds.height),
    )
    const rect = {
      x: Math.max(0, minX - 4),
      y: Math.max(0, minY - 4),
      width: Math.max(12, maxX - minX + 8),
      height: Math.max(12, maxY - minY + 8),
    }

    const pageIndex = textSelection.page - 1
    setIsReReadingOcr(true)
    try {
      const existing = await NativePdfEngine.getHybridTextLayer(docId, pageIndex)
      const merged = await NativePdfEngine.ocrRegion(
        docId,
        pageIndex,
        rect,
        existing,
      )
      const overlaps = (
        a: { x: number; y: number; width: number; height: number },
        b: { x: number; y: number; width: number; height: number },
      ) => {
        const xOverlap =
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        const yOverlap =
          Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
        return xOverlap > 0 && yOverlap > 0
      }

      const fresh = merged.filter(
        (seg) =>
          !isUnreadable(seg) &&
          (seg.text || "").trim().length > 0 &&
          overlaps(seg, rect),
      )

      if (fresh.length === 0) {
        onNotice?.("No additional readable text found in selected region")
        return
      }

      const pageMeta = await NativePdfEngine.getPageMeta(docId, pageIndex)
      const vp = NativePdfEngine.getViewport(pageMeta, zoom / 100, rotation)
      const nextSegments: TextSelectionSegment[] = fresh.map((seg) => {
        const box = pdfBoxToViewport(vp, seg)
        return {
          text: seg.text,
          source: seg.source,
          segmentId: seg.id,
          viewportBounds: {
            x: box.left,
            y: box.top,
            width: box.width,
            height: box.height,
          },
          bounds: {
            x: seg.x,
            y: seg.y,
            width: seg.width,
            height: seg.height,
          },
        }
      })

      const nextText = selectionText(
        fresh.map((seg) => ({
          text: (seg.text || "").trim(),
          x: seg.x,
          y: seg.y,
          width: seg.width,
          height: seg.height,
        })),
      )

      window.getSelection()?.removeAllRanges()
      setTextSelection({
        docId,
        page: textSelection.page,
        text: nextText || textSelection.text,
        segments: nextSegments,
        sources: [...new Set(nextSegments.map((s) => s.source))],
        selectionMode: "spatial",
      })
    } catch (err: any) {
      onNotice?.(
        `Re-read OCR failed: ${String(err?.message || err)}`,
        true,
      )
    } finally {
      setIsReReadingOcr(false)
    }
  }, [textSelection, docId, isReReadingOcr, zoom, rotation, onNotice])

  const createSelectionAnnotation = useCallback(
    (
      kind: "highlight" | "underline" | "strikethrough" | "note",
      colorOverride?: string,
    ) => {
      if (!textSelection || !docId) return
      const rects = normalizeTextSelectionRects(
        textSelection.segments.map((s) => s.bounds),
      )
      if (rects.length === 0) return
      const newId = crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2, 10)
      if (kind === "highlight") {
        const chosenColor = colorOverride || toolSettings.highlightColor
        if (colorOverride) {
          setToolSettings({ highlightColor: colorOverride })
        }
        addAnnotation({
          id: newId,
          docId,
          page: textSelection.page,
          type: "highlight",
          color: chosenColor,
          rects,
          opacity: 0.42,
          selectedText: textSelection.text,
        })
      } else if (kind === "note") {
        const noteX = rects[0].x
        const noteY = Math.max(8, rects[0].y - 6)
        const initialNote = textSelection.text
        addAnnotation({
          id: newId,
          docId,
          page: textSelection.page,
          type: "note",
          color: toolSettings.noteColor,
          x: noteX,
          y: noteY,
          note: initialNote || "Note",
        })
        window.dispatchEvent(
          new CustomEvent("aura:open-note-editor", {
            detail: {
              annotationId: newId,
              docId,
              page: textSelection.page,
              pdfX: noteX,
              pdfY: noteY,
              text: initialNote,
              color: toolSettings.noteColor || "#F6D860",
            },
          }),
        )
      } else {
        addAnnotation({
          id: newId,
          docId,
          page: textSelection.page,
          type: kind,
          color: kind === "underline" ? "#3b82f6" : "#ef4444",
          rects,
          selectedText: textSelection.text,
        })
      }
      clearSelection()
    },
    [
      textSelection,
      docId,
      addAnnotation,
      toolSettings.highlightColor,
      toolSettings.noteColor,
      setToolSettings,
      clearSelection,
    ],
  )

  useEffect(() => {
    clearSelection()
  }, [docId, activeTool, zoom, rotation, clearSelection])

  const updateSelectionAnchor = useCallback(() => {
    if (!textSelection) {
      setSelectionAnchor(null)
      return
    }
    const containerEl = containerRef.current
    if (!containerEl) return
    const containerRect = containerEl.getBoundingClientRect()

    const sel = window.getSelection()
    if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0)
      const rangeRect = range.getBoundingClientRect()
      if (rangeRect.width > 0 && rangeRect.height > 0) {
        const rawX = (rangeRect.left + rangeRect.right) / 2 - containerRect.left
        const topY = rangeRect.top - containerRect.top
        const bottomY = rangeRect.bottom - containerRect.top

        if (
          rangeRect.bottom < containerRect.top ||
          rangeRect.top > containerRect.bottom
        ) {
          setSelectionAnchor(null)
          return
        }

        const halfPopoverW = 185
        const clampedX = Math.max(
          halfPopoverW + 12,
          Math.min(containerRect.width - halfPopoverW - 12, rawX),
        )
        const arrowOffset = Math.max(-125, Math.min(125, rawX - clampedX))

        if (topY >= 62) {
          setSelectionAnchor({
            x: clampedX,
            y: topY - 12,
            placement: "above",
            arrowOffset,
          })
        } else {
          setSelectionAnchor({
            x: clampedX,
            y: bottomY + 12,
            placement: "below",
            arrowOffset,
          })
        }
        return
      }
    }

    if (!textSelection.segments.length) {
      setSelectionAnchor(null)
      return
    }

    const pageEl = containerEl.querySelector<HTMLElement>(
      `[data-page-index="${textSelection.page - 1}"]`,
    )
    if (!pageEl) {
      setSelectionAnchor(null)
      return
    }

    const viewportBoxes = textSelection.segments
      .map((s) => s.viewportBounds)
      .filter(
        (b): b is { x: number; y: number; width: number; height: number } =>
          Boolean(b && b.width > 0 && b.height > 0),
      )
    const merged = normalizeTextSelectionRects(viewportBoxes)
    if (!merged.length) {
      setSelectionAnchor(null)
      return
    }

    const topLine = merged[0]
    const bottomLine = merged[merged.length - 1]
    const minX = Math.min(...merged.map((r) => r.x))
    const maxX = Math.max(...merged.map((r) => r.x + r.width))
    const centerInPage =
      merged.length === 1
        ? topLine.x + topLine.width / 2
        : (minX + maxX) / 2

    const pageRect = pageEl.getBoundingClientRect()

    const rawX = pageRect.left - containerRect.left + centerInPage
    const topY = pageRect.top - containerRect.top + topLine.y
    const bottomY =
      pageRect.top - containerRect.top + (bottomLine.y + bottomLine.height)

    if (bottomY < 0 || topY > containerRect.height) {
      setSelectionAnchor(null)
      return
    }

    const halfPopoverW = 185
    const clampedX = Math.max(
      halfPopoverW + 12,
      Math.min(containerRect.width - halfPopoverW - 12, rawX),
    )
    const arrowOffset = Math.max(-125, Math.min(125, rawX - clampedX))

    if (topY >= 62) {
      setSelectionAnchor({
        x: clampedX,
        y: topY - 12,
        placement: "above",
        arrowOffset,
      })
    } else {
      setSelectionAnchor({
        x: clampedX,
        y: bottomY + 12,
        placement: "below",
        arrowOffset,
      })
    }
  }, [textSelection, containerRef])

  useEffect(() => {
    if (!textSelection) return

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest?.("[data-selection-popover]")) return
      clearSelection()
    }

    const onSelectionChange = () => {
      if (textSelection.selectionMode === "spatial") return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        clearSelection()
      } else {
        updateSelectionAnchor()
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearSelection()
      }
    }

    window.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("selectionchange", onSelectionChange)
    window.addEventListener("keydown", onKeyDown)

    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("selectionchange", onSelectionChange)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [textSelection, clearSelection, updateSelectionAnchor])

  useLayoutEffect(() => {
    updateSelectionAnchor()
  }, [updateSelectionAnchor, zoom, rotation, viewMode, showThumbs, page])

  useEffect(() => {
    if (!textSelection) return
    let rafId: number | null = null
    const handleScrollOrResize = () => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        updateSelectionAnchor()
      })
    }
    window.addEventListener("scroll", handleScrollOrResize, {
      capture: true,
      passive: true,
    })
    window.addEventListener("resize", handleScrollOrResize, { passive: true })

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      window.removeEventListener("scroll", handleScrollOrResize, {
        capture: true,
      })
      window.removeEventListener("resize", handleScrollOrResize)
    }
  }, [textSelection, updateSelectionAnchor])

  useEffect(() => {
    const onCopy = (event: KeyboardEvent) => {
      if (
        !textSelection ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "c"
      ) {
        return
      }
      event.preventDefault()
      void navigator.clipboard?.writeText(textSelection.text)
    }
    document.addEventListener("keydown", onCopy)

    return () => document.removeEventListener("keydown", onCopy)
  }, [textSelection])

  return {
    activeTool,
    setActiveTool,
    textSelection,
    selectionAnchor,
    isReReadingOcr,
    handleTextSelection,
    clearSelection,
    createSelectionAnnotation,
    handleReReadSelectionOcr,
    addAnnotation,
    loadAnnotations,
    undoAnnotations,
    redoAnnotations,
    toolSettings,
    setToolSettings,
  }
}
