import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  lazy,
  Suspense,
} from "react"
import { createPortal } from "react-dom"

import type {
  Doc,
  FormFieldDto,
  FormFieldUpdate,
  TabState,
  ViewMode,
} from "../../types"

import {
  CheckIcon,
  CopyIcon,
  FormFieldIcon,
  HighlighterIcon,
  RotateCwIcon,
  SearchIcon,
  StickyNoteIcon,
  XIcon,
} from "../../icons"

import { ContinuousView, type ContinuousViewRef } from "./ContinuousView"
import { ThumbnailSidebar } from "./ThumbnailSidebar"
import { PageThumbnail } from "./PageThumbnail"
import { type FormFieldDraftValue, getFormFieldDraftKey } from "./FormFieldLayer"
import PasswordPromptOverlay from "./PasswordPromptOverlay"
import ReaderToolbar, {
  ReaderBottomBar,
  type SplitViewHeaderConfig,
} from "./ReaderToolbar"
import { useReaderSearch } from "../../hooks/reader/useReaderSearch"
import { useReaderZoom } from "../../hooks/reader/useReaderZoom"
import { useReaderAnnotations } from "../../hooks/reader/useReaderAnnotations"
import { useReaderShortcuts } from "../../hooks/reader/useReaderShortcuts"
import { db } from "../../services/db"
import {
  clampReaderSidebarWidth,
  DEFAULT_READER_SIDEBAR_WIDTH,
  MAX_READER_SIDEBAR_WIDTH,
  MIN_READER_SIDEBAR_WIDTH,
  useAppStore,
} from "../../stores/useAppStore"
import {
  useAnnotationStore,
  HIGHLIGHT_PALETTE,
} from "../../stores/useAnnotationStore"
import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { isTauriContext, openLocalPdf } from "../../services/tauri"
import { toExportAnnotations } from "../../services/pdf/exportAnnotations"
import {
  printPages,
  renderPrintablePageCanvas,
  type PrintOrientation,
} from "../../services/print"
import { openPdfFilesDirect } from "../../services/pdf/import"
import { NativePdfEngine } from "../../services/pdf/engine"
import { useWindowFullscreen } from "../../hooks/useWindowFullscreen"
import { useAutoHideChrome } from "../../hooks/useAutoHideChrome"
import {
  ENCRYPTED_PDF_EXCERPT,
  formatFileSize,
  formatLastOpened,
} from "../../utils/documentMetadata"
import { PageCard, computeRenderScale } from "./PageCard"

const PageOrganizerModal = lazy(() => import("./PageOrganizerModal"))
const InspectorDrawer = lazy(() => import("./InspectorDrawer"))
const PrintPreview = lazy(() => import("./PrintPreview"))

const EMPTY_FORM_DRAFTS: Record<string, FormFieldDraftValue> = {}

export type { SplitViewHeaderConfig }

const MOD_LABEL = "Ctrl"
const SHIFT_LABEL = "Shift"

interface Props {
  tabs: TabState[]
  activeTabIdx: number
  resumeToast: string | null
  onResumeToastDismiss: () => void
  onTabChange: (idx: number) => void
  onTabClose: (idx: number) => void
  onTabReorder?: (fromIdx: number, toIdx: number) => void
  onTabUpdate: (idx: number, update: Partial<TabState>) => void
  onBack: () => void
  onOpenDoc: (doc: Doc) => void
  onOpenFileDialog?: () => Promise<void>
  onNotice?: (message: string, isError?: boolean) => void
  isSplitActive?: boolean
  isSplitPane?: boolean
  keyboardActive?: boolean
  hideTabStrip?: boolean
  onToggleSplitView?: () => void
  splitToolbarHost?: HTMLElement | null
  splitViewConfig?: SplitViewHeaderConfig
  externalProReaderMode?: boolean
  onSetExternalProReaderMode?: (value: boolean) => void
  externalPageSync?: { page: number; seq: number } | null
  onPageSynced?: (page: number) => void
}

export default function PdfReader({
  tabs,
  activeTabIdx,
  resumeToast,
  onResumeToastDismiss,
  onTabChange,
  onTabClose,
  onTabReorder,
  onTabUpdate,
  onBack,
  onOpenDoc,
  onOpenFileDialog,
  onNotice,
  isSplitActive = false,
  isSplitPane = false,
  keyboardActive = true,
  hideTabStrip = false,
  onToggleSplitView,
  splitToolbarHost = null,
  splitViewConfig,
  externalProReaderMode,
  onSetExternalProReaderMode,
  externalPageSync = null,
  onPageSynced,
}: Props) {
  const tab = tabs[activeTabIdx] ?? tabs[0]
  const {
    page = 1,
    zoom = 100,
    rotation = 0,
    viewMode = "single",
    bookmarks = [],
  } = tab || {}
  const doc = tab?.doc

  const [pageInput, setPageInput] = useState(String(tab?.page ?? 1))
  const { isFullscreen, toggleFullscreen } =
    useWindowFullscreen()
  const [internalProReaderMode, setInternalProReaderMode] = useState(false)
  const isProReaderMode = externalProReaderMode ?? internalProReaderMode
  const setProReaderMode = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const current = externalProReaderMode ?? internalProReaderMode
      const resolved = typeof next === "function" ? next(current) : next
      if (onSetExternalProReaderMode) {
        onSetExternalProReaderMode(resolved)
      } else {
        setInternalProReaderMode(resolved)
      }
    },
    [externalProReaderMode, internalProReaderMode, onSetExternalProReaderMode],
  )
  const readerRootRef = useRef<HTMLDivElement>(null)
  const top = useAutoHideChrome("top", isProReaderMode, {
    inactiveHoldMs: 4000,
    leaveDelayMs: 800,
    zonePx: 75,
  })
  const bottom = useAutoHideChrome("bottom", true, {
    inactiveHoldMs: 4000,
    leaveDelayMs: 800,
    zonePx: 80,
    containerRef: readerRootRef,
    initialVisible: !isSplitPane || (splitViewConfig?.isFocusedPane ?? true),
  })

  // Reveal top toolbar and active pane's bottom navigation panel on tab/document/focus switch
  useEffect(() => {
    if (isProReaderMode) return
    top.reveal()
    if (!isSplitPane || splitViewConfig?.isFocusedPane !== false) {
      bottom.reveal()
    }
  }, [
    activeTabIdx,
    doc?.id,
    isSplitPane,
    splitViewConfig?.isFocusedPane,
    isProReaderMode,
    top.reveal,
    bottom.reveal,
  ])

  useEffect(() => {
    if (isProReaderMode) {
      top.hide()
      bottom.hide()
    } else {
      top.reveal()
      if (!isSplitPane || splitViewConfig?.isFocusedPane !== false) {
        bottom.reveal()
      }
    }
  }, [
    isProReaderMode,
    isSplitPane,
    splitViewConfig?.isFocusedPane,
    top.hide,
    bottom.hide,
    top.reveal,
    bottom.reveal,
  ])

  const [closingTabId, setClosingTabId] = useState<string | null>(null)
  const [showThumbs, setShowThumbs] = useState(false)
  const [thumbsTab, setThumbsTab] = useState<"pages" | "bookmarks">("pages")
  const [isResizingSidebar, setIsResizingSidebar] = useState(false)
  const sidebarResizeCleanupRef = useRef<(() => void) | null>(null)
  const [showMore, setShowMore] = useState(false)
  const [showViewMenu, setShowViewMenu] = useState(false)
  const [showZoomMenu, setShowZoomMenu] = useState(false)
  const [showDocInfo, setShowDocInfo] = useState(false)
  const [showPrintPreview, setShowPrintPreview] = useState(false)
  const [showAnnotateMenu, setShowAnnotateMenu] = useState(false)

  const toggleAnnotateMenu = useCallback(() => {
    setShowAnnotateMenu((prev) => {
      const next = !prev
      if (next) {
        setShowMore(false)
        setShowViewMenu(false)
        setShowZoomMenu(false)
      }
      return next
    })
  }, [])

  const toggleViewMenu = useCallback(() => {
    setShowViewMenu((prev) => {
      const next = !prev
      if (next) {
        setShowAnnotateMenu(false)
        setShowMore(false)
        setShowZoomMenu(false)
      }
      return next
    })
  }, [])

  const toggleMoreMenu = useCallback(() => {
    setShowMore((prev) => {
      const next = !prev
      if (next) {
        setShowAnnotateMenu(false)
        setShowViewMenu(false)
        setShowZoomMenu(false)
      }
      return next
    })
  }, [])

  const toggleZoomMenu = useCallback(() => {
    setShowZoomMenu((prev) => !prev)
  }, [])

  const closeAllMenus = useCallback(() => {
    setShowMore(false)
    setShowViewMenu(false)
    setShowZoomMenu(false)
    setShowAnnotateMenu(false)
  }, [])
  const [showPalette, setShowPalette] = useState(false)
  const [paletteQuery, setPaletteQuery] = useState("")
  const [paletteIdx, setPaletteIdx] = useState(0)

  const [actualNumPages, setActualNumPages] = useState(doc?.pages ?? 1)
  const [docLoadError, setDocLoadError] = useState<string | null>(null)
  const [isDocReady, setIsDocReady] = useState(false)
  const initGenerationRef = useRef(0)

  const [passwordRequired, setPasswordRequired] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordInput, setPasswordInput] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [reloadSeq, setReloadSeq] = useState(0)
  const pendingPasswordRef = useRef<string | undefined>(undefined)

  const navHistoryRef = useRef<
    Record<string, { back: number[]; forward: number[] }>
  >({})

  const [showOrganizer, setShowOrganizer] = useState(false)
  const [showSignatureModal, setShowSignatureModal] = useState(false)

  const [formDraftsByDoc, setFormDraftsByDoc] = useState<
    Record<string, Record<string, FormFieldDraftValue>>
  >({})
  const [formUpdatesByDoc, setFormUpdatesByDoc] = useState<
    Record<string, Record<string, FormFieldUpdate>>
  >({})
  const [detectedFormCountByPage, setDetectedFormCountByPage] = useState<
    Record<number, number>
  >({})
  const [showSaveFormModal, setShowSaveFormModal] = useState(false)
  const [isSavingForm, setIsSavingForm] = useState(false)
  const [confirmOverwriteForm, setConfirmOverwriteForm] = useState(false)

  const paletteRef = useRef<HTMLInputElement>(null)
  const pageInputRef = useRef<HTMLInputElement>(null)
  const continuousViewRef = useRef<ContinuousViewRef>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasContainerRef = useRef<HTMLDivElement>(null)
  const previewWrapperRef = useRef<HTMLDivElement>(null)

  const targetPageRef = useRef<number | null>(null)
  const navDebounceRef = useRef<any>(null)
  const suppressSyncEmitUntilRef = useRef<number>(0)
  const lastExternalSyncedPageRef = useRef<number | null>(null)
  const handleScrollRef = useRef<(page: number, offset?: number) => void>(null)

  const saveDocument = useAppStore((state) => state.saveDocument)
  const addDocumentToLibrary = useAppStore(
    (state) => state.addDocumentToLibrary,
  )
  const pageAppearance = useAppStore((state) => state.pageAppearance)
  const setPageAppearance = useAppStore((state) => state.setPageAppearance)
  const readerSidebarWidth = useAppStore((state) => state.readerSidebarWidth)
  const setReaderSidebarWidth = useAppStore(
    (state) => state.setReaderSidebarWidth,
  )

  useEffect(() => {
    return () => {
      sidebarResizeCleanupRef.current?.()
    }
  }, [])

  const startSidebarResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      const startX = e.clientX
      const startWidth = readerSidebarWidth
      const pointerId = e.pointerId

      setIsResizingSidebar(true)
      document.body.style.userSelect = "none"
      document.body.style.cursor = "col-resize"

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        setReaderSidebarWidth(
          clampReaderSidebarWidth(startWidth + (ev.clientX - startX)),
        )
      }

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
        window.removeEventListener("pointercancel", onUp)
        sidebarResizeCleanupRef.current = null
        setIsResizingSidebar(false)
        document.body.style.userSelect = ""
        document.body.style.cursor = ""
      }

      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        cleanup()
      }

      sidebarResizeCleanupRef.current?.()
      sidebarResizeCleanupRef.current = cleanup
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
      window.addEventListener("pointercancel", onUp)
    },
    [readerSidebarWidth, setReaderSidebarWidth],
  )

  const {
    activeTool,
    setActiveTool,
    textSelection,
    selectionAnchor,
    isReReadingOcr,
    handleTextSelection,
    clearSelection,
    createSelectionAnnotation,
    handleReReadSelectionOcr,
    loadAnnotations,
    undoAnnotations,
    redoAnnotations,
    toolSettings,
    setToolSettings,
  } = useReaderAnnotations({
    docId: doc?.id,
    zoom,
    rotation,
    viewMode,
    showThumbs,
    page,
    containerRef,
    onNotice,
  })

  const {
    showSearch,
    setShowSearch,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchMatches,
    activeMatch,
    searchRef,
    nextMatch,
    prevMatch,
    openSearch,
    closeSearch,
  } = useReaderSearch({
    docId: doc?.id,
    onScrollToPage: (p, offset) => handleScrollRef.current?.(p, offset),
  })

  const updateActiveTab = useCallback(
    (update: Partial<TabState>) => onTabUpdate(activeTabIdx, update),
    [onTabUpdate, activeTabIdx],
  )

  const handleFitError = useCallback((msg: string) => {
    setDocLoadError(msg)
  }, [])

  const {
    fitMode,
    pinchHudRef,
    zoomIn,
    zoomOut,
    setZoom,
    handleFit,
  } = useReaderZoom({
    docId: doc?.id,
    zoom,
    page,
    rotation,
    viewMode,
    isDocReady,
    initGenerationRef,
    containerRef,
    canvasContainerRef,
    previewWrapperRef,
    continuousViewRef,
    onTabUpdate: updateActiveTab,
    onError: handleFitError,
  })

  const set = useCallback(
    (update: Partial<TabState>) => {
      onTabUpdate(activeTabIdx, update)
    },
    [onTabUpdate, activeTabIdx],
  )

  const handleSetPage = useCallback(
    (p: number) => {
      set({ page: p })
      const suppressedByTime =
        performance.now() < suppressSyncEmitUntilRef.current
      if (suppressedByTime || p === lastExternalSyncedPageRef.current) {
        return
      }
      lastExternalSyncedPageRef.current = null
      onPageSynced?.(p)
    },
    [set, onPageSynced],
  )

  const handleNavigation = useCallback(
    (targetPage: number, options?: { fromExternalSync?: boolean }) => {
      const c = Math.max(1, Math.min(actualNumPages, targetPage))
      targetPageRef.current = c
      setPageInput(String(c))
      if (options?.fromExternalSync) {
        lastExternalSyncedPageRef.current = c
        suppressSyncEmitUntilRef.current = performance.now() + 650
      } else {
        lastExternalSyncedPageRef.current = null
      }

      set({ page: c })
      if (viewMode.includes("continuous")) {
        continuousViewRef.current?.scrollToPage(c)
      }
      if (!options?.fromExternalSync) {
        onPageSynced?.(c)
      }

      clearTimeout(navDebounceRef.current)
      navDebounceRef.current = setTimeout(() => {
        targetPageRef.current = null
      }, 500)
    },
    [actualNumPages, viewMode, set, onPageSynced],
  )

  useEffect(() => {
    setDetectedFormCountByPage({})
    setConfirmOverwriteForm(false)
  }, [doc?.id])

  const navigateWithHistory = useCallback(
    (targetPage: number) => {
      const clamped = Math.max(1, Math.min(actualNumPages, targetPage))
      if (doc?.id && clamped !== page) {
        const entry =
          navHistoryRef.current[doc.id] ??
          (navHistoryRef.current[doc.id] = { back: [], forward: [] })
        if (entry.back[entry.back.length - 1] !== page) {
          entry.back.push(page)
          if (entry.back.length > 64) entry.back.shift()
        }
        entry.forward = []
      }
      handleNavigation(clamped)
    },
    [actualNumPages, doc?.id, page, handleNavigation],
  )

  const goHistoryBack = useCallback(() => {
    if (!doc?.id) return
    const entry = navHistoryRef.current[doc.id]
    if (!entry || entry.back.length === 0) return
    const prev = entry.back.pop()!
    if (entry.forward[entry.forward.length - 1] !== page) {
      entry.forward.push(page)
      if (entry.forward.length > 64) entry.forward.shift()
    }
    handleNavigation(prev)
  }, [doc?.id, page, handleNavigation])

  const goHistoryForward = useCallback(() => {
    if (!doc?.id) return
    const entry = navHistoryRef.current[doc.id]
    if (!entry || entry.forward.length === 0) return
    const next = entry.forward.pop()!
    if (entry.back[entry.back.length - 1] !== page) {
      entry.back.push(page)
      if (entry.back.length > 64) entry.back.shift()
    }
    handleNavigation(next)
  }, [doc?.id, page, handleNavigation])

  const lastExternalSyncSeqRef = useRef<number>(-1)
  useEffect(() => {
    if (!externalPageSync) return
    if (externalPageSync.seq === lastExternalSyncSeqRef.current) return
    lastExternalSyncSeqRef.current = externalPageSync.seq
    if (!isDocReady) return
    const clampedTarget = Math.max(
      1,
      Math.min(actualNumPages, externalPageSync.page),
    )
    if (clampedTarget !== page) {
      handleNavigation(clampedTarget, { fromExternalSync: true })
    }
  }, [externalPageSync, isDocReady, actualNumPages, page, handleNavigation])

  const handleFormFieldsDetected = useCallback(
    (pageIndex: number, fields: FormFieldDto[]) => {
      setDetectedFormCountByPage((prev) =>
        prev[pageIndex] === fields.length
          ? prev
          : { ...prev, [pageIndex]: fields.length },
      )
    },
    [],
  )

  const handleFormFieldChange = useCallback(
    (update: FormFieldUpdate, affectedUpdates?: FormFieldUpdate[]) => {
      if (!doc?.id) return
      const targetDocId = doc.id
      const allUpdates = [update, ...(affectedUpdates ?? [])]
      setFormDraftsByDoc((prev) => {
        const nextDocDrafts = { ...(prev[targetDocId] ?? {}) }
        for (const u of allUpdates) {
          const key = getFormFieldDraftKey(u.page_index, u.annotation_index)
          nextDocDrafts[key] = {
            value: u.value ?? "",
            checked: u.checked ?? false,
          }
        }
        return { ...prev, [targetDocId]: nextDocDrafts }
      })
      setFormUpdatesByDoc((prev) => {
        const nextDocUpdates = { ...(prev[targetDocId] ?? {}) }
        for (const u of allUpdates) {
          const key = getFormFieldDraftKey(u.page_index, u.annotation_index)
          nextDocUpdates[key] = u
        }
        return { ...prev, [targetDocId]: nextDocUpdates }
      })
    },
    [doc?.id],
  )

  const currentDocFormDrafts = useMemo(
    () => (doc?.id ? (formDraftsByDoc[doc.id] ?? EMPTY_FORM_DRAFTS) : EMPTY_FORM_DRAFTS),
    [doc?.id, formDraftsByDoc],
  )

  const handleInspectSignatures = useCallback(() => {
    setShowSignatureModal(true)
  }, [])

  const prevPageRef = useRef(page)

  const currentDocFormUpdates = useMemo(
    () => (doc?.id ? Object.values(formUpdatesByDoc[doc.id] ?? {}) : []),
    [doc?.id, formUpdatesByDoc],
  )

  const totalDetectedFormFields = useMemo(
    () => Object.values(detectedFormCountByPage).reduce((a, b) => a + b, 0),
    [detectedFormCountByPage],
  )

  const openOutputFileInReader = useCallback(
    async (filePath: string) => {
      try {
        const fileName = filePath.split(/[\\/]/).pop() || "Document.pdf"
        const existingDocs = useAppStore.getState().documents
        const openedResult = await openPdfFilesDirect(
          [{ path: filePath, name: fileName }],
          existingDocs,
        )
        if (openedResult.opened.length > 0) {
          await saveDocument(openedResult.opened[0])
          onOpenDoc(openedResult.opened[0])
        }
      } catch (err) {
        onNotice?.(
          `Saved file, but could not open tab automatically: ${err instanceof Error ? err.message : String(err)}`,
          true,
        )
      }
    },
    [saveDocument, onOpenDoc, onNotice],
  )

  const handleSaveForm = useCallback(
    async (mode: "copy" | "flattened" | "overwrite") => {
      if (!doc) return
      if (!isTauriContext()) {
        onNotice?.("Saving filled forms requires the desktop app", true)
        return
      }
      if (mode === "overwrite" && !confirmOverwriteForm) {
        setConfirmOverwriteForm(true)
        return
      }
      const sourcePath = doc.path || doc.id
      if (!sourcePath) {
        onNotice?.("This document has no file path", true)
        return
      }
      let outputPath = sourcePath
      if (mode !== "overwrite") {
        const suffix = mode === "flattened" ? " (flattened)" : " (filled)"
        try {
          const chosen = await save({
            title:
              mode === "flattened"
                ? "Save Flattened PDF Copy"
                : "Save Filled PDF Copy",
            defaultPath: `${String(doc.name).replace(/\.pdf$/i, "")}${suffix}.pdf`,
            filters: [{ name: "PDF", extensions: ["pdf"] }],
          })
          if (!chosen) return
          outputPath = chosen
        } catch (err: any) {
          onNotice?.(
            `Unable to open save dialog: ${String(err?.message || err)}`,
            true,
          )
          return
        }
      }
      setIsSavingForm(true)
      try {
        const result = await NativePdfEngine.saveFormFields(
          doc.id,
          sourcePath,
          outputPath,
          currentDocFormUpdates,
          mode === "flattened",
          mode === "overwrite",
        )
        setFormUpdatesByDoc((prev) => {
          const next = { ...prev }
          delete next[doc.id]
          return next
        })
        setFormDraftsByDoc((prev) => {
          const next = { ...prev }
          delete next[doc.id]
          return next
        })
        setConfirmOverwriteForm(false)
        setShowSaveFormModal(false)
        const appliedCount = Math.max(
          0,
          currentDocFormUpdates.length - (result.skipped_fields?.length ?? 0),
        )
        const skippedNote =
          result.skipped_fields.length > 0
            ? ` (${result.skipped_fields.length} read-only/choice field skipped)`
            : ""
        onNotice?.(
          `Saved ${appliedCount} field change${appliedCount === 1 ? "" : "s"}${skippedNote}`,
        )
        if (mode === "overwrite") {
          setReloadSeq((s) => s + 1)
        } else {
          await openOutputFileInReader(outputPath)
        }
      } catch (err: any) {
        onNotice?.(`Failed to save form: ${String(err?.message || err)}`, true)
      } finally {
        setIsSavingForm(false)
      }
    },
    [
      doc,
      confirmOverwriteForm,
      currentDocFormUpdates,
      onNotice,
      openOutputFileInReader,
    ],
  )

  const handleUnlockSubmit = useCallback(() => {
    if (passwordInput.length === 0) {
      setPasswordError("Please enter the document password.")
      return
    }
    setPasswordError(null)
    setIsUnlocking(true)
    pendingPasswordRef.current = passwordInput
    setReloadSeq((s) => s + 1)
  }, [passwordInput])

  // Dynamic sliding-window recognition: quietly pre-process [page - 2 ... page + 2] as user scrolls
  useEffect(() => {
    if (!doc?.id || actualNumPages <= 0) return
    let cancelled = false

    async function processSlidingWindow() {
      if (!doc?.id) return
      const docId = doc.id
      const cur = page - 1
      const windowPages: number[] = []

      // Sliding window: current page, immediate next/prev, then ±2 pages
      const candidates = [cur, cur + 1, cur - 1, cur + 2, cur - 2]
      for (const p of candidates) {
        if (p >= 0 && p < actualNumPages && !windowPages.includes(p)) {
          windowPages.push(p)
        }
      }

      for (const pIdx of windowPages) {
        if (cancelled) break
        try {
          await NativePdfEngine.getHybridTextLayer(docId, pIdx)
        } catch {}
        // Yield to browser rendering
        await new Promise((r) => setTimeout(r, 60))
      }
    }

    const timer = setTimeout(processSlidingWindow, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [doc?.id, page, actualNumPages])

  // Directional idle bitmap & page-meta prefetching so page turns/scrolls hit warm cache.
  useEffect(() => {
    const docId = doc?.id
    if (!docId || !isDocReady || actualNumPages <= 0) return

    const prevPage = prevPageRef.current
    const dir = page >= prevPage ? 1 : -1
    prevPageRef.current = page

    // Drop stale directional idle prefetches (priority <= 15) while keeping
    // mounted sidebar thumbnails (priority 25/35) alive across page turns & zoom.
    NativePdfEngine.cancelPendingRendersBelow(docId, 15)

    // In fit-width mode, ContinuousView derives each page's fitted zoom from containerWidth;
    // avoid prefetching mismatched-scale bitmaps in that mode.
    if (fitMode === "width" && viewMode.includes("continuous")) return

    const cur = page - 1
    const rawCandidates =
      viewMode === "two-page" || viewMode === "two-page-continuous"
        ? [cur + 2 * dir, cur + 2 * dir + 1, cur - dir, cur - 2 * dir]
        : [cur + dir, cur - dir, cur + 2 * dir]

    const candidates: number[] = []
    for (const pIdx of rawCandidates) {
      if (pIdx >= 0 && pIdx < actualNumPages && pIdx !== cur && !candidates.includes(pIdx)) {
        candidates.push(pIdx)
      }
    }
    if (candidates.length === 0) return

    const controller = new AbortController()
    let cancelled = false
    let idleId: number | null = null
    let timerId: ReturnType<typeof setTimeout> | null = null

    const runPrefetch = async () => {
      for (const pIdx of candidates) {
        if (cancelled || controller.signal.aborted) break
        try {
          const meta =
            NativePdfEngine.getCachedPageMeta(docId, pIdx) ??
            (await NativePdfEngine.getPageMeta(docId, pIdx))
          if (cancelled || controller.signal.aborted) break
          const vp = NativePdfEngine.getViewport(meta, zoom / 100, rotation)
          const scale = computeRenderScale(vp.width, vp.height, zoom)
          if (NativePdfEngine.getBestCachedRender(docId, pIdx, scale, rotation)?.exact) {
            continue
          }
          await NativePdfEngine.renderPage(
            docId,
            pIdx,
            scale,
            rotation,
            15,
            controller.signal,
          )
        } catch (err: any) {
          if (err?.name === "AbortError" || cancelled) break
        }
      }
    }

    const ric = (window as any).requestIdleCallback
    const cic = (window as any).cancelIdleCallback
    if (typeof ric === "function") {
      idleId = ric(() => {
        if (!cancelled) void runPrefetch()
      }, { timeout: 220 })
    } else {
      timerId = setTimeout(() => {
        if (!cancelled) void runPrefetch()
      }, 150)
    }

    return () => {
      cancelled = true
      controller.abort()
      if (idleId !== null && typeof cic === "function") {
        cic(idleId)
      }
      if (timerId !== null) {
        clearTimeout(timerId)
      }
    }
  }, [doc?.id, isDocReady, page, actualNumPages, zoom, rotation, viewMode, fitMode])

  // Initialize PDF document
  useEffect(() => {
    const docId = doc?.id
    if (!docId) return
    let active = true
    const generation = ++initGenerationRef.current

    async function initPdf() {
      if (!doc) return

      const cached = NativePdfEngine.getCachedDocument(doc.id)
      if (cached) {
        if (active && generation === initGenerationRef.current) {
          setIsDocReady(true)
          setActualNumPages(cached.num_pages)
          setDocLoadError(null)
        }
        return
      }

      try {
        const nativePath = doc.path || doc.id
        if (!nativePath || nativePath.startsWith("blob:")) {
          throw new Error("PDF file path is unavailable")
        }

        const hadPendingPassword = Boolean(pendingPasswordRef.current)
        const pdfDoc = await NativePdfEngine.openDocument(
          doc.id,
          nativePath,
          pendingPasswordRef.current,
        )
        pendingPasswordRef.current = undefined

        if (active && generation === initGenerationRef.current) {
          setIsDocReady(true)
          setActualNumPages(pdfDoc.num_pages)
          setDocLoadError(null)
          setPasswordRequired(false)
          setPasswordError(null)
          setIsUnlocking(false)
          setPasswordInput("")
          const isEncryptedDoc =
            hadPendingPassword ||
            Boolean(doc.encrypted) ||
            doc.excerpt === ENCRYPTED_PDF_EXCERPT ||
            NativePdfEngine.isDocumentEncrypted(doc.id)
          if (isEncryptedDoc) {
            NativePdfEngine.markDocumentEncrypted(doc.id)
          }
          if (
            doc.pages !== pdfDoc.num_pages ||
            (isEncryptedDoc &&
              (!doc.encrypted || doc.excerpt !== ENCRYPTED_PDF_EXCERPT))
          ) {
            const updatedDoc = {
              ...doc,
              pages: pdfDoc.num_pages,
              encrypted: isEncryptedDoc || doc.encrypted,
              excerpt: isEncryptedDoc ? ENCRYPTED_PDF_EXCERPT : doc.excerpt,
            }
            set({ doc: updatedDoc })
            void saveDocument(updatedDoc)
          }
        }
      } catch (err: any) {
        pendingPasswordRef.current = undefined
        if (active && generation === initGenerationRef.current) {
          console.error("[READER] init failed", {
            docId: doc.id,
            generation,
            error: err,
          })
          const message =
            typeof err === "string"
              ? err
              : String(err?.message || err || "")
          setIsUnlocking(false)
          if (
            message.includes("INCORRECT_PASSWORD") ||
            message.includes("PASSWORD_PROTECTED")
          ) {
            NativePdfEngine.markDocumentEncrypted(doc.id)
            if (!doc.encrypted || doc.excerpt !== ENCRYPTED_PDF_EXCERPT) {
              const updatedDoc = {
                ...doc,
                encrypted: true,
                excerpt: ENCRYPTED_PDF_EXCERPT,
              }
              set({ doc: updatedDoc })
              void saveDocument(updatedDoc)
            }
          }
          if (message.includes("INCORRECT_PASSWORD")) {
            setPasswordRequired(true)
            setPasswordError("Incorrect password. Please try again.")
            setDocLoadError("PASSWORD_PROTECTED")
          } else if (message.includes("PASSWORD_PROTECTED")) {
            setPasswordRequired(true)
            setPasswordError(null)
            setDocLoadError("PASSWORD_PROTECTED")
          } else {
            setPasswordRequired(false)
            setPasswordError(null)
            setDocLoadError(message || "Failed to load PDF natively")
          }
        }
      }
    }

    setIsDocReady(false)
    setDocLoadError(null)
    initPdf()

  
  return () => {
      active = false
    }
  }, [doc?.id, doc?.path, reloadSeq])

  useEffect(() => {
    setPageInput(String(page))
  }, [activeTabIdx, page])

  useEffect(() => {
    if (!doc?.id) return
    void useAnnotationStore.getState().loadAnnotations(doc.id)
  }, [doc?.id])

  useEffect(() => {
    if (!resumeToast) return
    const t = setTimeout(onResumeToastDismiss, 3200)
  
  return () => clearTimeout(t)
  }, [resumeToast, onResumeToastDismiss])

  useEffect(() => {
    handleScrollRef.current = (p, o) => {
      handleNavigation(p)
      if (viewMode.includes("continuous") && o !== undefined) {
        setTimeout(() => {
          continuousViewRef.current?.scrollToPage(p, o)
        }, 50)
      }
    }
  })

  const anyMenuOpen =
    showMore ||
    showSearch ||
    showViewMenu ||
    showZoomMenu ||
    showPalette ||
    showAnnotateMenu ||
    showDocInfo ||
    showSignatureModal ||
    showOrganizer ||
    showSaveFormModal

  useEffect(() => {
    if (anyMenuOpen) {
      top.hold("menu")
      bottom.hold("menu")
    } else {
      top.release("menu")
      bottom.release("menu")
    }
  }, [anyMenuOpen, top.hold, top.release, bottom.hold, bottom.release])

  // Close dropdown menus when clicking outside
  useEffect(() => {
    const hasDropdown =
      showMore || showViewMenu || showZoomMenu || showAnnotateMenu
    if (!hasDropdown) return

    function onPointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (
        target.closest("[data-menu-container]") ||
        target.closest("[data-menu-trigger]")
      ) {
        return
      }
      closeAllMenus()
    }

    window.addEventListener("pointerdown", onPointerDown)
  
  return () => window.removeEventListener("pointerdown", onPointerDown)
  }, [showMore, showViewMenu, showZoomMenu, showAnnotateMenu, closeAllMenus])

  function handleReaderPointerMove(e: React.PointerEvent) {
    top.onPointerMove(e)
    bottom.onPointerMove(e)
  }

  function nextPage() {
    const currentBase = targetPageRef.current ?? page
    handleNavigation(currentBase + (viewMode === "two-page" ? 2 : 1))
  }

  function prevPage() {
    const currentBase = targetPageRef.current ?? page
    handleNavigation(currentBase - (viewMode === "two-page" ? 2 : 1))
  }

  function jumpPage(n: number) {
    navigateWithHistory(n)
  }

  function rotate() {
    set({ rotation: (rotation + 90) % 360 })
  }

  function setViewMode(m: ViewMode) {
    set({ viewMode: m })
  }

  const toggleProReaderMode = useCallback(() => {
    setProReaderMode((prev) => {
      const next = !prev
      if (!next) {
        top.reveal()
        bottom.reveal()
      }
      return next
    })
  }, [setProReaderMode, top.reveal, bottom.reveal])

  function handleBackToLibrary() {
    if (isProReaderMode) {
      setProReaderMode(false)
    }
    onBack()
  }

  function toggleBookmark() {
    const existing = bookmarks.findIndex((b) => b.page === page)
    if (existing >= 0) {
      set({ bookmarks: bookmarks.filter((_, i) => i !== existing) })
    } else {
      const label = `Page ${page}`
      set({ bookmarks: [...bookmarks, { page, label }] })
    }
  }

  const isBookmarked = bookmarks.some((b) => b.page === page)

  async function handleOpenAnotherPdf() {
    closeAllMenus()
    if (onOpenFileDialog) {
      await onOpenFileDialog()
      return
    }
    try {
      const selected = await openLocalPdf()
      if (!selected) return
      const existingDocs = useAppStore.getState().documents
      const result = await openPdfFilesDirect([selected], existingDocs)
      if (result.opened.length > 0) {
        await saveDocument(result.opened[0])
        onOpenDoc(result.opened[0])
      }
    } catch (e) {
      console.error("Failed to open another PDF:", e)
    }
  }

  async function handleAddCurrentToLibrary() {
    closeAllMenus()
    if (!doc) return
    try {
      await addDocumentToLibrary(doc.id)
      onNotice?.(`Added "${doc.name}" to Library`)
    } catch (err: any) {
      onNotice?.(
        `Failed to add document to Library: ${String(err?.message || err)}`,
        true,
      )
    }
  }

  /** Writes the current annotations into a new PDF, leaving the original untouched. */
  async function handleExportAnnotated() {
    closeAllMenus()
    if (!doc) return
    if (!isTauriContext()) {
      onNotice?.("Exporting needs the desktop app", true)
      return
    }
    const sourcePath = doc.path || doc.id
    if (!sourcePath) {
      onNotice?.("This document has no file path", true)
      return
    }

    const annotations = useAnnotationStore.getState().annotations[doc.id] ?? []
    const payload = toExportAnnotations(annotations)
    if (payload.length === 0) {
      onNotice?.("There are no annotations to export")
      return
    }

    try {
      const destination = await save({
        title: "Export annotated copy",
        defaultPath: `${String(doc.name).replace(/\.pdf$/i, "")} (annotated).pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      })
      if (!destination) return

      const exported = await invoke<number>("pdf_export_annotated", {
        docId: doc.id,
        sourcePath,
        destination,
        annotations: payload,
      })
      onNotice?.(
        `Exported ${exported} annotation${exported === 1 ? "" : "s"} to ${destination}`,
      )
    } catch (error: any) {
      onNotice?.(`Export failed: ${String(error?.message || error)}`, true)
    }
  }

  /** Renders a single page to a data URL for the print preview sheet. */
  const renderPrintPreview = useCallback(
    async (
      pageIndex: number,
      scale: number,
      includeAnnotations = true,
    ): Promise<string | null> => {
      if (!doc?.id) return null
      try {
        const pageAnnotations = includeAnnotations
          ? (useAnnotationStore.getState().annotations[doc.id] ?? [])
          : []
        const result = await renderPrintablePageCanvas(
          doc.id,
          pageIndex,
          pageAnnotations,
          { scale, rotation },
        )
        return result ? result.canvas.toDataURL("image/png") : null
      } catch {
        return null
      }
    },
    [doc?.id, rotation],
  )

  /**
   * Emits the pages chosen in the print sheet through `services/print.ts`. Printing the live
   * DOM would only capture the pages the virtualiser happens to have mounted.
   */
  async function handlePrint(
    indexes: number[],
    includeAnnotations: boolean,
    orientation: PrintOrientation = "auto",
    onAfterPrint?: () => void,
  ) {
    if (!doc) return
    try {
      const pageAnnotations = includeAnnotations
        ? (useAnnotationStore.getState().annotations[doc.id] ?? [])
        : []
      const printed = await printPages(doc.id, indexes, pageAnnotations, {
        docTitle: doc.name.replace(/\.pdf$/i, ""),
        rotation,
        orientation,
        onAfterPrint,
      })
      if (printed === 0) {
        onNotice?.("Nothing could be rendered for printing", true)
      }
    } catch (error: any) {
      onNotice?.(`Print failed: ${String(error?.message || error)}`, true)
    }
  }

  // ── Command palette ───────────────────────────────────────
  const paletteCommands = [
    {
      id: "prev",
      label: "Previous page",
      category: "Navigation",
      shortcut: "←",
      action: prevPage,
    },
    {
      id: "next",
      label: "Next page",
      category: "Navigation",
      shortcut: "→",
      action: nextPage,
    },
    {
      id: "pages",
      label: "Open Pages",
      category: "Navigation",
      shortcut: "P",
      action: () => {
        setShowThumbs(true)
        setThumbsTab("pages")
      },
    },
    {
      id: "bookmarks",
      label: "Open Bookmarks",
      category: "Navigation",
      action: () => {
        setShowThumbs(true)
        setThumbsTab("bookmarks")
      },
    },
    {
      id: "single",
      label: "Single page",
      category: "View",
      shortcut: `${MOD_LABEL}+1`,
      action: () => setViewMode("single"),
    },
    {
      id: "two",
      label: "Two pages",
      category: "View",
      shortcut: `${MOD_LABEL}+2`,
      action: () => setViewMode("two-page"),
    },
    {
      id: "continuous",
      label: "Continuous",
      category: "View",
      shortcut: `${MOD_LABEL}+3`,
      action: () => setViewMode("continuous"),
    },
    {
      id: "two-continuous",
      label: "Two-page continuous",
      category: "View",
      shortcut: `${MOD_LABEL}+4`,
      action: () => setViewMode("two-page-continuous"),
    },
    {
      id: "fitpage",
      label: "Fit page",
      category: "View",
      shortcut: `${MOD_LABEL}+0`,
      action: () => handleFit("page"),
    },
    {
      id: "fitwidth",
      label: "Fit width",
      category: "View",
      shortcut: `${MOD_LABEL}+${SHIFT_LABEL}+0`,
      action: () => handleFit("width"),
    },
    {
      id: "actual",
      label: "Actual size",
      category: "View",
      action: () => handleFit("actual"),
    },
    {
      id: "surface-original",
      label: "Page surface: Original paper",
      category: "View",
      action: () => setPageAppearance("original"),
    },
    {
      id: "surface-sepia",
      label: "Page surface: Sepia warm paper",
      category: "View",
      action: () => setPageAppearance("sepia"),
    },
    {
      id: "surface-dark",
      label: "Page surface: Dark night reading",
      category: "View",
      action: () => setPageAppearance("dark"),
    },
    {
      id: "pro-reader",
      label: isProReaderMode
        ? "Exit Pro Reader Mode"
        : "Pro Reader Mode (Full Canvas)",
      category: "View",
      shortcut: "F",
      action: toggleProReaderMode,
    },
    {
      id: "window-fullscreen",
      label: "Window Fullscreen (Hide Taskbar)",
      category: "View",
      shortcut: "F11",
      action: toggleFullscreen,
    },
    {
      id: "zoomin",
      label: "Zoom in",
      category: "View",
      shortcut: `${MOD_LABEL}++`,
      action: zoomIn,
    },
    {
      id: "zoomout",
      label: "Zoom out",
      category: "View",
      shortcut: `${MOD_LABEL}+−`,
      action: zoomOut,
    },
    {
      id: "bookmark",
      label: isBookmarked ? "Remove bookmark" : "Bookmark page",
      category: "Document",
      shortcut: "B",
      action: toggleBookmark,
    },
    {
      id: "search",
      label: "Search document",
      category: "Document",
      shortcut: `${MOD_LABEL}+F`,
      action: () => {
        setShowSearch(true)
        setTimeout(() => searchRef.current?.focus(), 50)
      },
    },
    {
      id: "docinfo",
      label: "Document information",
      category: "Document",
      action: () => setShowDocInfo(true),
    },
    ...(doc?.inLibrary === false
      ? [
          {
            id: "addtolibrary",
            label: "Add to Library",
            category: "Document" as const,
            action: () => {
              void handleAddCurrentToLibrary()
            },
          },
        ]
      : []),
    {
      id: "print",
      label: "Print",
      category: "Document",
      action: () => setShowPrintPreview(true),
    },
    {
      id: "organize-pages",
      label: "Organize Pages",
      category: "Document",
      action: () => setShowOrganizer(true),
    },
    ...(currentDocFormUpdates.length > 0 || totalDetectedFormFields > 0
      ? [
          {
            id: "save-form",
            label: "Save Filled Form Copy",
            category: "Document" as const,
            action: () => {
              setConfirmOverwriteForm(false)
              setShowSaveFormModal(true)
            },
          },
        ]
      : []),
    ...(onToggleSplitView
      ? [
          {
            id: "split-view",
            label: isSplitActive ? "Exit Split View" : "Split View",
            category: "View" as const,
            action: onToggleSplitView,
          },
        ]
      : []),
    {
      id: "history-back",
      label: "History Back",
      category: "Navigation",
      shortcut: "Alt+←",
      action: goHistoryBack,
    },
    {
      id: "history-forward",
      label: "History Forward",
      category: "Navigation",
      shortcut: "Alt+→",
      action: goHistoryForward,
    },
    {
      id: "select",
      label: "Select / Cursor",
      category: "Annotation",
      shortcut: "V",
      action: () => setActiveTool("select"),
    },
    {
      id: "highlight",
      label: "Highlighter",
      category: "Annotation",
      shortcut: "H",
      action: () => setActiveTool("highlight"),
    },
    {
      id: "pen",
      label: "Pen (Draw)",
      category: "Annotation",
      shortcut: "D",
      action: () => setActiveTool("pen"),
    },
    {
      id: "note",
      label: "Sticky Note",
      category: "Annotation",
      shortcut: "N",
      action: () => setActiveTool("note"),
    },
    {
      id: "eraser",
      label: "Eraser",
      category: "Annotation",
      shortcut: "E",
      action: () => setActiveTool("eraser"),
    },
    {
      id: "undo",
      label: "Undo",
      category: "Edit",
      shortcut: `${MOD_LABEL}+Z`,
      action: () => {
        if (doc?.id) undoAnnotations(doc.id)
      },
    },
    {
      id: "redo",
      label: "Redo",
      category: "Edit",
      shortcut: `${MOD_LABEL}+${SHIFT_LABEL}+Z`,
      action: () => {
        if (doc?.id) redoAnnotations(doc.id)
      },
    },
    {
      id: "rotate",
      label: "Rotate clockwise",
      category: "Rotation",
      shortcut: "R",
      action: rotate,
    },
  ]

  const pageNum = paletteQuery.trim() ? parseInt(paletteQuery.trim()) : NaN

  const goToPageCmd =
    !isNaN(pageNum) && pageNum >= 1 && pageNum <= actualNumPages
      ? [
          {
            id: "goto",
            label: `Go to page ${pageNum}`,
            category: "Navigate",
            shortcut: undefined,
            action: () => jumpPage(pageNum),
          },
        ]
      : []

  const filteredCmds = paletteQuery.trim()
    ? [
        ...goToPageCmd,
        ...paletteCommands.filter((c) =>
          c.label.toLowerCase().includes(paletteQuery.toLowerCase()),
        ),
      ]
    : paletteCommands

  const groupedCmds = paletteQuery.trim()
    ? null
    : ([
        "Navigation",
        "View",
        "Document",
        "Annotation",
        "Edit",
        "Rotation",
      ] as const).map((cat) => ({
        cat,
        items: paletteCommands.filter((c) => c.category === cat),
      }))

  // ── Keyboard shortcuts ────────────────────────────────────
  useReaderShortcuts({
    keyboardActive,
    docId: doc?.id,
    tabs,
    activeTabIdx,
    page,
    actualNumPages,
    isProReaderMode,
    showPalette,
    paletteIdx,
    filteredCmds,
    showSearch,
    showThumbs,
    thumbsTab,
    showDocInfo,
    showSignatureModal,
    showSaveFormModal,
    showMore,
    showViewMenu,
    showZoomMenu,
    showAnnotateMenu,
    activeTool,
    textSelection,
    pageInputRef,
    paletteRef,
    bottomReveal: bottom.reveal,
    topReveal: top.reveal,
    topToggleManual: top.toggleManual,
    bottomToggleManual: bottom.toggleManual,
    setProReaderMode,
    toggleProReaderMode,
    toggleFullscreen,
    onTabChange,
    onTabClose,
    setShowPalette,
    setPaletteQuery,
    setPaletteIdx,
    handleOpenAnotherPdf,
    setShowPrintPreview,
    openSearch,
    closeSearch,
    zoomIn,
    zoomOut,
    handleFit,
    setViewMode,
    undoAnnotations,
    redoAnnotations,
    goHistoryBack,
    goHistoryForward,
    nextPage,
    prevPage,
    jumpPage,
    rotate,
    toggleBookmark,
    setShowThumbs,
    setThumbsTab,
    setShowSignatureModal,
    createSelectionAnnotation,
    setActiveTool,
    setShowSaveFormModal,
    setConfirmOverwriteForm,
    setShowDocInfo,
    closeAllMenus,
    clearSelection,
  })

  const sortedBookmarks = useMemo(
    () => [...bookmarks].sort((a, b) => a.page - b.page),
    [bookmarks],
  )

  const canUndo = useAnnotationStore((s) =>
    doc?.id ? (s.undoStack[doc.id]?.length ?? 0) > 0 : false,
  )
  const canRedo = useAnnotationStore((s) =>
    doc?.id ? (s.redoStack[doc.id]?.length ?? 0) > 0 : false,
  )

  // Guard — all hooks are declared above this line, so early return is 100% safe
  if (!tab || !doc) return null

  const twoZoom = zoom
  const panelW = showThumbs ? readerSidebarWidth : 0
  const bookmarkThumbWidth = Math.max(116, Math.floor(readerSidebarWidth - 28))
  const isUnifiedSplitHeader = Boolean(splitToolbarHost && splitViewConfig)

  const isDocInteractive =
    isDocReady && !docLoadError && !passwordRequired && zoom > 0

  const topChrome = (
    <ReaderToolbar
      doc={doc}
      tabs={tabs}
      activeTabIdx={activeTabIdx}
      closingTabId={closingTabId}
      setClosingTabId={setClosingTabId}
      onTabChange={onTabChange}
      onTabClose={onTabClose}
      onTabReorder={onTabReorder}
      onOpenAnotherPdf={handleOpenAnotherPdf}
      isProReaderMode={isProReaderMode}
      hideTabStrip={hideTabStrip}
      isUnifiedSplitHeader={isUnifiedSplitHeader}
      splitViewConfig={splitViewConfig}
      topVisible={top.visible}
      topHoldHover={() => top.hold("hover")}
      topReleaseHover={() => top.release("hover")}
      topSurfaceProps={top.surfaceProps}
      isDocInteractive={isDocInteractive}
      onBackToLibrary={handleBackToLibrary}
      showThumbs={showThumbs}
      onToggleThumbs={() => setShowThumbs((v) => !v)}
      showSearch={showSearch}
      searchRef={searchRef}
      searchQuery={searchQuery}
      searchResults={searchResults}
      onSearchQueryChange={setSearchQuery}
      onOpenSearch={openSearch}
      onCloseSearch={closeSearch}
      onPrevMatch={prevMatch}
      onNextMatch={nextMatch}
      activeTool={activeTool}
      setActiveTool={setActiveTool}
      showAnnotateMenu={showAnnotateMenu}
      onToggleAnnotateMenu={toggleAnnotateMenu}
      toolSettings={toolSettings}
      setToolSettings={setToolSettings}
      showViewMenu={showViewMenu}
      setShowViewMenu={setShowViewMenu}
      onToggleViewMenu={toggleViewMenu}
      viewMode={viewMode}
      onSetViewMode={setViewMode}
      fitMode={fitMode}
      onFit={handleFit}
      pageAppearance={pageAppearance}
      onSetPageAppearance={setPageAppearance}
      zoom={zoom}
      showZoomMenu={showZoomMenu}
      setShowZoomMenu={setShowZoomMenu}
      onToggleZoomMenu={toggleZoomMenu}
      onZoomIn={zoomIn}
      onZoomOut={zoomOut}
      onSetZoom={(z) => setZoom(z)}
      isBookmarked={isBookmarked}
      onToggleBookmark={toggleBookmark}
      totalDetectedFormFields={totalDetectedFormFields}
      formUpdateCount={currentDocFormUpdates.length}
      onOpenSaveFormModal={() => {
        setConfirmOverwriteForm(false)
        setShowSaveFormModal(true)
      }}
      showOrganizer={showOrganizer}
      onOpenOrganizer={() => setShowOrganizer(true)}
      onToggleSplitView={onToggleSplitView}
      isSplitActive={isSplitActive}
      onToggleProReaderMode={toggleProReaderMode}
      showMore={showMore}
      setShowMore={setShowMore}
      onToggleMoreMenu={toggleMoreMenu}
      onAddCurrentToLibrary={handleAddCurrentToLibrary}
      onExportAnnotated={handleExportAnnotated}
      onOpenPrintPreview={() => setShowPrintPreview(true)}
      onOpenDocInfo={() => setShowDocInfo(true)}
      onOpenPalette={() => {
        setShowPalette(true)
        setPaletteQuery("")
      }}
    />
  )

  return (
    <div
      ref={readerRootRef}
      className="flex flex-col bg-muted/60 dark:bg-background h-full relative overflow-hidden select-none"
      onPointerMove={handleReaderPointerMove}
      style={{ touchAction: "pan-x pan-y" }}
    >
      {isUnifiedSplitHeader
        ? splitViewConfig?.isFocusedPane && splitToolbarHost
          ? createPortal(topChrome, splitToolbarHost)
          : null
        : topChrome}

      {/* ── BODY ─────────────────────────────────────────────── */}
      <div
        ref={containerRef}
        className="flex-1 min-w-0 min-h-0 relative overflow-hidden flex"
        style={{ touchAction: "pan-x pan-y" }}
      >
        {docLoadError ? (
          docLoadError === "PASSWORD_PROTECTED" || passwordRequired ? (
            <PasswordPromptOverlay
              docName={doc.name}
              passwordInput={passwordInput}
              setPasswordInput={setPasswordInput}
              showPassword={showPassword}
              setShowPassword={setShowPassword}
              passwordError={passwordError}
              setPasswordError={setPasswordError}
              isUnlocking={isUnlocking}
              isSplitPane={isSplitPane}
              onBackToLibrary={handleBackToLibrary}
              onSubmit={handleUnlockSubmit}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6">
              <div className="text-red-500 [.light_&]:text-red-600 mb-2 font-medium text-sm">
                Failed to load PDF
              </div>
              <div className="text-muted-foreground text-xs max-w-md text-center">
                {docLoadError}
              </div>
            </div>
          )
        ) : !isDocReady || zoom === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6">
            <div className="w-[340px] max-w-[70%] aspect-[595/842] rounded-lg border border-border/50 shadow-sm page-skeleton" />
            <div className="text-muted-foreground text-xs tracking-wide">
              Loading document…
            </div>
          </div>
        ) : (
          <>
            {/* Left panel — Resizable Pages & Bookmarks */}
            <div
              data-reader-sidebar="true"
              className={`absolute left-0 bottom-0 z-20 flex flex-col bg-card/85 backdrop-blur-md border-r border-border/80 shadow-xl overflow-visible ${
                isResizingSidebar
                  ? ""
                  : "transition-[transform,opacity] duration-220 ease-[var(--ease-out)]"
              }`}
              style={{
                top: isProReaderMode && top.visible ? 44 : 0,
                width: readerSidebarWidth,
                opacity: showThumbs ? 1 : 0,
                transform: showThumbs ? "translateX(0)" : "translateX(-100%)",
                pointerEvents: showThumbs ? "auto" : "none",
              }}
            >
              {showThumbs && (
                <div className="w-full h-full flex flex-col shrink-0 overflow-hidden">
                  <div
                    data-sidebar-header="true"
                    className="px-2 py-2 flex items-center gap-1 border-b border-border/75 shrink-0"
                  >
                    <div
                      role="tablist"
                      aria-label="Sidebar panel"
                      className="flex-1 min-w-0 flex items-center bg-secondary/70 p-0.5 rounded-lg border border-border/50"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={thumbsTab === "pages"}
                        onClick={() => setThumbsTab("pages")}
                        className={`flex-auto py-1 px-1.5 text-[11px] text-center whitespace-nowrap rounded-md transition-[background-color,color,box-shadow] duration-150 ease-[var(--ease-micro)] ${
                          thumbsTab === "pages"
                            ? "bg-card text-foreground shadow-xs font-medium"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        Pages
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={thumbsTab === "bookmarks"}
                        onClick={() => setThumbsTab("bookmarks")}
                        className={`flex-auto py-1 px-1.5 text-[11px] text-center whitespace-nowrap rounded-md transition-[background-color,color,box-shadow] duration-150 ease-[var(--ease-micro)] ${
                          thumbsTab === "bookmarks"
                            ? "bg-card text-foreground shadow-xs font-medium"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        Bookmarks
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowThumbs(false)}
                      aria-label="Close sidebar"
                      className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 shrink-0 transition-colors"
                      title="Close sidebar"
                    >
                      <XIcon size={12} />
                    </button>
                  </div>
                  <div
                    key={thumbsTab}
                    className="flex-1 overflow-hidden flex flex-col w-full fade-in"
                  >
                    {thumbsTab === "pages" ? (
                      <ThumbnailSidebar
                        docId={doc.id}
                        numPages={actualNumPages}
                        activePage={page}
                        rotation={rotation}
                        sidebarWidth={readerSidebarWidth}
                        onNavigate={jumpPage}
                      />
                    ) : (
                      <div
                        style={{ scrollbarGutter: "stable" }}
                        className="flex-1 w-full overflow-y-auto overflow-x-hidden overscroll-contain py-2"
                      >
                        {sortedBookmarks.length > 0 ? (
                          <div className="space-y-3">
                            {sortedBookmarks.map((b) => (
                              <div
                                key={b.page}
                                className="w-full flex flex-col items-center relative group"
                              >
                                <PageThumbnail
                                  docId={doc.id}
                                  index={b.page - 1}
                                  active={page === b.page}
                                  rotation={rotation}
                                  maxWidth={bookmarkThumbWidth}
                                  onClick={() => jumpPage(b.page)}
                                />
                                <div
                                  style={{ width: bookmarkThumbWidth }}
                                  className="mx-auto flex items-center justify-between mt-0.5 px-0.5"
                                >
                                  <span className="text-[11px] font-medium text-foreground/90 truncate">
                                    {b.label}
                                  </span>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      set({
                                        bookmarks: bookmarks.filter(
                                          (bm) => bm.page !== b.page,
                                        ),
                                      })
                                    }}
                                    className="text-[11px] text-red-500/80 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="p-4 text-center text-[11px] text-muted-foreground">
                            No bookmarks saved yet
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {showThumbs && (
                <div
                  data-sidebar-resize-handle="true"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize sidebar"
                  aria-valuemin={MIN_READER_SIDEBAR_WIDTH}
                  aria-valuemax={MAX_READER_SIDEBAR_WIDTH}
                  aria-valuenow={readerSidebarWidth}
                  title="Drag to resize · Double-click to reset"
                  onPointerDown={startSidebarResize}
                  onDoubleClick={() =>
                    setReaderSidebarWidth(DEFAULT_READER_SIDEBAR_WIDTH)
                  }
                  className={`absolute top-0 bottom-0 -right-1 w-2 z-30 cursor-col-resize group flex justify-center`}
                >
                  <div
                    className={`w-[2px] h-full transition-colors duration-150 ${
                      isResizingSidebar
                        ? "bg-primary/70"
                        : "bg-transparent group-hover:bg-primary/45"
                    }`}
                  />
                </div>
              )}
            </div>

            {/* ── PDF CANVAS ──────────────────────────────────────── */}
            <div
              ref={canvasContainerRef}
              data-reader-viewport="true"
              className={`flex-1 min-w-0 min-h-0 relative ${
                viewMode.includes("continuous")
                  ? "overflow-hidden"
                  : "overflow-auto"
              }`}
              style={{
                marginLeft: panelW,
                transition: isResizingSidebar
                  ? "none"
                  : "margin-left 220ms var(--ease-out)",
              }}
              onClick={() => {
                closeAllMenus()
              }}
            >
              {viewMode.includes("continuous") ? (
                <div className="absolute inset-0">
                  <ContinuousView
                    numPages={actualNumPages}
                    ref={continuousViewRef}
                    doc={doc}
                    zoom={viewMode === "two-page-continuous" ? twoZoom : zoom}
                    rotation={rotation}
                    page={page}
                    setPage={handleSetPage}
                    PageCardComponent={PageCard}
                    twoPage={viewMode === "two-page-continuous"}
                    activeTool={activeTool}
                    searchMatches={searchMatches}
                    activeMatch={activeMatch}
                    onTextSelection={handleTextSelection}
                    activeSelection={textSelection}
                    fitMode={fitMode}
                    isFullscreen={isProReaderMode || isFullscreen}
                    onNavigateToPage={navigateWithHistory}
                    onNotice={onNotice}
                    formDraftValues={currentDocFormDrafts}
                    onFormFieldChange={handleFormFieldChange}
                    onFormFieldsDetected={handleFormFieldsDetected}
                    onInspectSignatures={handleInspectSignatures}
                  />
                </div>
              ) : (
                <div
                  className="min-w-full min-h-full flex items-center justify-center p-4"
                  style={{
                    width: "max-content",
                    height: "max-content",
                    justifyContent: "safe center",
                    alignItems: "safe center",
                    overflow: "clip",
                  }}
                >
                  {viewMode === "two-page" ? (
                    <div
                      ref={previewWrapperRef}
                      key={`two-${doc.id}`}
                      className="w-fit h-fit shrink-0 flex items-center justify-center p-0"
                    >
                  <div className="flex gap-4">
                    <PageCard
                      docId={doc.id}
                      index={page - 1}
                      zoom={twoZoom}
                      activeTool={activeTool}
                      rotation={rotation}
                      isCurrent={true}
                      onTextSelection={handleTextSelection}
                      activeSelection={
                        textSelection?.page === page ? textSelection : null
                      }
                      searchMatches={searchMatches}
                      activeMatch={activeMatch}
                      onNavigateToPage={navigateWithHistory}
                      onNotice={onNotice}
                      formDraftValues={currentDocFormDrafts}
                      onFormFieldChange={handleFormFieldChange}
                      onFormFieldsDetected={handleFormFieldsDetected}
                      onInspectSignatures={handleInspectSignatures}
                    />
                    {page < actualNumPages ? (
                      <PageCard
                        docId={doc.id}
                        index={page}
                        zoom={twoZoom}
                        activeTool={activeTool}
                        rotation={rotation}
                        isCurrent={false}
                        onTextSelection={handleTextSelection}
                        activeSelection={
                          textSelection?.page === page + 1
                            ? textSelection
                            : null
                        }
                        searchMatches={searchMatches}
                        activeMatch={activeMatch}
                        onNavigateToPage={navigateWithHistory}
                        onNotice={onNotice}
                        formDraftValues={currentDocFormDrafts}
                        onFormFieldChange={handleFormFieldChange}
                        onFormFieldsDetected={handleFormFieldsDetected}
                        onInspectSignatures={handleInspectSignatures}
                      />
                    ) : (
                      <div
                        style={{ width: (520 * twoZoom) / 100 }}
                        className="shrink-0"
                      />
                    )}
                  </div>
                </div>
                  ) : (
                    <div
                      ref={previewWrapperRef}
                      key={`single-${doc.id}`}
                      className="w-fit h-fit shrink-0 flex items-center justify-center p-0"
                    >
                      <div>
                        <PageCard
                          docId={doc.id}
                          index={page - 1}
                          zoom={zoom}
                          rotation={rotation}
                          isCurrent={true}
                          activeTool={activeTool}
                          onTextSelection={handleTextSelection}
                          activeSelection={
                            textSelection?.page === page ? textSelection : null
                          }
                          searchMatches={searchMatches}
                          activeMatch={activeMatch}
                          onNavigateToPage={navigateWithHistory}
                          onNotice={onNotice}
                          formDraftValues={currentDocFormDrafts}
                          onFormFieldChange={handleFormFieldChange}
                          onFormFieldsDetected={handleFormFieldsDetected}
                          onInspectSignatures={handleInspectSignatures}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Anchored Editorial Text Selection Popover */}
            {textSelection && textSelection.text && selectionAnchor && (
              <div
                data-selection-popover="true"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.preventDefault()}
                style={{
                  left: selectionAnchor.x,
                  top: selectionAnchor.y,
                }}
                className={`absolute z-30 flex items-center gap-1 rounded-[10px] border border-border bg-card/95 px-2 py-1.5 shadow-[0_14px_32px_-8px_rgba(0,0,0,0.45)] [.light_&]:shadow-[0_12px_32px_-8px_rgba(15,23,42,0.18)] backdrop-blur-xl select-none ${
                  selectionAnchor.placement === "above"
                    ? "selection-popover-above"
                    : "selection-popover-below"
                }`}
              >
                {/* Directional Pointer Caret */}
                <span
                  aria-hidden="true"
                  style={{
                    left: `calc(50% + ${selectionAnchor.arrowOffset}px)`,
                  }}
                  className={`pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 rotate-45 border-border bg-card/95 ${
                    selectionAnchor.placement === "above"
                      ? "-bottom-[6px] border-b border-r"
                      : "-top-[6px] border-l border-t"
                  }`}
                />

                {textSelection.text.trim().length > 0 && (
                  <>
                    <button
                      onClick={() => {
                        void navigator.clipboard?.writeText(textSelection.text)
                        onNotice?.("Copied to clipboard")
                        clearSelection()
                      }}
                      title="Copy selected text (Ctrl+C)"
                      className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium text-foreground/90 hover:text-foreground hover:bg-muted transition-colors"
                    >
                      <CopyIcon size={12} className="text-muted-foreground" />
                      <span>Copy</span>
                    </button>

                    <div className="mx-0.5 h-3.5 w-px bg-border" />
                  </>
                )}

                <div className="flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted transition-colors">
                  <button
                    onClick={() => createSelectionAnnotation("highlight")}
                    title="Highlight selection"
                    className="flex items-center gap-1.5 px-1 py-0.5 text-[12px] font-medium text-foreground/90 hover:text-foreground transition-colors"
                  >
                    <HighlighterIcon
                      size={12}
                      className="text-muted-foreground"
                    />
                    <span>Highlight</span>
                  </button>
                  <div className="flex items-center gap-1.5 pl-0.5 pr-1">
                    {HIGHLIGHT_PALETTE.map((swatch) => {
                      const isActive =
                        toolSettings.highlightColor.toLowerCase() ===
                        swatch.value.toLowerCase()
                      return (
                        <button
                          key={swatch.value}
                          onClick={() =>
                            createSelectionAnnotation("highlight", swatch.value)
                          }
                          title={`Highlight with ${swatch.label}`}
                          className={`h-3 w-3 rounded-full transition-transform hover:scale-125 ${
                            isActive
                              ? "ring-2 ring-primary ring-offset-1 ring-offset-card scale-110"
                              : "opacity-80 hover:opacity-100"
                          }`}
                          style={{ backgroundColor: swatch.value }}
                        />
                      )
                    })}
                  </div>
                </div>

                <div className="mx-0.5 h-3.5 w-px bg-border" />

                <button
                  onClick={() => createSelectionAnnotation("underline")}
                  title="Underline selection"
                  className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium text-foreground/90 hover:text-foreground hover:bg-muted transition-colors"
                >
                  <span className="underline decoration-blue-500 decoration-2 underline-offset-2 font-semibold">
                    U
                  </span>
                  <span>Underline</span>
                </button>

                <button
                  onClick={() => createSelectionAnnotation("strikethrough")}
                  title="Strikethrough selection"
                  className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium text-foreground/90 hover:text-foreground hover:bg-muted transition-colors"
                >
                  <span className="line-through decoration-rose-500 decoration-2 font-semibold">
                    S
                  </span>
                  <span>Strike</span>
                </button>

                <button
                  onClick={() => createSelectionAnnotation("note")}
                  title="Attach note to selection"
                  className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium text-foreground/90 hover:text-foreground hover:bg-muted transition-colors"
                >
                  <StickyNoteIcon size={12} className="text-muted-foreground" />
                  <span>Note</span>
                </button>

                {isTauriContext() && (
                  <>
                    <div className="mx-0.5 h-3.5 w-px bg-border" />
                    <button
                      onClick={() => void handleReReadSelectionOcr()}
                      disabled={isReReadingOcr}
                      title="Re-read selected region with high-resolution OCR"
                      className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium text-foreground/90 hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                    >
                      <RotateCwIcon
                        size={12}
                        className={`text-muted-foreground ${
                          isReReadingOcr ? "animate-spin" : ""
                        }`}
                      />
                      <span>Re-read OCR</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* ── BOTTOM CONTROL BAR: Undo/Redo | Rotate | Page nav ─── */}
      {isDocInteractive && (
        <ReaderBottomBar
          panelW={panelW}
          bottomVisible={bottom.visible}
          bottomSurfaceProps={bottom.surfaceProps}
          docId={doc.id}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undoAnnotations}
          onRedo={redoAnnotations}
          rotation={rotation}
          onRotate={rotate}
          viewMode={viewMode}
          page={page}
          actualNumPages={actualNumPages}
          pageInput={pageInput}
          pageInputRef={pageInputRef}
          onPageInputChange={setPageInput}
          onJumpPage={jumpPage}
          onPrevPage={prevPage}
          onNextPage={nextPage}
          zoom={zoom}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
        />
      )}

      {/* ── DOCUMENT INFO MODAL ──────────────────────────────── */}
      {showSignatureModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[3px] px-4 backdrop-fade"
          onClick={() => setShowSignatureModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Digital Signatures"
            className="w-full max-w-md h-[460px] max-h-[82vh] rounded-xl border border-border bg-card shadow-2xl overflow-hidden modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <Suspense fallback={null}>
              <InspectorDrawer
                docId={doc.id}
                currentPage={page}
                onJumpToPage={(p) => {
                  setShowSignatureModal(false)
                  navigateWithHistory(p)
                }}
                initialTab="signatures"
                signaturesOnly={true}
                onClose={() => setShowSignatureModal(false)}
              />
            </Suspense>
          </div>
        </div>
      )}

      {showPrintPreview && (
        <Suspense fallback={null}>
          <PrintPreview
            docId={doc.id}
            docName={doc.name}
            pageCount={Math.max(1, actualNumPages)}
            currentPage={page}
            renderPreview={renderPrintPreview}
            onClose={() => setShowPrintPreview(false)}
            onPrint={handlePrint}
          />
        </Suspense>
      )}

      {showOrganizer && (
        <Suspense fallback={null}>
          <PageOrganizerModal
            doc={doc}
            numPages={Math.max(1, actualNumPages)}
            currentRotation={rotation}
            onClose={() => setShowOrganizer(false)}
            onNotice={onNotice}
            onOpenOutputDoc={async (path) => {
              await openOutputFileInReader(path)
            }}
            onReplacedCurrentDoc={async (newNumPages, mapping) => {
              await db.remapAnnotationsAfterOrganize(doc.id, mapping)
              await loadAnnotations(doc.id)
              setActualNumPages(newNumPages)
              if (page > newNumPages) {
                handleNavigation(Math.max(1, newNumPages))
              }
              setReloadSeq((s) => s + 1)
            }}
          />
        </Suspense>
      )}

      {showSaveFormModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[3px] px-4 backdrop-fade"
          onClick={() => {
            setShowSaveFormModal(false)
            setConfirmOverwriteForm(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Save PDF Form"
            className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <FormFieldIcon size={15} className="text-primary" />
                <h2 className="text-sm font-semibold text-foreground">
                  Save Filled Form
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowSaveFormModal(false)
                  setConfirmOverwriteForm(false)
                }}
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <XIcon size={13} />
              </button>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed mb-4">
              {currentDocFormUpdates.length > 0
                ? `${currentDocFormUpdates.length} edited form field${currentDocFormUpdates.length === 1 ? "" : "s"} queued. Choose how to save this document cleanly without risking data loss.`
                : "No unsaved field edits yet. You can still export a copy or flatten existing form values into static page content."}
            </p>
            <div className="space-y-2">
              <button
                type="button"
                disabled={isSavingForm}
                onClick={() => void handleSaveForm("copy")}
                className="w-full flex items-center justify-between rounded-lg border border-primary/35 bg-primary/10 px-3.5 py-2.5 text-left hover:bg-primary/15 disabled:opacity-50 transition-colors"
              >
                <div>
                  <div className="text-xs font-semibold text-foreground">
                    Save Filled Copy… (Recommended)
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Writes an editable new PDF copy, keeping the original untouched
                  </div>
                </div>
                <CheckIcon size={14} className="text-primary shrink-0" />
              </button>
              <button
                type="button"
                disabled={isSavingForm}
                onClick={() => void handleSaveForm("flattened")}
                className="w-full flex items-center justify-between rounded-lg border border-border bg-[var(--surface-subtle)] px-3.5 py-2.5 text-left hover:bg-muted/70 disabled:opacity-50 transition-colors"
              >
                <div>
                  <div className="text-xs font-medium text-foreground">
                    Save Flattened Copy…
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Bakes field appearances permanently into the PDF pages
                  </div>
                </div>
              </button>
              <div className="pt-2 border-t border-border/70">
                {!confirmOverwriteForm ? (
                  <button
                    type="button"
                    disabled={isSavingForm}
                    onClick={() => setConfirmOverwriteForm(true)}
                    className="w-full rounded-lg border border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:border-red-500/40 hover:text-red-500 [.light_&]:hover:text-red-600 transition-colors"
                  >
                    Overwrite Original File…
                  </button>
                ) : (
                  <div className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 space-y-2">
                    <p className="text-[11px] font-medium text-red-500 [.light_&]:text-red-600">
                      This will atomically replace the original file on disk. Are you sure?
                    </p>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmOverwriteForm(false)}
                        className="rounded-md border border-border bg-card px-2.5 py-1 text-[11px] text-foreground hover:bg-muted"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isSavingForm}
                        onClick={() => void handleSaveForm("overwrite")}
                        className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {isSavingForm ? "Overwriting…" : "Confirm Overwrite"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showDocInfo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[3px] px-4 backdrop-fade"
          onClick={() => setShowDocInfo(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-foreground">
                Document Information
              </h2>
              <button
                onClick={() => setShowDocInfo(false)}
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <XIcon size={13} />
              </button>
            </div>
            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-4 border-b border-border/50 pb-2">
                <dt className="text-muted-foreground">File name</dt>
                <dd className="font-medium text-foreground truncate max-w-[240px]">
                  {doc.name}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-border/50 pb-2">
                <dt className="text-muted-foreground">Pages</dt>
                <dd className="font-mono text-foreground">{actualNumPages}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-border/50 pb-2">
                <dt className="text-muted-foreground">Size</dt>
                <dd className="font-mono text-foreground">
                  {formatFileSize(doc.size)}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-border/50 pb-2">
                <dt className="text-muted-foreground">Collection</dt>
                <dd className="text-foreground">{doc.folder || "Unfiled"}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-border/50 pb-2">
                <dt className="text-muted-foreground">Last opened</dt>
                <dd className="text-foreground">
                  {formatLastOpened(doc.lastOpened)}
                </dd>
              </div>
              <div className="flex flex-col gap-1 pt-1">
                <dt className="text-muted-foreground">Path</dt>
                <dd className="font-mono text-[11px] text-muted-foreground break-all bg-muted/60 rounded px-2 py-1.5">
                  {doc.path || doc.id}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      )}

      {/* ── COMMAND PALETTE ──────────────────────────────────── */}
      {showPalette && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-black/40 backdrop-blur-[3px] backdrop-fade"
          onClick={() => setShowPalette(false)}
        >
          <div
            className="w-[500px] max-w-[92vw] bg-card border border-border rounded-xl shadow-2xl overflow-hidden modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
              <SearchIcon
                size={14}
                className="text-muted-foreground shrink-0"
              />
              <input
                ref={paletteRef}
                value={paletteQuery}
                onChange={(e) => {
                  setPaletteQuery(e.target.value)
                  setPaletteIdx(0)
                }}
                placeholder="Search commands or enter a page number…"
                className="flex-1 text-[13px] bg-transparent text-foreground placeholder:text-muted-foreground outline-none focus:outline-none focus-visible:outline-none"
              />
              <kbd className="text-[11px] text-muted-foreground bg-muted border border-border rounded px-1.5 py-0.5">
                Esc
              </kbd>
            </div>
            <div className="max-h-[360px] overflow-y-auto overscroll-contain py-1.5">
              {paletteQuery.trim() ? (
                filteredCmds.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground text-center py-6">
                    No results for "{paletteQuery}"
                  </p>
                ) : (
                  filteredCmds.map((cmd, i) => (
                    <PaletteRow
                      key={cmd.id}
                      cmd={cmd}
                      active={i === paletteIdx}
                      onHover={() => setPaletteIdx(i)}
                      onSelect={() => {
                        cmd.action()
                        setShowPalette(false)
                      }}
                    />
                  ))
                )
              ) : (
                groupedCmds &&
                groupedCmds.map(({ cat, items }) => (
                  <div key={cat}>
                    <p className="text-[11px] font-medium text-muted-foreground/75 uppercase tracking-[0.07em] px-4 pt-3 pb-1.5">
                      {cat}
                    </p>
                    {items.map((cmd) => {
                      const globalIdx = paletteCommands.indexOf(cmd)
                    
  return (
                        <PaletteRow
                          key={cmd.id}
                          cmd={cmd}
                          active={globalIdx === paletteIdx}
                          onHover={() => setPaletteIdx(globalIdx)}
                          onSelect={() => {
                            cmd.action()
                            setShowPalette(false)
                          }}
                        />
                      )
                    })}
                  </div>
                ))
              )}
            </div>
            <div className="px-4 py-2 border-t border-border flex items-center gap-3 text-[11px] text-muted-foreground">
              <span>
                <kbd className="bg-muted border border-border rounded px-1 py-0.5 font-mono">
                  ↑↓
                </kbd>{" "}
                navigate
              </span>
              <span>
                <kbd className="bg-muted border border-border rounded px-1 py-0.5 font-mono">
                  ↵
                </kbd>{" "}
                select
              </span>
              <span>
                <kbd className="bg-muted border border-border rounded px-1 py-0.5 font-mono">
                  Esc
                </kbd>{" "}
                close
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Floating live pinch/zoom HUD pill */}
      <div
        ref={pinchHudRef}
        aria-hidden="true"
        className={`pointer-events-none ${isSplitPane ? "absolute" : "fixed"} left-1/2 top-24 z-50 -translate-x-1/2 rounded-full border border-border bg-card/90 px-3.5 py-1 text-xs font-semibold tabular-nums text-foreground shadow-xl backdrop-blur-md transition-[opacity,transform] duration-150 ease-[var(--ease-out)] opacity-0 scale-95`}
      />

      {/* Resume toast */}
      {resumeToast && (
        <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 bg-card/95 backdrop-blur-md border border-border rounded-xl px-3.5 py-2 shadow-xl toast-slide-up">
          <span className="text-[11px] text-muted-foreground">
            {resumeToast}
          </span>
          <button
            onClick={onResumeToastDismiss}
            className="text-muted-foreground hover:text-foreground"
          >
            <XIcon size={11} />
          </button>
        </div>
      )}
    </div>
  )
}

// ── PaletteRow ────────────────────────────────────────────────

function PaletteRow({
  cmd,
  active,
  onHover,
  onSelect,
}: {
  cmd: { label: string; shortcut?: string }
  active: boolean
  onHover: () => void
  onSelect: () => void
}) {

  return (
    <button
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`flex items-center justify-between w-full px-4 py-2 text-left transition-colors ${
        active ? "bg-primary/8 text-primary" : "text-foreground hover:bg-muted"
      }`}
    >
      <span className="text-[12px] font-medium">{cmd.label}</span>
      {cmd.shortcut && (
        <kbd
          className={`text-[11px] px-1.5 py-0.5 rounded border font-mono ${
            active
              ? "bg-primary/10 border-primary/20 text-primary"
              : "bg-muted border-border text-muted-foreground"
          }`}
        >
          {cmd.shortcut}
        </kbd>
      )}
    </button>
  )
}
