import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  FileImage,
  FileText,
  Files,
  Image as ImageIcon,
  Layers,
  LockKeyhole,
  Moon,
  Plus,
  Search,
  ShieldCheck,
  Sun,
  Upload,
  X,
} from 'lucide-react'
import ImageEditor from '../features/images/ImageEditor'
import type { ImageResult } from '../features/images/ImageEditor'
import type { PdfAsset } from '../features/pdf/PdfEditor'
import type { ConvertAsset } from '../features/conversion/ConverterPanel'

const ConverterPanel = lazy(() => import('../features/conversion/ConverterPanel'))
const PdfEditor = lazy(() => import('../features/pdf/PdfEditor'))

type AssetKind = 'pdf' | 'image' | 'document'
export type Asset = { id: string; file: File; url: string } & ({ kind: 'pdf' } | { kind: 'image' } | { kind: 'document' })
type ToolGroupKey = 'PDF Tools' | 'Image Tools' | 'Convert'
type ToolItem = {
  label: string
  group: ToolGroupKey
  hint: string
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'])
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'html', 'htm'])
const toolGroups: { label: ToolGroupKey; icon: typeof FileText; items: ToolItem[] }[] = [
  {
    label: 'PDF Tools',
    icon: FileText,
    items: [
      { label: 'Organize pages', group: 'PDF Tools', hint: 'Reorder, rotate, delete, split, or merge PDF pages locally.' },
      { label: 'Edit & annotate', group: 'PDF Tools', hint: 'Draw, highlight, add text, watermark, page numbers, or signature.' },
      { label: 'Resize PDF', group: 'PDF Tools', hint: 'Change output dimensions to A4, Letter, Legal, or custom points.' },
    ],
  },
  {
    label: 'Image Tools',
    icon: ImageIcon,
    items: [
      { label: 'Resize image', group: 'Image Tools', hint: 'Resize by exact pixels or percentage with aspect-ratio lock.' },
      { label: 'Crop & rotate', group: 'Image Tools', hint: 'Trim edges by percentage, rotate 90°, or flip horizontally/vertically.' },
      { label: 'Compress image', group: 'Image Tools', hint: 'Convert to JPG, PNG, or WebP and tune compression quality.' },
    ],
  },
  {
    label: 'Convert',
    icon: Files,
    items: [
      { label: 'Convert files', group: 'Convert', hint: 'Batch convert supported files in your browser and export as ZIP.' },
    ],
  },
]

const allTools = toolGroups.flatMap((group) => group.items)

function getExtension(name: string) {
  return name.split('.').pop()?.toLowerCase() ?? ''
}

function classifyFile(file: File): AssetKind | null {
  const ext = getExtension(file.name)
  if (file.type === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (TEXT_EXTENSIONS.has(ext)) return 'document'
  return null
}

function readableSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function PaperplaneMark() {
  return (
    <svg viewBox="0 0 28 28" width="20" height="20" fill="none" aria-hidden="true">
      <path
        d="M3.5 13.6L24 4.5L18.4 23.2L13.1 16.5L3.5 13.6Z"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path
        d="M24 4.5L13.1 16.5V21.5L16.3 18.2"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}

function DocumentPreviewCard({ asset, onOpenConvert }: { asset: Asset; onOpenConvert: () => void }) {
  const ext = getExtension(asset.file.name)
  const [textPreview, setTextPreview] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void asset.file.text().then((content) => {
      if (alive) setTextPreview(content.slice(0, 4000))
    }).catch(() => {
      if (alive) setTextPreview('Could not read a preview of this text file.')
    })
    return () => { alive = false }
  }, [asset.id, asset.file])

  return (
    <section className="document-stage" aria-label={`Document preview for ${asset.file.name}`}>
      <div className="document-stage-head">
        <div>
          <span className="document-kicker">{ext.toUpperCase() || 'DOCUMENT'}</span>
          <h2>{asset.file.name}</h2>
          <p>{readableSize(asset.file.size)} · Ready to convert to PDF in your browser</p>
        </div>
        <div className="document-stage-actions">
          <button type="button" className="primary-button" onClick={onOpenConvert}>
            <ArrowRightLeft size={15} /> Convert to PDF
          </button>
        </div>
      </div>
      <div className="document-stage-body">
        <pre className="document-text-preview">{textPreview ?? 'Loading preview…'}</pre>
      </div>
    </section>
  )
}

export default function App() {
  const [assets, setAssets] = useState<Asset[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [light, setLight] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('paperplane.theme')
      return saved ? saved !== 'dark' : true
    } catch {
      return true
    }
  })
  const [activeGroup, setActiveGroup] = useState<ToolGroupKey>('Image Tools')
  const [activeSubtool, setActiveSubtool] = useState<string>('Resize image')
  const [activeTool, setActiveTool] = useState<'convert' | null>(null)
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [imageResults, setImageResults] = useState<Record<string, ImageResult>>({})

  const inputRef = useRef<HTMLInputElement>(null)
  const searchWrapRef = useRef<HTMLDivElement>(null)
  const assetsRef = useRef<Asset[]>([])
  const resultsRef = useRef(imageResults)

  const active = assets.find((item) => item.id === activeId) ?? null
  const activeGroupConfig = toolGroups.find((group) => group.label === activeGroup) ?? toolGroups[0]

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    return allTools.filter(
      (tool) => tool.label.toLowerCase().includes(q) || tool.hint.toLowerCase().includes(q) || tool.group.toLowerCase().includes(q),
    )
  }, [searchQuery])

  assetsRef.current = assets
  resultsRef.current = imageResults

  useEffect(() => () => {
    assetsRef.current.forEach((item) => URL.revokeObjectURL(item.url))
    Object.values(resultsRef.current).forEach((item) => {
      if (item.url.startsWith('blob:') && !assetsRef.current.some((asset) => asset.url === item.url)) {
        URL.revokeObjectURL(item.url)
      }
    })
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem('paperplane.theme', light ? 'light' : 'dark')
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', light ? '#f7f4ec' : '#121916')
  }, [light])

  useEffect(() => {
    const onOutsideClick = (event: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        setSearchOpen(false)
      }
    }
    document.addEventListener('mousedown', onOutsideClick)
    return () => document.removeEventListener('mousedown', onOutsideClick)
  }, [])

  const syncGroupToAsset = (asset: Asset | undefined) => {
    if (!asset) return
    if (asset.kind === 'image') {
      setActiveGroup('Image Tools')
      setActiveSubtool('Resize image')
    } else if (asset.kind === 'pdf') {
      setActiveGroup('PDF Tools')
      setActiveSubtool('Organize pages')
    }
  }

  const addFiles = (files: FileList | File[]) => {
    const selected = Array.from(files)
    const additions: Asset[] = []
    let rejected = 0

    for (const file of selected) {
      const kind = classifyFile(file)
      if (!kind || file.size > 100 * 1024 * 1024) {
        rejected += 1
        continue
      }
      additions.push({
        id: crypto.randomUUID(),
        file,
        url: URL.createObjectURL(file),
        kind,
      })
    }

    if (rejected > 0) {
      setNotice({ text: 'Supported formats: PDF, image, text, HTML, and Markdown up to 100 MB each.' })
    } else {
      setNotice(null)
    }

    if (additions.length) {
      setAssets((current) => [...current, ...additions])
      const first = additions[0]
      setActiveId(first.id)
      if (activeTool !== 'convert') syncGroupToAsset(first)
    }
  }

  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) addFiles(event.target.files)
    event.target.value = ''
  }

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragging(false)
    addFiles(event.dataTransfer.files)
  }

  const removeAsset = (id: string) => {
    const removed = assets.find((item) => item.id === id)
    if (removed) URL.revokeObjectURL(removed.url)
    const next = assets.filter((item) => item.id !== id)
    setAssets(next)

    const result = imageResults[id]
    if (result) {
      if (result.url !== removed?.url) URL.revokeObjectURL(result.url)
      setImageResults((current) => {
        const copy = { ...current }
        delete copy[id]
        return copy
      })
    }

    if (activeId === id) {
      const fallback = next[0] ?? null
      setActiveId(fallback?.id ?? null)
      if (fallback && activeTool !== 'convert') syncGroupToAsset(fallback)
    }
  }

  const selectAsset = (asset: Asset) => {
    setActiveId(asset.id)
    setActiveTool(null)
    setNotice(null)
    syncGroupToAsset(asset)
  }

  const selectGroup = (group: ToolGroupKey) => {
    setActiveGroup(group)
    setNotice(null)
    if (group === 'Convert') {
      setActiveSubtool('Convert files')
      setActiveTool('convert')
      return
    }
    setActiveTool(null)
    if (group === 'PDF Tools') {
      setActiveSubtool('Organize pages')
      const targetPdf = active?.kind === 'pdf' ? active : assets.find((file) => file.kind === 'pdf')
      if (targetPdf) setActiveId(targetPdf.id)
    } else {
      setActiveSubtool('Resize image')
      const targetImage = active?.kind === 'image' ? active : assets.find((file) => file.kind === 'image')
      if (targetImage) setActiveId(targetImage.id)
    }
  }

  const chooseTool = (group: ToolGroupKey, item: string) => {
    setActiveGroup(group)
    setActiveSubtool(item)
    setSearchOpen(false)
    setSearchQuery('')

    if (group === 'PDF Tools') {
      setActiveTool(null)
      const targetPdf = active?.kind === 'pdf' ? active : assets.find((file) => file.kind === 'pdf')
      if (targetPdf) {
        setActiveId(targetPdf.id)
        setNotice(null)
      } else {
        setNotice({ text: 'Add a PDF file to use PDF editing tools.' })
      }
    } else if (group === 'Image Tools') {
      setActiveTool(null)
      const targetImage = active?.kind === 'image' ? active : assets.find((file) => file.kind === 'image')
      if (targetImage) {
        setActiveId(targetImage.id)
        setNotice(null)
      } else {
        setNotice({ text: 'Add an image file to use image editing tools.' })
      }
    } else if (group === 'Convert') {
      setActiveTool('convert')
      setNotice(null)
    }
  }

  const workspaceSubtitle = activeTool === 'convert'
    ? 'Batch convert supported files directly in your browser.'
    : active?.kind === 'image'
      ? `${readableSize(active.file.size)} · Live browser image studio`
      : active?.kind === 'pdf'
        ? `${readableSize(active.file.size)} · Local PDF organization & markup`
        : 'Drop in a PDF, image, or document to begin working privately in your browser.'

  return (
    <div className={`app-shell ${light ? 'theme-light' : 'theme-dark'}`}>
      <main className="main-area">
        <header className="topbar">
          <button
            type="button"
            className="brand"
            onClick={() => {
              setActiveTool(null)
              setNotice(null)
            }}
          >
            <span className="brand-mark"><PaperplaneMark /></span>
            <span className="brand-wordmark">paperplane</span>
          </button>

          <div className="top-actions">
            <div className="privacy-chip">
              <ShieldCheck size={14} />
              <span>Free · on your device</span>
            </div>
            <button
              type="button"
              className="mode-button"
              aria-label="Toggle color theme"
              onClick={() => setLight((current) => !current)}
            >
              {light ? <Moon size={16} /> : <Sun size={16} />}
              <span>{light ? 'Dark' : 'Light'}</span>
            </button>
          </div>
        </header>

        <nav className="tool-nav" aria-label="Tools">
          <div className="tool-nav-groups">
            {toolGroups.map((group) => {
              const Icon = group.icon
              const isSelected = activeGroup === group.label
              return (
                <button
                  key={group.label}
                  type="button"
                  aria-pressed={isSelected}
                  className={`tool-nav-tab ${isSelected ? 'active' : ''}`}
                  onClick={() => selectGroup(group.label)}
                >
                  <Icon size={16} />
                  <span>{group.label}</span>
                </button>
              )
            })}
          </div>

          <div className="tool-nav-spacer" />

          <div className="nav-search" ref={searchWrapRef}>
            <Search size={15} />
            <input
              aria-label="Search tools"
              placeholder="Find a tool…"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(event) => {
                setSearchQuery(event.target.value)
                setSearchOpen(true)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && searchMatches.length > 0) {
                  chooseTool(searchMatches[0].group, searchMatches[0].label)
                } else if (event.key === 'Escape') {
                  setSearchOpen(false)
                }
              }}
            />
            {searchOpen && searchQuery.trim() && (
              <div className="search-popover" role="listbox" aria-label="Matching tools">
                {searchMatches.length > 0 ? (
                  searchMatches.map((tool) => (
                    <button
                      key={`${tool.group}-${tool.label}`}
                      type="button"
                      className="search-result"
                      onClick={() => chooseTool(tool.group, tool.label)}
                    >
                      <div>
                        <b>{tool.label}</b>
                        <small>{tool.group}</small>
                      </div>
                      <ArrowRight size={13} />
                    </button>
                  ))
                ) : (
                  <div className="search-empty">No matching tools found.</div>
                )}
              </div>
            )}
          </div>
        </nav>

        <div className="tool-subnav" role="tablist" aria-label={`${activeGroup} actions`}>
          {activeGroupConfig.items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="tab"
              aria-selected={activeSubtool === item.label}
              className={`subnav-button ${activeSubtool === item.label ? 'subnav-current' : ''}`}
              title={item.hint}
              onClick={() => chooseTool(activeGroup, item.label)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        <section className={`workspace-content ${assets.length ? 'has-files' : 'is-empty'}`}>
          <div className="workspace-heading">
            <div className="heading-copy">
              <div className="eyebrow">
                {activeTool === 'convert' ? 'CONVERSION STUDIO' : active ? `${active.kind.toUpperCase()} WORKSPACE` : 'PRIVATE DESK'}
              </div>
              <h1>
                {activeTool === 'convert' ? 'Convert files' : active?.file.name ?? 'Quiet tools for everyday files'}
              </h1>
              <p className="heading-subtitle">{workspaceSubtitle}</p>
            </div>
            <div className="heading-actions">
              <button
                type="button"
                className="quiet-button"
                onClick={() => setNotice({ text: 'Files are processed in your browser and are never uploaded. Temporary workspace access clears when you close or refresh this tab.' })}
              >
                <LockKeyhole size={14} />
                <span>On-device</span>
              </button>
              <button type="button" className="primary-button" onClick={() => inputRef.current?.click()}>
                <Plus size={16} />
                <span>Add files</span>
              </button>
            </div>
          </div>

          <aside className="privacy-banner" aria-label="Privacy and file handling">
            <span className="privacy-banner-icon"><ShieldCheck size={21} /></span>
            <div className="privacy-banner-copy">
              <strong>Free to use. Your files stay on your device.</strong>
              <p>Paperplane processes files in this browser and never uploads them. Temporary workspace access clears when you close or refresh this tab.</p>
            </div>
            <span className="privacy-banner-stamp">NO UPLOADS</span>
          </aside>

          <div
            className={`dropzone ${assets.length ? 'compact' : ''} ${dragging ? 'is-dragging' : ''}`}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false)
            }}
            onDrop={onDrop}
          >
            {assets.length ? (
              <>
                <div className="compact-upload-icon"><Upload size={15} /></div>
                <div className="compact-copy">
                  <b>Drop files to add more</b>
                  <span>PDF, image, text, HTML or Markdown · up to 100 MB</span>
                </div>
                <button type="button" className="browse-button" onClick={() => inputRef.current?.click()}>
                  Browse <ArrowRight size={14} />
                </button>
              </>
            ) : (
              <>
                <div className="drop-art" aria-hidden="true">
                  <div className="art-sheet art-back"><FileImage size={22} /></div>
                  <div className="art-sheet art-mid"><FileText size={20} /></div>
                  <div className="art-sheet art-front"><Upload size={22} /></div>
                </div>
                <div className="drop-copy">
                  <h2>Bring a PDF, image, or note</h2>
                  <p>Drag files onto the desk or browse from your device. Everything standard runs right inside your browser.</p>
                </div>
                <button type="button" className="browse-button" onClick={() => inputRef.current?.click()}>
                  Browse files <ArrowRight size={15} />
                </button>
                <div className="drop-meta">
                  <span><Check size={13} /> Private by default</span>
                  <i />
                  <span>PDF, image &amp; text</span>
                  <i />
                  <span>Up to 100 MB each</span>
                </div>
              </>
            )}
          </div>

          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,image/*,.txt,.md,.markdown,.html,.htm"
            multiple
            hidden
            onChange={onChange}
          />

          {notice && (
            <div className="notice" role="status">
              <span>{notice.text}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}

          {assets.length > 0 && (
            <div className="asset-strip" aria-label="Uploaded files">
              {assets.map((asset) => {
                const isSelected = activeTool !== 'convert' && active?.id === asset.id
                return (
                  <div key={asset.id} className={`asset-chip ${isSelected ? 'selected' : ''}`}>
                    <button
                      type="button"
                      className="asset-chip-select"
                      aria-pressed={isSelected}
                      onClick={() => selectAsset(asset)}
                    >
                      <span className={`asset-chip-icon ${asset.kind}`}>
                        {asset.kind === 'image' ? <ImageIcon size={14} /> : <FileText size={14} />}
                      </span>
                      <span className="asset-chip-name">{asset.file.name}</span>
                      <small>{readableSize(asset.file.size)}</small>
                    </button>
                    <button
                      type="button"
                      className="asset-chip-remove"
                      aria-label={`Remove ${asset.file.name}`}
                      onClick={() => removeAsset(asset.id)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                )
              })}
              <button type="button" className="asset-add" onClick={() => inputRef.current?.click()}>
                <Plus size={15} />
                <span>Add</span>
              </button>
            </div>
          )}

          {activeTool === 'convert' && (
            <Suspense fallback={<div className="pdf-loading">Loading local conversion tools…</div>}>
              <ConverterPanel files={assets as ConvertAsset[]} />
            </Suspense>
          )}

          {!activeTool && active?.kind === 'image' && (
            <ImageEditor
              key={active.id}
              asset={active}
              focusSection={activeSubtool}
              result={imageResults[active.id]}
              onResult={(result) => setImageResults((current) => {
                const previous = current[active.id]
                if (previous && previous.url !== active.url && previous.url !== result.url) {
                  URL.revokeObjectURL(previous.url)
                }
                return { ...current, [active.id]: result }
              })}
            />
          )}

          {!activeTool && active?.kind === 'pdf' && (
            <Suspense fallback={<div className="pdf-loading">Loading the local PDF editor…</div>}>
              <PdfEditor
                key={active.id}
                asset={active as PdfAsset}
                otherPdfs={assets.filter((file): file is Extract<Asset, { kind: 'pdf' }> => file.kind === 'pdf' && file.id !== active.id)}
              />
            </Suspense>
          )}

          {!activeTool && active?.kind === 'document' && (
            <DocumentPreviewCard asset={active} onOpenConvert={() => selectGroup('Convert')} />
          )}

          {!active && !activeTool && (
            <section className="welcome-hints" aria-label="Workspace capabilities">
              <div className="hint-item">
                <ImageIcon size={17} />
                <div>
                  <b>Image studio</b>
                  <span>Resize, crop, rotate, flip, reformat, compress, and compare live before downloading.</span>
                </div>
              </div>
              <div className="hint-item">
                <Layers size={17} />
                <div>
                  <b>PDF desk</b>
                  <span>Reorder, rotate, delete, split, merge, draw, highlight, watermark, and sign pages locally.</span>
                </div>
              </div>
              <div className="hint-item">
                <ArrowRightLeft size={17} />
                <div>
                  <b>Private by default</b>
                  <span>No account or upload. Files stay in this browser workspace until you leave or download your result.</span>
                </div>
              </div>
            </section>
          )}

          <footer className="page-footer">
            <span>Paperplane · crafted for calm, private file work</span>
            <span className="footer-links">
              <span>Local browser edits</span>
              <i />
              <button
                type="button"
                onClick={() => setNotice({ text: 'Files are processed in your browser and are never uploaded. Temporary workspace access clears when you close or refresh this tab.' })}
              >
                Privacy details
              </button>
            </span>
          </footer>
        </section>
      </main>
    </div>
  )
}
