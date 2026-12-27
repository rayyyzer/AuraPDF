import { useState, useEffect, useRef } from "react"
import type { Doc } from "../../types"

import { useAppStore } from "../../stores/useAppStore"
import { useShallow } from "zustand/react/shallow"
import { openLocalPdfs } from "../../services/tauri"
import { db, normalizeDocumentPath } from "../../services/db"
import { NativePdfEngine } from "../../services/pdf/engine"
import {
  formatPdfImportFailure,
  importPdfFiles,
} from "../../services/pdf/import"
import FolderDialog from "./FolderDialog"
import {
  formatFileSize,
  formatLastOpened,
  formatPageCount,
  isEncryptedDocument,
  parseSizeToBytes,
  resolveDocFolderId,
  stripPdfExtension,
} from "../../utils/documentMetadata"
import {
  SearchIcon,
  GridIcon,
  ListIcon,
  SortIcon,
  StarIcon,
  MoreHorizontalIcon,
  FolderIcon,
  FileTextIcon,
  PlusIcon,
  ClockIcon,
  ArrowLeftIcon,
  XIcon,
  ChevronDownIcon,
  CheckIcon,
  LockIcon,
} from "../../icons"
import { PageThumbnail } from "../reader/PageThumbnail"

interface Props {
  onOpenDoc: (doc: Doc) => void
  filter?: "all" | "recent" | "favorites" | string
  selectedIds: Set<string>
  onToggleSelected: (id: string) => void
  onSelectIds: (ids: string[], mode?: "add" | "replace") => void
  onNewFolder: () => void
  onOpenFolder: (id: string) => void
  onDeleteDocument: (id: string) => Promise<void>
}

export default function Library({
  onOpenDoc,
  filter = "all",
  selectedIds,
  onToggleSelected,
  onSelectIds,
  onNewFolder,
  onOpenFolder,
  onDeleteDocument,
}: Props) {
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid")
  const [search, setSearch] = useState("")
  const [sortBy, setSortBy] = useState<"name" | "date" | "size">("date")
  const [showSort, setShowSort] = useState(false)
  const [contextDoc, setContextDoc] = useState<string | null>(null)
  const [renameFolder, setRenameFolder] = useState<{
    id: string
    name: string
  } | null>(null)
  const [importing, setImporting] = useState(false)
  const [importMessage, setImportMessage] = useState<string | null>(null)
  const [encryptedIds, setEncryptedIds] = useState<ReadonlySet<string>>(() =>
    NativePdfEngine.getEncryptedDocumentIds(),
  )
  const [readerProgress, setReaderProgress] = useState<Record<string, number>>({})
  const isSelectionMode = selectedIds.size > 0
  const lastSelectedIdRef = useRef<string | null>(null)
  const filteredRef = useRef<Doc[]>([])

  useEffect(() => {
    if (selectedIds.size === 0) {
      lastSelectedIdRef.current = null
    }
  }, [selectedIds.size])

  useEffect(() => {
    return NativePdfEngine.subscribeEncryptedDocuments(() => {
      setEncryptedIds(new Set(NativePdfEngine.getEncryptedDocumentIds()))
    })
  }, [])

  const {
    documents,
    folders,
    confirmBeforeDeleting,
    saveDocument,
    saveDocuments,
    toggleFavorite,
    setDocumentFolder,
    renameFolder: renameFolderAction,
    deleteFolder,
  } = useAppStore(
    useShallow((state) => ({
      documents: state.documents,
      folders: state.folders,
      confirmBeforeDeleting: state.confirmBeforeDeleting,
      saveDocument: state.saveDocument,
      saveDocuments: state.saveDocuments,
      toggleFavorite: state.toggleFavorite,
      setDocumentFolder: state.setDocumentFolder,
      renameFolder: state.renameFolder,
      deleteFolder: state.deleteFolder,
    })),
  )

  const currentFolder = folders.find((folder) => folder.id === filter)

  useEffect(() => {
    let active = true
    db.getAllReaderProgress()
      .then((map) => {
        if (active) setReaderProgress(map)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [documents])

  async function handleImportPdf() {
    try {
      setImportMessage(null)
      setImporting(true)
      const selected = await openLocalPdfs()
      if (selected.length === 0) return

      if (currentFolder) {
        // Adding into a specific folder
        const result = await importPdfFiles(selected, documents, {
          folderId: currentFolder.id,
          folderName: currentFolder.name,
        })
        for (const file of result.skipped) {
          const existing = documents.find(
            (doc) => (doc.path || doc.id) === file.path,
          )
          if (existing && existing.folderId !== currentFolder.id) {
            await setDocumentFolder(existing.id, currentFolder.id)
          }
        }
        if (result.imported.length > 0) await saveDocuments(result.imported)
        const total = result.imported.length + result.skipped.length
        const failureDetails = result.failures[0]
          ? ` · ${formatPdfImportFailure(result.failures[0].error)}`
          : ""
        setImportMessage(
          `Added ${total} PDF${total === 1 ? "" : "s"} to ${currentFolder.name}${
            result.failures.length ? ` · ${result.failures.length} failed${failureDetails}` : ""
          }`,
        )
        return
      }

      if (filter === "favorites") {
        // Adding to Favorites directly
        const result = await importPdfFiles(selected, documents, {
          favorite: true,
        })
        for (const file of result.skipped) {
          const existing = documents.find(
            (doc) => (doc.path || doc.id) === file.path,
          )
          if (existing && !existing.favorite) {
            await saveDocument({ ...existing, favorite: true })
          }
        }
        if (result.imported.length > 0) await saveDocuments(result.imported)
        const total = result.imported.length + result.skipped.length
        const failureDetails = result.failures[0]
          ? ` · ${formatPdfImportFailure(result.failures[0].error)}`
          : ""
        setImportMessage(
          `Added ${total} PDF${total === 1 ? "" : "s"} to Favorites${
            result.failures.length ? ` · ${result.failures.length} failed${failureDetails}` : ""
          }`,
        )
        return
      }

      // Default: Add to Library
      const result = await importPdfFiles(selected, documents)
      if (result.imported.length > 0) await saveDocuments(result.imported)
      const failureDetails = result.failures[0]
        ? ` · ${formatPdfImportFailure(result.failures[0].error)}`
        : ""
      setImportMessage(
        `Added ${result.imported.length} PDF${
          result.imported.length === 1 ? "" : "s"
        } to Library${
          result.failures.length ? ` · ${result.failures.length} failed${failureDetails}` : ""
        }`,
      )
    } catch (e: any) {
      console.error("Failed to import PDF", e)
      const errorMsg = import.meta.env.DEV
        ? ` (Dev: ${e?.message || String(e)})`
        : ""
      setImportMessage(`PDF could not be imported.${errorMsg}`)
    } finally {
      setImporting(false)
    }
  }

  const query = search.trim().toLowerCase()

  // Multi-attribute search and category filtering
  const filtered = documents
    .filter((d) => {
      // Don't show direct opens that aren't in library unless search is active
      if (d.inLibrary === false && !query) return false

      const matchSearch =
        !query ||
        d.name.toLowerCase().includes(query) ||
        (d.path && d.path.toLowerCase().includes(query)) ||
        (d.excerpt && d.excerpt.toLowerCase().includes(query)) ||
        (d.tags && d.tags.some((t) => t.toLowerCase().includes(query))) ||
        (d.folder && d.folder.toLowerCase().includes(query)) ||
        (d.folderId &&
          folders.find((f) => f.id === d.folderId)?.name.toLowerCase().includes(query))

      if (!matchSearch) return false

      const resolvedFolderId = resolveDocFolderId(d, folders)
      if (filter === "favorites") return d.favorite
      if (filter === "recent") return true
      if (filter === "__unfiled__") return !resolvedFolderId
      if (filter !== "all" && filter !== "__folders__") {
        return resolvedFolderId === filter
      }

      return true
    })
    .sort((a, b) => {
      if (filter === "recent" || sortBy === "date") {
        return (
          new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime()
        )
      }
      if (sortBy === "name") return a.name.localeCompare(b.name)
      if (sortBy === "size") return parseSizeToBytes(b.size) - parseSizeToBytes(a.size)
      return 0
    })

  filteredRef.current = filtered

  function handleSelectDoc(id: string, shiftKey: boolean) {
    if (shiftKey && lastSelectedIdRef.current) {
      const anchorIdx = filtered.findIndex(
        (d) => d.id === lastSelectedIdRef.current,
      )
      const targetIdx = filtered.findIndex((d) => d.id === id)
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const start = Math.min(anchorIdx, targetIdx)
        const end = Math.max(anchorIdx, targetIdx)
        onSelectIds(
          filtered.slice(start, end + 1).map((d) => d.id),
          "add",
        )
        lastSelectedIdRef.current = id
        return
      }
    }
    onToggleSelected(id)
    lastSelectedIdRef.current = id
  }

  function handleCardClick(doc: Doc, e: React.MouseEvent) {
    if (isSelectionMode || (e.shiftKey && lastSelectedIdRef.current)) {
      if (e.shiftKey) {
        e.preventDefault()
        window.getSelection()?.removeAllRanges()
      }
      handleSelectDoc(doc.id, e.shiftKey)
      return
    }
    onOpenDoc(doc)
  }

  // Ctrl+A selects all currently visible/filtered documents when focus is not in an editable field.
  useEffect(() => {
    if (filter === "__folders__") return
    function onKeyDown(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.shiftKey ||
        e.key.toLowerCase() !== "a"
      ) {
        return
      }
      const isEditable = (el: EventTarget | null): boolean => {
        if (!(el instanceof HTMLElement)) return false
        const tag = el.tagName
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
          return true
        }
        return el.isContentEditable || Boolean(el.closest('[contenteditable="true"]'))
      }
      if (isEditable(e.target) || isEditable(document.activeElement)) return
      if (document.querySelector('[role="dialog"]')) return
      const visible = filteredRef.current
      if (visible.length === 0) return
      e.preventDefault()
      onSelectIds(
        visible.map((d) => d.id),
        "replace",
      )
      lastSelectedIdRef.current = visible[visible.length - 1]?.id ?? null
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [filter, onSelectIds])

  return (
    <div className="h-full flex flex-col bg-background min-w-0 overflow-hidden relative">
      {/* Contextual Header & Breadcrumb */}
      <div className="relative z-20 shrink-0 bg-background/95 backdrop-blur-md border-b border-border/80 px-4 md:px-6 lg:px-8 min-h-[52px] py-2.5 flex items-center">
        <div className="app-content-width flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 shrink-0">
            {currentFolder && (
              <button
                type="button"
                onClick={() => onOpenFolder("__folders__")}
                title="Back to all folders"
                aria-label="Back to all folders"
                className="flex items-center justify-center h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors group cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ArrowLeftIcon size={14} className="group-hover:-translate-x-0.5 transition-transform" />
              </button>
            )}
            <div className="flex items-center gap-2 min-w-0">
              {filter === "favorites" ? (
                <StarIcon
                  size={18}
                  className="text-amber-500 [.light_&]:text-amber-600 shrink-0"
                  filled
                />
              ) : currentFolder || filter === "__folders__" ? (
                <FolderIcon size={18} className="text-primary shrink-0" />
              ) : filter === "recent" ? (
                <ClockIcon size={18} className="text-primary shrink-0" />
              ) : (
                <FileTextIcon size={18} className="text-primary shrink-0" />
              )}
              <h1 className="hidden min-[820px]:block text-[14px] lg:text-[15px] font-semibold text-foreground tracking-tight whitespace-nowrap overflow-hidden text-ellipsis">
                {currentFolder
                  ? currentFolder.name
                  : filter === "favorites"
                    ? "Favorites"
                    : filter === "recent"
                      ? "Recent Documents"
                      : filter === "__folders__"
                        ? "Folders"
                        : "All Documents"}
              </h1>
              <span className="hidden lg:inline-flex text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--surface-subtle)] border border-border/75 text-muted-foreground tabular-nums whitespace-nowrap">
                {filter === "__folders__"
                  ? `${folders.length} folder${folders.length === 1 ? "" : "s"}`
                  : `${filtered.length} document${filtered.length === 1 ? "" : "s"}`}
              </span>
            </div>
          </div>

          {/* Search box */}
          <div className="relative ml-auto flex-1 max-w-[260px] min-w-[140px]">
            <SearchIcon
              size={12}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                currentFolder
                  ? `Search in ${currentFolder.name}...`
                  : filter === "favorites"
                    ? "Search in Favorites..."
                    : "Search title, tags, or text..."
              }
              className="w-full h-8 pl-8 pr-7 text-xs bg-card rounded-lg border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/35 focus:border-primary transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title="Clear search"
              >
                <XIcon size={11} />
              </button>
            )}
          </div>

          {/* Sort, view toggle, and primary action */}
          <div className="flex items-center gap-2 shrink-0">
            {filter !== "__folders__" && (
              <>
                {/* Sort Dropdown */}
                <div className="relative">
                  <button
                    type="button"
                    aria-expanded={showSort}
                    aria-haspopup="menu"
                    onClick={(e) => {
                      e.stopPropagation()
                      setShowSort(!showSort)
                    }}
                    className="flex items-center gap-1.5 h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground hover:bg-[var(--surface-elevated)] bg-card rounded-lg border border-border transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <SortIcon size={11} />
                    <span className="hidden md:inline">{sortBy === "date" ? "Recent" : sortBy === "name" ? "Title" : "Size"}</span>
                    <ChevronDownIcon size={10} />
                  </button>
                  {showSort && (
                    <div
                      role="menu"
                      className="dropdown-in absolute right-0 top-full mt-1.5 w-40 bg-card border border-border rounded-[10px] shadow-lg [.light_&]:shadow-[0_12px_32px_-8px_rgba(15,23,42,0.16)] z-30 py-1.5"
                    >
                      {(["date", "name", "size"] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSortBy(s)
                            setShowSort(false)
                          }}
                          className={`w-full text-left px-3 py-1.5 text-xs flex items-center justify-between transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-muted ${
                            sortBy === s
                              ? "bg-primary/[0.08] text-primary font-medium"
                              : "text-foreground hover:bg-muted"
                          }`}
                        >
                          <span>
                            {s === "date"
                              ? "Last opened"
                              : s === "name"
                                ? "Title (A–Z)"
                                : "File size"}
                          </span>
                          {sortBy === s && <CheckIcon size={12} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* View Toggle with sliding pill */}
                <div className="relative inline-flex items-center h-8 bg-[var(--surface-subtle)] rounded-lg border border-border p-0.5 shrink-0">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0.5 left-0.5 h-[26px] w-[26px] rounded-md bg-card border border-border/70 shadow-xs transition-transform duration-200 ease-[var(--ease-out)]"
                    style={{
                      transform:
                        viewMode === "list" ? "translateX(26px)" : "translateX(0px)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setViewMode("grid")}
                    aria-label="Grid view"
                    aria-pressed={viewMode === "grid"}
                    title="Grid view"
                    className={`relative z-10 h-[26px] w-[26px] flex items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      viewMode === "grid"
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <GridIcon size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("list")}
                    aria-label="List view"
                    aria-pressed={viewMode === "list"}
                    title="List view"
                    className={`relative z-10 h-[26px] w-[26px] flex items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      viewMode === "list"
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <ListIcon size={12} />
                  </button>
                </div>
              </>
            )}

            {importMessage && (
              <span className="hidden xl:inline text-[11px] text-primary font-medium whitespace-nowrap">
                {importMessage}
              </span>
            )}
            {filter === "__folders__" && (
              <button
                type="button"
                onClick={onNewFolder}
                className="flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg bg-secondary hover:bg-muted text-foreground transition-colors border border-border cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <PlusIcon size={12} />
                New Folder
              </button>
            )}
            <button
              type="button"
              onClick={handleImportPdf}
              disabled={importing}
              className="flex items-center gap-1.5 h-8 px-3.5 bg-primary text-primary-foreground text-xs font-medium rounded-lg hover:bg-primary/90 transition-colors shadow-xs cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-60"
            >
              {filter === "favorites" ? (
                <StarIcon size={12} filled />
              ) : (
                <PlusIcon size={12} />
              )}
              {importing
                ? "Adding..."
                : currentFolder
                  ? `Add to ${currentFolder.name}`
                  : filter === "favorites"
                    ? "Add to Favorites"
                    : "Add PDF"}
            </button>
          </div>
        </div>
      </div>

      {/* Compact horizontal filter chip strip for 1-click filtering */}
      {filter !== "__folders__" && (
        <div className="shrink-0 border-b border-border/60 bg-background/80 px-6 sm:px-8 py-2">
          <div
            role="tablist"
            aria-label="Filter library"
            className="app-content-width flex items-center gap-1.5 overflow-x-auto no-scrollbar"
          >
            {[
              { id: "all", label: "All" },
              { id: "favorites", label: "Favorites" },
              ...folders.map((f) => ({ id: f.id, label: f.name })),
            ].map((chip) => {
              const isChipActive = filter === chip.id
              return (
                <button
                  key={chip.id}
                  type="button"
                  role="tab"
                  aria-selected={isChipActive}
                  onClick={() => onOpenFolder(chip.id)}
                  className={`h-7 px-2.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isChipActive
                      ? "bg-primary/15 text-primary border-primary/35"
                      : "bg-[var(--surface-subtle)] text-muted-foreground hover:text-foreground border-border/70"
                  }`}
                >
                  {chip.label}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div
        className="flex-1 overflow-y-auto p-6 sm:p-8"
        onClick={() => {
          setContextDoc(null)
          setShowSort(false)
        }}
      >
        {filter === "__folders__" ? (
          <FolderOverview
            folders={folders}
            documents={documents}
            searchQuery={search}
            onOpenFolder={onOpenFolder}
            onRename={setRenameFolder}
            onDelete={async (id, name) => {
              if (
                confirmBeforeDeleting &&
                !window.confirm(
                  `Delete folder "${name}"? Documents inside will become unfiled.`,
                )
              )
                return
              await deleteFolder(id, name)
            }}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            search={search}
            filter={filter}
            currentFolder={currentFolder}
            onClearSearch={() => setSearch("")}
            onImport={handleImportPdf}
          />
        ) : viewMode === "grid" ? (
          <div
            key="library-grid"
            className="app-content-width grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5 view-enter"
          >
            {filtered.map((doc, idx) => (
              <div
                key={doc.id}
                className="stagger-rise"
                style={{ animationDelay: `${Math.min(idx * 30, 200)}ms` }}
              >
                <DocCard
                  doc={doc}
                  savedPage={
                    readerProgress[normalizeDocumentPath(doc.id).toLowerCase()]
                  }
                  encrypted={isEncryptedDocument(doc, encryptedIds)}
                  selected={selectedIds.has(doc.id)}
                  selectionMode={isSelectionMode}
                  showContext={contextDoc === doc.id}
                  onOpen={(e) => handleCardClick(doc, e)}
                  onSelect={(e) => {
                    if (e.shiftKey) window.getSelection()?.removeAllRanges()
                    handleSelectDoc(doc.id, e.shiftKey)
                  }}
                  onContext={(e) => {
                    e.stopPropagation()
                    setContextDoc(doc.id)
                  }}
                  onCloseContext={() => setContextDoc(null)}
                  onDeleteDocument={onDeleteDocument}
                  onToggleFavorite={() => void toggleFavorite(doc.id)}
                />
              </div>
            ))}
          </div>
        ) : (
          <div key="library-list" className="app-content-width space-y-1 view-enter">
            <div className="flex items-center gap-3 px-4 py-2 text-[11px] font-medium text-muted-foreground/75 uppercase tracking-[0.07em] border-b border-border/80 mb-2">
              <span className="w-4 shrink-0" />
              <span className="w-6 shrink-0 text-center">Fav</span>
              <span className="flex-1 min-w-0">Name</span>
              <span className="hidden md:block w-36 shrink-0 text-right whitespace-nowrap">Size & Pages</span>
              <span className="hidden lg:block w-28 shrink-0 text-right">Opened</span>
              <span className="w-8 shrink-0" />
            </div>
            {filtered.map((doc) => (
              <DocListRow
                key={doc.id}
                doc={doc}
                savedPage={
                  readerProgress[normalizeDocumentPath(doc.id).toLowerCase()]
                }
                encrypted={isEncryptedDocument(doc, encryptedIds)}
                selected={selectedIds.has(doc.id)}
                selectionMode={isSelectionMode}
                showContext={contextDoc === doc.id}
                onOpen={(e) => handleCardClick(doc, e)}
                onSelect={(e) => {
                  if (e.shiftKey) window.getSelection()?.removeAllRanges()
                  handleSelectDoc(doc.id, e.shiftKey)
                }}
                onContext={(e) => {
                  e.stopPropagation()
                  setContextDoc(doc.id)
                }}
                onCloseContext={() => setContextDoc(null)}
                onDeleteDocument={onDeleteDocument}
                onToggleFavorite={() => void toggleFavorite(doc.id)}
              />
            ))}
          </div>
        )}
      </div>



      {renameFolder && (
        <FolderDialog
          title="Rename folder"
          initialName={renameFolder.name}
          submitLabel="Rename"
          onCancel={() => setRenameFolder(null)}
          onSubmit={async (name) => {
            await renameFolderAction(renameFolder.id, name, renameFolder.name)
            setRenameFolder(null)
          }}
        />
      )}
    </div>
  )
}

function FolderOverview({
  folders,
  documents,
  searchQuery,
  onOpenFolder,
  onRename,
  onDelete,
}: {
  folders: { id: string; name: string }[]
  documents: Doc[]
  searchQuery?: string
  onOpenFolder: (id: string) => void
  onRename: (folder: { id: string; name: string }) => void
  onDelete: (id: string, name: string) => Promise<void>
}) {
  const query = (searchQuery || "").trim().toLowerCase()
  const visibleFolders = query
    ? folders.filter((f) => f.name.toLowerCase().includes(query))
    : folders

  return (
    <div>
      <div className="app-content-width grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {visibleFolders.map((folder) => {
          const count = documents.filter(
            (doc) =>
              doc.inLibrary !== false &&
              resolveDocFolderId(doc, folders) === folder.id,
          ).length
          return (
            <div
              key={folder.id}
              role="button"
              tabIndex={0}
              onClick={() => onOpenFolder(folder.id)}
              onKeyDown={(e) => {
                if (
                  (e.key === "Enter" || e.key === " ") &&
                  e.target === e.currentTarget
                ) {
                  e.preventDefault()
                  onOpenFolder(folder.id)
                }
              }}
              className="premium-card cursor-pointer rounded-xl border border-border/70 bg-card p-4 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="w-9 h-9 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary group-hover:scale-105 transition-transform">
                  <FolderIcon size={18} />
                </div>
                <div className="flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onRename(folder)
                    }}
                    className="rounded-lg px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      void onDelete(folder.id, folder.name)
                    }}
                    className="rounded-lg px-2 py-1 text-[11px] font-medium text-red-500 [.light_&]:text-red-600 hover:bg-red-500/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Delete
                  </button>
                </div>
              </div>
              <p className="mt-4 truncate text-[15px] font-semibold text-foreground group-hover:text-primary transition-colors">
                {folder.name}
              </p>
              <p className="mt-1 text-[12px] text-muted-foreground font-mono tabular-nums">
                {count} document{count === 1 ? "" : "s"}
              </p>
            </div>
          )
        })}
      </div>

      {visibleFolders.length === 0 && (
        <div className="flex flex-col items-center justify-center h-72 text-center fade-in">
          <div className="w-12 h-12 rounded-xl bg-[var(--surface-subtle)] border border-border/80 flex items-center justify-center mb-3 text-muted-foreground">
            <FolderIcon size={20} />
          </div>
          <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">
            {query ? `No folders matching "${query}"` : "No folders created yet"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground max-w-xs">
            {query
              ? "Try a different search term"
              : "Click 'New Folder' to create your first collection"}
          </p>
        </div>
      )}
    </div>
  )
}

function getDisplayTitle(name: string): string {
  return stripPdfExtension(name)
}

function DocCard({
  doc,
  savedPage,
  encrypted,
  selected,
  selectionMode,
  showContext,
  onOpen,
  onSelect,
  onContext,
  onCloseContext,
  onDeleteDocument,
  onToggleFavorite,
}: {
  doc: Doc
  savedPage?: number
  encrypted?: boolean
  selected: boolean
  selectionMode: boolean
  showContext: boolean
  onOpen: (e: React.MouseEvent) => void
  onSelect: (e: React.MouseEvent) => void
  onContext: (e: React.MouseEvent) => void
  onCloseContext: () => void
  onDeleteDocument: (id: string) => Promise<void>
  onToggleFavorite: () => void
}) {
  const displayTitle = getDisplayTitle(doc.name)
  const progressPct =
    savedPage && savedPage > 0 && doc.pages > 0
      ? Math.max(4, Math.min(100, Math.round((savedPage / doc.pages) * 100)))
      : 0

  return (
    <div
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault()
        onContext(e)
      }}
      className={`premium-card relative group rounded-xl border bg-card cursor-pointer ${
        selectionMode ? "select-none" : ""
      } ${showContext ? "z-30 border-primary/50" : ""} ${
        selected ? "border-primary ring-2 ring-primary/20" : "border-border/70"
      }`}
    >
      {/* Elevated Cover Thumbnail Stage */}
      <div className="h-48 flex items-center justify-center relative border-b-0 bg-gradient-to-b from-[var(--surface-subtle)] via-[color-mix(in_srgb,var(--surface-subtle)_50%,var(--card))] to-card rounded-t-xl overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_35%,rgba(255,255,255,0.04),transparent_70%)] [.light_&]:bg-[radial-gradient(ellipse_at_50%_35%,rgba(15,23,42,0.03),transparent_70%)]" />
        <div className="pointer-events-none relative rounded-[5px] [.light_&]:shadow-[0_6px_16px_-4px_rgba(15,23,42,0.16)] [.dark_&]:shadow-[0_10px_24px_-6px_rgba(0,0,0,0.55)] overflow-hidden transition-transform duration-300 ease-out group-hover:-translate-y-0.5 group-hover:scale-[1.02]">
          <PageThumbnail
            docId={doc.id}
            index={0}
            path={doc.path}
            maxWidth={128}
            maxHeight={154}
            hideLabel
            encrypted={encrypted}
            hideEncryptedBadge
            onClick={() => {}}
          />
        </div>
        {progressPct > 0 && (
          <div
            aria-label={`${progressPct}% read`}
            className="absolute inset-x-0 bottom-0 h-[2px] bg-transparent pointer-events-none"
          >
            <div
              className="h-full bg-primary rounded-r-full transition-[width] duration-300 ease-[var(--ease-out)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      {/* Select circle */}
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${doc.name}`}
        onClick={(e) => {
          e.stopPropagation()
          onSelect(e)
        }}
        className={`absolute top-2.5 left-2.5 z-10 w-5 h-5 rounded-full border flex items-center justify-center transition-[opacity,background-color,color,border-color] duration-150 ease-[var(--ease-micro)] cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          selected
            ? "bg-primary border-primary text-primary-foreground opacity-100 shadow-xs"
            : selectionMode
              ? "bg-card/85 border-border/90 opacity-65 group-hover:opacity-100 group-hover:border-primary/60 shadow-xs"
              : "bg-card/95 border-border opacity-0 group-hover:opacity-100 shadow-xs"
        }`}
      >
        {selected && <CheckIcon size={11} strokeWidth={2.25} />}
      </button>

      {/* Unified top-right quick actions & status cluster */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1"
      >
        {encrypted && (
          <span
            title="Password protected PDF"
            aria-label="Password protected"
            className="p-1 rounded-lg border border-primary/30 bg-card/95 text-primary shadow-xs"
          >
            <LockIcon size={12} />
          </span>
        )}
        <button
          type="button"
          aria-label={
            doc.favorite
              ? `Remove ${doc.name} from favorites`
              : `Add ${doc.name} to favorites`
          }
          title={doc.favorite ? "Favorited" : "Favorite"}
          onClick={(e) => {
            e.stopPropagation()
            onToggleFavorite()
          }}
          className={`p-1 rounded-lg border border-border/75 bg-card/95 shadow-xs transition-[opacity,background-color,color,border-color] duration-150 ease-[var(--ease-micro)] cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            doc.favorite
              ? "opacity-100 text-amber-500 [.light_&]:text-amber-600"
              : "opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-amber-500 [.light_&]:hover:text-amber-600"
          }`}
        >
          <StarIcon size={13} filled={doc.favorite} />
        </button>

        <div className="relative">
          <button
            type="button"
            aria-label={`Options for ${doc.name}`}
            aria-expanded={showContext}
            onClick={onContext}
            className={`p-1 rounded-lg border border-border/75 bg-card/95 shadow-xs transition-[opacity,background-color,color,border-color] duration-150 ease-[var(--ease-micro)] cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              showContext
                ? "opacity-100 text-foreground bg-muted"
                : "opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-foreground"
            }`}
          >
            <MoreHorizontalIcon size={13} />
          </button>
          {showContext && (
            <DocContextMenu
              doc={doc}
              onClose={onCloseContext}
              onDeleteDocument={onDeleteDocument}
            />
          )}
        </div>
      </div>

      {/* Info */}
      <div className="p-3">
        <p
          className="text-[13px] font-semibold leading-snug text-foreground group-hover:text-primary transition-colors truncate"
          title={doc.name}
        >
          {displayTitle}
        </p>
        <p className="text-[11px] text-muted-foreground mt-1 font-mono tabular-nums">
          {formatPageCount(doc.pages)} · {formatFileSize(doc.size)}
        </p>
        <div className="flex items-center justify-between gap-2 mt-1.5 text-[11px] text-muted-foreground">
          <span className="truncate tabular-nums">{formatLastOpened(doc.lastOpened)}</span>
          {doc.folder && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-border/80 bg-[var(--surface-subtle)] text-[11px] font-medium text-muted-foreground leading-none truncate max-w-[118px] shrink-0">
              <FolderIcon size={10} className="shrink-0" />
              <span className="truncate">{doc.folder}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function DocListRow({
  doc,
  savedPage,
  encrypted,
  selected,
  selectionMode,
  showContext,
  onOpen,
  onSelect,
  onContext,
  onCloseContext,
  onDeleteDocument,
  onToggleFavorite,
}: {
  doc: Doc
  savedPage?: number
  encrypted?: boolean
  selected: boolean
  selectionMode: boolean
  showContext: boolean
  onOpen: (e: React.MouseEvent) => void
  onSelect: (e: React.MouseEvent) => void
  onContext: (e: React.MouseEvent) => void
  onCloseContext: () => void
  onDeleteDocument: (id: string) => Promise<void>
  onToggleFavorite: () => void
}) {
  const progressPct =
    savedPage && savedPage > 0 && doc.pages > 0
      ? Math.max(4, Math.min(100, Math.round((savedPage / doc.pages) * 100)))
      : 0

  return (
    <div
      className={`group relative overflow-hidden flex items-center gap-3 px-4 py-2.5 rounded-xl border transition-colors duration-150 cursor-pointer ${
        selectionMode ? "select-none" : ""
      } ${showContext ? "z-30 overflow-visible" : ""} ${
        selected
          ? "bg-primary/[0.07] border-primary/40"
          : "border-transparent hover:bg-card hover:border-border/80 [.light_&]:hover:shadow-[0_1px_3px_rgba(15,23,42,0.05)]"
      }`}
      onClick={onOpen}
    >
      {/* Select circle */}
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${doc.name}`}
        onClick={(e) => {
          e.stopPropagation()
          onSelect(e)
        }}
        className={`w-4 h-4 rounded-full border shrink-0 transition-[opacity,background-color,color,border-color] flex items-center justify-center cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          selected
            ? "bg-primary border-primary text-primary-foreground opacity-100"
            : selectionMode
              ? "border-muted-foreground/45 bg-[var(--surface-subtle)] opacity-75 group-hover:opacity-100 group-hover:border-primary/70"
              : "border-border bg-[var(--surface-subtle)] opacity-45 group-hover:opacity-100 group-hover:border-primary/60"
        }`}
      >
        {selected && <CheckIcon size={10} strokeWidth={2.25} />}
      </button>

      {/* Favorite Button */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onToggleFavorite()
        }}
        aria-label={
          doc.favorite
            ? `Remove ${doc.name} from favorites`
            : `Add ${doc.name} to favorites`
        }
        title={doc.favorite ? "Favorited" : "Favorite"}
        className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          doc.favorite
            ? "text-amber-500 [.light_&]:text-amber-600 opacity-100"
            : "text-muted-foreground/60 hover:text-amber-500 [.light_&]:hover:text-amber-600 opacity-0 group-hover:opacity-100"
        }`}
      >
        <StarIcon size={13} filled={doc.favorite} />
      </button>

      {/* Micro-Thumbnail & Title */}
      <div className="flex-1 min-w-0 flex items-center gap-3">
        <div className="pointer-events-none shrink-0 w-6 h-8 rounded-sm shadow-xs flex items-center justify-center overflow-hidden">
          <PageThumbnail
            docId={doc.id}
            index={0}
            path={doc.path}
            maxWidth={24}
            maxHeight={32}
            hideLabel
            encrypted={encrypted}
            hideEncryptedBadge
            onClick={() => {}}
          />
        </div>
        <div className="min-w-0 flex-1">
          <span
            className="text-sm font-medium text-foreground group-hover:text-primary transition-colors truncate block"
            title={doc.name}
          >
            {getDisplayTitle(doc.name)}
          </span>
          {(doc.folder || encrypted) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
              {doc.folder && (
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground font-medium">
                  <FolderIcon size={11} className="shrink-0" />
                  <span className="truncate max-w-[180px]">{doc.folder}</span>
                </span>
              )}
              {encrypted && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary shrink-0">
                  <LockIcon size={10} />
                  Protected
                </span>
              )}
            </div>
          )}
          <div className="md:hidden mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground font-mono tabular-nums whitespace-nowrap">
            <span>{formatPageCount(doc.pages)} · {formatFileSize(doc.size)}</span>
          </div>
          {progressPct > 0 && (
            <div
              aria-label={`${progressPct}% read`}
              className="md:hidden mt-1.5 h-0.5 w-24 rounded-full bg-muted overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Size & Pages Tag */}
      <div className="hidden md:flex flex-col items-end gap-1.5 w-36 shrink-0">
        <span className="text-right text-xs text-muted-foreground font-mono tabular-nums whitespace-nowrap">
          {formatPageCount(doc.pages)} · {formatFileSize(doc.size)}
        </span>
        {progressPct > 0 && (
          <div
            aria-label={`${progressPct}% read`}
            className="h-0.5 w-full max-w-[120px] rounded-full bg-muted overflow-hidden"
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      {/* Date */}
      <span className="hidden lg:block w-28 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {formatLastOpened(doc.lastOpened)}
      </span>

      {/* Actions */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-8 shrink-0 flex items-center justify-end relative"
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onContext(e)
          }}
          aria-label={`Options for ${doc.name}`}
          aria-expanded={showContext}
          className={`p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-opacity cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            showContext ? "opacity-100 bg-muted text-foreground" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          <MoreHorizontalIcon size={14} />
        </button>
        {showContext && (
          <DocContextMenu
            doc={doc}
            onClose={onCloseContext}
            onDeleteDocument={onDeleteDocument}
          />
        )}
      </div>
    </div>
  )
}

function EmptyState({
  search,
  filter,
  currentFolder,
  onClearSearch,
  onImport,
}: {
  search: string
  filter: string
  currentFolder?: { id: string; name: string }
  onClearSearch: () => void
  onImport: () => void
}) {
  if (search) {
    return (
      <div className="flex flex-col items-center justify-center h-72 text-center fade-in">
        <div className="w-12 h-12 rounded-xl bg-[var(--surface-subtle)] border border-border/80 flex items-center justify-center mb-3 text-muted-foreground">
          <SearchIcon size={20} />
        </div>
        <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">
          No documents matching "{search}"
        </p>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          Try searching with different keywords, check for typos, or reset the filter.
        </p>
        <button
          type="button"
          onClick={onClearSearch}
          className="mt-4 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-secondary hover:bg-muted text-foreground transition-colors cursor-pointer border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Clear search filter
        </button>
      </div>
    )
  }

  if (filter === "favorites") {
    return (
      <div className="flex flex-col items-center justify-center h-72 text-center fade-in">
        <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-center mb-3 text-amber-500 [.light_&]:text-amber-600">
          <StarIcon size={20} filled />
        </div>
        <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">No favorites yet</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          Star any PDF in your library to pin it here, or import a document directly into favorites.
        </p>
        <button
          type="button"
          onClick={onImport}
          className="mt-4 flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors shadow-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <StarIcon size={12} filled />
          Add to Favorites
        </button>
      </div>
    )
  }

  if (currentFolder) {
    return (
      <div className="flex flex-col items-center justify-center h-72 text-center fade-in">
        <div className="w-12 h-12 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center mb-3 text-primary">
          <FolderIcon size={20} />
        </div>
        <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">
          "{currentFolder.name}" is empty
        </p>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          Add PDFs directly to this folder, or select documents in your library and move them here.
        </p>
        <button
          type="button"
          onClick={onImport}
          className="mt-4 flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors shadow-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <PlusIcon size={12} />
          Add PDF to Folder
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center justify-center h-72 text-center fade-in">
      <div className="w-12 h-12 rounded-xl bg-[var(--surface-subtle)] border border-border/80 flex items-center justify-center mb-3 text-muted-foreground">
        <FileTextIcon size={20} />
      </div>
      <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">Your library is empty</p>
      <p className="text-xs text-muted-foreground mt-1 max-w-xs">
        Add PDFs to your library to read, annotate, search, and organize them into collections.
      </p>
      <button
        type="button"
        onClick={onImport}
        className="mt-4 flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors shadow-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <PlusIcon size={12} />
        Add PDF
      </button>
    </div>
  )
}

function DocContextMenu({
  doc,
  onClose,
  onDeleteDocument,
}: {
  doc: Doc
  onClose: () => void
  onDeleteDocument: (id: string) => Promise<void>
}) {
  const { folders, setDocumentFolder } = useAppStore(
    useShallow((state) => ({
      folders: state.folders,
      setDocumentFolder: state.setDocumentFolder,
    })),
  )

  const activeFolderId = resolveDocFolderId(doc, folders)

  return (
    <div
      role="menu"
      className="dropdown-in absolute right-0 top-full mt-1.5 w-48 bg-card border border-border shadow-lg [.light_&]:shadow-[0_12px_32px_-8px_rgba(15,23,42,0.16)] rounded-xl py-1.5 z-50"
      onClick={(e) => e.stopPropagation()}
    >
      <p className="px-3 py-1.5 text-[11px] font-medium text-muted-foreground/75 uppercase tracking-[0.07em] border-b border-border/80 mb-1">
        Move to folder
      </p>
      {folders.length === 0 && (
        <p className="px-3 py-1.5 text-xs text-muted-foreground">No folders</p>
      )}
      {folders.map((f) => (
        <button
          key={f.id}
          type="button"
          role="menuitem"
          onClick={() => {
            void setDocumentFolder(doc.id, f.id)
            onClose()
          }}
          className="w-full text-left px-3 py-1.5 text-xs text-foreground hover:bg-muted transition-colors flex items-center justify-between gap-2 cursor-pointer focus-visible:outline-none focus-visible:bg-muted"
        >
          <span className="truncate">{f.name}</span>
          {activeFolderId === f.id && (
            <CheckIcon size={12} className="text-primary shrink-0" />
          )}
        </button>
      ))}
      {activeFolderId && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            void setDocumentFolder(doc.id, null)
            onClose()
          }}
          className="w-full text-left px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted border-t border-border/80 mt-1 cursor-pointer focus-visible:outline-none focus-visible:bg-muted"
        >
          Remove from folder
        </button>
      )}
      <div className="border-t border-border/80 mt-1 pt-1">
        <button
          type="button"
          role="menuitem"
          onClick={async () => {
            onClose()
            await onDeleteDocument(doc.id)
          }}
          className="w-full text-left px-3 py-1.5 text-xs text-red-500 [.light_&]:text-red-600 hover:bg-red-500/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-red-500/10"
        >
          Delete from Library
        </button>
      </div>
    </div>
  )
}
