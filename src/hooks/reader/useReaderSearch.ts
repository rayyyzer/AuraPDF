import { useState, useRef, useEffect, useMemo, useCallback } from "react"
import { NativePdfEngine } from "../../services/pdf/engine"

interface UseReaderSearchParams {
  docId: string | undefined
  onScrollToPage: (page: number, offset?: number) => void
}

export function useReaderSearch({
  docId,
  onScrollToPage,
}: UseReaderSearchParams) {
  const [showSearch, setShowSearch] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [searchResults, setSearchResults] = useState({ current: 0, total: 0 })
  const [searchMatches, setSearchMatches] = useState<any[]>([])
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0)

  const searchRef = useRef<HTMLInputElement>(null)
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchSeqRef = useRef(0)
  const onScrollToPageRef = useRef(onScrollToPage)

  useEffect(() => {
    onScrollToPageRef.current = onScrollToPage
  }, [onScrollToPage])

  const activeMatch = useMemo(() => {
    if (searchResults.total === 0 || searchMatches.length === 0) return null
    let count = 0
    for (const r of searchMatches) {
      if (
        currentMatchIdx >= count &&
        currentMatchIdx < count + r.bounds.length
      ) {
        return {
          page: r.page,
          boundIndex: currentMatchIdx - count,
        }
      }
      count += r.bounds.length
    }
    return null
  }, [currentMatchIdx, searchMatches, searchResults.total])

  useEffect(() => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current)
    let cancelled = false
    const reqSeq = ++searchSeqRef.current

    searchTimeoutRef.current = setTimeout(async () => {
      if (!searchQuery || !docId) {
        if (cancelled || reqSeq !== searchSeqRef.current) return
        setSearchMatches([])
        setSearchResults({ current: 0, total: 0 })
        setCurrentMatchIdx(0)
        return
      }

      try {
        const results = await NativePdfEngine.searchDocument(docId, searchQuery)
        if (cancelled || reqSeq !== searchSeqRef.current) return
        setSearchMatches(results)

        let total = 0
        for (const r of results) total += r.bounds.length

        setSearchResults({ current: total > 0 ? 1 : 0, total })
        setCurrentMatchIdx(0)

        if (results.length > 0) {
          onScrollToPageRef.current(results[0].page + 1)
        }
      } catch (e) {
        if (!cancelled && reqSeq === searchSeqRef.current) {
          console.error(e)
        }
      }
    }, 300)

    return () => {
      cancelled = true
      searchSeqRef.current += 1
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current)
    }
  }, [searchQuery, docId])

  const nextMatch = useCallback(() => {
    if (searchResults.total === 0) return
    let nextIdx = currentMatchIdx + 1
    if (nextIdx >= searchResults.total) nextIdx = 0
    setCurrentMatchIdx(nextIdx)

    let count = 0
    for (const r of searchMatches) {
      if (nextIdx >= count && nextIdx < count + r.bounds.length) {
        onScrollToPageRef.current(r.page + 1)
        break
      }
      count += r.bounds.length
    }
    setSearchResults({ current: nextIdx + 1, total: searchResults.total })
  }, [currentMatchIdx, searchMatches, searchResults.total])

  const prevMatch = useCallback(() => {
    if (searchResults.total === 0) return
    let prevIdx = currentMatchIdx - 1
    if (prevIdx < 0) prevIdx = searchResults.total - 1
    setCurrentMatchIdx(prevIdx)

    let count = 0
    for (const r of searchMatches) {
      if (prevIdx >= count && prevIdx < count + r.bounds.length) {
        onScrollToPageRef.current(r.page + 1)
        break
      }
      count += r.bounds.length
    }
    setSearchResults({ current: prevIdx + 1, total: searchResults.total })
  }, [currentMatchIdx, searchMatches, searchResults.total])

  const openSearch = useCallback(() => {
    setShowSearch(true)
    setTimeout(() => searchRef.current?.focus(), 50)
  }, [])

  const closeSearch = useCallback(() => {
    setShowSearch(false)
    setSearchQuery("")
  }, [])

  return {
    showSearch,
    setShowSearch,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchMatches,
    activeMatch,
    searchRef,
    nextMatch,
    prevMatch,
    openSearch,
    closeSearch,
  }
}
