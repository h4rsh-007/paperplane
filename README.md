# Paperplane — PDF & Image Workspace

A privacy-first React, TypeScript, and Vite workspace for editing PDFs, images, and browser-supported file conversions. Standard operations run locally inside your browser with no file uploads.

## Project status

Paperplane is a work in progress. More improvements are planned, and some advanced PDF and document-conversion features are not available yet. The public repository is shared so people can see the project as it develops; the list below describes possible future work, not features that are already implemented.

### Planned improvements

- Improve reliability and clearer error messages for unusual or very large files.
- Expand PDF editing and annotation workflows, including more page-level controls.
- Add broader document conversion support where it can run reliably in the browser.
- Improve accessibility, keyboard navigation, and small-screen layouts across every tool.
- Expand automated coverage for edge cases, browser compatibility, and download outputs.
- Add clearer documentation for current limitations and supported file formats.

## Run locally

```bash
npm install
npm run dev
```

On Windows PowerShell, use `npm.cmd run dev` if execution policy blocks `npm.ps1`.

## Features

- **Unified workspace**: Upload PDFs, images, text, HTML, and Markdown via picker or drag-and-drop. Switch between files, preview text/Markdown documents inline, add more files, or remove files with synced tool state.
- **Image studio**: Resize by pixels or percentage (with optional aspect-ratio lock), crop by edge percentages, rotate 90°, flip horizontally or vertically, convert between JPG/PNG/WebP, and tune compression quality with live preview, before/after toggle, output dimensions, size delta, reset, and download.
- **PDF desk**: View pages locally, reorder via drag-and-drop or move buttons, rotate/delete pages, split by page ranges, merge multiple workspace PDFs, resize pages (A4, Letter, Legal, or custom points), draw freehand, highlight regions, add footer text, watermarks, page numbers, and image/signature stamps.
- **Local conversions & ZIP**: Convert images, text, HTML, and Markdown to PDF; extract selectable PDF text; render PDF pages to PNG; batch compress images to JPG/WebP; bundle batch outputs into a ZIP archive.
- **Light & dark themes**: Warm parchment light theme (default) and deep evergreen dark theme with persisted preference and accessible contrast.
- **Focused tools**: The interface only offers features that are ready to use in the browser. Unsupported file types and unfinished operations are not listed as active tools.
- **Private by design**: Files are processed in the browser and never uploaded. Temporary workspace access ends when the tab is closed or refreshed. The app does not store source files in a server account.
- **No AI/OCR**: AI features, OCR, API key dialogs, and external provider requests have been deliberately removed.

## Stylesheet architecture

Legacy overlapping stylesheets have been consolidated into five layered files imported in `src/main.tsx`:

- `src/styles/tokens.css` — Single source of truth for light/dark tokens, typography, radii, shadows, motion, and reduced-motion rules.
- `src/styles/app.css` — App shell, navigation, search popover, dropzone, notices, file strip, document preview, and footer.
- `src/styles/image-editor.css` — Image studio controls, preview toolbar, and live canvas.
- `src/styles/pdf-editor.css` — PDF toolbar, options grid, page rail, preview stage, and aligned markup overlay.
- `src/styles/converter.css` — Conversion cards, format picker, quality slider, and output summary.

## Build & end-to-end tests

```bash
npm run build
npm run test:e2e
```

The Playwright suite verifies:

- Image and PDF upload, preview, switching, and file removal.
- PDF page deletion, split-range export, rotation, highlighting, signature stamp, page size, overlay text, page numbering, and merge.
- Light/dark theme toggling and readable typography.
- Live image resize, crop, rotate, flip, format conversion, quality adjustment, Original/Edited comparison, download, and reset.
- Batch browser conversions and ZIP downloads (image/Markdown to PDF, JPG compression, PDF to text, PDF to PNGs).
- Removal of AI/OCR and unfinished tools, prominent local-file privacy copy, inline text/Markdown preview, and mobile layout without horizontal overflow.
