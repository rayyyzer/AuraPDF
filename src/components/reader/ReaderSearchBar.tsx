import {
  ChevronLeftIcon,
  ChevronRightIcon,
  SearchIcon,
  XIcon,
} from "../../icons"

interface ReaderSearchBarProps {
  showSearch: boolean
  searchRef: React.RefObject<HTMLInputElement | null>
  searchQuery: string
  searchResults: { current: number; total: number }
  modLabel: string
  onSearchQueryChange: (value: string) => void
  onOpenSearch: () => void
  onCloseSearch: () => void
  onPrevMatch: () => void
  onNextMatch: () => void
}

export default function ReaderSearchBar({
  showSearch,
  searchRef,
  searchQuery,
  searchResults,
  modLabel,
  onSearchQueryChange,
  onOpenSearch,
  onCloseSearch,
  onPrevMatch,
  onNextMatch,
}: ReaderSearchBarProps) {
  if (!showSearch) {
    return (
      <button
        onClick={onOpenSearch}
        title={`Search (${modLabel}+F)`}
        className="p-1.5 rounded-md transition-colors text-muted-foreground hover:text-foreground hover:bg-muted"
      >
        <SearchIcon size={16} />
      </button>
    )
  }

  return (
    <div className="flex items-center gap-1.5 bg-muted rounded-md border border-border px-2 py-1 focus-within:border-foreground/25 transition-colors">
      <SearchIcon size={14} className="text-muted-foreground shrink-0" />
      <input
        ref={searchRef}
        value={searchQuery}
        onChange={(e) => onSearchQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.shiftKey ? onPrevMatch() : onNextMatch()
          }
        }}
        placeholder="Search in document…"
        className="w-36 text-[11px] bg-transparent text-foreground placeholder:text-muted-foreground outline-none focus:outline-none focus-visible:outline-none"
      />
      {searchQuery && (
        <span className="text-[11px] text-muted-foreground font-mono tabular-nums shrink-0">
          {searchResults.total > 0
            ? `${searchResults.current} / ${searchResults.total}`
            : "0"}
        </span>
      )}
      {searchQuery && searchResults.total > 0 && (
        <div className="flex items-center gap-0.5 border-l border-border pl-1.5 ml-1">
          <button
            onClick={onPrevMatch}
            className="text-muted-foreground hover:text-foreground p-0.5 rounded"
          >
            <ChevronLeftIcon size={12} />
          </button>
          <button
            onClick={onNextMatch}
            className="text-muted-foreground hover:text-foreground p-0.5 rounded"
          >
            <ChevronRightIcon size={12} />
          </button>
        </div>
      )}
      <div className="h-3.5 w-px bg-border mx-1 shrink-0" />
      <button
        onClick={onCloseSearch}
        className="text-muted-foreground hover:text-foreground p-0.5 rounded"
      >
        <XIcon size={11} />
      </button>
    </div>
  )
}
