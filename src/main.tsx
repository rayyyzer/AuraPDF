import React from "react"
import ReactDOM from "react-dom/client"
import App from "./App"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { applyTheme } from "./theme"
import { useAppStore } from "./stores/useAppStore"
import "@fontsource/inter/300.css"
import "@fontsource/inter/400.css"
import "@fontsource/inter/500.css"
import "@fontsource/inter/600.css"
import "@fontsource/inter/700.css"
import "@fontsource/instrument-serif/400.css"
import "@fontsource/instrument-serif/400-italic.css"
import "@fontsource/jetbrains-mono/400.css"
import "@fontsource/jetbrains-mono/500.css"
import "./index.css"

window.addEventListener("error", (event) => {
  console.error("[VELA_GLOBAL_ERROR]", event.error || event.message)
})

window.addEventListener("unhandledrejection", (event) => {
  console.error("[VELA_UNHANDLED_REJECTION]", event.reason)
})

// Prevent WebView2 native page zoom (Ctrl/Meta + wheel or zoom hotkeys) from
// scaling the application shell chrome; PdfReader handles zoom natively inside
// the document viewport without stopping propagation.
window.addEventListener(
  "wheel",
  (event) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
    }
  },
  { capture: true, passive: false },
)

const preventBrowserPinchZoom = (event: TouchEvent) => {
  if (event.touches.length >= 2) {
    event.preventDefault()
  }
}

window.addEventListener("touchstart", preventBrowserPinchZoom, {
  capture: true,
  passive: false,
})

window.addEventListener("touchmove", preventBrowserPinchZoom, {
  capture: true,
  passive: false,
})

window.addEventListener(
  "keydown",
  (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const isZoomKey =
        ["=", "+", "-", "_", "0"].includes(event.key) ||
        ["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"].includes(
          event.code,
        )
      if (isZoomKey) {
        event.preventDefault()
      }
    }
  },
  { capture: true },
)

const { themeMode, colorTheme, amoled } = useAppStore.getState()
applyTheme(themeMode, colorTheme, amoled, { animate: false })

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)

