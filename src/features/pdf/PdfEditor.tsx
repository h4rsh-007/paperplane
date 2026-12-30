import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, PointerEvent as PointerEventType, RefObject } from 'react'
import { degrees, PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist'
import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  Files,
  Highlighter,
  ImagePlus,
  LockKeyhole,
  Maximize2,
  Minimize2,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Trash2,
  Type,
  WandSparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

export type PdfAsset = { id: string; file: File; url: string; kind: 'pdf' }
type Props = { asset: PdfAsset; otherPdfs: PdfAsset[] }

type EditorMode = 'select' | 'text' | 'pen' | 'highlight'

type Mark =
  | { kind: 'pen'; points: [number, number][] }
  | { kind: 'highlight'; x: number; y: number; width: number; height: number }

type DetectedTextBox = {
  id: string
  str: string
  /** Normalized 0..1 coordinates from top-left of unrotated page */
  x: number
  y: number
  width: number
  height: number
  fontSizeRatio: number
}

type TextEdit = {
  id: string
  original: string
  text: string
  x: number
  y: number
  width: number
  height: number
  fontSizeRatio: number
}

type PlacedImage = {
  id: string
  file: File
  url: string
  name: string
  /** Normalized 0..1 coordinates from top-left of page */
  x: number
  y: number
  width: number
  height: number
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function safeName(fileName: string) {
  return fileName.replace(/\.pdf$/i, '')
}

function sanitizePdfText(value: string) {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
}

async function fileToEmbeddableBytes(file: File): Promise<{ bytes: ArrayBuffer; format: 'png' | 'jpg' }> {
  if (file.type === 'image/png') {
    return { bytes: await file.arrayBuffer(), format: 'png' }
  }
  if (file.type === 'image/jpeg' || file.type === 'image/jpg') {
    return { bytes: await file.arrayBuffer(), format: 'jpg' }
  }
  // Convert WebP, GIF, BMP, SVG, or empty-MIME images safely via canvas to PNG.
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, img.naturalWidth)
    canvas.height = Math.max(1, img.naturalHeight)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not create canvas to prepare image.')
    ctx.drawImage(img, 0, 0)
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('Could not convert image to PNG.'))), 'image/png'),
    )
    return { bytes: await blob.arrayBuffer(), format: 'png' }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function extractTextBoxes(page: PDFPageProxy): Promise<DetectedTextBox[]> {
  const viewport = page.getViewport({ scale: 1 })
  const textContent = await page.getTextContent()
  const boxes: DetectedTextBox[] = []

  textContent.items.forEach((raw, idx) => {
    if (!('str' in raw) || !raw.str || !raw.str.trim()) return
    const tx = pdfjs.Util.transform(viewport.transform, raw.transform)
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(raw.height) || 10
    const xPx = tx[4]
    const baselineYPx = tx[5]
    const topPx = baselineYPx - fontHeight * 0.88
    const widthPx = Math.max(raw.width || fontHeight * raw.str.length * 0.5, 12)
    const heightPx = Math.max(fontHeight * 1.15, 10)

    const x = Math.max(0, Math.min(1, xPx / viewport.width))
    const y = Math.max(0, Math.min(1, topPx / viewport.height))
    const width = Math.max(0.015, Math.min(1 - x, widthPx / viewport.width))
    const height = Math.max(0.012, Math.min(1 - y, heightPx / viewport.height))

    boxes.push({
      id: `t-${idx}-${Math.round(x * 1000)}-${Math.round(y * 1000)}`,
      str: raw.str,
      x,
      y,
      width,
      height,
      fontSizeRatio: fontHeight / viewport.height,
    })
  })

  return boxes
}

function PdfMarkupLayer({
  page,
  canvasRef,
  renderVersion,
  marks,
  mode,
  onMark,
}: {
  page: number
  canvasRef: RefObject<HTMLCanvasElement | null>
  renderVersion: number
  marks: Mark[]
  mode: EditorMode
  onMark: (mark: Mark) => void
}) {
  const hostRef = useRef<HTMLCanvasElement>(null)
  const draftRef = useRef<Mark | null>(null)
  const [draft, setDraft] = useState<Mark | null>(null)
  const drawable = mode === 'pen' || mode === 'highlight'

  useEffect(() => {
    const host = hostRef.current
    const pageCanvas = canvasRef.current
    if (!host || !pageCanvas) return

    const update = () => {
      const width = pageCanvas.clientWidth || parseFloat(pageCanvas.style.width) || 0
      const height = pageCanvas.clientHeight || parseFloat(pageCanvas.style.height) || 0
      if (width <= 0 || height <= 0) return

      const ratio = window.devicePixelRatio || 1
      host.width = Math.max(1, Math.round(width * ratio))
      host.height = Math.max(1, Math.round(height * ratio))
      host.style.width = `${width}px`
      host.style.height = `${height}px`

      const context = host.getContext('2d')
      if (!context) return
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)

      const draw = (mark: Mark) => {
        if (mark.kind === 'highlight') {
          context.fillStyle = 'rgba(244, 211, 79, 0.36)'
          context.strokeStyle = 'rgba(186, 148, 22, 0.85)'
          context.lineWidth = 1
          context.fillRect(mark.x * width, mark.y * height, mark.width * width, mark.height * height)
          context.strokeRect(mark.x * width, mark.y * height, mark.width * width, mark.height * height)
        } else if (mark.points.length) {
          context.strokeStyle = '#326099'
          context.lineWidth = Math.max(2, width * 0.003)
          context.lineCap = 'round'
          context.lineJoin = 'round'
          context.beginPath()
          mark.points.forEach(([x, y], index) => {
            if (index === 0) context.moveTo(x * width, y * height)
            else context.lineTo(x * width, y * height)
          })
          context.stroke()
        }
      }

      marks.forEach(draw)
      if (draft) draw(draft)
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(pageCanvas)
    return () => observer.disconnect()
  }, [page, canvasRef, renderVersion, marks, draft])

  const point = (event: PointerEventType<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return [0, 0]
    return [
      Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    ]
  }

  const pointerDown = (event: PointerEventType<HTMLCanvasElement>) => {
    if (!drawable) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const [x, y] = point(event)
    draftRef.current = mode === 'pen'
      ? { kind: 'pen', points: [[x, y]] }
      : { kind: 'highlight', x, y, width: 0, height: 0 }
    setDraft(draftRef.current)
  }

  const pointerMove = (event: PointerEventType<HTMLCanvasElement>) => {
    if (!draftRef.current) return
    const [x, y] = point(event)
    const current = draftRef.current
    draftRef.current = current.kind === 'pen'
      ? { ...current, points: [...current.points, [x, y]] }
      : {
          kind: 'highlight',
          x: Math.min(current.x, x),
          y: Math.min(current.y, y),
          width: Math.abs(x - current.x),
          height: Math.abs(y - current.y),
        }
    setDraft(draftRef.current)
  }

  const pointerUp = () => {
    if (draftRef.current) onMark(draftRef.current)
    draftRef.current = null
    setDraft(null)
  }

  return (
    <canvas
      ref={hostRef}
      className={`pdf-markup-layer ${drawable ? 'active' : ''}`}
      aria-label={`Annotation layer for page ${page}`}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
    />
  )
}

function PdfPageCanvas({
  bytes,
  pageNumber,
  thumb = false,
  zoom = 1,
  fitMode = 'width',
  containerRef,
  marks,
  mode = 'select',
  onMark,
  textEdits,
  onSaveTextEdit,
  onRemoveTextEdit,
  placedImages,
  onUpdateImage,
  onRemoveImage,
}: {
  bytes: Uint8Array
  pageNumber: number
  thumb?: boolean
  zoom?: number
  fitMode?: 'width' | 'page' | 'manual'
  containerRef?: RefObject<HTMLDivElement | null>
  marks?: Mark[]
  mode?: EditorMode
  onMark?: (mark: Mark) => void
  textEdits?: TextEdit[]
  onSaveTextEdit?: (edit: TextEdit) => void
  onRemoveTextEdit?: (id: string) => void
  placedImages?: PlacedImage[]
  onUpdateImage?: (id: string, patch: Partial<PlacedImage>) => void
  onRemoveImage?: (id: string) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [renderVersion, setRenderVersion] = useState(0)
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [containerDims, setContainerDims] = useState({ width: 920, height: 700 })
  const [detectedBoxes, setDetectedBoxes] = useState<DetectedTextBox[]>([])
  const [activeTextId, setActiveTextId] = useState<string | null>(null)
  const [draftText, setDraftText] = useState('')
  const dragState = useRef<{
    id: string
    kind: 'move' | 'resize'
    startX: number
    startY: number
    origX: number
    origY: number
    origW: number
    origH: number
  } | null>(null)

  useEffect(() => {
    if (thumb || !containerRef?.current) return
    const el = containerRef.current
    const sync = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setContainerDims({ width: el.clientWidth, height: el.clientHeight })
      }
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [thumb, containerRef])

  useEffect(() => {
    let cancelled = false
    let loadingTask: ReturnType<typeof pdfjs.getDocument> | undefined
    let renderTask: ReturnType<PDFPageProxy['render']> | undefined
    setFailed(false)

    const draw = async () => {
      try {
        loadingTask = pdfjs.getDocument({ data: bytes.slice() })
        const document = await loadingTask.promise
        if (cancelled) return
        const page = await document.getPage(pageNumber)
        const canvas = canvasRef.current
        if (!canvas || cancelled) return

        const base = page.getViewport({ scale: 1 })
        let scale: number
        if (thumb) {
          scale = Math.min(130 / base.width, 170 / base.height, 1)
        } else {
          const availW = Math.max(360, containerDims.width - 36)
          const availH = Math.max(460, containerDims.height - 32)
          if (fitMode === 'width') {
            scale = Math.max(0.75, Math.min(availW / base.width, 2.4))
          } else if (fitMode === 'page') {
            scale = Math.max(0.6, Math.min(availW / base.width, availH / base.height, 2.2))
          } else {
            scale = Math.max(0.5, Math.min(3, zoom))
          }
        }

        const viewport = page.getViewport({ scale })
        const ratio = Math.min(window.devicePixelRatio || 1, 2)

        canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`
        if (!thumb) setSize({ width: viewport.width, height: viewport.height })

        const context = canvas.getContext('2d')
        if (!context) return
        context.setTransform(ratio, 0, 0, ratio, 0, 0)
        renderTask = page.render({ canvas, canvasContext: context, viewport })
        await renderTask.promise

        if (!cancelled && !thumb) {
          const boxes = await extractTextBoxes(page)
          if (!cancelled) setDetectedBoxes(boxes)
          setRenderVersion((v) => v + 1)
        }
        if (!cancelled) await loadingTask?.destroy()
      } catch (cause) {
        const isCancelled = cause instanceof Error && cause.name === 'RenderingCancelledException'
        if (!cancelled && !isCancelled) setFailed(true)
      }
    }

    void draw()
    return () => {
      cancelled = true
      renderTask?.cancel()
      void loadingTask?.destroy()
    }
  }, [bytes, pageNumber, thumb, fitMode, zoom, containerDims.width, containerDims.height])

  const startImageDrag = (event: PointerEventType<HTMLElement>, img: PlacedImage, kind: 'move' | 'resize') => {
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragState.current = {
      id: img.id,
      kind,
      startX: event.clientX,
      startY: event.clientY,
      origX: img.x,
      origY: img.y,
      origW: img.width,
      origH: img.height,
    }
  }

  const moveImageDrag = (event: PointerEventType<HTMLElement>) => {
    const d = dragState.current
    const frame = frameRef.current
    if (!d || !frame || !onUpdateImage) return
    const rect = frame.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const dx = (event.clientX - d.startX) / rect.width
    const dy = (event.clientY - d.startY) / rect.height

    if (d.kind === 'move') {
      onUpdateImage(d.id, {
        x: Math.max(0, Math.min(1 - d.origW, d.origX + dx)),
        y: Math.max(0, Math.min(1 - d.origH, d.origY + dy)),
      })
    } else {
      const nextW = Math.max(0.05, Math.min(1 - d.origX, d.origW + dx))
      const ratio = d.origW > 0 ? d.origH / d.origW : 1
      const nextH = Math.max(0.04, Math.min(1 - d.origY, nextW * ratio))
      onUpdateImage(d.id, { width: nextW, height: nextH })
    }
  }

  const endImageDrag = () => {
    dragState.current = null
  }

  const openTextEditor = (box: DetectedTextBox) => {
    const existing = textEdits?.find((e) => e.id === box.id)
    setActiveTextId(box.id)
    setDraftText(existing ? existing.text : box.str)
  }

  const activeBox = detectedBoxes.find((b) => b.id === activeTextId) ?? null

  return (
    <div ref={hostRef} className={`pdf-page-canvas ${thumb ? 'thumbnail' : ''} ${failed ? 'pdf-render-failed' : ''}`}>
      <div
        ref={frameRef}
        className="pdf-page-frame"
        style={!thumb && size.width > 0 ? { width: `${size.width}px`, height: `${size.height}px` } : undefined}
      >
        <canvas ref={canvasRef} />

        {/* Live applied text replacements (visible in all modes) */}
        {!thumb && textEdits?.map((edit) => (
          <button
            key={edit.id}
            type="button"
            className={`pdf-text-replacement ${mode === 'text' ? 'is-editable' : ''}`}
            style={{
              left: `${edit.x * 100}%`,
              top: `${edit.y * 100}%`,
              minWidth: `${edit.width * 100}%`,
              height: `${edit.height * 100}%`,
              fontSize: `${Math.max(8, edit.fontSizeRatio * size.height)}px`,
            }}
            title={mode === 'text' ? 'Click to edit replacement text' : edit.text}
            onClick={() => {
              if (mode === 'text') {
                setActiveTextId(edit.id)
                setDraftText(edit.text)
              }
            }}
          >
            {edit.text}
          </button>
        ))}

        {/* Autodetected native PDF text layer */}
        {!thumb && (mode === 'select' || mode === 'text') && detectedBoxes.length > 0 && (
          <div className={`pdf-text-layer ${mode === 'text' ? 'is-autodetect' : ''}`} aria-label="Detected PDF text">
            {detectedBoxes.map((box) => {
              const hasEdit = textEdits?.some((e) => e.id === box.id)
              if (mode === 'text') {
                return (
                  <button
                    key={box.id}
                    type="button"
                    className={`pdf-detected-box ${hasEdit ? 'has-edit' : ''} ${activeTextId === box.id ? 'is-selected' : ''}`}
                    style={{
                      left: `${box.x * 100}%`,
                      top: `${box.y * 100}%`,
                      width: `${box.width * 100}%`,
                      height: `${box.height * 100}%`,
                    }}
                    title={`Edit: ${box.str}`}
                    onClick={() => openTextEditor(box)}
                  />
                )
              }
              return (
                <span
                  key={box.id}
                  className="pdf-selectable-span"
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    fontSize: `${Math.max(7, box.fontSizeRatio * size.height)}px`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                >
                  {box.str}
                </span>
              )
            })}
          </div>
        )}

        {/* Inline editor popover for clicked detected text */}
        {!thumb && mode === 'text' && activeBox && (
          <div
            className="pdf-text-popover"
            style={{
              left: `${Math.min(68, Math.max(2, activeBox.x * 100))}%`,
              top: `${Math.min(82, activeBox.y * 100 + activeBox.height * 100 + 1)}%`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pdf-text-popover-head">
              <span>Detected text</span>
              <button type="button" aria-label="Close text editor" onClick={() => setActiveTextId(null)}>
                <X size={13} />
              </button>
            </div>
            <input
              aria-label="Edit detected text"
              value={draftText}
              autoFocus
              onChange={(e) => setDraftText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && onSaveTextEdit) {
                  onSaveTextEdit({
                    id: activeBox.id,
                    original: activeBox.str,
                    text: draftText,
                    x: activeBox.x,
                    y: activeBox.y,
                    width: activeBox.width,
                    height: activeBox.height,
                    fontSizeRatio: activeBox.fontSizeRatio,
                  })
                  setActiveTextId(null)
                } else if (e.key === 'Escape') {
                  setActiveTextId(null)
                }
              }}
            />
            <div className="pdf-text-popover-actions">
              <button
                type="button"
                className="popover-copy"
                onClick={() => { void navigator.clipboard?.writeText(draftText) }}
              >
                Copy
              </button>
              {textEdits?.some((e) => e.id === activeBox.id) && onRemoveTextEdit && (
                <button
                  type="button"
                  className="popover-remove"
                  onClick={() => {
                    onRemoveTextEdit(activeBox.id)
                    setActiveTextId(null)
                  }}
                >
                  Revert
                </button>
              )}
              <button
                type="button"
                className="popover-apply"
                onClick={() => {
                  onSaveTextEdit?.({
                    id: activeBox.id,
                    original: activeBox.str,
                    text: draftText,
                    x: activeBox.x,
                    y: activeBox.y,
                    width: activeBox.width,
                    height: activeBox.height,
                    fontSizeRatio: activeBox.fontSizeRatio,
                  })
                  setActiveTextId(null)
                }}
              >
                Apply
              </button>
            </div>
          </div>
        )}

        {/* Draggable & resizable placed images / signatures */}
        {!thumb && placedImages?.map((img) => (
          <div
            key={img.id}
            className="pdf-placed-image"
            style={{
              left: `${img.x * 100}%`,
              top: `${img.y * 100}%`,
              width: `${img.width * 100}%`,
              height: `${img.height * 100}%`,
            }}
            onPointerDown={(e) => startImageDrag(e, img, 'move')}
            onPointerMove={moveImageDrag}
            onPointerUp={endImageDrag}
            onPointerCancel={endImageDrag}
          >
            <img src={img.url} alt={img.name} draggable={false} />
            <button
              type="button"
              className="pdf-image-remove"
              aria-label={`Remove ${img.name}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onRemoveImage?.(img.id)
              }}
            >
              <X size={12} />
            </button>
            <span
              className="pdf-image-resize"
              role="presentation"
              title="Drag to resize"
              onPointerDown={(e) => startImageDrag(e, img, 'resize')}
              onPointerMove={moveImageDrag}
              onPointerUp={endImageDrag}
              onPointerCancel={endImageDrag}
            />
          </div>
        ))}

        {/* Freehand / highlight markup canvas */}
        {!thumb && onMark && (
          <PdfMarkupLayer
            page={pageNumber}
            canvasRef={canvasRef}
            renderVersion={renderVersion}
            marks={marks ?? []}
            mode={mode}
            onMark={onMark}
          />
        )}
      </div>
      <span>Page {pageNumber}</span>
    </div>
  )
}

export default function PdfEditor({ asset, otherPdfs }: Props) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null)
  const [pages, setPages] = useState<number[]>([])
  const [rotations, setRotations] = useState<Record<number, number>>({})
  const [selected, setSelected] = useState(0)
  const [range, setRange] = useState('1')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [overlayText, setOverlayText] = useState('')
  const [pageNumbers, setPageNumbers] = useState(false)
  const [mode, setMode] = useState<EditorMode>('select')
  const [marks, setMarks] = useState<Record<number, Mark[]>>({})
  const [textEdits, setTextEdits] = useState<Record<number, TextEdit[]>>({})
  const [placedImages, setPlacedImages] = useState<Record<number, PlacedImage[]>>({})
  const [watermark, setWatermark] = useState('')
  const [pageSize, setPageSize] = useState('original')
  const [customWidth, setCustomWidth] = useState(612)
  const [customHeight, setCustomHeight] = useState(792)

  // View & full-screen layout state
  const [fitMode, setFitMode] = useState<'width' | 'page' | 'manual'>('width')
  const [zoom, setZoom] = useState(1.2)
  const [fullscreen, setFullscreen] = useState(false)
  const [showRail, setShowRail] = useState(true)
  const [showOptions, setShowOptions] = useState(false)

  const dragPage = useRef<number | null>(null)
  const canvasHostRef = useRef<HTMLDivElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const placedImagesRef = useRef(placedImages)
  placedImagesRef.current = placedImages

  useEffect(() => () => {
    Object.values(placedImagesRef.current).flat().forEach((img) => URL.revokeObjectURL(img.url))
  }, [])

  useEffect(() => {
    let alive = true
    setBytes(null)
    setPages([])
    setRotations({})
    setSelected(0)
    setNotice('')
    setMarks({})
    setTextEdits({})
    setPlacedImages({})

    void asset.file.arrayBuffer().then((buffer) => {
      if (!alive) return
      const data = new Uint8Array(buffer)
      return PDFDocument.load(data).then((doc) => {
        if (!alive) return
        const count = doc.getPageCount()
        setBytes(data)
        setPages(Array.from({ length: count }, (_, index) => index))
        setRange(count > 1 ? `1-${count}` : '1')
      })
    }).catch(() => {
      if (alive) setNotice('This PDF could not be opened. It may be damaged or password protected.')
    })

    return () => { alive = false }
  }, [asset.id, asset.file])

  const handleInsertImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || currentSourceIndex === undefined) return

    const url = URL.createObjectURL(file)
    try {
      const probe = new Image()
      probe.src = url
      await probe.decode()
      const aspect = probe.naturalHeight / Math.max(1, probe.naturalWidth)
      const w = 0.24
      const h = Math.max(0.06, Math.min(0.45, w * aspect * 0.78))
      const entry: PlacedImage = {
        id: crypto.randomUUID(),
        file,
        url,
        name: file.name,
        x: 0.62,
        y: 0.72,
        width: w,
        height: h,
      }
      setPlacedImages((current) => ({
        ...current,
        [currentSourceIndex]: [...(current[currentSourceIndex] ?? []), entry],
      }))
      setMode('select')
      setNotice(`Added "${file.name}" to page ${selected + 1}. Drag to move or pull the bottom-right corner to resize.`)
    } catch {
      URL.revokeObjectURL(url)
      setNotice('Could not read that image. Try a PNG, JPG, or WebP file.')
    }
  }

  const updateImage = useCallback((sourcePage: number, id: string, patch: Partial<PlacedImage>) => {
    setPlacedImages((current) => ({
      ...current,
      [sourcePage]: (current[sourcePage] ?? []).map((img) => (img.id === id ? { ...img, ...patch } : img)),
    }))
  }, [])

  const removeImage = useCallback((sourcePage: number, id: string) => {
    setPlacedImages((current) => {
      const target = (current[sourcePage] ?? []).find((img) => img.id === id)
      if (target) URL.revokeObjectURL(target.url)
      return {
        ...current,
        [sourcePage]: (current[sourcePage] ?? []).filter((img) => img.id !== id),
      }
    })
  }, [])

  const createEdited = async (selectedPages = pages) => {
    if (!bytes || !selectedPages.length) throw new Error('Keep at least one page to export.')
    const source = await PDFDocument.load(bytes)
    const output = await PDFDocument.create()
    const font = await output.embedFont(StandardFonts.Helvetica)
    const boldFont = await output.embedFont(StandardFonts.HelveticaBold)

    const copied = await output.copyPages(source, selectedPages)
    const cleanOverlay = sanitizePdfText(overlayText.trim())
    const cleanWatermark = sanitizePdfText(watermark.trim())

    for (let position = 0; position < copied.length; position += 1) {
      const page = output.addPage(copied[position])
      const originalIndex = selectedPages[position]
      const turn = rotations[originalIndex] ?? 0
      if (turn) page.setRotation(degrees((page.getRotation().angle + turn) % 360))
      if (pageSize !== 'original') {
        const safeW = Math.max(72, Number.isFinite(customWidth) ? customWidth : 612)
        const safeH = Math.max(72, Number.isFinite(customHeight) ? customHeight : 792)
        const dims = pageSize === 'a4'
          ? [595.28, 841.89]
          : pageSize === 'letter'
            ? [612, 792]
            : pageSize === 'legal'
              ? [612, 1008]
              : [safeW, safeH]
        page.setSize(dims[0], dims[1])
      }

      const pW = page.getWidth()
      const pH = page.getHeight()

      // Apply autodetected text replacements (white-out original box + draw replacement).
      for (const edit of textEdits[originalIndex] ?? []) {
        const ex = edit.x * pW
        const ey = (1 - edit.y - edit.height) * pH
        const ew = edit.width * pW
        const eh = edit.height * pH
        page.drawRectangle({ x: ex - 1, y: ey - 1, width: ew + 2, height: eh + 2, color: rgb(1, 1, 1) })
        const replacement = sanitizePdfText(edit.text)
        if (replacement) {
          const fs = Math.max(7, edit.fontSizeRatio * pH)
          page.drawText(replacement, { x: ex, y: ey + eh * 0.22, size: fs, font, color: rgb(0.08, 0.1, 0.09) })
        }
      }

      if (cleanOverlay) {
        page.drawText(cleanOverlay, {
          x: 40,
          y: 40,
          size: 16,
          font,
          color: rgb(0.14, 0.18, 0.16),
          maxWidth: Math.max(100, pW - 80),
        })
      }
      if (cleanWatermark) {
        const fontSize = Math.max(24, Math.min(48, pW / 12))
        page.drawText(cleanWatermark, {
          x: pW / 2 - cleanWatermark.length * fontSize * 0.16,
          y: pH / 2,
          size: fontSize,
          font: boldFont,
          color: rgb(0.58, 0.62, 0.6),
          opacity: 0.28,
          rotate: degrees(-32),
        })
      }
      if (pageNumbers) {
        page.drawText(`${position + 1}`, {
          x: pW - 44,
          y: 20,
          size: 10,
          font,
          color: rgb(0.32, 0.36, 0.34),
        })
      }
      for (const mark of marks[originalIndex] ?? []) {
        if (mark.kind === 'highlight') {
          page.drawRectangle({
            x: mark.x * pW,
            y: (1 - mark.y - mark.height) * pH,
            width: mark.width * pW,
            height: mark.height * pH,
            color: rgb(1, 0.86, 0.15),
            opacity: 0.28,
          })
        } else {
          mark.points.slice(1).forEach((point, index) => {
            const previous = mark.points[index]
            page.drawLine({
              start: { x: previous[0] * pW, y: (1 - previous[1]) * pH },
              end: { x: point[0] * pW, y: (1 - point[1]) * pH },
              thickness: 2,
              color: rgb(0.18, 0.38, 0.68),
            })
          })
        }
      }

      // Embed all placed images / signatures at their exact dragged positions and sizes.
      for (const img of placedImages[originalIndex] ?? []) {
        const prepared = await fileToEmbeddableBytes(img.file)
        const embedded = prepared.format === 'png'
          ? await output.embedPng(prepared.bytes)
          : await output.embedJpg(prepared.bytes)
        page.drawImage(embedded, {
          x: img.x * pW,
          y: (1 - img.y - img.height) * pH,
          width: img.width * pW,
          height: img.height * pH,
        })
      }
    }

    return await output.save({ useObjectStreams: true })
  }

  const exportEdited = async () => {
    setBusy(true)
    setNotice('')
    try {
      const result = await createEdited()
      saveBlob(new Blob([new Uint8Array(result)], { type: 'application/pdf' }), `${safeName(asset.file.name)}-edited.pdf`)
      setNotice(`Downloaded ${pages.length} organized page${pages.length === 1 ? '' : 's'}.`)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Could not export this PDF.')
    } finally {
      setBusy(false)
    }
  }

  const split = async () => {
    if (!bytes) return
    const selectedSourceIndices: number[] = []
    for (const segment of range.split(',')) {
      const match = segment.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/)
      if (!match) {
        setNotice('Enter pages as a range such as 2-5, or a list such as 1,3,6.')
        return
      }
      const start = Number(match[1])
      const end = Number(match[2] ?? match[1])
      if (start < 1 || end > pages.length || start > end) {
        setNotice(`Page ranges must be between 1 and ${pages.length}.`)
        return
      }
      for (let pos = start; pos <= end; pos += 1) {
        const sourceIndex = pages[pos - 1]
        if (sourceIndex !== undefined && !selectedSourceIndices.includes(sourceIndex)) {
          selectedSourceIndices.push(sourceIndex)
        }
      }
    }
    setBusy(true)
    try {
      const result = await createEdited(selectedSourceIndices)
      saveBlob(
        new Blob([new Uint8Array(result)], { type: 'application/pdf' }),
        `${safeName(asset.file.name)}-pages-${range.replace(/[^0-9,]+/g, '-')}.pdf`,
      )
      setNotice(`Exported ${selectedSourceIndices.length} page${selectedSourceIndices.length === 1 ? '' : 's'}.`)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Could not split this PDF.')
    } finally {
      setBusy(false)
    }
  }

  const merge = async () => {
    if (!otherPdfs.length) {
      setNotice('Add another PDF to this workspace before merging.')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const output = await PDFDocument.create()
      for (const file of [asset, ...otherPdfs]) {
        const source = await PDFDocument.load(await file.file.arrayBuffer())
        const copied = await output.copyPages(source, source.getPageIndices())
        copied.forEach((page) => output.addPage(page))
      }
      const result = await output.save({ useObjectStreams: true })
      saveBlob(new Blob([new Uint8Array(result)], { type: 'application/pdf' }), `${safeName(asset.file.name)}-merged.pdf`)
      setNotice(`Merged ${otherPdfs.length + 1} PDFs.`)
    } catch {
      setNotice('One of the PDFs could not be merged. It may be damaged or password protected.')
    } finally {
      setBusy(false)
    }
  }

  const rotate = (direction: number) => {
    const sourceIndex = pages[selected]
    if (sourceIndex === undefined) return
    setRotations((current) => ({
      ...current,
      [sourceIndex]: ((current[sourceIndex] ?? 0) + direction + 360) % 360,
    }))
  }

  const removePage = () => {
    if (pages.length <= 1) {
      setNotice('A PDF needs at least one page.')
      return
    }
    const nextPageCount = pages.length - 1
    setPages((current) => current.filter((_, index) => index !== selected))
    setSelected((index) => Math.max(0, Math.min(index, nextPageCount - 1)))
    setRange(nextPageCount > 1 ? `1-${nextPageCount}` : '1')
    setNotice('Page removed from the output. Download the edited PDF to save your change.')
  }

  const moveSelected = (offset: number) => {
    const target = selected + offset
    if (target < 0 || target >= pages.length) return
    setPages((current) => {
      const next = [...current]
      const [moving] = next.splice(selected, 1)
      next.splice(target, 0, moving)
      return next
    })
    setSelected(target)
  }

  const reorder = (target: number) => {
    const source = dragPage.current
    if (source === null || source === target) return
    setPages((current) => {
      const next = [...current]
      const [moving] = next.splice(source, 1)
      next.splice(target, 0, moving)
      return next
    })
    setSelected(target)
    dragPage.current = null
  }

  const onPageDrop = (event: DragEvent<HTMLButtonElement>, target: number) => {
    event.preventDefault()
    reorder(target)
  }

  const stepZoom = (delta: number) => {
    setFitMode('manual')
    setZoom((z) => Math.max(0.5, Math.min(3, Math.round((z + delta) * 10) / 10)))
  }

  const currentSourceIndex = pages[selected]
  const currentMarksCount = currentSourceIndex !== undefined ? (marks[currentSourceIndex]?.length ?? 0) : 0
  const currentTextEditsCount = currentSourceIndex !== undefined ? (textEdits[currentSourceIndex]?.length ?? 0) : 0
  const currentImagesCount = currentSourceIndex !== undefined ? (placedImages[currentSourceIndex]?.length ?? 0) : 0

  return (
    <div className={`pdf-editor ${fullscreen ? 'is-fullscreen' : ''}`}>
      <div className="pdf-editor-toolbar">
        <div className="pdf-tool-cluster">
          <button
            type="button"
            aria-label={showRail ? 'Hide pages sidebar' : 'Show pages sidebar'}
            title={showRail ? 'Hide pages' : 'Show pages'}
            onClick={() => setShowRail((v) => !v)}
          >
            {showRail ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          </button>

          <button
            type="button"
            className={mode === 'select' ? 'markup-selected' : ''}
            aria-pressed={mode === 'select'}
            title="Select & copy PDF text"
            onClick={() => setMode('select')}
          >
            <MousePointer2 size={15} />
            <span>Select</span>
          </button>
          <button
            type="button"
            className={mode === 'text' ? 'markup-selected' : ''}
            aria-pressed={mode === 'text'}
            title="Autodetect and edit PDF text"
            onClick={() => setMode((m) => (m === 'text' ? 'select' : 'text'))}
          >
            <Type size={15} />
            <span>Edit text</span>
          </button>
          <button
            type="button"
            className={mode === 'pen' ? 'markup-selected' : ''}
            aria-pressed={mode === 'pen'}
            onClick={() => setMode((m) => (m === 'pen' ? 'select' : 'pen'))}
          >
            <Pencil size={15} />
            <span>Draw</span>
          </button>
          <button
            type="button"
            className={mode === 'highlight' ? 'markup-selected' : ''}
            aria-pressed={mode === 'highlight'}
            onClick={() => setMode((m) => (m === 'highlight' ? 'select' : 'highlight'))}
          >
            <Highlighter size={15} />
            <span>Highlight</span>
          </button>

          <button
            type="button"
            disabled={!pages.length}
            onClick={() => imageInputRef.current?.click()}
            title="Insert PNG, JPG, or WebP image onto this page"
          >
            <ImagePlus size={15} />
            <span>Add image{currentImagesCount ? ` (${currentImagesCount})` : ''}</span>
          </button>
          <input
            ref={imageInputRef}
            aria-label="Insert image or signature"
            type="file"
            accept="image/*"
            hidden
            onChange={handleInsertImage}
          />

          <span className="toolbar-divider" aria-hidden="true" />

          <button type="button" disabled={!pages.length} title="Rotate left" aria-label="Rotate left" onClick={() => rotate(-90)}>
            <RotateCcw size={15} />
          </button>
          <button type="button" disabled={!pages.length} title="Rotate right" aria-label="Rotate right" onClick={() => rotate(90)}>
            <RotateCw size={15} />
          </button>
          <button type="button" disabled={!pages.length} title="Delete page" aria-label="Delete" onClick={removePage}>
            <Trash2 size={15} />
          </button>

          {currentMarksCount > 0 && currentSourceIndex !== undefined && (
            <button
              type="button"
              className="clear-marks-btn"
              onClick={() => setMarks((current) => ({ ...current, [currentSourceIndex]: [] }))}
            >
              Clear marks ({currentMarksCount})
            </button>
          )}
        </div>

        <div className="pdf-tool-cluster export-cluster">
          <button
            type="button"
            className={showOptions ? 'markup-selected' : ''}
            aria-expanded={showOptions}
            onClick={() => setShowOptions((v) => !v)}
          >
            <SlidersHorizontal size={15} />
            <span>More tools</span>
          </button>
          <button
            type="button"
            aria-label={fullscreen ? 'Exit full screen' : 'Full screen editor'}
            title={fullscreen ? 'Exit full screen' : 'Full screen editor'}
            onClick={() => setFullscreen((v) => !v)}
          >
            {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button type="button" disabled={busy || !pages.length} className="pdf-export-button" onClick={exportEdited}>
            <ArrowDownToLine size={15} />
            <span>{busy ? 'Working…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      {showOptions && (
        <div className="pdf-edit-options">
          <div className="pdf-option-block">
            <label><Scissors size={14} /> Split pages</label>
            <div>
              <input aria-label="Page range" value={range} onChange={(event) => setRange(event.target.value)} placeholder="1-3, 5" />
              <button type="button" disabled={busy} onClick={split}>Export range</button>
            </div>
          </div>

          <div className="pdf-option-block">
            <label><Files size={14} /> Merge PDFs</label>
            <button type="button" disabled={busy} onClick={merge}>
              <FilePlus2 size={14} />
              <span>Merge workspace PDFs ({otherPdfs.length + 1})</span>
            </button>
          </div>

          <div className="pdf-option-block page-size-option">
            <label>Page size</label>
            <div>
              <select aria-label="PDF page size" value={pageSize} onChange={(event) => setPageSize(event.target.value)}>
                <option value="original">Keep original</option>
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
                <option value="legal">Legal</option>
                <option value="custom">Custom points</option>
              </select>
              {pageSize === 'custom' && (
                <>
                  <input
                    aria-label="Custom page width"
                    type="number"
                    min="72"
                    value={customWidth}
                    onChange={(event) => setCustomWidth(Number(event.target.value))}
                  />
                  <input
                    aria-label="Custom page height"
                    type="number"
                    min="72"
                    value={customHeight}
                    onChange={(event) => setCustomHeight(Number(event.target.value))}
                  />
                </>
              )}
            </div>
          </div>

          <div className="pdf-option-block annotate-option">
            <label><Type size={14} /> Footer note</label>
            <div>
              <input
                aria-label="PDF overlay text"
                value={overlayText}
                onChange={(event) => setOverlayText(event.target.value)}
                placeholder="Footer or note"
              />
              <label className="pdf-check">
                <input type="checkbox" checked={pageNumbers} onChange={(event) => setPageNumbers(event.target.checked)} />
                <span>Number pages</span>
              </label>
            </div>
          </div>

          <div className="pdf-option-block watermark-option">
            <label><WandSparkles size={14} /> Watermark</label>
            <input
              aria-label="Watermark text"
              value={watermark}
              onChange={(event) => setWatermark(event.target.value)}
              placeholder="Optional watermark"
            />
          </div>

          <div className="pdf-option-block">
            <label><Plus size={14} /> Insert image / signature</label>
            <button type="button" disabled={!pages.length} onClick={() => imageInputRef.current?.click()}>
              <ImagePlus size={14} />
              <span>Add PNG, JPG, or WebP</span>
            </button>
          </div>
        </div>
      )}

      {(notice || mode === 'text') && (
        <div className="pdf-notice" role="status">
          <span>
            {notice || `Autodetect text active — click any outlined text box to edit or copy it.${currentTextEditsCount ? ` (${currentTextEditsCount} edited on this page)` : ''}`}
          </span>
          {notice && (
            <button type="button" className="pdf-notice-dismiss" aria-label="Dismiss message" onClick={() => setNotice('')}>
              <X size={13} />
            </button>
          )}
        </div>
      )}

      <div className={`pdf-workspace-layout ${showRail ? '' : 'rail-hidden'}`}>
        {showRail && (
          <aside className="pdf-pages-panel">
            <div className="pdf-pages-title">
              <span>Pages ({pages.length})</span>
              <div className="reorder-buttons">
                <button
                  type="button"
                  aria-label="Move page earlier"
                  title="Move earlier"
                  disabled={selected <= 0}
                  onClick={() => moveSelected(-1)}
                >
                  <ArrowLeft size={13} />
                </button>
                <button
                  type="button"
                  aria-label="Move page later"
                  title="Move later"
                  disabled={selected >= pages.length - 1}
                  onClick={() => moveSelected(1)}
                >
                  <ArrowRight size={13} />
                </button>
              </div>
            </div>

            <div className="pdf-page-list">
              {bytes && pages.map((sourcePage, index) => (
                <button
                  key={`${sourcePage}-${index}`}
                  type="button"
                  draggable
                  className={`pdf-page-tile ${selected === index ? 'selected' : ''}`}
                  onClick={() => setSelected(index)}
                  onDragStart={() => { dragPage.current = index }}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => onPageDrop(event, index)}
                >
                  <div className="pdf-thumb-rot" style={{ transform: `rotate(${rotations[sourcePage] ?? 0}deg)` }}>
                    <PdfPageCanvas bytes={bytes} pageNumber={sourcePage + 1} thumb />
                  </div>
                  <span className="tile-footer">
                    <b>{index + 1}</b>
                    {(rotations[sourcePage] ?? 0) !== 0 && <small>{rotations[sourcePage]}°</small>}
                  </span>
                </button>
              ))}
            </div>
          </aside>
        )}

        <section className="pdf-main-preview">
          <div className="pdf-main-head">
            <div>
              <span>PAGE {selected + 1} OF {pages.length}</span>
              <b>{asset.file.name}</b>
            </div>

            <div className="pdf-zoom-controls">
              <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => stepZoom(-0.2)}>
                <ZoomOut size={15} />
              </button>
              <span className="zoom-readout">
                {fitMode === 'width' ? 'Fit W' : fitMode === 'page' ? 'Fit' : `${Math.round(zoom * 100)}%`}
              </span>
              <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => stepZoom(0.2)}>
                <ZoomIn size={15} />
              </button>
              <button
                type="button"
                className={fitMode === 'width' ? 'is-active' : ''}
                onClick={() => setFitMode('width')}
              >
                Fit width
              </button>
              <button
                type="button"
                className={fitMode === 'page' ? 'is-active' : ''}
                onClick={() => setFitMode('page')}
              >
                Fit page
              </button>
            </div>

            <div className="pdf-stepper">
              <button type="button" aria-label="Previous page" disabled={selected <= 0} onClick={() => setSelected((value) => value - 1)}>
                <ChevronLeft size={16} />
              </button>
              <button type="button" aria-label="Next page" disabled={selected >= pages.length - 1} onClick={() => setSelected((value) => value + 1)}>
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          <div ref={canvasHostRef} className="pdf-large-canvas">
            {bytes && currentSourceIndex !== undefined && (
              <div
                className="pdf-rotation-preview"
                style={{ transform: `rotate(${rotations[currentSourceIndex] ?? 0}deg)` }}
              >
                <PdfPageCanvas
                  bytes={bytes}
                  pageNumber={currentSourceIndex + 1}
                  zoom={zoom}
                  fitMode={fitMode}
                  containerRef={canvasHostRef}
                  marks={marks[currentSourceIndex] ?? []}
                  mode={mode}
                  onMark={(mark) => setMarks((current) => ({
                    ...current,
                    [currentSourceIndex]: [...(current[currentSourceIndex] ?? []), mark],
                  }))}
                  textEdits={textEdits[currentSourceIndex] ?? []}
                  onSaveTextEdit={(edit) => setTextEdits((current) => {
                    const list = current[currentSourceIndex] ?? []
                    const exists = list.some((item) => item.id === edit.id)
                    return {
                      ...current,
                      [currentSourceIndex]: exists
                        ? list.map((item) => (item.id === edit.id ? edit : item))
                        : [...list, edit],
                    }
                  })}
                  onRemoveTextEdit={(id) => setTextEdits((current) => ({
                    ...current,
                    [currentSourceIndex]: (current[currentSourceIndex] ?? []).filter((item) => item.id !== id),
                  }))}
                  placedImages={placedImages[currentSourceIndex] ?? []}
                  onUpdateImage={(id, patch) => updateImage(currentSourceIndex, id, patch)}
                  onRemoveImage={(id) => removeImage(currentSourceIndex, id)}
                />
              </div>
            )}
          </div>

          <div className="pdf-main-footer">
            <LockKeyhole size={13} />
            <span>Paperplane keeps PDF edits on your device. Download a copy when your changes are ready.</span>
          </div>
        </section>
      </div>
    </div>
  )
}
