import { useCallback, useEffect, useMemo, useState } from "react"
import { NativePdfEngine } from "../../services/pdf/engine"
import {
  useAnnotationStore,
  type Annotation,
} from "../../stores/useAnnotationStore"
import type {
  DocumentInspectionReport,
  EmbeddedAnnotationItem,
  SignatureMetadataItem,
} from "../../types"
import {
  AlertCircleIcon,
  CheckIcon,
  ClockIcon,
  InspectorIcon,
  LoaderIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
  XIcon,
} from "../../icons"

const EMPTY_ANNOTATIONS: Annotation[] = []

function formatWorkspaceAnnotationLabel(item: Annotation): string {
  switch (item.type) {
    case "highlight":
      return "Highlight"
    case "underline":
      return "Underline"
    case "strikethrough":
      return "Strikeout"
    case "note":
      return "Note"
    case "pen":
      return "Ink"
    case "shape":
      return "Shape"
    case "text":
      return "Text Box"
    default:
      return "Markup"
  }
}

function getWorkspaceAnnotationText(item: Annotation): string {
  if ("selectedText" in item && item.selectedText?.trim()) {
    return item.selectedText.trim()
  }
  if ("note" in item && item.note?.trim()) {
    return item.note.trim()
  }
  if ("text" in item && item.text?.trim()) {
    return item.text.trim()
  }
  return ""
}

export interface InspectorDrawerProps {
  docId: string
  currentPage: number
  onJumpToPage: (page: number) => void
  onImportAnnotation?: (item: EmbeddedAnnotationItem) => void
  onClose?: () => void
  initialTab?: "annotations" | "signatures"
  embeddedInSidebar?: boolean
  signaturesOnly?: boolean
}

function formatPdfDate(raw: string | null | undefined): string {
  if (!raw) return ""
  const trimmed = raw.trim()
  if (!trimmed) return ""

  // Handle standard PDF date format: D:YYYYMMDDHHmmSS...
  const pdfMatch = trimmed.match(
    /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/,
  )
  if (pdfMatch) {
    const year = Number(pdfMatch[1])
    const month = Math.max(1, Number(pdfMatch[2] || "1")) - 1
    const day = Math.max(1, Number(pdfMatch[3] || "1"))
    const hour = Number(pdfMatch[4] || "0")
    const minute = Number(pdfMatch[5] || "0")
    const second = Number(pdfMatch[6] || "0")
    const date = new Date(Date.UTC(year, month, day, hour, minute, second))
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: pdfMatch[4] ? "2-digit" : undefined,
        minute: pdfMatch[5] ? "2-digit" : undefined,
      })
    }
  }

  const parsed = new Date(trimmed)
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    })
  }

  return trimmed
}

function formatSubtypeLabel(subtype: string): string {
  const s = subtype.trim()
  if (!s) return "Annotation"
  const lower = s.toLowerCase()
  if (lower === "text") return "Sticky Note"
  if (lower === "freetext") return "FreeText"
  if (lower === "strikeout") return "Strikeout"
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function isImportableAnnotation(subtype: string): boolean {
  const lower = subtype.trim().toLowerCase()
  return (
    lower === "highlight" ||
    lower === "note" ||
    lower === "text" ||
    lower === "freetext"
  )
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function annotationKey(item: EmbeddedAnnotationItem): string {
  return `${item.page_number}:${item.annotation_index}`
}

export function InspectorDrawer({
  docId,
  currentPage,
  onJumpToPage,
  onImportAnnotation,
  onClose,
  initialTab = "annotations",
  embeddedInSidebar = false,
  signaturesOnly = false,
}: InspectorDrawerProps) {
  const [activeTab, setActiveTab] = useState<"annotations" | "signatures">(
    signaturesOnly ? "signatures" : initialTab,
  )
  const [filterText, setFilterText] = useState("")
  const [report, setReport] = useState<DocumentInspectionReport>({
    annotations: [],
    signatures: [],
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [importedKeys, setImportedKeys] = useState<Set<string>>(new Set())

  useEffect(() => {
    setActiveTab(signaturesOnly ? "signatures" : initialTab)
  }, [initialTab, signaturesOnly])

  useEffect(() => {
    setImportedKeys(new Set())
  }, [docId])

  const loadReport = useCallback(
    async (forceRefresh: boolean) => {
      setLoading(true)
      setError(null)
      try {
        const result = await NativePdfEngine.inspectDocument(
          docId,
          forceRefresh,
        )
        setReport({
          annotations: Array.isArray(result?.annotations)
            ? result.annotations
            : [],
          signatures: Array.isArray(result?.signatures)
            ? result.signatures
            : [],
        })
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to inspect document.",
        )
      } finally {
        setLoading(false)
      }
    },
    [docId],
  )

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    NativePdfEngine.inspectDocument(docId, false)
      .then((result) => {
        if (!active) return
        setReport({
          annotations: Array.isArray(result?.annotations)
            ? result.annotations
            : [],
          signatures: Array.isArray(result?.signatures)
            ? result.signatures
            : [],
        })
      })
      .catch((err) => {
        if (!active) return
        setError(
          err instanceof Error ? err.message : "Failed to inspect document.",
        )
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [docId])

  const workspaceAnnotations = useAnnotationStore(
    (state) => state.annotations[docId] ?? EMPTY_ANNOTATIONS,
  )
  const deleteAnnotation = useAnnotationStore((state) => state.deleteAnnotation)

  const normalizedQuery = filterText.trim().toLowerCase()

  const filteredWorkspaceAnnotations = useMemo(() => {
    const sorted = [...workspaceAnnotations].sort((a, b) => a.page - b.page)
    if (!normalizedQuery) return sorted
    return sorted.filter((item) => {
      const hay = [
        item.type,
        formatWorkspaceAnnotationLabel(item),
        getWorkspaceAnnotationText(item),
        `page ${item.page}`,
        String(item.page),
      ]
        .join(" ")
        .toLowerCase()
      return hay.includes(normalizedQuery)
    })
  }, [workspaceAnnotations, normalizedQuery])

  const filteredAnnotations = useMemo(() => {
    if (!normalizedQuery) return report.annotations
    return report.annotations.filter((item) => {
      const hay = [
        item.subtype,
        formatSubtypeLabel(item.subtype),
        item.contents,
        item.author,
        `page ${item.page_number}`,
        String(item.page_number),
        item.creation_date,
        item.modified_date,
      ]
        .join(" ")
        .toLowerCase()
      return hay.includes(normalizedQuery)
    })
  }, [report.annotations, normalizedQuery])

  const filteredSignatures = useMemo(() => {
    if (!normalizedQuery) return report.signatures
    return report.signatures.filter((item) => {
      const hay = [
        item.field_name,
        item.status_label,
        item.reason ?? "",
        item.mdp_permission ?? "",
        item.signing_date ?? "",
        item.modified_date,
        item.page_number !== null ? `page ${item.page_number}` : "document",
      ]
        .join(" ")
        .toLowerCase()
      return hay.includes(normalizedQuery)
    })
  }, [report.signatures, normalizedQuery])

  const handleImport = (item: EmbeddedAnnotationItem) => {
    if (!onImportAnnotation) return
    onImportAnnotation(item)
    const key = annotationKey(item)
    setImportedKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }

  const totalMarkupCount =
    workspaceAnnotations.length + report.annotations.length
  const activeListLength =
    activeTab === "annotations" ? totalMarkupCount : report.signatures.length
  const showFilterBar = activeListLength >= 2 || filterText.trim().length > 0

  return (
    <aside
      data-reader-sidebar="true"
      role="complementary"
      aria-label="Document Inspector"
      className={
        embeddedInSidebar || signaturesOnly
          ? "flex h-full w-full flex-col bg-card text-foreground overflow-hidden select-none"
          : "flex h-full w-72 shrink-0 flex-col border-l border-border bg-card text-foreground overflow-hidden select-none"
      }
    >
      {/* Header (only shown in standalone drawer or signature modal mode) */}
      {!embeddedInSidebar && (
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {signaturesOnly ? (
              <ShieldIcon size={14} className="shrink-0 text-primary" />
            ) : (
              <InspectorIcon size={14} className="shrink-0 text-primary" />
            )}
            <h2 className="truncate text-xs font-semibold text-foreground">
              {signaturesOnly ? "Digital Signatures" : "Embedded Markup & Signatures"}
            </h2>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadReport(true)}
              title="Refresh embedded metadata"
              aria-label="Refresh inspection"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <RefreshIcon size={13} className={loading ? "spin-slow" : ""} />
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                title="Close Inspector"
                aria-label="Close Inspector"
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <XIcon size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Segmented Switcher & Contextual Filter */}
      {(!signaturesOnly || showFilterBar) && (
      <div className="border-b border-border px-2.5 py-2 space-y-2 shrink-0">
        {!signaturesOnly && (
        <div
          role="tablist"
          aria-label="Inspector sections"
          className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "annotations"}
            onClick={() => setActiveTab("annotations")}
            title="Annotations & embedded PDF markup"
            className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              activeTab === "annotations"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <span>{embeddedInSidebar ? "Markup" : "Embedded Markup"}</span>
            {totalMarkupCount > 0 && (
              <span className="rounded bg-muted px-1 text-[11px] font-mono text-muted-foreground">
                {totalMarkupCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "signatures"}
            onClick={() => setActiveTab("signatures")}
            title="Digital signature fields & certificate metadata"
            className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              activeTab === "signatures"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <span>Signatures</span>
            {report.signatures.length > 0 && (
              <span className="rounded bg-muted px-1 text-[11px] font-mono text-muted-foreground">
                {report.signatures.length}
              </span>
            )}
          </button>
        </div>
        )}

        {/* Search / Filter Input (progressive disclosure: only shown when filtering or 2+ items) */}
        {showFilterBar && (
          <div className="relative flex items-center">
            <SearchIcon
              size={12}
              className="pointer-events-none absolute left-2.5 text-muted-foreground"
            />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={
                activeTab === "annotations"
                  ? "Filter by text, author, type…"
                  : "Filter by field, reason, status…"
              }
              aria-label="Filter inspector items"
              className="w-full rounded-lg border border-border bg-background py-1.5 pl-7 pr-7 text-[11px] text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-primary focus:ring-1 focus:ring-ring"
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText("")}
                aria-label="Clear filter"
                className="absolute right-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <XIcon size={11} />
              </button>
            )}
          </div>
        )}
      </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-3 space-y-2.5">
        {loading && (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <LoaderIcon size={14} className="spin-slow text-primary" />
            <span>Scanning embedded PDF data…</span>
          </div>
        )}

        {!loading && error && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 p-3 text-xs text-foreground space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircleIcon
                size={14}
                className="mt-0.5 shrink-0 text-[var(--status-danger)]"
              />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadReport(true)}
              className="rounded-md border border-border bg-card px-2.5 py-1 text-[11px] font-medium hover:bg-muted"
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && activeTab === "annotations" && (
          <>
            {filteredWorkspaceAnnotations.length === 0 &&
            filteredAnnotations.length === 0 ? (
              <div className="p-6 text-center text-[11px] text-muted-foreground">
                {totalMarkupCount === 0
                  ? "No markup on this document"
                  : "No matching markup"}
              </div>
            ) : (
              <>
                {filteredWorkspaceAnnotations.map((item) => {
                  const isCurrentPage = item.page === currentPage
                  const previewText = getWorkspaceAnnotationText(item)

                  return (
                    <article
                      key={item.id}
                      onClick={() => onJumpToPage(item.page)}
                      className={`group cursor-pointer rounded-lg border px-2.5 py-2 transition-colors ${
                        isCurrentPage
                          ? "border-primary/45 bg-primary/6"
                          : "border-border/70 bg-secondary/25 hover:border-primary/35 hover:bg-secondary/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          <span className="truncate text-[11px] font-medium text-foreground">
                            {formatWorkspaceAnnotationLabel(item)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              onJumpToPage(item.page)
                            }}
                            className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                              isCurrentPage
                                ? "bg-primary text-primary-foreground"
                                : "bg-card text-muted-foreground border border-border group-hover:text-foreground"
                            }`}
                            title={`Jump to page ${item.page}`}
                          >
                            p.{item.page}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              deleteAnnotation(docId, item.id)
                            }}
                            title="Delete markup"
                            aria-label="Delete markup"
                            className="rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-red-500 transition-opacity"
                          >
                            <XIcon size={11} />
                          </button>
                        </div>
                      </div>

                      {previewText && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-muted-foreground select-text">
                          {previewText}
                        </p>
                      )}
                    </article>
                  )
                })}

                {filteredAnnotations.map((item) => {
                  const key = annotationKey(item)
                  const isCurrentPage = item.page_number === currentPage
                  const canImport =
                    Boolean(onImportAnnotation) &&
                    isImportableAnnotation(item.subtype)
                  const isImported = importedKeys.has(key)
                  const displayDate = formatPdfDate(
                    item.modified_date || item.creation_date,
                  )

                  return (
                    <article
                      key={key}
                      onClick={() => onJumpToPage(item.page_number)}
                      className={`group cursor-pointer rounded-lg border p-2.5 transition-colors ${
                        isCurrentPage
                          ? "border-primary/45 bg-primary/6"
                          : "border-border/70 bg-secondary/25 hover:border-primary/35 hover:bg-secondary/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full border border-border"
                            style={{
                              backgroundColor:
                                item.color_hex || "var(--muted-foreground)",
                            }}
                            title={
                              item.color_hex
                                ? `Color: ${item.color_hex}`
                                : "Default color"
                            }
                          />
                          <span className="truncate rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                            {formatSubtypeLabel(item.subtype)}
                          </span>
                          {item.in_reply_to && (
                            <span className="rounded border border-border bg-card px-1 py-0.5 text-[11px] text-muted-foreground">
                              Reply
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onJumpToPage(item.page_number)
                          }}
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                            isCurrentPage
                              ? "bg-primary text-primary-foreground"
                              : "bg-card text-muted-foreground border border-border group-hover:text-foreground"
                          }`}
                          title={`Jump to page ${item.page_number}`}
                        >
                          p.{item.page_number}
                        </button>
                      </div>

                      <p
                        className={`mt-1.5 line-clamp-2 text-[11px] leading-relaxed select-text ${
                          item.contents.trim()
                            ? "text-foreground"
                            : "italic text-muted-foreground"
                        }`}
                      >
                        {item.contents.trim() || "(No text content)"}
                      </p>

                      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <div className="min-w-0 space-y-0.5">
                          {item.author.trim() && (
                            <div className="truncate font-medium text-foreground/85">
                              {item.author.trim()}
                            </div>
                          )}
                          {displayDate && (
                            <div
                              className="flex items-center gap-1 truncate"
                              title={[
                                item.creation_date
                                  ? `Created: ${formatPdfDate(item.creation_date)}`
                                  : "",
                                item.modified_date
                                  ? `Modified: ${formatPdfDate(item.modified_date)}`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            >
                              <ClockIcon size={10} className="shrink-0" />
                              <span className="truncate">{displayDate}</span>
                            </div>
                          )}
                        </div>

                        {canImport && (
                          <button
                            type="button"
                            disabled={isImported}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleImport(item)
                            }}
                            className={`flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                              isImported
                                ? "border border-border bg-muted text-muted-foreground"
                                : "border border-primary/35 bg-primary/10 text-primary hover:bg-primary/18"
                            }`}
                          >
                            {isImported ? (
                              <>
                                <CheckIcon size={10} />
                                Imported
                              </>
                            ) : (
                              <>
                                <PlusIcon size={10} />
                                Import
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </>
            )}
          </>
        )}

        {!loading && !error && activeTab === "signatures" && (
          <>
            {filteredSignatures.length === 0 ? (
              <div className="p-6 text-center text-[11px] text-muted-foreground">
                {report.signatures.length === 0
                  ? "No digital signature fields"
                  : "No matching signatures"}
              </div>
            ) : (
              <>
                <p
                  role="note"
                  className="px-1 text-[11px] leading-snug text-muted-foreground"
                >
                  Embedded signature metadata only — cryptographic X.509
                  verification is not performed.
                </p>

                {filteredSignatures.map((sig: SignatureMetadataItem, idx) => {
                const isJumpable =
                  sig.page_number !== null && sig.page_number > 0
                const isCurrentPage =
                  isJumpable && sig.page_number === currentPage
                const sigDate = formatPdfDate(
                  sig.signing_date || sig.modified_date,
                )

                return (
                  <article
                    key={`${sig.field_name}-${idx}`}
                    onClick={() => {
                      if (isJumpable && sig.page_number) {
                        onJumpToPage(sig.page_number)
                      }
                    }}
                    className={`rounded-xl border p-3 space-y-2 transition-colors ${
                      isJumpable ? "cursor-pointer" : ""
                    } ${
                      isCurrentPage
                        ? "border-primary/50 bg-primary/6"
                        : "border-border bg-secondary/35 hover:bg-secondary/65"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <ShieldIcon
                          size={13}
                          className="shrink-0 text-primary"
                        />
                        <span className="truncate text-xs font-semibold text-foreground">
                          {sig.field_name || `Signature ${idx + 1}`}
                        </span>
                      </div>

                      {isJumpable && sig.page_number ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (sig.page_number) onJumpToPage(sig.page_number)
                          }}
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                            isCurrentPage
                              ? "bg-primary text-primary-foreground"
                              : "border border-border bg-card text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          p.{sig.page_number}
                        </button>
                      ) : (
                        <span className="shrink-0 rounded border border-border bg-card px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          Document
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                        {sig.status_label || "Metadata present"}
                      </span>
                      <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {sig.has_appearance ? "Visible stamp" : "No visual stamp"}
                      </span>
                    </div>

                    <dl className="space-y-1 border-t border-border/60 pt-2 text-[11px]">
                      {sigDate && (
                        <div className="flex items-baseline justify-between gap-2">
                          <dt className="text-muted-foreground shrink-0">
                            Signed / Modified
                          </dt>
                          <dd className="truncate font-medium text-foreground text-right">
                            {sigDate}
                          </dd>
                        </div>
                      )}
                      {sig.reason && (
                        <div className="flex items-baseline justify-between gap-2">
                          <dt className="text-muted-foreground shrink-0">
                            Reason
                          </dt>
                          <dd className="truncate text-foreground text-right">
                            {sig.reason}
                          </dd>
                        </div>
                      )}
                      {sig.mdp_permission && (
                        <div className="flex items-baseline justify-between gap-2">
                          <dt className="text-muted-foreground shrink-0">
                            Permissions
                          </dt>
                          <dd className="truncate text-foreground text-right">
                            {sig.mdp_permission}
                          </dd>
                        </div>
                      )}
                      <div className="flex items-baseline justify-between gap-2">
                        <dt className="text-muted-foreground shrink-0">
                          Signature bytes
                        </dt>
                        <dd className="font-mono text-foreground">
                          {formatBytes(sig.byte_length)}
                        </dd>
                      </div>
                    </dl>
                  </article>
                )
              })}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

export default InspectorDrawer
