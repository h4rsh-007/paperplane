import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Check,
  FlipHorizontal2,
  FlipVertical2,
  RotateCcw,
  RotateCw,
} from 'lucide-react'

export type ImageAsset = { id: string; file: File; url: string; kind: 'image' }
export type ImageResult = { blob: Blob; url: string; name: string; type: string; width: number; height: number }
type Props = {
  asset: ImageAsset
  focusSection?: string
  result?: ImageResult
  onResult: (result: ImageResult) => void
}
type CropEdges = { top: number; right: number; bottom: number; left: number }

const cleanCrop = (): CropEdges => ({ top: 0, right: 0, bottom: 0, left: 0 })

function extensionFor(type: string) {
  return type === 'image/jpeg' ? 'jpg' : type.split('/')[1] || 'png'
}

function outputType(format: string, original: string) {
  const normalized = original || 'image/png'
  if (format === 'original') return normalized === 'image/jpg' ? 'image/jpeg' : normalized
  return format === 'jpg' ? 'image/jpeg' : `image/${format}`
}

function readableSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1048576).toFixed(1)} MB`
}

export default function ImageEditor({ asset, focusSection, result, onResult }: Props) {
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [keepRatio, setKeepRatio] = useState(true)
  const [edges, setEdges] = useState<CropEdges>(cleanCrop)
  const [rotation, setRotation] = useState(0)
  const [flipX, setFlipX] = useState(false)
  const [flipY, setFlipY] = useState(false)
  const [format, setFormat] = useState('original')
  const [quality, setQuality] = useState(82)
  const [mode, setMode] = useState<'pixels' | 'percent'>('pixels')
  const [percent, setPercent] = useState(100)
  const [showOriginal, setShowOriginal] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')
  const onResultRef = useRef(onResult)
  onResultRef.current = onResult

  const effectiveType = useMemo(() => outputType(format, asset.file.type), [format, asset.file.type])
  const isLosslessPng = effectiveType === 'image/png'

  useEffect(() => {
    let alive = true
    const image = new Image()
    image.onload = () => {
      if (!alive) return
      setNatural({ width: image.naturalWidth, height: image.naturalHeight })
      setWidth(image.naturalWidth)
      setHeight(image.naturalHeight)
      setEdges(cleanCrop())
      setRotation(0)
      setFlipX(false)
      setFlipY(false)
      setMode('pixels')
      setPercent(100)
      setFormat('original')
      setQuality(82)
      setShowOriginal(false)
      setError('')
    }
    image.onerror = () => alive && setError('This image could not be decoded by your browser.')
    image.src = asset.url
    return () => {
      alive = false
      image.onload = null
      image.onerror = null
    }
  }, [asset.id, asset.url])

  useEffect(() => {
    if (!natural.width || !natural.height) return
    const pristine = (
      (mode === 'pixels' && width === natural.width && height === natural.height)
      || (mode === 'percent' && percent === 100)
    )
      && edges.top === 0
      && edges.right === 0
      && edges.bottom === 0
      && edges.left === 0
      && rotation === 0
      && !flipX
      && !flipY
      && format === 'original'
      && quality === 82

    if (pristine) {
      setProcessing(false)
      onResultRef.current({
        blob: asset.file,
        url: asset.url,
        name: asset.file.name,
        type: asset.file.type || 'image/png',
        width: natural.width,
        height: natural.height,
      })
      return
    }

    let cancelled = false
    setProcessing(true)
    const timer = window.setTimeout(async () => {
      try {
        const image = new Image()
        image.src = asset.url
        await image.decode()
        if (cancelled) return

        const cropX = Math.round((natural.width * edges.left) / 100)
        const cropY = Math.round((natural.height * edges.top) / 100)
        const cropW = Math.max(1, Math.round((natural.width * (100 - edges.left - edges.right)) / 100))
        const cropH = Math.max(1, Math.round((natural.height * (100 - edges.top - edges.bottom)) / 100))
        const scaledW = mode === 'percent' ? Math.max(1, Math.round((cropW * percent) / 100)) : Math.max(1, width)
        const scaledH = mode === 'percent' ? Math.max(1, Math.round((cropH * percent) / 100)) : Math.max(1, height)
        const turned = Math.abs(rotation % 180) === 90

        const canvas = document.createElement('canvas')
        canvas.width = turned ? scaledH : scaledW
        canvas.height = turned ? scaledW : scaledH
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Your browser could not create an image canvas.')

        const targetType = ['image/svg+xml', 'image/gif', 'image/bmp'].includes(effectiveType)
          ? 'image/png'
          : effectiveType

        if (targetType === 'image/jpeg') {
          context.fillStyle = '#ffffff'
          context.fillRect(0, 0, canvas.width, canvas.height)
        }

        context.translate(canvas.width / 2, canvas.height / 2)
        context.rotate((rotation * Math.PI) / 180)
        context.scale(flipX ? -1 : 1, flipY ? -1 : 1)
        context.drawImage(image, cropX, cropY, cropW, cropH, -scaledW / 2, -scaledH / 2, scaledW, scaledH)

        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (value) => (value ? resolve(value) : reject(new Error('Could not export this image format.'))),
            targetType,
            quality / 100,
          ),
        )
        if (cancelled) return

        const next: ImageResult = {
          blob,
          url: URL.createObjectURL(blob),
          name: `${asset.file.name.replace(/\.[^.]+$/, '')}-edited.${extensionFor(targetType)}`,
          type: targetType,
          width: canvas.width,
          height: canvas.height,
        }
        setError('')
        setProcessing(false)
        onResultRef.current(next)
      } catch (cause) {
        if (!cancelled) {
          setProcessing(false)
          setError(cause instanceof Error ? cause.message : 'Could not process this image.')
        }
      }
    }, 100)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [asset.id, asset.url, asset.file, natural.width, natural.height, width, height, edges, rotation, flipX, flipY, mode, percent, format, effectiveType, quality])

  const setDimension = (key: 'width' | 'height', value: number) => {
    if (!Number.isFinite(value) || value <= 0) return
    const next = Math.max(1, Math.round(value))
    const croppedWidth = (natural.width * (100 - edges.left - edges.right)) / 100
    const croppedHeight = (natural.height * (100 - edges.top - edges.bottom)) / 100
    if (!keepRatio || !croppedWidth || !croppedHeight) {
      if (key === 'width') setWidth(next)
      else setHeight(next)
    } else if (key === 'width') {
      setWidth(next)
      setHeight(Math.max(1, Math.round((next * croppedHeight) / croppedWidth)))
    } else {
      setHeight(next)
      setWidth(Math.max(1, Math.round((next * croppedWidth) / croppedHeight)))
    }
  }

  const cropChanged = (key: keyof CropEdges, value: number) => {
    const previousCropW = (natural.width * (100 - edges.left - edges.right)) / 100
    const previousCropH = (natural.height * (100 - edges.top - edges.bottom)) / 100
    const scaleX = previousCropW ? width / previousCropW : 1
    const scaleY = previousCropH ? height / previousCropH : 1
    const next = { ...edges, [key]: Math.min(90, Math.max(0, Number.isFinite(value) ? value : 0)) }
    if (next.left + next.right > 90) {
      if (key === 'left') next.right = 90 - next.left
      else next.left = 90 - next.right
    }
    if (next.top + next.bottom > 90) {
      if (key === 'top') next.bottom = 90 - next.top
      else next.top = 90 - next.bottom
    }
    setEdges(next)
    if (natural.width && natural.height) {
      setWidth(Math.max(1, Math.round((natural.width * (100 - next.left - next.right)) / 100 * scaleX)))
      setHeight(Math.max(1, Math.round((natural.height * (100 - next.top - next.bottom)) / 100 * scaleY)))
    }
  }

  const clearCrop = () => {
    const previousCropW = (natural.width * (100 - edges.left - edges.right)) / 100
    const previousCropH = (natural.height * (100 - edges.top - edges.bottom)) / 100
    const scaleX = previousCropW ? width / previousCropW : 1
    const scaleY = previousCropH ? height / previousCropH : 1
    setEdges(cleanCrop())
    if (natural.width && natural.height) {
      setWidth(Math.max(1, Math.round(natural.width * scaleX)))
      setHeight(Math.max(1, Math.round(natural.height * scaleY)))
    }
  }

  const reset = () => {
    setEdges(cleanCrop())
    setRotation(0)
    setFlipX(false)
    setFlipY(false)
    setMode('pixels')
    setPercent(100)
    setFormat('original')
    setQuality(82)
    setKeepRatio(true)
    setWidth(natural.width)
    setHeight(natural.height)
    setShowOriginal(false)
    setError('')
    onResultRef.current({
      blob: asset.file,
      url: asset.url,
      name: asset.file.name,
      type: asset.file.type || 'image/png',
      width: natural.width,
      height: natural.height,
    })
  }

  const download = () => {
    if (!result) return
    const link = document.createElement('a')
    link.href = result.url
    link.download = result.name
    link.click()
  }

  const edgeInput = (label: string, key: keyof CropEdges) => (
    <label className="mini-field">
      <span>{label}</span>
      <div>
        <input
          aria-label={`Crop ${label.toLowerCase()}`}
          type="number"
          min="0"
          max="90"
          value={edges[key]}
          onChange={(event) => cropChanged(key, Number(event.target.value))}
        />
        <span>%</span>
      </div>
    </label>
  )

  const onWidth = (event: ChangeEvent<HTMLInputElement>) => setDimension('width', Number(event.target.value))
  const onHeight = (event: ChangeEvent<HTMLInputElement>) => setDimension('height', Number(event.target.value))
  const live = result ?? {
    blob: asset.file,
    url: asset.url,
    name: asset.file.name,
    type: asset.file.type || 'image/png',
    width: natural.width,
    height: natural.height,
  }
  const deltaPct = asset.file.size ? Math.abs(Math.round((1 - live.blob.size / asset.file.size) * 100)) : 0
  const isSmaller = live.blob.size <= asset.file.size

  return (
    <div className="image-studio">
      <div className="studio-controls">
        <section className={`edit-group resize-group ${focusSection === 'Resize image' ? 'is-focused' : ''}`}>
          <div className="edit-group-head">
            <b>Resize</b>
            <div className="toggle-pill" role="group" aria-label="Resize mode">
              <button type="button" className={mode === 'pixels' ? 'on' : ''} onClick={() => setMode('pixels')}>
                Pixels
              </button>
              <button type="button" className={mode === 'percent' ? 'on' : ''} onClick={() => setMode('percent')}>
                Scale
              </button>
            </div>
          </div>
          {mode === 'pixels' ? (
            <div className="field-line">
              <label className="mini-field">
                <span>Width</span>
                <div>
                  <input aria-label="Width in pixels" type="number" min="1" value={width || ''} onChange={onWidth} />
                  <span>px</span>
                </div>
              </label>
              <ArrowLeftRight size={14} className="dimension-arrow" aria-hidden="true" />
              <label className="mini-field">
                <span>Height</span>
                <div>
                  <input aria-label="Height in pixels" type="number" min="1" value={height || ''} onChange={onHeight} />
                  <span>px</span>
                </div>
              </label>
              <label className="ratio-toggle">
                <input type="checkbox" checked={keepRatio} onChange={(event) => setKeepRatio(event.target.checked)} />
                <span>Lock ratio</span>
              </label>
            </div>
          ) : (
            <div className="range-line">
              <input
                aria-label="Resize scale percentage"
                type="range"
                min="10"
                max="200"
                value={percent}
                onChange={(event) => setPercent(Number(event.target.value))}
              />
              <b>{percent}%</b>
            </div>
          )}
        </section>

        <section className={`edit-group crop-group ${focusSection === 'Crop & rotate' ? 'is-focused' : ''}`}>
          <div className="edit-group-head">
            <b>Crop</b>
            <span>Edge trim</span>
            <button type="button" className="reset-crop" onClick={clearCrop}>Clear</button>
          </div>
          <div className="field-line crop-fields">
            {edgeInput('Top', 'top')}
            {edgeInput('Right', 'right')}
            {edgeInput('Bottom', 'bottom')}
            {edgeInput('Left', 'left')}
          </div>
        </section>

        <section className={`edit-group transform-group ${focusSection === 'Crop & rotate' ? 'is-focused' : ''}`}>
          <div className="edit-group-head">
            <b>Transform</b>
            <span>{rotation}°</span>
          </div>
          <div className="transform-buttons">
            <button type="button" aria-label="Rotate left" title="Rotate 90° left" onClick={() => setRotation((rotation + 270) % 360)}>
              <RotateCcw size={16} />
            </button>
            <button type="button" aria-label="Rotate right" title="Rotate 90° right" onClick={() => setRotation((rotation + 90) % 360)}>
              <RotateCw size={16} />
            </button>
            <button type="button" aria-label="Flip horizontal" title="Flip horizontally" className={flipX ? 'chosen' : ''} onClick={() => setFlipX((v) => !v)}>
              <FlipHorizontal2 size={16} />
            </button>
            <button type="button" aria-label="Flip vertical" title="Flip vertically" className={flipY ? 'chosen' : ''} onClick={() => setFlipY((v) => !v)}>
              <FlipVertical2 size={16} />
            </button>
          </div>
        </section>

        <section className={`edit-group export-group ${focusSection === 'Compress image' ? 'is-focused' : ''}`}>
          <div className="edit-group-head">
            <b>Format &amp; quality</b>
            {isLosslessPng && <span>Lossless PNG</span>}
          </div>
          <div className="export-fields">
            <label className="mini-field">
              <span>Format</span>
              <select aria-label="Output format" value={format} onChange={(event) => setFormat(event.target.value)}>
                <option value="original">Original</option>
                <option value="jpg">JPG</option>
                <option value="png">PNG</option>
                <option value="webp">WebP</option>
              </select>
            </label>
            <label className="quality-field">
              <span>Quality <b>{quality}%</b></span>
              <input
                aria-label="Image quality"
                type="range"
                min="20"
                max="100"
                value={quality}
                disabled={isLosslessPng}
                onChange={(event) => setQuality(Number(event.target.value))}
              />
            </label>
          </div>
        </section>

        <section className="edit-group action-group">
          <span className={`live-indicator ${processing ? 'is-working' : ''}`}>
            <i />
            {processing ? 'Updating…' : 'Live preview'}
          </span>
          <div className="action-buttons">
            <button type="button" className="reset-button" onClick={reset}>
              <RotateCcw size={15} />
              <span>Reset</span>
            </button>
            <button type="button" className="download-result" disabled={!result} onClick={download}>
              <ArrowDownToLine size={15} />
              <span>Download</span>
            </button>
          </div>
        </section>
      </div>

      {error && <div className="image-error" role="alert">{error}</div>}

      <div className="canvas-toolbar">
        <div className="preview-switch" role="group" aria-label="Preview version">
          <button type="button" className={!showOriginal ? 'selected' : ''} onClick={() => setShowOriginal(false)}>
            Edited
          </button>
          <button type="button" className={showOriginal ? 'selected' : ''} onClick={() => setShowOriginal(true)}>
            Original
          </button>
        </div>

        <div className="canvas-metrics">
          <b>{showOriginal ? asset.file.name : live.name}</b>
          <span>{showOriginal ? natural.width : live.width} × {showOriginal ? natural.height : live.height} px</span>
          <i />
          <span>{readableSize(showOriginal ? asset.file.size : live.blob.size)}</span>
          <span className={`size-delta ${showOriginal ? 'source' : isSmaller ? 'smaller' : 'larger'}`}>
            {showOriginal ? 'Source' : `${isSmaller ? '↓' : '↑'} ${deltaPct}%`}
          </span>
        </div>
      </div>

      <div className="live-canvas">
        <div className="canvas-image-wrap">
          <img
            key={`${asset.id}-${showOriginal ? 'source' : live.url}`}
            src={showOriginal ? asset.url : live.url}
            alt={showOriginal ? `Original ${asset.file.name}` : `Live preview ${live.name}`}
          />
        </div>
        <div className="canvas-caption">
          <span><Check size={13} /> Updates as you edit</span>
          <span>Processed locally in your browser</span>
        </div>
      </div>
    </div>
  )
}
