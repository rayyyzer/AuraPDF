<div align="center">

<img src="./app-icon.png" alt="Vela PDF Logo" width="108" height="108" style="border-radius: 24px;" />

# Vela PDF

**A calm, native PDF studio for Windows — built on Rust and PDFium.**

[![Release](https://img.shields.io/github/v/release/rayyyzer/vela-pdf?color=34A39C&label=release&style=flat-square)](https://github.com/rayyyzer/vela-pdf/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2B%20%7C%20x64-0E6A6C?style=flat-square)](https://github.com/rayyyzer/vela-pdf/releases/latest)
[![Backend](https://img.shields.io/badge/engine-Rust%20%2B%20PDFium-152B33?style=flat-square)](https://pdfium.googlesource.com/pdfium/)
[![Frontend](https://img.shields.io/badge/ui-Tauri%20v2%20%2B%20React%2019-21404A?style=flat-square)](https://tauri.app/)
[![License](https://img.shields.io/badge/license-MIT-1C3740?style=flat-square)](./LICENSE)

<p align="center">
  <a href="https://rayyyzer.github.io/vela-pdf/">Website</a> •
  <a href="#quick-install">Download</a> •
  <a href="#features">Features</a> •
  <a href="#shortcuts">Shortcuts</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#building-from-source">Build from Source</a> •
  <a href="#code-signing-policy">Code signing policy</a>
</p>

---

</div>

<p align="center">
  <img src="./docs/assets/vela-pdf-demo.gif" alt="Vela PDF v1.0 demo — Split View, Local Hybrid OCR, Ctrl+K Search, and AES-256 Unlock" width="880" />
  <br />
  <sub>Split View (Single &rarr; Continuous), Local Hybrid OCR, instant <code>Ctrl+K</code> search, and AES-256 unlock &mdash; <a href="https://github.com/rayyyzer/vela-pdf/releases/tag/v1.0.0">watch the full 80s 1080p60 launch video on the v1.0.0 Release page</a>.</sub>
</p>

## Why Vela PDF?

Most PDF readers are either bloated subscription suites or sluggish browser wrappers that upload your files to someone else's server.

**Vela PDF** stays small, fast, and strictly local:
- **100% Local & Offline**: No accounts, no telemetry, no cloud sync, and no external CDN or font requests. All typography (`Instrument Serif`, `Inter`, `JetBrains Mono`) is bundled locally under a strict CSP.
- **Native PDFium + Rust**: Rendering, text extraction, full-text search, link parsing, form reading, and page manipulation run through Google's **PDFium** engine in Rust.
- **Real PDF Output**: Annotations, ink strokes, highlights, and filled form fields write directly into portable PDF files that open cleanly in Acrobat, Edge, Preview, and Chrome.
- **Single-Instance Windows Integration**: Opening PDFs from File Explorer hands them off to the running Vela PDF window as new tabs over authenticated loopback IPC.

<p align="center">
  <img src="./docs/images/dashboard-showcase.png" alt="Vela PDF Home Dashboard in Lagoon Dark theme" width="880" />
</p>

---

## Features

### Reading, Navigation & Split View
- **Distraction-Free Pro Reader (`F` / `F11`)**: Chrome melts away for focused reading, paired with **Original**, **Sepia**, and **Dark** page surfaces.
- **True Side-by-Side Split View**: Open two different PDFs side by side with independent zoom, quick pane swap, optional synchronized scrolling, and per-pane `Single` &rarr; `Continuous` (`Ctrl+3`) scrolling.
- **Drag-to-Reorder Tabs & Bookmarks**: Rearrange open documents directly in the tab strip, drop page bookmarks (`B`) with instant jump navigation, and browse via decoupled virtualized scrolling across 300+ page documents.
- **Links, History & AES-256 Unlock**: Clickable internal and validated external hyperlinks, per-document Back/Forward history (`Alt+Left` / `Alt+Right`), and inline in-memory unlock for AES-256 encrypted PDFs (passwords are never logged or saved to SQLite).

<p align="center">
  <img src="./docs/images/reader-showcase.png" alt="Vela PDF Reader with Pages thumbnail sidebar and floating controls" width="880" />
</p>

### Library & Selection Mode
- **Smart Folders & Favorites**: Organize PDFs into smart Folders, filter by Favorites or folder chips, sort by last opened, title, or true byte size, and run instant offline global search (`Ctrl + K`).
- **Selection Mode & Floating Action Dock**: Click a card's selection circle to enter Selection Mode (`Shift + Click` for ranges, `Ctrl + A` for all visible docs), then batch Favorite/Unfavorite, Move, Create Folder from Selection, or Delete from the elevated bottom dock (`Esc` clears cleanly).

<p align="center">
  <img src="./docs/images/library-showcase.png" alt="Vela PDF Library Grid with Selection Mode action dock" width="880" />
</p>

### Vector Annotations & Print Preview
- **Vector Highlights, Notes, Ink & Shapes**: Multiply-blended chisel highlights, smoothed Bézier ink, shapes, and draggable sticky notes with undo/redo and a vector eraser.
- **Interactive AcroForms & Page Organizer**: Fill text, multiline, checkbox, radio, combo, and list fields with save/flatten copy options. Reorder, rotate, delete, insert, merge, extract, or split pages visually without overwriting the source PDF.
- **Dedicated Print Engine**: Live sheet preview with page ranges (`1-5, 8, 11-13`), orientation options, and composited annotations sent straight to the Windows print spooler.

<p align="center">
  <img src="./docs/images/annotations-showcase.png" alt="Vela PDF Annotation tools with highlight, ink, and sticky note" width="430" />
  &nbsp;&nbsp;
  <img src="./docs/images/print-showcase.png" alt="Vela PDF Print Preview modal" width="430" />
</p>

### Hybrid Local OCR
- Combines native **Windows.Media.Ocr** with bundled **Tesseract 5 (Leptonica)** so scanned PDFs and image-only slides become selectable and searchable offline via instant `Ctrl + K` global search.

### Editorial Themes & Reading Surfaces
Four color themes paired with **Dark**, **True AMOLED**, and **Light** modes — plus **Original**, **Sepia**, and **Dark Page** PDF paper surfaces:
- **Lagoon** *(default)* — Dark `#08141A` / `#34A39C`, Light `#EBF2F1` / `#0E6A6C`
- **Mirage** — Dark `#15100B` / `#D9963F`, Light `#F6EFE4` / `#9C4F0E`
- **Twilight** — Dark `#0F0D1A` / `#8E86D8`, Light `#F0EEF6` / `#4F44A0`
- **Garnet** — Dark `#160B0E` / `#D8697F`, Light `#F8EEF0` / `#93203B`

<p align="center">
  <img src="./docs/images/themes-light.png" alt="Vela PDF Lagoon Light theme on Home Dashboard" width="880" />
</p>

---

## Quick Install

Download the **v1.0.0** installer for Windows 10/11 (64-bit) — or visit the [Vela PDF website](https://rayyyzer.github.io/vela-pdf/):

* **[Download Setup (.exe)](https://github.com/rayyyzer/vela-pdf/releases/latest/download/VelaPDF_1.0.0_x64-setup.exe)** — Standalone NSIS installer (22.1 MB)
* **[Download Enterprise (.msi)](https://github.com/rayyyzer/vela-pdf/releases/latest/download/VelaPDF_1.0.0_x64_en-US.msi)** — WiX Windows Installer package (29.7 MB)

Verify downloads against `SHA256SUMS.txt` attached to the [GitHub Release](https://github.com/rayyyzer/vela-pdf/releases/latest).

> **Windows SmartScreen notice**:  
> Vela PDF v1.0.0 is currently unsigned until code signing lands. On first launch, Windows may display *"Windows protected your PC"* — click **More info → Run anyway** to proceed. You can verify installer integrity against `SHA256SUMS.txt`, and review the [Code signing policy](#code-signing-policy) below.

---

## Shortcuts

| Key | Action |
|---|---|
| <kbd>Ctrl</kbd> + <kbd>O</kbd> | Open local PDF file |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | Global Library Search (from Home / Library / Folders) |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | Search inside current document |
| <kbd>Ctrl</kbd> + <kbd>P</kbd> | Open print preview |
| <kbd>Ctrl</kbd> + <kbd>W</kbd> | Close active tab |
| <kbd>V</kbd> / <kbd>H</kbd> / <kbd>D</kbd> / <kbd>N</kbd> / <kbd>E</kbd> | Select / Highlighter / Pen / Sticky Note / Eraser |
| <kbd>B</kbd> | Toggle bookmark on current page |
| <kbd>P</kbd> | Toggle Pages & Bookmarks sidebar |
| <kbd>F</kbd> | Toggle Pro Reader (distraction-free mode) |
| <kbd>\</kbd> | Manual hide / show chrome in Pro Reader mode |
| <kbd>F11</kbd> | Toggle window fullscreen |
| <kbd>Alt</kbd> + <kbd>←</kbd> / <kbd>→</kbd> | Navigate back / forward through link & outline history |
| <kbd>Ctrl</kbd> + <kbd>1</kbd>–<kbd>4</kbd> | Switch layout (Single, Two-Page, Continuous, Two-Page Continuous) |
| <kbd>Ctrl</kbd> + <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Zoom in / Zoom out / Fit page |
| <kbd>Ctrl</kbd> + <kbd>A</kbd> | Select all visible documents in Library |
| <kbd>Shift</kbd> + Click | Range-select documents in Selection Mode |
| <kbd>Esc</kbd> | Close active dialog/menu or exit Selection Mode |
| Trackpad / Touchscreen Pinch | Focal pinch-to-zoom |

---

## Architecture

```
vela-pdf/
├── docs/                          # GitHub Pages landing site, offline fonts & v1.0 screenshots
├── src/                           # Frontend (React 19, TypeScript, Tailwind CSS v4)
│   ├── components/VelaLogo.tsx    # Live theme-reactive folded-page emblem
│   ├── components/library/        # Home, Library, Search, Folders, FolderDialog
│   ├── components/reader/         # PdfReader, ContinuousView, PageCard, SvgAnnotationLayer,
│   │                              # FormFieldLayer, LinkOverlayLayer, PageOrganizerModal,
│   │                              # PrintPreview, InspectorDrawer, ReaderToolbar
│   ├── components/settings/       # Themes, surface, accessibility & shortcuts settings
│   ├── hooks/reader/              # Search, zoom, annotations, shortcuts hooks
│   ├── services/pdf/              # NativePdfEngine IPC bridge, LRU cache, geometry, export
│   ├── services/db/               # Local SQLite persistence & debounced reader-state sync
│   └── stores/                    # Zustand app & annotation stores
│
└── src-tauri/                     # Native Backend (Rust, Tauri v2)
    ├── src/pdf/                   # Modular PDFium engine (render, text, search, links)
    ├── src/ocr/                   # Hybrid WinRT OCR + Tesseract 5 / Leptonica pipeline
    ├── src/forms.rs               # AcroForm inspection, value fill & flattening
    ├── src/inspect.rs             # Embedded markup & signature metadata inspection
    ├── src/organize.rs            # Atomic reorder, rotate, split, merge & extract
    ├── src/export.rs              # Vector annotation serialization into PDF output
    ├── src/single_instance.rs     # Authenticated loopback IPC for Explorer tab handoff
    ├── src/window_state.rs        # Multi-monitor mixed-DPI window geometry persistence
    ├── src/win_assoc.rs           # Windows Shell file associations & AUMID registration
    └── bin/                       # Bundled runtime binaries (PDFium, Tesseract, MinGW DLLs)
```

---

## Building from Source

### Prerequisites
1. [Node.js](https://nodejs.org/) (v20+) & [pnpm](https://pnpm.io/) (`corepack enable pnpm`)
2. [Rust](https://rustup.rs/) (stable toolchain)
3. Windows 10/11 x64

### Steps
```powershell
git clone https://github.com/rayyyzer/vela-pdf.git
cd vela-pdf

pnpm install
pnpm tauri dev          # Development mode with hot reload

pnpm typecheck          # TypeScript check
pnpm test:rs            # Rust unit tests
pnpm test:selection     # Text selection checks
pnpm test:zoom          # Zoom geometry checks

pnpm tauri build        # Production installers
```

Installers are written to `src-tauri/target/release/bundle/nsis/` and `src-tauri/target/release/bundle/msi/`.

---

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) *(onboarding application pending; current `v1.0.0` binaries are unsigned — verify against `SHA256SUMS.txt`)*.

- **Authors (Committers):** A R Muhammad Rayhan ([@rayyyzer](https://github.com/rayyyzer))
- **Reviewers:** A R Muhammad Rayhan ([@rayyyzer](https://github.com/rayyyzer)) — reviews all pull requests from non-committers before merge.
- **Approvers:** A R Muhammad Rayhan ([@rayyyzer](https://github.com/rayyyzer)) — manual approval is required for every release signing request.
- **Build & Artifact Scope:** Official installers are built exclusively from this public repository via GitHub Actions (`.github/workflows/build.yml`). Bundled open-source runtimes (PDFium, Tesseract OCR, Leptonica, and MinGW libraries) are listed in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).
- **Privacy policy:** This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

---

## Licenses & Third-Party Notices

Vela PDF is released under the [MIT License](./LICENSE). Bundled third-party libraries (PDFium, Tesseract OCR, Leptonica, MinGW runtime, and image codecs) are documented in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) and [`src-tauri/bin/LICENSES/MANIFEST.md`](./src-tauri/bin/LICENSES/MANIFEST.md). Canonical license texts ship inside every release package.
