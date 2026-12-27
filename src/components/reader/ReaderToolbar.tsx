import React, { useEffect, useRef, useState } from "react"
import {
  ArrowLeftIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EraserIcon,
  FileTextIcon,
  FormFieldIcon,
  GridIcon,
  HighlighterIcon,
  LayersIcon,
  ListIcon,
  MaximizeIcon,
  MinimizeIcon,
  MoreHorizontalIcon,
  MousePointerIcon,
  OrganizePagesIcon,
  PenIcon,
  PlusIcon,
  RedoIcon,
  RotateCwIcon,
  SplitViewIcon,
  StickyNoteIcon,
  SwapHorizontalIcon,
  UndoIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../../icons"
import {
  HIGHLIGHT_PALETTE,
  PEN_PALETTE,
  type AnnotationToolSettings,
} from "../../stores/useAnnotationStore"
import type { AnnotateTool } from "../../hooks/reader/useReaderAnnotations"
import type { FitMode } from "../../hooks/reader/useReaderZoom"
import type { Doc, PageAppearance, TabState, ViewMode } from "../../types"
import ReaderSearchBar from "./ReaderSearchBar"

const ZOOM_PRESETS = [25, 50, 75, 100, 125, 150, 175, 200, 300, 400, 500]
const MOD_LABEL = "Ctrl"
const SHIFT_LABEL = "Shift"

function paletteFor(
  tool: string,
): readonly { value: string; label?: string }[] {
  return tool === "highlight" ? HIGHLIGHT_PALETTE : PEN_PALETTE
}

export interface SplitViewHeaderConfig {
  pane: "left" | "right"
  isFocusedPane: boolean
  focusedPane: "left" | "right"
  onFocusPane: (pane: "left" | "right") => void
  leftTabIdx: number
  rightTabIdx: number
  onSelectLeftTab: (idx: number) => void
  onSelectRightTab: (idx: number) => void
  onOpenRightPdf: () => void
  syncScroll: boolean
  onToggleSyncScroll: () => void
  onSwapPanes: () => void
  canSwapPanes: boolean
  isRatioModified: boolean
  onResetRatio: () => void
  onExitSplit: () => void
}

interface ReaderToolbarProps {
  doc: Doc
  tabs: TabState[]
  activeTabIdx: number
  closingTabId: string | null
  setClosingTabId: (id: string | null) => void
  onTabChange: (idx: number) => void
  onTabClose: (idx: number) => void
  onTabReorder?: (fromIdx: number, toIdx: number) => void
  onOpenAnotherPdf: () => Promise<void>
  isProReaderMode: boolean
  hideTabStrip: boolean
  isUnifiedSplitHeader: boolean
  splitViewConfig?: SplitViewHeaderConfig
  topVisible: boolean
  topHoldHover: () => void
  topReleaseHover: () => void
  topSurfaceProps: React.HTMLAttributes<HTMLElement>
  isDocInteractive: boolean
  onBackToLibrary: () => void
  showThumbs: boolean
  onToggleThumbs: () => void
  // Search
  showSearch: boolean
  searchRef: React.RefObject<HTMLInputElement | null>
  searchQuery: string
  searchResults: { current: number; total: number }
  onSearchQueryChange: (q: string) => void
  onOpenSearch: () => void
  onCloseSearch: () => void
  onPrevMatch: () => void
  onNextMatch: () => void
  // Annotate
  activeTool: AnnotateTool
  setActiveTool: React.Dispatch<React.SetStateAction<AnnotateTool>>
  showAnnotateMenu: boolean
  onToggleAnnotateMenu: () => void
  toolSettings: AnnotationToolSettings
  setToolSettings: (s: Partial<AnnotationToolSettings>) => void
  // View & Zoom
  showViewMenu: boolean
  setShowViewMenu: (v: boolean) => void
  onToggleViewMenu: () => void
  viewMode: ViewMode
  onSetViewMode: (m: ViewMode) => void
  fitMode: FitMode
  onFit: (mode: "page" | "width" | "actual") => Promise<boolean>
  pageAppearance: PageAppearance
  onSetPageAppearance: (mode: PageAppearance) => void
  zoom: number
  showZoomMenu: boolean
  setShowZoomMenu: (v: boolean) => void
  onToggleZoomMenu: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onSetZoom: (z: number) => void
  // Bookmarks / Forms / Organize / Split / Focus / More
  isBookmarked: boolean
  onToggleBookmark: () => void
  totalDetectedFormFields: number
  formUpdateCount: number
  onOpenSaveFormModal: () => void
  showOrganizer: boolean
  onOpenOrganizer: () => void
  onToggleSplitView?: () => void
  isSplitActive: boolean
  onToggleProReaderMode: () => void
  showMore: boolean
  setShowMore: (v: boolean) => void
  onToggleMoreMenu: () => void
  onAddCurrentToLibrary: () => Promise<void>
  onExportAnnotated: () => Promise<void>
  onOpenPrintPreview: () => void
  onOpenDocInfo: () => void
  onOpenPalette: () => void
}

export default function ReaderToolbar({
  doc,
  tabs,
  activeTabIdx,
  closingTabId,
  setClosingTabId,
  onTabChange,
  onTabClose,
  onTabReorder,
  onOpenAnotherPdf,
  isProReaderMode,
  hideTabStrip,
  isUnifiedSplitHeader,
  splitViewConfig,
  topVisible,
  topHoldHover,
  topReleaseHover,
  topSurfaceProps,
  isDocInteractive,
  onBackToLibrary,
  showThumbs,
  onToggleThumbs,
  showSearch,
  searchRef,
  searchQuery,
  searchResults,
  onSearchQueryChange,
  onOpenSearch,
  onCloseSearch,
  onPrevMatch,
  onNextMatch,
  activeTool,
  setActiveTool,
  showAnnotateMenu,
  onToggleAnnotateMenu,
  toolSettings,
  setToolSettings,
  showViewMenu,
  setShowViewMenu,
  onToggleViewMenu,
  viewMode,
  onSetViewMode,
  fitMode,
  onFit,
  pageAppearance,
  onSetPageAppearance,
  zoom,
  showZoomMenu,
  setShowZoomMenu,
  onToggleZoomMenu,
  onZoomIn,
  onZoomOut,
  onSetZoom,
  isBookmarked,
  onToggleBookmark,
  totalDetectedFormFields,
  formUpdateCount,
  onOpenSaveFormModal,
  showOrganizer,
  onOpenOrganizer,
  onToggleSplitView,
  isSplitActive,
  onToggleProReaderMode,
  showMore,
  setShowMore,
  onToggleMoreMenu,
  onAddCurrentToLibrary,
  onExportAnnotated,
  onOpenPrintPreview,
  onOpenDocInfo,
  onOpenPalette,
}: ReaderToolbarProps) {
  const tabStripRef = useRef<HTMLDivElement>(null)
  const suppressTabClickRef = useRef(false)
  const tabDragCleanupRef = useRef<(() => void) | null>(null)
  const [showAllTabsMenu, setShowAllTabsMenu] = useState(false)
  const [openSplitPicker, setOpenSplitPicker] = useState<"left" | "right" | null>(null)
  const [tabDragState, setTabDragState] = useState<{
    fromIdx: number
    targetIdx: number
    deltaX: number
    tabWidth: number
  } | null>(null)

  useEffect(() => {
    return () => {
      tabDragCleanupRef.current?.()
    }
  }, [])

  const handleTabPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    fromIdx: number,
  ) => {
    if (e.button !== 0 || !onTabReorder || tabs.length < 2 || closingTabId) {
      return
    }
    const target = e.target as HTMLElement | null
    if (target?.closest("button")) {
      return
    }
    const stripEl = tabStripRef.current
    if (!stripEl) return
    const tabEls = Array.from(
      stripEl.querySelectorAll<HTMLElement>('[role="tab"]'),
    )
    if (tabEls.length < 2 || !tabEls[fromIdx]) return

    const rects = tabEls.map((el) => {
      const r = el.getBoundingClientRect()
      return {
        left: r.left,
        right: r.right,
        width: r.width,
        center: r.left + r.width / 2,
      }
    })
    const gapPx =
      rects.length > 1
        ? Math.max(0, rects[1].left - rects[0].right)
        : 4
    const tabWidth = rects[fromIdx].width + gapPx
    const startX = e.clientX
    const pointerId = e.pointerId
    const minDeltaX = rects[0].left - rects[fromIdx].left
    const maxDeltaX = rects[rects.length - 1].right - rects[fromIdx].right

    let active = false
    let targetIdx = fromIdx
    let lastDeltaX = 0

    const finishDrag = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      tabDragCleanupRef.current = null
      if (active) {
        document.body.style.userSelect = ""
        topReleaseHover()
        setTabDragState(null)
        if (commit && targetIdx !== fromIdx) {
          onTabReorder(fromIdx, targetIdx)
        }
        window.setTimeout(() => {
          suppressTabClickRef.current = false
        }, 0)
      }
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      const rawDelta = ev.clientX - startX
      if (!active) {
        if (Math.abs(rawDelta) < 5) return
        active = true
        suppressTabClickRef.current = true
        document.body.style.userSelect = "none"
        topHoldHover()
      }
      const clampedDelta = Math.max(minDeltaX, Math.min(maxDeltaX, rawDelta))
      lastDeltaX = clampedDelta
      const draggedCenter = rects[fromIdx].center + clampedDelta

      let nextTarget = fromIdx
      if (clampedDelta > 0) {
        for (let i = fromIdx + 1; i < rects.length; i += 1) {
          if (draggedCenter > rects[i].center) {
            nextTarget = i
          } else {
            break
          }
        }
      } else if (clampedDelta < 0) {
        for (let i = fromIdx - 1; i >= 0; i -= 1) {
          if (draggedCenter < rects[i].center) {
            nextTarget = i
          } else {
            break
          }
        }
      }
      targetIdx = nextTarget
      setTabDragState({
        fromIdx,
        targetIdx,
        deltaX: lastDeltaX,
        tabWidth,
      })
    }

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      finishDrag(true)
    }

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      finishDrag(false)
    }

    tabDragCleanupRef.current?.()
    tabDragCleanupRef.current = () => finishDrag(false)
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
  }

  const renderTabBar = (extraClassName = "") => (
    <div
      className={`shrink-0 flex items-center bg-background [.amoled_&]:bg-card border-b border-border/80 [.amoled_&]:border-border/55 h-9 min-h-9 pl-2 select-none ${extraClassName}`}
      onPointerEnter={topHoldHover}
      onPointerLeave={topReleaseHover}
    >
      <div
        ref={tabStripRef}
        data-tab-strip="true"
        role="tablist"
        aria-label="Open documents"
        className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar pr-1.5"
      >
        {tabs.map((t, i) => {
          const isActive = splitViewConfig
            ? splitViewConfig.focusedPane === "right"
              ? i === splitViewConfig.rightTabIdx
              : i === splitViewConfig.leftTabIdx
            : i === activeTabIdx
          const isLeftSplit = Boolean(
            splitViewConfig && i === splitViewConfig.leftTabIdx,
          )
          const isRightSplit = Boolean(
            splitViewConfig && i === splitViewConfig.rightTabIdx,
          )
          const displayTitle = t.doc.name.replace(/\.pdf$/i, "")
          const isDraggingThis = tabDragState?.fromIdx === i
          let dragShiftX = 0
          if (tabDragState && !isDraggingThis) {
            if (
              tabDragState.fromIdx < tabDragState.targetIdx &&
              i > tabDragState.fromIdx &&
              i <= tabDragState.targetIdx
            ) {
              dragShiftX = -tabDragState.tabWidth
            } else if (
              tabDragState.fromIdx > tabDragState.targetIdx &&
              i >= tabDragState.targetIdx &&
              i < tabDragState.fromIdx
            ) {
              dragShiftX = tabDragState.tabWidth
            }
          }
          const dragStyle: React.CSSProperties | undefined = tabDragState
            ? isDraggingThis
              ? {
                  transform: `translate3d(${tabDragState.deltaX}px, 0, 0)`,
                  transition: "none",
                  zIndex: 30,
                }
              : {
                  transform:
                    dragShiftX !== 0
                      ? `translate3d(${dragShiftX}px, 0, 0)`
                      : "translate3d(0, 0, 0)",
                  transition: "transform 160ms var(--ease-micro)",
                }
            : undefined

          return (
            <div
              key={t.doc?.id || String(i)}
              role="tab"
              aria-selected={isActive}
              data-dragging={isDraggingThis ? "true" : undefined}
              title={t.doc.name}
              style={dragStyle}
              onPointerDown={(e) => handleTabPointerDown(e, i)}
              onClick={() => {
                if (suppressTabClickRef.current) return
                onTabChange(i)
              }}
              className={`relative flex items-center gap-1.5 px-2 h-7 flex-1 basis-[140px] min-w-[100px] max-w-[200px] shrink-0 overflow-hidden rounded-md border group ${
                tabDragState ? "" : "transition-colors duration-150 ease-out"
              } ${
                isDraggingThis
                  ? "cursor-grabbing bg-card text-foreground font-medium border-primary/50 shadow-md ring-1 ring-primary/20"
                  : "cursor-pointer"
              } ${
                closingTabId === t.doc?.id
                  ? "opacity-0 scale-95 -translate-y-0.5"
                  : ""
              } ${
                !isDraggingThis && isActive
                  ? "bg-card [.amoled_&]:bg-secondary text-foreground font-medium border-border/80 [.amoled_&]:border-border/60 shadow-xs"
                  : !isDraggingThis
                    ? "bg-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground border-transparent"
                    : ""
              }`}
            >
              {splitViewConfig && (isLeftSplit || isRightSplit) ? (
                <span className="shrink-0 rounded bg-primary/15 px-1.5 py-px text-[11px] font-semibold uppercase leading-none text-primary">
                  {isLeftSplit && isRightSplit ? "L·R" : isLeftSplit ? "L" : "R"}
                </span>
              ) : (
                <FileTextIcon
                  size={12}
                  className={`shrink-0 ${
                    isActive ? "text-primary" : "text-muted-foreground/60"
                  }`}
                />
              )}
              <span className="text-[12px] truncate flex-1 min-w-0 tracking-tight">
                {displayTitle}
              </span>
              <button
                type="button"
                data-tab-close="true"
                onClick={(e) => {
                  e.stopPropagation()
                  if (closingTabId) return
                  setClosingTabId(t.doc.id)
                  window.setTimeout(() => {
                    onTabClose(i)
                    setClosingTabId(null)
                  }, 160)
                }}
                className={`shrink-0 p-0.5 rounded-sm transition-colors ml-auto ${
                  isActive
                    ? "flex items-center justify-center text-muted-foreground/80 hover:text-foreground hover:bg-muted"
                    : "hidden group-hover:flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
                title="Close tab (Ctrl+W)"
              >
                <XIcon size={10} />
              </button>
            </div>
          )
        })}
      </div>

      <div className="shrink-0 flex items-center gap-0.5 px-1.5 border-l border-border/50 bg-background [.amoled_&]:bg-card relative">
        {tabs.length > 5 && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowAllTabsMenu((v) => !v)}
              aria-label="All open tabs"
              aria-expanded={showAllTabsMenu}
              title="All open tabs"
              className="w-7 h-7 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
            >
              <ChevronDownIcon size={13} />
            </button>
            {showAllTabsMenu && (
              <div
                data-menu-container="tabs"
                className="absolute top-full right-0 mt-1.5 w-60 max-h-72 overflow-y-auto bg-card border border-border rounded-[10px] shadow-xl py-1 z-50 dropdown-in"
                onClick={(e) => e.stopPropagation()}
              >
                {tabs.map((t, idx) => {
                  const isTabActive = idx === activeTabIdx
                  return (
                    <button
                      key={`menu-tab-${t.doc.id}-${idx}`}
                      type="button"
                      onClick={() => {
                        setShowAllTabsMenu(false)
                        onTabChange(idx)
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-1.5 text-[12px] text-left transition-colors ${
                        isTabActive
                          ? "bg-primary/10 text-primary font-medium"
                          : "text-foreground hover:bg-muted"
                      }`}
                    >
                      <FileTextIcon size={12} className="shrink-0 opacity-75" />
                      <span className="truncate flex-1" title={t.doc.name}>
                        {t.doc.name.replace(/\.pdf$/i, "")}
                      </span>
                      {isTabActive && <CheckIcon size={12} className="shrink-0" />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          data-tab-add="true"
          onClick={() => void onOpenAnotherPdf()}
          className="w-7 h-7 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors shrink-0"
          title="Open another PDF (Ctrl+O)"
          aria-label="Open another PDF"
        >
          <PlusIcon size={13} />
        </button>
      </div>
    </div>
  )

  return (
    <>
      {!isProReaderMode && !hideTabStrip && renderTabBar("relative z-40")}

      <header
        {...topSurfaceProps}
        className={`inset-x-0 z-30 shadow-sm transition-[transform,opacity] duration-220 ease-[var(--ease-out)] will-change-transform ${
          isProReaderMode
            ? isUnifiedSplitHeader
              ? "fixed top-0 shadow-2xl"
              : "absolute top-0 shadow-2xl"
            : "relative shrink-0"
        } ${
          !isProReaderMode || topVisible
            ? "translate-y-0 opacity-100 pointer-events-auto"
            : "-translate-y-full opacity-0 pointer-events-none"
        }`}
      >
        <div className="shrink-0 flex items-center h-11 px-3 gap-2 bg-card border-b border-border">
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={onBackToLibrary}
              aria-label="Back to library"
              className="w-7 h-7 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
              title="Back to library (Esc)"
            >
              <ArrowLeftIcon size={16} />
            </button>

            {isDocInteractive && (
              <ToolBtn
                onClick={onToggleThumbs}
                title="Pages & Bookmarks (P)"
                active={showThumbs}
              >
                <LayersIcon size={16} />
              </ToolBtn>
            )}
          </div>

          <div className="flex-1 flex items-center justify-center min-w-0 px-2">
            {splitViewConfig && (
              <div className="inline-flex items-center gap-1 min-w-0 max-w-full rounded-lg border border-border/80 bg-secondary/50 px-1.5 py-0.5">
                {(isProReaderMode || hideTabStrip) && (
                  <>
                    {(["left", "right"] as const).map((side) => {
                      const sideIdx =
                        side === "left"
                          ? splitViewConfig.leftTabIdx
                          : splitViewConfig.rightTabIdx
                      const sideTab = tabs[sideIdx]
                      const isSideFocused = splitViewConfig.focusedPane === side
                      const isOpen = openSplitPicker === side
                      return (
                        <div key={side} className="relative flex items-center">
                          <button
                            type="button"
                            aria-label={
                              side === "left"
                                ? "Left split pane document"
                                : "Right split pane document"
                            }
                            aria-expanded={isOpen}
                            onClick={() => {
                              splitViewConfig.onFocusPane(side)
                              setOpenSplitPicker(isOpen ? null : side)
                            }}
                            className={`flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[12px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              isSideFocused
                                ? "border-primary/50 bg-primary/10 text-foreground"
                                : "border-transparent bg-background/60 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                            }`}
                          >
                            <span className="text-[11px] font-semibold uppercase text-primary">
                              {side === "left" ? "L" : "R"}
                            </span>
                            <FileTextIcon size={12} className="shrink-0 opacity-75" />
                            <span className="max-w-[120px] xl:max-w-[160px] truncate">
                              {sideTab?.doc.name.replace(/\.pdf$/i, "") ?? "Select"}
                            </span>
                            <ChevronDownIcon size={11} className="shrink-0 opacity-70" />
                          </button>
                          {isOpen && (
                            <div
                              data-menu-container={`split-${side}`}
                              className="absolute top-full left-0 mt-1.5 w-60 max-h-72 overflow-y-auto bg-card border border-border rounded-[10px] shadow-xl py-1 z-50 dropdown-in"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {tabs.map((t, idx) => {
                                const selected = idx === sideIdx
                                return (
                                  <button
                                    key={`split-${side}-${t.doc.id}-${idx}`}
                                    type="button"
                                    onClick={() => {
                                      setOpenSplitPicker(null)
                                      splitViewConfig.onFocusPane(side)
                                      if (side === "left") {
                                        splitViewConfig.onSelectLeftTab(idx)
                                      } else {
                                        splitViewConfig.onSelectRightTab(idx)
                                      }
                                    }}
                                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-[12px] text-left transition-colors ${
                                      selected
                                        ? "bg-primary/10 text-primary font-medium"
                                        : "text-foreground hover:bg-muted"
                                    }`}
                                  >
                                    <FileTextIcon size={12} className="shrink-0 opacity-75" />
                                    <span className="truncate flex-1" title={t.doc.name}>
                                      {t.doc.name.replace(/\.pdf$/i, "")}
                                    </span>
                                    {selected && <CheckIcon size={12} className="shrink-0" />}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                          {side === "left" && (
                            <button
                              type="button"
                              onClick={splitViewConfig.onSwapPanes}
                              disabled={!splitViewConfig.canSwapPanes}
                              title="Swap left and right PDFs"
                              aria-label="Swap left and right PDFs"
                              className="ml-1 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-card disabled:opacity-35 disabled:pointer-events-none transition-colors shrink-0"
                            >
                              <SwapHorizontalIcon size={13} />
                            </button>
                          )}
                        </div>
                      )
                    })}
                    <div className="w-px h-3.5 bg-border/80 mx-0.5 shrink-0" />
                  </>
                )}

                {!(isProReaderMode || hideTabStrip) && (
                  <button
                    type="button"
                    onClick={splitViewConfig.onSwapPanes}
                    disabled={!splitViewConfig.canSwapPanes}
                    title="Swap left and right PDFs"
                    aria-label="Swap left and right PDFs"
                    className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-card disabled:opacity-35 disabled:pointer-events-none transition-colors shrink-0"
                  >
                    <SwapHorizontalIcon size={13} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={splitViewConfig.onOpenRightPdf}
                  title="Open another PDF into the right pane"
                  aria-label="Open PDF in right pane"
                  className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-card transition-colors shrink-0"
                >
                  <PlusIcon size={12} />
                </button>

                <button
                  type="button"
                  onClick={splitViewConfig.onToggleSyncScroll}
                  aria-pressed={splitViewConfig.syncScroll}
                  title="Synchronize page navigation between left and right panes"
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors shrink-0 whitespace-nowrap ${
                    splitViewConfig.syncScroll
                      ? "border-primary/45 bg-primary/14 text-primary"
                      : "border-transparent bg-background/60 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {splitViewConfig.syncScroll ? "Sync On" : "Sync Off"}
                </button>

                <div className="w-px h-3.5 bg-border/80 mx-0.5 shrink-0" />

                <button
                  type="button"
                  onClick={splitViewConfig.onExitSplit}
                  title="Exit Split View"
                  aria-label="Exit Split View"
                  className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-card transition-colors shrink-0"
                >
                  <XIcon size={13} />
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isDocInteractive && (
              <>
                <ReaderSearchBar
                  showSearch={showSearch}
                  searchRef={searchRef}
                  searchQuery={searchQuery}
                  searchResults={searchResults}
                  modLabel={MOD_LABEL}
                  onSearchQueryChange={onSearchQueryChange}
                  onOpenSearch={onOpenSearch}
                  onCloseSearch={onCloseSearch}
                  onPrevMatch={onPrevMatch}
                  onNextMatch={onNextMatch}
                />

                <div className="h-4 w-px bg-border mx-0.5 shrink-0" />

                <div className="relative">
                  <ToolBtn
                    data-menu-trigger="annotate"
                    onClick={onToggleAnnotateMenu}
                    title="Annotation tools (V, H, D, N, E)"
                    active={showAnnotateMenu || activeTool !== "select"}
                  >
                    {activeTool === "highlight" ? (
                      <HighlighterIcon size={16} />
                    ) : activeTool === "pen" ? (
                      <PenIcon size={16} />
                    ) : activeTool === "note" ? (
                      <StickyNoteIcon size={16} />
                    ) : activeTool === "eraser" ? (
                      <EraserIcon size={16} />
                    ) : (
                      <HighlighterIcon size={16} />
                    )}
                    {activeTool !== "select" && (
                      <span className="pointer-events-none absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-primary ring-2 ring-card" />
                    )}
                  </ToolBtn>

                  {showAnnotateMenu && (
                    <div
                      data-menu-container="annotate"
                      className="absolute top-full right-0 mt-1.5 bg-card/95 border border-border rounded-[10px] shadow-xl py-1 px-1 w-52 z-50 dropdown-in backdrop-blur-md overscroll-contain"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-col gap-0.5">
                        {[
                          {
                            id: "select" as const,
                            label: "Select",
                            icon: MousePointerIcon,
                            sc: "V",
                          },
                          {
                            id: "highlight" as const,
                            label: "Highlighter",
                            icon: HighlighterIcon,
                            sc: "H",
                          },
                          {
                            id: "pen" as const,
                            label: "Pen",
                            icon: PenIcon,
                            sc: "D",
                          },
                          {
                            id: "note" as const,
                            label: "Sticky Note",
                            icon: StickyNoteIcon,
                            sc: "N",
                          },
                          {
                            id: "eraser" as const,
                            label: "Eraser",
                            icon: EraserIcon,
                            sc: "E",
                          },
                        ].map(({ id, label, icon: Icon, sc }) => {
                          const isActive = activeTool === id

                          return (
                            <div key={id}>
                              <button
                                onClick={() => setActiveTool(id)}
                                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[12px] transition-colors ${
                                  isActive
                                    ? "bg-primary text-primary-foreground font-semibold shadow-xs"
                                    : "text-foreground hover:bg-muted"
                                }`}
                              >
                                <div className="flex items-center gap-1.5">
                                  <Icon
                                    size={13}
                                    className={
                                      isActive
                                        ? "text-primary-foreground"
                                        : "text-muted-foreground"
                                    }
                                  />
                                  <span>{label}</span>
                                </div>
                                <kbd
                                  className={`text-[11px] font-mono ${
                                    isActive
                                      ? "text-primary-foreground/80"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {sc}
                                </kbd>
                              </button>

                              {isActive && id !== "select" && (
                                <div className="mx-1 mb-1 mt-1 rounded-lg border border-border/70 bg-secondary/60 p-2">
                                  {(id === "highlight" || id === "pen") && (
                                    <div
                                      className="mb-2 flex flex-wrap items-center gap-1.5"
                                      role="listbox"
                                      aria-label={
                                        id === "highlight"
                                          ? "Highlighter colour"
                                          : "Pen colour"
                                      }
                                    >
                                      {paletteFor(id).map((swatch) => {
                                        const current =
                                          id === "highlight"
                                            ? toolSettings.highlightColor
                                            : toolSettings.penColor
                                        const selected =
                                          swatch.value.toLowerCase() ===
                                          current.toLowerCase()
                                        return (
                                          <button
                                            key={swatch.value}
                                            type="button"
                                            role="option"
                                            aria-selected={selected}
                                            title={swatch.label ?? swatch.value}
                                            onClick={() =>
                                              setToolSettings(
                                                id === "highlight"
                                                  ? {
                                                      highlightColor:
                                                        swatch.value,
                                                    }
                                                  : { penColor: swatch.value },
                                              )
                                            }
                                            className="h-5 w-5 rounded-full transition-transform duration-150 hover:scale-110"
                                            style={{
                                              backgroundColor: swatch.value,
                                              boxShadow: selected
                                                ? "0 0 0 2px var(--card), 0 0 0 3.5px var(--primary)"
                                                : "inset 0 0 0 1px rgba(255,255,255,0.25)",
                                            }}
                                          />
                                        )
                                      })}
                                    </div>
                                  )}

                                  <div className="flex items-center gap-1">
                                    {(id === "eraser"
                                      ? [
                                          { label: "S", value: 14 },
                                          { label: "M", value: 24 },
                                          { label: "L", value: 40 },
                                        ]
                                      : id === "highlight"
                                        ? [
                                            { label: "Fine", value: 12 },
                                            { label: "Chisel", value: 16 },
                                            { label: "Broad", value: 24 },
                                          ]
                                        : [
                                            { label: "Fine", value: 1.5 },
                                            { label: "Med", value: 2.5 },
                                            { label: "Bold", value: 4 },
                                          ]
                                    ).map((preset) => {
                                      const current =
                                        id === "eraser"
                                          ? toolSettings.eraserRadius || 24
                                          : id === "highlight"
                                            ? toolSettings.highlightWidth
                                            : toolSettings.penWidth
                                      const selected = current === preset.value
                                      return (
                                        <button
                                          key={preset.value}
                                          type="button"
                                          onClick={() =>
                                            setToolSettings(
                                              id === "eraser"
                                                ? { eraserRadius: preset.value }
                                                : id === "highlight"
                                                  ? {
                                                      highlightWidth:
                                                        preset.value,
                                                    }
                                                  : { penWidth: preset.value },
                                            )
                                          }
                                          className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                                            selected
                                              ? "bg-primary text-primary-foreground"
                                              : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                          }`}
                                        >
                                          {preset.label}
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="relative">
                  <ToolBtn
                    data-menu-trigger="view"
                    onClick={onToggleViewMenu}
                    title="View layout & page surface"
                    active={showViewMenu || pageAppearance !== "original"}
                  >
                    {viewMode === "two-page" ||
                    viewMode === "two-page-continuous" ? (
                      <GridIcon size={16} />
                    ) : viewMode === "continuous" ? (
                      <svg
                        width={16}
                        height={16}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinecap="round"
                      >
                        <line x1="3" y1="6" x2="21" y2="6" />
                        <line x1="3" y1="12" x2="21" y2="12" />
                        <line x1="3" y1="18" x2="21" y2="18" />
                      </svg>
                    ) : (
                      <ListIcon size={16} />
                    )}
                    {pageAppearance !== "original" && (
                      <span className="pointer-events-none absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-primary ring-2 ring-card" />
                    )}
                  </ToolBtn>

                  {showViewMenu && (
                    <div
                      data-menu-container="view"
                      className="absolute top-full right-0 mt-1.5 bg-card border border-border rounded-[10px] shadow-xl py-1.5 w-56 z-50 dropdown-in overscroll-contain"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <p className="text-[11px] font-semibold text-muted-foreground px-3 pt-1 pb-1.5">
                        Layout
                      </p>
                      {([
                        ["single", "Single page", `${MOD_LABEL}+1`],
                        ["two-page", "Two pages", `${MOD_LABEL}+2`],
                        ["continuous", "Continuous", `${MOD_LABEL}+3`],
                        [
                          "two-page-continuous",
                          "Two-page scroll",
                          `${MOD_LABEL}+4`,
                        ],
                      ] as const).map(([id, label, sc]) => (
                        <button
                          key={id}
                          onClick={() => {
                            onSetViewMode(id)
                            setShowViewMenu(false)
                          }}
                          className={`w-full text-left px-3 py-1.5 text-[12px] flex items-center justify-between gap-3 whitespace-nowrap transition-colors ${
                            viewMode === id
                              ? "text-primary bg-primary/8 font-medium"
                              : "text-foreground hover:bg-muted"
                          }`}
                        >
                          <span>{label}</span>
                          <kbd className="text-[11px] text-muted-foreground font-mono">
                            {sc}
                          </kbd>
                        </button>
                      ))}
                      <div className="border-t border-border/60 my-1.5" />
                      <p className="text-[11px] font-semibold text-muted-foreground px-3 pb-1.5">
                        Fit
                      </p>
                      {[
                        { label: "Fit page", v: "page" as const },
                        { label: "Fit width", v: "width" as const },
                        { label: "Actual size", v: "actual" as const },
                      ].map((p) => (
                        <button
                          key={p.label}
                          onClick={() => {
                            void onFit(p.v)
                            setShowViewMenu(false)
                          }}
                          className={`w-full text-left px-3 py-1.5 text-[12px] transition-colors ${
                            (p.v === "actual" && zoom === 100) || fitMode === p.v
                              ? "text-primary bg-primary/8 font-medium"
                              : "text-foreground hover:bg-muted"
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                      <div className="border-t border-border/60 my-1.5" />
                      <p className="text-[11px] font-semibold text-muted-foreground px-3 pb-1.5">
                        Page surface
                      </p>
                      <div className="grid grid-cols-3 gap-1 px-2 pb-1">
                        {([
                          { id: "original", label: "Original", swatch: "#ffffff" },
                          { id: "sepia", label: "Sepia", swatch: "#f2e5cb" },
                          { id: "dark", label: "Dark", swatch: "#1c1e24" },
                        ] as const).map((opt) => {
                          const active = pageAppearance === opt.id
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={active}
                              data-page-surface-option={opt.id}
                              onClick={() => onSetPageAppearance(opt.id)}
                              className={`flex flex-col items-center gap-1 rounded-md py-1.5 px-1 text-[11px] font-medium transition-colors border ${
                                active
                                  ? "border-primary/50 bg-primary/10 text-primary"
                                  : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                              }`}
                            >
                              <span
                                className="h-4 w-4 rounded-[4px] ring-1 ring-black/20 dark:ring-white/25 shadow-2xs"
                                style={{ backgroundColor: opt.swatch }}
                              />
                              <span>{opt.label}</span>
                            </button>
                          )
                        })}
                      </div>
                      <div className="border-t border-border/60 my-1.5" />
                      <div className="flex items-center gap-0.5 px-2 pb-1">
                        <button
                          onClick={onZoomOut}
                          title={`Zoom out (${MOD_LABEL}+−)`}
                          className="p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                        >
                          <ZoomOutIcon size={12} />
                        </button>
                        <button
                          onClick={onToggleZoomMenu}
                          className="flex-1 text-center py-1 text-[11px] font-mono text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors relative"
                        >
                          {zoom}%
                          {showZoomMenu && (
                            <div
                              data-menu-container="zoom"
                              className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 w-28 bg-card border border-border rounded shadow-lg py-1 z-50 dropdown-up"
                            >
                              {ZOOM_PRESETS.map((z) => (
                                <button
                                  key={z}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onSetZoom(z)
                                    setShowZoomMenu(false)
                                    setShowViewMenu(false)
                                  }}
                                  className={`w-full text-left px-3 py-1 text-[11px] font-mono transition-colors ${
                                    zoom === z
                                      ? "text-primary bg-primary/8"
                                      : "text-foreground hover:bg-muted"
                                  }`}
                                >
                                  {z}%
                                </button>
                              ))}
                            </div>
                          )}
                        </button>
                        <button
                          onClick={onZoomIn}
                          title={`Zoom in (${MOD_LABEL}++)`}
                          className="p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                        >
                          <ZoomInIcon size={12} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <ToolBtn
                  onClick={onToggleBookmark}
                  title={isBookmarked ? "Remove bookmark (B)" : "Bookmark page (B)"}
                  active={isBookmarked}
                >
                  <BookmarkIcon size={16} filled={isBookmarked} />
                </ToolBtn>

                {(totalDetectedFormFields > 0 || formUpdateCount > 0) && (
                  <button
                    type="button"
                    onClick={onOpenSaveFormModal}
                    title="Save filled or flattened form PDF"
                    className={`flex items-center gap-1.5 px-2 h-7 rounded-md border text-[11px] font-medium transition-colors shrink-0 ${
                      formUpdateCount > 0
                        ? "border-primary/40 bg-primary/12 text-primary hover:bg-primary/18"
                        : "border-border bg-secondary/70 text-foreground hover:bg-muted"
                    }`}
                  >
                    <FormFieldIcon size={13} />
                    <span>
                      {formUpdateCount > 0
                        ? `Save Form (${formUpdateCount})`
                        : "Forms"}
                    </span>
                  </button>
                )}

                <div className="h-4 w-px bg-border mx-0.5 shrink-0" />

                <ToolBtn
                  onClick={onOpenOrganizer}
                  title="Organize pages (reorder, rotate, split, merge)"
                  active={showOrganizer}
                >
                  <OrganizePagesIcon size={16} />
                </ToolBtn>
              </>
            )}

            {onToggleSplitView && !isSplitActive && (
              <ToolBtn
                onClick={onToggleSplitView}
                title="Side-by-side Split View"
                active={false}
              >
                <SplitViewIcon size={16} />
              </ToolBtn>
            )}

            {isDocInteractive && (
              <ToolBtn
                onClick={onToggleProReaderMode}
                title={
                  isProReaderMode
                    ? "Exit Pro Reader Mode (F / Esc)"
                    : "Pro Reader Mode (F)"
                }
                active={isProReaderMode}
              >
                {isProReaderMode ? (
                  <MinimizeIcon size={16} />
                ) : (
                  <MaximizeIcon size={16} />
                )}
              </ToolBtn>
            )}

            <div className="relative">
              <ToolBtn
                data-menu-trigger="more"
                onClick={onToggleMoreMenu}
                title="More options"
                active={showMore}
              >
                <MoreHorizontalIcon size={16} />
              </ToolBtn>
              {showMore && (
                <div
                  data-menu-container="more"
                  className="absolute top-full right-0 mt-1 w-52 bg-card border border-border rounded-[10px] shadow-lg py-1 z-50 dropdown-in overscroll-contain"
                  onClick={(e) => e.stopPropagation()}
                >
                  {[
                    "Open PDF",
                    ...(doc.inLibrary === false ? ["Add to Library"] : []),
                    ...(onToggleSplitView
                      ? [isSplitActive ? "Exit Split View" : "Split View"]
                      : []),
                    ...(isDocInteractive
                      ? [
                          isProReaderMode
                            ? "Exit Pro Reader Mode (F)"
                            : "Pro Reader Mode (F)",
                          "—",
                          "Organize pages…",
                          ...(formUpdateCount > 0 || totalDetectedFormFields > 0
                            ? ["Save filled form…"]
                            : []),
                          "Export annotated copy…",
                          "Print…",
                        ]
                      : []),
                    "—",
                    "Document information",
                    "Keyboard shortcuts",
                  ].map((item, idx) =>
                    item === "—" ? (
                      <div
                        key={`sep-${idx}`}
                        className="h-px bg-border my-1 mx-2"
                      />
                    ) : (
                      <button
                        key={item}
                        onClick={() => {
                          setShowMore(false)
                          if (item === "Open PDF") {
                            void onOpenAnotherPdf()
                          } else if (item === "Add to Library") {
                            void onAddCurrentToLibrary()
                          } else if (
                            item === "Split View" ||
                            item === "Exit Split View"
                          ) {
                            onToggleSplitView?.()
                          } else if (
                            item.startsWith("Pro Reader Mode") ||
                            item.startsWith("Exit Pro Reader Mode")
                          ) {
                            onToggleProReaderMode()
                          } else if (item === "Organize pages…") {
                            onOpenOrganizer()
                          } else if (item === "Save filled form…") {
                            onOpenSaveFormModal()
                          } else if (item === "Export annotated copy…") {
                            void onExportAnnotated()
                          } else if (item === "Print…") {
                            onOpenPrintPreview()
                          } else if (item === "Document information") {
                            onOpenDocInfo()
                          } else if (item === "Keyboard shortcuts") {
                            onOpenPalette()
                          }
                        }}
                        className="w-full text-left px-3 py-1.5 text-[12px] text-foreground hover:bg-muted transition-colors"
                      >
                        {item}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>
    </>
  )
}

interface ReaderBottomBarProps {
  panelW: number
  bottomVisible: boolean
  bottomSurfaceProps: React.HTMLAttributes<HTMLElement>
  docId: string
  canUndo?: boolean
  canRedo?: boolean
  onUndo: (docId: string) => void
  onRedo: (docId: string) => void
  rotation: number
  onRotate: () => void
  viewMode: ViewMode
  page: number
  actualNumPages: number
  pageInput: string
  pageInputRef: React.RefObject<HTMLInputElement | null>
  onPageInputChange: (val: string) => void
  onJumpPage: (n: number) => void
  onPrevPage: () => void
  onNextPage: () => void
  zoom: number
  onZoomIn: () => void
  onZoomOut: () => void
}

export function ReaderBottomBar({
  panelW,
  bottomVisible,
  bottomSurfaceProps,
  docId,
  canUndo = true,
  canRedo = true,
  onUndo,
  onRedo,
  rotation,
  onRotate,
  viewMode,
  page,
  actualNumPages,
  pageInput,
  pageInputRef,
  onPageInputChange,
  onJumpPage,
  onPrevPage,
  onNextPage,
  zoom,
  onZoomIn,
  onZoomOut,
}: ReaderBottomBarProps) {
  return (
    <div
      className="absolute z-20 bottom-5 flex justify-center"
      style={{
        left: panelW,
        right: 0,
        pointerEvents: "none",
        transition: "left 200ms var(--ease-out)",
      }}
    >
      <div
        {...bottomSurfaceProps}
        className={`flex items-center gap-1 bg-card/95 backdrop-blur-md border border-border/80 rounded-xl px-1.5 py-1.5 shadow-[inset_0_1px_0_color-mix(in_srgb,white_10%,transparent),0_12px_32px_-8px_rgba(0,0,0,0.45)] [.light_&]:shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_10px_28px_-8px_rgba(15,23,42,0.16)] transition-[transform,opacity] duration-200 ease-[var(--ease-out)] ${
          bottomVisible
            ? "opacity-100 translate-y-0 scale-100"
            : "opacity-0 translate-y-3 scale-95"
        }`}
        style={{ pointerEvents: bottomVisible ? "auto" : "none" }}
      >
        <div className="hidden min-[760px]:flex items-center gap-1">
          <button
            type="button"
            onClick={() => onUndo(docId)}
            disabled={!canUndo}
            title={`Undo (${MOD_LABEL}+Z)`}
            aria-label="Undo"
            className="h-7 w-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            <UndoIcon size={14} />
          </button>
          <button
            type="button"
            onClick={() => onRedo(docId)}
            disabled={!canRedo}
            title={`Redo (${MOD_LABEL}+${SHIFT_LABEL}+Z)`}
            aria-label="Redo"
            className="h-7 w-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            <RedoIcon size={14} />
          </button>

          <div className="h-4 w-px bg-border mx-1 shrink-0" />
        </div>

        <button
          type="button"
          onClick={onRotate}
          title={`Rotate clockwise${rotation !== 0 ? ` (${rotation}°)` : ""} (R)`}
          aria-label="Rotate clockwise"
          className={`h-7 w-7 flex items-center justify-center rounded-lg transition-colors ${
            rotation !== 0
              ? "text-primary hover:bg-primary/10"
              : "text-muted-foreground hover:text-foreground hover:bg-muted"
          }`}
        >
          <RotateCwIcon size={14} />
        </button>

        <div className="h-4 w-px bg-border mx-1 shrink-0" />

        <button
          onClick={onPrevPage}
          disabled={page <= 1}
          aria-label="Previous page"
          className="h-7 w-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-25"
        >
          <ChevronLeftIcon size={14} />
        </button>

        <div className="flex items-center gap-1 px-1">
          {viewMode === "two-page" && page < (actualNumPages || 1) ? (
            <span className="text-[12px] font-mono text-foreground tabular-nums">
              {page}–{page + 1}
            </span>
          ) : (
            <input
              ref={pageInputRef}
              aria-label="Current page"
              value={pageInput}
              onChange={(e) => onPageInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onJumpPage(parseInt(pageInput) || 1)
                  ;(e.target as HTMLInputElement).blur()
                }
              }}
              onFocus={(e) => e.target.select()}
              onBlur={() => onJumpPage(parseInt(pageInput) || page)}
              className="w-11 h-7 text-center text-[12px] font-mono tabular-nums rounded-md bg-muted/60 border border-border/70 py-0 text-foreground focus:outline-none focus-visible:outline-none focus:border-primary focus:ring-2 focus:ring-ring/55 transition-[border-color,box-shadow] duration-150"
            />
          )}
          <span className="text-[12px] text-muted-foreground font-mono tabular-nums">
            / {actualNumPages}
          </span>
        </div>

        <button
          onClick={onNextPage}
          disabled={page >= actualNumPages}
          aria-label="Next page"
          className="h-7 w-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-25"
        >
          <ChevronRightIcon size={14} />
        </button>

        <div className="h-4 w-px bg-border mx-1 shrink-0" />

        <button
          onClick={onZoomOut}
          title={`Zoom out (${MOD_LABEL}+−)`}
          aria-label="Zoom out"
          className="h-7 w-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <ZoomOutIcon size={14} />
        </button>

        <span className="w-10 text-center py-1 text-[11px] font-mono tabular-nums text-muted-foreground">
          {zoom}%
        </span>

        <button
          onClick={onZoomIn}
          title={`Zoom in (${MOD_LABEL}++)`}
          aria-label="Zoom in"
          className="h-7 w-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <ZoomInIcon size={14} />
        </button>
      </div>
    </div>
  )
}

function ToolBtn({
  onClick,
  title,
  disabled,
  active,
  children,
  ...rest
}: {
  onClick: () => void
  title?: string
  disabled?: boolean
  active?: boolean
  children: React.ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      {...rest}
      className={`relative p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
        active
          ? "bg-primary/10 text-primary"
          : "text-muted-foreground hover:text-foreground hover:bg-muted"
      }`}
    >
      {children}
    </button>
  )
}
