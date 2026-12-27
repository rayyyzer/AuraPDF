import type { ColorTheme, ThemeMode } from "./types"

export type Palette = {
  background: string
  card: string
  secondary: string
  muted: string
  foreground: string
  mutedForeground: string
  border: string
  primary: string
  primaryForeground: string
  ring: string
}

export type LogoPalette = {
  backStart: string
  backEnd: string
  foil: string
}

export type ColorThemeDef = {
  label: string
  dark: Palette
  amoled: Palette
  light: Palette
  logo: {
    dark: LogoPalette
    light: LogoPalette
  }
  previewBg: string
  previewSurface: string
  previewAccent: string
}

// Lagoon — Default
const LAGOON: ColorThemeDef = {
  label: "Lagoon",
  previewBg: "#08141A",
  previewSurface: "#152B33",
  previewAccent: "#34A39C",
  dark: {
    background: "#08141A",
    card: "#0E1E25",
    secondary: "#152B33",
    muted: "#1C3740",
    foreground: "#E9F3F2",
    mutedForeground: "#8AAEB3",
    border: "#21404A",
    primary: "#34A39C",
    primaryForeground: "#041A1A",
    ring: "#34A39C",
  },
  amoled: {
    background: "#000000",
    card: "#09161B",
    secondary: "#0C1B21",
    muted: "#12272E",
    foreground: "#E9F3F2",
    mutedForeground: "#8AAEB3",
    border: "#1A333B",
    primary: "#34A39C",
    primaryForeground: "#041A1A",
    ring: "#34A39C",
  },
  light: {
    background: "#EBF2F1",
    card: "#FFFFFF",
    secondary: "#DDE9E8",
    muted: "#CCDEDD",
    foreground: "#0B2428",
    mutedForeground: "#3E6268",
    border: "#BFD4D3",
    primary: "#0E6A6C",
    primaryForeground: "#FFFFFF",
    ring: "#0E6A6C",
  },
  logo: {
    dark: { backStart: "#1E7D7A", backEnd: "#0B3236", foil: "#A9DCD7" },
    light: { backStart: "#0E6A6C", backEnd: "#084749", foil: "#BFE3E0" },
  },
}

// Mirage
const MIRAGE: ColorThemeDef = {
  label: "Mirage",
  previewBg: "#15100B",
  previewSurface: "#2A2117",
  previewAccent: "#D9963F",
  dark: {
    background: "#15100B",
    card: "#1F1810",
    secondary: "#2A2117",
    muted: "#352A1D",
    foreground: "#F8F1E6",
    mutedForeground: "#B7A288",
    border: "#3B2F21",
    primary: "#D9963F",
    primaryForeground: "#1C1003",
    ring: "#D9963F",
  },
  amoled: {
    background: "#000000",
    card: "#15100A",
    secondary: "#1B150D",
    muted: "#261D13",
    foreground: "#F8F1E6",
    mutedForeground: "#B7A288",
    border: "#30251A",
    primary: "#D9963F",
    primaryForeground: "#1C1003",
    ring: "#D9963F",
  },
  light: {
    background: "#F6EFE4",
    card: "#FFFDF8",
    secondary: "#EDE2D0",
    muted: "#E1D2BA",
    foreground: "#2A1C0E",
    mutedForeground: "#6A5440",
    border: "#D6C5AB",
    primary: "#9C4F0E",
    primaryForeground: "#FFFFFF",
    ring: "#9C4F0E",
  },
  logo: {
    dark: { backStart: "#A85F1C", backEnd: "#45260C", foil: "#F0CF9F" },
    light: { backStart: "#9C4F0E", backEnd: "#673308", foil: "#F2D6AE" },
  },
}

// Twilight
const TWILIGHT: ColorThemeDef = {
  label: "Twilight",
  previewBg: "#0F0D1A",
  previewSurface: "#201C33",
  previewAccent: "#8E86D8",
  dark: {
    background: "#0F0D1A",
    card: "#171425",
    secondary: "#201C33",
    muted: "#2A2541",
    foreground: "#F1EFF8",
    mutedForeground: "#A49EC2",
    border: "#2F2A47",
    primary: "#8E86D8",
    primaryForeground: "#110E26",
    ring: "#8E86D8",
  },
  amoled: {
    background: "#000000",
    card: "#100E1B",
    secondary: "#14121F",
    muted: "#1D1A2C",
    foreground: "#F1EFF8",
    mutedForeground: "#A49EC2",
    border: "#26223A",
    primary: "#8E86D8",
    primaryForeground: "#110E26",
    ring: "#8E86D8",
  },
  light: {
    background: "#F0EEF6",
    card: "#FFFFFF",
    secondary: "#E4E0EF",
    muted: "#D5CFE6",
    foreground: "#1D1834",
    mutedForeground: "#574F78",
    border: "#C9C2DD",
    primary: "#4F44A0",
    primaryForeground: "#FFFFFF",
    ring: "#4F44A0",
  },
  logo: {
    dark: { backStart: "#5F55B8", backEnd: "#262050", foil: "#D3CEF4" },
    light: { backStart: "#4F44A0", backEnd: "#332B6E", foil: "#DCD8F3" },
  },
}

// Garnet
const GARNET: ColorThemeDef = {
  label: "Garnet",
  previewBg: "#160B0E",
  previewSurface: "#2D171E",
  previewAccent: "#D8697F",
  dark: {
    background: "#160B0E",
    card: "#211116",
    secondary: "#2D171E",
    muted: "#391F27",
    foreground: "#FAEFF1",
    mutedForeground: "#BD979F",
    border: "#40242D",
    primary: "#D8697F",
    primaryForeground: "#22070D",
    ring: "#D8697F",
  },
  amoled: {
    background: "#000000",
    card: "#170C10",
    secondary: "#1D0D12",
    muted: "#29141A",
    foreground: "#FAEFF1",
    mutedForeground: "#BD979F",
    border: "#331A22",
    primary: "#D8697F",
    primaryForeground: "#22070D",
    ring: "#D8697F",
  },
  light: {
    background: "#F8EEF0",
    card: "#FFFFFF",
    secondary: "#EFDFE3",
    muted: "#E3CDD3",
    foreground: "#2C1017",
    mutedForeground: "#714652",
    border: "#D8C0C7",
    primary: "#93203B",
    primaryForeground: "#FFFFFF",
    ring: "#93203B",
  },
  logo: {
    dark: { backStart: "#A8344F", backEnd: "#4A1220", foil: "#F2C6D0" },
    light: { backStart: "#93203B", backEnd: "#641427", foil: "#F0CBD4" },
  },
}

export const COLOR_THEMES: Record<ColorTheme, ColorThemeDef> = {
  lagoon: LAGOON,
  mirage: MIRAGE,
  twilight: TWILIGHT,
  garnet: GARNET,
}

export const LEGACY_COLOR_THEME_MAP: Record<string, ColorTheme> = {
  moon: "lagoon",
  tideglass: "lagoon",
  emerald: "lagoon",
  celadon: "lagoon",
  ember: "mirage",
  dune: "mirage",
  navy: "twilight",
  plum: "twilight",
  burgundy: "garnet",
  rosewood: "garnet",
  "slate-petal": "garnet",
}

export function normalizeColorTheme(raw: string | null | undefined): ColorTheme {
  if (!raw) return "lagoon"
  if (raw in COLOR_THEMES) return raw as ColorTheme
  if (raw in LEGACY_COLOR_THEME_MAP) return LEGACY_COLOR_THEME_MAP[raw]
  return "lagoon"
}

export function getPalette(
  mode: ThemeMode,
  colorTheme: ColorTheme,
  amoled = false,
): Palette {
  const theme = COLOR_THEMES[normalizeColorTheme(colorTheme)] ?? COLOR_THEMES.lagoon
  if (amoled && mode !== "light") return theme.amoled
  if (mode === "dark") return theme.dark
  if (mode === "light") return theme.light
  const sysDark =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  return sysDark ? theme.dark : theme.light
}

export function isDarkMode(mode: ThemeMode): boolean {
  if (mode === "dark") return true
  if (mode === "light") return false
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  )
}

export function applyTheme(
  mode: ThemeMode,
  colorTheme: ColorTheme,
  amoled: boolean,
  options?: { animate?: boolean },
): void {
  if (typeof document === "undefined") return
  const themeKey = normalizeColorTheme(colorTheme)
  const theme = COLOR_THEMES[themeKey] ?? COLOR_THEMES.lagoon
  const palette = getPalette(mode, themeKey, amoled)
  const dark = isDarkMode(mode)
  const root = document.documentElement

  if (options?.animate !== false) {
    root.setAttribute("data-theme-fade", "")
    window.setTimeout(() => root.removeAttribute("data-theme-fade"), 280)
  }

  root.classList.toggle("dark", dark)
  root.classList.toggle("light", !dark)
  root.classList.toggle("amoled", dark && amoled)

  root.style.setProperty("--background", palette.background)
  root.style.setProperty("--foreground", palette.foreground)
  root.style.setProperty("--card", palette.card)
  root.style.setProperty("--card-foreground", palette.foreground)
  root.style.setProperty("--secondary", palette.secondary)
  root.style.setProperty("--secondary-foreground", palette.mutedForeground)
  root.style.setProperty("--muted", palette.muted)
  root.style.setProperty("--muted-foreground", palette.mutedForeground)
  root.style.setProperty("--border", palette.border)
  root.style.setProperty("--primary", palette.primary)
  root.style.setProperty("--primary-foreground", palette.primaryForeground)
  root.style.setProperty("--accent", palette.primary)
  root.style.setProperty("--accent-foreground", palette.primaryForeground)
  root.style.setProperty("--ring", palette.ring)

  if (dark) {
    root.style.setProperty("--logo-bg-start", amoled ? "#0A0A0C" : palette.card)
    root.style.setProperty("--logo-bg-end", amoled ? "#000000" : palette.background)
    root.style.setProperty("--logo-border", amoled ? "#262626" : palette.border)
    root.style.setProperty("--logo-doc-bg-start", "#FFFFFF")
    root.style.setProperty("--logo-doc-bg-end", "#F1F5F9")
    root.style.setProperty("--logo-doc-border", "transparent")
    root.style.setProperty("--logo-doc-line-1", "#0F172A")
    root.style.setProperty("--logo-doc-line-2", palette.primary)
    root.style.setProperty("--logo-doc-line-3", "#94A3B8")
    root.style.setProperty("--logo-back-start", theme.logo.dark.backStart)
    root.style.setProperty("--logo-back-end", theme.logo.dark.backEnd)
    root.style.setProperty("--logo-back-border", "transparent")
    root.style.setProperty("--logo-foil-color", theme.logo.dark.foil)
    root.style.setProperty("--logo-foil-opacity", "0.65")
    root.style.setProperty("--logo-glow-opacity", "0.18")
  } else {
    root.style.setProperty("--logo-bg-start", "#FFFFFF")
    root.style.setProperty("--logo-bg-end", palette.background)
    root.style.setProperty("--logo-border", palette.border)
    root.style.setProperty("--logo-doc-bg-start", "#FFFFFF")
    root.style.setProperty("--logo-doc-bg-end", "#F8FAFC")
    root.style.setProperty("--logo-doc-border", palette.border)
    root.style.setProperty("--logo-doc-line-1", palette.foreground)
    root.style.setProperty("--logo-doc-line-2", palette.primary)
    root.style.setProperty("--logo-doc-line-3", "#94A3B8")
    root.style.setProperty("--logo-back-start", theme.logo.light.backStart)
    root.style.setProperty("--logo-back-end", theme.logo.light.backEnd)
    root.style.setProperty("--logo-back-border", "transparent")
    root.style.setProperty("--logo-foil-color", theme.logo.light.foil)
    root.style.setProperty("--logo-foil-opacity", "0.5")
    root.style.setProperty("--logo-glow-opacity", "0.06")
  }
}
