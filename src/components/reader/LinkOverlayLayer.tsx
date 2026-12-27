import { useEffect, useRef, useState } from "react"
import { NativePdfEngine, type Viewport } from "../../services/pdf/engine"
import { pdfBoxToViewport } from "../../utils/coordinates"
import type { PdfLinkItem } from "../../types"
import {
  AlertCircleIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
} from "../../icons"

export interface LinkOverlayLayerProps {
  docId: string
  pageIndex: number
  viewport: Viewport
  activeTool?: string
  onNavigateToPage: (page: number) => void
  onNotice?: (message: string, isError?: boolean) => void
}

interface LinkBadgeInfo {
  label: string
  subtitle: string
  isExternal: boolean
  isBlocked: boolean
}

function describeLink(link: PdfLinkItem): LinkBadgeInfo {
  if (link.kind === "page") {
    const pageNum = link.target_page
    return {
      label: pageNum && pageNum > 0 ? `Page ${pageNum}` : "Internal link",
      subtitle:
        pageNum && pageNum > 0 ? "Jump to page" : "Destination unavailable",
      isExternal: false,
      isBlocked: false,
    }
  }

  const rawUri = (link.uri ?? "").trim()
  if (!rawUri) {
    return {
      label: "External link",
      subtitle: "Missing target URI",
      isExternal: true,
      isBlocked: true,
    }
  }

  if (/^mailto:/i.test(rawUri)) {
    const addr = rawUri.replace(/^mailto:/i, "").split("?")[0] || rawUri
    return {
      label: addr,
      subtitle: "Email link",
      isExternal: true,
      isBlocked: false,
    }
  }

  if (/^https?:\/\//i.test(rawUri)) {
    try {
      const parsed = new URL(rawUri)
      const pathPart =
        parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : ""
      const combined = `${parsed.hostname}${pathPart}`
      const truncated =
        combined.length > 36 ? `${combined.slice(0, 35)}…` : combined
      return {
        label: truncated,
        subtitle: parsed.protocol.replace(":", "").toUpperCase(),
        isExternal: true,
        isBlocked: false,
      }
    } catch {
      return {
        label: rawUri.slice(0, 36),
        subtitle: "External URL",
        isExternal: true,
        isBlocked: false,
      }
    }
  }

  const schemeMatch = rawUri.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
  const scheme = schemeMatch ? `${schemeMatch[1]}:` : "unknown"
  return {
    label: `Blocked (${scheme})`,
    subtitle: "Unsafe URL scheme",
    isExternal: true,
    isBlocked: true,
  }
}

export function LinkOverlayLayer({
  docId,
  pageIndex,
  viewport,
  activeTool = "select",
  onNavigateToPage,
  onNotice,
}: LinkOverlayLayerProps) {
  const [links, setLinks] = useState<PdfLinkItem[]>([])
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)

  const pointerDownRef = useRef<{
    pointerId: number
    clientX: number
    clientY: number
    index: number
  } | null>(null)
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const onNavigateRef = useRef(onNavigateToPage)
  onNavigateRef.current = onNavigateToPage
  const onNoticeRef = useRef(onNotice)
  onNoticeRef.current = onNotice

  const isSelectMode = activeTool === "select"

  useEffect(() => {
    let cancelled = false
    setLinks([])
    setHoveredIdx(null)

    NativePdfEngine.getPageLinks(docId, pageIndex)
      .then((items) => {
        if (!cancelled) {
          setLinks(Array.isArray(items) ? items : [])
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn(
            `[LinkOverlayLayer] Failed to fetch links for ${docId} page ${pageIndex}:`,
            err,
          )
          setLinks([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [docId, pageIndex])

  useEffect(() => {
    if (!isSelectMode) {
      setHoveredIdx(null)
      pointerDownRef.current = null
    }
  }, [isSelectMode])

  useEffect(() => {
    return () => {
      if (errorTimerRef.current) {
        clearTimeout(errorTimerRef.current)
      }
    }
  }, [])

  const reportError = (message: string) => {
    if (onNoticeRef.current) {
      onNoticeRef.current(message, true)
      return
    }
    setLocalError(message)
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
    errorTimerRef.current = setTimeout(() => {
      setLocalError(null)
    }, 3600)
  }

  const activateLink = async (link: PdfLinkItem) => {
    if (link.kind === "page") {
      if (link.target_page !== null && link.target_page > 0) {
        onNavigateRef.current(link.target_page)
      } else {
        reportError("This link does not specify a valid target page.")
      }
      return
    }

    const rawUri = (link.uri ?? "").trim()
    if (!rawUri) {
      reportError("This external link has no target URL.")
      return
    }

    try {
      await NativePdfEngine.openExternalUri(rawUri)
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Blocked unsafe URL scheme or failed to open link."
      reportError(msg)
    }
  }

  if (links.length === 0 && !localError) {
    return null
  }

  const activeHoveredLink =
    hoveredIdx !== null && links[hoveredIdx] ? links[hoveredIdx] : null
  const activeHoveredBox = activeHoveredLink
    ? pdfBoxToViewport(viewport, activeHoveredLink)
    : null
  const activeHoveredInfo = activeHoveredLink
    ? describeLink(activeHoveredLink)
    : null

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[18]"
      data-link-overlay="true"
    >
      {links.map((link, idx) => {
        const box = pdfBoxToViewport(viewport, link)
        const info = describeLink(link)
        const isHovered = isSelectMode && hoveredIdx === idx

        return (
          <a
            key={`${pageIndex}-${idx}-${link.x}-${link.y}`}
            href={
              link.kind === "uri" && link.uri && !info.isBlocked
                ? link.uri
                : undefined
            }
            role="link"
            tabIndex={isSelectMode ? 0 : -1}
            draggable={false}
            aria-label={
              link.kind === "page"
                ? `Go to ${info.label}`
                : `Open external link ${info.label}`
            }
            data-link-kind={link.kind}
            style={{
              left: box.left,
              top: box.top,
              width: box.width,
              height: box.height,
            }}
            className={`absolute rounded-[2px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              isSelectMode
                ? "pointer-events-auto cursor-pointer hover:bg-primary/14 hover:ring-1 hover:ring-primary/55 focus-visible:bg-primary/18"
                : "pointer-events-none"
            } ${isHovered ? "bg-primary/14 ring-1 ring-primary/55" : ""}`}
            onMouseEnter={() => {
              if (isSelectMode) setHoveredIdx(idx)
            }}
            onMouseLeave={() => {
              setHoveredIdx((prev) => (prev === idx ? null : prev))
            }}
            onFocus={() => {
              if (isSelectMode) setHoveredIdx(idx)
            }}
            onBlur={() => {
              setHoveredIdx((prev) => (prev === idx ? null : prev))
            }}
            onPointerDown={(e) => {
              if (!isSelectMode || e.button !== 0) return
              pointerDownRef.current = {
                pointerId: e.pointerId,
                clientX: e.clientX,
                clientY: e.clientY,
                index: idx,
              }
            }}
            onPointerUp={(e) => {
              if (!isSelectMode || e.button !== 0) return
              const start = pointerDownRef.current
              pointerDownRef.current = null
              if (
                !start ||
                start.pointerId !== e.pointerId ||
                start.index !== idx
              ) {
                return
              }
              const travel = Math.hypot(
                e.clientX - start.clientX,
                e.clientY - start.clientY,
              )
              const selectedText = window.getSelection()?.toString() ?? ""
              if (travel <= 4 && selectedText.length === 0) {
                void activateLink(link)
              }
            }}
            onPointerCancel={() => {
              pointerDownRef.current = null
            }}
            onClick={(e) => {
              e.preventDefault()
            }}
            onKeyDown={(e) => {
              if (!isSelectMode) return
              if (e.key === "Enter") {
                e.preventDefault()
                void activateLink(link)
              }
            }}
          />
        )
      })}

      {/* Hover destination badge, clamped within page viewport bounds */}
      {isSelectMode && activeHoveredBox && activeHoveredInfo && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute z-30 flex max-w-[230px] items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground shadow-lg popover-in"
          style={{
            left: Math.min(
              Math.max(6, activeHoveredBox.left),
              Math.max(6, viewport.width - 236),
            ),
            top:
              activeHoveredBox.top >= 34
                ? activeHoveredBox.top - 30
                : Math.min(
                    Math.max(6, viewport.height - 30),
                    activeHoveredBox.top + activeHoveredBox.height + 6,
                  ),
          }}
        >
          {activeHoveredInfo.isBlocked ? (
            <AlertCircleIcon
              size={12}
              className="shrink-0 text-[var(--status-danger)]"
            />
          ) : activeHoveredInfo.isExternal ? (
            <GlobeIcon size={12} className="shrink-0 text-primary" />
          ) : (
            <ArrowRightIcon size={12} className="shrink-0 text-primary" />
          )}
          <span className="truncate font-medium">{activeHoveredInfo.label}</span>
          {activeHoveredInfo.isExternal && !activeHoveredInfo.isBlocked && (
            <ExternalLinkIcon
              size={10}
              className="shrink-0 text-muted-foreground"
            />
          )}
        </div>
      )}

      {/* Fallback inline error notice when parent did not wire onNotice */}
      {localError && (
        <div
          role="alert"
          className="pointer-events-auto absolute bottom-3 right-3 z-30 flex items-center gap-2 rounded-lg border border-[var(--status-danger)]/40 bg-card px-3 py-1.5 text-[11px] text-foreground shadow-lg"
        >
          <AlertCircleIcon
            size={13}
            className="shrink-0 text-[var(--status-danger)]"
          />
          <span className="max-w-[240px] truncate">{localError}</span>
        </div>
      )}
    </div>
  )
}

export default LinkOverlayLayer
