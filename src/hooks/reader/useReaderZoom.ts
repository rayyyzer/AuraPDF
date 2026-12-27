import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react"
import type { ContinuousViewRef } from "../../components/reader/ContinuousView"
import { computeClampedPinchTransform } from "../../components/reader/zoomGeometry"
import { NativePdfEngine } from "../../services/pdf/engine"
import type { TabState, ViewMode } from "../../types"

export type FitMode = "page" | "width" | "manual" | "actual"

interface UseReaderZoomParams {
  docId: string | undefined
  zoom: number
  page: number
  rotation: number
  viewMode: ViewMode
  isDocReady: boolean
  initGenerationRef: React.MutableRefObject<number>
  containerRef: React.RefObject<HTMLDivElement | null>
  canvasContainerRef: React.RefObject<HTMLDivElement | null>
  previewWrapperRef: React.RefObject<HTMLDivElement | null>
  continuousViewRef: React.RefObject<ContinuousViewRef | null>
  onTabUpdate: (update: Partial<TabState>) => void
  onError: (msg: string) => void
}

export function useReaderZoom({
  docId,
  zoom,
  page,
  rotation,
  viewMode,
  isDocReady,
  initGenerationRef,
  containerRef,
  canvasContainerRef,
  previewWrapperRef,
  continuousViewRef,
  onTabUpdate,
  onError,
}: UseReaderZoomParams) {
  const [fitMode, setFitMode] = useState<FitMode>("manual")

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pinchHudRef = useRef<HTMLDivElement>(null)
  const pinchHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingZoomAnchorRef = useRef<{
    scrollEl: HTMLElement
    previewEl: HTMLElement
    pageIndex: number | null
    u: number
    v: number
    focalClientX: number
    focalClientY: number
    clearPinchTransform: boolean
  } | null>(null)
  const targetZoomRef = useRef(zoom)
  const pinchStateRef = useRef<{
    active: boolean
    baseZoom: number
    touchAnchorZoom: number
    currentScale: number
    curClientX: number
    curClientY: number
    lastClientX: number
    lastClientY: number
    lastTx: number
    lastTy: number
    lastRatio: number
    availLeft: number
    availTop: number
    availWidth: number
    availHeight: number
    centerVertical: boolean
    basePreviewRect: DOMRect
    scrollEl: HTMLElement
    previewEl: HTMLElement
    wheelTimer: ReturnType<typeof setTimeout> | null
    rafId: number | null
    startDist: number
  } | null>(null)

  const showZoomHud = useCallback((pct: number, persistMs = 650) => {
    const hud = pinchHudRef.current
    if (!hud) return
    hud.textContent = `${Math.round(pct)}%`
    hud.classList.remove("opacity-0", "scale-95")
    hud.classList.add("opacity-100", "scale-100")
    if (pinchHudTimerRef.current) clearTimeout(pinchHudTimerRef.current)
    pinchHudTimerRef.current = setTimeout(() => {
      pinchHudTimerRef.current = null
      const el = pinchHudRef.current
      if (!el) return
      el.classList.remove("opacity-100", "scale-100")
      el.classList.add("opacity-0", "scale-95")
    }, persistMs)
  }, [])

  const findAnchorTarget = useCallback(
    (
      scrollEl: HTMLElement,
      previewEl: HTMLElement,
      clientX: number,
      clientY: number,
    ): { el: HTMLElement; pageIndex: number | null } => {
      const candidates = Array.from(
        scrollEl.querySelectorAll<HTMLElement>("[data-page-index]"),
      )
      if (candidates.length === 0) return { el: previewEl, pageIndex: null }

      let bestEl = candidates[0]
      let bestDist = Infinity
      for (const candidate of candidates) {
        const r = candidate.getBoundingClientRect()
        const dx =
          clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0
        const dy =
          clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0
        const dist = dx * dx + dy * dy
        if (dist < bestDist) {
          bestDist = dist
          bestEl = candidate
          if (dist === 0) break
        }
      }
      const rawIdx = bestEl.getAttribute("data-page-index")
      const parsedIdx = rawIdx !== null ? Number(rawIdx) : NaN
      return {
        el: bestEl,
        pageIndex: Number.isFinite(parsedIdx) ? parsedIdx : null,
      }
    },
    [],
  )

  const getZoomElements = useCallback((): {
    scrollEl: HTMLElement | null
    previewEl: HTMLElement | null
  } => {
    if (viewMode.includes("continuous")) {
      return {
        scrollEl: continuousViewRef.current?.getScrollElement() ?? null,
        previewEl: continuousViewRef.current?.getPreviewElement() ?? null,
      }
    }
    return {
      scrollEl: canvasContainerRef.current,
      previewEl: previewWrapperRef.current,
    }
  }, [viewMode, continuousViewRef, canvasContainerRef, previewWrapperRef])

  const applyPinchTransformToDom = useCallback(
    (state: NonNullable<typeof pinchStateRef.current>) => {
      const ratio = state.currentScale / state.baseZoom
      const { tx, ty } = computeClampedPinchTransform({
        baseLeft: state.basePreviewRect.left,
        baseTop: state.basePreviewRect.top,
        baseWidth: state.basePreviewRect.width,
        baseHeight: state.basePreviewRect.height,
        availLeft: state.availLeft,
        availTop: state.availTop,
        availWidth: state.availWidth,
        availHeight: state.availHeight,
        curClientX: state.curClientX,
        curClientY: state.curClientY,
        lastClientX: state.lastClientX,
        lastClientY: state.lastClientY,
        lastTx: state.lastTx,
        lastTy: state.lastTy,
        lastRatio: state.lastRatio,
        nextRatio: ratio,
        centerVertical: state.centerVertical,
      })
      state.lastClientX = state.curClientX
      state.lastClientY = state.curClientY
      state.lastTx = tx
      state.lastTy = ty
      state.lastRatio = ratio
      state.previewEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`
    },
    [],
  )

  const commitPinchZoom = useCallback(() => {
    const state = pinchStateRef.current
    if (!state || !state.active) return

    if (state.wheelTimer) {
      clearTimeout(state.wheelTimer)
      state.wheelTimer = null
    }
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId)
      state.rafId = null
      applyPinchTransformToDom(state)
    }

    const finalZoom = Math.max(
      10,
      Math.min(500, Math.round(state.currentScale)),
    )
    const { previewEl, scrollEl, curClientX, curClientY, baseZoom } = state
    const lastTx = state.lastTx
    const lastTy = state.lastTy

    state.active = false
    pinchStateRef.current = null

    if (finalZoom === baseZoom) {
      previewEl.style.transform = ""
      previewEl.style.transformOrigin = ""
      previewEl.style.transition = ""
      if (Math.abs(lastTx) > 0.5) {
        scrollEl.scrollLeft = Math.max(0, scrollEl.scrollLeft - lastTx)
      }
      if (Math.abs(lastTy) > 0.5) {
        scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - lastTy)
      }
      showZoomHud(baseZoom, 350)
      return
    }

    const anchor = findAnchorTarget(scrollEl, previewEl, curClientX, curClientY)
    const elRect = anchor.el.getBoundingClientRect()
    const u =
      elRect.width > 0
        ? Math.max(0, Math.min(1, (curClientX - elRect.left) / elRect.width))
        : 0.5
    const v =
      elRect.height > 0
        ? Math.max(0, Math.min(1, (curClientY - elRect.top) / elRect.height))
        : 0.5

    pendingZoomAnchorRef.current = {
      scrollEl,
      previewEl,
      pageIndex: anchor.pageIndex,
      u,
      v,
      focalClientX: curClientX,
      focalClientY: curClientY,
      clearPinchTransform: true,
    }

    setFitMode("manual")
    targetZoomRef.current = finalZoom
    showZoomHud(finalZoom, 550)
    onTabUpdate({ zoom: finalZoom })
  }, [onTabUpdate, findAnchorTarget, showZoomHud, applyPinchTransformToDom])

  const applyAnchoredZoom = useCallback(
    (
      targetZoom: number,
      focalPoint?: { clientX: number; clientY: number },
      preserveFitMode = false,
      showHud = true,
    ) => {
      const nextZoom = Math.max(10, Math.min(500, Math.round(targetZoom)))
      if (nextZoom === zoomRef.current) return

      if (pinchStateRef.current?.active) {
        const s = pinchStateRef.current
        if (s.wheelTimer) clearTimeout(s.wheelTimer)
        if (s.rafId !== null) cancelAnimationFrame(s.rafId)
        s.previewEl.style.transform = ""
        s.previewEl.style.transformOrigin = ""
        s.previewEl.style.transition = ""
        pinchStateRef.current = null
      }

      const { scrollEl, previewEl } = getZoomElements()
      if (scrollEl && previewEl) {
        const scrollRect = scrollEl.getBoundingClientRect()
        const focalX =
          focalPoint?.clientX ?? scrollRect.left + scrollRect.width / 2
        const focalY =
          focalPoint?.clientY ?? scrollRect.top + scrollRect.height / 2
        const anchor = findAnchorTarget(scrollEl, previewEl, focalX, focalY)
        const elRect = anchor.el.getBoundingClientRect()
        const u =
          elRect.width > 0
            ? Math.max(0, Math.min(1, (focalX - elRect.left) / elRect.width))
            : 0.5
        const v =
          elRect.height > 0
            ? Math.max(0, Math.min(1, (focalY - elRect.top) / elRect.height))
            : 0.5

        pendingZoomAnchorRef.current = {
          scrollEl,
          previewEl,
          pageIndex: anchor.pageIndex,
          u,
          v,
          focalClientX: focalX,
          focalClientY: focalY,
          clearPinchTransform: false,
        }
      }

      if (!preserveFitMode) setFitMode("manual")
      targetZoomRef.current = nextZoom
      if (showHud) showZoomHud(nextZoom, 550)
      onTabUpdate({ zoom: nextZoom })
    },
    [getZoomElements, findAnchorTarget, onTabUpdate, showZoomHud],
  )

  const setZoom = useCallback(
    (z: number, preserveFitMode = false, showHud = true) => {
      const next = Math.max(10, Math.min(500, Math.round(z)))
      if (next === zoomRef.current) {
        if (!preserveFitMode) setFitMode("manual")
        return
      }
      applyAnchoredZoom(next, undefined, preserveFitMode, showHud)
    },
    [applyAnchoredZoom],
  )

  const zoomIn = useCallback(() => {
    const cur = zoomRef.current
    const step = cur >= 200 ? 25 : 10
    applyAnchoredZoom(Math.min(500, cur + step))
  }, [applyAnchoredZoom])

  const zoomOut = useCallback(() => {
    const cur = zoomRef.current
    const step = cur > 200 ? 25 : 10
    applyAnchoredZoom(Math.max(10, cur - step))
  }, [applyAnchoredZoom])

  const handleFit = useCallback(
    async (
      mode: "page" | "width" | "actual",
      isResize = false,
      showHud = true,
    ): Promise<boolean> => {
      if (!docId) return false
      if (!isResize) setFitMode(mode)
      if (mode === "actual") {
        setZoom(100, false, showHud)
        return true
      }
      if (
        !containerRef.current ||
        containerRef.current.clientWidth <= 0 ||
        containerRef.current.clientHeight <= 0
      ) {
        return false
      }
      const meta = await NativePdfEngine.getPageMeta(docId, page - 1)
      const viewport = NativePdfEngine.getViewport(meta, 1, rotation)

      if (!containerRef.current) return false
      const availW = containerRef.current.clientWidth - 32
      const availH = containerRef.current.clientHeight - 16

      const pageW = viewport.width
      const pageH = viewport.height

      let nextZoom: number
      if (mode === "page") {
        const scaleW = availW / pageW
        const scaleH = availH / pageH
        nextZoom = Math.max(10, Math.floor(Math.min(scaleW, scaleH) * 100))
      } else {
        const scaleW = availW / pageW
        nextZoom = Math.max(10, Math.floor(scaleW * 100))
      }
      setZoom(nextZoom, true, showHud)
      return true
    },
    [docId, page, rotation, containerRef, setZoom],
  )

  useEffect(() => {
    if (!isDocReady || !docId || zoom > 0) return
    let active = true
    const generation = initGenerationRef.current
    const requestedMode = fitMode === "width" ? "width" : "page"
    let fitting = false

    async function fitAfterMount() {
      if (fitting || !docId) return
      const container = containerRef.current
      if (
        !container ||
        container.clientWidth <= 0 ||
        container.clientHeight <= 0
      )
        return
      fitting = true
      try {
        const fitted = await handleFit(requestedMode, false, false)
        if (!fitted || !active || generation !== initGenerationRef.current)
          return
      } catch (error) {
        if (!active || generation !== initGenerationRef.current) return
        const message = error instanceof Error ? error.message : String(error)
        console.error("[READER] fit failed", {
          docId,
          generation,
          error,
        })
        onError(`Unable to prepare the first page: ${message}`)
      } finally {
        fitting = false
      }
    }

    void fitAfterMount()
    const container = containerRef.current
    const observer = container
      ? new ResizeObserver(() => void fitAfterMount())
      : null
    if (observer && container) observer.observe(container)

    return () => {
      active = false
      observer?.disconnect()
    }
  }, [
    isDocReady,
    docId,
    zoom,
    fitMode,
    page,
    rotation,
    initGenerationRef,
    containerRef,
    handleFit,
    onError,
  ])

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current
    if (anchor) {
      anchor.previewEl.style.transform = ""
      anchor.previewEl.style.transformOrigin = ""
      anchor.previewEl.style.transition = ""
      anchor.previewEl.style.willChange = ""
    }

    if (viewMode.includes("continuous")) {
      continuousViewRef.current?.measureNow()
    }

    if (!anchor) return
    pendingZoomAnchorRef.current = null

    if (viewMode.includes("continuous") && anchor.pageIndex !== null) {
      continuousViewRef.current?.scrollToPageAnchor(
        anchor.pageIndex,
        anchor.u,
        anchor.v,
        anchor.focalClientX,
        anchor.focalClientY,
      )
      return
    }

    const { scrollEl, previewEl } = anchor
    const targetEl =
      anchor.pageIndex !== null
        ? scrollEl.querySelector<HTMLElement>(
            `[data-page-index="${anchor.pageIndex}"]`,
          ) ?? previewEl
        : previewEl
    if (!targetEl) return

    const elRect = targetEl.getBoundingClientRect()
    const desiredLeft = anchor.focalClientX - anchor.u * elRect.width
    const desiredTop = anchor.focalClientY - anchor.v * elRect.height
    const dx = elRect.left - desiredLeft
    const dy = elRect.top - desiredTop
    if (Math.abs(dx) > 0.5) {
      scrollEl.scrollLeft = Math.max(0, scrollEl.scrollLeft + dx)
    }
    if (Math.abs(dy) > 0.5) {
      scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + dy)
    }
  }, [zoom, viewMode, continuousViewRef])

  useEffect(() => {
    targetZoomRef.current = zoom
  }, [zoom])

  useEffect(() => {
    return () => {
      if (pinchHudTimerRef.current) {
        clearTimeout(pinchHudTimerRef.current)
        pinchHudTimerRef.current = null
      }
    }
  }, [])

  const commitPinchZoomRef = useRef(commitPinchZoom)
  commitPinchZoomRef.current = commitPinchZoom

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const schedulePinchFrame = () => {
      const state = pinchStateRef.current
      if (!state || !state.active) return
      showZoomHud(state.currentScale, 450)
      if (state.rafId !== null) return
      state.rafId = requestAnimationFrame(() => {
        const current = pinchStateRef.current
        if (!current || !current.active) return
        current.rafId = null
        applyPinchTransformToDom(current)
      })
    }

    const startPinchSession = (
      clientX: number,
      clientY: number,
      startDist = 0,
    ) => {
      const { scrollEl, previewEl } = getZoomElements()
      if (!scrollEl || !previewEl) return null

      const basePreviewRect = previewEl.getBoundingClientRect()
      const scrollRect = scrollEl.getBoundingClientRect()
      const stageEl = previewEl.parentElement
      const stageStyle = stageEl ? getComputedStyle(stageEl) : null
      const padLeft = stageStyle ? parseFloat(stageStyle.paddingLeft) || 0 : 0
      const padRight = stageStyle ? parseFloat(stageStyle.paddingRight) || 0 : 0
      const padTop = stageStyle ? parseFloat(stageStyle.paddingTop) || 0 : 0
      const padBottom = stageStyle
        ? parseFloat(stageStyle.paddingBottom) || 0
        : 0

      const availLeft = scrollRect.left + scrollEl.clientLeft + padLeft
      const availTop = scrollRect.top + scrollEl.clientTop + padTop
      const availWidth = Math.max(0, scrollEl.clientWidth - padLeft - padRight)
      const availHeight = Math.max(
        0,
        scrollEl.clientHeight - padTop - padBottom,
      )

      previewEl.style.transformOrigin = "0 0"
      previewEl.style.transition = "none"

      const initialZoom = zoomRef.current > 0 ? zoomRef.current : 100
      const state = {
        active: true,
        baseZoom: initialZoom,
        touchAnchorZoom: initialZoom,
        currentScale: initialZoom,
        curClientX: clientX,
        curClientY: clientY,
        lastClientX: clientX,
        lastClientY: clientY,
        lastTx: 0,
        lastTy: 0,
        lastRatio: 1,
        availLeft,
        availTop,
        availWidth,
        availHeight,
        centerVertical: !viewMode.includes("continuous"),
        basePreviewRect,
        scrollEl,
        previewEl,
        wheelTimer: null,
        rafId: null,
        startDist,
      }
      pinchStateRef.current = state
      return state
    }

    const isIgnoredPinchTarget = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null
      if (!el) return false
      return Boolean(
        el.closest("[role='dialog']") ||
          el.closest("[data-reader-sidebar]") ||
          el.closest("[data-menu-container]") ||
          el.closest("[data-selection-popover]"),
      )
    }

    const isContainerVisible = () => {
      const rect = container.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }

    const getPointerPair = (
      pointers: Map<number, { clientX: number; clientY: number }>,
    ) => {
      const iter = pointers.values()
      const first = iter.next().value
      const second = iter.next().value
      if (!first || !second) return null
      const dist = Math.hypot(
        second.clientX - first.clientX,
        second.clientY - first.clientY,
      )
      if (dist <= 0) return null
      return {
        dist,
        midX: (first.clientX + second.clientX) / 2,
        midY: (first.clientY + second.clientY) / 2,
      }
    }

    const activeTouchPointers = new Map<
      number,
      { clientX: number; clientY: number }
    >()
    let touchEventActive = false

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      if (!isContainerVisible() || zoomRef.current <= 0) return
      const targetNode = e.target as Node | null
      if (!targetNode || !container.contains(targetNode)) return
      e.preventDefault()

      if (isIgnoredPinchTarget(e.target)) {
        return
      }
      e.stopPropagation()

      const rawDelta =
        e.deltaMode === 1
          ? e.deltaY * 16
          : e.deltaMode === 2
            ? e.deltaY * 400
            : e.deltaY

      let state = pinchStateRef.current
      if (!state || !state.active) {
        if (rawDelta === 0) return
        window.getSelection()?.removeAllRanges()
        state = startPinchSession(e.clientX, e.clientY, 0)
        if (!state) return
      } else {
        state.curClientX = e.clientX
        state.curClientY = e.clientY
      }

      if (rawDelta !== 0) {
        const isDiscreteWheel = Math.abs(rawDelta) >= 40
        const clamped = isDiscreteWheel
          ? Math.sign(rawDelta) * Math.min(120, Math.abs(rawDelta))
          : Math.max(-36, Math.min(36, rawDelta))
        const sensitivity = isDiscreteWheel ? 0.0022 : 0.0115
        const factor = Math.exp(-clamped * sensitivity)

        state.currentScale = Math.max(
          10,
          Math.min(500, state.currentScale * factor),
        )
        schedulePinchFrame()
      }

      if (state.wheelTimer) clearTimeout(state.wheelTimer)
      state.wheelTimer = setTimeout(() => {
        commitPinchZoomRef.current()
      }, 180)
    }

    const beginOrReanchorTouchPinch = (
      midX: number,
      midY: number,
      dist: number,
    ) => {
      const existing = pinchStateRef.current
      if (existing?.active) {
        if (existing.wheelTimer) {
          clearTimeout(existing.wheelTimer)
          existing.wheelTimer = null
        }
        existing.startDist = dist
        existing.touchAnchorZoom = existing.currentScale
        existing.curClientX = midX
        existing.curClientY = midY
        return
      }
      startPinchSession(midX, midY, dist)
    }

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length < 2) return
      if (!isContainerVisible() || zoomRef.current <= 0) return
      if (isIgnoredPinchTarget(e.target)) return

      const [t1, t2] = [e.touches[0], e.touches[1]]
      const dist = Math.hypot(
        t2.clientX - t1.clientX,
        t2.clientY - t1.clientY,
      )
      if (dist <= 0) return

      touchEventActive = true
      e.preventDefault()
      e.stopPropagation()
      window.getSelection()?.removeAllRanges()

      const midX = (t1.clientX + t2.clientX) / 2
      const midY = (t1.clientY + t2.clientY) / 2
      beginOrReanchorTouchPinch(midX, midY, dist)
    }

    const handleTouchMove = (e: TouchEvent) => {
      if (!touchEventActive || e.touches.length < 2) return
      const state = pinchStateRef.current
      if (!state?.active || state.startDist <= 0) return

      e.preventDefault()
      e.stopPropagation()
      const [t1, t2] = [e.touches[0], e.touches[1]]
      const dist = Math.hypot(
        t2.clientX - t1.clientX,
        t2.clientY - t1.clientY,
      )
      if (dist <= 0) return

      state.curClientX = (t1.clientX + t2.clientX) / 2
      state.curClientY = (t1.clientY + t2.clientY) / 2
      const nextScale = (dist / state.startDist) * state.touchAnchorZoom
      state.currentScale = Math.max(10, Math.min(500, nextScale))

      schedulePinchFrame()
    }

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        touchEventActive = false
        if (pinchStateRef.current?.active && pinchStateRef.current.startDist > 0) {
          commitPinchZoomRef.current()
        }
      }
    }

    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return
      if (!isContainerVisible() || zoomRef.current <= 0) return
      if (isIgnoredPinchTarget(e.target)) return

      activeTouchPointers.set(e.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
      })

      if (touchEventActive || activeTouchPointers.size < 2) return
      const pair = getPointerPair(activeTouchPointers)
      if (!pair) return

      if (e.cancelable) e.preventDefault()
      window.getSelection()?.removeAllRanges()
      beginOrReanchorTouchPinch(pair.midX, pair.midY, pair.dist)
    }

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !activeTouchPointers.has(e.pointerId)) {
        return
      }
      activeTouchPointers.set(e.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
      })

      if (touchEventActive || activeTouchPointers.size < 2) return
      const state = pinchStateRef.current
      if (!state?.active || state.startDist <= 0) return

      const pair = getPointerPair(activeTouchPointers)
      if (!pair) return

      if (e.cancelable) e.preventDefault()
      state.curClientX = pair.midX
      state.curClientY = pair.midY
      const nextScale = (pair.dist / state.startDist) * state.touchAnchorZoom
      state.currentScale = Math.max(10, Math.min(500, nextScale))
      schedulePinchFrame()
    }

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return
      activeTouchPointers.delete(e.pointerId)
      if (
        !touchEventActive &&
        activeTouchPointers.size < 2 &&
        pinchStateRef.current?.active &&
        pinchStateRef.current.startDist > 0
      ) {
        commitPinchZoomRef.current()
      }
    }

    window.addEventListener("wheel", handleWheel, {
      capture: true,
      passive: false,
    })
    container.addEventListener("touchstart", handleTouchStart, {
      capture: true,
      passive: false,
    })
    container.addEventListener("touchmove", handleTouchMove, {
      capture: true,
      passive: false,
    })
    container.addEventListener("touchend", handleTouchEnd, {
      capture: true,
      passive: true,
    })
    container.addEventListener("touchcancel", handleTouchEnd, {
      capture: true,
      passive: true,
    })
    container.addEventListener("pointerdown", handlePointerDown, {
      capture: true,
      passive: false,
    })
    container.addEventListener("pointermove", handlePointerMove, {
      capture: true,
      passive: false,
    })
    container.addEventListener("pointerup", handlePointerUpOrCancel, {
      capture: true,
      passive: true,
    })
    container.addEventListener("pointercancel", handlePointerUpOrCancel, {
      capture: true,
      passive: true,
    })

    return () => {
      activeTouchPointers.clear()
      touchEventActive = false
      window.removeEventListener("wheel", handleWheel, true)
      container.removeEventListener("touchstart", handleTouchStart, true)
      container.removeEventListener("touchmove", handleTouchMove, true)
      container.removeEventListener("touchend", handleTouchEnd, true)
      container.removeEventListener("touchcancel", handleTouchEnd, true)
      container.removeEventListener("pointerdown", handlePointerDown, true)
      container.removeEventListener("pointermove", handlePointerMove, true)
      container.removeEventListener("pointerup", handlePointerUpOrCancel, true)
      container.removeEventListener(
        "pointercancel",
        handlePointerUpOrCancel,
        true,
      )
      if (pinchStateRef.current) {
        if (pinchStateRef.current.wheelTimer)
          clearTimeout(pinchStateRef.current.wheelTimer)
        if (pinchStateRef.current.rafId !== null)
          cancelAnimationFrame(pinchStateRef.current.rafId)
        pinchStateRef.current.previewEl.style.transform = ""
        pinchStateRef.current.previewEl.style.transformOrigin = ""
        pinchStateRef.current.previewEl.style.transition = ""
        pinchStateRef.current = null
      }
    }
  }, [containerRef, viewMode, getZoomElements, showZoomHud, applyPinchTransformToDom])

  return {
    fitMode,
    setFitMode,
    pinchHudRef,
    zoomIn,
    zoomOut,
    setZoom,
    handleFit,
  }
}
