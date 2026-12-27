import { useEffect, useState } from "react"
import { FolderIcon, XIcon } from "../../icons"

interface Props {
  title: string
  initialName?: string
  submitLabel: string
  onCancel: () => void
  onSubmit: (name: string) => Promise<void>
}

export default function FolderDialog({
  title,
  initialName = "",
  submitLabel,
  onCancel,
  onSubmit,
}: Props) {
  const [name, setName] = useState(initialName)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const input = document.getElementById(
      "folder-dialog-name",
    ) as HTMLInputElement | null
    input?.focus()
    input?.select()
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      if (!saving) onCancel()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [onCancel, saving])

  async function submit() {
    const trimmed = name.trim()
    if (!trimmed) {
      setError("Enter a folder name.")
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSubmit(trimmed)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save folder.")
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 [.light_&]:bg-slate-950/30 backdrop-blur-[3px] px-4 backdrop-fade"
      onMouseDown={onCancel}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-dialog-title"
        className="w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-2xl [.light_&]:shadow-[0_20px_48px_-12px_rgba(15,23,42,0.2)] modal-pop"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
              <FolderIcon size={14} />
            </div>
            <h2
              id="folder-dialog-title"
              className="text-[14px] font-semibold text-foreground tracking-tight truncate"
            >
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            aria-label="Close dialog"
            className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <XIcon size={14} />
          </button>
        </div>

        <label
          className="mt-4 block text-xs font-medium text-muted-foreground"
          htmlFor="folder-dialog-name"
        >
          Folder name
        </label>
        <input
          id="folder-dialog-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
          disabled={saving}
          aria-invalid={Boolean(error)}
          placeholder="e.g. Research Papers"
          className="mt-1.5 w-full rounded-lg border border-border bg-[var(--surface-subtle)] px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/35 focus:border-primary transition-colors"
        />
        {error && (
          <p className="mt-2 text-xs text-red-500 [.light_&]:text-red-600">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted border border-transparent hover:border-border/70 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 shadow-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-50"
          >
            {saving ? "Saving..." : submitLabel}
          </button>
        </div>
      </form>
    </div>
  )
}
