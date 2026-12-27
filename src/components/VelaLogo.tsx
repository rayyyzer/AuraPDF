import { useEffect, useId, useState } from "react"
import type React from "react"
import { COLOR_THEMES } from "../theme"

interface VelaLogoProps {
  size?: number
  className?: string
  withBackdrop?: boolean
  forceTheme?: "dark" | "light"
}

/**
 * The app toggles `.dark` / `.light` / `.amoled` on <html>, so the mark follows the active
 * theme state dynamically via CSS variables on :root.
 */
function useRootThemeFlags(): { isLight: boolean; isAmoled: boolean } {
  const [flags, setFlags] = useState(() => {
    if (typeof document === "undefined") {
      return { isLight: false, isAmoled: false }
    }
    const list = document.documentElement.classList
    return {
      isLight: list.contains("light"),
      isAmoled: list.contains("amoled"),
    }
  })

  useEffect(() => {
    const root = document.documentElement
    const sync = () =>
      setFlags({
        isLight: root.classList.contains("light"),
        isAmoled: root.classList.contains("amoled"),
      })
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ["class"] })
    return () => observer.disconnect()
  }, [])

  return flags
}

export default function VelaLogo({
  size = 36,
  className = "",
  withBackdrop = false,
  forceTheme,
}: VelaLogoProps) {
  const { isLight: themeIsLight, isAmoled } = useRootThemeFlags()
  const isLight = forceTheme ? forceTheme === "light" : themeIsLight
  const rawId = useId()
  const uid = rawId.replace(/[^a-zA-Z0-9_]/g, "")

  const bgId = `vela-bg-${uid}`
  const frontId = `vela-front-${uid}`
  const midId = `vela-mid-${uid}`
  const backId = `vela-back-${uid}`
  const pageShadowId = `vela-page-shadow-${uid}`
  const deepShadowId = `vela-deep-shadow-${uid}`
  const glowBlurId = `vela-glow-blur-${uid}`

  const defaultTheme = COLOR_THEMES.lagoon

  // Only override CSS variables when forceTheme is explicitly passed (e.g., preview thumbnails).
  // Otherwise inherit live --logo-* and --primary values set on :root by applyTheme().
  const styleOverrides: React.CSSProperties | undefined = forceTheme
    ? ({
        "--primary": isLight
          ? defaultTheme.light.primary
          : defaultTheme.dark.primary,
        "--logo-bg-start": isLight ? "#FFFFFF" : defaultTheme.dark.card,
        "--logo-bg-end": isLight
          ? defaultTheme.light.background
          : defaultTheme.dark.background,
        "--logo-border": isLight
          ? defaultTheme.light.border
          : defaultTheme.dark.border,
        "--logo-doc-bg-start": "#FFFFFF",
        "--logo-doc-bg-end": isLight ? "#F8FAFC" : "#F1F5F9",
        "--logo-doc-border": isLight
          ? defaultTheme.light.border
          : "transparent",
        "--logo-doc-line-1": isLight ? defaultTheme.light.foreground : "#0F172A",
        "--logo-doc-line-2": isLight
          ? defaultTheme.light.primary
          : defaultTheme.dark.primary,
        "--logo-doc-line-3": "#94A3B8",
        "--logo-back-start": isLight
          ? defaultTheme.logo.light.backStart
          : defaultTheme.logo.dark.backStart,
        "--logo-back-end": isLight
          ? defaultTheme.logo.light.backEnd
          : defaultTheme.logo.dark.backEnd,
        "--logo-back-border": "transparent",
        "--logo-foil-color": isLight
          ? defaultTheme.logo.light.foil
          : defaultTheme.logo.dark.foil,
        "--logo-foil-opacity": isLight ? 0.5 : 0.65,
        "--logo-glow-opacity": isLight ? 0.06 : 0.18,
      } as React.CSSProperties)
    : undefined

  const svg = (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      fill="none"
      shapeRendering="geometricPrecision"
      data-logo-theme={isLight ? "light" : "dark"}
      data-logo-amoled={!isLight && isAmoled ? "true" : undefined}
      style={styleOverrides}
      className={`shrink-0 transition-transform duration-200 group-hover:scale-105 ${className}`}
      aria-label="Vela PDF Logo"
    >
      <defs>
        {/* Outer Squircle Gradient */}
        <linearGradient
          id={bgId}
          x1="0"
          y1="0"
          x2="0"
          y2="100"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="var(--logo-bg-start, #0E1E25)" />
          <stop offset="100%" stopColor="var(--logo-bg-end, #08141A)" />
        </linearGradient>

        {/* Front Document Sheet */}
        <linearGradient
          id={frontId}
          x1="30"
          y1="16"
          x2="74"
          y2="82"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="var(--logo-doc-bg-start, #FFFFFF)" />
          <stop offset="100%" stopColor="var(--logo-doc-bg-end, #F1F5F9)" />
        </linearGradient>

        {/* Middle Sheet (Active Theme Primary) */}
        <linearGradient
          id={midId}
          x1="20"
          y1="20"
          x2="66"
          y2="80"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="var(--primary, #34A39C)" stopOpacity="1" />
          <stop offset="100%" stopColor="var(--primary, #34A39C)" stopOpacity="0.82" />
        </linearGradient>

        {/* Back Sheet (Active Theme Deep Accent) */}
        <linearGradient
          id={backId}
          x1="20"
          y1="20"
          x2="68"
          y2="82"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="var(--logo-back-start, #1E7D7A)" />
          <stop offset="100%" stopColor="var(--logo-back-end, #0B3236)" />
        </linearGradient>

        <filter id={pageShadowId} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow
            dx={isLight ? "0.8" : "1.2"}
            dy={isLight ? "1.6" : "2.4"}
            stdDeviation={isLight ? "1.8" : "2.2"}
            floodColor={isLight ? "#0F172A" : "#000000"}
            floodOpacity={isLight ? "0.12" : "0.45"}
          />
        </filter>
        <filter id={deepShadowId} x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow
            dx={isLight ? "1.0" : "1.5"}
            dy={isLight ? "2.4" : "3.5"}
            stdDeviation={isLight ? "2.6" : "3.5"}
            floodColor={isLight ? "#0F172A" : "#000000"}
            floodOpacity={isLight ? "0.15" : "0.55"}
          />
        </filter>
        <filter id={glowBlurId} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3.5" />
        </filter>
      </defs>

      {/* Squircle Base */}
      <rect
        x="4"
        y="4"
        width="92"
        height="92"
        rx="22"
        fill={`url(#${bgId})`}
        stroke="var(--logo-border, #21404A)"
        strokeWidth={isLight ? "1.5" : "1.8"}
      />

      {/* Soft Ambient Core Glow */}
      <circle
        cx="50"
        cy="50"
        r="28"
        fill="var(--primary, #34A39C)"
        opacity="var(--logo-glow-opacity, 0.18)"
        filter={`url(#${glowBlurId})`}
      />

      {/* Folded-page / sail sheet stack */}
      <g transform="rotate(-6 50 50) translate(50, 50) scale(1.03) translate(-50, -50)">
        {/* Back Sheet */}
        <g transform="rotate(-13 50 53)">
          <rect
            x="25"
            y="19"
            width="45"
            height="59"
            rx="6.5"
            fill={`url(#${backId})`}
            stroke="var(--logo-back-border, transparent)"
            strokeWidth="0.8"
            filter={`url(#${pageShadowId})`}
          />
        </g>

        {/* Middle Sheet */}
        <g transform="rotate(-4 50 53)">
          <rect
            x="27.5"
            y="18"
            width="45"
            height="59"
            rx="6.5"
            fill={`url(#${midId})`}
            filter={`url(#${pageShadowId})`}
          />
          <line
            x1="33"
            y1="19"
            x2="67"
            y2="19"
            stroke="var(--logo-foil-color, #A9DCD7)"
            strokeWidth="1"
            strokeLinecap="round"
            opacity="var(--logo-foil-opacity, 0.65)"
          />
        </g>

        {/* Front Sheet with crisp folded sail corner */}
        <g transform="rotate(3 52 52)" filter={`url(#${deepShadowId})`}>
          <path
            d="M 35.5 17 L 60.5 17 L 76.5 33 L 76.5 70 C 76.5 73.5, 73.5 76.5, 70 76.5 L 35.5 76.5 C 32 76.5, 29 73.5, 29 70 L 29 23.5 C 29 20, 32 17, 35.5 17 Z"
            fill={`url(#${frontId})`}
            stroke="var(--logo-doc-border, transparent)"
            strokeWidth={isLight ? "1.5" : "0.6"}
          />
          <path
            d="M 60.5 17 L 76.5 33 L 65.5 33 C 62.7 33, 60.5 30.8, 60.5 28 Z"
            fill="var(--primary, #34A39C)"
          />
          <rect x="37.5" y="40.5" width="28.5" height="4.8" rx="2.4" fill="var(--logo-doc-line-1, #0F172A)" />
          <rect x="37.5" y="50" width="22" height="4.8" rx="2.4" fill="var(--logo-doc-line-2, var(--primary, #34A39C))" />
          <rect x="37.5" y="59.5" width="15" height="4.8" rx="2.4" fill="var(--logo-doc-line-3, #94A3B8)" />
        </g>
      </g>
    </svg>
  )

  if (withBackdrop) {
    return (
      <div
        className="flex items-center justify-center rounded-xl border border-border bg-card p-1 shadow-sm group"
        style={{ width: size + 8, height: size + 8 }}
      >
        {svg}
      </div>
    )
  }

  return svg
}
