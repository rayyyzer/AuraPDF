import {
  useRef,
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
  useMemo,
  forwardRef,
  useImperativeHandle,
  memo,
} from "react"

import { useVirtualizer } from "@tanstack/react-virtual"
import type { Doc, FormFieldDto, FormFieldUpdate } from "../../types"
import { NativePdfEngine } from "../../services/pdf/engine"
import type { FormFieldDraftValue } from "./FormFieldLayer"

const BASE_W = 520
const BASE_H = 720
const MAX_DIMENSION_CACHE_DOCS = 24

const dimensionCache = new Map<string, Record<number, {
  w: number
  h: number
}>>()

export interface ContinuousViewProps {
  doc: Doc
  numPages: number
  zoom: number
  rotation: number
  page: number
  setPage: (p: number) => void
  PageCardComponent: any
  twoPage?: boolean
  activeTool?: string
  searchMatches?: any[]
  activeMatch?: { page: number; boundIndex: number } | null
  onTextSelection?: (sel: any) => void
  activeSelection?: any
  fitMode?: string
  isFullscreen?: boolean
  onNavigateToPage?: (page: number) => void
  onNotice?: (message: string, isError?: boolean) => void
  formDraftValues?: Record<string, FormFieldDraftValue>
  onFormFieldChange?: (
    update: FormFieldUpdate,
    affectedUpdates?: FormFieldUpdate[],
  ) => void
  onFormFieldsDetected?: (pageIndex: number, fields: FormFieldDto[]) => void
  onInspectSignatures?: () => void
}

export interface ContinuousViewRef {
  scrollToPage: (pageNumber: number, offset?: number) => void
  measureNow: () => void
  getScrollElement: () => HTMLDivElement | null
  getPreviewElement: () => HTMLDivElement | null
  scrollToPageAnchor: (
    pageIndex: number,
    u: number,
    v: number,
    focalClientX: number,
    focalClientY: number,
  ) => boolean
}

export const ContinuousView = memo(
  forwardRef<ContinuousViewRef, ContinuousViewProps>(
    (
      {
        doc,
        numPages,
        zoom,
        rotation,
        page,
        setPage,
        PageCardComponent,
        twoPage,
        activeTool,
        searchMatches,
        activeMatch,
        onTextSelection,
        activeSelection,
        fitMode = "manual",
        isFullscreen: _isFullscreen = false,
        onNavigateToPage,
        onNotice,
        formDraftValues,
        onFormFieldChange,
        onFormFieldsDetected,
        onInspectSignatures,
      },
      ref,
    ) => {
      const parentRef = useRef<HTMLDivElement>(null)
      const stageRef = useRef<HTMLDivElement>(null)
      const contentRef = useRef<HTMLDivElement>(null)
      const [containerWidth, setContainerWidth] = useState(0)
      const [measureVersion, setMeasureVersion] = useState(0)

      useEffect(() => {
        if (!parentRef.current) return
        const observer = new ResizeObserver((entries) => {
          for (const entry of entries) {
            setContainerWidth(entry.contentRect.width)
          }
        })
        observer.observe(parentRef.current)
        return () => observer.disconnect()
      }, [])

      const itemsCount = twoPage ? Math.ceil(numPages / 2) : numPages

      const throttleRef = useRef<number | null>(null)

      useEffect(() => {
        return () => {
          if (throttleRef.current) {
            clearTimeout(throttleRef.current)
            throttleRef.current = null
          }
        }
      }, [])

      const docCache = useMemo(() => {
        const existing = dimensionCache.get(doc.id)
        if (existing) {
          dimensionCache.delete(doc.id)
          dimensionCache.set(doc.id, existing)
          return existing
        }
        const entry: Record<number, { w: number; h: number }> = {}
        dimensionCache.set(doc.id, entry)
        while (dimensionCache.size > MAX_DIMENSION_CACHE_DOCS) {
          const oldestKey = dimensionCache.keys().next().value
          if (oldestKey !== undefined) {
            dimensionCache.delete(oldestKey)
          } else {
            break
          }
        }
        return entry
      }, [doc.id])

      const resolvePageMeta = useCallback(
        (pageIdx: number) => {
          const cached = docCache[pageIdx]
          if (cached) return cached
          const engineMeta = NativePdfEngine.getCachedPageMeta(doc.id, pageIdx)
          if (engineMeta) {
            const entry = { w: engineMeta.width, h: engineMeta.height }
            docCache[pageIdx] = entry
            return entry
          }
          return { w: BASE_W, h: BASE_H }
        },
        [docCache, doc.id],
      )

      const getPageZoom = useCallback(
        (pageIdx: number) => {
          if (fitMode !== "width" || containerWidth <= 0) return zoom
          const meta = resolvePageMeta(pageIdx)
          const rotated = rotation === 90 || rotation === 270
          const baseW = rotated ? meta.h : meta.w

          const padding = twoPage ? 48 : 32 // 16px outer edges + 16px middle gap for two pages
          const availableW = twoPage
            ? (containerWidth - padding) / 2
            : containerWidth - padding
          const targetW = Math.max(100, availableW)

          return (targetW / baseW) * 100
        },
        [fitMode, containerWidth, zoom, rotation, resolvePageMeta, twoPage],
      )

      const rowLayout = useMemo(() => {
        const count = itemsCount
        const sizes = new Array<number>(count)
        const starts = new Array<number>(count)
        const pageWidths = new Array<number>(numPages)
        const pageHeights = new Array<number>(numPages)
        const rotated = rotation === 90 || rotation === 270
        let offset = 0
        let maxRowWidth = 0

        for (let rowIdx = 0; rowIdx < count; rowIdx++) {
          const p1 = twoPage ? rowIdx * 2 : rowIdx
          const p2 = twoPage && rowIdx * 2 + 1 < numPages ? rowIdx * 2 + 1 : -1

          const m1 = resolvePageMeta(p1)
          const z1 = getPageZoom(p1) / 100
          const w1 = (rotated ? m1.h : m1.w) * z1
          const h1 = (rotated ? m1.w : m1.h) * z1
          if (p1 < numPages) {
            pageWidths[p1] = w1
            pageHeights[p1] = h1
          }

          let rowH = h1
          let rowW = w1
          if (p2 !== -1) {
            const m2 = resolvePageMeta(p2)
            const z2 = getPageZoom(p2) / 100
            const w2 = (rotated ? m2.h : m2.w) * z2
            const h2 = (rotated ? m2.w : m2.h) * z2
            pageWidths[p2] = w2
            pageHeights[p2] = h2
            rowH = Math.max(h1, h2)
            rowW = w1 + 16 + w2
          } else if (twoPage) {
            rowW = w1 + 16 + w1
          }

          const size = Math.ceil(rowH) + (rowIdx === 0 ? 8 : 16)
          starts[rowIdx] = offset
          sizes[rowIdx] = size
          offset += size
          if (rowW > maxRowWidth) maxRowWidth = rowW
        }

        return {
          starts,
          sizes,
          pageWidths,
          pageHeights,
          totalHeight: offset,
          maxRowWidth,
        }
      }, [
        itemsCount,
        twoPage,
        numPages,
        rotation,
        resolvePageMeta,
        getPageZoom,
        measureVersion,
      ])

      const rowLayoutRef = useRef(rowLayout)
      rowLayoutRef.current = rowLayout

      const rowVirtualizer = useVirtualizer({
        count: itemsCount,

        getScrollElement: () => parentRef.current,

        estimateSize: (index) => rowLayoutRef.current.sizes[index] ?? 736,

        overscan: zoom >= 200 ? 1 : 2,

        onChange: () => {
          // Update page based on scroll using synchronous rowLayout coordinates
          if (!parentRef.current) return
          const virtualItems = rowVirtualizer.getVirtualItems()
          const layout = rowLayoutRef.current

          if (virtualItems.length > 0) {
            const center =
              parentRef.current.scrollTop + parentRef.current.clientHeight / 2
            let closest = virtualItems[0]
            let minDiff = Infinity
            for (const item of virtualItems) {
              const start = layout.starts[item.index] ?? item.start
              const size = layout.sizes[item.index] ?? item.size
              const diff = Math.abs(start + size / 2 - center)
              if (diff < minDiff) {
                minDiff = diff
                closest = item
              }
            }
            const newPage = twoPage ? closest.index * 2 + 1 : closest.index + 1

            if (newPage !== page) {
              if (throttleRef.current) clearTimeout(throttleRef.current)
              throttleRef.current = window.setTimeout(
                () => setPage(newPage),
                100,
              )
            }
          }
        },
      })

      const syncMeasureAndStageHeight = useCallback(() => {
        if (contentRef.current) {
          contentRef.current.style.transform = ""
          contentRef.current.style.transformOrigin = ""
          contentRef.current.style.transition = ""
          contentRef.current.style.willChange = ""
        }
        rowVirtualizer.measure()
        if (stageRef.current) {
          stageRef.current.style.height = `${rowLayoutRef.current.totalHeight}px`
        }
      }, [rowVirtualizer])

      // Measure synchronously before paint so parent zoom scroll-anchoring sees accurate
      // post-zoom row heights instead of clamping against stale scrollHeight.
      useLayoutEffect(() => {
        syncMeasureAndStageHeight()
      }, [rowLayout, syncMeasureAndStageHeight])

      const handleMeasure = useCallback(
        (index: number, baseW: number, baseH: number) => {
          const current = docCache[index]
          if (
            !current ||
            Math.abs(current.w - baseW) > 1 ||
            Math.abs(current.h - baseH) > 1
          ) {
            docCache[index] = { w: baseW, h: baseH }
            setMeasureVersion((v) => v + 1)
          }
        },
        [docCache],
      )

      const pageColWidth =
        fitMode === "width" && containerWidth > 0
          ? Math.max(0, containerWidth - 32)
          : Math.ceil(rowLayout.maxRowWidth)
      const pageColWidthRef = useRef(pageColWidth)
      pageColWidthRef.current = pageColWidth

      const virtualItems = rowVirtualizer.getVirtualItems()
      const firstVirtual = virtualItems[0]
      const lastVirtual = virtualItems[virtualItems.length - 1]
      const mountedStart = firstVirtual
        ? (rowLayout.starts[firstVirtual.index] ?? 0)
        : 0
      const mountedEnd = lastVirtual
        ? (rowLayout.starts[lastVirtual.index] ?? 0) +
          (rowLayout.sizes[lastVirtual.index] ?? 0)
        : rowLayout.totalHeight
      const mountedHeight = Math.max(1, mountedEnd - mountedStart)

      // Page prop is now strictly for UI synchronization (current active page).
      // External navigation is handled imperatively via scrollToPage() via the ContinuousViewRef.

      useImperativeHandle(ref, () => ({
        scrollToPage: (pageNumber: number, offset?: number) => {
          const targetIdx = twoPage
            ? Math.floor((pageNumber - 1) / 2)
            : pageNumber - 1

          const distance = Math.abs(pageNumber - page)
          const behavior = distance <= 3 ? "smooth" : "auto"
          const targetStart = rowLayoutRef.current.starts[targetIdx] ?? 0
          const extra = offset ? offset * (zoom / 100) : 0

          rowVirtualizer.scrollToOffset(Math.max(0, targetStart + extra), {
            align: "start",
            behavior,
          })
        },
        measureNow: syncMeasureAndStageHeight,
        getScrollElement: () => parentRef.current,
        getPreviewElement: () => contentRef.current,
        scrollToPageAnchor: (
          pageIndex: number,
          u: number,
          v: number,
          focalClientX: number,
          focalClientY: number,
        ) => {
          const scrollEl = parentRef.current
          if (!scrollEl || pageIndex < 0 || pageIndex >= numPages) return false
          const layout = rowLayoutRef.current
          const rowIdx = twoPage ? Math.floor(pageIndex / 2) : pageIndex
          const rowStart = layout.starts[rowIdx]
          if (rowStart === undefined) return false

          const rowPadTop = rowIdx === 0 ? 0 : 8
          const pageW = layout.pageWidths[pageIndex] ?? BASE_W * (zoom / 100)
          const pageH = layout.pageHeights[pageIndex] ?? BASE_H * (zoom / 100)
          const pageTopInScroll = rowStart + rowPadTop

          const stagePadInline = 16
          const effectiveClientW =
            scrollEl.clientWidth ||
            containerWidth ||
            pageColWidthRef.current + stagePadInline * 2
          const stageInnerW = Math.max(
            effectiveClientW - stagePadInline * 2,
            pageColWidthRef.current,
          )
          let pageLeftInScroll: number
          if (twoPage) {
            const leftIdx = rowIdx * 2
            const rightIdx = leftIdx + 1
            const leftW = layout.pageWidths[leftIdx] ?? pageW
            const rightW =
              rightIdx < numPages ? (layout.pageWidths[rightIdx] ?? leftW) : leftW
            const pairW = leftW + 16 + rightW
            const pairLeft =
              stagePadInline + Math.max(0, (stageInnerW - pairW) / 2)
            pageLeftInScroll =
              pageIndex === leftIdx ? pairLeft : pairLeft + leftW + 16
          } else {
            pageLeftInScroll =
              stagePadInline + Math.max(0, (stageInnerW - pageW) / 2)
          }

          const scrollRect = scrollEl.getBoundingClientRect()
          const targetScrollLeft =
            pageLeftInScroll + u * pageW - (focalClientX - scrollRect.left)
          const targetScrollTop =
            pageTopInScroll + v * pageH - (focalClientY - scrollRect.top)

          scrollEl.scrollLeft = Math.max(0, targetScrollLeft)
          scrollEl.scrollTop = Math.max(0, targetScrollTop)
          rowVirtualizer.measure()
          return true
        },
      }))

      // Ensure horizontal scroll extents accommodate zoomed pages without clipping left edges.
      const scaledRowWidth = pageColWidth + 32
      const contentWidthStyle =
        containerWidth > 0 && scaledRowWidth > containerWidth
          ? `${scaledRowWidth}px`
          : "100%"

      return (
        <div
          ref={parentRef}
          data-reader-viewport="true"
          className="flex-1 overflow-auto w-full h-full relative"
        >
          <div
            ref={stageRef}
            style={{
              height: `${rowLayout.totalHeight}px`,
              width: contentWidthStyle,
              minWidth: "100%",
              paddingInline: "16px",
              position: "relative",
            }}
          >
            <div
              ref={contentRef}
              style={{
                position: "relative",
                top: `${mountedStart}px`,
                height: `${mountedHeight}px`,
                width: `${pageColWidth}px`,
                margin: "0 auto",
              }}
            >
              {virtualItems.map((virtualRow) => {
                const rowTop =
                  (rowLayout.starts[virtualRow.index] ?? virtualRow.start) -
                  mountedStart
                return (
                  <div
                    key={virtualRow.index}
                    data-index={virtualRow.index}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${rowTop}px)`,
                      display: "flex",
                      justifyContent: "center",
                      gap: "16px",
                      paddingTop: virtualRow.index === 0 ? "0px" : "8px",
                      paddingBottom: "8px",
                    }}
                  >
                  {twoPage ? (
                    <>
                      <PageCardComponent
                        docId={doc.id}
                        index={virtualRow.index * 2}
                        zoom={getPageZoom(virtualRow.index * 2)}
                        rotation={rotation}
                        isCurrent={page === virtualRow.index * 2 + 1}
                        priority={
                          page === virtualRow.index * 2 + 1
                            ? 100
                            : Math.max(
                                40,
                                90 -
                                  Math.abs(virtualRow.index * 2 - (page - 1)) *
                                    10,
                              )
                        }
                        onMeasure={handleMeasure}
                        activeTool={activeTool}
                        searchMatches={searchMatches}
                        activeMatch={activeMatch}
                        onTextSelection={onTextSelection}
                        activeSelection={
                          activeSelection?.page === virtualRow.index * 2 + 1
                            ? activeSelection
                            : null
                        }
                        onNavigateToPage={onNavigateToPage}
                        onNotice={onNotice}
                        formDraftValues={formDraftValues}
                        onFormFieldChange={onFormFieldChange}
                        onFormFieldsDetected={onFormFieldsDetected}
                        onInspectSignatures={onInspectSignatures}
                      />
                      {virtualRow.index * 2 + 1 < numPages ? (
                        <PageCardComponent
                          docId={doc.id}
                          index={virtualRow.index * 2 + 1}
                          zoom={getPageZoom(virtualRow.index * 2 + 1)}
                          rotation={rotation}
                          isCurrent={page === virtualRow.index * 2 + 2}
                          priority={
                            page === virtualRow.index * 2 + 2
                              ? 100
                              : Math.max(
                                  40,
                                  90 -
                                    Math.abs(
                                      virtualRow.index * 2 + 1 - (page - 1),
                                    ) *
                                      10,
                                )
                          }
                          onMeasure={handleMeasure}
                          activeTool={activeTool}
                          searchMatches={searchMatches}
                          activeMatch={activeMatch}
                          onTextSelection={onTextSelection}
                          activeSelection={
                            activeSelection?.page === virtualRow.index * 2 + 2
                              ? activeSelection
                              : null
                          }
                          onNavigateToPage={onNavigateToPage}
                          onNotice={onNotice}
                          formDraftValues={formDraftValues}
                          onFormFieldChange={onFormFieldChange}
                          onFormFieldsDetected={onFormFieldsDetected}
                          onInspectSignatures={onInspectSignatures}
                        />
                      ) : (
                        <div
                          style={{
                            width:
                              rowLayout.pageWidths[virtualRow.index * 2] ??
                              BASE_W * (getPageZoom(virtualRow.index * 2) / 100),
                          }}
                          className="shrink-0"
                        />
                      )}
                    </>
                  ) : (
                    <PageCardComponent
                      docId={doc.id}
                      index={virtualRow.index}
                      zoom={getPageZoom(virtualRow.index)}
                      rotation={rotation}
                      isCurrent={page === virtualRow.index + 1}
                      priority={
                        page === virtualRow.index + 1
                          ? 100
                          : Math.max(
                              40,
                              90 - Math.abs(virtualRow.index - (page - 1)) * 10,
                            )
                      }
                      onMeasure={handleMeasure}
                      activeTool={activeTool}
                      searchMatches={searchMatches}
                      activeMatch={activeMatch}
                      onTextSelection={onTextSelection}
                      activeSelection={
                        activeSelection?.page === virtualRow.index + 1
                          ? activeSelection
                          : null
                      }
                      onNavigateToPage={onNavigateToPage}
                      onNotice={onNotice}
                      formDraftValues={formDraftValues}
                      onFormFieldChange={onFormFieldChange}
                      onFormFieldsDetected={onFormFieldsDetected}
                      onInspectSignatures={onInspectSignatures}
                    />
                  )}
                </div>
              )
            })}
            </div>
          </div>
        </div>
      )
    },
  ),
)
