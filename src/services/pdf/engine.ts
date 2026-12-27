import { invoke } from "@tauri-apps/api/core"
import { isUnreadable, type UnifiedTextSegment } from "./text"
import { db } from "../db"
import { getFileVersion, isTauriContext } from "../tauri"
import type {
  DocumentInspectionReport,
  FormFieldDto,
  FormFieldUpdate,
  FormSaveResult,
  PageSourceSpec,
  PdfLinkItem,
} from "../../types"

/**
 * Must match `PIPELINE_VERSION` in `src-tauri/src/ocr.rs`. Cached OCR text stamped
 * with any other version is regenerated instead of being trusted.
 */
export const OCR_PIPELINE_VERSION = "v8"

export interface PageMeta {
  width: number
  height: number
}

export interface DocumentMeta {
  id: string
  num_pages: number
}

export interface Viewport {
  width: number
  height: number
  scale: number
  rotation: number
}

export class NativePdfEngine {
  private static readonly operationTimeoutMs = 30000
  private static docCache = new Map<string, DocumentMeta>()
  private static fileVersions = new Map<string, string>()
  private static documentGenerations = new Map<string, number>()
  private static openRequests = new Map<string, Promise<DocumentMeta>>()
  private static pageMetaCache = new Map<string, PageMeta>() // Keyed by `${id}-${pageIndex}`
  private static textLayerCache = new Map<string, UnifiedTextSegment[]>()
  private static pageLinksCache = new Map<string, PdfLinkItem[]>()
  private static pageFormFieldsCache = new Map<string, FormFieldDto[]>()
  private static inspectionCache = new Map<string, DocumentInspectionReport>()
  private static encryptedDocIds = new Set<string>()
  private static encryptedListeners = new Set<() => void>()
  private static readonly maxTextLayerEntries = 8

  public static markDocumentEncrypted(id: string): void {
    if (!id || this.encryptedDocIds.has(id)) return
    this.encryptedDocIds.add(id)
    for (const listener of this.encryptedListeners) {
      listener()
    }
  }

  public static isDocumentEncrypted(id: string): boolean {
    return this.encryptedDocIds.has(id)
  }

  public static getEncryptedDocumentIds(): ReadonlySet<string> {
    return this.encryptedDocIds
  }

  public static subscribeEncryptedDocuments(listener: () => void): () => void {
    this.encryptedListeners.add(listener)
    return () => {
      this.encryptedListeners.delete(listener)
    }
  }

  private static setCachedTextLayer(
    key: string,
    value: UnifiedTextSegment[],
  ): void {
    this.textLayerCache.delete(key)
    this.textLayerCache.set(key, value)
    while (this.textLayerCache.size > this.maxTextLayerEntries) {
      const oldestKey = this.textLayerCache.keys().next().value
      if (oldestKey) {
        this.textLayerCache.delete(oldestKey)
      } else {
        break
      }
    }
  }

  public static async warmupDocumentPages(
    id: string,
    count = 2,
  ): Promise<void> {
    try {
      const meta = this.docCache.get(id)
      if (!meta) return // Skip if document is not yet registered/opened in engine
      const totalPages = meta.num_pages
      const pagesToWarm = Math.min(totalPages, count)
      for (let p = 0; p < pagesToWarm; p++) {
        void this.getHybridTextLayer(id, p).catch(() => {})
      }
    } catch {
      // Background warmup errors are silently swallowed
    }
  }
  private static renderCache = new Map<string, Uint8Array>()
  private static renderCacheBytes = 0
  private static readonly maxRenderCacheEntries = 18
  private static readonly maxRenderCacheBytes = 96 * 1024 * 1024
  private static activeRenders = 0
  private static pendingRenders: Array<{
    key: string
    id: string
    priority: number
    run: () => Promise<Uint8Array>
    consumers: Set<{
      resolve: (value: Uint8Array) => void
      reject: (reason?: unknown) => void
      cleanup: () => void
    }>
    generation: number
  }> = []
  private static queuedRenders = new Map<
    string,
    {
      key: string
      id: string
      priority: number
      run: () => Promise<Uint8Array>
      consumers: Set<{
        resolve: (value: Uint8Array) => void
        reject: (reason?: unknown) => void
        cleanup: () => void
      }>
      generation: number
    }
  >()
  private static readonly maxConcurrentRenders = 2
  private static thumbnailCache = new Map<string, Uint8Array>()
  private static thumbnailCacheBytes = 0
  private static readonly maxThumbnailCacheEntries = 64
  private static readonly maxThumbnailCacheBytes = 24 * 1024 * 1024
  private static activeThumbnails = 0
  private static readonly maxConcurrentThumbnails = 3
  private static pendingThumbnails: Array<{
    key: string
    run: () => Promise<Uint8Array>
    resolve: (value: Uint8Array) => void
    reject: (reason?: unknown) => void
  }> = []
  private static queuedThumbnails = new Map<string, Promise<Uint8Array>>()

  private static withTimeout<T,>(
    operation: Promise<T>,
    label: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out`)),
        this.operationTimeoutMs,
      )
    })
    return Promise.race([operation, timeout]).finally(() => {
      if (timer) clearTimeout(timer)
    })
  }

  public static async openDocument(
    id: string,
    path: string,
    password?: string,
  ): Promise<DocumentMeta> {
    if (!isTauriContext()) {
      const meta = { id, num_pages: 5 }
      this.docCache.set(id, meta)
      return meta
    }
    const fileVersion = await getFileVersion(path)
    if (fileVersion) {
      const versionKey = `${fileVersion.size}:${fileVersion.modifiedAt ?? "unknown"}`
      const previousVersion = this.fileVersions.get(id)
      if (previousVersion !== undefined && previousVersion !== versionKey) {
        await this.invalidateDocumentCache(id, true)
        await invoke("pdf_close", { id }).catch(() => undefined)
      }
      this.fileVersions.set(id, versionKey)
    } else if (!this.fileVersions.has(id)) {
      this.fileVersions.set(id, "")
    }
    if (this.docCache.has(id)) {
      return this.docCache.get(id)!
    }
    const existing = password === undefined ? this.openRequests.get(id) : undefined
    if (existing) return existing
    const generation = this.documentGenerations.get(id) ?? 0
    const request = this.withTimeout(
      invoke<DocumentMeta>("pdf_open", {
        id,
        path,
        password: password ?? null,
      }),
      "Opening PDF",
    )
      .then((meta) => {
        if ((this.documentGenerations.get(id) ?? 0) === generation) {
          this.docCache.set(id, meta)
        }
        if (password) {
          this.markDocumentEncrypted(id)
        }
        return meta
      })
      .catch((err) => {
        const msg = String(
          (err as { message?: unknown })?.message ?? err ?? "",
        ).toUpperCase()
        if (
          msg.includes("PASSWORD_PROTECTED") ||
          msg.includes("INCORRECT_PASSWORD")
        ) {
          this.markDocumentEncrypted(id)
        }
        throw err
      })
      .finally(() => {
        if (this.openRequests.get(id) === request) this.openRequests.delete(id)
      })
    this.openRequests.set(id, request)
    return request
  }

  public static getCachedDocument(id: string): DocumentMeta | undefined {
    return this.docCache.get(id)
  }

  public static async invalidateDocumentCache(
    id: string,
    clearPersistedText: boolean = false,
  ): Promise<void> {
    this.documentGenerations.set(
      id,
      (this.documentGenerations.get(id) ?? 0) + 1,
    )
    this.docCache.delete(id)
    this.openRequests.delete(id)
    for (const key of this.pageMetaCache.keys()) {
      if (key.startsWith(`${id}-`)) this.pageMetaCache.delete(key)
    }
    for (const key of this.textLayerCache.keys()) {
      if (key.startsWith(`${id}-`)) this.textLayerCache.delete(key)
    }
    for (const key of this.pageLinksCache.keys()) {
      if (key.startsWith(`${id}-`)) this.pageLinksCache.delete(key)
    }
    for (const key of this.pageFormFieldsCache.keys()) {
      if (key.startsWith(`${id}-`)) this.pageFormFieldsCache.delete(key)
    }
    this.inspectionCache.delete(id)
    for (const key of this.inFlightOcr.keys()) {
      if (key.startsWith(`${id}-`)) this.inFlightOcr.delete(key)
    }
    for (let i = this.pendingRenders.length - 1; i >= 0; i--) {
      const task = this.pendingRenders[i]
      if (task.id === id) {
        this.pendingRenders.splice(i, 1)
        this.queuedRenders.delete(task.key)
        const err = new DOMException("Document changed", "AbortError")
        for (const consumer of task.consumers) {
          consumer.cleanup()
          consumer.reject(err)
        }
        task.consumers.clear()
      }
    }
    for (const [key, entry] of this.queuedRenders.entries()) {
      if (entry.id === id) {
        this.queuedRenders.delete(key)
        const err = new DOMException("Document changed", "AbortError")
        for (const consumer of entry.consumers) {
          consumer.cleanup()
          consumer.reject(err)
        }
        entry.consumers.clear()
      }
    }
    for (const [key, bytes] of this.renderCache.entries()) {
      if (key.startsWith(`${id}|`)) {
        this.renderCacheBytes -= bytes.byteLength
        this.renderCache.delete(key)
      }
    }
    if (this.renderCacheBytes < 0) this.renderCacheBytes = 0
    const thumbPrefix = `${id.toLowerCase()}|`
    for (const [key, bytes] of this.thumbnailCache.entries()) {
      if (key.startsWith(thumbPrefix)) {
        this.thumbnailCacheBytes -= bytes.byteLength
        this.thumbnailCache.delete(key)
      }
    }
    if (this.thumbnailCacheBytes < 0) this.thumbnailCacheBytes = 0
    if (clearPersistedText) {
      try {
        await db.clearCachedPageText(id)
      } catch (e) {
        console.warn(`[PDF_ENGINE] Failed to clear SQLite text cache for ${id}:`, e)
      }
    }
  }

  public static async closeDocument(id: string): Promise<void> {
    await this.invalidateDocumentCache(id, false)
    try {
      await invoke("pdf_close", { id })
    } catch (e) {
      console.warn(`[PDF_ENGINE] Failed to close native handle for ${id}:`, e)
    }
  }

  public static async getOutline(id: string): Promise<any[]> {
    if (!isTauriContext()) {
      return [
        { title: "Section 1: Executive Summary", page_index: 0, level: 0 },
        { title: "Section 2: High Performance Architecture", page_index: 1, level: 0 },
        { title: "Section 3: Precision Annotations", page_index: 2, level: 0 },
      ]
    }
    return await invoke("pdf_get_outline", { id })
  }

  public static async getTextLayer(
    id: string,
    pageIndex: number,
  ): Promise<UnifiedTextSegment[]> {
    const key = `${id}-${pageIndex}-native`
    const cached = this.textLayerCache.get(key)
    if (cached) return cached
    const generation = this.documentGenerations.get(id) ?? 0
    if (!isTauriContext()) {
      const mockResult: UnifiedTextSegment[] = [
        {
          id: `${OCR_PIPELINE_VERSION}-${id}:native:${pageIndex}:0`,
          text: `Vela PDF Document Preview — Page ${pageIndex + 1}`,
          x: 54,
          y: 770,
          width: 320,
          height: 18,
          source: "native" as const,
        },
        {
          id: `${OCR_PIPELINE_VERSION}-${id}:native:${pageIndex}:1`,
          text: "High-performance vector rendering and precision annotations layer.",
          x: 54,
          y: 740,
          width: 440,
          height: 14,
          source: "native" as const,
        },
      ]
      this.setCachedTextLayer(key, mockResult)
      return mockResult
    }
    const segments = await invoke<any[]>("pdf_get_text_layer", {
      id,
      pageIndex,
    })
    const result = segments.map((segment, index) => ({
      ...segment,
      id: `${OCR_PIPELINE_VERSION}-${id}:native:${pageIndex}:${index}`,
      source: "native" as const,
    }))
    if ((this.documentGenerations.get(id) ?? 0) === generation) {
      this.setCachedTextLayer(key, result)
    }
    return result
  }

  private static textLayerListeners = new Set<
    (docId: string, pageIndex: number, segments: UnifiedTextSegment[]) => void
  >()

  public static subscribeTextLayerUpdate(
    listener: (
      docId: string,
      pageIndex: number,
      segments: UnifiedTextSegment[],
    ) => void,
  ): () => void {
    this.textLayerListeners.add(listener)
    return () => {
      this.textLayerListeners.delete(listener)
    }
  }

  private static emitTextLayerUpdate(
    docId: string,
    pageIndex: number,
    segments: UnifiedTextSegment[],
  ): void {
    for (const listener of this.textLayerListeners) {
      try {
        listener(docId, pageIndex, segments)
      } catch {
        // Ignore subscriber errors so one unmounting card never breaks others.
      }
    }
  }

  public static async pdfPageNeedsOcr(
    id: string,
    pageIndex: number,
  ): Promise<boolean> {
    if (!isTauriContext()) return false
    try {
      return await invoke<boolean>("pdf_page_needs_ocr", { id, pageIndex })
    } catch {
      return false
    }
  }

  private static inFlightOcr = new Map<string, Promise<UnifiedTextSegment[]>>()

  public static async ocrPageDirect(
    id: string,
    pageIndex: number,
  ): Promise<UnifiedTextSegment[]> {
    if (!isTauriContext()) return []
    const key = `${id}-${pageIndex}-ocr`
    const cached = this.textLayerCache.get(key)
    if (cached) return cached

    const inFlight = this.inFlightOcr.get(key)
    if (inFlight) return inFlight

    let task!: Promise<UnifiedTextSegment[]>
    task = (async () => {
      const generation = this.documentGenerations.get(id) ?? 0
      try {
        const segments = await invoke<any[]>("pdf_ocr_page_direct", {
          id,
          pageIndex,
        })
        const result: UnifiedTextSegment[] = (segments || []).map(
          (seg, index) => ({
            ...seg,
            id: `${OCR_PIPELINE_VERSION}-${id}:ocr:${pageIndex}:${index}`,
            source: "ocr" as const,
          }),
        )
        if (
          result.length > 0 &&
          (this.documentGenerations.get(id) ?? 0) === generation
        ) {
          this.setCachedTextLayer(key, result)
        }
        return (this.documentGenerations.get(id) ?? 0) === generation
          ? result
          : []
      } finally {
        if (this.inFlightOcr.get(key) === task) this.inFlightOcr.delete(key)
      }
    })()

    this.inFlightOcr.set(key, task)
    return task
  }

  public static async getHybridTextLayer(
    id: string,
    pageIndex: number,
  ): Promise<UnifiedTextSegment[]> {
    const generation = this.documentGenerations.get(id) ?? 0
    const fileVersion = this.fileVersions.get(id) ?? ""
    const isCurrent = () =>
      (this.documentGenerations.get(id) ?? 0) === generation
    const hybridKey = `${id}-${pageIndex}-hybrid`
    const memCached = this.textLayerCache.get(hybridKey)
    if (memCached && memCached.length > 0) return memCached

    // 1. Check persistent SQLite cache. Cached OCR written by an older pipeline is
    //    discarded rather than patched around: the recognition and confidence logic
    //    changed, so old text cannot be trusted and must be regenerated.
    try {
      const cachedRow = await db.getCachedPageText(id, pageIndex, fileVersion)
      if (!isCurrent()) return []
      if (cachedRow && cachedRow.segments.length > 0) {
        const cached = cachedRow.segments as UnifiedTextSegment[]
        const ocrSegments = cached.filter((segment) => segment.source === "ocr")
        const matchesPipeline = cached.every((segment) =>
          String(segment.id || "").startsWith(`${OCR_PIPELINE_VERSION}-`),
        )
        const cachedChars = cached.reduce(
          (sum, segment) => sum + (segment.text || "").replace(/\s+/g, "").length,
          0,
        )
        const isUnverifiedLowCharNative =
          ocrSegments.length === 0 && cachedChars < 220
        if (
          matchesPipeline &&
          (cachedRow.manual ||
            (!isUnverifiedLowCharNative &&
              (ocrSegments.length > 0
                ? cachedChars >= 15
                : cachedChars >= 220)))
        ) {
          this.setCachedTextLayer(hybridKey, cached)
          return cached
        }
      }
    } catch (e) {
      console.warn(
        `[PDF_ENGINE] Failed to check SQLite text cache for page ${pageIndex}:`,
        e,
      )
    }

    // 2. Fetch word-granular native text layer
    const nativeSegments = await this.getTextLayer(id, pageIndex)
    if (!isCurrent()) return []
    const charCount = nativeSegments.reduce(
      (sum, s) => sum + (s.text ? s.text.replace(/\s+/g, "").length : 0),
      0,
    )

    // Detect pages that either have sparse native text (slides, scanned sheets, diagrams)
    // or embed raster images / pasted tables without indexed text inside them.
    const needsOcr =
      charCount < 220 ? true : await this.pdfPageNeedsOcr(id, pageIndex)
    if (!isCurrent()) return []

    if (!needsOcr && nativeSegments.length >= 8) {
      void db
        .saveCachedPageText(id, pageIndex, "native", nativeSegments, fileVersion)
        .catch(() => {})
      if (isCurrent()) this.setCachedTextLayer(hybridKey, nativeSegments)
      return nativeSegments
    }

    // Genuinely image-only page: nothing usable in the text layer.
    if (charCount < 15) {
      try {
        const ocrSegments = await this.ocrPageDirect(id, pageIndex)
        if (!isCurrent()) return []
        if (ocrSegments && ocrSegments.length > 0) {
          void db
            .saveCachedPageText(id, pageIndex, "ocr", ocrSegments, fileVersion)
            .catch(() => {})
          this.setCachedTextLayer(hybridKey, ocrSegments)
          return ocrSegments
        }
      } catch (err) {
        console.warn(
          `[PDF_ENGINE] Direct OCR failed for page ${pageIndex}:`,
          err,
        )
      }
      if (nativeSegments.length > 0 && isCurrent()) {
        this.setCachedTextLayer(hybridKey, nativeSegments)
      }
      return nativeSegments
    }

    // Hybrid page (slides with headers/links + pasted images, or sparse native text):
    // keep native word boxes and overlay non-colliding OCR words.
    try {
      const ocrSegments = await this.ocrPageDirect(id, pageIndex)
      if (!isCurrent()) return []
      if (!ocrSegments || ocrSegments.length === 0) {
        if (nativeSegments.length > 0) {
          this.setCachedTextLayer(hybridKey, nativeSegments)
        }
        return nativeSegments
      }

      // Filter out OCR words that collide with native text bounding boxes
      const isOverlapping = (a: UnifiedTextSegment, b: UnifiedTextSegment) => {
        const xOverlap = Math.max(
          0,
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
        )
        const yOverlap = Math.max(
          0,
          Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
        )
        const overlapArea = xOverlap * yOverlap
        const aArea = a.width * a.height
        return aArea > 0 && overlapArea / aArea > 0.35
      }

      const nonCollidingOcr = ocrSegments.filter(
        (ocr) => !nativeSegments.some((nat) => isOverlapping(ocr, nat)),
      )

      const merged = [...nativeSegments, ...nonCollidingOcr]
      // Sort reading order: top-to-bottom (PDF y descending), then left-to-right (x ascending)
      merged.sort((a, b) => {
        const lineA = Math.round(a.y / 8)
        const lineB = Math.round(b.y / 8)
        if (lineA !== lineB) return lineB - lineA
        return a.x - b.x
      })

      void db
        .saveCachedPageText(
          id,
          pageIndex,
          nonCollidingOcr.length > 0 ? "hybrid" : "native",
          merged,
          fileVersion,
        )
        .catch(() => {})
      if (isCurrent()) this.setCachedTextLayer(hybridKey, merged)
      return merged
    } catch (err) {
      console.warn(`[PDF_ENGINE] Hybrid OCR failed for page ${pageIndex}:`, err)
      if (nativeSegments.length > 0 && isCurrent()) {
        this.setCachedTextLayer(hybridKey, nativeSegments)
      }
      return nativeSegments
    }
  }

  /**
   * Re-reads a user-selected region at high resolution and persists the result as a
   * manual page override, so the automatic OCR pass will not replace it.
   */
  public static async ocrRegion(
    id: string,
    pageIndex: number,
    rect: { x: number; y: number; width: number; height: number },
    existing: UnifiedTextSegment[],
  ): Promise<UnifiedTextSegment[]> {
    if (!isTauriContext()) return []
    const generation = this.documentGenerations.get(id) ?? 0
    const segments = await invoke<any[]>("pdf_ocr_region", {
      id,
      pageIndex,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    })
    if ((this.documentGenerations.get(id) ?? 0) !== generation) return []

    const stamped: UnifiedTextSegment[] = (segments || []).map((segment, index) => ({
      ...segment,
      id: `${OCR_PIPELINE_VERSION}-${id}:region:${pageIndex}:${index}`,
      source: "ocr" as const,
    }))

    // Replace whatever the page pass found inside the re-read area; keep the rest.
    const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) => {
      const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
      const yOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
      return xOverlap > 0 && yOverlap > 0
    }
    const kept = existing.filter((segment) => !overlaps(segment, rect))
    const merged = [...kept, ...stamped]
    merged.sort((a, b) => {
      const lineA = Math.round(a.y / 8)
      const lineB = Math.round(b.y / 8)
      if (lineA !== lineB) return lineB - lineA
      return a.x - b.x
    })

    this.setCachedTextLayer(`${id}-${pageIndex}-hybrid`, merged)
    this.setCachedTextLayer(`${id}-${pageIndex}-ocr`, merged)
    this.emitTextLayerUpdate(id, pageIndex, merged)
    void db
      .saveCachedPageText(
        id,
        pageIndex,
        "ocr",
        merged,
        this.fileVersions.get(id) ?? "",
        true,
      )
      .catch((error) => {
        console.warn("[PDF_ENGINE] Failed to persist manual region OCR:", error)
      })

    return merged
  }


  public static async searchDocument(
    id: string,
    query: string,
  ): Promise<any[]> {
    const q = query.trim().toLowerCase()
    if (!q) return []
    if (!isTauriContext()) {
      if ("vela pdf".includes(q) || "velapdf".includes(q) || "document".includes(q) || "high".includes(q) || "preview".includes(q)) {
        return [{ page: 0, bounds: [{ x: 54, y: 770, width: 140, height: 18 }] }]
      }
      return []
    }

    // 1. Run native PDFium search
    let nativeMatches: Array<{ page: number; bounds: any[] }> = []
    try {
      nativeMatches = await invoke<any[]>("pdf_search_document", { id, query })
    } catch (e) {
      console.warn("[PDF_ENGINE] Native search failed:", e)
    }

    // 2. Fetch all cached OCR/hybrid text from SQLite and in-memory cache
    let dbCachedPages: Array<{
      page_index: number
      source: string
      segments: any[]
    }> = []
    try {
      dbCachedPages = await db.getAllCachedTextForDoc(id, this.fileVersions.get(id) ?? "")
    } catch (e) {
      console.warn("[PDF_ENGINE] Failed to get cached text for search:", e)
    }

    const ocrPagesMap = new Map<number, UnifiedTextSegment[]>()
    for (const p of dbCachedPages) {
      if (p.segments && p.segments.length > 0) {
        ocrPagesMap.set(p.page_index, p.segments)
      }
    }
    // Also merge any in-memory cached hybrid layers
    for (const [key, segments] of this.textLayerCache.entries()) {
      if (key.startsWith(`${id}-`) && key.endsWith("-hybrid")) {
        const match = key.match(/-(\d+)-hybrid$/)
        if (match) {
          const pIdx = parseInt(match[1], 10)
          if (!ocrPagesMap.has(pIdx)) {
            ocrPagesMap.set(pIdx, segments)
          }
        }
      }
    }

    // 3. Search OCR/hybrid pages for query
    const resultsMap = new Map<number, { page: number; bounds: any[] }>()

    // Initialize with native matches
    for (const nm of nativeMatches) {
      resultsMap.set(nm.page, { page: nm.page, bounds: [...nm.bounds] })
    }

    // Search OCR segments for each cached page
    for (const [pageIdx, segments] of ocrPagesMap.entries()) {
      const pageBounds: any[] = []

      // Unreadable segments are excluded from the index: matching them would return
      // confident-looking hits on text the pipeline could not actually read.
      const searchable = segments.filter((segment) => !isUnreadable(segment))

      // Single-segment matching (word or partial word)
      for (let i = 0; i < searchable.length; i++) {
        const seg = searchable[i]
        const segText = seg.text.toLowerCase()

        if (segText.includes(q)) {
          pageBounds.push({
            text: seg.text,
            x: seg.x,
            y: seg.y,
            width: seg.width,
            height: seg.height,
          })
          continue
        }

        // Multi-word phrase search across consecutive segments
        if (q.includes(" ") && i < searchable.length - 1) {
          let phrase = segText
          let endIdx = i
          for (let j = i + 1; j < Math.min(searchable.length, i + 8); j++) {
            phrase += " " + searchable[j].text.toLowerCase()
            if (phrase.includes(q)) {
              endIdx = j
              break
            }
          }
          if (endIdx > i) {
            // Found multi-word match spanning segments i..endIdx
            for (let k = i; k <= endIdx; k++) {
              pageBounds.push({
                text: searchable[k].text,
                x: searchable[k].x,
                y: searchable[k].y,
                width: searchable[k].width,
                height: searchable[k].height,
              })
            }
            i = endIdx // advance index
          }
        }
      }

      if (pageBounds.length > 0) {
        const existing = resultsMap.get(pageIdx)
        if (!existing || existing.bounds.length === 0) {
          resultsMap.set(pageIdx, { page: pageIdx, bounds: pageBounds })
        } else {
          // Merge avoiding duplicates
          const seen = new Set(
            existing.bounds.map((b) => `${Math.round(b.x)},${Math.round(b.y)}`),
          )
          for (const pb of pageBounds) {
            const key = `${Math.round(pb.x)},${Math.round(pb.y)}`
            if (!seen.has(key)) {
              existing.bounds.push(pb)
              seen.add(key)
            }
          }
        }
      }
    }

    return Array.from(resultsMap.values()).sort((a, b) => a.page - b.page)
  }

  public static async getPageMeta(
    id: string,
    pageIndex: number,
  ): Promise<PageMeta> {
    const key = `${id}-${pageIndex}`
    if (this.pageMetaCache.has(key)) {
      return this.pageMetaCache.get(key)!
    }
    if (!isTauriContext()) {
      const meta = { width: 595, height: 842 }
      this.pageMetaCache.set(key, meta)
      return meta
    }
    const generation = this.documentGenerations.get(id) ?? 0
    const meta = await this.withTimeout(
      invoke<PageMeta>("pdf_get_page_meta", { id, pageIndex }),
      "Loading page metadata",
    )
    if ((this.documentGenerations.get(id) ?? 0) === generation) {
      this.pageMetaCache.set(key, meta)
    }
    return meta
  }

  public static getCachedPageMeta(
    id: string,
    pageIndex: number,
  ): PageMeta | undefined {
    const key = `${id}-${pageIndex}`
    if (this.pageMetaCache.has(key)) {
      return this.pageMetaCache.get(key)
    }
    if (!isTauriContext()) {
      const meta = { width: 595, height: 842 }
      this.pageMetaCache.set(key, meta)
      return meta
    }
    return undefined
  }

  public static getBestCachedRender(
    id: string,
    pageIndex: number,
    scale: number,
    rotation: number,
  ): { bytes: Uint8Array; exact: boolean } | undefined {
    const exactKey = `${id}|${pageIndex}|${scale}|${rotation}`
    const exact = this.renderCache.get(exactKey)
    if (exact) {
      return { bytes: exact, exact: true }
    }
    const prefix = `${id}|${pageIndex}|`
    const suffix = `|${rotation}`
    let bestAbove: { scale: number; bytes: Uint8Array } | undefined
    let bestBelow: { scale: number; bytes: Uint8Array } | undefined
    for (const [k, v] of this.renderCache.entries()) {
      if (!k.startsWith(prefix) || !k.endsWith(suffix)) continue
      const scaleStr = k.slice(prefix.length, k.length - suffix.length)
      const cachedScale = Number(scaleStr)
      if (!Number.isFinite(cachedScale)) continue
      if (cachedScale >= scale) {
        if (!bestAbove || cachedScale < bestAbove.scale) {
          bestAbove = { scale: cachedScale, bytes: v }
        }
      } else if (!bestBelow || cachedScale > bestBelow.scale) {
        bestBelow = { scale: cachedScale, bytes: v }
      }
    }
    const chosen = bestAbove ?? bestBelow
    return chosen ? { bytes: chosen.bytes, exact: false } : undefined
  }

  public static getViewport(
    meta: PageMeta,
    scale: number,
    rotation: number,
  ): Viewport {
    const isLandscape = rotation === 90 || rotation === 270
    return {
      width: isLandscape ? meta.height * scale : meta.width * scale,
      height: isLandscape ? meta.width * scale : meta.height * scale,
      scale,
      rotation,
    }
  }

  public static cancelPendingRendersBelow(
    id: string,
    maxPriority: number,
  ): void {
    for (let i = this.pendingRenders.length - 1; i >= 0; i--) {
      const task = this.pendingRenders[i]
      if (task.id === id && task.priority <= maxPriority) {
        this.pendingRenders.splice(i, 1)
        this.queuedRenders.delete(task.key)
        const err = new DOMException("Superseded", "AbortError")
        for (const consumer of task.consumers) {
          consumer.cleanup()
          consumer.reject(err)
        }
        task.consumers.clear()
      }
    }
  }

  public static async renderPage(
    id: string,
    pageIndex: number,
    scale: number,
    rotation: number,
    priority = 0,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    if (!isTauriContext()) {
      const meta = { width: 595, height: 842 }
      const vp = this.getViewport(meta, scale, rotation)
      const w = Math.max(1, Math.round(vp.width))
      const h = Math.max(1, Math.round(vp.height))
      // Must match the native contract exactly: an 8-byte little-endian width/height
      // header followed by BGRA pixels. Without the header every page failed to decode in
      // the browser preview with "Invalid PDF bitmap".
      const buf = new Uint8Array(8 + w * h * 4)
      const header = new DataView(buf.buffer)
      header.setUint32(0, w, true)
      header.setUint32(4, h, true)
      buf.fill(255, 8)
      return buf
    }
    const key = `${id}|${pageIndex}|${scale}|${rotation}`
    const cached = this.renderCache.get(key)
    if (cached) {
      this.renderCache.delete(key)
      this.renderCache.set(key, cached)
      return cached
    }
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError")
    }

    const existing = this.queuedRenders.get(key)
    if (existing) {
      return new Promise<Uint8Array>((resolve, reject) => {
        const consumer = {
          resolve,
          reject,
          cleanup: () => {},
        }
        const onAbort = () => {
          existing.consumers.delete(consumer)
          consumer.cleanup()
          reject(new DOMException("Aborted", "AbortError"))
          if (existing.consumers.size === 0) {
            const idx = this.pendingRenders.indexOf(existing)
            if (idx !== -1) {
              this.pendingRenders.splice(idx, 1)
              this.queuedRenders.delete(key)
            }
          }
        }
        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true })
          consumer.cleanup = () => signal.removeEventListener("abort", onAbort)
        }
        existing.consumers.add(consumer)
        if (priority > existing.priority) {
          existing.priority = priority
          if (this.pendingRenders.includes(existing)) {
            this.pendingRenders.sort((a, b) => b.priority - a.priority)
          }
        }
      })
    }

    return new Promise<Uint8Array>((resolve, reject) => {
      const generation = this.documentGenerations.get(id) ?? 0
      const task = {
        key,
        id,
        priority,
        generation,
        consumers: new Set<{
          resolve: (value: Uint8Array) => void
          reject: (reason?: unknown) => void
          cleanup: () => void
        }>(),
        run: async () => {
          const response = await this.withTimeout(
            invoke<ArrayBuffer | number[]>("pdf_render_page", {
              id,
              pageIndex,
              scale,
              rotation,
            }),
            "Rendering PDF page",
          )
          return response instanceof ArrayBuffer
            ? new Uint8Array(response)
            : new Uint8Array(response as number[])
        },
      }

      const consumer = {
        resolve,
        reject,
        cleanup: () => {},
      }
      const onAbort = () => {
        task.consumers.delete(consumer)
        consumer.cleanup()
        reject(new DOMException("Aborted", "AbortError"))
        if (task.consumers.size === 0) {
          const idx = this.pendingRenders.indexOf(task)
          if (idx !== -1) {
            this.pendingRenders.splice(idx, 1)
            this.queuedRenders.delete(key)
          }
        }
      }
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true })
        consumer.cleanup = () => signal.removeEventListener("abort", onAbort)
      }
      task.consumers.add(consumer)

      this.queuedRenders.set(key, task)
      this.pendingRenders.push(task)
      this.pendingRenders.sort((a, b) => b.priority - a.priority)
      this.pumpRenders()
    })
  }

  private static pumpRenders() {
    while (
      this.activeRenders < this.maxConcurrentRenders &&
      this.pendingRenders.length > 0
    ) {
      const request = this.pendingRenders.shift()!
      this.activeRenders += 1
      request
        .run()
        .then((bytes) => {
          if (
            (this.documentGenerations.get(request.id) ?? 0) ===
              request.generation &&
            bytes.byteLength <= this.maxRenderCacheBytes
          ) {
            const existing = this.renderCache.get(request.key)
            if (existing) {
              this.renderCacheBytes -= existing.byteLength
              this.renderCache.delete(request.key)
            }
            this.renderCache.set(request.key, bytes)
            this.renderCacheBytes += bytes.byteLength
            while (
              this.renderCache.size > this.maxRenderCacheEntries ||
              this.renderCacheBytes > this.maxRenderCacheBytes
            ) {
              const oldest = this.renderCache.entries().next().value as
                | [string, Uint8Array]
                | undefined
              if (!oldest) break
              this.renderCache.delete(oldest[0])
              this.renderCacheBytes -= oldest[1].byteLength
            }
            if (this.renderCacheBytes < 0) this.renderCacheBytes = 0
          }
          if (this.queuedRenders.get(request.key) === request) {
            this.queuedRenders.delete(request.key)
          }
          for (const consumer of request.consumers) {
            consumer.cleanup()
            consumer.resolve(bytes)
          }
          request.consumers.clear()
        })
        .catch((err) => {
          if (this.queuedRenders.get(request.key) === request) {
            this.queuedRenders.delete(request.key)
          }
          for (const consumer of request.consumers) {
            consumer.cleanup()
            consumer.reject(err)
          }
          request.consumers.clear()
        })
        .finally(() => {
          this.activeRenders -= 1
          this.pumpRenders()
        })
    }
  }

  public static async renderThumbnail(
    path: string,
    maxWidth: number,
    pageIndex = 0,
    signal?: AbortSignal,
    accentColor?: string,
  ): Promise<Uint8Array> {
    const clampedWidth = Math.max(32, Math.min(1024, Math.round(maxWidth)))
    const isMock = !isTauriContext()
    const resolvedAccent = isMock
      ? (typeof document !== "undefined"
          ? getComputedStyle(document.documentElement)
              .getPropertyValue("--primary")
              .trim()
          : "") ||
        accentColor ||
        "#34A39C"
      : ""
    const key = isMock
      ? `${path.toLowerCase()}|${pageIndex}|${clampedWidth}|${resolvedAccent}`
      : `${path.toLowerCase()}|${pageIndex}|${clampedWidth}`

    const cached = this.thumbnailCache.get(key)
    if (cached) {
      this.thumbnailCache.delete(key)
      this.thumbnailCache.set(key, cached)
      return cached
    }

    if (isMock) {
      const w = clampedWidth
      const h = Math.round(clampedWidth * (842 / 595))
      const canvas =
        typeof document !== "undefined" ? document.createElement("canvas") : null
      if (canvas) {
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext("2d")
        if (ctx) {
          ctx.fillStyle = "#ffffff"
          ctx.fillRect(0, 0, w, h)
          ctx.fillStyle = resolvedAccent
          ctx.fillRect(Math.round(w * 0.12), Math.round(h * 0.1), Math.round(w * 0.35), Math.max(2, Math.round(h * 0.02)))
          ctx.fillStyle = "#0f172a"
          ctx.fillRect(Math.round(w * 0.12), Math.round(h * 0.17), Math.round(w * 0.68), Math.max(3, Math.round(h * 0.035)))
          ctx.fillStyle = "#cbd5e1"
          for (let i = 0; i < 6; i++) {
            const lineW = i === 5 ? 0.45 : 0.72 - (i % 3) * 0.08
            ctx.fillRect(
              Math.round(w * 0.12),
              Math.round(h * (0.28 + i * 0.075)),
              Math.round(w * lineW),
              Math.max(2, Math.round(h * 0.018)),
            )
          }
          const pixels = ctx.getImageData(0, 0, w, h).data
          const out = new Uint8Array(8 + w * h * 4)
          const header = new DataView(out.buffer)
          header.setUint32(0, w, true)
          header.setUint32(4, h, true)
          out.set(pixels, 8)
          return out
        }
      }
      const fallback = new Uint8Array(8 + w * h * 4)
      const header = new DataView(fallback.buffer)
      header.setUint32(0, w, true)
      header.setUint32(4, h, true)
      fallback.fill(255, 8)
      return fallback
    }

    const queued = this.queuedThumbnails.get(key)
    if (queued) return queued

    let cleanupAbort: (() => void) | undefined
    const promise = new Promise<Uint8Array>((resolve, reject) => {
      const task = {
        key,
        run: async () => {
          const response = await this.withTimeout(
            invoke<ArrayBuffer | number[]>("pdf_render_thumbnail", {
              path,
              maxWidth: clampedWidth,
              pageIndex,
            }),
            "Rendering PDF thumbnail",
          )
          return response instanceof ArrayBuffer
            ? new Uint8Array(response)
            : new Uint8Array(response as number[])
        },
        resolve: (bytes: Uint8Array) => {
          const prevThumb = this.thumbnailCache.get(key)
          if (prevThumb) {
            this.thumbnailCacheBytes -= prevThumb.byteLength
            this.thumbnailCache.delete(key)
          }
          if (bytes.byteLength <= this.maxThumbnailCacheBytes) {
            this.thumbnailCache.set(key, bytes)
            this.thumbnailCacheBytes += bytes.byteLength
            while (
              this.thumbnailCache.size > this.maxThumbnailCacheEntries ||
              this.thumbnailCacheBytes > this.maxThumbnailCacheBytes
            ) {
              const oldest = this.thumbnailCache.entries().next().value as
                | [string, Uint8Array]
                | undefined
              if (!oldest) break
              this.thumbnailCache.delete(oldest[0])
              this.thumbnailCacheBytes -= oldest[1].byteLength
            }
            if (this.thumbnailCacheBytes < 0) this.thumbnailCacheBytes = 0
          }
          resolve(bytes)
        },
        reject,
      }

      const onAbort = () => {
        const idx = this.pendingThumbnails.indexOf(task)
        if (idx !== -1) {
          this.pendingThumbnails.splice(idx, 1)
          reject(new DOMException("Aborted", "AbortError"))
        }
      }

      if (signal) {
        if (signal.aborted) {
          reject(new DOMException("Aborted", "AbortError"))
          return
        }
        signal.addEventListener("abort", onAbort, { once: true })
        cleanupAbort = () => signal.removeEventListener("abort", onAbort)
      }

      this.pendingThumbnails.push(task)
      this.pumpThumbnails()
    }).finally(() => {
      cleanupAbort?.()
      if (this.queuedThumbnails.get(key) === promise) {
        this.queuedThumbnails.delete(key)
      }
    })
    this.queuedThumbnails.set(key, promise)
    return promise
  }

  private static pumpThumbnails() {
    while (
      this.activeThumbnails < this.maxConcurrentThumbnails &&
      this.pendingThumbnails.length > 0
    ) {
      const request = this.pendingThumbnails.shift()!
      this.activeThumbnails += 1
      request
        .run()
        .then((bytes) => {
          request.resolve(bytes)
        })
        .catch(request.reject)
        .finally(() => {
          this.activeThumbnails -= 1
          this.pumpThumbnails()
        })
    }
  }

  // ── Phase 1: Links & External URIs ───────────────────────────

  public static async getPageLinks(
    id: string,
    pageIndex: number,
  ): Promise<PdfLinkItem[]> {
    const key = `${id}-${pageIndex}`
    const cached = this.pageLinksCache.get(key)
    if (cached) return cached
    if (!isTauriContext()) {
      const mockLinks: PdfLinkItem[] =
        pageIndex === 0
          ? [
              {
                x: 54,
                y: 710,
                width: 140,
                height: 16,
                kind: "page",
                target_page: 2,
                uri: null,
              },
            ]
          : []
      this.pageLinksCache.set(key, mockLinks)
      return mockLinks
    }
    const generation = this.documentGenerations.get(id) ?? 0
    const links = await invoke<PdfLinkItem[]>("pdf_get_page_links", {
      id,
      pageIndex,
    })
    if ((this.documentGenerations.get(id) ?? 0) === generation) {
      this.pageLinksCache.set(key, links)
    }
    return links
  }

  public static async openExternalUri(uri: string): Promise<void> {
    const trimmed = uri.trim()
    if (!/^(https?:\/\/|mailto:)/i.test(trimmed)) {
      throw new Error("Blocked unsafe URL scheme")
    }
    if (!isTauriContext()) {
      window.open(trimmed, "_blank", "noopener,noreferrer")
      return
    }
    await invoke("pdf_open_external_uri", { uri: trimmed })
  }

  // ── Phase 2: Visual Page Organizer ───────────────────────────

  public static async organizeApply(
    specs: PageSourceSpec[],
    outputPath: string,
    replaceDocId?: string,
  ): Promise<DocumentMeta> {
    if (!isTauriContext()) {
      return { id: replaceDocId || outputPath, num_pages: specs.length }
    }
    const meta = await this.withTimeout(
      invoke<DocumentMeta>("pdf_organize_apply", {
        specs,
        outputPath,
        replaceDocId: replaceDocId ?? null,
      }),
      "Saving organized PDF",
    )
    if (replaceDocId) {
      await this.invalidateDocumentCache(replaceDocId, true)
      this.docCache.set(replaceDocId, meta)
      const fileVersion = await getFileVersion(outputPath).catch(() => null)
      if (fileVersion) {
        this.fileVersions.set(
          replaceDocId,
          `${fileVersion.size}:${fileVersion.modifiedAt ?? "unknown"}`,
        )
      }
    }
    return meta
  }

  public static async splitByRanges(
    id: string,
    path: string,
    ranges: string[],
    outputDir: string,
    baseName: string,
  ): Promise<string[]> {
    if (!isTauriContext()) {
      return ranges.map((r, i) => `${outputDir}/${baseName}_part_${i + 1}_${r}.pdf`)
    }
    return await this.withTimeout(
      invoke<string[]>("pdf_split_by_ranges", {
        id,
        path,
        ranges,
        outputDir,
        baseName,
      }),
      "Splitting PDF",
    )
  }

  // ── Phase 3: Interactive PDF Forms ───────────────────────────

  public static async getPageFormFields(
    id: string,
    pageIndex: number,
  ): Promise<FormFieldDto[]> {
    const key = `${id}-${pageIndex}`
    const cached = this.pageFormFieldsCache.get(key)
    if (cached) return cached
    if (!isTauriContext()) {
      this.pageFormFieldsCache.set(key, [])
      return []
    }
    const generation = this.documentGenerations.get(id) ?? 0
    const rawFields = await invoke<any[]>("pdf_get_page_form_fields", {
      id,
      pageIndex,
    })
    const fields: FormFieldDto[] = (Array.isArray(rawFields) ? rawFields : []).map(
      (f: any) => ({
        annotation_index: Number(f.annotation_index ?? 0),
        name: String(f.name ?? ""),
        field_type: f.field_type ?? "unknown",
        x: Number(f.x ?? 0),
        y: Number(f.y ?? 0),
        width: Number(f.width ?? 0),
        height: Number(f.height ?? 0),
        value: typeof f.value === "string" ? f.value : "",
        checked: Boolean(f.checked),
        multiline: Boolean(f.multiline),
        read_only: Boolean(f.read_only),
        required: Boolean(f.required),
        group_value: f.group_value ?? null,
        options: Array.isArray(f.options)
          ? f.options.map((o: any, idx: number) => ({
              index: Number(o.index ?? idx),
              label:
                typeof o.label === "string" && o.label.length > 0
                  ? o.label
                  : `Option ${idx + 1}`,
              selected: Boolean(o.selected),
            }))
          : [],
      }),
    )
    if ((this.documentGenerations.get(id) ?? 0) === generation) {
      this.pageFormFieldsCache.set(key, fields)
    }
    return fields
  }

  public static async saveFormFields(
    id: string,
    sourcePath: string,
    outputPath: string,
    updates: FormFieldUpdate[],
    flatten: boolean,
    replaceCurrent: boolean,
  ): Promise<FormSaveResult> {
    if (!isTauriContext()) {
      return { id: outputPath, num_pages: 5, skipped_fields: [] }
    }
    const res = await this.withTimeout(
      invoke<FormSaveResult>("pdf_save_form_fields", {
        id,
        sourcePath,
        outputPath,
        updates,
        flatten,
        replaceCurrent,
      }),
      "Saving PDF form",
    )
    if (replaceCurrent || outputPath.toLowerCase() === sourcePath.toLowerCase()) {
      await this.invalidateDocumentCache(id, false)
      this.docCache.set(id, { id: res.id, num_pages: res.num_pages })
      const fileVersion = await getFileVersion(outputPath).catch(() => null)
      if (fileVersion) {
        this.fileVersions.set(
          id,
          `${fileVersion.size}:${fileVersion.modifiedAt ?? "unknown"}`,
        )
      }
    }
    return res
  }

  // ── Phase 4: Embedded Inspector ──────────────────────────────

  public static async inspectDocument(
    id: string,
    forceRefresh = false,
  ): Promise<DocumentInspectionReport> {
    if (!forceRefresh) {
      const cached = this.inspectionCache.get(id)
      if (cached) return cached
    }
    if (!isTauriContext()) {
      const empty: DocumentInspectionReport = { annotations: [], signatures: [] }
      this.inspectionCache.set(id, empty)
      return empty
    }
    const generation = this.documentGenerations.get(id) ?? 0
    const raw = await this.withTimeout(
      invoke<any>("pdf_inspect_document", { id }),
      "Inspecting PDF",
    )
    const report: DocumentInspectionReport = {
      annotations: Array.isArray(raw?.annotations)
        ? raw.annotations.map((a: any) => ({
            page_number: Number(a.page_number ?? 1),
            annotation_index: Number(a.annotation_index ?? 0),
            subtype: String(a.subtype ?? a.annotation_type ?? "Annotation"),
            contents: String(a.contents ?? ""),
            author: String(a.author ?? a.creator ?? ""),
            modified_date: String(a.modified_date ?? a.modification_date ?? ""),
            creation_date: String(a.creation_date ?? ""),
            x: Number(a.x ?? 0),
            y: Number(a.y ?? 0),
            width: Number(a.width ?? 0),
            height: Number(a.height ?? 0),
            color_hex: a.color_hex ?? null,
            in_reply_to: a.in_reply_to ?? null,
          }))
        : [],
      signatures: Array.isArray(raw?.signatures)
        ? raw.signatures.map((s: any) => ({
            page_number: s.page_number ?? null,
            field_name: String(s.field_name ?? "Signature"),
            has_appearance: Boolean(s.has_appearance),
            reason: s.reason ?? null,
            signing_date: s.signing_date ?? null,
            mdp_permission: s.mdp_permission ?? null,
            byte_length: Number(s.byte_length ?? 0),
            modified_date: String(s.modified_date ?? ""),
            status_label: String(s.status_label ?? ""),
          }))
        : [],
    }
    if ((this.documentGenerations.get(id) ?? 0) === generation) {
      this.inspectionCache.set(id, report)
    }
    return report
  }
}
