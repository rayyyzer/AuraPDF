import { useState, useEffect, useCallback, useRef, lazy, Suspense } from "react"
import type {
  View,
  Doc,
  TabState,
  ViewMode,
} from "./types"
import { applyTheme } from "./theme"

import {
  HomeIcon,
  FileTextIcon,
  StarIcon,
  FolderIcon,
  SettingsIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  SearchIcon,
  SwapHorizontalIcon,
  TrashIcon,
  XIcon,
} from "./icons"
import Dashboard from "./components/library/Dashboard"
import Library from "./components/library/Library"
import PdfReader from "./components/reader/PdfReader"
import SearchView from "./components/library/SearchView"
import FolderDialog from "./components/library/FolderDialog"

const Settings = lazy(() => import("./components/settings/Settings"))
import AuraLogo from "./components/AuraLogo"
import { isTauriContext } from "./services/tauri"
import { useLaunchHandler } from "./hooks/useLaunchHandler"
import { NativePdfEngine } from "./services/pdf/engine"
import { db, normalizeDocumentPath } from "./services/db"
import {
  cancelPendingReaderStateForDoc,
  cancelPendingSessionSave,
  flushAllPendingWorkspaceWrites,
  flushReaderStateForDoc,
  queueReaderStateSave,
  queueSessionSave,
} from "./services/db/readerStateSync"
import { useAppStore } from "./stores/useAppStore"
import { useShallow } from "zustand/react/shallow"

// ── Nav ───────────────────────────────────────────────────────
type NavItem = {
  id: string
  label: string
  icon: React.ComponentType<{
    size?: number
    className?: string
    strokeWidth?: number
    fill?: string
    fillOpacity?: number
  }>
  view: View
}

const NAV_PRIMARY: NavItem[] = [
  { id: "home", label: "Home", icon: HomeIcon, view: "dashboard" },
  { id: "library", label: "Library", icon: FileTextIcon, view: "library" },
]
const NAV_SECONDARY: NavItem[] = [
  { id: "favorites", label: "Favorites", icon: StarIcon, view: "library" },
  { id: "folders", label: "Folders", icon: FolderIcon, view: "library" },
]
const ALL_FOLDERS = "__folders__"

function remapIndexAfterReorder(
  index: number,
  fromIdx: number,
  toIdx: number,
): number {
  if (fromIdx === toIdx) return index
  if (index === fromIdx) return toIdx
  if (fromIdx < toIdx && index > fromIdx && index <= toIdx) return index - 1
  if (fromIdx > toIdx && index >= toIdx && index < fromIdx) return index + 1
  return index
}

export default function App() {
  const {
    view,
    setView,
    collapsed,
    setCollapsed,
    themeMode,
    setThemeMode,
    colorTheme,
    setColorTheme,
    amoled,
    setAmoled,
    reopenLastSession,
    setReopenLastSession,
    confirmBeforeDeleting,
    reduceMotion,
    resumeToast,
    setResumeToast,
    documents,
    folders,
    loadDocuments,
    saveDocuments,
    createFolder,
    setDocumentsFolder,
    setDocumentsFavorite,
    deleteDocumentFromStore,
  } = useAppStore(
    useShallow((state) => ({
      view: state.view,
      setView: state.setView,
      collapsed: state.collapsed,
      setCollapsed: state.setCollapsed,
      themeMode: state.themeMode,
      setThemeMode: state.setThemeMode,
      colorTheme: state.colorTheme,
      setColorTheme: state.setColorTheme,
      amoled: state.amoled,
      setAmoled: state.setAmoled,
      reopenLastSession: state.reopenLastSession,
      setReopenLastSession: state.setReopenLastSession,
      confirmBeforeDeleting: state.confirmBeforeDeleting,
      reduceMotion: state.reduceMotion,
      resumeToast: state.resumeToast,
      setResumeToast: state.setResumeToast,
      documents: state.documents,
      folders: state.folders,
      loadDocuments: state.loadDocuments,
      saveDocuments: state.saveDocuments,
      createFolder: state.createFolder,
      setDocumentsFolder: state.setDocumentsFolder,
      setDocumentsFavorite: state.setDocumentsFavorite,
      deleteDocumentFromStore: state.deleteDocument,
    })),
  )

  const [libraryFilter, setLibraryFilter] =
    useState<"all" | "recent" | "favorites" | string>("all")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [folderDialog, setFolderDialog] = useState<{
    assignSelected: boolean
  } | null>(null)
  const [folderMenuOpen, setFolderMenuOpen] = useState(false)
  const folderMenuRef = useRef<HTMLDivElement>(null)

  // Tab state
  const [tabs, setTabs] = useState<TabState[]>([])
  const [activeTabIdx, setActiveTabIdx] = useState(0)

  // Split View state (Phase 4)
  const [isSplitView, setIsSplitView] = useState(false)
  const [splitTabIdx, setSplitTabIdx] = useState(0)
  const [splitRatio, setSplitRatio] = useState(0.5)
  const [syncSplitScroll, setSyncSplitScroll] = useState(false)
  const [focusedSplitPane, setFocusedSplitPane] = useState<"left" | "right">(
    "left",
  )
  const [splitFocusMode, setSplitFocusMode] = useState(false)
  const [splitToolbarHostEl, setSplitToolbarHostEl] =
    useState<HTMLDivElement | null>(null)
  const [splitShadowTab, setSplitShadowTab] = useState<TabState | null>(null)
  const [leftSyncSignal, setLeftSyncSignal] = useState<{
    page: number
    seq: number
  } | null>(null)
  const [rightSyncSignal, setRightSyncSignal] = useState<{
    page: number
    seq: number
  } | null>(null)
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const splitSyncSeqRef = useRef(0)

  // Always-fresh refs so async file dialogs route reliably without impure state updaters
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeTabIdxRef = useRef(activeTabIdx)
  activeTabIdxRef.current = activeTabIdx
  const splitTabIdxRef = useRef(splitTabIdx)
  splitTabIdxRef.current = splitTabIdx
  const isSplitViewRef = useRef(isSplitView)
  isSplitViewRef.current = isSplitView
  const focusedSplitPaneRef = useRef(focusedSplitPane)
  focusedSplitPaneRef.current = focusedSplitPane

  // App notice timer state
  const [appNotice, setAppNotice] = useState<{
    message: string
    isError?: boolean
  } | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showNotice = useCallback((message: string, isError = false) => {
    setAppNotice({ message, isError })
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => {
      setAppNotice(null)
    }, 4200)
  }, [])

  const hasAppliedThemeRef = useRef(false)
  const wasAutoCollapsedRef = useRef(false)

  const handleManualToggleCollapsed = useCallback(
    (next: boolean) => {
      wasAutoCollapsedRef.current = false
      setCollapsed(next)
    },
    [setCollapsed],
  )

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 879px)")
    if (mq.matches && !useAppStore.getState().collapsed) {
      wasAutoCollapsedRef.current = true
      setCollapsed(true)
    }
    const handleChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        if (!useAppStore.getState().collapsed) {
          wasAutoCollapsedRef.current = true
          setCollapsed(true)
        }
      } else if (wasAutoCollapsedRef.current) {
        wasAutoCollapsedRef.current = false
        setCollapsed(false)
      }
    }
    mq.addEventListener("change", handleChange)
    return () => mq.removeEventListener("change", handleChange)
  }, [setCollapsed])

  useEffect(() => {
    const animate = hasAppliedThemeRef.current
    hasAppliedThemeRef.current = true
    applyTheme(themeMode, colorTheme, amoled, { animate })
    if (themeMode === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)")
      const handler = () => applyTheme("system", colorTheme, amoled)
      mq.addEventListener("change", handler)
      return () => mq.removeEventListener("change", handler)
    }
  }, [themeMode, colorTheme, amoled])

  useEffect(() => {
    if (reduceMotion) {
      document.documentElement.setAttribute("data-reduce-motion", "true")
    } else {
      document.documentElement.removeAttribute("data-reduce-motion")
    }
  }, [reduceMotion])

  function recordDocumentAccess(doc: Doc) {
    const updatedDoc = { ...doc, lastOpened: new Date().toISOString() }
    useAppStore
      .getState()
      .saveDocument(updatedDoc)
      .catch((e) => console.warn(e))
  }

  const openDocsInTabs = useCallback(
    async (docsToOpen: Doc[], targetPane?: "left" | "right") => {
      if (docsToOpen.length === 0) return

      const preparedTabs: { doc: Doc; state: Omit<TabState, "doc"> }[] = []
      for (const doc of docsToOpen) {
        recordDocumentAccess(doc)
        let saved = null
        try {
          saved = await db.getReaderState(doc.id)
        } catch (e) {
          console.warn("Failed to load reader state from db", e)
        }
        const page = saved?.page ?? 1
        if (docsToOpen.length === 1 && saved && page > 1) {
          setResumeToast(`Resumed from page ${page}`)
        }
        preparedTabs.push({
          doc,
          state: {
            page,
            zoom: saved?.zoom ?? 100,
            rotation: saved?.rotation ?? 0,
            viewMode: (saved?.viewMode as ViewMode) ?? "single",
            bookmarks: saved?.bookmarks ?? [],
          },
        })
      }

      const next = [...tabsRef.current]
      let targetIdx = 0
      for (const item of preparedTabs) {
        const targetIdLower = normalizeDocumentPath(item.doc.id).toLowerCase()
        const existingIdx = next.findIndex(
          (t) => normalizeDocumentPath(t.doc.id).toLowerCase() === targetIdLower,
        )
        if (existingIdx >= 0) {
          next[existingIdx] = {
            ...next[existingIdx],
            doc: { ...next[existingIdx].doc, ...item.doc },
          }
          targetIdx = existingIdx
        } else {
          next.push({ doc: item.doc, ...item.state })
          targetIdx = next.length - 1
        }
      }

      setTabs(next)
      tabsRef.current = next

      const openInRightPane =
        isSplitViewRef.current &&
        (targetPane === "right" ||
          (targetPane !== "left" && focusedSplitPaneRef.current === "right"))

      if (openInRightPane) {
        const preservedLeftIdx = Math.min(
          activeTabIdxRef.current,
          Math.max(0, next.length - 1),
        )
        setActiveTabIdx(preservedLeftIdx)
        setSplitTabIdx(targetIdx)
        setSplitShadowTab(
          targetIdx === preservedLeftIdx && next[targetIdx]
            ? { ...next[targetIdx] }
            : null,
        )
        setFocusedSplitPane("right")
      } else {
        setActiveTabIdx(targetIdx)
        if (isSplitViewRef.current && targetIdx === splitTabIdxRef.current) {
          setSplitShadowTab(next[targetIdx] ? { ...next[targetIdx] } : null)
        }
      }

      setView("reader")
    },
    [setResumeToast, setView],
  )

  const openDoc = useCallback(
    async (doc: Doc) => {
      await openDocsInTabs([doc])
    },
    [openDocsInTabs],
  )

  const {
    startupReady,
    isDraggingOver,
    setIsDraggingOver,
    handleNativeOpenFileDialog,
    handleHtmlDrop,
  } = useLaunchHandler({
    reopenLastSession,
    loadDocuments,
    saveDocuments,
    openDocsInTabs,
    setTabs,
    setActiveTabIdx,
    setView,
    isSplitViewRef,
    focusedSplitPaneRef,
    showNotice,
  })

  // Keep open tab `doc` metadata in sync when `documents` updates (e.g., when user clicks "Add to Library" or "Favorite")
  useEffect(() => {
    if (tabs.length === 0 || documents.length === 0) return
    setTabs((prev) =>
      prev.map((tab) => {
        const key = normalizeDocumentPath(tab.doc.id).toLowerCase()
        const updated = documents.find(
          (d) => normalizeDocumentPath(d.id).toLowerCase() === key,
        )
        return updated ? { ...tab, doc: updated } : tab
      }),
    )
  }, [documents])

  const viewRef = useRef<View>(view)
  viewRef.current = view

  // Global keyboard shortcuts: `Ctrl + O` (Open PDF anywhere), `Ctrl + K` (Search outside reader), and `F11` / `Alt + Enter` (Fullscreen)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "k" &&
        viewRef.current !== "reader"
      ) {
        e.preventDefault()
        e.stopPropagation()
        setView("search")
        setTimeout(() => {
          document
            .querySelector<HTMLInputElement>('main input[placeholder*="Search"]')
            ?.focus()
        }, 40)
        return
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "o"
      ) {
        e.preventDefault()
        e.stopPropagation()
        void handleNativeOpenFileDialog()
        return
      }
      if (e.key === "F11" || (e.key === "Enter" && e.altKey)) {
        e.preventDefault()
        e.stopPropagation()
        if (isTauriContext()) {
          import("@tauri-apps/api/window")
            .then(async ({ getCurrentWindow }) => {
              const win = getCurrentWindow()
              const isFs = await win.isFullscreen()
              const next = !isFs
              await win.setFullscreen(next)
              window.dispatchEvent(
                new CustomEvent("aura:fullscreen-change", { detail: next }),
              )
            })
            .catch((err) => {
              console.warn("[App] F11 fullscreen toggle failed:", err)
            })
        } else {
          if (!document.fullscreenElement) {
            void document.documentElement
              .requestFullscreen()
              .then(() => {
                window.dispatchEvent(
                  new CustomEvent("aura:fullscreen-change", { detail: true }),
                )
              })
              .catch(() => {})
          } else {
            void document
              .exitFullscreen()
              .then(() => {
                window.dispatchEvent(
                  new CustomEvent("aura:fullscreen-change", { detail: false }),
                )
              })
              .catch(() => {})
          }
        }
        return
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [handleNativeOpenFileDialog])

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }
  const selectIds = useCallback(
    (ids: string[], mode: "add" | "replace" = "add") => {
      setSelectedIds((current) => {
        const next = mode === "replace" ? new Set<string>() : new Set(current)
        for (const id of ids) next.add(id)
        return next
      })
    },
    [],
  )
  function clearSelection() {
    setSelectedIds(new Set())
    setFolderMenuOpen(false)
  }

  // Close Move popover when clicking outside its container.
  useEffect(() => {
    if (!folderMenuOpen) return
    function onPointerDown(e: PointerEvent) {
      if (
        folderMenuRef.current &&
        !folderMenuRef.current.contains(e.target as Node)
      ) {
        setFolderMenuOpen(false)
      }
    }
    document.addEventListener("pointerdown", onPointerDown)
    return () => document.removeEventListener("pointerdown", onPointerDown)
  }, [folderMenuOpen])

  // Escape closes Move popover first, otherwise clears the multi-selection.
  useEffect(() => {
    if (view === "reader" || selectedIds.size === 0 || folderDialog) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      e.preventDefault()
      if (folderMenuOpen) {
        setFolderMenuOpen(false)
      } else {
        setSelectedIds(new Set())
        setFolderMenuOpen(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [view, selectedIds.size, folderDialog, folderMenuOpen])

  async function deleteDocument(id: string) {
    if (confirmBeforeDeleting) {
      const targetDoc = documents.find((d) => d.id === id)
      const label = targetDoc ? `"${targetDoc.name}"` : "this document"
      if (!window.confirm(`Remove ${label} from your library?`)) return
    }
    await deleteDocumentFromStore(id)
    cancelPendingReaderStateForDoc(id)
    const deletedTabIndexes = tabs
      .map((tab, index) => (tab.doc.id === id ? index : -1))
      .filter((index) => index >= 0)
    if (deletedTabIndexes.length === 0) return
    const nextTabs = tabs.filter((tab) => tab.doc.id !== id)
    const nextActive = Math.min(
      Math.max(
        0,
        activeTabIdx -
          deletedTabIndexes.filter((index) => index < activeTabIdx).length,
      ),
      Math.max(0, nextTabs.length - 1),
    )
    setTabs(nextTabs)
    setActiveTabIdx(nextActive)
    if (nextTabs.length === 0) {
      setIsSplitView(false)
      setSplitShadowTab(null)
      setSplitFocusMode(false)
      setSplitTabIdx(0)
    } else if (isSplitView) {
      const deletedSplit = deletedTabIndexes.includes(splitTabIdx)
      const nextRight = Math.min(
        Math.max(
          0,
          splitTabIdx -
            deletedTabIndexes.filter((index) => index < splitTabIdx).length,
        ),
        nextTabs.length - 1,
      )
      setSplitTabIdx(nextRight)
      if (deletedSplit || nextRight === nextActive) {
        setIsSplitView(false)
        setSplitShadowTab(null)
        setSplitFocusMode(false)
      }
    }
    await NativePdfEngine.closeDocument(id).catch((e) =>
      console.warn("Failed to close deleted PDF", e),
    )
    cancelPendingSessionSave()
    try {
      await db.saveSession(
        nextTabs.length ? nextActive : 0,
        nextTabs.map((tab) => ({ doc_id: tab.doc.id })),
      )
    } catch (e) {
      console.warn("Failed to save session after deleting document", e)
    }
    if (nextTabs.length === 0) setView("library")
  }

  async function deleteDocumentsBatch(ids: string[]) {
    if (ids.length === 0) return
    if (confirmBeforeDeleting) {
      const label =
        ids.length === 1
          ? (() => {
              const targetDoc = documents.find((d) => d.id === ids[0])
              return targetDoc ? `"${targetDoc.name}"` : "this document"
            })()
          : `${ids.length} documents`
      if (!window.confirm(`Remove ${label} from your library?`)) return
    }
    const idSet = new Set(ids)
    for (const id of ids) {
      await deleteDocumentFromStore(id)
      cancelPendingReaderStateForDoc(id)
    }
    clearSelection()
    const deletedTabIndexes = tabs
      .map((tab, index) => (idSet.has(tab.doc.id) ? index : -1))
      .filter((index) => index >= 0)
    if (deletedTabIndexes.length === 0) return
    const nextTabs = tabs.filter((tab) => !idSet.has(tab.doc.id))
    const nextActive = Math.min(
      Math.max(
        0,
        activeTabIdx -
          deletedTabIndexes.filter((index) => index < activeTabIdx).length,
      ),
      Math.max(0, nextTabs.length - 1),
    )
    setTabs(nextTabs)
    setActiveTabIdx(nextActive)
    if (nextTabs.length === 0) {
      setIsSplitView(false)
      setSplitShadowTab(null)
      setSplitFocusMode(false)
      setSplitTabIdx(0)
    } else if (isSplitView) {
      const deletedSplit = deletedTabIndexes.includes(splitTabIdx)
      const nextRight = Math.min(
        Math.max(
          0,
          splitTabIdx -
            deletedTabIndexes.filter((index) => index < splitTabIdx).length,
        ),
        nextTabs.length - 1,
      )
      setSplitTabIdx(nextRight)
      if (deletedSplit || nextRight === nextActive) {
        setIsSplitView(false)
        setSplitShadowTab(null)
        setSplitFocusMode(false)
      }
    }
    await Promise.all(
      ids.map((id) =>
        NativePdfEngine.closeDocument(id).catch((e) =>
          console.warn("Failed to close deleted PDF", e),
        ),
      ),
    )
    cancelPendingSessionSave()
    try {
      await db.saveSession(
        nextTabs.length ? nextActive : 0,
        nextTabs.map((tab) => ({ doc_id: tab.doc.id })),
      )
    } catch (e) {
      console.warn("Failed to save session after batch delete", e)
    }
    if (nextTabs.length === 0) setView("library")
  }

  async function createFolderFromDialog(name: string, assignSelected: boolean) {
    const id = crypto.randomUUID()
    await createFolder(id, name)
    if (assignSelected && selectedIds.size > 0) {
      await setDocumentsFolder([...selectedIds], id)
      clearSelection()
    }
    setFolderDialog(null)
  }

  // Save session when tabs change (after startup initialization completes)
  useEffect(() => {
    if (!startupReady) return
    queueSessionSave(
      activeTabIdx,
      tabs.map((t) => ({ doc_id: t.doc.id })),
    )
  }, [tabs, activeTabIdx, startupReady])

  // Flush debounced reader state and session writes immediately before close or backgrounding
  useEffect(() => {
    const onBeforeUnload = () => {
      void flushAllPendingWorkspaceWrites()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void flushAllPendingWorkspaceWrites()
      }
    }

    window.addEventListener("beforeunload", onBeforeUnload)
    document.addEventListener("visibilitychange", onVisibilityChange)

    let unlistenClose: (() => void) | undefined
    let disposed = false

    if (isTauriContext()) {
      import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          const unlisten = await getCurrentWindow().onCloseRequested(async () => {
            await Promise.race([
              flushAllPendingWorkspaceWrites().catch(() => undefined),
              new Promise<void>((resolve) => setTimeout(resolve, 1500)),
            ])
          })
          if (disposed) {
            unlisten()
          } else {
            unlistenClose = unlisten
          }
        })
        .catch((err) => {
          console.warn("[App] Failed to attach close-flush handler:", err)
        })
    }

    return () => {
      disposed = true
      window.removeEventListener("beforeunload", onBeforeUnload)
      document.removeEventListener("visibilitychange", onVisibilityChange)
      unlistenClose?.()
    }
  }, [])

  function closeTab(idx: number) {
    const closedDoc = tabs[idx]?.doc
    const next = tabs.filter((_, i) => i !== idx)
    if (closedDoc) {
      void flushReaderStateForDoc(closedDoc.id)
      if (!next.some((tab) => tab.doc.id === closedDoc.id)) {
        NativePdfEngine.closeDocument(closedDoc.id).catch((e) =>
          console.warn("Failed to close PDF", e),
        )
      }
      if (
        closedDoc.path?.startsWith("blob:") &&
        !next.some((tab) => tab.doc.path === closedDoc.path)
      ) {
        URL.revokeObjectURL(closedDoc.path)
      }
    }
    if (next.length === 0) {
      setView("dashboard")
      setTabs([])
      setIsSplitView(false)
      setSplitFocusMode(false)
      setSplitShadowTab(null)
      db.saveSession(0, []).catch((e) =>
        console.warn("Failed to clear session", e),
      )
      return
    }
    const newActive =
      idx <= activeTabIdx ? Math.max(0, activeTabIdx - 1) : activeTabIdx
    setTabs(next)
    setActiveTabIdx(newActive)
    let nextRight = splitTabIdx
    if (splitTabIdx >= next.length) {
      nextRight = next.length - 1
      setSplitTabIdx(nextRight)
    } else if (idx < splitTabIdx) {
      nextRight = Math.max(0, splitTabIdx - 1)
      setSplitTabIdx(nextRight)
    }
    if (nextRight === newActive && next[nextRight]) {
      setSplitShadowTab((prev) => prev ?? { ...next[nextRight] })
    } else {
      setSplitShadowTab(null)
    }
  }

  const reorderTab = useCallback((fromIdx: number, toIdx: number) => {
    const currentTabs = tabsRef.current
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= currentTabs.length ||
      toIdx >= currentTabs.length
    ) {
      return
    }
    const nextTabs = [...currentTabs]
    const [moved] = nextTabs.splice(fromIdx, 1)
    nextTabs.splice(toIdx, 0, moved)

    const nextActive = remapIndexAfterReorder(
      activeTabIdxRef.current,
      fromIdx,
      toIdx,
    )
    const nextSplit = remapIndexAfterReorder(
      splitTabIdxRef.current,
      fromIdx,
      toIdx,
    )

    setTabs(nextTabs)
    setActiveTabIdx(nextActive)
    setSplitTabIdx(nextSplit)
    void db
      .saveSession(
        nextActive,
        nextTabs.map((t) => ({ doc_id: t.doc.id })),
      )
      .catch((e) => console.warn("Failed to save reordered session", e))
  }, [])

  function updateTab(idx: number, update: Partial<TabState>) {
    setTabs((prev) =>
      prev.map((t, i) => {
        if (i !== idx) return t
        const next = { ...t, ...update }

        queueReaderStateSave(t.doc.id, {
          page: next.page,
          zoom: next.zoom,
          rotation: next.rotation,
          viewMode: next.viewMode,
          bookmarks: next.bookmarks,
        })

        return next
      }),
    )
  }

  const toggleSplitView = useCallback(() => {
    if (isSplitView) {
      setIsSplitView(false)
      setSplitShadowTab(null)
      setSplitFocusMode(false)
      setFocusedSplitPane("left")
      return
    }
    if (tabs.length === 0) return
    const defaultRightIdx =
      tabs.length > 1 ? (activeTabIdx + 1) % tabs.length : activeTabIdx
    setSplitTabIdx(defaultRightIdx)
    setSplitShadowTab(
      defaultRightIdx === activeTabIdx && tabs[defaultRightIdx]
        ? { ...tabs[defaultRightIdx] }
        : null,
    )
    setSplitRatio(0.5)
    setFocusedSplitPane("left")
    setSplitFocusMode(false)
    setIsSplitView(true)
  }, [isSplitView, tabs, activeTabIdx])

  const swapSplitPanes = useCallback(() => {
    if (!isSplitViewRef.current) return
    const curLeft = activeTabIdxRef.current
    const curRight = splitTabIdxRef.current
    if (curRight === null || curLeft === curRight) return
    setActiveTabIdx(curRight)
    setSplitTabIdx(curLeft)
    setSplitShadowTab(null)
    setFocusedSplitPane((prev) => (prev === "left" ? "right" : "left"))
  }, [])

  const selectLeftSplitTab = useCallback(
    (idx: number) => {
      if (isSplitViewRef.current && idx === splitTabIdx && idx !== activeTabIdx) {
        swapSplitPanes()
        return
      }
      setActiveTabIdx(idx)
      if (idx === splitTabIdx && tabs[idx]) {
        setSplitShadowTab((prev) => prev ?? { ...tabs[idx] })
      } else {
        setSplitShadowTab(null)
      }
      const chosen = tabs[idx]
      if (chosen) recordDocumentAccess(chosen.doc)
    },
    [splitTabIdx, activeTabIdx, tabs, recordDocumentAccess, swapSplitPanes],
  )

  const selectRightSplitTab = useCallback(
    (idx: number) => {
      if (isSplitViewRef.current && idx === activeTabIdx && idx !== splitTabIdx) {
        swapSplitPanes()
        return
      }
      setSplitTabIdx(idx)
      if (idx === activeTabIdx && tabs[idx]) {
        setSplitShadowTab({ ...tabs[idx] })
      } else {
        setSplitShadowTab(null)
      }
      const chosen = tabs[idx]
      if (chosen) recordDocumentAccess(chosen.doc)
    },
    [activeTabIdx, splitTabIdx, tabs, recordDocumentAccess, swapSplitPanes],
  )

  const handleRightTabUpdate = useCallback(
    (idx: number, update: Partial<TabState>) => {
      if (splitTabIdx === activeTabIdx) {
        setSplitShadowTab((prev) => {
          const base = prev ?? tabs[splitTabIdx]
          return base ? { ...base, ...update } : prev
        })
      } else {
        updateTab(idx, update)
      }
    },
    [splitTabIdx, activeTabIdx, tabs],
  )

  const startSplitResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const container = splitContainerRef.current
      if (!container) return
      const target = e.currentTarget
      target.setPointerCapture(e.pointerId)

      const updateRatio = (clientX: number) => {
        const rect = container.getBoundingClientRect()
        if (rect.width <= 0) return
        const next = (clientX - rect.left) / rect.width
        setSplitRatio(Math.min(0.72, Math.max(0.28, next)))
      }

      const onMove = (moveEvent: PointerEvent) => {
        updateRatio(moveEvent.clientX)
      }

      const onEnd = () => {
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onEnd)
        window.removeEventListener("pointercancel", onEnd)
      }

      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onEnd)
      window.addEventListener("pointercancel", onEnd)
    },
    [],
  )

  const w = collapsed ? 48 : 208
  const libraryDocuments = documents.filter((d) => d.inLibrary !== false)

  // Branded workspace preparation splash screen
  if (!startupReady) {
    return (
      <div className="h-screen w-full bg-background text-foreground flex flex-col items-center justify-center select-none">
        <div className="flex flex-col items-center gap-4 fade-in">
          <div className="relative flex items-center justify-center">
            <AuraLogo size={52} />
            <div className="absolute -inset-2 rounded-3xl bg-primary/20 blur-md -z-10 animate-pulse" />
          </div>
          <div className="flex flex-col items-center gap-1 text-center">
            <div className="text-[15px] font-semibold tracking-tight text-foreground font-sans flex items-baseline gap-1">
              <span className="font-serif italic font-medium">Aura</span>
              <span>PDF</span>
            </div>
            <div className="text-[12px] text-muted-foreground flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-ping" />
              <span>Preparing workspace...</span>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      className="h-screen w-full bg-background text-foreground flex overflow-hidden selection:bg-primary/30"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault()
          if (!isTauriContext()) setIsDraggingOver(true)
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setIsDraggingOver(false)
        }
      }}
      onDrop={handleHtmlDrop}
    >
      {/* Subtle global Drag & Drop overlay */}
      {isDraggingOver && (
        <div className="fixed inset-3 z-[100] rounded-2xl border-2 border-dashed border-primary/70 bg-background/80 backdrop-blur-sm flex flex-col items-center justify-center gap-2 pointer-events-none backdrop-fade">
          <div className="w-11 h-11 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary modal-pop">
            <FileTextIcon size={20} />
          </div>
          <p className="text-sm font-semibold text-foreground">
            Drop PDF to open immediately
          </p>
          <p className="text-xs text-muted-foreground">
            Opens directly in reader without importing to library
          </p>
        </div>
      )}

      {/* Global Toast Notice */}
      {appNotice && (
        <div
          className={`fixed bottom-5 right-5 z-[110] flex items-center gap-3 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-md toast-slide-up ${
            appNotice.isError
              ? "border-red-500/40 bg-card/95 text-red-400"
              : "border-border bg-card/95 text-foreground"
          }`}
        >
          <span>{appNotice.message}</span>
          <button
            type="button"
            onClick={() => setAppNotice(null)}
            aria-label="Dismiss notice"
            className="text-muted-foreground hover:text-foreground ml-1 p-0.5 rounded-md hover:bg-muted transition-colors"
          >
            <XIcon size={12} />
          </button>
        </div>
      )}

      {view !== "reader" /* Sidebar — blends with background */ && (
        <aside
          style={{ width: w, minWidth: w }}
          className="relative flex flex-col h-full border-r border-border/40 bg-background transition-[width,min-width] duration-220 ease-[var(--ease-out)] overflow-hidden z-30 shrink-0"
        >
          <div
            className={`flex items-center h-16 border-b border-border/30 shrink-0 transition-[padding] duration-200 ease-[var(--ease-out)] ${
              collapsed ? "justify-center px-0" : "px-3.5"
            }`}
          >
            {!collapsed && (
              <>
                <div className="w-10 h-10 flex items-center justify-center shrink-0">
                  <AuraLogo size={36} />
                </div>
                <span className="ml-2 text-[16px] tracking-tight whitespace-nowrap fade-in flex items-baseline gap-0.5">
                  <span className="font-serif italic text-foreground font-medium">
                    Aura
                  </span>
                  <span className="font-semibold text-foreground tracking-normal">
                    PDF
                  </span>
                </span>
                <button
                  onClick={() => handleManualToggleCollapsed(true)}
                  aria-label="Collapse sidebar"
                  className="ml-auto p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  title="Collapse sidebar"
                >
                  <ChevronLeftIcon size={14} />
                </button>
              </>
            )}
            {collapsed && (
              <div className="w-10 h-10 flex items-center justify-center rounded-lg">
                <AuraLogo size={32} />
              </div>
            )}
          </div>

          <nav className="flex-1 overflow-y-auto py-4 px-2 flex flex-col gap-1">
            {!collapsed && (
              <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground/75 fade-in">
                Library
              </p>
            )}
            {NAV_PRIMARY.map((item) => (
              <NavBtn
                key={item.id}
                item={item}
                active={view === item.view && libraryFilter === "all"}
                collapsed={collapsed}
                onClick={() => {
                  setView(item.view)
                  setLibraryFilter("all")
                }}
              />
            ))}
            <div className="my-3 mx-1 border-t border-border/30" />
            {!collapsed && (
              <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground/75 fade-in">
                Collections
              </p>
            )}
            {NAV_SECONDARY.map((item) => (
              <NavBtn
                key={item.id}
                item={item}
                active={
                  view === "library" &&
                  (item.id === "folders"
                    ? libraryFilter === ALL_FOLDERS
                    : libraryFilter === item.id)
                }
                collapsed={collapsed}
                onClick={() => {
                  setView(item.view)
                  setLibraryFilter(
                    item.id === "folders" ? ALL_FOLDERS : item.id,
                  )
                  clearSelection()
                }}
                secondary
              />
            ))}
            <div className="my-3 mx-1 border-t border-border/30" />
            <NavBtn
              item={{
                id: "search",
                label: "Search",
                icon: SearchIcon,
                view: "search",
              }}
              active={view === "search"}
              collapsed={collapsed}
              onClick={() => setView("search")}
            />
          </nav>

          <div className="shrink-0 border-t border-border/30 p-2 space-y-1">
            <NavBtn
              item={{
                id: "settings",
                label: "Settings",
                icon: SettingsIcon,
                view: "settings",
              }}
              active={view === "settings"}
              collapsed={collapsed}
              onClick={() => setView("settings")}
            />

            {collapsed && (
              <button
                onClick={() => handleManualToggleCollapsed(false)}
                aria-label="Expand sidebar"
                title="Expand sidebar"
                className="flex items-center justify-center w-full p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <ChevronRightIcon size={13} />
              </button>
            )}
          </div>
        </aside>
      )}

      <div className="flex-1 min-w-0 h-full flex flex-col relative">
        <main className="relative flex-1 min-w-0 h-full overflow-hidden">
          {view === "dashboard" && (
            <div key="view-dashboard" className="h-full w-full view-enter">
              <Dashboard
                onOpenDoc={openDoc}
                onOpenFileDialog={handleNativeOpenFileDialog}
                onDeleteDocument={deleteDocument}
                onNavigate={(v, nextFilter) => {
                  setView(v)
                  setLibraryFilter(nextFilter ?? "all")
                  clearSelection()
                }}
                onNotice={showNotice}
              />
            </div>
          )}
          {view === "library" && (
            <div
              key={`view-library-${libraryFilter}`}
              className="h-full w-full view-enter"
            >
              <Library
                onOpenDoc={openDoc}
                onDeleteDocument={deleteDocument}
                filter={libraryFilter}
                selectedIds={selectedIds}
                onToggleSelected={toggleSelected}
                onSelectIds={selectIds}
                onNewFolder={() => setFolderDialog({ assignSelected: false })}
                onOpenFolder={(id) => {
                  setLibraryFilter(id)
                }}
              />
            </div>
          )}
          {view === "search" && (
            <div key="view-search" className="h-full w-full view-enter">
              <SearchView
                docs={libraryDocuments}
                onOpenDoc={openDoc}
                selectedIds={selectedIds}
                onToggleSelected={toggleSelected}
                onSelectIds={selectIds}
              />
            </div>
          )}
          {view === "settings" && (
            <div key="view-settings" className="h-full w-full view-enter">
              <Suspense fallback={<div className="flex-1 bg-background" />}>
                <Settings
                  themeMode={themeMode}
                  setThemeMode={setThemeMode}
                  colorTheme={colorTheme}
                  setColorTheme={setColorTheme}
                  amoled={amoled}
                  setAmoled={setAmoled}
                  reopenLastSession={reopenLastSession}
                  setReopenLastSession={setReopenLastSession}
                />
              </Suspense>
            </div>
          )}
          {view !== "reader" && selectedIds.size > 0 && (() => {
            const selectedDocs = documents.filter((d) => selectedIds.has(d.id))
            const allSelectedFavorited =
              selectedDocs.length > 0 &&
              selectedDocs.every((d) => d.favorite === true)

            return (
              <div
                role="toolbar"
                aria-label="Selected documents actions"
                className="selection-dock dock-pop-up absolute bottom-6 left-1/2 -translate-x-1/2 z-50 min-h-[42px] rounded-xl px-2.5 py-1.5 flex items-center gap-1.5 whitespace-nowrap text-foreground"
              >
                <div className="flex items-center gap-2 pl-1 pr-1.5 select-none">
                  <span className="inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 rounded-md bg-primary text-primary-foreground text-[11px] font-semibold tabular-nums">
                    {selectedIds.size}
                  </span>
                  <span className="text-xs font-medium text-foreground">
                    Selected
                  </span>
                </div>
                <div className="h-4 w-px bg-white/12 [.light_&]:bg-black/10 mx-0.5" />
                <button
                  type="button"
                  onClick={async () => {
                    await setDocumentsFavorite(
                      [...selectedIds],
                      !allSelectedFavorited,
                    )
                  }}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-foreground hover:bg-white/10 [.light_&]:hover:bg-black/6 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <StarIcon
                    size={13}
                    filled={allSelectedFavorited}
                    className={
                      allSelectedFavorited
                        ? "text-amber-500 [.light_&]:text-amber-600"
                        : undefined
                    }
                  />
                  {allSelectedFavorited ? "Unfavorite" : "Favorite"}
                </button>
                <div ref={folderMenuRef} data-menu-container className="relative">
                  <button
                    type="button"
                    aria-expanded={folderMenuOpen}
                    onClick={() => setFolderMenuOpen((open) => !open)}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-foreground hover:bg-white/10 [.light_&]:hover:bg-black/6 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <FolderIcon size={13} />
                    Move
                    <ChevronDownIcon
                      size={11}
                      className={`opacity-70 transition-transform duration-150 ${
                        folderMenuOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {folderMenuOpen && (
                    <div className="selection-dock dropdown-up absolute bottom-full mb-2.5 left-0 min-w-60 whitespace-nowrap flex flex-col rounded-xl p-1.5 z-50">
                      <button
                        type="button"
                        onClick={async () => {
                          await setDocumentsFolder([...selectedIds], null)
                          clearSelection()
                        }}
                        className="block w-full text-left px-2.5 py-1.5 rounded-lg text-xs hover:bg-white/10 [.light_&]:hover:bg-black/6 text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-white/10 [.light_&]:focus-visible:bg-black/6"
                      >
                        Unfiled
                      </button>
                      {folders.map((folder) => (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={async () => {
                            await setDocumentsFolder([...selectedIds], folder.id)
                            clearSelection()
                          }}
                          className="block w-full text-left px-2.5 py-1.5 rounded-lg text-xs hover:bg-white/10 [.light_&]:hover:bg-black/6 text-foreground truncate transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-white/10 [.light_&]:focus-visible:bg-black/6"
                        >
                          {folder.name}
                        </button>
                      ))}
                      <div className="my-1 mx-1 border-t border-white/12 [.light_&]:border-black/10" />
                      <button
                        type="button"
                        onClick={() => {
                          setFolderDialog({ assignSelected: true })
                          setFolderMenuOpen(false)
                        }}
                        className="block w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium text-primary hover:bg-white/10 [.light_&]:hover:bg-black/6 transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-white/10 [.light_&]:focus-visible:bg-black/6"
                      >
                        + Create Folder from Selection
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void deleteDocumentsBatch([...selectedIds])}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-red-400 [.light_&]:hover:text-red-600 hover:bg-red-500/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <TrashIcon size={13} />
                  Delete
                </button>
                <div className="h-4 w-px bg-white/12 [.light_&]:bg-black/10 mx-0.5" />
                <button
                  type="button"
                  onClick={clearSelection}
                  aria-label="Clear selection"
                  title="Clear selection (Esc)"
                  className="flex items-center justify-center h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 [.light_&]:hover:bg-black/6 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <XIcon size={13} />
                </button>
              </div>
            )
          })()}
          {folderDialog && (
            <FolderDialog
              title="New folder"
              submitLabel="Create"
              onCancel={() => setFolderDialog(null)}
              onSubmit={async (name) => {
                await createFolderFromDialog(name, folderDialog.assignSelected)
              }}
            />
          )}
        </main>
      </div>

      {view === "reader" && tabs.length > 0 && (
        <div className="fixed inset-0 z-50 reader-enter">
          {!isSplitView ? (
            <PdfReader
              tabs={tabs}
              activeTabIdx={activeTabIdx}
              resumeToast={resumeToast}
              onResumeToastDismiss={() => setResumeToast(null)}
              onTabChange={(idx) => {
                setActiveTabIdx(idx)
                const tab = tabs[idx]
                if (tab) recordDocumentAccess(tab.doc)
              }}
              onTabClose={closeTab}
              onTabReorder={reorderTab}
              onTabUpdate={updateTab}
              onBack={() => setView("dashboard")}
              onOpenDoc={openDoc}
              onOpenFileDialog={handleNativeOpenFileDialog}
              onNotice={showNotice}
              isSplitActive={false}
              onToggleSplitView={toggleSplitView}
            />
          ) : (
            (() => {
              const safeRightIdx = Math.min(splitTabIdx, tabs.length - 1)
              const rightTabs =
                safeRightIdx === activeTabIdx && splitShadowTab
                  ? tabs.map((t, idx) =>
                      idx === safeRightIdx ? splitShadowTab : t,
                    )
                  : tabs
              const sharedSplitConfig = {
                focusedPane: focusedSplitPane,
                onFocusPane: (pane: "left" | "right") =>
                  setFocusedSplitPane(pane),
                leftTabIdx: activeTabIdx,
                rightTabIdx: safeRightIdx,
                onSelectLeftTab: selectLeftSplitTab,
                onSelectRightTab: selectRightSplitTab,
                onOpenRightPdf: () => {
                  setFocusedSplitPane("right")
                  void handleNativeOpenFileDialog("right")
                },
                syncScroll: syncSplitScroll,
                onToggleSyncScroll: () => setSyncSplitScroll((v) => !v),
                onSwapPanes: swapSplitPanes,
                canSwapPanes: tabs.length > 1 && activeTabIdx !== safeRightIdx,
                isRatioModified: Math.abs(splitRatio - 0.5) > 0.02,
                onResetRatio: () => setSplitRatio(0.5),
                onExitSplit: toggleSplitView,
              }
              return (
                <div className="relative flex h-full w-full flex-col bg-background">
                  {/* Single Unified Split Top Host (portals focused pane's Tab Strip + Toolbar full-width) */}
                  <div
                    ref={setSplitToolbarHostEl}
                    className="relative z-40 w-full shrink-0"
                  />

                  {/* Dual Resizable Reader Workspace */}
                  <div
                    ref={splitContainerRef}
                    className="flex flex-1 min-h-0 w-full overflow-hidden"
                  >
                    <div
                      onPointerDownCapture={() => setFocusedSplitPane("left")}
                      style={{ width: `${splitRatio * 100}%` }}
                      className={`h-full min-w-0 relative transition-shadow ${
                        focusedSplitPane === "left"
                          ? "ring-1 ring-inset ring-primary/35"
                          : ""
                      }`}
                    >
                      <PdfReader
                        tabs={tabs}
                        activeTabIdx={activeTabIdx}
                        resumeToast={resumeToast}
                        onResumeToastDismiss={() => setResumeToast(null)}
                        onTabChange={selectLeftSplitTab}
                        onTabClose={closeTab}
                        onTabReorder={reorderTab}
                        onTabUpdate={updateTab}
                        onBack={() => setView("dashboard")}
                        onOpenDoc={(d) => void openDocsInTabs([d], "left")}
                        onOpenFileDialog={() =>
                          handleNativeOpenFileDialog("left")
                        }
                        onNotice={showNotice}
                        isSplitActive={true}
                        isSplitPane={true}
                        keyboardActive={focusedSplitPane === "left"}
                        onToggleSplitView={toggleSplitView}
                        splitToolbarHost={splitToolbarHostEl}
                        splitViewConfig={{
                          ...sharedSplitConfig,
                          pane: "left",
                          isFocusedPane: focusedSplitPane === "left",
                        }}
                        externalProReaderMode={splitFocusMode}
                        onSetExternalProReaderMode={setSplitFocusMode}
                        externalPageSync={leftSyncSignal}
                        onPageSynced={(syncedPage) => {
                          if (!syncSplitScroll) return
                          const nextSeq = ++splitSyncSeqRef.current
                          setRightSyncSignal({ page: syncedPage, seq: nextSeq })
                        }}
                      />
                    </div>

                    {/* Draggable & Keyboard-Accessible Split View Divider */}
                    <div
                      role="separator"
                      tabIndex={0}
                      aria-orientation="vertical"
                      aria-label="Resize split panes"
                      aria-valuemin={28}
                      aria-valuemax={72}
                      aria-valuenow={Math.round(splitRatio * 100)}
                      title="Drag or use Left/Right arrows to resize · Double-click or press Home/Enter to reset 50 / 50"
                      onPointerDown={startSplitResize}
                      onDoubleClick={() => setSplitRatio(0.5)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowLeft") {
                          e.preventDefault()
                          e.stopPropagation()
                          const step = e.shiftKey ? 0.05 : 0.02
                          setSplitRatio((r) =>
                            Math.max(0.28, Number((r - step).toFixed(3))),
                          )
                        } else if (e.key === "ArrowRight") {
                          e.preventDefault()
                          e.stopPropagation()
                          const step = e.shiftKey ? 0.05 : 0.02
                          setSplitRatio((r) =>
                            Math.min(0.72, Number((r + step).toFixed(3))),
                          )
                        } else if (e.key === "Home" || e.key === "Enter") {
                          e.preventDefault()
                          e.stopPropagation()
                          setSplitRatio(0.5)
                        }
                      }}
                      className="group relative -mx-[4.5px] w-[10px] shrink-0 cursor-col-resize flex items-center justify-center z-30 focus-visible:outline-none"
                    >
                      <div className="h-full w-px bg-border/60 group-hover:bg-primary group-focus-visible:bg-primary group-hover:shadow-[0_0_8px_color-mix(in_srgb,var(--primary)_55%,transparent)] group-focus-visible:shadow-[0_0_8px_color-mix(in_srgb,var(--primary)_55%,transparent)] transition-[background-color,box-shadow] duration-150" />
                      <div className="pointer-events-none absolute h-9 w-[5px] rounded-full bg-primary/90 shadow-xs opacity-0 scale-y-75 group-hover:opacity-100 group-hover:scale-y-100 group-focus-visible:opacity-100 group-focus-visible:scale-y-100 group-focus-visible:ring-2 group-focus-visible:ring-ring/70 transition-[opacity,transform] duration-150" />
                      {tabs.length > 1 && activeTabIdx !== safeRightIdx && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            swapSplitPanes()
                          }}
                          aria-label="Swap left and right PDFs"
                          title="Swap left and right PDFs"
                          className="absolute -translate-y-8 flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-md opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100 group-focus-visible:opacity-100 group-focus-visible:scale-100 hover:border-primary/60 hover:text-primary transition-[opacity,transform,border-color,color] duration-150 cursor-pointer"
                        >
                          <SwapHorizontalIcon size={12} />
                        </button>
                      )}
                    </div>

                    <div
                      onPointerDownCapture={() => setFocusedSplitPane("right")}
                      className={`flex-1 h-full min-w-0 relative transition-shadow ${
                        focusedSplitPane === "right"
                          ? "ring-1 ring-inset ring-primary/35"
                          : ""
                      }`}
                    >
                      <PdfReader
                        tabs={rightTabs}
                        activeTabIdx={safeRightIdx}
                        resumeToast={null}
                        onResumeToastDismiss={() => {}}
                        onTabChange={selectRightSplitTab}
                        onTabClose={closeTab}
                        onTabReorder={reorderTab}
                        onTabUpdate={handleRightTabUpdate}
                        onBack={() => setView("dashboard")}
                        onOpenDoc={(d) => void openDocsInTabs([d], "right")}
                        onOpenFileDialog={() =>
                          handleNativeOpenFileDialog("right")
                        }
                        onNotice={showNotice}
                        isSplitActive={true}
                        isSplitPane={true}
                        keyboardActive={focusedSplitPane === "right"}
                        onToggleSplitView={toggleSplitView}
                        splitToolbarHost={splitToolbarHostEl}
                        splitViewConfig={{
                          ...sharedSplitConfig,
                          pane: "right",
                          isFocusedPane: focusedSplitPane === "right",
                        }}
                        externalProReaderMode={splitFocusMode}
                        onSetExternalProReaderMode={setSplitFocusMode}
                        externalPageSync={rightSyncSignal}
                        onPageSynced={(syncedPage) => {
                          if (!syncSplitScroll) return
                          const nextSeq = ++splitSyncSeqRef.current
                          setLeftSyncSignal({ page: syncedPage, seq: nextSeq })
                        }}
                      />
                    </div>
                  </div>
                </div>
              )
            })()
          )}
        </div>
      )}
    </div>
  )
}

function NavBtn({
  item,
  active,
  collapsed,
  onClick,
  secondary,
}: {
  item: NavItem
  active: boolean
  collapsed: boolean
  onClick: () => void
  secondary?: boolean
}) {
  const Icon = item.icon
  return (
    <button
      onClick={onClick}
      title={collapsed ? item.label : undefined}
      className={`relative nav-item flex items-center gap-2.5 w-full py-2 rounded-lg text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
        collapsed ? "justify-center px-0" : "px-3"
      } ${
        active
          ? "bg-primary/12 text-primary shadow-2xs"
          : secondary
            ? "text-muted-foreground hover:text-foreground/90 hover:bg-muted/40 font-normal"
            : "text-muted-foreground hover:text-foreground/90 hover:bg-muted/40"
      }`}
    >
      {active && !collapsed && (
        <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-primary transition-colors duration-150" />
      )}
      <Icon
        size={17}
        strokeWidth={active ? 1.85 : 1.5}
        fill={active ? "currentColor" : "none"}
        fillOpacity={active ? 0.16 : undefined}
      />
      {!collapsed && <span className="truncate">{item.label}</span>}
    </button>
  )
}
