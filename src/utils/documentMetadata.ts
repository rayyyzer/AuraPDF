export const ENCRYPTED_PDF_EXCERPT = "Password-protected PDF document"

export function isEncryptedDocument(
  doc?: { id?: string; excerpt?: string; encrypted?: boolean } | null,
  runtimeEncryptedIds?: ReadonlySet<string>,
): boolean {
  if (!doc) return false
  return Boolean(
    doc.encrypted ||
      doc.excerpt === ENCRYPTED_PDF_EXCERPT ||
      (doc.id && runtimeEncryptedIds?.has(doc.id)),
  )
}

export function stripPdfExtension(name: string): string {
  return name.replace(/\s*\.pdf$/i, "").trim()
}

export function formatPageCount(pages: number): string {
  return `${pages} ${pages === 1 ? "page" : "pages"}`
}

const PREFORMATTED_SIZE_RE = /^\d+(\.\d+)?\s*(B|KB|MB|GB)$/i

export function formatFileSize(value: string | number): string {
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (PREFORMATTED_SIZE_RE.test(trimmed)) {
      return trimmed
    }
  }

  const bytes = typeof value === "number" ? value : Number(value)

  if (!Number.isFinite(bytes) || bytes <= 0) return "Size unavailable"

  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`

  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function resolveDocFolderId(
  doc: { folder?: string; folderId?: string },
  folders: readonly { id: string; name: string }[],
): string | undefined {
  if (doc.folderId && folders.some((f) => f.id === doc.folderId)) {
    return doc.folderId
  }
  const normalizedName = doc.folder?.trim().toLowerCase()
  if (normalizedName) {
    const matched = folders.find(
      (f) => f.name.trim().toLowerCase() === normalizedName,
    )
    if (matched) return matched.id
  }
  return undefined
}

export function parseSizeToBytes(value: string | number): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : 0
  }
  const trimmed = value.trim()
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)$/i)
  if (match) {
    const num = Number(match[1])
    if (!Number.isFinite(num) || num <= 0) return 0
    const unit = match[2].toUpperCase()
    if (unit === "B") return num
    if (unit === "KB") return num * 1024
    if (unit === "MB") return num * 1024 * 1024
    if (unit === "GB") return num * 1024 * 1024 * 1024
  }
  const numeric = Number(trimmed)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

export function formatLastOpened(value: string): string {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return value

  const now = new Date()

  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime()

  const day = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime()

  const days = Math.round((start - day) / 86400000)

  if (days <= 0) return "Today"

  if (days === 1) return "Yesterday"

  if (days < 7) return `${days} days ago`

  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}
