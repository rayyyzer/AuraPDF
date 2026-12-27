import { useEffect, useRef, useState } from "react"

import type { Doc } from "../../types"

import {
  SearchIcon,
  ClockIcon,
  XIcon,
  ChevronRightIcon,
  CheckIcon,
  FolderIcon,
  FileTextIcon,
} from "../../icons"
import { PageThumbnail } from "../reader/PageThumbnail"
import {
  formatFileSize,
  formatLastOpened,
  formatPageCount,
  stripPdfExtension,
} from "../../utils/documentMetadata"

interface Props {
  docs: Doc[]
  onOpenDoc: (doc: Doc) => void
  selectedIds: Set<string>
  onToggleSelected: (id: string) => void
  onSelectIds: (ids: string[], mode?: "add" | "replace") => void
}

function loadRecentSearches(): string[] {
  try {
    const raw =
      localStorage.getItem("vela:recentSearches") ??
      localStorage.getItem("aura:recentSearches")
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((s) => typeof s === "string")
      : []
  } catch {
    return []
  }
}

function saveRecentSearch(q: string): string[] {
  const trimmed = q.trim()
  if (!trimmed) return loadRecentSearches()
  const existing = loadRecentSearches().filter(
    (s) => s.toLowerCase() !== trimmed.toLowerCase(),
  )
  const next = [trimmed, ...existing].slice(0, 6)
  try {
    localStorage.setItem("vela:recentSearches", JSON.stringify(next))
  } catch {}
  return next
}

export default function SearchView({
  docs,
  onOpenDoc,
  selectedIds,
  onToggleSelected,
  onSelectIds,
}: Props) {
  const [query, setQuery] = useState("")
  const [recentSearches, setRecentSearches] =
    useState<string[]>(loadRecentSearches)
  const isSelectionMode = selectedIds.size > 0
  const lastSelectedIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (selectedIds.size === 0) {
      lastSelectedIdRef.current = null
    }
  }, [selectedIds.size])

  const results =
    query.trim().length > 1
      ? docs.filter(
          (d) =>
            d.name.toLowerCase().includes(query.toLowerCase()) ||
            d.excerpt.toLowerCase().includes(query.toLowerCase()) ||
            d.tags.some((t) => t.toLowerCase().includes(query.toLowerCase())),
        )
      : []

  function highlight(text: string, q: string): React.ReactNode {
    if (!q.trim()) return text

    const idx = text.toLowerCase().indexOf(q.toLowerCase())

    if (idx === -1) return text

    return (
      <>
        {text.slice(0, idx)}
        <mark className="bg-primary/15 text-primary font-medium rounded-sm px-0.5">
          {text.slice(idx, idx + q.length)}
        </mark>
        {text.slice(idx + q.length)}
      </>
    )
  }

  const visibleDocs = !query.trim() ? docs.slice(0, 5) : results

  function handleSelectDoc(id: string, shiftKey: boolean) {
    if (shiftKey && lastSelectedIdRef.current) {
      const anchorIdx = visibleDocs.findIndex(
        (d) => d.id === lastSelectedIdRef.current,
      )
      const targetIdx = visibleDocs.findIndex((d) => d.id === id)
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const start = Math.min(anchorIdx, targetIdx)
        const end = Math.max(anchorIdx, targetIdx)
        onSelectIds(
          visibleDocs.slice(start, end + 1).map((d) => d.id),
          "add",
        )
        lastSelectedIdRef.current = id
        return
      }
    }
    onToggleSelected(id)
    lastSelectedIdRef.current = id
  }

  function handleRowClick(
    doc: Doc,
    e?: React.MouseEvent | React.KeyboardEvent,
  ) {
    const shiftKey = Boolean(e?.shiftKey)
    if (isSelectionMode || (shiftKey && lastSelectedIdRef.current)) {
      if (shiftKey) {
        e?.preventDefault()
        window.getSelection()?.removeAllRanges()
      }
      handleSelectDoc(doc.id, shiftKey)
      return
    }
    handleOpenResult(doc)
  }

  function handleOpenResult(doc: Doc) {
    if (query.trim().length > 1) {
      setRecentSearches(saveRecentSearch(query))
    }
    onOpenDoc(doc)
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      {/* Search header */}
      <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-md border-b border-border/80 px-8 py-5">
        <div className="app-content-width">
          <h1 className="text-[15px] font-semibold text-foreground tracking-tight mb-3.5">
            Search
          </h1>
          <div className="relative">
            <SearchIcon
              size={16}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && query.trim().length > 1) {
                  setRecentSearches(saveRecentSearch(query))
                }
              }}
              placeholder="Search documents, content, tags..."
              className="w-full pl-10 pr-10 py-3 text-[15px] bg-card border border-border rounded-xl text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/35 focus:border-primary shadow-xs [.light_&]:shadow-[0_1px_3px_rgba(15,23,42,0.06)] transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search input"
                title="Clear search"
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon size={14} />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="app-content-width px-8 py-7">
        {!query.trim() ? (
          /* Empty / recent state */
          <div className="space-y-7">
            <section>
              <div className="flex items-center justify-between mb-3">
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Recent searches
                </p>
                {recentSearches.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.removeItem("vela:recentSearches")
                        localStorage.removeItem("aura:recentSearches")
                      } catch {}
                      setRecentSearches([])
                    }}
                    className="text-[11px] font-medium text-muted-foreground hover:text-foreground px-2 py-0.5 rounded-md hover:bg-muted transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Clear
                  </button>
                )}
              </div>
              {recentSearches.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No recent searches yet. Type at least two characters to filter your library.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {recentSearches.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => setQuery(term)}
                      className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:border-primary/50 hover:bg-[var(--surface-elevated)] [.light_&]:shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ClockIcon size={11} className="text-muted-foreground" />
                      <span>{term}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section>
              <h2 className="text-[11px] font-medium text-muted-foreground/75 uppercase tracking-[0.07em] mb-3">
                All documents
              </h2>
              {docs.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-border/80 bg-[var(--surface-subtle)] py-12 px-6 text-center">
                  <div className="w-11 h-11 rounded-xl bg-card border border-border/80 flex items-center justify-center mb-3 text-muted-foreground shadow-xs">
                    <FileTextIcon size={18} />
                  </div>
                  <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">
                    No documents in your library
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Import PDFs in Home or Library to search across titles, tags, and excerpts.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {docs.slice(0, 5).map((doc) => (
                    <DocResult
                      key={doc.id}
                      doc={doc}
                      query=""
                      onOpen={(e) => handleRowClick(doc, e)}
                      selected={selectedIds.has(doc.id)}
                      selectionMode={isSelectionMode}
                      onSelect={(e) => {
                        if (e.shiftKey) window.getSelection()?.removeAllRanges()
                        handleSelectDoc(doc.id, e.shiftKey)
                      }}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : results.length > 0 ? (
          <div>
            <p className="text-xs text-muted-foreground mb-4">
              {results.length} result{results.length !== 1 ? "s" : ""} for{" "}
              &ldquo;<strong className="text-foreground font-semibold">{query}</strong>&rdquo;
            </p>
            <div className="space-y-2">
              {results.map((doc) => (
                <DocResult
                  key={doc.id}
                  doc={doc}
                  query={query}
                  onOpen={(e) => handleRowClick(doc, e)}
                  highlight={highlight}
                  selected={selectedIds.has(doc.id)}
                  selectionMode={isSelectionMode}
                  onSelect={(e) => {
                    if (e.shiftKey) window.getSelection()?.removeAllRanges()
                    handleSelectDoc(doc.id, e.shiftKey)
                  }}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-20 text-center fade-in">
            <div className="w-12 h-12 rounded-xl bg-[var(--surface-subtle)] border border-border/80 flex items-center justify-center mb-3.5 text-muted-foreground">
              <SearchIcon size={20} />
            </div>
            <p className="font-serif text-[28px] leading-[1.12] font-normal tracking-[-0.02em] text-foreground">
              No results
            </p>
            <p className="text-[13px] text-muted-foreground mt-1 max-w-sm">
              Nothing matched &ldquo;{query}&rdquo; — try different keywords or clear the filter.
            </p>
            <button
              type="button"
              onClick={() => setQuery("")}
              className="mt-4 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-secondary hover:bg-muted text-foreground border border-border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Clear search
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function DocResult({
  doc,
  query,
  onOpen,
  highlight,
  selected,
  selectionMode,
  onSelect,
}: {
  doc: Doc
  query: string
  onOpen: (e?: React.MouseEvent | React.KeyboardEvent) => void
  highlight?: (text: string, q: string) => React.ReactNode
  selected: boolean
  selectionMode: boolean
  onSelect: (e: React.MouseEvent) => void
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => onOpen(e)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onOpen(e)
        }
      }}
      className={`premium-card flex items-start gap-4 w-full px-4 py-3.5 rounded-xl border text-left group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [.light_&]:shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${
        selectionMode ? "select-none" : ""
      } ${
        selected
          ? "bg-primary/[0.06] border-primary/45"
          : "bg-card border-border/75 hover:border-primary/40"
      }`}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${doc.name}`}
        onClick={(e) => {
          e.stopPropagation()
          onSelect(e)
        }}
        className={`mt-1 h-4 w-4 shrink-0 rounded-full border flex items-center justify-center transition-[opacity,background-color,color,border-color] cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          selected
            ? "border-primary bg-primary text-primary-foreground opacity-100"
            : selectionMode
              ? "border-muted-foreground/45 bg-[var(--surface-subtle)] opacity-75 group-hover:opacity-100 group-hover:border-primary/70"
              : "border-border bg-[var(--surface-subtle)] opacity-45 group-hover:opacity-100 group-hover:border-primary/60"
        }`}
      >
        {selected && <CheckIcon size={10} strokeWidth={2.25} />}
      </button>
      <div className="pointer-events-none w-9 h-11 shrink-0 mt-0.5 flex items-center justify-center rounded-sm bg-white border border-border/80 [.light_&]:shadow-[0_2px_6px_rgba(15,23,42,0.08)] [.dark_&]:shadow-xs overflow-hidden">
        <PageThumbnail
          docId={doc.id}
          index={0}
          path={doc.path}
          maxWidth={36}
          maxHeight={44}
          hideLabel
          onClick={() => {}}
        />
      </div>
      <div className="flex-1 min-w-0">
        <p
          className="text-[14px] font-semibold text-foreground group-hover:text-primary transition-colors truncate"
          title={doc.name}
        >
          {highlight
            ? highlight(stripPdfExtension(doc.name), query)
            : stripPdfExtension(doc.name)}
        </p>
        {doc.excerpt && (
          <p className="text-[13px] text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
            {highlight ? highlight(doc.excerpt, query) : doc.excerpt}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2.5 mt-2 text-[12px] text-muted-foreground">
          <span className="font-mono tabular-nums">
            {formatPageCount(doc.pages)} · {formatFileSize(doc.size)}
          </span>
          {doc.folder && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--surface-subtle)] border border-border/70 text-[11px] font-medium text-muted-foreground">
              <FolderIcon size={11} className="shrink-0" />
              <span className="truncate max-w-[140px]">{doc.folder}</span>
            </span>
          )}
          <span className="text-muted-foreground">
            {formatLastOpened(doc.lastOpened)}
          </span>
        </div>
      </div>
      {!selectionMode && (
        <ChevronRightIcon
          size={14}
          className="text-muted-foreground mt-1 shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
        />
      )}
    </div>
  )
}
