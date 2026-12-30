import { useEffect, useMemo, useRef, useState } from 'react'
import { PDFDocument } from 'pdf-lib'
import JSZip from 'jszip'
import * as pdfjs from 'pdfjs-dist'
import {
  ArrowDownToLine,
  ArrowRightLeft,
  Check,
  FileImage,
  FileText,
  PackageOpen,
  ShieldCheck,
} from 'lucide-react'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

export type ConvertAsset = { id: string; file: File; url: string; kind: 'pdf' | 'image' | 'document' }
type Target = 'pdf' | 'text' | 'png' | 'jpg' | 'webp'
type OutputEntry = { name: string; blob: Blob }

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'])
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'html', 'htm'])

function extension(file: File) {
  return file.name.split('.').pop()?.toLowerCase() ?? ''
}

function isPdf(file: File) {
  return file.type === 'application/pdf' || extension(file) === 'pdf'
}

function isImage(file: File) {
  return file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(extension(file))
}

function isTextDoc(file: File) {
  return TEXT_EXTENSIONS.has(extension(file))
}

function isCompatible(file: File, target: Target) {
  if (target === 'jpg' || target === 'webp') return isImage(file)
  if (target === 'text' || target === 'png') return isPdf(file)
  if (target === 'pdf') return isImage(file) || isTextDoc(file)
  return false
}

function sanitizePdfText(value: string) {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '')
}

function asPdfText(value: string) {
  const clean = sanitizePdfText(
    value
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  const words = clean.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    if ((line + ' ' + word).trim().length > 86) {
      if (line) lines.push(line)
      line = word
    } else {
      line = `${line} ${word}`.trim()
    }
  }
  if (line) lines.push(line)
  return lines
}

async function imageToPdf(file: File) {
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not read this image.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0)
  bitmap.close()

  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not convert this image.'))), 'image/png'),
  )
  const doc = await PDFDocument.create()
  const embedded = await doc.embedPng(await png.arrayBuffer())
  const scale = Math.min(1, 612 / embedded.width, 792 / embedded.height)
  const page = doc.addPage([embedded.width * scale, embedded.height * scale])
  page.drawImage(embedded, { x: 0, y: 0, width: embedded.width * scale, height: embedded.height * scale })
  return await doc.save({ useObjectStreams: true })
}

async function textToPdf(value: string) {
  const lines = asPdfText(value)
  const doc = await PDFDocument.create()
  const font = await doc.embedFont('Helvetica')
  const chunks = lines.length
    ? Array.from({ length: Math.ceil(lines.length / 48) }, (_, index) => lines.slice(index * 48, (index + 1) * 48))
    : [['(No readable text)']]
  chunks.forEach((chunk) => {
    const page = doc.addPage([612, 792])
    let y = 744
    chunk.forEach((line) => {
      page.drawText(line, { x: 42, y, size: 11, font, maxWidth: 528 })
      y -= 14
    })
  })
  return await doc.save({ useObjectStreams: true })
}

async function reencodeImage(file: File, type: 'image/jpeg' | 'image/webp', quality: number) {
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error(`Could not read ${file.name}.`)
  if (type === 'image/jpeg') {
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(`Could not export ${file.name}.`))), type, quality),
  )
}

async function pdfToText(file: File) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const doc = await task.promise
  const pages: string[] = []
  for (let index = 1; index <= doc.numPages; index += 1) {
    const page = await doc.getPage(index)
    const content = await page.getTextContent()
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '))
  }
  await task.destroy()
  return pages.join('\n\n')
}

async function pdfToPng(file: File) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const doc = await task.promise
  const outputs: OutputEntry[] = []
  for (let index = 1; index <= doc.numPages; index += 1) {
    const page = await doc.getPage(index)
    const viewport = page.getViewport({ scale: 1.5 })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not render a PDF page.')
    await page.render({ canvas, canvasContext: context, viewport }).promise
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('Could not export a PDF page.'))), 'image/png'),
    )
    outputs.push({ name: `${file.name.replace(/\.pdf$/i, '')}-page-${index}.png`, blob })
  }
  await task.destroy()
  return outputs
}

async function convertFile(file: File, target: Target, quality: number): Promise<OutputEntry[]> {
  const stem = file.name.replace(/\.[^.]+$/, '')
  if ((target === 'jpg' || target === 'webp') && isImage(file)) {
    return [{ name: `${stem}-compressed.${target}`, blob: await reencodeImage(file, target === 'jpg' ? 'image/jpeg' : 'image/webp', quality) }]
  }
  if (target === 'text' && isPdf(file)) {
    return [{ name: `${stem}.txt`, blob: new Blob([await pdfToText(file)], { type: 'text/plain' }) }]
  }
  if (target === 'png' && isPdf(file)) {
    return await pdfToPng(file)
  }
  if (target === 'pdf' && isImage(file)) {
    return [{ name: `${stem}.pdf`, blob: new Blob([new Uint8Array(await imageToPdf(file))], { type: 'application/pdf' }) }]
  }
  if (target === 'pdf' && isTextDoc(file)) {
    return [{ name: `${stem}.pdf`, blob: new Blob([new Uint8Array(await textToPdf(await file.text()))], { type: 'application/pdf' }) }]
  }
  throw new Error(`${file.name} cannot be converted to ${target.toUpperCase()} in the browser.`)
}

async function downloadEntries(entries: OutputEntry[], forceZip = false) {
  if (entries.length === 1 && !forceZip) {
    const entry = entries[0]
    const url = URL.createObjectURL(entry.blob)
    const link = document.createElement('a')
    link.href = url
    link.download = entry.name
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1500)
    return
  }
  const zip = new JSZip()
  entries.forEach((entry) => zip.file(entry.name, entry.blob))
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'paperplane-converted-files.zip'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

const formatOptions: ReadonlyArray<readonly [Target, string, string]> = [
  ['pdf', 'PDF', 'Images, text & Markdown → PDF'],
  ['text', 'Plain text', 'Extract selectable PDF text'],
  ['png', 'PNG images', 'Render each PDF page as PNG'],
  ['jpg', 'Compress to JPG', 'Batch image compression'],
  ['webp', 'Compress to WebP', 'Batch image compression'],
]

export default function ConverterPanel({ files }: { files: ConvertAsset[] }) {
  const [target, setTarget] = useState<Target>('pdf')
  const [quality, setQuality] = useState(72)
  const [selected, setSelected] = useState<string[]>(() => files.map((file) => file.id))
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [outputs, setOutputs] = useState<OutputEntry[]>([])
  const seenIdsRef = useRef<Set<string>>(new Set(files.map((file) => file.id)))

  useEffect(() => {
    const validIds = new Set(files.map((file) => file.id))
    const newIds: string[] = []
    for (const file of files) {
      if (!seenIdsRef.current.has(file.id)) {
        seenIdsRef.current.add(file.id)
        newIds.push(file.id)
      }
    }
    setSelected((current) => [...current.filter((id) => validIds.has(id)), ...newIds])
  }, [files])

  const selectedFiles = useMemo(() => files.filter((file) => selected.includes(file.id)), [files, selected])
  const compatibleCount = useMemo(
    () => selectedFiles.filter((file) => isCompatible(file.file, target)).length,
    [selectedFiles, target],
  )
  const selectTarget = (next: Target) => {
    setTarget(next)
    setOutputs([])
    setNotice('')
  }

  const process = async (download: boolean) => {
    if (!selectedFiles.length) {
      setNotice('Select one or more files first.')
      return
    }
    setBusy(true)
    setNotice('')
    const all: OutputEntry[] = []
    try {
      for (const file of selectedFiles) {
        all.push(...(await convertFile(file.file, target, quality / 100)))
      }
      setOutputs(all)
      if (download) await downloadEntries(all, true)
      setNotice(`${all.length} output file${all.length === 1 ? '' : 's'} ready${all.length > 1 || download ? ' in a ZIP download' : ''}.`)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Conversion failed.')
    } finally {
      setBusy(false)
    }
  }

  const toggle = (id: string) => {
    setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]))
  }

  const allSelected = files.length > 0 && selectedFiles.length === files.length

  return (
    <div className="converter-panel">
      <div className="feature-heading">
        <div>
          <span className="feature-icon convert"><ArrowRightLeft size={18} /></span>
          <div>
            <h2>Convert files</h2>
            <p>Browser conversions run locally on your device. Choose files and an output format.</p>
          </div>
        </div>
        <span className="local-badge"><span /> Local where supported</span>
      </div>

      <div className="conversion-grid">
        <section className="conversion-card source-card">
          <div className="conversion-card-title">
            <b>1. Choose files</b>
            {files.length > 0 && (
              <button type="button" onClick={() => setSelected(allSelected ? [] : files.map((file) => file.id))}>
                {allSelected ? 'Clear all' : 'Select all'}
              </button>
            )}
          </div>
          <div className="convert-file-list">
            {files.length ? (
              files.map((file) => {
                const fits = isCompatible(file.file, target)
                return (
                  <label key={file.id} className={`convert-file-row ${!fits ? 'is-incompatible' : ''}`}>
                    <input type="checkbox" checked={selected.includes(file.id)} onChange={() => toggle(file.id)} />
                    <span className={`asset-chip-icon ${file.kind}`}>
                      {file.kind === 'image' ? <FileImage size={15} /> : <FileText size={15} />}
                    </span>
                    <span className="convert-file-meta">
                      <b>{file.file.name}</b>
                      <small>{file.kind.toUpperCase()} · {(file.file.size / 1024).toFixed(0)} KB{!fits ? ' · Not supported for target' : ''}</small>
                    </span>
                  </label>
                )
              })
            ) : (
              <div className="convert-empty">Add image, PDF, text, HTML, or Markdown files to convert.</div>
            )}
          </div>
        </section>

        <section className="conversion-card format-card">
          <div className="conversion-card-title">
            <b>2. Output format</b>
          </div>
          <div className="format-options">
            {formatOptions.map(([value, name, description]) => (
              <button
                key={value}
                type="button"
                className={`format-option ${target === value ? 'selected' : ''}`}
                aria-pressed={target === value}
                onClick={() => selectTarget(value)}
              >
                <span className="format-option-check">{target === value && <Check size={12} />}</span>
                <span>
                  <b>{name}</b>
                  <small>{description}</small>
                </span>
              </button>
            ))}
          </div>

          {(target === 'jpg' || target === 'webp') && (
            <label className="batch-quality">
              <span>Compression quality <b>{quality}%</b></span>
              <input
                aria-label="Batch compression quality"
                type="range"
                min="25"
                max="95"
                value={quality}
                onChange={(event) => setQuality(Number(event.target.value))}
              />
            </label>
          )}

          <div className="convert-status">
            <ShieldCheck size={15} />
            <span>
              Your files are processed in this browser. Batch results can be downloaded together as a ZIP.
            </span>
          </div>
        </section>
      </div>

      <div className="conversion-actions">
        <div className="conversion-notice" role="status">
          {notice || (
            `${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'} selected (${compatibleCount} compatible) · Originals remain unchanged`
          )}
        </div>
        <div className="conversion-buttons">
          <button type="button" className="convert-run" disabled={busy || !selectedFiles.length} onClick={() => process(false)}>
            {busy ? 'Converting…' : 'Convert selected'}
          </button>
          <button type="button" className="convert-zip" disabled={busy || !selectedFiles.length} onClick={() => process(true)}>
            <PackageOpen size={15} />
            <span>Download all as ZIP</span>
          </button>
        </div>
      </div>

      {outputs.length > 0 && (
        <div className="conversion-output">
          <div>
            <b><Check size={15} /> Conversion complete</b>
            <span>{outputs.map((output) => output.name).join(' · ')}</span>
          </div>
          <button type="button" onClick={() => downloadEntries(outputs)}>
            <ArrowDownToLine size={15} />
            <span>Download again</span>
          </button>
        </div>
      )}
    </div>
  )
}
