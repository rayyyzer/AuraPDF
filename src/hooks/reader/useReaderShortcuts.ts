import { useEffect, useRef } from "react"
import type { AnnotateTool } from "./useReaderAnnotations"
import type { TextSelection } from "../../services/pdf/text"
import type { TabState, ViewMode } from "../../types"

export interface ReaderShortcutHandlers {
  keyboardActive: boolean
  docId: string | undefined
  tabs: TabState[]
  activeTabIdx: number
  page: number
  actualNumPages: number
  isProReaderMode: boolean
  showPalette: boolean
  paletteIdx: number
  filteredCmds: { action: () => void }[]
  showSearch: boolean
  showThumbs: boolean
  thumbsTab: "pages" | "bookmarks"
  showDocInfo: boolean
  showSignatureModal: boolean
  showSaveFormModal: boolean
  showMore: boolean
  showViewMenu: boolean
  showZoomMenu: boolean
  showAnnotateMenu: boolean
  activeTool: AnnotateTool
  textSelection: TextSelection | null
  pageInputRef: React.RefObject<HTMLInputElement | null>
  paletteRef: React.RefObject<HTMLInputElement | null>
  bottomReveal: () => void
  topReveal: () => void
  topToggleManual: () => void
  bottomToggleManual: () => void
  setProReaderMode: (next: boolean | ((prev: boolean) => boolean)) => void
  toggleProReaderMode: () => void
  toggleFullscreen: () => Promise<void> | void
  onTabChange: (idx: number) => void
  onTabClose: (idx: number) => void
  setShowPalette: (show: boolean) => void
  setPaletteQuery: (q: string) => void
  setPaletteIdx: React.Dispatch<React.SetStateAction<number>>
  handleOpenAnotherPdf: () => void
  setShowPrintPreview: (show: boolean) => void
  openSearch: () => void
  closeSearch: () => void
  zoomIn: () => void
  zoomOut: () => void
  handleFit: (mode: "page" | "width" | "actual") => Promise<boolean>
  setViewMode: (mode: ViewMode) => void
  undoAnnotations: (docId: string) => void
  redoAnnotations: (docId: string) => void
  goHistoryBack: () => void
  goHistoryForward: () => void
  nextPage: () => void
  prevPage: () => void
  jumpPage: (n: number) => void
  rotate: () => void
  toggleBookmark: () => void
  setShowThumbs: React.Dispatch<React.SetStateAction<boolean>>
  setThumbsTab: (tab: "pages" | "bookmarks") => void
  setShowSignatureModal: (show: boolean) => void
  createSelectionAnnotation: (
    kind: "highlight" | "underline" | "strikethrough" | "note",
  ) => void
  setActiveTool: React.Dispatch<React.SetStateAction<AnnotateTool>>
  setShowSaveFormModal: (show: boolean) => void
  setConfirmOverwriteForm: (confirm: boolean) => void
  setShowDocInfo: (show: boolean) => void
  closeAllMenus: () => void
  clearSelection: () => void
}

export function useReaderShortcuts(handlers: ReaderShortcutHandlers) {
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented) return
      const h = handlersRef.current
      if (!h.keyboardActive) return
      const targetEl = e.target as HTMLElement | null
      const tag = targetEl?.tagName
      const inInput =
        tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
      const inSeparator = targetEl?.getAttribute?.("role") === "separator"

      if ((e.metaKey || e.ctrlKey) && e.key === "Tab") {
        e.preventDefault()
        if (h.tabs.length > 1) {
          const nextIdx = e.shiftKey
            ? (h.activeTabIdx - 1 + h.tabs.length) % h.tabs.length
            : (h.activeTabIdx + 1) % h.tabs.length
          h.onTabChange(nextIdx)
        }
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w") {
        e.preventDefault()
        h.onTabClose(h.activeTabIdx)
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        h.setShowPalette(true)
        h.setPaletteQuery("")
        h.setPaletteIdx(0)
        setTimeout(() => h.paletteRef.current?.focus(), 50)
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
        e.preventDefault()
        h.bottomReveal()
        if (h.pageInputRef.current) {
          h.pageInputRef.current.focus()
          h.pageInputRef.current.select()
        } else {
          h.setShowPalette(true)
          h.setPaletteQuery(String(h.page))
          setTimeout(() => h.paletteRef.current?.focus(), 50)
        }
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "o") {
        e.preventDefault()
        h.handleOpenAnotherPdf()
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
        e.preventDefault()
        h.setShowPrintPreview(true)
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault()
        h.openSearch()
        return
      }

      if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault()
        h.zoomIn()
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "-") {
        e.preventDefault()
        h.zoomOut()
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault()
        void h.handleFit(e.shiftKey ? "width" : "page")
        return
      }

      if ((e.metaKey || e.ctrlKey) && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault()
        const modes: Record<string, ViewMode> = {
          "1": "single",
          "2": "two-page",
          "3": "continuous",
          "4": "two-page-continuous",
        }
        h.setViewMode(modes[e.key])
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && !inInput) {
        const nativeSelected = window.getSelection()?.toString().trim()
        if (!nativeSelected && h.textSelection?.text) {
          e.preventDefault()
          void navigator.clipboard?.writeText(h.textSelection.text)
          return
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault()
        if (h.docId) {
          if (e.shiftKey) h.redoAnnotations(h.docId)
          else h.undoAnnotations(h.docId)
        }
        return
      }

      if (h.showPalette) {
        if (e.key === "ArrowDown") {
          e.preventDefault()
          h.setPaletteIdx((i) => Math.min(h.filteredCmds.length - 1, i + 1))
        } else if (e.key === "ArrowUp") {
          e.preventDefault()
          h.setPaletteIdx((i) => Math.max(0, i - 1))
        } else if (e.key === "Enter") {
          e.preventDefault()
          h.filteredCmds[h.paletteIdx]?.action()
          h.setShowPalette(false)
        } else if (e.key === "Escape") {
          h.setShowPalette(false)
        }
        return
      }

      if (inInput || inSeparator) return

      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault()
        h.goHistoryBack()
        return
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault()
        h.goHistoryForward()
        return
      }

      switch (e.key) {
        case "ArrowRight":
        case "ArrowDown":
          h.nextPage()
          break
        case "ArrowLeft":
        case "ArrowUp":
          h.prevPage()
          break
        case "Home":
          e.preventDefault()
          h.jumpPage(1)
          break
        case "End":
          e.preventDefault()
          h.jumpPage(h.actualNumPages)
          break
        case "r":
        case "R":
          h.rotate()
          break
        case "f":
        case "F":
          h.toggleProReaderMode()
          break
        case "b":
        case "B":
          h.toggleBookmark()
          break
        case "p":
        case "P":
          h.setShowThumbs((v) => !(v && h.thumbsTab === "pages"))
          h.setThumbsTab("pages")
          break
        case "h":
        case "H":
          if (h.textSelection) h.createSelectionAnnotation("highlight")
          else
            h.setActiveTool((t) => (t === "highlight" ? "select" : "highlight"))
          break
        case "u":
        case "U":
          if (h.textSelection) h.createSelectionAnnotation("underline")
          break
        case "s":
        case "S":
          if (h.textSelection) h.createSelectionAnnotation("strikethrough")
          break
        case "v":
        case "V":
          h.setActiveTool("select")
          break
        case "d":
        case "D":
          h.setActiveTool((t) => (t === "pen" ? "select" : "pen"))
          break
        case "n":
        case "N":
          h.setActiveTool((t) => (t === "note" ? "select" : "note"))
          break
        case "e":
        case "E":
          h.setActiveTool((t) => (t === "eraser" ? "select" : "eraser"))
          break
        case "\\":
          e.preventDefault()
          h.topToggleManual()
          h.bottomToggleManual()
          break
        case "F11":
          e.preventDefault()
          void h.toggleFullscreen()
          break
        case "Escape":
          e.preventDefault()
          if (h.showSaveFormModal) {
            h.setShowSaveFormModal(false)
            h.setConfirmOverwriteForm(false)
          } else if (h.showSignatureModal) {
            h.setShowSignatureModal(false)
          } else if (h.showDocInfo) {
            h.setShowDocInfo(false)
          } else if (h.showPalette) {
            h.setShowPalette(false)
          } else if (
            h.showMore ||
            h.showViewMenu ||
            h.showZoomMenu ||
            h.showAnnotateMenu
          ) {
            h.closeAllMenus()
          } else if (h.showSearch) {
            h.closeSearch()
          } else if (h.textSelection) {
            h.clearSelection()
          } else if (h.activeTool !== "select") {
            h.setActiveTool("select")
          } else if (h.isProReaderMode) {
            h.setProReaderMode(false)
            h.topReveal()
            h.bottomReveal()
          }
          break
      }
    }

    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}
