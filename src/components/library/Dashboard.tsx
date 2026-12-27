import { useState, useEffect, useRef } from "react"

import type { Doc, View } from "../../types"

import {
  SearchIcon,
  FileTextIcon,
  StarIcon,
  ClockIcon,
  MoreHorizontalIcon,
  ChevronRightIcon,
  BookmarkIcon,
  PlusIcon,
  LockIcon,
} from "../../icons"

import { openLocalPdf, resolvePdfPaths } from "../../services/tauri"
import { NativePdfEngine } from "../../services/pdf/engine"
import { openPdfFilesDirect, type PickedPdf } from "../../services/pdf/import"
import { db, normalizeDocumentPath } from "../../services/db"
import { PageThumbnail } from "../reader/PageThumbnail"
import VelaLogo from "../VelaLogo"

import { useAppStore } from "../../stores/useAppStore"
import { useShallow } from "zustand/react/shallow"
import {
  ENCRYPTED_PDF_EXCERPT,
  formatFileSize,
  formatLastOpened,
  formatPageCount,
  isEncryptedDocument,
  stripPdfExtension,
} from "../../utils/documentMetadata"

interface Props {
  onOpenDoc: (doc: Doc) => void
  onOpenFileDialog?: () => Promise<void>
  onDeleteDocument?: (id: string) => Promise<void>
  onNavigate: (view: View, filter?: "all" | "favorites" | string) => void
  onNotice?: (message: string, isError?: boolean) => void
}

function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return "Good morning"
  if (hour < 18) return "Good afternoon"
  return "Good evening"
}

export default function Dashboard({
  onOpenDoc,
  onOpenFileDialog,
  onDeleteDocument,
  onNavigate,
  onNotice,
}: Props) {
  const [dragging, setDragging] = useState(false)
  const [menuDocId, setMenuDocId] = useState<string | null>(null)

  const {
    documents,
    folders,
    saveDocument,
    saveDocuments,
    toggleFavorite,
    addDocumentToLibrary,
  } = useAppStore(
    useShallow((state) => ({
      documents: state.documents,
      folders: state.folders,
      saveDocument: state.saveDocument,
      saveDocuments: state.saveDocuments,
      toggleFavorite: state.toggleFavorite,
      addDocumentToLibrary: state.addDocumentToLibrary,
    })),
  )

  const hasDocuments = documents.length > 0
  const recents = documents.slice(0, 4)
  const pinned = documents.filter((d) => d.favorite)
  const totalPages = documents.reduce((acc, doc) => acc + doc.pages, 0)

  const [continueInfo, setContinueInfo] = useState<{
    doc: Doc
    page: number
    hasProgress: boolean
  } | null>(null)
  const [encryptedIds, setEncryptedIds] = useState<ReadonlySet<string>>(() =>
    NativePdfEngine.getEncryptedDocumentIds(),
  )
  const persistedEncryptedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    return NativePdfEngine.subscribeEncryptedDocuments(() => {
      setEncryptedIds(new Set(NativePdfEngine.getEncryptedDocumentIds()))
    })
  }, [])

  useEffect(() => {
    if (encryptedIds.size === 0) return
    for (const doc of documents) {
      if (
        encryptedIds.has(doc.id) &&
        doc.excerpt !== ENCRYPTED_PDF_EXCERPT &&
        !persistedEncryptedRef.current.has(doc.id)
      ) {
        persistedEncryptedRef.current.add(doc.id)
        void saveDocument({
          ...doc,
          encrypted: true,
          excerpt: ENCRYPTED_PDF_EXCERPT,
        })
      }
    }
  }, [encryptedIds, documents, saveDocument])

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const [info, progressMap] = await Promise.all([
          db.getContinueReadingDoc(),
          db.getAllReaderProgress(),
        ])
        if (active && info) {
          const doc = documents.find((d) => d.id === info.docId)
          if (doc) {
            const savedPage =
              progressMap[normalizeDocumentPath(doc.id).toLowerCase()]
            const hasProgress = Boolean(savedPage && savedPage > 0)
            setContinueInfo({
              doc,
              page: hasProgress ? savedPage : info.page,
              hasProgress,
            })
          } else {
            setContinueInfo(null)
          }
        } else if (active) {
          setContinueInfo(null)
        }
      } catch (e) {
        console.error(e)
      }
    }
    load()
    return () => {
      active = false
    }
  }, [documents])

  async function handleOpenPdfDirect() {
    if (onOpenFileDialog) {
      await onOpenFileDialog()
      return
    }
    try {
      const selected = await openLocalPdf()
      if (!selected) return
      const result = await openPdfFilesDirect([selected], documents)
      if (result.opened.length > 0) {
        await saveDocuments(result.opened)
        onOpenDoc(result.opened[0])
      }
    } catch (e) {
      console.error("[PDF OPEN] Home open failed", e)
    }
  }

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    setDragging(false)
    const droppedFiles = Array.from(e.dataTransfer?.files || []).filter((f) =>
      f.name.toLowerCase().endsWith(".pdf"),
    )
    if (droppedFiles.length === 0) return

    try {
      const nativePaths = droppedFiles
        .map((f) => (f as File & { path?: string }).path)
        .filter((p): p is string => Boolean(p))

      let picked: PickedPdf[] = []
      if (nativePaths.length > 0) {
        picked = await resolvePdfPaths(nativePaths)
      } else {
        picked = await Promise.all(
          droppedFiles.map(async (file) => ({
            path: URL.createObjectURL(file),
            size: file.size,
            data: new Uint8Array(await file.arrayBuffer()),
            name: file.name,
          })),
        )
      }

      if (picked.length === 0) return
      const result = await openPdfFilesDirect(picked, documents)
      if (result.opened.length > 0) {
        await saveDocuments(result.opened)
        onOpenDoc(result.opened[0])
      }
    } catch (err) {
      console.error("[PDF OPEN] Drop open failed", err)
    }
  }

  return (
    <div
      className="h-full flex flex-col bg-background overflow-hidden"
      onClick={() => setMenuDocId(null)}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className="fixed inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-background/85 text-sm font-semibold text-primary backdrop-blur-sm pointer-events-none backdrop-fade">
          Drop PDF to open immediately
        </div>
      )}

      {/* Top Bar */}
      <div className="shrink-0 h-[52px] px-6 sm:px-8 border-b border-border/80 bg-background/95 backdrop-blur-md flex items-center">
        <div className="app-content-width flex items-center gap-3">
          <h1 className="text-[15px] font-semibold text-foreground tracking-tight">
            Home
          </h1>

          <div className="relative ml-4 flex-1 max-w-72">
            <SearchIcon
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              onFocus={() => onNavigate("search")}
              placeholder="Search documents…"
              readOnly
              className="w-full pl-9 pr-14 py-1.5 text-[13px] bg-card hover:bg-[var(--surface-elevated)] rounded-lg border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:border-primary cursor-pointer transition-colors"
            />
            <kbd className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded text-[11px] font-mono text-muted-foreground bg-[var(--surface-subtle)] border border-border shadow-[0_1px_0_var(--border)] pointer-events-none">
              Ctrl+K
            </kbd>
          </div>

          <div className="ml-auto flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleOpenPdfDirect}
              title="Open PDF (Ctrl+O)"
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 shadow-xs transition-colors font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <PlusIcon size={13} />
              Open PDF
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {!hasDocuments ? (
        <EmptyState onImport={() => handleOpenPdfDirect()} />
      ) : (
        <div className="flex-1 overflow-y-auto px-6 sm:px-8 py-4">
          <div className="app-content-width space-y-5">

            {/* Editorial Greeting Header */}
            <div className="flex items-end justify-between gap-4 pb-3 border-b border-border/80">
              <div>
                <h2 className="font-serif text-[34px] leading-[1.08] font-normal tracking-[-0.02em] text-foreground">
                  {getGreeting()}
                </h2>
                <p className="mt-0.5 text-[13px] text-muted-foreground">
                  Pick up right where you left off in your reading workspace.
                </p>
              </div>
            </div>

            {/* Continue Reading Section */}
            {continueInfo && (
              <section className="fade-in">
                <SectionLabel
                  icon={<BookmarkIcon size={12} />}
                  label="Continue reading"
                />
                <button
                  type="button"
                  onClick={() => onOpenDoc(continueInfo.doc)}
                  className="group premium-card relative mt-2.5 flex w-full flex-col sm:flex-row items-center gap-6 overflow-hidden rounded-xl border border-border/70 bg-card px-6 py-4 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {/* Subtle radial theme wash */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-xl bg-[radial-gradient(ellipse_at_16%_50%,color-mix(in_srgb,var(--primary)_11%,transparent),transparent_58%)]"
                  />

                  {/* Floating PDF cover sheet with subtle stacked paper layer */}
                  <div className="relative z-10 shrink-0 pointer-events-none">
                    {continueInfo.doc.pages > 1 && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 translate-x-2 translate-y-0.5 rotate-[2.2deg] rounded-[5px] bg-white opacity-25 [.light_&]:opacity-65 border border-black/10 [.dark_&]:border-white/15 shadow-sm"
                      />
                    )}
                    <div className="relative rounded-[5px] [.light_&]:shadow-[0_8px_20px_-6px_rgba(15,23,42,0.18)] [.dark_&]:shadow-[0_12px_28px_-8px_rgba(0,0,0,0.6)] overflow-hidden transition-transform duration-200 ease-[var(--ease-out)] group-hover:-translate-y-0.5">
                      <PageThumbnail
                        docId={continueInfo.doc.id}
                        path={continueInfo.doc.path}
                        index={Math.max(0, continueInfo.page - 1)}
                        maxWidth={112}
                        maxHeight={148}
                        hideLabel
                        encrypted={isEncryptedDocument(continueInfo.doc, encryptedIds)}
                        onClick={() => {}}
                      />
                    </div>
                  </div>

                  {/* Grouped Reading Details + Tight Action Row */}
                  <div className="relative z-10 min-w-0 flex-1 max-w-xl w-full sm:w-auto">
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[var(--surface-subtle)] text-muted-foreground border border-border/75 tabular-nums">
                        <ClockIcon size={10} />
                        Last read {formatLastOpened(continueInfo.doc.lastOpened).toLowerCase()}
                      </div>
                      {isEncryptedDocument(continueInfo.doc, encryptedIds) && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-primary/10 text-primary border border-primary/25">
                          <LockIcon size={10} />
                          Password Protected
                        </span>
                      )}
                    </div>
                    <h3 className="truncate text-[18px] font-semibold text-foreground tracking-tight group-hover:text-primary transition-colors" title={continueInfo.doc.name}>
                      {stripPdfExtension(continueInfo.doc.name)}
                    </h3>
                    <p className="mt-1 text-[12px] text-muted-foreground font-mono tabular-nums">
                      Page {continueInfo.page} of {continueInfo.doc.pages}
                      <span className="opacity-40 px-2">·</span>
                      {formatFileSize(continueInfo.doc.size)}
                    </p>

                    {/* Progress + Action tightly grouped */}
                    <div className="mt-3.5 flex flex-wrap items-center gap-4">
                      {continueInfo.hasProgress && (
                        <div className="flex items-center gap-2.5">
                          <div className="h-1.5 w-44 sm:w-56 overflow-hidden rounded-full bg-muted border border-border/60">
                            <div
                              className="h-full rounded-full bg-primary transition-[width] duration-300 ease-[var(--ease-out)]"
                              style={{
                                width: `${Math.max(2, Math.min(100, Math.round((continueInfo.page / Math.max(1, continueInfo.doc.pages)) * 100)))}%`,
                              }}
                            />
                          </div>
                          <span className="text-[11px] font-mono font-medium text-muted-foreground tabular-nums whitespace-nowrap">
                            {Math.min(
                              100,
                              Math.round(
                                (continueInfo.page /
                                  Math.max(1, continueInfo.doc.pages)) *
                                  100,
                              ),
                            )}
                            % completed
                          </span>
                        </div>
                      )}

                      <div className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-[12px] font-semibold text-primary-foreground shadow-xs transition-colors group-hover:bg-primary/90">
                        Resume Reading
                        <ChevronRightIcon
                          size={13}
                          className="transition-transform duration-150 group-hover:translate-x-0.5"
                        />
                      </div>
                    </div>
                  </div>
                </button>
              </section>
            )}

            {/* Recently Opened Grid */}
            <section className="fade-in">
              <SectionLabel
                icon={<ClockIcon size={12} />}
                label="Recently opened"
                action={{
                  label: "View all in Library",
                  onClick: () => onNavigate("library"),
                }}
              />
              <div className="mt-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {recents.map((doc, idx) => (
                  <div
                    key={doc.id}
                    className="stagger-rise"
                    style={{ animationDelay: `${Math.min(idx * 45, 180)}ms` }}
                  >
                    <HomeDocCard
                      doc={doc}
                      encrypted={isEncryptedDocument(doc, encryptedIds)}
                      onOpen={() => onOpenDoc(doc)}
                      isActive={continueInfo?.doc.id === doc.id}
                      pageIndex={
                        continueInfo?.doc.id === doc.id
                          ? Math.max(0, continueInfo.page - 1)
                          : 0
                      }
                      menuOpen={menuDocId === `recent-${doc.id}`}
                      onToggleMenu={() =>
                        setMenuDocId((cur) =>
                          cur === `recent-${doc.id}`
                            ? null
                            : `recent-${doc.id}`,
                        )
                      }
                      onToggleFavorite={() => void toggleFavorite(doc.id)}
                      onAddToLibrary={
                        doc.inLibrary === false
                          ? async () => {
                              try {
                                await addDocumentToLibrary(doc.id)
                                onNotice?.(`Added "${doc.name}" to Library`)
                              } catch (err: any) {
                                onNotice?.(
                                  `Failed to add "${doc.name}" to Library: ${String(err?.message || err)}`,
                                  true,
                                )
                              }
                            }
                          : undefined
                      }
                      onDelete={
                        onDeleteDocument
                          ? () => onDeleteDocument(doc.id)
                          : undefined
                      }
                    />
                  </div>
                ))}
              </div>
            </section>

            {/* Starred Favorites Section */}
            {pinned.length > 0 && (
              <section className="fade-in">
                <SectionLabel
                  icon={<StarIcon size={12} />}
                  label="Favorites"
                  action={{
                    label: "View all favorites",
                    onClick: () => onNavigate("library", "favorites"),
                  }}
                />
                <div className="mt-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                  {pinned.slice(0, 4).map((doc, idx) => (
                    <div
                      key={doc.id}
                      className="stagger-rise"
                      style={{ animationDelay: `${Math.min(idx * 45, 180)}ms` }}
                    >
                      <HomeDocCard
                        doc={doc}
                        encrypted={isEncryptedDocument(doc, encryptedIds)}
                        onOpen={() => onOpenDoc(doc)}
                        isActive={continueInfo?.doc.id === doc.id}
                        pageIndex={
                          continueInfo?.doc.id === doc.id
                            ? Math.max(0, continueInfo.page - 1)
                            : 0
                        }
                        menuOpen={menuDocId === `fav-${doc.id}`}
                        onToggleMenu={() =>
                          setMenuDocId((cur) =>
                            cur === `fav-${doc.id}` ? null : `fav-${doc.id}`,
                          )
                        }
                        onToggleFavorite={() => void toggleFavorite(doc.id)}
                        onDelete={
                          onDeleteDocument
                            ? () => onDeleteDocument(doc.id)
                            : undefined
                        }
                      />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Quiet Inline Library Summary */}
            <section className="pt-4 border-t border-border/70 flex flex-wrap items-center justify-between gap-3 text-[12px] text-muted-foreground">
              <p className="font-mono tabular-nums">
                {documents.length} {documents.length === 1 ? "doc" : "docs"} · {totalPages.toLocaleString()} pages · {pinned.length} {pinned.length === 1 ? "favorite" : "favorites"}
                {folders.length > 0 ? ` · ${folders.length} ${folders.length === 1 ? "folder" : "folders"}` : ""}
              </p>
              <span>
                Press{" "}
                <kbd className="mx-0.5 px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-border font-mono text-[11px] text-foreground/85 shadow-[0_1px_0_var(--border)]">
                  Ctrl+O
                </kbd>{" "}
                to open a local PDF
              </span>
            </section>

          </div>
        </div>
      )}
    </div>
  )
}

function SectionLabel({
  label,
  icon,
  action,
}: {
  label: string
  icon?: React.ReactNode
  action?: { label: string; onClick: () => void }
}) {
  return (
    <div className="flex items-center gap-2">
      {icon && <span className="text-muted-foreground/75">{icon}</span>}
      <span className="text-[11px] font-medium text-muted-foreground/75 uppercase tracking-[0.07em]">
        {label}
      </span>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="ml-auto flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary px-2 py-0.5 rounded-md hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {action.label}
          <ChevronRightIcon size={11} />
        </button>
      )}
    </div>
  )
}

function HomeDocCard({
  doc,
  encrypted,
  onOpen,
  isActive,
  pageIndex = 0,
  menuOpen,
  onToggleMenu,
  onToggleFavorite,
  onAddToLibrary,
  onDelete,
}: {
  doc: Doc
  encrypted?: boolean
  onOpen: () => void
  isActive?: boolean
  pageIndex?: number
  menuOpen?: boolean
  onToggleMenu: () => void
  onToggleFavorite: () => void
  onAddToLibrary?: () => Promise<void>
  onDelete?: () => Promise<void>
}) {
  const cleanName = stripPdfExtension(doc.name)

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onToggleMenu()
      }}
      className={`group premium-card relative rounded-xl border bg-card text-left ${
        menuOpen ? "z-30 border-primary/50" : "border-border/70"
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="w-full text-left rounded-xl block cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* Optimized Folio Thumbnail Stage */}
        <div className="relative flex h-40 w-full items-center justify-center rounded-t-xl border-b-0 bg-gradient-to-b from-[var(--surface-subtle)] via-[color-mix(in_srgb,var(--surface-subtle)_50%,var(--card))] to-card overflow-hidden">
          <div className="flex items-center justify-center transition-transform duration-200 ease-[var(--ease-out)] group-hover:scale-[1.03] pointer-events-none p-2.5">
            <div className="relative rounded-[5px] [.light_&]:shadow-[0_6px_16px_-4px_rgba(15,23,42,0.14)] [.dark_&]:shadow-[0_8px_20px_-6px_rgba(0,0,0,0.5)] overflow-hidden">
              <PageThumbnail
                docId={doc.id}
                path={doc.path}
                index={pageIndex}
                maxWidth={128}
                maxHeight={140}
                hideLabel
                encrypted={encrypted}
                onClick={() => {}}
              />
            </div>
          </div>
        </div>

        {/* Metadata Information Area */}
        <div className="relative p-3.5">
          <p className="truncate text-[14px] font-semibold text-foreground transition-colors group-hover:text-primary" title={doc.name}>
            {cleanName}
          </p>
          <div className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground font-mono tabular-nums">
            <span>{formatPageCount(doc.pages)}</span>
            <span className="opacity-40">·</span>
            <span>{formatFileSize(doc.size)}</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="truncate tabular-nums">
              {formatLastOpened(doc.lastOpened)}
              {isActive ? " · Reading now" : ""}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {encrypted && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                  <LockIcon size={10} />
                  Protected
                </span>
              )}
              {doc.favorite && (
                <StarIcon
                  size={11}
                  filled
                  className="text-amber-500 [.light_&]:text-amber-600 shrink-0"
                />
              )}
            </div>
          </div>
        </div>
      </button>

      {/* Options Menu Button */}
      <button
        type="button"
        aria-label={`Options for ${cleanName}`}
        aria-expanded={Boolean(menuOpen)}
        onClick={(e) => {
          e.stopPropagation()
          onToggleMenu()
        }}
        className={`absolute right-2.5 top-2.5 p-1.5 rounded-lg bg-card/95 border border-border/80 shadow-xs transition-[opacity,background-color,color] duration-150 ease-[var(--ease-micro)] hover:text-foreground hover:bg-muted cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          menuOpen
            ? "opacity-100 text-foreground bg-muted"
            : "opacity-0 group-hover:opacity-100 text-muted-foreground"
        }`}
        title="Document options"
      >
        <MoreHorizontalIcon size={14} />
      </button>

      {/* Dropdown Menu */}
      {menuOpen && (
        <div
          className="dropdown-in absolute right-2.5 top-10 w-48 bg-card border border-border shadow-lg [.light_&]:shadow-[0_12px_32px_-8px_rgba(15,23,42,0.16)] rounded-xl py-1.5 z-50"
          onClick={(e) => e.stopPropagation()}
        >
          {onAddToLibrary && (
            <button
              type="button"
              onClick={() => {
                onToggleMenu()
                void onAddToLibrary()
              }}
              className="w-full text-left px-3.5 py-2 text-xs hover:bg-muted transition-colors text-primary font-medium cursor-pointer focus-visible:outline-none focus-visible:bg-muted"
            >
              Add to Library
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onToggleFavorite()
              onToggleMenu()
            }}
            className="w-full text-left px-3.5 py-2 text-xs hover:bg-muted transition-colors text-foreground flex items-center justify-between cursor-pointer focus-visible:outline-none focus-visible:bg-muted"
          >
            <span>{doc.favorite ? "Remove from Favorites" : "Add to Favorites"}</span>
            <StarIcon
              size={12}
              filled={doc.favorite}
              className={
                doc.favorite
                  ? "text-amber-500 [.light_&]:text-amber-600"
                  : "text-muted-foreground"
              }
            />
          </button>
          {onDelete && (
            <>
              <div className="my-1 border-t border-border/80" />
              <button
                type="button"
                onClick={() => {
                  onToggleMenu()
                  void onDelete()
                }}
                className="w-full text-left px-3.5 py-2 text-xs hover:bg-red-500/10 text-red-500 [.light_&]:text-red-600 transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-red-500/10"
              >
                Remove from Library
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function EmptyState({ onImport }: { onImport: () => void }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-5 p-8 text-center select-none fade-in">
      <div className="w-16 h-16 flex items-center justify-center hover:scale-105 transition-transform duration-300">
        <VelaLogo size={56} />
      </div>
      <div className="max-w-md">
        <h2 className="font-serif text-[32px] leading-[1.1] font-normal tracking-[-0.02em] text-foreground">
          Welcome to Vela PDF
        </h2>
        <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">
          Open any PDF file or drag and drop documents directly onto this window to start reading with zero friction.
        </p>
      </div>
      <div className="flex flex-col items-center gap-3 mt-1">
        <button
          type="button"
          onClick={onImport}
          className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 shadow-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <FileTextIcon size={14} />
          Open PDF Document
        </button>
        <p className="text-[11px] text-muted-foreground">
          Or press{" "}
          <kbd className="mx-0.5 px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-border font-mono text-[11px] text-foreground/85 shadow-[0_1px_0_var(--border)]">
            Ctrl+O
          </kbd>{" "}
          to browse files
        </p>
      </div>
    </div>
  )
}
