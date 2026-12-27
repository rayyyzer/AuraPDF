import { useRef, useEffect, useState, memo } from "react"
import { LockIcon } from "../../icons"
import { NativePdfEngine } from "../../services/pdf/engine"
import {
  getBaseGeometry,
  getThumbnailGeometry,
} from "../../services/pdf/pageGeometry"
import { useAppStore } from "../../stores/useAppStore"
import { isTauriContext } from "../../services/tauri"
import { getCanvasSurfaceFilter, getSurfaceBackdropClass } from "./pageSurface"

export const PageThumbnail = memo(function PageThumbnail({
  docId,
  index,
  active,
  selected,
  rotation,
  aspectRatio: initialAspectRatio,
  maxWidth = 140,
  maxHeight,
  onClick,
  onShiftClick,
  onCtrlClick,
  hideLabel,
  path,
  encrypted,
  hideEncryptedBadge,
}: {
  docId: string
  index: number
  active?: boolean
  selected?: boolean
  rotation?: number
  aspectRatio?: number
  maxWidth?: number
  maxHeight?: number
  onClick: () => void
  onShiftClick?: () => void
  onCtrlClick?: () => void
  hideLabel?: boolean
  path?: string
  encrypted?: boolean
  hideEncryptedBadge?: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [lockedByPassword, setLockedByPassword] = useState(false)
  const [actualSize, setActualSize] = useState<{
    width: number
    height: number
  } | null>(null)

  const pageAppearance = useAppStore((state) => state.pageAppearance)
  const colorTheme = useAppStore((state) => state.colorTheme)
  const themeMode = useAppStore((state) => state.themeMode)
  const themeCacheSalt = isTauriContext() ? "" : `${themeMode}:${colorTheme}`
  const canvasSurfaceFilter = getCanvasSurfaceFilter(pageAppearance)

  const originalWidth = actualSize ? actualSize.width : 1000
  const originalHeight = actualSize
    ? actualSize.height
    : 1000 / (initialAspectRatio ?? 520 / 720)

  const baseGeometry = getBaseGeometry(
    originalWidth,
    originalHeight,
    rotation || 0,
  )
  const { width, height } = getThumbnailGeometry(
    baseGeometry,
    maxWidth,
    maxHeight,
  )

  useEffect(() => {
    let cancelled = false
    let observer: IntersectionObserver | undefined
    const host = hostRef.current
    if (!host) return

    const abortController = new AbortController()

    const load = async () => {
      try {
        let bytes: Uint8Array
        if (path && !(rotation || 0)) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2)
          const targetWidth = Math.max(48, Math.round(maxWidth * dpr))
          bytes = await NativePdfEngine.renderThumbnail(
            path,
            targetWidth,
            index,
            abortController.signal,
          )
        } else {
          if (path) {
            await NativePdfEngine.openDocument(docId, path)
          }

          const meta = await NativePdfEngine.getPageMeta(docId, index)
          if (!cancelled) {
            setActualSize({ width: meta.width, height: meta.height })
          }

          const actualBaseGeometry = getBaseGeometry(
            meta.width,
            meta.height,
            rotation || 0,
          )
          const { scale: actualThumbScale } = getThumbnailGeometry(
            actualBaseGeometry,
            maxWidth,
            maxHeight,
          )

          const renderScale = actualThumbScale * window.devicePixelRatio
          bytes = await NativePdfEngine.renderPage(
            docId,
            index,
            renderScale,
            rotation || 0,
            active ? 35 : 25,
            abortController.signal,
          )
        }

        if (cancelled || !canvasRef.current || abortController.signal.aborted) {
          return
        }
        if (bytes.byteLength < 8) {
          return
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, 8)
        const w = view.getUint32(0, true)
        const h = view.getUint32(4, true)

        const expectedBytes = 8 + w * h * 4
        const actualBytes = bytes.byteLength
        const valid = actualBytes >= expectedBytes

        if (!w || !h || !valid) {
          return
        }

        if (path && !(rotation || 0) && !cancelled) {
          setActualSize({ width: w, height: h })
        }

        const canvas = canvasRef.current
        canvas.width = w
        canvas.height = h

        const pixels = new Uint8ClampedArray(
          bytes.buffer,
          bytes.byteOffset + 8,
          w * h * 4,
        )
        const image = new ImageData(pixels as any, w, h)

        const ctx = canvas.getContext("2d", { alpha: false })

        ctx?.putImageData(image, 0, 0)

        if (!cancelled && !abortController.signal.aborted) {
          setReady(true)
        }
      } catch (err: any) {
        if (
          err?.name === "AbortError" ||
          (err?.message?.includes("timed out") && cancelled)
        ) {
          return
        }
        const errMsg = String(err?.message || err || "").toUpperCase()
        if (
          errMsg.includes("PASSWORD_PROTECTED") ||
          errMsg.includes("INCORRECT_PASSWORD")
        ) {
          NativePdfEngine.markDocumentEncrypted(docId)
          if (!cancelled) setLockedByPassword(true)
          return
        }
        console.error(
          `[PageThumbnail] Render failed for ${docId} page ${index}:`,
          err,
        )
      }
    }

    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect()
          void load()
        }
      },
      { rootMargin: "300px" },
    )
    observer.observe(host)
    return () => {
      cancelled = true
      abortController.abort()
      observer?.disconnect()
    }
  }, [docId, index, active, rotation, maxWidth, maxHeight, path, themeCacheSalt])

  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey && onShiftClick) {
      e.preventDefault()
      onShiftClick()
    } else if ((e.ctrlKey || e.metaKey) && onCtrlClick) {
      e.preventDefault()
      onCtrlClick()
    } else {
      onClick()
    }
  }

  const isEncrypted = Boolean(
    encrypted ||
      lockedByPassword ||
      NativePdfEngine.isDocumentEncrypted(docId),
  )
  const showEncryptedCover = !ready && isEncrypted

  return (
    <div
      className={`flex-col items-center justify-center outline-none cursor-pointer group ${
        hideLabel ? "inline-flex" : "w-full flex py-2.5 px-2"
      }`}
      onClick={handleClick}
      title={`Page ${index + 1}`}
    >
      <div
        ref={hostRef}
        data-page-appearance={pageAppearance}
        className={`relative mx-auto rounded-[5px] overflow-hidden transition-[transform,box-shadow,border-color] duration-200 ease-[var(--ease-out)] flex items-center justify-center shadow-sm ${
          showEncryptedCover
            ? "bg-[#0b1220] [.light_&]:bg-slate-100 border border-primary/25"
            : `${getSurfaceBackdropClass(pageAppearance)} border border-black/10 dark:border-white/10`
        } ${
          active
            ? "ring-2 ring-primary ring-offset-2 ring-offset-card shadow-md"
            : showEncryptedCover
              ? "group-hover:ring-1 group-hover:ring-primary/50 group-hover:shadow-md group-hover:-translate-y-0.5"
              : "group-hover:ring-1 group-hover:ring-primary/35 group-hover:shadow-md group-hover:-translate-y-0.5"
        } ${
          selected && !active
            ? "ring-1 ring-muted-foreground/60 ring-offset-1 ring-offset-card"
            : ""
        }`}
        style={{ width, height }}
      >
        <canvas
          ref={canvasRef}
          style={{ filter: canvasSurfaceFilter }}
          className={`w-full h-full object-contain transition-[opacity,filter] duration-300 ease-out ${
            ready ? "opacity-100" : "opacity-0"
          }`}
        />
        {ready && isEncrypted && !hideEncryptedBadge && width >= 48 && (
          <span
            data-encrypted-badge="true"
            className="pointer-events-none absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-md border border-primary/35 bg-card/95 text-primary shadow-xs [.light_&]:bg-white/95 [.light_&]:border-primary/40"
          >
            <LockIcon size={10} />
          </span>
        )}
        {showEncryptedCover ? (
          width < 48 ? (
            <div
              data-encrypted-thumbnail="true"
              className="absolute inset-0 flex items-center justify-center bg-primary/10 pointer-events-none select-none"
            >
              <LockIcon size={11} className="text-primary" />
            </div>
          ) : (
            <div
              data-encrypted-thumbnail="true"
              className="absolute inset-0 flex flex-col justify-between p-2 pointer-events-none select-none bg-gradient-to-b from-card via-secondary/90 to-background [.light_&]:from-slate-100 [.light_&]:via-slate-50 [.light_&]:to-slate-200/85"
            >
              <div className="pointer-events-none absolute inset-[3px] rounded-[4px] border border-primary/20" />
              <div className="relative flex items-center justify-between">
                <div className="w-3.5 h-1 rounded-full bg-primary/50" />
                <span className="text-[11px] font-mono font-semibold leading-none text-primary/85">
                  ENC
                </span>
              </div>
              <div className="relative mx-auto my-auto flex flex-col items-center gap-1.5">
                <div className="w-8 h-8 rounded-lg bg-primary/12 border border-primary/30 text-primary shadow-xs flex items-center justify-center">
                  <LockIcon size={14} />
                </div>
                <span className="text-[11px] font-semibold tracking-tight leading-none text-foreground [.light_&]:text-slate-800">
                  Locked
                </span>
              </div>
              <div className="relative space-y-1">
                <div className="w-3/5 h-0.5 rounded-full bg-primary/20" />
                <div className="w-2/5 h-0.5 rounded-full bg-primary/15" />
              </div>
            </div>
          )
        ) : (
          !ready && (
            <div
              className={`absolute inset-0 flex flex-col justify-between p-1.5 pointer-events-none bg-gradient-to-b select-none ${
                pageAppearance === "dark"
                  ? "from-[#141518] to-[#101114]"
                  : pageAppearance === "sepia"
                    ? "from-[#F2E9D8] to-[#EAE0CD]"
                    : "from-white to-stone-50"
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="w-4 h-1 rounded-full bg-primary/40" />
                <span
                  className={`text-[11px] leading-none font-mono font-medium tabular-nums ${
                    pageAppearance === "dark"
                      ? "text-white/45"
                      : "text-slate-500/70"
                  }`}
                >
                  {index + 1}
                </span>
              </div>
              <div className="space-y-1 my-auto px-0.5">
                <div
                  className={`w-4/5 h-0.5 rounded-xs ${
                    pageAppearance === "dark" ? "bg-white/20" : "bg-slate-400/30"
                  }`}
                />
                <div
                  className={`w-full h-0.5 rounded-xs ${
                    pageAppearance === "dark" ? "bg-white/15" : "bg-slate-400/20"
                  }`}
                />
                <div
                  className={`w-3/4 h-0.5 rounded-xs ${
                    pageAppearance === "dark" ? "bg-white/15" : "bg-slate-400/20"
                  }`}
                />
                <div
                  className={`w-1/2 h-0.5 rounded-xs ${
                    pageAppearance === "dark" ? "bg-white/10" : "bg-slate-400/15"
                  }`}
                />
              </div>
              <div
                className={`w-1/3 h-0.5 rounded-full ${
                  pageAppearance === "dark" ? "bg-white/15" : "bg-slate-400/25"
                }`}
              />
            </div>
          )
        )}
      </div>
      {!hideLabel && (
        <div className="mt-2 flex justify-center">
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] leading-none font-mono tabular-nums transition-colors duration-200 ${
              active
                ? "bg-primary text-primary-foreground font-medium shadow-xs"
                : "text-muted-foreground group-hover:text-foreground"
            }`}
          >
            {index + 1}
          </span>
        </div>
      )}
    </div>
  )
})
