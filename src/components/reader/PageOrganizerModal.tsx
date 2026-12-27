import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { open, save } from "@tauri-apps/plugin-dialog"
import { NativePdfEngine } from "../../services/pdf/engine"
import { isTauriContext, openLocalPdfs } from "../../services/tauri"
import type { Doc, PageSourceSpec } from "../../types"
import { PageThumbnail } from "./PageThumbnail"
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  CheckIcon,
  DownloadIcon,
  FolderIcon,
  InfoIcon,
  LoaderIcon,
  MergeIcon,
  PlusIcon,
  RefreshIcon,
  RotateCcwIcon,
  RotateCwIcon,
  ScissorsIcon,
  SplitViewIcon,
  TrashIcon,
  XIcon,
} from "../../icons"

export interface PageOrganizerModalProps {
  doc: Doc
  numPages: number
  currentRotation: number
  onClose: () => void
  onOpenOutputDoc: (path: string, reopenCurrentTab?: boolean) => Promise<void>
  onReplacedCurrentDoc: (
    newNumPages: number,
    mapping: Array<{ oldPage: number | null; newPage: number }>,
  ) => Promise<void>
  onNotice?: (message: string, isError?: boolean) => void
}

interface OrganizerPageItem {
  uid: string
  sourcePath: string
  sourceDocId: string
  sourceName: string
  sourcePageNumber: number // 1-based
  oldPage: number | null // 1-based original page in current doc, or null if inserted
  rotationDelta: number // 0 | 90 | 180 | 270 clockwise
  isInserted: boolean
}

function normalizeDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360
}

function stripPdfExtension(name: string): string {
  return name.replace(/\.pdf$/i, "") || "Document"
}

function getBaseNameFromPath(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

function getDirFromPath(path: string | undefined): string {
  if (!path) return ""
  const lastSlash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  return lastSlash > 0 ? path.slice(0, lastSlash) : ""
}

function joinPath(dir: string, fileName: string): string {
  if (!dir) return fileName
  const sep = dir.includes("\\") ? "\\" : "/"
  return dir.endsWith("/") || dir.endsWith("\\")
    ? `${dir}${fileName}`
    : `${dir}${sep}${fileName}`
}

function parseRangeList(
  raw: string,
  maxPage: number,
): { ranges: string[]; error: string | null; summary: string } {
  const tokens = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)

  if (tokens.length === 0) {
    return {
      ranges: [],
      error: "Enter at least one page or range (for example: 1-3, 4-8).",
      summary: "",
    }
  }

  const normalized: string[] = []
  const descriptions: string[] = []

  for (const token of tokens) {
    const match = token.match(/^(\d+)(?:\s*-\s*(\d+))?$/)
    if (!match) {
      return {
        ranges: [],
        error: `Invalid range "${token}". Use numbers or start-end (e.g. 1-3).`,
        summary: "",
      }
    }
    const start = Number(match[1])
    const end = match[2] !== undefined ? Number(match[2]) : start
    if (start < 1 || end < 1 || start > maxPage || end > maxPage) {
      return {
        ranges: [],
        error: `Range "${token}" is out of bounds (1–${maxPage}).`,
        summary: "",
      }
    }
    if (start > end) {
      return {
        ranges: [],
        error: `Range "${token}" has start page greater than end page.`,
        summary: "",
      }
    }
    normalized.push(start === end ? `${start}` : `${start}-${end}`)
    descriptions.push(start === end ? `p.${start}` : `p.${start}–${end}`)
  }

  return {
    ranges: normalized,
    error: null,
    summary: `${normalized.length} file${normalized.length === 1 ? "" : "s"} (${descriptions.join(", ")})`,
  }
}

function createInitialItems(doc: Doc, numPages: number): OrganizerPageItem[] {
  const safeCount = Math.max(1, numPages)
  const sourcePath = doc.path || doc.id
  return Array.from({ length: safeCount }, (_, index) => {
    const pageNum = index + 1
    return {
      uid: `orig-${pageNum}`,
      sourcePath,
      sourceDocId: doc.id,
      sourceName: doc.name,
      sourcePageNumber: pageNum,
      oldPage: pageNum,
      rotationDelta: 0,
      isInserted: false,
    }
  })
}

interface PointerDragPreview {
  uid: string
  index: number
  clientX: number
  clientY: number
  count: number
}

export function PageOrganizerModal({
  doc,
  numPages,
  currentRotation,
  onClose,
  onOpenOutputDoc,
  onReplacedCurrentDoc,
  onNotice,
}: PageOrganizerModalProps) {
  const [items, setItems] = useState<OrganizerPageItem[]>(() =>
    createInitialItems(doc, numPages),
  )
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set())
  const [anchorUid, setAnchorUid] = useState<string | null>(null)
  const [busyLabel, setBusyLabel] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<{
    text: string
    isError: boolean
  } | null>(null)

  // Smooth pointer drag-and-drop state
  const [draggedUids, setDraggedUids] = useState<Set<string>>(new Set())
  const [pointerDragPreview, setPointerDragPreview] =
    useState<PointerDragPreview | null>(null)
  const gridScrollRef = useRef<HTMLDivElement>(null)
  const selectedUidsRef = useRef(selectedUids)
  selectedUidsRef.current = selectedUids
  const itemsRef = useRef(items)
  itemsRef.current = items
  const suppressNextClickRef = useRef(false)
  const lastLiveSwapRef = useRef<string | null>(null)
  const dragSessionRef = useRef<{
    uid: string
    index: number
    pointerId: number
    startX: number
    startY: number
    active: boolean
    draggedUids: Set<string>
  } | null>(null)

  // Sub-modals
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false)
  const [showSplitDialog, setShowSplitDialog] = useState(false)
  const [splitRangeText, setSplitRangeText] = useState(() => {
    if (numPages <= 1) return "1"
    const mid = Math.ceil(numPages / 2)
    return `1-${mid}, ${mid + 1}-${numPages}`
  })
  const [splitBaseName, setSplitBaseName] = useState(() =>
    stripPdfExtension(doc.name),
  )
  const [splitOutputDir, setSplitOutputDir] = useState(() =>
    getDirFromPath(doc.path),
  )
  const [splitResults, setSplitResults] = useState<string[]>([])

  const tempIdSeqRef = useRef(0)
  const itemUidSeqRef = useRef(0)
  const openedTempDocIdsRef = useRef<Set<string>>(new Set())

  const isBusy = busyLabel !== null

  useEffect(() => {
    return () => {
      for (const tempId of openedTempDocIdsRef.current) {
        void NativePdfEngine.closeDocument(tempId).catch(() => undefined)
      }
      openedTempDocIdsRef.current.clear()
    }
  }, [])

  const notify = useCallback(
    (text: string, isError = false, broadcast = false) => {
      setStatusMessage({ text, isError })
      if (broadcast) {
        onNotice?.(text, isError)
      }
    },
    [onNotice],
  )

  // Escape & Ctrl+A handling
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        if (isBusy) return
        if (showReplaceConfirm) {
          setShowReplaceConfirm(false)
          return
        }
        if (showSplitDialog) {
          setShowSplitDialog(false)
          return
        }
        onClose()
        return
      }

      const target = event.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)

      if (inInput || isBusy || showReplaceConfirm || showSplitDialog) return

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault()
        setSelectedUids(new Set(items.map((it) => it.uid)))
        if (items[0]) setAnchorUid(items[0].uid)
      } else if (event.key === "Delete" || event.key === "Backspace") {
        if (selectedUids.size > 0) {
          event.preventDefault()
          if (items.length - selectedUids.size < 1) {
            notify(
              "Cannot delete every page — at least 1 page must remain.",
              true,
            )
          } else {
            setItems((prev) => prev.filter((it) => !selectedUids.has(it.uid)))
            setSelectedUids(new Set())
            setAnchorUid(null)
          }
        }
      }
    }

    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [
    isBusy,
    showReplaceConfirm,
    showSplitDialog,
    onClose,
    items,
    selectedUids,
    notify,
  ])

  const selectedItemsInOrder = useMemo(
    () => items.filter((item) => selectedUids.has(item.uid)),
    [items, selectedUids],
  )

  const stats = useMemo(() => {
    let insertedCount = 0
    let rotatedCount = 0
    let reordered = items.length !== numPages

    items.forEach((item, idx) => {
      if (item.isInserted) insertedCount += 1
      if (item.rotationDelta !== 0) rotatedCount += 1
      if (item.oldPage !== idx + 1) reordered = true
    })

    const hasChanges = reordered || insertedCount > 0 || rotatedCount > 0
    return { insertedCount, rotatedCount, hasChanges }
  }, [items, numPages])

  const selectByClick = (
    index: number,
    mode: "single" | "shift" | "ctrl",
  ) => {
    const clicked = items[index]
    if (!clicked) return

    if (mode === "shift") {
      const anchorIndex = anchorUid
        ? Math.max(
            0,
            items.findIndex((it) => it.uid === anchorUid),
          )
        : 0
      const start = Math.min(anchorIndex, index)
      const end = Math.max(anchorIndex, index)
      const next = new Set<string>()
      for (let i = start; i <= end; i++) {
        next.add(items[i].uid)
      }
      setSelectedUids(next)
      return
    }

    if (mode === "ctrl") {
      setSelectedUids((prev) => {
        const next = new Set(prev)
        if (next.has(clicked.uid)) next.delete(clicked.uid)
        else next.add(clicked.uid)
        return next
      })
      setAnchorUid(clicked.uid)
      return
    }

    setSelectedUids(new Set([clicked.uid]))
    setAnchorUid(clicked.uid)
  }

  const rotateSingle = (uid: string, delta: 90 | 270) => {
    if (isBusy) return
    setItems((prev) =>
      prev.map((item) =>
        item.uid === uid
          ? {
              ...item,
              rotationDelta: normalizeDegrees(item.rotationDelta + delta),
            }
          : item,
      ),
    )
  }

  const deleteSingle = (uid: string) => {
    if (isBusy || items.length <= 1) return
    setItems((prev) => prev.filter((item) => item.uid !== uid))
    setSelectedUids((prev) => {
      const next = new Set(prev)
      next.delete(uid)
      return next
    })
  }

  const rotateSelected = (delta: 90 | 270) => {
    if (selectedUids.size === 0 || isBusy) return
    setItems((prev) =>
      prev.map((item) =>
        selectedUids.has(item.uid)
          ? {
              ...item,
              rotationDelta: normalizeDegrees(item.rotationDelta + delta),
            }
          : item,
      ),
    )
  }

  const deleteSelected = () => {
    if (selectedUids.size === 0 || isBusy) return
    if (items.length - selectedUids.size < 1) {
      notify(
        "Cannot delete every page — at least 1 page must remain in the PDF.",
        true,
      )
      return
    }
    const removedCount = selectedUids.size
    setItems((prev) => prev.filter((item) => !selectedUids.has(item.uid)))
    setSelectedUids(new Set())
    setAnchorUid(null)
    notify(`Removed ${removedCount} page${removedCount === 1 ? "" : "s"} from sequence.`)
  }

  const handleInsertPdfs = async () => {
    if (isBusy) return
    try {
      const selections = await openLocalPdfs()
      if (!selections || selections.length === 0) return

      setBusyLabel("Loading selected PDF(s)…")
      const newItems: OrganizerPageItem[] = []

      for (const selection of selections) {
        const tempDocId = `organizer-insert-${Date.now()}-${++tempIdSeqRef.current}`
        openedTempDocIdsRef.current.add(tempDocId)
        try {
          const meta = await NativePdfEngine.openDocument(
            tempDocId,
            selection.path,
          )
          const pageCount = Math.max(1, meta.num_pages)
          for (let p = 1; p <= pageCount; p++) {
            newItems.push({
              uid: `ins-${++itemUidSeqRef.current}-${p}`,
              sourcePath: selection.path,
              sourceDocId: tempDocId,
              sourceName: selection.name,
              sourcePageNumber: p,
              oldPage: null,
              rotationDelta: 0,
              isInserted: true,
            })
          }
        } catch (err) {
          openedTempDocIdsRef.current.delete(tempDocId)
          const msg = err instanceof Error ? err.message : String(err)
          notify(`Unable to insert "${selection.name}": ${msg}`, true)
        }
      }

      if (newItems.length > 0) {
        setItems((prev) => {
          if (selectedUids.size === 0) {
            return [...prev, ...newItems]
          }
          let lastSelectedIdx = -1
          prev.forEach((it, idx) => {
            if (selectedUids.has(it.uid)) lastSelectedIdx = idx
          })
          if (lastSelectedIdx === -1) return [...prev, ...newItems]
          const next = [...prev]
          next.splice(lastSelectedIdx + 1, 0, ...newItems)
          return next
        })
        setSelectedUids(new Set(newItems.map((it) => it.uid)))
        setAnchorUid(newItems[0].uid)
        notify(
          `Inserted ${newItems.length} page${newItems.length === 1 ? "" : "s"} from ${selections.length} file${selections.length === 1 ? "" : "s"}.`,
        )
      }
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to insert PDF pages.",
        true,
      )
    } finally {
      setBusyLabel(null)
    }
  }

  const toSpecs = (list: OrganizerPageItem[]): PageSourceSpec[] =>
    list.map((item) => ({
      source_path: item.sourcePath,
      source_id: item.sourceDocId,
      page_number: item.sourcePageNumber,
      rotation_delta: item.rotationDelta,
    }))

  const chooseSavePath = async (
    suggestedFileName: string,
  ): Promise<string | null> => {
    const dir = getDirFromPath(doc.path)
    const defaultPath = dir ? joinPath(dir, suggestedFileName) : suggestedFileName
    if (!isTauriContext()) {
      return defaultPath
    }
    const chosen = await save({
      defaultPath,
      filters: [{ name: "PDF Documents", extensions: ["pdf"] }],
    })
    return chosen || null
  }

  const handleExtractSelected = async () => {
    if (selectedItemsInOrder.length === 0 || isBusy) return
    const baseName = stripPdfExtension(doc.name)
    try {
      const outputPath = await chooseSavePath(`${baseName}_extracted.pdf`)
      if (!outputPath) return

      setBusyLabel("Extracting selected pages…")
      await NativePdfEngine.organizeApply(
        toSpecs(selectedItemsInOrder),
        outputPath,
        undefined,
      )
      notify(
        `Extracted ${selectedItemsInOrder.length} page${selectedItemsInOrder.length === 1 ? "" : "s"} to ${getBaseNameFromPath(outputPath)}.`,
      )
      await onOpenOutputDoc(outputPath, false)
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to extract selected pages.",
        true,
      )
    } finally {
      setBusyLabel(null)
    }
  }

  const handleSaveAsNew = async () => {
    if (items.length === 0 || isBusy) return
    const baseName = stripPdfExtension(doc.name)
    try {
      const outputPath = await chooseSavePath(`${baseName}_organized.pdf`)
      if (!outputPath) return

      setBusyLabel("Saving organized PDF…")
      await NativePdfEngine.organizeApply(toSpecs(items), outputPath, undefined)
      notify(`Saved "${getBaseNameFromPath(outputPath)}" (${items.length} pages).`, false, true)
      await onOpenOutputDoc(outputPath, false)
      onClose()
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to save organized PDF.",
        true,
      )
    } finally {
      setBusyLabel(null)
    }
  }

  const handleReplaceCurrent = async () => {
    if (items.length === 0 || isBusy) return
    const targetPath = doc.path
    if (isTauriContext() && !targetPath) {
      notify(
        "This document has no local file path to replace. Use Save As New PDF instead.",
        true,
      )
      setShowReplaceConfirm(false)
      return
    }
    const resolvedPath = targetPath || `${stripPdfExtension(doc.name)}.pdf`
    try {
      setShowReplaceConfirm(false)
      setBusyLabel("Replacing current PDF…")
      const meta = await NativePdfEngine.organizeApply(
        toSpecs(items),
        resolvedPath,
        doc.id,
      )
      const mapping = items.map((item, idx) => ({
        oldPage: item.oldPage,
        newPage: idx + 1,
      }))
      await onReplacedCurrentDoc(meta.num_pages, mapping)
      notify(`Replaced "${doc.name}" (${meta.num_pages} pages).`, false, true)
      onClose()
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to replace current PDF.",
        true,
      )
    } finally {
      setBusyLabel(null)
    }
  }

  const parsedSplit = useMemo(
    () => parseRangeList(splitRangeText, Math.max(1, numPages)),
    [splitRangeText, numPages],
  )

  const handleBrowseSplitFolder = async () => {
    if (!isTauriContext()) {
      setSplitOutputDir("SplitExports")
      return
    }
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        defaultPath: splitOutputDir || getDirFromPath(doc.path) || undefined,
        title: "Select Output Folder for Split PDFs",
      })
      if (typeof picked === "string" && picked) {
        setSplitOutputDir(picked)
      } else if (Array.isArray(picked) && picked[0]) {
        setSplitOutputDir(picked[0])
      }
    } catch (err: any) {
      notify(
        `Unable to open folder picker: ${String(err?.message || err)}`,
        true,
      )
    }
  }

  const handleRunSplit = async () => {
    if (parsedSplit.error || parsedSplit.ranges.length === 0 || isBusy) return
    let targetDir = splitOutputDir.trim()
    if (!targetDir) {
      if (isTauriContext()) {
        try {
          const picked = await open({
            directory: true,
            multiple: false,
            defaultPath: getDirFromPath(doc.path) || undefined,
            title: "Select Output Folder for Split PDFs",
          })
          if (typeof picked === "string") targetDir = picked
          else if (Array.isArray(picked) && picked[0]) targetDir = picked[0]
          if (!targetDir) return
          setSplitOutputDir(targetDir)
        } catch (err: any) {
          notify(
            `Unable to open folder picker: ${String(err?.message || err)}`,
            true,
          )
          return
        }
      } else {
        targetDir = "SplitExports"
        setSplitOutputDir(targetDir)
      }
    }

    const safeBase = splitBaseName.trim() || stripPdfExtension(doc.name)
    try {
      setBusyLabel("Splitting PDF by ranges…")
      const outputs = await NativePdfEngine.splitByRanges(
        doc.id,
        doc.path || doc.id,
        parsedSplit.ranges,
        targetDir,
        safeBase,
      )
      setSplitResults(outputs)
      notify(
        `Created ${outputs.length} split PDF file${outputs.length === 1 ? "" : "s"}.`,
      )
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to split PDF by ranges.",
        true,
      )
    } finally {
      setBusyLabel(null)
    }
  }

  const moveUidsRelativeToTarget = useCallback(
    (
      movingSet: Set<string>,
      targetUid: string,
      position: "before" | "after",
    ) => {
      if (movingSet.has(targetUid)) return
      setItems((prev) => {
        const moving = prev.filter((it) => movingSet.has(it.uid))
        if (moving.length === 0) return prev
        const remaining = prev.filter((it) => !movingSet.has(it.uid))
        const targetIndex = remaining.findIndex((it) => it.uid === targetUid)
        if (targetIndex === -1) return prev
        const insertAt = position === "before" ? targetIndex : targetIndex + 1
        const next = [...remaining]
        next.splice(insertAt, 0, ...moving)
        return next
      })
    },
    [],
  )

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || e.pointerId !== session.pointerId) return

      if (!session.active) {
        if (
          Math.hypot(e.clientX - session.startX, e.clientY - session.startY) < 5
        ) {
          return
        }
        session.active = true
        suppressNextClickRef.current = true
        lastLiveSwapRef.current = null
        const curSel = selectedUidsRef.current
        const activeSet = curSel.has(session.uid)
          ? new Set(curSel)
          : new Set([session.uid])
        if (!curSel.has(session.uid)) {
          setSelectedUids(activeSet)
          setAnchorUid(session.uid)
        }
        session.draggedUids = activeSet
        setDraggedUids(activeSet)
        setPointerDragPreview({
          uid: session.uid,
          index: session.index,
          clientX: e.clientX,
          clientY: e.clientY,
          count: activeSet.size,
        })
      }

      setPointerDragPreview((prev) =>
        prev ? { ...prev, clientX: e.clientX, clientY: e.clientY } : null,
      )

      // Smooth edge auto-scrolling inside the grid
      const scrollHost = gridScrollRef.current
      if (scrollHost) {
        const hostRect = scrollHost.getBoundingClientRect()
        if (e.clientY < hostRect.top + 48) {
          scrollHost.scrollTop = Math.max(0, scrollHost.scrollTop - 14)
        } else if (e.clientY > hostRect.bottom - 48) {
          scrollHost.scrollTop += 14
        }
      }

      const targetCard = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest("[data-organizer-page-uid]") as HTMLElement | null
      const targetUid = targetCard?.getAttribute("data-organizer-page-uid")
      if (targetCard && targetUid && !session.draggedUids.has(targetUid)) {
        const currentList = itemsRef.current
        const fromIdx = currentList.findIndex((it) => it.uid === session.uid)
        const toIdx = currentList.findIndex((it) => it.uid === targetUid)
        if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
          const position: "before" | "after" =
            fromIdx < toIdx ? "after" : "before"
          const swapKey = `${targetUid}:${position}`
          if (lastLiveSwapRef.current !== swapKey) {
            lastLiveSwapRef.current = swapKey
            moveUidsRelativeToTarget(session.draggedUids, targetUid, position)
            setPointerDragPreview((prev) =>
              prev ? { ...prev, index: toIdx } : null,
            )
          }
        }
      }
    }

    const endDrag = (e: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || e.pointerId !== session.pointerId) return
      const wasActive = session.active
      dragSessionRef.current = null
      lastLiveSwapRef.current = null
      if (wasActive) {
        setDraggedUids(new Set())
        setPointerDragPreview(null)
        requestAnimationFrame(() => {
          suppressNextClickRef.current = false
        })
      }
    }

    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", endDrag)
    window.addEventListener("pointercancel", endDrag)
    return () => {
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", endDrag)
      window.removeEventListener("pointercancel", endDrag)
    }
  }, [moveUidsRelativeToTarget])

  const handleReset = () => {
    if (isBusy) return
    setItems(createInitialItems(doc, numPages))
    setSelectedUids(new Set())
    setAnchorUid(null)
    setStatusMessage(null)
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex flex-col bg-background text-foreground backdrop-fade"
      role="dialog"
      aria-modal="true"
      aria-label={`Organize Pages — ${doc.name}`}
    >
      {/* Unified Single Studio Header */}
      <header className="flex items-center justify-between gap-3 border-b border-border bg-card px-4 h-12 shrink-0">
        {/* Left: Back + Title + Count / Selection pill */}
        <div className="flex min-w-0 items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Close Page Organizer"
            title="Back to reader (Esc)"
            className="flex items-center gap-1.5 rounded-lg border border-border bg-secondary/70 px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
          >
            <ArrowLeftIcon size={13} />
            <span>Back</span>
          </button>

          <h2 className="hidden sm:block truncate text-[13px] font-semibold text-foreground pl-1">
            Organize Pages
          </h2>

          {selectedUids.size > 0 ? (
            <div className="flex items-center gap-1 rounded-md border border-primary/35 bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary shrink-0 tabular-nums">
              <span>{selectedUids.size} selected</span>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setSelectedUids(new Set())
                  setAnchorUid(null)
                }}
                title="Clear selection"
                className="ml-0.5 rounded px-1 text-[11px] hover:bg-primary/15 transition-colors"
              >
                Clear
              </button>
            </div>
          ) : (
            <span className="rounded-md border border-border bg-secondary/70 px-2 py-0.5 text-[11px] font-mono text-muted-foreground shrink-0 tabular-nums">
              {items.length} page{items.length === 1 ? "" : "s"}
            </span>
          )}
        </div>

        {/* Center: Contextual Page Actions */}
        <div className="flex items-center justify-center gap-1.5 min-w-0">
          {selectedUids.size === 0 ? (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleInsertPdfs()}
                className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted disabled:opacity-50"
              >
                <PlusIcon size={12} className="text-primary" />
                <span>Insert PDF…</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setSplitResults([])
                  setShowSplitDialog(true)
                }}
                className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted disabled:opacity-50"
              >
                <SplitViewIcon size={12} className="text-primary" />
                <span>Split by Range…</span>
              </button>

              <button
                type="button"
                disabled={isBusy || items.length === 0}
                onClick={() => {
                  setSelectedUids(new Set(items.map((it) => it.uid)))
                  if (items[0]) setAnchorUid(items[0].uid)
                }}
                className="rounded-lg px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
              >
                Select All
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => rotateSelected(270)}
                title="Rotate selected left 90°"
                className="flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
              >
                <RotateCcwIcon size={12} />
                <span className="hidden md:inline">Rotate Left</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => rotateSelected(90)}
                title="Rotate selected right 90°"
                className="flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
              >
                <RotateCwIcon size={12} />
                <span className="hidden md:inline">Rotate Right</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleExtractSelected()}
                className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted disabled:opacity-40"
              >
                <ScissorsIcon size={12} />
                <span className="hidden sm:inline">Extract…</span>
              </button>

              <button
                type="button"
                disabled={isBusy || items.length - selectedUids.size < 1}
                onClick={deleteSelected}
                title={
                  items.length - selectedUids.size < 1
                    ? "At least one page must remain"
                    : "Delete selected pages"
                }
                className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger)]/10 disabled:opacity-40"
              >
                <TrashIcon size={12} />
                <span>Delete</span>
              </button>
            </>
          )}
        </div>

        {/* Right: Reset (when changed) + Replace + Primary Save CTA */}
        <div className="flex items-center gap-2 shrink-0">
          {stats.hasChanges && (
            <button
              type="button"
              disabled={isBusy}
              onClick={handleReset}
              className="flex items-center gap-1 rounded-lg border border-border bg-secondary px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
              title="Reset to original document order"
            >
              <RefreshIcon size={11} />
              <span className="hidden lg:inline">Reset</span>
            </button>
          )}

          <button
            type="button"
            disabled={isBusy || items.length === 0}
            onClick={() => setShowReplaceConfirm(true)}
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:border-[var(--status-danger)]/50 hover:bg-[var(--status-danger)]/10 hover:text-[var(--status-danger)] disabled:opacity-50"
          >
            Replace Current…
          </button>

          <button
            type="button"
            disabled={isBusy || items.length === 0}
            onClick={() => void handleSaveAsNew()}
            className="flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-[11.5px] font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <DownloadIcon size={12} />
            <span>Save As New PDF…</span>
          </button>
        </div>
      </header>

      {/* Main Thumbnail Grid */}
      <div
        ref={gridScrollRef}
        className="relative flex-1 overflow-y-auto overscroll-contain p-6"
      >
        <div className="mx-auto grid max-w-[1440px] grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {items.map((item, idx) => {
            const isSelected = selectedUids.has(item.uid)
            const isDragged = draggedUids.has(item.uid)
            const previewRotation = normalizeDegrees(
              (item.isInserted ? 0 : currentRotation) + item.rotationDelta,
            )

            return (
              <div
                key={item.uid}
                data-organizer-page-uid={item.uid}
                data-organizer-index={idx}
                data-selected={isSelected ? "true" : "false"}
                onPointerDown={(e) => {
                  if (e.button !== 0 || isBusy) return
                  if (
                    (e.target as HTMLElement | null)?.closest(
                      "[data-organizer-action]",
                    )
                  ) {
                    return
                  }
                  e.preventDefault()
                  dragSessionRef.current = {
                    uid: item.uid,
                    index: idx,
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    active: false,
                    draggedUids: new Set(),
                  }
                }}
                onClick={(e) => {
                  if (suppressNextClickRef.current) return
                  if (e.shiftKey) selectByClick(idx, "shift")
                  else if (e.ctrlKey || e.metaKey) selectByClick(idx, "ctrl")
                  else selectByClick(idx, "single")
                }}
                className={`group relative flex flex-col items-center rounded-xl border p-2.5 transition-[border-color,background-color,box-shadow,transform,opacity] duration-150 select-none ${
                  isDragged
                    ? "border-dashed border-primary bg-primary/8 opacity-35 scale-[0.97] cursor-grabbing"
                    : isSelected
                      ? "border-primary bg-primary/8 ring-2 ring-primary/35 cursor-grab"
                      : "border-border/80 bg-card hover:border-primary/45 cursor-grab"
                }`}
              >
                {/* Top Badges & Hover Quick Actions */}
                <div className="mb-1.5 flex w-full items-center justify-between gap-1 text-[11px]">
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono font-semibold tabular-nums ${
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : "bg-secondary text-foreground"
                    }`}
                  >
                    #{idx + 1}
                  </span>

                  <div className="flex items-center gap-1">
                    {item.rotationDelta !== 0 && (
                      <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-primary">
                        +{item.rotationDelta}°
                      </span>
                    )}
                    {item.isInserted && (
                      <span
                        title={`Inserted from ${item.sourceName} (page ${item.sourcePageNumber})`}
                        className="flex items-center gap-0.5 rounded bg-secondary px-1.5 py-0.5 font-medium text-primary border border-primary/30"
                      >
                        <MergeIcon size={9} />
                        Added
                      </span>
                    )}
                    <div
                      data-organizer-action="true"
                      className="flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity items-center gap-0.5 rounded-md border border-border/80 bg-background/90 px-0.5 py-0.5 shadow-xs"
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          rotateSingle(item.uid, 270)
                        }}
                        title="Rotate page left"
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <RotateCcwIcon size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          rotateSingle(item.uid, 90)
                        }}
                        title="Rotate page right"
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <RotateCwIcon size={12} />
                      </button>
                      {items.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            deleteSingle(item.uid)
                          }}
                          title="Delete page"
                          className="rounded p-1 text-muted-foreground hover:bg-[var(--status-danger)]/15 hover:text-[var(--status-danger)]"
                        >
                          <TrashIcon size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Thumbnail (pointer-events-none so the full card drags effortlessly) */}
                <div className="pointer-events-none flex w-full items-center justify-center py-1">
                  <PageThumbnail
                    docId={item.sourceDocId}
                    index={item.sourcePageNumber - 1}
                    rotation={previewRotation}
                    selected={isSelected}
                    active={isSelected}
                    maxWidth={146}
                    maxHeight={184}
                    hideLabel
                    path={item.isInserted ? item.sourcePath : undefined}
                    onClick={() => {}}
                  />
                </div>

                {/* Minimal Clean Page Footer */}
                <div
                  className="mt-1.5 flex w-full items-center justify-center gap-1.5 truncate px-1 py-0.5 text-[11px] text-muted-foreground tabular-nums"
                  title={
                    item.isInserted
                      ? `${item.sourceName} · Source page ${item.sourcePageNumber}`
                      : `Original page ${item.sourcePageNumber}`
                  }
                >
                  <span className="font-medium text-foreground/85">
                    Page {idx + 1}
                  </span>
                  {item.isInserted ? (
                    <span className="text-[11px] text-primary/80">
                      (src p.{item.sourcePageNumber})
                    </span>
                  ) : item.oldPage !== idx + 1 ? (
                    <span className="text-[11px] text-muted-foreground/80">
                      (was p.{item.oldPage})
                    </span>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>

        {/* Floating Cursor Drag Preview */}
        {pointerDragPreview && (
          <div
            className="pointer-events-none fixed z-[130] -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1.5 rounded-xl border border-primary/80 bg-card/95 px-4 py-3 shadow-2xl ring-2 ring-primary/35 backdrop-blur-md rotate-[1.5deg] scale-105"
            style={{
              left: pointerDragPreview.clientX,
              top: pointerDragPreview.clientY,
            }}
          >
            <span className="rounded bg-primary px-2 py-0.5 font-mono text-[11px] font-semibold text-primary-foreground tabular-nums">
              Page #{pointerDragPreview.index + 1}
            </span>
            {pointerDragPreview.count > 1 && (
              <span className="text-[11px] font-medium text-foreground">
                +{pointerDragPreview.count - 1} more selected
              </span>
            )}
          </div>
        )}

        {/* Floating Status Toast */}
        {statusMessage && (
          <div
            role="status"
            className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[88] flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs shadow-2xl backdrop-blur-md toast-slide-up ${
              statusMessage.isError
                ? "border-[var(--status-danger)]/35 bg-card/95 text-[var(--status-danger)]"
                : "border-border bg-card/95 text-foreground"
            }`}
          >
            {statusMessage.isError ? (
              <AlertCircleIcon size={13} className="shrink-0" />
            ) : (
              <InfoIcon size={13} className="shrink-0 text-primary" />
            )}
            <span>{statusMessage.text}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="rounded p-0.5 opacity-60 hover:opacity-100 shrink-0"
              aria-label="Dismiss status message"
            >
              <XIcon size={11} />
            </button>
          </div>
        )}

        {/* Busy Overlay */}
        {isBusy && (
          <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/45">
            <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-5 py-3.5 text-xs font-medium text-foreground shadow-2xl modal-pop">
              <LoaderIcon size={16} className="spin-slow text-primary" />
              <span>{busyLabel}</span>
            </div>
          </div>
        )}
      </div>

      {/* Split by Range Sub-Dialog */}
      {showSplitDialog && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 px-4 backdrop-fade"
          onClick={() => !isBusy && setShowSplitDialog(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Split PDF by Range"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Split PDF by Page Ranges
                </h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Splits the source PDF ({numPages} page
                  {numPages === 1 ? "" : "s"}) into separate files.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSplitDialog(false)}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Close Split Dialog"
              >
                <XIcon size={14} />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="organizer-split-ranges"
                  className="block text-[11px] font-medium text-foreground"
                >
                  Page ranges (comma-separated)
                </label>
                <input
                  id="organizer-split-ranges"
                  type="text"
                  value={splitRangeText}
                  onChange={(e) => setSplitRangeText(e.target.value)}
                  placeholder="e.g. 1-3, 4-8"
                  className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-xs text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-ring"
                />
                {parsedSplit.error ? (
                  <p className="mt-1 text-[11px] text-[var(--status-danger)]">
                    {parsedSplit.error}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Will create {parsedSplit.summary}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="organizer-split-basename"
                  className="block text-[11px] font-medium text-foreground"
                >
                  Output filename prefix
                </label>
                <input
                  id="organizer-split-basename"
                  type="text"
                  value={splitBaseName}
                  onChange={(e) => setSplitBaseName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-ring"
                />
              </div>

              <div>
                <label
                  htmlFor="organizer-split-dir"
                  className="block text-[11px] font-medium text-foreground"
                >
                  Destination folder
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    id="organizer-split-dir"
                    type="text"
                    value={splitOutputDir}
                    onChange={(e) => setSplitOutputDir(e.target.value)}
                    placeholder="Choose output folder…"
                    className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-ring"
                  />
                  <button
                    type="button"
                    onClick={() => void handleBrowseSplitFolder()}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                  >
                    <FolderIcon size={13} />
                    Browse…
                  </button>
                </div>
              </div>

              {splitResults.length > 0 && (
                <div className="rounded-lg border border-border bg-secondary/70 p-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                    <CheckIcon size={12} className="text-[var(--status-success)]" />
                    Generated {splitResults.length} file
                    {splitResults.length === 1 ? "" : "s"}
                  </div>
                  <div className="mt-1.5 max-h-28 space-y-1 overflow-y-auto overscroll-contain">
                    {splitResults.map((path) => (
                      <button
                        key={path}
                        type="button"
                        onClick={() => {
                          void onOpenOutputDoc(path, false)
                          setShowSplitDialog(false)
                          onClose()
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[11px] text-foreground hover:bg-muted"
                      >
                        <span className="truncate font-mono">
                          {getBaseNameFromPath(path)}
                        </span>
                        <span className="shrink-0 text-primary font-medium">
                          Open
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSplitDialog(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Close
              </button>
              <button
                type="button"
                disabled={Boolean(parsedSplit.error) || isBusy}
                onClick={() => void handleRunSplit()}
                className="flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <SplitViewIcon size={13} />
                Split PDF…
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Replace Confirmation Sub-Dialog */}
      {showReplaceConfirm && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 px-4 backdrop-fade"
          onClick={() => !isBusy && setShowReplaceConfirm(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Replace Current PDF"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--status-danger)]/12 text-[var(--status-danger)]">
                <AlertCircleIcon size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">
                  Replace Current PDF?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  This will overwrite{" "}
                  <span className="font-medium text-foreground">{doc.name}</span>{" "}
                  on disk with the new {items.length}-page sequence (originally{" "}
                  {numPages} page{numPages === 1 ? "" : "s"}).
                </p>
                {doc.path && (
                  <p className="mt-1.5 truncate rounded border border-border bg-secondary/60 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                    {doc.path}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowReplaceConfirm(false)}
                className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
              >
                Keep Editing
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleReplaceCurrent()}
                className="rounded-lg bg-[var(--status-danger)] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                Replace PDF on Disk
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default PageOrganizerModal
