export type View = "dashboard" | "library" | "reader" | "search" | "settings"
export type ThemeMode = "system" | "light" | "dark"
export type ColorTheme = "lagoon" | "mirage" | "twilight" | "garnet"
export type PageAppearance = "original" | "sepia" | "dark"

export type ViewMode = "single" | "two-page" | "continuous" | "two-page-continuous"

export interface Doc {
  id: string
  name: string
  pages: number
  size: string
  lastOpened: string
  created: string
  favorite: boolean
  folder: string
  folderId?: string
  tags: string[]
  color: string
  excerpt: string
  path?: string
  inLibrary?: boolean
  encrypted?: boolean
}

export interface Bookmark {
  page: number
  label: string
}

export interface TabState {
  doc: Doc
  page: number
  zoom: number
  rotation: number
  viewMode: ViewMode
  bookmarks: Bookmark[]
}

// ── Phase 1–4 Native Feature DTOs ─────────────────────────────

export interface PdfLinkItem {
  x: number
  y: number
  width: number
  height: number
  kind: "page" | "uri"
  target_page: number | null
  uri: string | null
}

export interface PageSourceSpec {
  source_path: string
  source_id?: string | null
  password?: string | null
  page_number: number // 1-based
  rotation_delta: number // clockwise degrees: 0 | 90 | 180 | 270
}

export interface FormFieldOptionDto {
  index: number
  label: string
  selected: boolean
}

export type FormFieldTypeDto =
  | "text"
  | "checkbox"
  | "radio"
  | "combobox"
  | "listbox"
  | "signature"
  | "button"
  | "unknown"

export interface FormFieldDto {
  annotation_index: number
  name: string
  field_type: FormFieldTypeDto
  x: number
  y: number
  width: number
  height: number
  value: string
  checked: boolean
  multiline: boolean
  read_only: boolean
  required: boolean
  group_value: string | null
  options: FormFieldOptionDto[]
}

export interface FormFieldUpdate {
  page_index: number // 0-based
  annotation_index: number
  name: string
  field_type: string
  value: string
  checked: boolean
}

export interface FormSaveResult {
  id: string
  num_pages: number
  skipped_fields: string[]
}

export interface EmbeddedAnnotationItem {
  page_number: number // 1-based
  annotation_index: number
  subtype: string
  contents: string
  author: string
  modified_date: string
  creation_date: string
  x: number
  y: number
  width: number
  height: number
  color_hex: string | null
  in_reply_to: string | null
}

export interface SignatureMetadataItem {
  page_number: number | null
  field_name: string
  has_appearance: boolean
  reason: string | null
  signing_date: string | null
  mdp_permission: string | null
  byte_length: number
  modified_date: string
  status_label: string
}

export interface DocumentInspectionReport {
  annotations: EmbeddedAnnotationItem[]
  signatures: SignatureMetadataItem[]
}

