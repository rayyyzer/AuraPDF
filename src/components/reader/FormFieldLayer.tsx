import { useEffect, useMemo, useRef, useState } from "react"
import { NativePdfEngine, type Viewport } from "../../services/pdf/engine"
import { useAppStore } from "../../stores/useAppStore"
import { pdfBoxToViewport } from "../../utils/coordinates"
import type { FormFieldDto, FormFieldUpdate, PageAppearance } from "../../types"
import { InfoIcon, InspectorIcon } from "../../icons"

export interface FormFieldDraftValue {
  value: string
  checked: boolean
}

export interface FormFieldLayerProps {
  docId: string
  pageIndex: number
  viewport: Viewport
  activeTool?: string
  pageAppearance?: PageAppearance
  draftValues?: Record<string, FormFieldDraftValue>
  onFieldChange?: (
    update: FormFieldUpdate,
    affectedUpdates?: FormFieldUpdate[],
  ) => void
  onFieldsDetected?: (pageIndex: number, fields: FormFieldDto[]) => void
  onInspectSignatures?: () => void
}

export function getFormFieldDraftKey(
  pageIndex: number,
  annotationIndex: number,
): string {
  return `${pageIndex}:${annotationIndex}`
}

function getInitialFieldDraft(field: FormFieldDto): FormFieldDraftValue {
  if (field.field_type === "combobox" || field.field_type === "listbox") {
    const selectedOpt = field.options.find((opt) => opt.selected)
    return {
      value: selectedOpt ? selectedOpt.label : field.value,
      checked: field.checked,
    }
  }
  return {
    value: field.value,
    checked: field.checked,
  }
}

export function FormFieldLayer({
  docId,
  pageIndex,
  viewport,
  activeTool = "select",
  pageAppearance,
  draftValues,
  onFieldChange,
  onFieldsDetected,
  onInspectSignatures,
}: FormFieldLayerProps) {
  const storePageAppearance = useAppStore((state) => state.pageAppearance)
  const appearance: PageAppearance = pageAppearance ?? storePageAppearance
  const isDarkPage = appearance === "dark"
  const isSepiaPage = appearance === "sepia"
  const [fields, setFields] = useState<FormFieldDto[]>([])
  const [localDrafts, setLocalDrafts] = useState<
    Record<number, FormFieldDraftValue>
  >({})
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null)
  const [hoveredReadOnlyIndex, setHoveredReadOnlyIndex] = useState<
    number | null
  >(null)

  const onFieldsDetectedRef = useRef(onFieldsDetected)
  onFieldsDetectedRef.current = onFieldsDetected
  const onFieldChangeRef = useRef(onFieldChange)
  onFieldChangeRef.current = onFieldChange
  const onInspectSignaturesRef = useRef(onInspectSignatures)
  onInspectSignaturesRef.current = onInspectSignatures

  const isSelectMode = activeTool === "select"

  useEffect(() => {
    let cancelled = false
    setFields([])
    setLocalDrafts({})
    setFocusedIndex(null)
    setHoveredReadOnlyIndex(null)

    NativePdfEngine.getPageFormFields(docId, pageIndex)
      .then((detected) => {
        if (cancelled) return
        const list = Array.isArray(detected) ? detected : []
        setFields(list)
        const initial: Record<number, FormFieldDraftValue> = {}
        for (const f of list) {
          initial[f.annotation_index] = getInitialFieldDraft(f)
        }
        setLocalDrafts(initial)
        onFieldsDetectedRef.current?.(pageIndex, list)
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn(
            `[FormFieldLayer] Failed to fetch form fields for ${docId} page ${pageIndex}:`,
            err,
          )
          setFields([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [docId, pageIndex])

  useEffect(() => {
    if (!isSelectMode) {
      setFocusedIndex(null)
      setHoveredReadOnlyIndex(null)
    }
  }, [isSelectMode])

  const getFieldState = (field: FormFieldDto): FormFieldDraftValue => {
    const compositeKey = getFormFieldDraftKey(
      pageIndex,
      field.annotation_index,
    )
    if (draftValues && compositeKey in draftValues) {
      return draftValues[compositeKey]
    }
    const indexKey = String(field.annotation_index)
    if (draftValues && indexKey in draftValues) {
      return draftValues[indexKey]
    }
    if (field.annotation_index in localDrafts) {
      return localDrafts[field.annotation_index]
    }
    return getInitialFieldDraft(field)
  }

  const commitFieldUpdate = (
    field: FormFieldDto,
    next: FormFieldDraftValue,
  ) => {
    if (field.read_only) return

    const primaryUpdate: FormFieldUpdate = {
      page_index: pageIndex,
      annotation_index: field.annotation_index,
      name: field.name,
      field_type: field.field_type,
      value: next.value,
      checked: next.checked,
    }

    if (field.field_type === "radio") {
      const affected: FormFieldUpdate[] = []
      const groupPatch: Record<number, FormFieldDraftValue> = {}
      const groupName = field.name.trim()

      for (const candidate of fields) {
        if (candidate.field_type !== "radio") continue
        const sameGroup = groupName
          ? candidate.name.trim() === groupName
          : candidate.annotation_index === field.annotation_index
        if (!sameGroup) continue

        const isTarget =
          candidate.annotation_index === field.annotation_index
        const candidateValue = isTarget
          ? candidate.group_value || candidate.value || "On"
          : candidate.group_value || candidate.value || ""
        const candidateDraft: FormFieldDraftValue = {
          value: candidateValue,
          checked: isTarget,
        }
        groupPatch[candidate.annotation_index] = candidateDraft
        affected.push({
          page_index: pageIndex,
          annotation_index: candidate.annotation_index,
          name: candidate.name,
          field_type: candidate.field_type,
          value: candidateDraft.value,
          checked: candidateDraft.checked,
        })
      }

      setLocalDrafts((prev) => ({ ...prev, ...groupPatch }))
      onFieldChangeRef.current?.(primaryUpdate, affected)
      return
    }

    setLocalDrafts((prev) => ({
      ...prev,
      [field.annotation_index]: next,
    }))
    onFieldChangeRef.current?.(primaryUpdate, [primaryUpdate])
  }

  const stopPageSelection = (e: React.SyntheticEvent) => {
    if (isSelectMode) {
      e.stopPropagation()
    }
  }

  const activeHintField = useMemo(() => {
    const targetIdx =
      focusedIndex !== null ? focusedIndex : hoveredReadOnlyIndex
    if (targetIdx === null) return null
    return fields.find((f) => f.annotation_index === targetIdx) ?? null
  }, [fields, focusedIndex, hoveredReadOnlyIndex])

  if (fields.length === 0) {
    return null
  }

  const interactiveClass = isSelectMode
    ? "pointer-events-auto"
    : "pointer-events-none"

  const activeHintBox = activeHintField
    ? pdfBoxToViewport(viewport, activeHintField)
    : null

  const activeHintMessage = activeHintField
    ? activeHintField.read_only
      ? "Read-only field — editing is locked by this PDF."
      : activeHintField.field_type === "combobox" ||
          activeHintField.field_type === "listbox"
        ? "Choice field — draft stored locally; some PDFs limit PDFium choice persistence on save."
        : null
    : null

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[19]"
      data-form-field-layer="true"
      data-page-appearance={appearance}
    >
      {fields.map((field) => {
        const box = pdfBoxToViewport(viewport, field)
        const state = getFieldState(field)
        const fieldLabel = field.name || `Form field ${field.annotation_index + 1}`
        const fontSize = Math.min(
          Math.max(9, box.height * 0.54),
          14 * Math.max(0.75, viewport.scale || 1),
        )
        const baseInputSurface = field.read_only
          ? isDarkPage
            ? "border-slate-600/75 bg-slate-800/85 text-slate-400 cursor-not-allowed"
            : isSepiaPage
              ? "border-amber-900/25 bg-[#ebe2cf]/92 text-stone-600 cursor-not-allowed"
              : "border-slate-300/90 bg-slate-100/92 text-slate-600 cursor-not-allowed"
          : isDarkPage
            ? "border-sky-400/45 bg-slate-900/85 text-slate-100 placeholder:text-slate-400 hover:border-sky-400/75 focus:bg-slate-900 focus:border-sky-400 focus:ring-1 focus:ring-sky-400/45"
            : isSepiaPage
              ? "border-sky-700/40 bg-[#faf4e8]/90 text-stone-950 placeholder:text-stone-500 hover:border-sky-700/70 focus:bg-[#fdf9f0] focus:border-sky-700 focus:ring-1 focus:ring-sky-600/35"
              : "border-sky-600/45 bg-sky-50/88 text-slate-950 placeholder:text-slate-500 hover:border-sky-600/75 focus:bg-white focus:border-sky-600 focus:ring-1 focus:ring-sky-500/40"

        const signatureButtonClass = isDarkPage
          ? "border-dashed border-sky-400/55 bg-sky-950/85 text-sky-100 hover:bg-sky-900/90 focus-visible:ring-sky-400"
          : isSepiaPage
            ? "border-dashed border-sky-800/55 bg-[#e6edf2]/90 text-sky-950 hover:bg-[#d8e6f0]/95 focus-visible:ring-sky-600"
            : "border-dashed border-sky-700/60 bg-sky-100/88 text-sky-950 hover:bg-sky-200/90 focus-visible:ring-sky-500"

        const signatureIconClass = isDarkPage
          ? "shrink-0 text-sky-300"
          : isSepiaPage
            ? "shrink-0 text-sky-800"
            : "shrink-0 text-sky-700"

        const checkRadioSurfaceClass = isDarkPage
          ? "border-slate-500 bg-slate-900 accent-sky-400 focus-visible:ring-sky-400"
          : isSepiaPage
            ? "border-stone-400 bg-[#faf4e8] accent-sky-700 focus-visible:ring-sky-600"
            : "border-slate-400 bg-white accent-sky-600 focus-visible:ring-sky-500"

        const optionSurfaceClass = isDarkPage
          ? "bg-slate-900 text-slate-100"
          : isSepiaPage
            ? "bg-[#faf4e8] text-stone-950"
            : "bg-white text-slate-950"

        const fieldType = field.field_type as string

        if (fieldType === "signature") {
          const isCompact = box.width < 110 || box.height < 26
          return (
            <button
              key={`sig-${pageIndex}-${field.annotation_index}`}
              type="button"
              tabIndex={isSelectMode ? 0 : -1}
              aria-label={`Inspect digital signature ${fieldLabel}`}
              title={`${fieldLabel} — Click to inspect signature metadata`}
              data-form-field-type="signature"
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
              }}
              className={`${interactiveClass} absolute flex items-center justify-center gap-1.5 rounded-[3px] border px-1.5 text-[11px] font-medium shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 ${signatureButtonClass} ${
                isSelectMode ? "cursor-pointer" : ""
              }`}
              onPointerDown={stopPageSelection}
              onMouseDown={stopPageSelection}
              onClick={(e) => {
                e.stopPropagation()
                if (!isSelectMode) return
                onInspectSignaturesRef.current?.()
              }}
            >
              <InspectorIcon
                size={isCompact ? 12 : 14}
                className={signatureIconClass}
              />
              {box.width >= 54 && (
                <span className="truncate">
                  {isCompact ? "Signature" : "Inspect Signature"}
                </span>
              )}
            </button>
          )
        }

        if (fieldType === "text" || fieldType === "multiline") {
          const isMultiline = field.multiline || fieldType === "multiline"
          if (isMultiline) {
            return (
              <textarea
                key={`ta-${pageIndex}-${field.annotation_index}`}
                aria-label={fieldLabel}
                readOnly={field.read_only}
                required={field.required}
                tabIndex={isSelectMode ? 0 : -1}
                value={state.value}
                title={field.read_only ? `${fieldLabel} (Read-only)` : fieldLabel}
                data-form-field-type="multiline"
                style={{
                  left: box.left,
                  top: box.top,
                  width: box.width,
                  height: box.height,
                  fontSize: Math.max(
                    10,
                    Math.min(13, 11.5 * Math.max(0.8, viewport.scale || 1)),
                  ),
                }}
                className={`${interactiveClass} absolute resize-none rounded-[2px] border px-1.5 py-1 leading-snug outline-none transition-colors ${baseInputSurface}`}
                onPointerDown={stopPageSelection}
                onMouseDown={stopPageSelection}
                onMouseEnter={() => {
                  if (isSelectMode && field.read_only) {
                    setHoveredReadOnlyIndex(field.annotation_index)
                  }
                }}
                onMouseLeave={() => {
                  setHoveredReadOnlyIndex((prev) =>
                    prev === field.annotation_index ? null : prev,
                  )
                }}
                onFocus={() => setFocusedIndex(field.annotation_index)}
                onBlur={() => {
                  setFocusedIndex((prev) =>
                    prev === field.annotation_index ? null : prev,
                  )
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.currentTarget.blur()
                  }
                  e.stopPropagation()
                }}
                onChange={(e) =>
                  commitFieldUpdate(field, {
                    value: e.target.value,
                    checked: state.checked,
                  })
                }
              />
            )
          }

          return (
            <input
              key={`txt-${pageIndex}-${field.annotation_index}`}
              type="text"
              aria-label={fieldLabel}
              readOnly={field.read_only}
              required={field.required}
              tabIndex={isSelectMode ? 0 : -1}
              value={state.value}
              title={field.read_only ? `${fieldLabel} (Read-only)` : fieldLabel}
              data-form-field-type="text"
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
                fontSize,
              }}
              className={`${interactiveClass} absolute rounded-[2px] border px-1.5 outline-none transition-colors ${baseInputSurface}`}
              onPointerDown={stopPageSelection}
              onMouseDown={stopPageSelection}
              onMouseEnter={() => {
                if (isSelectMode && field.read_only) {
                  setHoveredReadOnlyIndex(field.annotation_index)
                }
              }}
              onMouseLeave={() => {
                setHoveredReadOnlyIndex((prev) =>
                  prev === field.annotation_index ? null : prev,
                )
              }}
              onFocus={() => setFocusedIndex(field.annotation_index)}
              onBlur={() => {
                setFocusedIndex((prev) =>
                  prev === field.annotation_index ? null : prev,
                )
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.blur()
                }
                e.stopPropagation()
              }}
              onChange={(e) =>
                commitFieldUpdate(field, {
                  value: e.target.value,
                  checked: state.checked,
                })
              }
            />
          )
        }

        if (fieldType === "checkbox") {
          const checkSize = Math.max(
            12,
            Math.min(box.width, box.height, 24),
          )
          return (
            <div
              key={`chk-${pageIndex}-${field.annotation_index}`}
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
              }}
              className="pointer-events-none absolute flex items-center justify-center"
            >
              <input
                type="checkbox"
                aria-label={fieldLabel}
                checked={state.checked}
                disabled={field.read_only}
                required={field.required}
                tabIndex={isSelectMode ? 0 : -1}
                title={field.read_only ? `${fieldLabel} (Read-only)` : fieldLabel}
                data-form-field-type="checkbox"
                style={{
                  width: checkSize,
                  height: checkSize,
                  colorScheme: isDarkPage ? "dark" : "light",
                }}
                className={`${interactiveClass} rounded-[3px] border transition-transform focus-visible:outline-none focus-visible:ring-2 ${checkRadioSurfaceClass} ${
                  field.read_only ? "cursor-not-allowed opacity-70" : "cursor-pointer"
                }`}
                onPointerDown={stopPageSelection}
                onMouseDown={stopPageSelection}
                onMouseEnter={() => {
                  if (isSelectMode && field.read_only) {
                    setHoveredReadOnlyIndex(field.annotation_index)
                  }
                }}
                onMouseLeave={() => {
                  setHoveredReadOnlyIndex((prev) =>
                    prev === field.annotation_index ? null : prev,
                  )
                }}
                onFocus={() => setFocusedIndex(field.annotation_index)}
                onBlur={() => {
                  setFocusedIndex((prev) =>
                    prev === field.annotation_index ? null : prev,
                  )
                }}
                onChange={(e) => {
                  const checked = e.target.checked
                  commitFieldUpdate(field, {
                    value: checked ? field.group_value || "Yes" : "Off",
                    checked,
                  })
                }}
              />
            </div>
          )
        }

        if (fieldType === "radio") {
          const radioSize = Math.max(
            12,
            Math.min(box.width, box.height, 22),
          )
          const radioGroupName = `aurapdf-radio-${docId}-${pageIndex}-${
            field.name.trim() || field.annotation_index
          }`
          return (
            <div
              key={`rad-${pageIndex}-${field.annotation_index}`}
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
              }}
              className="pointer-events-none absolute flex items-center justify-center"
            >
              <input
                type="radio"
                name={radioGroupName}
                aria-label={
                  field.group_value
                    ? `${fieldLabel}: ${field.group_value}`
                    : fieldLabel
                }
                checked={state.checked}
                disabled={field.read_only}
                required={field.required}
                tabIndex={isSelectMode ? 0 : -1}
                title={field.read_only ? `${fieldLabel} (Read-only)` : fieldLabel}
                data-form-field-type="radio"
                style={{
                  width: radioSize,
                  height: radioSize,
                  colorScheme: isDarkPage ? "dark" : "light",
                }}
                className={`${interactiveClass} rounded-full border focus-visible:outline-none focus-visible:ring-2 ${checkRadioSurfaceClass} ${
                  field.read_only ? "cursor-not-allowed opacity-70" : "cursor-pointer"
                }`}
                onPointerDown={stopPageSelection}
                onMouseDown={stopPageSelection}
                onMouseEnter={() => {
                  if (isSelectMode && field.read_only) {
                    setHoveredReadOnlyIndex(field.annotation_index)
                  }
                }}
                onMouseLeave={() => {
                  setHoveredReadOnlyIndex((prev) =>
                    prev === field.annotation_index ? null : prev,
                  )
                }}
                onFocus={() => setFocusedIndex(field.annotation_index)}
                onBlur={() => {
                  setFocusedIndex((prev) =>
                    prev === field.annotation_index ? null : prev,
                  )
                }}
                onChange={() => {
                  commitFieldUpdate(field, {
                    value: field.group_value || field.value || "On",
                    checked: true,
                  })
                }}
              />
            </div>
          )
        }

        if (fieldType === "combobox" || fieldType === "listbox") {
          const isListBox = fieldType === "listbox"
          const hasMatchingOption = field.options.some(
            (opt) => opt.label === state.value,
          )
          const listSize = isListBox
            ? Math.min(Math.max(2, field.options.length || 2), 6)
            : undefined

          return (
            <select
              key={`sel-${pageIndex}-${field.annotation_index}`}
              aria-label={fieldLabel}
              disabled={field.read_only}
              required={field.required}
              size={listSize}
              tabIndex={isSelectMode ? 0 : -1}
              value={state.value}
              title={
                field.read_only
                  ? `${fieldLabel} (Read-only)`
                  : `${fieldLabel} (Choice persistence may vary by PDF)`
              }
              data-form-field-type={fieldType}
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
                fontSize: Math.min(
                  Math.max(10, isListBox ? 11.5 : box.height * 0.52),
                  13,
                ),
                colorScheme: isDarkPage ? "dark" : "light",
              }}
              className={`${interactiveClass} absolute rounded-[2px] border px-1 outline-none transition-colors ${baseInputSurface}`}
              onPointerDown={stopPageSelection}
              onMouseDown={stopPageSelection}
              onMouseEnter={() => {
                if (isSelectMode && field.read_only) {
                  setHoveredReadOnlyIndex(field.annotation_index)
                }
              }}
              onMouseLeave={() => {
                setHoveredReadOnlyIndex((prev) =>
                  prev === field.annotation_index ? null : prev,
                )
              }}
              onFocus={() => setFocusedIndex(field.annotation_index)}
              onBlur={() => {
                setFocusedIndex((prev) =>
                  prev === field.annotation_index ? null : prev,
                )
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.blur()
                }
                e.stopPropagation()
              }}
              onChange={(e) => {
                commitFieldUpdate(field, {
                  value: e.target.value,
                  checked: state.checked,
                })
              }}
            >
              {!hasMatchingOption && (
                <option value={state.value} className={optionSurfaceClass}>
                  {state.value || "— Select —"}
                </option>
              )}
              {field.options.map((opt) => (
                <option
                  key={`${opt.index}-${opt.label}`}
                  value={opt.label}
                  className={optionSurfaceClass}
                >
                  {opt.label}
                </option>
              ))}
            </select>
          )
        }

        if (fieldType === "button") {
          return (
            <button
              key={`btn-${pageIndex}-${field.annotation_index}`}
              type="button"
              disabled
              tabIndex={-1}
              title={`${fieldLabel} (PDF push button actions are disabled)`}
              data-form-field-type="button"
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
              }}
              className={`pointer-events-none absolute rounded-[2px] border ${
                isDarkPage
                  ? "border-slate-600/50 bg-slate-800/40"
                  : "border-border/50 bg-muted/35"
              }`}
            />
          )
        }

        return null
      })}

      {/* Non-intrusive contextual hint for read-only fields or choice persistence limits */}
      {isSelectMode && activeHintBox && activeHintMessage && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute z-30 flex max-w-[260px] items-start gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-[11px] leading-snug text-foreground shadow-lg popover-in"
          style={{
            left: Math.min(
              Math.max(6, activeHintBox.left),
              Math.max(6, viewport.width - 266),
            ),
            top:
              activeHintBox.top + activeHintBox.height + 44 <= viewport.height
                ? activeHintBox.top + activeHintBox.height + 6
                : Math.max(6, activeHintBox.top - 42),
          }}
        >
          <InfoIcon size={12} className="mt-0.5 shrink-0 text-primary" />
          <span>{activeHintMessage}</span>
        </div>
      )}
    </div>
  )
}

export default FormFieldLayer
