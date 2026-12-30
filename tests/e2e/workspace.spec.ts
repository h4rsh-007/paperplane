import { expect, test } from '@playwright/test'
import { PDFDocument, StandardFonts } from 'pdf-lib'

async function makePdf(label: string, pageCount = 1) {
  const document = await PDFDocument.create()
  const font = await document.embedFont(StandardFonts.Helvetica)
  for (let index = 0; index < pageCount; index += 1) {
    const page = document.addPage([612, 792])
    page.drawText(`${label} ${index + 1}`, { x: 72, y: 700, size: 24, font })
  }
  return Buffer.from(await document.save())
}

async function makeImage(page: import('@playwright/test').Page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 600
    const ctx = canvas.getContext('2d')!
    const gradient = ctx.createLinearGradient(0, 0, 800, 600)
    gradient.addColorStop(0, '#c86a5c')
    gradient.addColorStop(0.5, '#6f5f96')
    gradient.addColorStop(1, '#2d6a4c')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 800, 600)
    ctx.fillStyle = '#fff'
    ctx.font = '48px sans-serif'
    ctx.fillText('Paperplane sample', 80, 300)
    return canvas.toDataURL('image/png')
  })
  return Buffer.from(dataUrl.split(',')[1], 'base64')
}

test('uploads image and PDF, edits PDF pages, annotates, and exports', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.app-shell')).toHaveClass(/theme-light/)
  const imageBuffer = await makeImage(page)
  await page.locator('input[type=file]').setInputFiles([
    { name: 'sample.png', mimeType: 'image/png', buffer: imageBuffer },
    { name: 'sample.pdf', mimeType: 'application/pdf', buffer: await makePdf('Sample PDF', 2) },
    { name: 'appendix.pdf', mimeType: 'application/pdf', buffer: await makePdf('Appendix PDF') },
  ])

  await expect(page.locator('.canvas-image-wrap img')).toBeVisible()
  await expect(page.getByText('800 × 600 px')).toBeVisible()

  await page.locator('.asset-chip-select').filter({ hasText: 'sample.pdf' }).click()
  await expect(page.locator('.pdf-editor')).toBeVisible()
  await expect(page.locator('.pdf-main-preview .pdf-page-canvas:not(.thumbnail) canvas').first()).toBeVisible()
  await expect(page.locator('.pdf-page-tile')).toHaveCount(2)

  // Delete page 1 first, then verify split exports the remaining page (original page 2) without throwing.
  await page.locator('.pdf-page-tile').nth(0).click()
  await page.getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.pdf-page-tile')).toHaveCount(1)

  await page.getByRole('button', { name: 'Rotate right' }).click()
  await expect(page.locator('.pdf-rotation-preview')).toHaveCSS('transform', 'matrix(0, 1, -1, 0, 0, 0)')

  await page.getByRole('tab', { name: 'Edit & annotate' }).click()
  await page.getByRole('button', { name: 'Highlight' }).click()
  const markupLayer = page.locator('.pdf-markup-layer')
  await expect(markupLayer).toHaveClass(/active/)
  const pageBox = await page.locator('.pdf-main-preview .pdf-page-frame > canvas').first().boundingBox()
  if (!pageBox) throw new Error('PDF preview canvas has no size.')
  await page.mouse.move(pageBox.x + 40, pageBox.y + 50)
  await page.mouse.down()
  await page.mouse.move(pageBox.x + 130, pageBox.y + 90)
  await page.mouse.up()
  await expect(page.getByRole('button', { name: /Clear marks/ })).toBeVisible()

  await page.getByLabel('Insert image or signature').setInputFiles({ name: 'signature.png', mimeType: 'image/png', buffer: imageBuffer })
  await page.getByRole('tab', { name: 'Resize PDF' }).click()
  await page.getByRole('button', { name: 'More tools' }).click()
  await page.getByLabel('PDF page size').selectOption('a4')
  await page.getByLabel('PDF overlay text').fill('Approved copy — clean')
  await page.getByLabel('Number pages').check()

  const pdfDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download PDF' }).click()
  expect((await pdfDownload).suggestedFilename()).toBe('sample-edited.pdf')

  const splitDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export range' }).click()
  expect((await splitDownload).suggestedFilename()).toBe('sample-pages-1.pdf')

  const mergeDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: /Merge workspace PDFs/ }).click()
  expect((await mergeDownload).suggestedFilename()).toBe('sample-merged.pdf')
})

test('switches themes cleanly and updates image preview live for edits, reset, and download', async ({ page }) => {
  await page.goto('/')
  const shell = page.locator('.app-shell')
  await expect(shell).toHaveClass(/theme-light/)

  const lightBg = await shell.evaluate((el) => getComputedStyle(el).backgroundColor)
  const lightTopbar = await page.locator('.topbar').evaluate((el) => getComputedStyle(el).backgroundColor)

  await page.getByRole('button', { name: 'Toggle color theme' }).click()
  await expect(shell).toHaveClass(/theme-dark/)

  await expect.poll(() => shell.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(lightBg)
  await expect.poll(() => page.locator('.topbar').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(lightTopbar)
  await expect.poll(() => page.getByRole('button', { name: 'Image Tools' }).evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(13)

  await page.getByRole('button', { name: 'Toggle color theme' }).click()
  await expect(shell).toHaveClass(/theme-light/)

  const imageBuffer = await makeImage(page)
  await page.locator('input[type=file]').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: imageBuffer })
  await expect(page.getByText('800 × 600 px')).toBeVisible()

  await page.getByRole('spinbutton', { name: 'Width in pixels' }).fill('400')
  await expect(page.getByText('400 × 300 px')).toBeVisible()
  await page.getByRole('spinbutton', { name: 'Crop top' }).fill('10')
  await expect(page.getByText('400 × 270 px')).toBeVisible()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await expect(page.getByText('270 × 400 px')).toBeVisible()

  await page.getByLabel('Output format').selectOption('jpg')
  await expect(page.locator('.canvas-metrics')).toContainText('.jpg')

  let previewUrl = await page.locator('.canvas-image-wrap img').getAttribute('src')
  await page.getByLabel('Image quality').fill('55')
  await expect(page.getByLabel('Image quality')).toHaveValue('55')
  await expect.poll(() => page.locator('.canvas-image-wrap img').getAttribute('src')).not.toBe(previewUrl)

  previewUrl = await page.locator('.canvas-image-wrap img').getAttribute('src')
  await page.getByRole('button', { name: 'Flip horizontal' }).click()
  await expect.poll(() => page.locator('.canvas-image-wrap img').getAttribute('src')).not.toBe(previewUrl)

  await page.getByRole('button', { name: 'Original', exact: true }).click()
  await expect(page.getByRole('img', { name: /Original sample.png/ })).toBeVisible()
  await page.getByRole('button', { name: 'Edited', exact: true }).click()
  await expect(page.getByRole('img', { name: /Live preview sample-edited.jpg/ })).toBeVisible()

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('sample-edited.jpg')

  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page.getByText('800 × 600 px')).toBeVisible()
})

test('converts browser-supported files in a batch and downloads a ZIP', async ({ page }) => {
  await page.goto('/')
  const imageBuffer = await makeImage(page)
  await page.locator('input[type=file]').setInputFiles([
    { name: 'cover.png', mimeType: 'image/png', buffer: imageBuffer },
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Meeting notes\n\nLocal conversion — test.') },
  ])
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  await expect(page.locator('.converter-panel')).toBeVisible()

  const zipDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download all as ZIP' }).click()
  expect((await zipDownload).suggestedFilename()).toBe('paperplane-converted-files.zip')
  await expect(page.getByText(/2 output files ready in a ZIP download/)).toBeVisible()

  await page.locator('.convert-file-row').filter({ hasText: 'notes.md' }).locator('input').uncheck()
  await page.getByRole('button', { name: /Compress to JPG/ }).click()
  await page.getByLabel('Batch compression quality').fill('50')

  const imageZip = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download all as ZIP' }).click()
  expect((await imageZip).suggestedFilename()).toBe('paperplane-converted-files.zip')
})

test('extracts PDF text locally and zips PDF page images', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles({
    name: 'report.pdf',
    mimeType: 'application/pdf',
    buffer: await makePdf('Quarterly report'),
  })
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  await expect(page.locator('.converter-panel')).toBeVisible()

  await page.getByRole('button', { name: /Plain text/ }).click()
  await page.getByRole('button', { name: 'Convert selected' }).click()
  await expect(page.getByText(/1 output file ready/)).toBeVisible()

  const textDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download again' }).click()
  expect((await textDownload).suggestedFilename()).toBe('report.txt')

  await page.getByRole('button', { name: /PNG images/ }).click()
  const pngZip = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download all as ZIP' }).click()
  expect((await pngZip).suggestedFilename()).toBe('paperplane-converted-files.zip')
})

test('keeps AI/OCR and unfinished tools out, highlights local privacy, previews text docs, and handles remove', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: /Settings/i })).toHaveCount(0)
  await expect(page.getByText(/AI tools/i)).toHaveCount(0)
  await expect(page.getByText(/OCR/i)).toHaveCount(0)
  await expect(page.locator('.privacy-banner')).toContainText('Free to use. Your files stay on your device.')
  await expect(page.locator('.privacy-banner')).toContainText('never uploads them')

  await page.getByRole('button', { name: 'PDF Tools', exact: true }).click()
  await expect(page.getByRole('tab', { name: /Compress PDF/ })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /Protect PDF/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Image Tools', exact: true }).click()
  await expect(page.getByRole('tab', { name: /Remove background/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  await expect(page.getByRole('tab', { name: /Word|Excel|PowerPoint/ })).toHaveCount(0)
  await expect(page.getByText(/backend/i)).toHaveCount(0)
  await page.getByRole('button', { name: 'paperplane' }).click()

  await page.locator('input[type=file]').setInputFiles({
    name: 'notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Hello Paperplane\n\nPreview check.'),
  })
  await expect(page.locator('.document-stage')).toBeVisible()
  await expect(page.locator('.document-text-preview')).toContainText('Hello Paperplane')

  await page.getByRole('button', { name: 'Remove notes.md' }).click()
  await expect(page.locator('.asset-strip')).toHaveCount(0)
})

test('mobile viewport renders cleanly without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  expect(hasOverflow).toBe(false)

  const imageBuffer = await makeImage(page)
  await page.locator('input[type=file]').setInputFiles({ name: 'mobile.png', mimeType: 'image/png', buffer: imageBuffer })
  await expect(page.locator('.image-studio')).toBeVisible()
  const editorOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  expect(editorOverflow).toBe(false)
})
