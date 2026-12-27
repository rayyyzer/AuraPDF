import { useEffect, useMemo, useRef, useState } from "react"
import type { PrintOrientation } from "../../services/print"
import { ChevronLeftIcon, ChevronRightIcon, PrinterIcon, XIcon } from "../../icons"

/**
 * In-app print surface.
 *
 * Pressing Print lets the user pick page range, orientation, and annotation inclusion,
 * preview the exact sheet aspect & composited annotations, and hand off cleanly to
 * the system dialog without underlying canvas flicker.
 */
export default function PrintPreview({
  docId,
  docName,
  pageCount,
  currentPage,
  renderPreview,
  onClose,
  onPrint,
}: {
  docId: string
  docName: string
  pageCount: number
  currentPage: number
  renderPreview: (
    pageIndex: number,
    scale: number,
    includeAnnotations?: boolean,
  ) => Promise<string | null>
  onClose: () => void
  onPrint: (
    pages: number[],
    includeAnnotations: boolean,
    orientation: PrintOrientation,
    onAfterPrint?: () => void,
  ) => Promise<void> | void
}) {
  const [scope, setScope] = useState<"all" | "current" | "range">("all")
  const [rangeFrom, setRangeFrom] = useState(String(currentPage))
  const [rangeTo, setRangeTo] = useState(String(pageCount))
  const [orientation, setOrientation] = useState<PrintOrientation>("auto")
  const [includeAnnotations, setIncludeAnnotations] = useState(true)
  const [previewIdx, setPreviewIdx] = useState(0)
  const [preview, setPreview] = useState<string | null>(null)
  const [previewDims, setPreviewDims] = useState<{
    width: number
    height: number
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const requestRef = useRef(0)

  const pages = useMemo(() => {
    if (scope === "current") {
      return [Math.min(Math.max(1, currentPage), pageCount) - 1]
    }
    if (scope === "range") {
      const from = Math.max(1, Math.min(pageCount, Number(rangeFrom) || 1))
      const to = Math.max(1, Math.min(pageCount, Number(rangeTo) || pageCount))
      const start = Math.min(from, to)
      const end = Math.max(from, to)
      const list: number[] = []
      for (let page = start; page <= end; page += 1) list.push(page - 1)
      return list
    }
    return Array.from({ length: pageCount }, (_, index) => index)
  }, [scope, currentPage, pageCount, rangeFrom, rangeTo])

  const clampedPreviewPos = Math.min(previewIdx, Math.max(0, pages.length - 1))
  const activePreviewPage = pages[clampedPreviewPos] ?? 0

  useEffect(() => {
    setPreviewIdx(0)
  }, [scope, rangeFrom, rangeTo])

  useEffect(() => {
    const token = ++requestRef.current
    let cancelled = false
    setPreview(null)
    void renderPreview(activePreviewPage, 1.3, includeAnnotations)
      .then((url) => {
        if (!cancelled && token === requestRef.current) setPreview(url)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [docId, activePreviewPage, includeAnnotations, renderPreview])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [onClose])

  const effectivePreviewOrientation: "portrait" | "landscape" = useMemo(() => {
    if (orientation === "landscape") return "landscape"
    if (orientation === "portrait") return "portrait"
    if (previewDims && previewDims.width > previewDims.height) return "landscape"
    return "portrait"
  }, [orientation, previewDims])

  const previewAspectRatio = useMemo(() => {
    if (previewDims && previewDims.width > 0 && previewDims.height > 0) {
      const natural = previewDims.width / previewDims.height
      if (orientation === "landscape" && natural < 1) return 1 / natural
      if (orientation === "portrait" && natural > 1) return 1 / natural
      return natural
    }
    return effectivePreviewOrientation === "landscape" ? 297 / 210 : 210 / 297
  }, [previewDims, orientation, effectivePreviewOrientation])

  const handlePrint = async () => {
    if (pages.length === 0) return
    setBusy(true)
    let closedByAfterPrint = false
    try {
      await onPrint(pages, includeAnnotations, orientation, () => {
        closedByAfterPrint = true
        onClose()
      })
    } finally {
      window.setTimeout(() => {
        setBusy(false)
        if (!closedByAfterPrint) {
          onClose()
        }
      }, 250)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-[2px] px-4 backdrop-fade"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Print"
    >
      <div
        className="flex h-[min(86vh,700px)] w-[min(980px,94vw)] overflow-hidden rounded-2xl border border-border bg-card shadow-2xl modal-pop"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Left Options Column */}
        <div className="flex w-[290px] shrink-0 flex-col border-r border-border/70">
          <div className="flex items-center justify-between border-b border-border/70 px-5 py-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <PrinterIcon size={15} className="text-primary shrink-0" />
                <h2 className="text-[14px] font-semibold text-foreground">
                  Print
                </h2>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                {docName}
              </p>
            </div>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
            {/* Page Range */}
            <div>
              <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground/75">
                Pages
              </p>
              <div className="space-y-1">
                {[
                  { id: "all" as const, label: `All pages (${pageCount})` },
                  {
                    id: "current" as const,
                    label: `Current page (${currentPage})`,
                  },
                  { id: "range" as const, label: "Custom range" },
                ].map((option) => (
                  <label
                    key={option.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors ${
                      scope === option.id
                        ? "bg-primary/10 font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    <input
                      type="radio"
                      name="print-scope"
                      checked={scope === option.id}
                      onChange={() => setScope(option.id)}
                      className="accent-[var(--primary)]"
                    />
                    {option.label}
                  </label>
                ))}
              </div>

              {scope === "range" && (
                <div className="mt-2 flex items-center gap-2 pl-2">
                  <input
                    type="number"
                    min={1}
                    max={pageCount}
                    value={rangeFrom}
                    onChange={(event) => setRangeFrom(event.target.value)}
                    className="w-16 rounded-md border border-border bg-background px-2 py-1 text-[12px] text-foreground tabular-nums"
                    aria-label="From page"
                  />
                  <span className="text-[11px] text-muted-foreground">to</span>
                  <input
                    type="number"
                    min={1}
                    max={pageCount}
                    value={rangeTo}
                    onChange={(event) => setRangeTo(event.target.value)}
                    className="w-16 rounded-md border border-border bg-background px-2 py-1 text-[12px] text-foreground tabular-nums"
                    aria-label="To page"
                  />
                </div>
              )}
            </div>

            {/* Paper Orientation */}
            <div>
              <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground/75">
                Orientation
              </p>
              <div
                className="grid grid-cols-3 rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]"
                role="radiogroup"
                aria-label="Print orientation"
              >
                {(
                  [
                    { id: "auto", label: "Auto" },
                    { id: "portrait", label: "Portrait" },
                    { id: "landscape", label: "Landscape" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={orientation === item.id}
                    onClick={() => setOrientation(item.id)}
                    className={`rounded-md py-1.5 font-medium transition-colors ${
                      orientation === item.id
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Annotations */}
            <div>
              <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.07em] text-muted-foreground/75">
                Content
              </p>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-[12px] text-foreground transition-colors hover:bg-muted/60">
                <input
                  type="checkbox"
                  checked={includeAnnotations}
                  onChange={(event) =>
                    setIncludeAnnotations(event.target.checked)
                  }
                  className="mt-0.5 accent-[var(--primary)]"
                />
                <span>
                  Include annotations
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    Composited directly onto printed sheets.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border/70 px-5 py-3">
            <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
              {pages.length} sheet{pages.length === 1 ? "" : "s"} ·{" "}
              {effectivePreviewOrientation}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handlePrint()}
                disabled={busy || pages.length === 0}
                className="rounded-lg bg-primary px-4 py-1.5 text-[12px] font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "Opening…" : "Print"}
              </button>
            </div>
          </div>
        </div>

        {/* Live Sheet Preview Pane */}
        <div className="flex flex-1 flex-col bg-muted/30">
          <div className="flex items-center justify-between border-b border-border/70 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Sheet Preview
              </span>
              {pages.length > 1 && (
                <div className="flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] tabular-nums">
                  <button
                    type="button"
                    onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                    disabled={clampedPreviewPos === 0}
                    aria-label="Previous preview page"
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronLeftIcon size={12} />
                  </button>
                  <span className="px-1 font-mono text-[11px] tabular-nums text-foreground">
                    p.{activePreviewPage + 1} ({clampedPreviewPos + 1}/
                    {pages.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewIdx((i) => Math.min(pages.length - 1, i + 1))
                    }
                    disabled={clampedPreviewPos >= pages.length - 1}
                    aria-label="Next preview page"
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronRightIcon size={12} />
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Print Dialog"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <XIcon size={13} />
            </button>
          </div>

          <div className="flex flex-1 items-center justify-center overflow-hidden p-6">
            <div
              style={{ aspectRatio: String(previewAspectRatio) }}
              className={`relative flex items-center justify-center overflow-hidden rounded-[3px] bg-white shadow-2xl ring-1 ring-black/15 transition-[width,height] duration-200 ${
                effectivePreviewOrientation === "landscape"
                  ? "w-[min(100%,480px)] max-h-full"
                  : "h-[min(100%,480px)] max-w-full"
              }`}
            >
              {preview ? (
                <img
                  src={preview}
                  alt={`Preview of page ${activePreviewPage + 1}`}
                  onLoad={(e) => {
                    const img = e.currentTarget
                    if (img.naturalWidth && img.naturalHeight) {
                      setPreviewDims({
                        width: img.naturalWidth,
                        height: img.naturalHeight,
                      })
                    }
                  }}
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="page-skeleton h-full w-full" />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
