import { useState, useEffect, useCallback, useRef } from "react"
import type { Doc, TabState, View, ViewMode } from "../types"
import {
  getFileSize,
  isTauriContext,
  openLocalPdf,
  takeLaunchQueue,
  validateAndResolvePaths,
  type LocalPdfSelection,
} from "../services/tauri"
import {
  formatPdfImportFailure,
  openPdfFilesDirect,
  type PickedPdf,
} from "../services/pdf/import"
import { db, normalizeDocumentPath } from "../services/db"
import { useAppStore } from "../stores/useAppStore"

interface UseLaunchHandlerParams {
  reopenLastSession: boolean
  loadDocuments: () => Promise<void>
  saveDocuments: (docs: Doc[]) => Promise<void>
  openDocsInTabs: (docs: Doc[], targetPane?: "left" | "right") => Promise<void>
  setTabs: React.Dispatch<React.SetStateAction<TabState[]>>
  setActiveTabIdx: React.Dispatch<React.SetStateAction<number>>
  setView: (v: View) => void
  isSplitViewRef: React.MutableRefObject<boolean>
  focusedSplitPaneRef: React.MutableRefObject<"left" | "right">
  showNotice: (message: string, isError?: boolean) => void
}

export function useLaunchHandler({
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
}: UseLaunchHandlerParams) {
  const [startupReady, setStartupReady] = useState(() => !isTauriContext())
  const [isDraggingOver, setIsDraggingOver] = useState(false)
  const openingDialogRef = useRef(false)

  /**
   * Workflow A: Open PDF files directly from disk without importing into the persistent Library.
   */
  const openPickedPdfsDirect = useCallback(
    async (pickedFiles: PickedPdf[], targetPane?: "left" | "right") => {
      if (pickedFiles.length === 0) return
      const currentDocs = useAppStore.getState().documents
      const result = await openPdfFilesDirect(pickedFiles, currentDocs)

      if (result.opened.length > 0) {
        await saveDocuments(result.opened)
        await openDocsInTabs(result.opened, targetPane)
      }

      if (result.failures.length > 0) {
        const firstErr = result.failures[0]
        showNotice(
          `Could not open "${firstErr.file.name}": ${formatPdfImportFailure(firstErr.error)}`,
          true,
        )
      }
    },
    [openDocsInTabs, saveDocuments, showNotice],
  )

  /**
   * Native `Ctrl + O` / Open PDF handler: opens native file picker and immediately opens the PDF
   * into the active split pane (or right pane if explicitly requested).
   */
  const handleNativeOpenFileDialog = useCallback(
    async (targetPane?: "left" | "right") => {
      if (openingDialogRef.current) return
      openingDialogRef.current = true
      const effectivePane =
        targetPane ??
        (isSplitViewRef.current && focusedSplitPaneRef.current === "right"
          ? "right"
          : undefined)
      try {
        const selected = await openLocalPdf()
        if (!selected) return
        await openPickedPdfsDirect([selected], effectivePane)
      } catch (e) {
        showNotice(`Failed to open PDF: ${formatPdfImportFailure(e)}`, true)
      } finally {
        openingDialogRef.current = false
      }
    },
    [openPickedPdfsDirect, showNotice, isSplitViewRef, focusedSplitPaneRef],
  )

  /**
   * Drain any pending CLI / single-instance launch requests from Rust backend.
   */
  const drainAndOpenLaunchQueue = useCallback(
    async (existingDocsOverride?: Doc[]): Promise<Doc[]> => {
      const queue = await takeLaunchQueue()
      if (queue.length === 0) return []

      const validFiles: LocalPdfSelection[] = []
      const invalidMessages: string[] = []

      for (const item of queue) {
        if (item.status === "valid") {
          validFiles.push({
            path: item.path,
            name: item.name,
            size: item.size,
          })
        } else {
          invalidMessages.push(item.error || `Invalid PDF file: ${item.path}`)
        }
      }

      if (invalidMessages.length > 0) {
        showNotice(invalidMessages[0], true)
      }

      if (validFiles.length === 0) return []

      const baseDocs = existingDocsOverride ?? useAppStore.getState().documents
      const result = await openPdfFilesDirect(validFiles, baseDocs)
      if (result.opened.length > 0) {
        await saveDocuments(result.opened)
      }
      if (result.failures.length > 0) {
        const firstErr = result.failures[0]
        showNotice(
          `Could not open "${firstErr.file.name}": ${formatPdfImportFailure(firstErr.error)}`,
          true,
        )
      }
      return result.opened
    },
    [saveDocuments, showNotice],
  )

  // Unified Startup Initialization: load DB, restore session tabs, and handle direct CLI PDF launch without flashing empty UI
  useEffect(() => {
    let mounted = true
    const safetyTimer = window.setTimeout(() => {
      if (mounted) {
        console.warn("[STARTUP] Workspace initialization timeout reached; displaying UI")
        setStartupReady(true)
      }
    }, 1200)

    async function initializeWorkspace() {
      try {
        try {
          await loadDocuments()
        } catch (e) {
          console.warn("Failed to load documents on startup:", e)
        }
        const currentDocs = useAppStore.getState().documents

        // 1. Restore previous session tabs if enabled
        const restoredTabs: TabState[] = []
        let targetActiveIdx = 0

        if (reopenLastSession) {
          try {
            const session = await db.getSession()
            if (session && session.tabs.length > 0) {
              for (const docId of session.tabs) {
                const targetLower = normalizeDocumentPath(docId).toLowerCase()
                const doc = currentDocs.find(
                  (d) =>
                    normalizeDocumentPath(d.id).toLowerCase() === targetLower,
                )
                if (
                  !doc ||
                  !doc.path ||
                  (isTauriContext() &&
                    (await getFileSize(doc.path).catch(() => null)) === null)
                ) {
                  continue
                }
                const saved = await db.getReaderState(doc.id).catch(() => null)
                restoredTabs.push({
                  doc: doc as Doc,
                  page: saved?.page ?? 1,
                  zoom: saved?.zoom ?? 100,
                  rotation: saved?.rotation ?? 0,
                  viewMode: (saved?.viewMode as ViewMode) ?? "single",
                  bookmarks: saved?.bookmarks ?? [],
                })
              }
              targetActiveIdx = restoredTabs.length
                ? Math.min(session.activeTabIdx, restoredTabs.length - 1)
                : 0
            }
          } catch (e) {
            console.warn("Failed to restore session", e)
          }
        }

        // 2. Check for direct CLI PDF launch (e.g. double-clicking a PDF in Windows Explorer)
        try {
          const launchedDocs = await drainAndOpenLaunchQueue(
            useAppStore.getState().documents,
          )
          for (const doc of launchedDocs) {
            const targetLower = normalizeDocumentPath(doc.id).toLowerCase()
            const existingIdx = restoredTabs.findIndex(
              (t) =>
                normalizeDocumentPath(t.doc.id).toLowerCase() === targetLower,
            )
            if (existingIdx >= 0) {
              restoredTabs[existingIdx] = { ...restoredTabs[existingIdx], doc }
              targetActiveIdx = existingIdx
            } else {
              const saved = await db.getReaderState(doc.id).catch(() => null)
              restoredTabs.push({
                doc,
                page: saved?.page ?? 1,
                zoom: saved?.zoom ?? 100,
                rotation: saved?.rotation ?? 0,
                viewMode: (saved?.viewMode as ViewMode) ?? "single",
                bookmarks: saved?.bookmarks ?? [],
              })
              targetActiveIdx = restoredTabs.length - 1
            }
          }
        } catch (e) {
          console.warn("Failed to process launch queue on startup:", e)
        }

        if (mounted && restoredTabs.length > 0) {
          setTabs(restoredTabs)
          setActiveTabIdx(targetActiveIdx)
          setView("reader")
        }
      } catch (e) {
        console.warn("Workspace initialization error:", e)
      } finally {
        if (mounted) {
          window.clearTimeout(safetyTimer)
          setStartupReady(true)
        }
      }
    }

    void initializeWorkspace()
    return () => {
      mounted = false
      window.clearTimeout(safetyTimer)
    }
  }, [])

  // Listen for single-instance forwarded PDF launches while Vela PDF is already running
  useEffect(() => {
    if (!isTauriContext()) return
    let unlisten: (() => void) | undefined
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen("velapdf://open-files", async () => {
          try {
            const opened = await drainAndOpenLaunchQueue()
            if (opened.length > 0) {
              await openDocsInTabs(opened)
            }
          } catch (err) {
            console.error("[LAUNCH] Failed to open forwarded files:", err)
            showNotice("Failed to open the requested PDF file.", true)
          }
        }),
      )
      .then((fn) => {
        unlisten = fn
      })
      .catch((e) =>
        console.warn("Failed to listen for single-instance events:", e),
      )

    return () => {
      unlisten?.()
    }
  }, [drainAndOpenLaunchQueue, openDocsInTabs])

  // Native Tauri file drag-and-drop support across the entire application
  useEffect(() => {
    if (!isTauriContext()) return
    let unlisten: (() => void) | undefined
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(async (event) => {
          const type = event.payload.type
          if (type === "enter" || type === "over") {
            setIsDraggingOver(true)
          } else if (type === "leave") {
            setIsDraggingOver(false)
          } else if (type === "drop") {
            setIsDraggingOver(false)
            try {
              const rawPaths = event.payload.paths || []
              if (rawPaths.length === 0) return
              const { valid, invalid } = await validateAndResolvePaths(rawPaths)
              if (invalid.length > 0) {
                const badName =
                  invalid[0].path.split(/[\\/]/).pop() || invalid[0].path
                showNotice(`Cannot open "${badName}": ${invalid[0].error}`, true)
              }
              if (valid.length > 0) {
                await openPickedPdfsDirect(valid)
              }
            } catch (err) {
              console.error("[DROP] Native drop open failed:", err)
              showNotice("Failed to open dropped PDF file.", true)
            }
          }
        }),
      )
      .then((fn) => {
        unlisten = fn
      })
      .catch(() => {})
    return () => {
      unlisten?.()
    }
  }, [openPickedPdfsDirect, showNotice])

  // HTML5 Drag & Drop fallback (for browser preview or when OS drag passes through DOM)
  async function handleHtmlDrop(e: React.DragEvent) {
    if (!e.dataTransfer?.types?.includes("Files")) return
    e.preventDefault()
    setIsDraggingOver(false)
    if (isTauriContext()) return // Handled by native webview onDragDropEvent

    const allFiles = Array.from(e.dataTransfer.files || [])
    if (allFiles.length === 0) return

    const pdfFiles = allFiles.filter((f) =>
      f.name.toLowerCase().endsWith(".pdf"),
    )
    const nonPdfCount = allFiles.length - pdfFiles.length
    if (nonPdfCount > 0) {
      showNotice(
        `Skipped ${nonPdfCount} unsupported non-PDF file${
          nonPdfCount > 1 ? "s" : ""
        }`,
        true,
      )
    }
    if (pdfFiles.length === 0) return

    try {
      const picked: PickedPdf[] = await Promise.all(
        pdfFiles.map(async (file) => ({
          path: URL.createObjectURL(file),
          size: file.size,
          data: new Uint8Array(await file.arrayBuffer()),
          name: file.name,
        })),
      )
      await openPickedPdfsDirect(picked)
    } catch (err) {
      console.error("[DROP] HTML drop open failed:", err)
      showNotice("Failed to open dropped PDF file.", true)
    }
  }

  return {
    startupReady,
    isDraggingOver,
    setIsDraggingOver,
    openPickedPdfsDirect,
    handleNativeOpenFileDialog,
    handleHtmlDrop,
  }
}
