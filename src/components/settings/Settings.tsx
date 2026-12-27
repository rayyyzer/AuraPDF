import { useState, useEffect } from "react"

import {
  ChevronRightIcon,
  SettingsIcon,
  KeyboardIcon,
  InfoIcon,
  SearchIcon,
  XIcon,
  CheckIcon,
  SunIcon,
  MoonIcon,
  MonitorIcon,
  ExternalLinkIcon,
} from "../../icons"

import type { ThemeMode, ColorTheme, PageAppearance } from "../../types"

import { COLOR_THEMES, isDarkMode } from "../../theme"
import { useAppStore } from "../../stores/useAppStore"
import { useShallow } from "zustand/react/shallow"
import { formatFileSize, parseSizeToBytes } from "../../utils/documentMetadata"
import VelaLogo from "../VelaLogo"
import {
  isTauriContext,
  openWindowsDefaultAppsSettings,
  registerWindowsFileAssociation,
} from "../../services/tauri"
import { NativePdfEngine } from "../../services/pdf/engine"

type Section = "general" | "shortcuts" | "about"

interface SettingsProps {
  themeMode: ThemeMode
  setThemeMode: (m: ThemeMode) => void
  colorTheme: ColorTheme
  setColorTheme: (t: ColorTheme) => void
  amoled: boolean
  setAmoled: (v: boolean) => void
  reopenLastSession: boolean
  setReopenLastSession: (v: boolean) => void
}

const SECTIONS: {
  id: Section
  label: string
  icon: React.ComponentType<{ size?: number; className?: string }>
}[] = [
  { id: "general", label: "General", icon: SettingsIcon },
  { id: "shortcuts", label: "Help & Shortcuts", icon: KeyboardIcon },
  { id: "about", label: "About", icon: InfoIcon },
]

export default function Settings({
  themeMode,
  setThemeMode,
  colorTheme,
  setColorTheme,
  amoled,
  setAmoled,
  reopenLastSession,
  setReopenLastSession,
}: SettingsProps) {
  const [section, setSection] = useState<Section>("general")

  const {
    pageAppearance,
    setPageAppearance,
    confirmBeforeDeleting,
    setConfirmBeforeDeleting,
    reduceMotion,
    setReduceMotion,
  } = useAppStore(
    useShallow((state) => ({
      pageAppearance: state.pageAppearance,
      setPageAppearance: state.setPageAppearance,
      confirmBeforeDeleting: state.confirmBeforeDeleting,
      setConfirmBeforeDeleting: state.setConfirmBeforeDeleting,
      reduceMotion: state.reduceMotion,
      setReduceMotion: state.setReduceMotion,
    })),
  )

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="settings-content-width px-6 sm:px-8 py-8">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-border/80 mb-7">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-foreground">
              Settings
            </h1>
            <p className="text-[13px] text-muted-foreground mt-0.5">
              Appearance, reading surface, and workspace preferences.
            </p>
          </div>
          <nav
            role="tablist"
            aria-label="Settings sections"
            className="relative grid grid-cols-3 p-1 rounded-lg bg-[var(--surface-subtle)] border border-border/80 self-start sm:self-auto min-w-[300px]"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-md bg-card border border-border/80 shadow-xs transition-transform duration-200 ease-[var(--ease-out)]"
              style={{
                width: "calc((100% - 8px) / 3)",
                transform: `translateX(${Math.max(0, SECTIONS.findIndex((s) => s.id === section)) * 100}%)`,
              }}
            />
            {SECTIONS.map((s) => {
              const active = section === s.id
              const Icon = s.icon
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSection(s.id)}
                  className={`relative z-10 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon size={13} />
                  <span>{s.id === "shortcuts" ? "Shortcuts" : s.label}</span>
                </button>
              )
            })}
          </nav>
        </div>

        <div key={section} className="view-enter">
          {section === "general" && (
            <GeneralSection
              themeMode={themeMode}
              setThemeMode={setThemeMode}
              colorTheme={colorTheme}
              setColorTheme={setColorTheme}
              amoled={amoled}
              setAmoled={setAmoled}
              pageAppearance={pageAppearance}
              setPageAppearance={setPageAppearance}
              reopenLastSession={reopenLastSession}
              setReopenLastSession={setReopenLastSession}
              confirmBeforeDeleting={confirmBeforeDeleting}
              setConfirmBeforeDeleting={setConfirmBeforeDeleting}
              reduceMotion={reduceMotion}
              setReduceMotion={setReduceMotion}
            />
          )}
          {section === "shortcuts" && <ShortcutsSection />}

          {section === "about" && (
            <AboutSection
              themeMode={themeMode}
              colorTheme={colorTheme}
              amoled={amoled}
              onNavigateToShortcuts={() => setSection("shortcuts")}
            />
          )}
        </div>
      </div>
    </div>
  )
}

// ── Shared primitives ─────────────────────────────────────────

function SectionLabel({ label }: { label: string }) {
  return (
    <p className="text-[11px] font-medium uppercase tracking-[0.07em] mb-2.5 mt-7 first:mt-0 text-muted-foreground/75">
      {label}
    </p>
  )
}

function SettingGroup({ children }: { children: React.ReactNode }) {
  return (
    <div className="surface-card rounded-xl overflow-hidden divide-y divide-border/70 bg-card border border-border/70">
      {children}
    </div>
  )
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-3.5 transition-colors hover:bg-[var(--surface-subtle)]">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-foreground">{label}</p>
        {description && (
          <p className="text-[12.5px] mt-0.5 leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Toggle({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  ariaLabel?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked)
      }}
      aria-checked={checked}
      aria-label={ariaLabel}
      role="switch"
      className={`relative inline-flex items-center shrink-0 w-10 h-[22px] rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card ${
        disabled
          ? "opacity-50 cursor-not-allowed"
          : "cursor-pointer"
      } ${
        checked
          ? "bg-primary border-primary"
          : "bg-muted border-border hover:border-muted-foreground/50"
      }`}
    >
      <span
        className={`pointer-events-none block w-4 h-4 rounded-full shadow-xs transition-transform duration-150 ${
          checked
            ? "translate-x-[20px] bg-primary-foreground"
            : "translate-x-[2px] bg-white ring-1 ring-black/10"
        }`}
      />
    </button>
  )
}

// ── General ───────────────────────────────────────────────────

function GeneralSection({
  themeMode,
  setThemeMode,
  colorTheme,
  setColorTheme,
  amoled,
  setAmoled,
  pageAppearance,
  setPageAppearance,
  reopenLastSession,
  setReopenLastSession,
  confirmBeforeDeleting,
  setConfirmBeforeDeleting,
  reduceMotion,
  setReduceMotion,
}: {
  themeMode: ThemeMode
  setThemeMode: (m: ThemeMode) => void
  colorTheme: ColorTheme
  setColorTheme: (t: ColorTheme) => void
  amoled: boolean
  setAmoled: (v: boolean) => void
  pageAppearance: PageAppearance
  setPageAppearance: (v: PageAppearance) => void
  reopenLastSession: boolean
  setReopenLastSession: (v: boolean) => void
  confirmBeforeDeleting: boolean
  setConfirmBeforeDeleting: (v: boolean) => void
  reduceMotion: boolean
  setReduceMotion: (v: boolean) => void
}) {
  const modes: { id: ThemeMode; label: string }[] = [
    { id: "system", label: "System" },
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
  ]
  const pageSurfaces: { id: PageAppearance; label: string; swatch: string }[] = [
    { id: "original", label: "Original", swatch: "#ffffff" },
    { id: "sepia", label: "Sepia", swatch: "#F2E9D8" },
    { id: "dark", label: "Dark Page", swatch: "#141518" },
  ]

  const isDark = isDarkMode(themeMode)
  const activeModeIdx = Math.max(0, modes.findIndex((m) => m.id === themeMode))
  const activeSurfaceIdx = Math.max(0, pageSurfaces.findIndex((s) => s.id === pageAppearance))

  return (
    <div>
      <SectionLabel label="Appearance" />
      <SettingGroup>
        {/* Theme Mode with sliding pill */}
        <div className="px-5 py-4">
          <p className="text-[14px] font-medium mb-3 text-foreground">Mode</p>
          <div className="relative grid grid-cols-3 p-1 rounded-lg bg-[var(--surface-subtle)] border border-border/80">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-md bg-card border border-border/80 shadow-xs transition-transform duration-200 ease-[var(--ease-out)]"
              style={{
                width: "calc((100% - 8px) / 3)",
                transform: `translateX(${activeModeIdx * 100}%)`,
              }}
            />
            {modes.map((m) => {
              const active = themeMode === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setThemeMode(m.id)}
                  className={`relative z-10 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {m.id === "system" && <MonitorIcon size={13} />}
                  {m.id === "light" && <SunIcon size={13} />}
                  {m.id === "dark" && <MoonIcon size={13} />}
                  <span>{m.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <SettingRow
          label="AMOLED"
          description={
            themeMode === "light"
              ? "Use a true near-black surface when dark mode is active."
              : "Use a true near-black surface in dark mode."
          }
        >
          <Toggle
            checked={amoled && themeMode !== "light"}
            onChange={setAmoled}
            disabled={themeMode === "light"}
            ariaLabel="AMOLED dark surface"
          />
        </SettingRow>

        {/* Color Theme */}
        <div className="px-5 py-4">
          <p className="text-[14px] font-medium mb-3 text-foreground">
            Color Theme
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {(
              Object.entries(COLOR_THEMES) as [
                ColorTheme,
                (typeof COLOR_THEMES)[ColorTheme],
              ][]
            ).map(([key, def]) => {
              const selected = colorTheme === key
              const previewPalette = isDark
                ? amoled
                  ? def.amoled
                  : def.dark
                : def.light

              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  title={`Select ${def.label} color theme`}
                  onClick={() => setColorTheme(key)}
                  className="relative rounded-xl overflow-hidden text-left cursor-pointer transition-[border-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  style={{
                    background: `linear-gradient(135deg, color-mix(in srgb, ${previewPalette.primary} 10%, ${previewPalette.background}) 0%, ${previewPalette.background} 55%)`,
                    border: selected
                      ? `1.5px solid ${previewPalette.primary}`
                      : `1px solid ${previewPalette.border}`,
                    boxShadow: isDark
                      ? "none"
                      : "0 1px 2px rgba(15,23,42,0.05)",
                  }}
                >
                  {/* Mini workspace preview */}
                  <div className="flex gap-2 p-2.5" style={{ height: 96 }}>
                    {/* Mini sidebar */}
                    <div
                      className="w-[22%] shrink-0 rounded-md p-1.5 flex flex-col gap-1.5"
                      style={{
                        background: isDark
                          ? `color-mix(in srgb, ${previewPalette.background} 70%, #000)`
                          : previewPalette.secondary,
                        border: `1px solid ${previewPalette.border}`,
                      }}
                    >
                      <div
                        className="h-[5px] w-full rounded-sm"
                        style={{ background: previewPalette.primary }}
                      />
                      <div
                        className="h-[3px] rounded-sm"
                        style={{
                          width: "80%",
                          background: `color-mix(in srgb, ${previewPalette.foreground} 18%, transparent)`,
                        }}
                      />
                      <div
                        className="h-[3px] rounded-sm"
                        style={{
                          width: "65%",
                          background: `color-mix(in srgb, ${previewPalette.foreground} 18%, transparent)`,
                        }}
                      />
                      <div
                        className="h-[3px] rounded-sm"
                        style={{
                          width: "72%",
                          background: `color-mix(in srgb, ${previewPalette.foreground} 18%, transparent)`,
                        }}
                      />
                    </div>

                    {/* Mini content card */}
                    <div
                      className="flex-1 min-w-0 rounded-md p-2 flex items-center gap-2.5"
                      style={{
                        background: previewPalette.card,
                        border: `1px solid ${previewPalette.border}`,
                      }}
                    >
                      {/* White mini PDF page */}
                      <div
                        className="w-[30px] h-[40px] rounded-[3px] bg-white shrink-0 p-[4px] flex flex-col gap-[3px]"
                        style={{
                          border: isDark
                            ? "none"
                            : "1px solid rgba(15,23,42,0.12)",
                          boxShadow: isDark
                            ? "0 1px 2px rgba(0,0,0,0.25)"
                            : "0 1px 2px rgba(15,23,42,0.08)",
                        }}
                      >
                        <div
                          className="h-[3px] w-[60%] rounded-[1px]"
                          style={{ background: previewPalette.primary }}
                        />
                        <div className="h-[2px] w-full rounded-[1px] bg-[#CBD5E1]" />
                        <div className="h-[2px] w-[85%] rounded-[1px] bg-[#CBD5E1]" />
                        <div className="h-[2px] w-[70%] rounded-[1px] bg-[#CBD5E1]" />
                      </div>

                      {/* Skeleton text + progress */}
                      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                        <div
                          className="h-[4px] rounded-sm"
                          style={{
                            width: "85%",
                            background: `color-mix(in srgb, ${previewPalette.foreground} 28%, transparent)`,
                          }}
                        />
                        <div
                          className="h-[3px] rounded-sm"
                          style={{
                            width: "55%",
                            background: `color-mix(in srgb, ${previewPalette.foreground} 16%, transparent)`,
                          }}
                        />
                        <div
                          className="h-[3px] w-full rounded-full overflow-hidden mt-1"
                          style={{
                            background: `color-mix(in srgb, ${previewPalette.foreground} 12%, transparent)`,
                          }}
                        >
                          <div
                            className="h-full w-[40%] rounded-full"
                            style={{ background: previewPalette.primary }}
                          />
                        </div>
                      </div>

                      {/* Solid CTA */}
                      <span
                        className="shrink-0 rounded-[6px] px-2 py-[3px] text-[11px] font-semibold leading-none"
                        style={{
                          backgroundColor: previewPalette.primary,
                          color: previewPalette.primaryForeground,
                        }}
                      >
                        Open
                      </span>
                    </div>
                  </div>

                  {/* Label row */}
                  <div className="flex items-center gap-2 px-3 pb-3 pt-1">
                    <span
                      className="text-[13px] font-semibold whitespace-nowrap truncate"
                      style={{ color: previewPalette.foreground }}
                    >
                      {def.label}
                    </span>
                    <span
                      className="text-[11px] font-mono tabular-nums"
                      style={{ color: previewPalette.mutedForeground }}
                    >
                      {previewPalette.primary.toUpperCase()}
                    </span>
                    {selected ? (
                      <span
                        className="ml-auto w-4 h-4 rounded-full flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: previewPalette.primary,
                          color: previewPalette.primaryForeground,
                        }}
                      >
                        <CheckIcon size={10} strokeWidth={2.25} />
                      </span>
                    ) : (
                      <span className="ml-auto w-4 h-4 shrink-0" aria-hidden="true" />
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* PDF Page Surface with sliding pill */}
        <div className="px-5 py-4">
          <div className="mb-3">
            <p className="text-[14px] font-medium text-foreground">
              PDF page surface
            </p>
            <p className="text-[12.5px] leading-relaxed text-muted-foreground mt-0.5">
              Adjusts the rendered document canvas without affecting printed copies.
            </p>
          </div>
          <div className="relative grid grid-cols-3 p-1 rounded-lg bg-[var(--surface-subtle)] border border-border/80">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-md bg-card border border-border/80 shadow-xs transition-transform duration-200 ease-[var(--ease-out)]"
              style={{
                width: "calc((100% - 8px) / 3)",
                transform: `translateX(${activeSurfaceIdx * 100}%)`,
              }}
            />
            {pageSurfaces.map((surface) => {
              const active = pageAppearance === surface.id
              return (
                <button
                  key={surface.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPageAppearance(surface.id)}
                  className={`relative z-10 flex items-center justify-center gap-2 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span
                    className={
                      surface.id === "dark"
                        ? "h-4 w-4 rounded-[4px] ring-1 ring-white/35 [.light_&]:ring-black/20 shrink-0"
                        : "h-4 w-4 rounded-[4px] ring-1 ring-black/20 dark:ring-white/25 shrink-0"
                    }
                    style={{ backgroundColor: surface.swatch }}
                  />
                  <span>{surface.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      </SettingGroup>

      <SectionLabel label="Startup" />
      <SettingGroup>
        <SettingRow
          label="Reopen last session"
          description="Restore open documents on launch"
        >
          <Toggle
            checked={reopenLastSession}
            onChange={setReopenLastSession}
            ariaLabel="Reopen last session"
          />
        </SettingRow>
        {isTauriContext() && (
          <SettingRow
            label="Default PDF viewer"
            description="Select Vela PDF as your default PDF reader in Windows Settings"
          >
            <button
              type="button"
              onClick={async () => {
                try {
                  await registerWindowsFileAssociation()
                  await openWindowsDefaultAppsSettings()
                } catch (e) {
                  console.warn(e)
                }
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-primary/12 text-primary border border-primary/30 hover:bg-primary/20 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Windows Default Apps
            </button>
          </SettingRow>
        )}
      </SettingGroup>

      <SectionLabel label="Safety" />
      <SettingGroup>
        <SettingRow
          label="Confirm before deleting"
          description="Ask for confirmation before removing documents or folders"
        >
          <Toggle
            checked={confirmBeforeDeleting}
            onChange={setConfirmBeforeDeleting}
            ariaLabel="Confirm before deleting"
          />
        </SettingRow>
      </SettingGroup>

      <SectionLabel label="Accessibility" />
      <SettingGroup>
        <SettingRow
          label="Reduce motion"
          description="Minimize interface transitions and hover animations"
        >
          <Toggle
            checked={reduceMotion}
            onChange={setReduceMotion}
            ariaLabel="Reduce motion"
          />
        </SettingRow>
      </SettingGroup>
    </div>
  )
}

// ── Keyboard Shortcuts ────────────────────────────────────────

function ShortcutsSection() {
  const mod = "Ctrl"
  const shiftKey = "Shift"

  const [searchQuery, setSearchQuery] = useState("")

  const groups: { cat: string; items: { action: string; keys: string[] }[] }[] = [
    {
      cat: "Navigation",
      items: [
        { action: "Next page", keys: ["→"] },
        { action: "Previous page", keys: ["←"] },
        { action: "Back in history", keys: ["Alt", "←"] },
        { action: "Forward in history", keys: ["Alt", "→"] },
        { action: "Go to page", keys: [mod, "G"] },
        { action: "First page", keys: ["Home"] },
        { action: "Last page", keys: ["End"] },
      ],
    },
    {
      cat: "View",
      items: [
        { action: "Single page", keys: [mod, "1"] },
        { action: "Two pages", keys: [mod, "2"] },
        { action: "Continuous", keys: [mod, "3"] },
        { action: "Two-page continuous", keys: [mod, "4"] },
        { action: "Zoom in", keys: [mod, "+"] },
        { action: "Zoom out", keys: [mod, "-"] },
        { action: "Fit page", keys: [mod, "0"] },
        { action: "Fit width", keys: [mod, shiftKey, "0"] },
        { action: "Reader Immersion (Tabs / True)", keys: ["F"] },
        { action: "Window Fullscreen (Hide Taskbar)", keys: ["F11"] },
      ],
    },
    {
      cat: "Document",
      items: [
        { action: "Open PDF", keys: [mod, "O"] },
        { action: "Print document", keys: [mod, "P"] },
        { action: "Search in document", keys: [mod, "F"] },
        { action: "Bookmark page", keys: ["B"] },
        { action: "Pages panel", keys: ["P"] },
        { action: "Outline", keys: ["O"] },
      ],
    },
    {
      cat: "Annotation",
      items: [
        { action: "Select tool", keys: ["V"] },
        { action: "Highlight", keys: ["H"] },
        { action: "Underline", keys: ["U"] },
        { action: "Strikethrough", keys: ["S"] },
        { action: "Pen", keys: ["D"] },
        { action: "Note", keys: ["N"] },
        { action: "Eraser", keys: ["E"] },
      ],
    },
    {
      cat: "Edit",
      items: [
        { action: "Undo", keys: [mod, "Z"] },
        { action: "Redo", keys: [mod, shiftKey, "Z"] },
      ],
    },
    {
      cat: "Interface",
      items: [
        { action: "Rotate clockwise", keys: ["R"] },
        { action: "Switch tabs", keys: [mod, "Tab"] },
        { action: "Close tab", keys: [mod, "W"] },
        { action: "Hide / show UI", keys: ["\\"] },
        { action: "Close panel", keys: ["Esc"] },
        { action: "Command Palette", keys: [mod, "K"] },
      ],
    },
  ]

  const q = searchQuery.trim().toLowerCase()
  const filtered = q
    ? groups.flatMap((g) =>
        g.items.filter(
          (item) =>
            item.action.toLowerCase().includes(q) ||
            item.keys.join(" ").toLowerCase().includes(q),
        ),
      )
    : null

  return (
    <div>
      <h2 className="text-[15px] font-semibold tracking-tight text-foreground mb-4">
        Keyboard Shortcuts
      </h2>

      <div className="relative mb-6">
        <SearchIcon
          size={13}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
        />
        <input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search shortcuts or keys…"
          className="w-full pl-9 pr-8 py-2 text-[13px] rounded-lg bg-card border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/35 focus:border-primary transition-colors"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery("")}
            aria-label="Clear shortcut filter"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon size={12} />
          </button>
        )}
      </div>

      {filtered ? (
        filtered.length === 0 ? (
          <div className="rounded-xl border border-border/80 bg-[var(--surface-subtle)] py-10 px-6 text-center">
            <p className="text-xs font-medium text-foreground">
              No shortcuts matching &ldquo;{searchQuery}&rdquo;
            </p>
            <p className="text-[11px] text-muted-foreground mt-1">
              Try searching by action name or key such as Alt, Ctrl, or Tab.
            </p>
          </div>
        ) : (
          <SettingGroup>
            {filtered.map((item) => (
              <ShortcutRow
                key={item.action}
                action={item.action}
                keys={item.keys}
              />
            ))}
          </SettingGroup>
        )
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <div key={g.cat}>
              <p className="text-[11px] font-medium uppercase tracking-[0.07em] mb-2 text-muted-foreground/75">
                {g.cat}
              </p>
              <SettingGroup>
                {g.items.map((item) => (
                  <ShortcutRow
                    key={item.action}
                    action={item.action}
                    keys={item.keys}
                  />
                ))}
              </SettingGroup>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ShortcutRow({ action, keys }: { action: string; keys: string[] }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]">
      <span className="text-[13px] text-foreground">{action}</span>
      <div className="flex items-center gap-1 shrink-0">
        {keys.map((k, i) => (
          <kbd
            key={i}
            className="px-2 py-0.5 text-[11px] rounded-md font-mono font-medium min-w-[1.5rem] text-center bg-[var(--surface-subtle)] border border-border text-foreground/85 shadow-[0_1px_0_var(--border)]"
          >
            {k}
          </kbd>
        ))}
      </div>
    </div>
  )
}

// ── About ─────────────────────────────────────────────────────

function AboutSection({
  themeMode,
  colorTheme,
  amoled,
  onNavigateToShortcuts,
}: {
  themeMode: ThemeMode
  colorTheme: ColorTheme
  amoled: boolean
  onNavigateToShortcuts?: () => void
}) {
  const [copiedDiag, setCopiedDiag] = useState(false)
  const [libraryPath, setLibraryPath] = useState<string>(() =>
    isTauriContext() ? "sqlite:velapdf.db" : "Browser local storage",
  )
  const documents = useAppStore((state) => state.documents)
  const libraryDocs = documents.filter((d) => d.inLibrary !== false)
  const totalBytes = libraryDocs.reduce(
    (sum, d) => sum + parseSizeToBytes(d.size),
    0,
  )

  useEffect(() => {
    if (!isTauriContext()) return
    let cancelled = false
    ;(async () => {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path")
        const dir = await appDataDir()
        const fullPath = await join(dir, "velapdf.db")
        if (!cancelled) setLibraryPath(fullPath)
      } catch {
        if (!cancelled) setLibraryPath("sqlite:velapdf.db")
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function handleCopyDiagnostics() {
    const info = [
      "Vela PDF v1.0.0",
      `Runtime: ${isTauriContext() ? "Desktop (Tauri)" : "Web"}`,
      `Engine: PDFium (Native Rust)`,
      `Library: ${libraryPath} (${libraryDocs.length} documents)`,
      `Theme: ${themeMode} / ${colorTheme}${amoled ? " (AMOLED)" : ""}`,
      `Platform: ${typeof navigator !== "undefined" ? navigator.platform : "unknown"}`,
    ].join("\n")

    try {
      await navigator.clipboard?.writeText(info)
      setCopiedDiag(true)
      setTimeout(() => setCopiedDiag(false), 1800)
    } catch {}
  }

  return (
    <div>
      <div className="surface-card flex items-center gap-4 mb-6 rounded-xl border border-border/70 bg-card p-5">
        <div className="w-12 h-12 flex items-center justify-center shrink-0">
          <VelaLogo size={44} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="font-serif text-[30px] leading-[1.1] font-normal tracking-[-0.02em] text-foreground">
              Vela PDF
            </h2>
            <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-full bg-[var(--surface-subtle)] border border-border/80 text-muted-foreground tabular-nums">
              v1.0.0
            </span>
          </div>
          <p className="text-[12.5px] leading-relaxed text-muted-foreground mt-0.5">
            Native desktop PDF reader and library manager built with Tauri & PDFium
          </p>
        </div>
      </div>

      <SectionLabel label="System & Library" />
      <SettingGroup>
        <div className="flex items-center justify-between gap-4 px-5 py-3 text-[13px]">
          <span className="text-foreground font-medium">PDF Engine</span>
          <span className="font-mono text-[12px] text-muted-foreground">
            PDFium (Native Rust)
          </span>
        </div>
        <div className="flex items-center justify-between gap-4 px-5 py-3 text-[13px]">
          <span className="text-foreground font-medium shrink-0">
            Local library path
          </span>
          <span
            className="font-mono text-[12px] text-muted-foreground truncate max-w-[340px]"
            title={libraryPath}
          >
            {libraryPath}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4 px-5 py-3 text-[13px]">
          <span className="text-foreground font-medium">Collection</span>
          <span className="font-mono text-[12px] text-muted-foreground tabular-nums">
            {libraryDocs.length}{" "}
            {libraryDocs.length === 1 ? "document" : "documents"}
            {totalBytes > 0 ? ` · ${formatFileSize(totalBytes)}` : ""}
          </span>
        </div>
      </SettingGroup>

      <SectionLabel label="Support" />
      <SettingGroup>
        <button
          type="button"
          onClick={() => onNavigateToShortcuts?.()}
          className="flex items-center justify-between w-full px-4 py-3 text-[13px] text-foreground hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-[var(--surface-subtle)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>Help & Keyboard Shortcuts</span>
          <ChevronRightIcon size={13} className="text-muted-foreground" />
        </button>

        <button
          type="button"
          onClick={() => void handleCopyDiagnostics()}
          className="flex items-center justify-between w-full px-4 py-3 text-[13px] text-foreground hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-[var(--surface-subtle)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>Copy diagnostics</span>
          <span className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            {copiedDiag ? (
              <>
                <CheckIcon size={12} className="text-primary" />
                <span className="text-primary">Copied</span>
              </>
            ) : (
              <ChevronRightIcon size={13} className="text-muted-foreground" />
            )}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            void NativePdfEngine.openExternalUri(
              "https://github.com/rayyyzer/vela-pdf/issues",
            ).catch((err) => {
              console.warn("Failed to open issue tracker:", err)
            })
          }}
          className="flex items-center justify-between w-full px-4 py-3 text-[13px] text-foreground hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-[var(--surface-subtle)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>Report a problem</span>
          <ExternalLinkIcon size={13} className="text-muted-foreground" />
        </button>
      </SettingGroup>
    </div>
  )
}
