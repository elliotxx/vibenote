import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron, chromium } from 'playwright'

// Run under an isolated X server so the native copy command cannot alter a
// real desktop clipboard. The existing Playwright Vite server can be reused.
assert.equal(process.platform, 'linux')
assert.ok(process.env.DISPLAY, 'Run with xvfb-run -a')
const base = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:3344'
async function syntheticPng() {
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] })
  try {
    const page = await browser.newPage()
    return await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 1440
      canvas.height = 900
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#0b6666'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#fff'
      ctx.font = '16px monospace'
      for (let y = 12; y < 900; y += 24) ctx.fillText(`Synthetic pixel detail ${y}`, 550, y)
      return canvas.toDataURL('image/png').split(',')[1]
    })
  } finally {
    await browser.close()
  }
}

const profile = await mkdtemp(path.join(os.tmpdir(), 'vibenote-image-presentation-'))
const notePath = path.join(profile, 'notes', 'stream.txt')
let server
let app
async function launch() {
  app = await _electron.launch({
    args: ['.', '--mute-audio'],
    env: {
      ...process.env,
      VIBENOTE_HEADLESS_VERIFY: '1',
      VIBENOTE_USER_DATA_DIR: profile,
      VITE_DEV_SERVER_URL: base,
    },
  })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
  const page = await app.firstWindow()
  await page.locator('.cm-content').waitFor()
  return page
}

try {
  const source = await syntheticPng()
  const png = Buffer.from(source, 'base64')
  server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'image/png' })
    response.end(png)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const src = `http://127.0.0.1:${server.address().port}/copy-synthetic.png`
  const fixture = [
    JSON.stringify({ formatVersion: '1.0.0', name: 'Stream' }),
    '---block:markdown;auto=0;created=2026-07-01T10:38:41.565Z',
    '# Native clipboard fixture',
    '',
    `![Synthetic](<${src}>)`,
    '',
  ].join('\n')
  await mkdir(path.dirname(notePath))
  await writeFile(notePath, fixture)
  let page = await launch()
  const mountImage = async page => {
    assert.equal(await page.evaluate(() => window.vibenote.buffer.load('stream.txt')), fixture)
    await page.waitForFunction(() => document.querySelector('.image-frame img')?.naturalWidth === 1440, undefined, { timeout: 8000 })
    return page.getByRole('button', { name: 'Synthetic', exact: true })
  }
  let frame = await mountImage(page)

  // Invoke the existing native menu item without opening a desktop popup.
  const interceptNativeMenu = () => app.evaluate(({ Menu, clipboard }) => {
    Menu.prototype.popup = function () {
      const copy = this.items.find(item => item.label === '复制图片')
      if (copy) {
        clipboard.clear()
        copy.click()
      }
    }
  })
  await interceptNativeMenu()
  const assertOriginalClipboard = async () => {
    await frame.click({ button: 'right' })
    const deadline = Date.now() + 4000
    let samePixels = false
    while (!samePixels && Date.now() < deadline) {
      samePixels = await app.evaluate(({ clipboard, nativeImage }, source) => {
        const copy = clipboard.readImage()
        const original = nativeImage.createFromBuffer(Buffer.from(source, 'base64'))
        const { width, height } = copy.getSize()
        return width === 1440 && height === 900 && copy.toBitmap().equals(original.toBitmap())
      }, source)
      if (!samePixels) await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.ok(samePixels, 'Native Copy Image must copy all original pixels')
  }

  await assertOriginalClipboard()
  assert.equal(await frame.getAttribute('aria-pressed'), 'false')
  await frame.click()
  const { x, y, width, height } = await frame.boundingBox()
  assert.equal(width, 520)
  await page.mouse.move(x + width - 3, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width + 27, y + height / 2, { steps: 5 })
  await page.mouse.up()
  assert.equal((await frame.boundingBox()).width, 550)
  await assertOriginalClipboard()
  assert.equal((await frame.boundingBox()).width, 550)
  console.log('Native context menu copied identical 1440 × 900 pixels in both states.')

  const otherNote = path.join(profile, 'other.vibenote')
  await writeFile(otherNote, fixture.replace('Native clipboard fixture', 'Second clipboard fixture'))
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, otherNote)
  await page.keyboard.press('Control+O')
  await page.getByText('Second clipboard fixture', { exact: false }).first().waitFor()
  await frame.click()
  assert.equal((await frame.boundingBox()).width, 520)
  console.log('The same image URL and source range in another note use the default width.')

  await app.close()
  app = undefined
  assert.equal(await readFile(notePath, 'utf8'), fixture)
  page = await launch()
  frame = await mountImage(page)
  assert.equal((await frame.boundingBox()).width, 96)
  await frame.click()
  assert.equal((await frame.boundingBox()).width, 550)
  console.log('Remembered width survived Electron restart with byte-identical note content.')

  await interceptNativeMenu()
  await assertOriginalClipboard()
  await page.locator('.cm-line').filter({ hasText: 'Native clipboard fixture' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+V')
  await page.getByRole('button', { name: 'image', exact: true }).waitFor()
  const assets = path.join(profile, 'notes', 'stream.assets')
  const [pasted] = await readdir(assets)
  const pastedPixels = (await readFile(path.join(assets, pasted))).toString('base64')
  assert.ok(await app.evaluate(({ nativeImage }, { source, pastedPixels }) => {
    const original = nativeImage.createFromBuffer(Buffer.from(source, 'base64'))
    const copy = nativeImage.createFromBuffer(Buffer.from(pastedPixels, 'base64'))
    return copy.getSize().width === 1440 && copy.getSize().height === 900
      && copy.toBitmap().equals(original.toBitmap())
  }, { source, pastedPixels }))
  console.log('Pasting the copied image saved the same original pixels.')
} finally {
  try {
    await app?.close()
  } finally {
    server?.close()
    await rm(profile, { recursive: true, force: true })
  }
}
