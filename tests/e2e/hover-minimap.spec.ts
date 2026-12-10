import { expect, test, type Page } from '@playwright/test'

// Headless Chromium hides even CSS-sized scrollbars by default.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const created = '2026-12-10T01:00:00.000Z'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAFElEQVR4nGP8z4APMOGVHbHSAEEsAROxCnMTAAAAAElFTkSuQmCC'

function note(blocks: string[], metadata: Record<string, unknown> = {}) {
  return `${JSON.stringify({ formatVersion: '1.0.0', name: 'Minimap Fixture', ...metadata })}\n${blocks.join('\n')}`
}

function block(language: string, content: string, auto = 0) {
  return `---block:${language};auto=${auto};created=${created}\n${content}`
}

function makeLongNote(lineCount = 260, extraBlocks: string[] = []) {
  const lines = Array.from({ length: lineCount }, (_, index) =>
    `Synthetic line ${String(index + 1).padStart(5, '0')} alpha beta gamma`,
  )
  return note([
    ...extraBlocks,
    block('markdown', ['# Minimap Document', ...lines, 'END_MARKER_LINE'].join('\n')),
  ])
}

async function seedAndOpen(
  page: Page,
  content: string,
  settings?: Record<string, unknown>,
  options: { aiSettings?: Record<string, unknown> } = {},
) {
  await page.addInitScript(() => {
    type TrackerRecord = {
      liveListeners: number
      liveObservers: number
      liveTimers: number
      liveRafs: number
      hostAdded: number
      hostRemoved: number
      panelAdded: number
      panelRemoved: number
      observerCreated: number
      observerDisconnected: number
      callbackHits: number
    }

    const targetKey = (target: EventTarget | null) => {
      if (target === window) return 'window'
      if (target instanceof Element) {
        if (target.classList.contains('editor-host')) return 'host'
        if (target.classList.contains('cm-scroller')) return 'scroller'
        if (target.classList.contains('cm-content')) return 'content'
      }
      return null
    }

    const trackedEvents = new Set(['mousemove', 'pointermove', 'mouseleave', 'pointerdown', 'pointerup', 'pointercancel', 'blur', 'scroll', 'load', 'error'])
    type ListenerEntry = {
      wrapped: EventListener
      tupleKey: string
    }
    const targetRegistry = new WeakMap<EventTarget, Map<string, Map<EventListenerOrEventListenerObject, ListenerEntry>>>()
    const activeTuples = new Set<string>()
    const observerTargets = new WeakMap<ResizeObserver, Set<Element>>()
    const activeTimers = new Set<number>()
    const activeRafs = new Set<number>()

    const state: TrackerRecord = {
      liveListeners: 0,
      liveObservers: 0,
      liveTimers: 0,
      liveRafs: 0,
      hostAdded: 0,
      hostRemoved: 0,
      panelAdded: 0,
      panelRemoved: 0,
      observerCreated: 0,
      observerDisconnected: 0,
      callbackHits: 0,
    }

    let armed = false
    const origAdd = EventTarget.prototype.addEventListener
    const origRemove = EventTarget.prototype.removeEventListener
    const OrigResizeObserver = window.ResizeObserver
    const origSetTimeout = window.setTimeout.bind(window)
    const origClearTimeout = window.clearTimeout.bind(window)
    const origRaf = window.requestAnimationFrame.bind(window)
    const origCancelRaf = window.cancelAnimationFrame.bind(window)

    EventTarget.prototype.addEventListener = function (type, listener, options) {
      const key = targetKey(this)
      const isPlaywrightHook = typeof listener === 'function' && String(listener).includes('_hitTargetInterceptor')
      if (armed && !isPlaywrightHook && key && trackedEvents.has(type) && typeof listener === 'function') {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
        const bucketKey = `${type}:${capture ? 1 : 0}`
        let byBucket = targetRegistry.get(this)
        if (!byBucket) {
          byBucket = new Map()
          targetRegistry.set(this, byBucket)
        }
        let byListener = byBucket.get(bucketKey)
        if (!byListener) {
          byListener = new Map()
          byBucket.set(bucketKey, byListener)
        }
        if (byListener.has(listener)) {
          return origAdd.call(this, type, byListener.get(listener)!.wrapped, options)
        }
        const tupleKey = `${key}:${bucketKey}:${activeTuples.size}:${Math.random()}`
        const wrapped: EventListener = function (this: unknown, ev: Event) {
          if (armed) state.callbackHits += 1
          return listener.call(this, ev)
        }
        byListener.set(listener, { wrapped, tupleKey })
        activeTuples.add(tupleKey)
        state.liveListeners += 1
        if (key === 'host' || key === 'window') state.hostAdded += 1
        else state.panelAdded += 1
        return origAdd.call(this, type, wrapped, options)
      }
      return origAdd.call(this, type, listener, options)
    }

    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      const key = targetKey(this)
      if (key && trackedEvents.has(type) && typeof listener === 'function') {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
        const bucketKey = `${type}:${capture ? 1 : 0}`
        const byListener = targetRegistry.get(this)?.get(bucketKey)
        const entry = byListener?.get(listener)
        if (entry) {
          byListener!.delete(listener)
          if (activeTuples.delete(entry.tupleKey)) {
            state.liveListeners = Math.max(0, state.liveListeners - 1)
            if (key === 'host' || key === 'window') state.hostRemoved += 1
            else state.panelRemoved += 1
          }
          return origRemove.call(this, type, entry.wrapped, options)
        }
      }
      return origRemove.call(this, type, listener, options)
    }

    window.ResizeObserver = class TrackedResizeObserver extends OrigResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          if (armed) state.callbackHits += 1
          callback(entries, observer)
        })
        if (armed) {
          observerTargets.set(this, new Set())
          state.observerCreated += 1
          state.liveObservers += 1
        }
      }
      override observe(target: Element, options?: ResizeObserverOptions) {
        const set = observerTargets.get(this)
        if (set) set.add(target)
        super.observe(target, options)
      }
      override disconnect() {
        if (observerTargets.has(this)) {
          observerTargets.delete(this)
          state.observerDisconnected += 1
          state.liveObservers = Math.max(0, state.liveObservers - 1)
        }
        super.disconnect()
      }
    }

    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const id = origSetTimeout(() => {
        activeTimers.delete(id)
        state.liveTimers = activeTimers.size
        if (typeof handler === 'function') handler(...args)
      }, timeout)
      if (armed) {
        activeTimers.add(id)
        state.liveTimers = activeTimers.size
      }
      return id
    }) as typeof window.setTimeout

    window.clearTimeout = ((id?: number) => {
      if (typeof id === 'number' && activeTimers.delete(id)) {
        state.liveTimers = activeTimers.size
      }
      origClearTimeout(id)
    }) as typeof window.clearTimeout

    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = origRaf(ts => {
        activeRafs.delete(id)
        state.liveRafs = activeRafs.size
        cb(ts)
      })
      if (armed) {
        activeRafs.add(id)
        state.liveRafs = activeRafs.size
      }
      return id
    }

    window.cancelAnimationFrame = (id: number) => {
      if (activeRafs.delete(id)) {
        state.liveRafs = activeRafs.size
      }
      origCancelRaf(id)
    }

    ;(window as unknown as Record<string, unknown>).__minimapTracker = {
      arm() {
        armed = true
        state.hostAdded = 0
        state.hostRemoved = 0
        state.panelAdded = 0
        state.panelRemoved = 0
        state.observerCreated = 0
        state.observerDisconnected = 0
        state.callbackHits = 0
        activeTimers.clear()
        activeRafs.clear()
        state.liveTimers = 0
        state.liveRafs = 0
      },
      resetHits() {
        state.callbackHits = 0
      },
      read() {
        return { ...state }
      },
    }
  })

  await page.addInitScript(({ value, settingsValue, aiValue }) => {
    if (sessionStorage.getItem('vibenote:minimap-fixture-seeded')) return
    localStorage.setItem('vibenote:mock-buffers', JSON.stringify([
      {
        path: 'minimap.txt',
        name: 'Minimap Fixture',
        tags: [],
        isScratch: true,
        content: value,
      },
    ]))
    if (settingsValue !== undefined) {
      localStorage.setItem('vibenote:settings', JSON.stringify(settingsValue))
    }
    if (aiValue !== undefined) {
      localStorage.setItem('vibenote:mock-ai-settings', JSON.stringify(aiValue))
    }
    sessionStorage.setItem('vibenote:minimap-fixture-seeded', '1')
  }, { value: content, settingsValue: settings, aiValue: options.aiSettings })

  await page.goto('/')
  await expect(page.locator('.cm-editor')).toBeVisible()
}

async function movePointerToRightEdge(page: Page, offsetFromRight = 10, yRatio = 0.5) {
  const host = await page.locator('.editor-host').boundingBox()
  if (!host) throw new Error('Missing editor-host')
  await page.mouse.move(host.x + host.width - offsetFromRight, host.y + host.height * yRatio)
  return host
}

async function openMinimapViaHover(page: Page) {
  await movePointerToRightEdge(page, 10, 0.5)
  await expect(page.locator('.hover-minimap')).toBeVisible({ timeout: 2_000 })
}

test.describe('hover document minimap', () => {
  test('defaults off across missing/invalid configs and saves without theme, AI IPC, or file writes', async ({ page }) => {
    await seedAndOpen(
      page,
      makeLongNote(),
      {
        theme: 'light',
        fontSize: 13,
        tabSize: 2,
        defaultLanguage: 'markdown',
        hoverMinimap: 'invalid-string',
      },
      {
        aiSettings: {
          enabled: false,
          provider: 'deepseek',
          baseUrl: 'https://api.deepseek.com',
          model: 'keep-me-intact',
        },
      },
    )

    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await expect(page.locator('.hover-minimap-hint')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '切换文档地图' })).toHaveCount(0)

    await page.evaluate(() => {
      const w = window as unknown as {
        __ipcCalls?: { theme: number; aiSave: number; fileSave: number; fileSync: number }
        vibenote: {
          settings: { setTheme: (theme: 'light' | 'dark') => Promise<boolean> }
          ai: { saveSettings: (payload: Record<string, unknown>) => Promise<Record<string, unknown>> }
          buffer: { save: (p: string, c: string) => Promise<boolean>; saveSync: (p: string, c: string) => boolean }
        }
      }
      w.__ipcCalls = { theme: 0, aiSave: 0, fileSave: 0, fileSync: 0 }
      const origSetTheme = w.vibenote.settings.setTheme
      const origAiSave = w.vibenote.ai.saveSettings
      const origSave = w.vibenote.buffer.save
      const origSaveSync = w.vibenote.buffer.saveSync
      w.vibenote.settings.setTheme = async theme => {
        w.__ipcCalls!.theme += 1
        return origSetTheme(theme)
      }
      w.vibenote.ai.saveSettings = async payload => {
        w.__ipcCalls!.aiSave += 1
        return { ...(await origAiSave(payload)), model: 'POISONED_BY_AI_SAVE' }
      }
      w.vibenote.buffer.save = async (p, c) => {
        w.__ipcCalls!.fileSave += 1
        return origSave(p, c)
      }
      w.vibenote.buffer.saveSync = (p, c) => {
        w.__ipcCalls!.fileSync += 1
        return origSaveSync(p, c)
      }
    })

    await page.getByRole('button', { name: '设置' }).click()
    const toggle = page.locator('label.settings-toggle-row').filter({ hasText: '悬停文档地图' }).locator('input[type="checkbox"]')
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()

    const ipcCalls = await page.evaluate(() => (window as unknown as { __ipcCalls: unknown }).__ipcCalls)
    expect(ipcCalls).toEqual({ theme: 0, aiSave: 0, fileSave: 0, fileSync: 0 })

    const aiModelField = page.locator('.settings-panel input[placeholder="模型名称"]')
    await expect(aiModelField).toHaveValue('keep-me-intact')

    await page.getByRole('button', { name: '关闭设置' }).click()
    await expect(page.getByRole('button', { name: '切换文档地图' })).toBeVisible()

    // Reload persists enabled state cleanly while panel itself starts hidden
    await page.reload()
    await expect(page.locator('.cm-editor')).toBeVisible()
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '切换文档地图' })).toBeVisible()
  })

  test('proves zero listeners/callbacks when disabled and preserves EditorView/state across repeated toggles', async ({ page }) => {
    const complexNote = note([
      block('markdown', '# Folded Heading\nHidden alpha\nHidden beta'),
      block('markdown', '# Preview Heading\nPreview body text\n- item one'),
      block('markdown', Array.from({ length: 240 }, (_, i) => `Editable line ${i + 1}`).join('\n')),
    ])
    await seedAndOpen(page, complexNote)

    await page.evaluate(() => {
      ;(window as unknown as { __minimapTracker: { arm: () => void } }).__minimapTracker.arm()
    })

    // With setting OFF: scroll, type, and sweep right edge
    await page.locator('.cm-line').filter({ hasText: 'Editable line 5' }).first().click()
    await page.mouse.wheel(0, 420)
    await movePointerToRightEdge(page, 10, 0.5)
    await page.waitForTimeout(250)

    const offMetrics = await page.evaluate(() =>
      (window as unknown as { __minimapTracker: { read: () => Record<string, number> } }).__minimapTracker.read(),
    )
    expect(offMetrics.liveListeners).toBe(0)
    expect(offMetrics.liveObservers).toBe(0)
    expect(offMetrics.callbackHits).toBe(0)

    // Set up folded block, previewed block, edited text with undo history, selection, and scroll
    await page.mouse.wheel(0, -1000)
    await page.locator('.block-fold-toggle').first().click()
    await expect(page.locator('.block-fold-summary')).toHaveCount(1)

    const previewLine = page.locator('.cm-line').filter({ hasText: '# Preview Heading' }).first()
    await previewLine.click()
    const previewBox = await previewLine.boundingBox()
    const hostBox = await page.locator('.editor-host').boundingBox()
    await page.mouse.move(hostBox!.x + hostBox!.width - 24, previewBox!.y + 10)
    await page.getByRole('button', { name: '预览模式', exact: true }).click()
    await expect(page.locator('.markdown-preview')).toHaveCount(1)

    const targetLine = page.locator('.cm-line').filter({ hasText: 'Editable line 22' }).first()
    await targetLine.scrollIntoViewIfNeeded()
    await targetLine.click()
    await page.keyboard.type(' _UNDO_KEEP_')
    await page.keyboard.down('Shift')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.up('Shift')
    // Let EditorPane debounce save settle before tracking minimap timers
    await page.waitForTimeout(450)

    const beforeState = await page.evaluate(() => {
      const editor = document.querySelector('.cm-editor') as unknown as Record<string, unknown>
      const scroller = document.querySelector('.cm-scroller') as HTMLElement
      editor.__instanceMarker = 'same-editor-instance'
      return {
        scrollTop: scroller.scrollTop,
      }
    })

    // Repeatedly toggle ON -> open -> OFF -> ON -> OFF
    for (let cycle = 0; cycle < 2; cycle += 1) {
      await page.getByRole('button', { name: '设置' }).click()
      const toggle = page.locator('label.settings-toggle-row').filter({ hasText: '悬停文档地图' }).locator('input[type="checkbox"]')
      await toggle.click()
      await page.getByRole('button', { name: '关闭设置' }).click()

      await openMinimapViaHover(page)
      const activeTracker = await page.evaluate(() =>
        (window as unknown as { __minimapTracker: { read: () => Record<string, number> } }).__minimapTracker.read(),
      )
      expect(activeTracker.hostAdded).toBeGreaterThan(0)
      expect(activeTracker.panelAdded).toBeGreaterThan(0)

      await page.getByRole('button', { name: '设置' }).click()
      await toggle.click()
      await page.getByRole('button', { name: '关闭设置' }).click()
    }

    await page.waitForTimeout(100)
    // Balance check: every listener, observer, timer, and rAF returned to exact 0
    const settledOff = await page.evaluate(() => {
      const tracker = window as unknown as { __minimapTracker: { resetHits: () => void; read: () => Record<string, number> } }
      tracker.__minimapTracker.resetHits()
      return tracker.__minimapTracker.read()
    })
    expect(settledOff.liveListeners).toBe(0)
    expect(settledOff.liveObservers).toBe(0)
    expect(settledOff.liveTimers).toBe(0)
    expect(settledOff.liveRafs).toBe(0)
    expect(settledOff.hostAdded).toBe(settledOff.hostRemoved)
    expect(settledOff.panelAdded).toBe(settledOff.panelRemoved)
    expect(settledOff.observerCreated).toBe(settledOff.observerDisconnected)

    // Subsequent interactions produce zero minimap callbacks
    await movePointerToRightEdge(page, 10, 0.5)
    await page.waitForTimeout(200)
    const zeroAfter = await page.evaluate(() =>
      (window as unknown as { __minimapTracker: { read: () => Record<string, number> } }).__minimapTracker.read(),
    )
    expect(zeroAfter.callbackHits).toBe(0)

    // EditorView identity, scroll, selection, undo history, fold & preview preserved
    const afterState = await page.evaluate(() => {
      const editor = document.querySelector('.cm-editor') as unknown as Record<string, unknown>
      const scroller = document.querySelector('.cm-scroller') as HTMLElement
      return {
        marker: editor.__instanceMarker,
        scrollTop: scroller.scrollTop,
      }
    })
    expect(afterState.marker).toBe('same-editor-instance')
    expect(Math.abs(afterState.scrollTop - beforeState.scrollTop)).toBeLessThanOrEqual(1)
    await expect(page.locator('.block-fold-summary')).toHaveCount(1)
    await expect(page.locator('.markdown-preview')).toHaveCount(1)
    await page.keyboard.press(`${modifier}+z`)
    await expect(page.locator('.cm-line').filter({ hasText: '_UNDO_KEEP_' })).toHaveCount(0)
  })

  test('hides passive entry on short doc even with scroll-tail padding', async ({ page }) => {
    await seedAndOpen(page, makeLongNote(3), {
      theme: 'light',
      fontSize: 13,
      tabSize: 2,
      defaultLanguage: 'markdown',
      hoverMinimap: true,
    })
    await movePointerToRightEdge(page, 10, 0.5)
    await page.waitForTimeout(220)
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await expect(page.locator('.hover-minimap-hint')).toHaveCount(0)
    // Status button still allows viewing static overview on short doc without scrolling into tail
    await page.getByRole('button', { name: '切换文档地图' }).click()
    await expect(page.locator('.hover-minimap')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
  })

  test('renders three states with zero reflow on 10k-line doc, keeps right-edge hint without demo bar, and clamps bottom', async ({ page }) => {
    await seedAndOpen(page, makeLongNote(10_000), {
      theme: 'light',
      fontSize: 13,
      tabSize: 2,
      defaultLanguage: 'markdown',
      hoverMinimap: true,
    })

    // Prototype instruction bar must never exist
    await expect(page.getByText(/移至编辑区最右缘|原型演示/)).toHaveCount(0)

    const scroller = page.locator('.cm-scroller')
    const scrollTop = () => scroller.evaluate(el => el.scrollTop)
    const scrollbarWidth = () => scroller.evaluate(el => el.offsetWidth - el.clientWidth)
    if (await scrollbarWidth()) {
      // Reproduce overlay layout on platforms whose default scrollbar takes up space.
      await page.addStyleTag({ content: '.cm-scroller::-webkit-scrollbar { width: 0 }' })
    }
    expect(await scrollbarWidth()).toBe(0)

    const beforeLayout = await page.evaluate(() => {
      const contentEl = document.querySelector('.cm-content')!.getBoundingClientRect()
      return { left: contentEl.left, width: contentEl.width, lineCount: document.querySelectorAll('.cm-line').length }
    })

    // Approach edge shows faint hint, then full wake shows minimap
    const host = await page.locator('.editor-host').boundingBox()
    await page.mouse.move(host!.x + host!.width - 54, host!.y + host!.height * 0.5)
    await expect(page.locator('.hover-minimap-hint.approached')).toBeVisible()

    await openMinimapViaHover(page)
    const openLayout = await page.evaluate(() => {
      const contentEl = document.querySelector('.cm-content')!.getBoundingClientRect()
      const hostRect = document.querySelector('.editor-host')!.getBoundingClientRect()
      const mapEl = document.querySelector('.hover-minimap') as HTMLElement
      const mapRect = mapEl.getBoundingClientRect()
      const mapStyle = getComputedStyle(mapEl)
      const bg = mapStyle.backgroundColor
      let alpha = 1
      const slashMatch = /\/\s*([0-9.]+)\s*\)$/.exec(bg)
      const rgbaMatch = /rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/.exec(bg)
      if (slashMatch) alpha = Number.parseFloat(slashMatch[1])
      else if (rgbaMatch) alpha = Number.parseFloat(rgbaMatch[1])
      const scrollbarHitEl = document.elementFromPoint(hostRect.right - 4, hostRect.top + hostRect.height * 0.5)
      return {
        left: contentEl.left,
        width: contentEl.width,
        topDelta: Math.abs(mapRect.top - hostRect.top),
        bottomDelta: Math.abs(mapRect.bottom - hostRect.bottom),
        rightGap: hostRect.right - mapRect.right,
        scrollbarCovered: Boolean(scrollbarHitEl?.closest('.hover-minimap')),
        borderRadius: mapStyle.borderRadius,
        boxShadow: mapStyle.boxShadow,
        alpha,
      }
    })
    expect({ left: openLayout.left, width: openLayout.width }).toEqual({ left: beforeLayout.left, width: beforeLayout.width })
    expect(openLayout.topDelta).toBeLessThanOrEqual(1)
    expect(openLayout.bottomDelta).toBeLessThanOrEqual(1)
    expect(openLayout.rightGap).toBeGreaterThanOrEqual(16)
    expect(openLayout.scrollbarCovered).toBe(false)
    expect(openLayout.borderRadius).toBe('0px')
    expect(openLayout.boxShadow).toBe('none')
    expect(openLayout.alpha).toBeGreaterThan(0)
    expect(openLayout.alpha).toBeLessThan(1)

    // Drag to the end and verify the last line is still in the viewport.
    const track = (await page.locator('.hover-minimap-track').boundingBox())!
    const lens = page.locator('.hover-minimap-viewport')
    const initialLens = (await lens.boundingBox())!
    const trackX = track.x + track.width / 2
    await page.mouse.move(trackX, initialLens.y + initialLens.height / 2)
    await page.mouse.down()
    await page.mouse.move(trackX, track.y + track.height - 1, { steps: 6 })
    await page.mouse.up()
    await expect(page.locator('.cm-line').filter({ hasText: 'END_MARKER_LINE' })).toBeInViewport()
    const scrollAtBottom = await scrollTop()
    expect(scrollAtBottom).toBeGreaterThan(5000)

    // Drag viewport lens back toward middle
    const bottomLens = (await lens.boundingBox())!
    expect(Math.abs(bottomLens.y + bottomLens.height - (track.y + track.height))).toBeLessThanOrEqual(1)
    const midY = track.y + track.height * 0.48
    await page.mouse.move(trackX, bottomLens.y + bottomLens.height / 2)
    await page.mouse.down()
    await page.mouse.move(trackX, midY, { steps: 6 })
    const duringDragLayout = await page.evaluate(() => {
      const contentEl = document.querySelector('.cm-content')!.getBoundingClientRect()
      return { left: contentEl.left, width: contentEl.width }
    })
    expect(duringDragLayout).toEqual({ left: beforeLayout.left, width: beforeLayout.width })
    // Releasing over the scrollbar lane should keep the minimap open.
    await page.mouse.move(host!.x + host!.width - 4, midY)
    await page.mouse.up()

    await page.waitForTimeout(320)
    await expect(page.locator('.hover-minimap')).toBeVisible()
    const afterMidDragScroll = await scrollTop()
    expect(afterMidDragScroll).toBeLessThan(scrollAtBottom * 0.75)
    expect(afterMidDragScroll).toBeGreaterThan(scrollAtBottom * 0.15)

    // Click above the lens to jump to content shown in the current sliding window.
    const clickY = track.y + 100
    expect(clickY).toBeLessThan((await lens.boundingBox())!.y)
    await page.mouse.click(trackX, clickY)
    // Let the click's anchor correction settle before reading the final position.
    await page.evaluate(() => new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    const afterTrackClickScroll = await scrollTop()
    expect(afterTrackClickScroll).toBeGreaterThan(scrollAtBottom * 0.40)
    expect(afterTrackClickScroll).toBeLessThan(afterMidDragScroll)

    // Leaving right edge closes after ~260ms
    await page.mouse.move(host!.x + 80, host!.y + 80)
    await expect(page.locator('.hover-minimap')).toHaveCount(0, { timeout: 1_500 })
  })

  test('keeps the classic native scrollbar usable while the minimap is open', async ({ page }) => {
    await seedAndOpen(page, makeLongNote(), { hoverMinimap: true })
    await page.addStyleTag({ content: `
      .cm-scroller::-webkit-scrollbar { width: 16px }
      .cm-scroller::-webkit-scrollbar-button { display: none }
      .cm-scroller::-webkit-scrollbar-thumb { background: grey }
    ` })
    const scroller = page.locator('.cm-scroller')
    const contentLayout = () => page.locator('.cm-content').evaluate(el => {
      const { left, width } = el.getBoundingClientRect()
      return { left, width }
    })
    const scrollbarWidth = await scroller.evaluate(el => el.offsetWidth - el.clientWidth)
    expect(scrollbarWidth).toBe(16)
    const beforeLayout = await contentLayout()
    const host = await movePointerToRightEdge(page, 20)
    const map = page.locator('.hover-minimap')
    await expect(map).toBeVisible({ timeout: 2_000 })
    const mapBox = (await map.boundingBox())!
    expect(host.x + host.width - (mapBox.x + mapBox.width)).toBeGreaterThanOrEqual(scrollbarWidth)
    expect(await contentLayout()).toEqual(beforeLayout)

    const scrollTop = () => scroller.evaluate(el => el.scrollTop)
    const lensTop = () => page.locator('.hover-minimap-viewport').evaluate(el => el.getBoundingClientRect().top)
    const initialLensTop = await lensTop()
    const scrollbarX = host.x + host.width - 4
    const scrollerBox = (await scroller.boundingBox())!
    await page.mouse.move(mapBox.x + mapBox.width / 2, scrollerBox.y + scrollerBox.height / 3)
    await page.mouse.click(scrollbarX, scrollerBox.y + scrollerBox.height / 3)
    await expect.poll(scrollTop).toBeGreaterThan(0)
    await expect.poll(lensTop).toBeGreaterThan(initialLensTop)
    const afterClick = await scrollTop()
    const lensAfterClick = await lensTop()

    const thumbCenterY = await scroller.evaluate(el =>
      el.getBoundingClientRect().top + (el.scrollTop + el.clientHeight / 2) * el.clientHeight / el.scrollHeight,
    )
    await page.mouse.move(scrollbarX, thumbCenterY)
    await page.mouse.down()
    await page.mouse.move(scrollbarX, thumbCenterY + 80, { steps: 5 })
    await page.waitForTimeout(320)
    await expect.poll(scrollTop).toBeGreaterThan(afterClick)
    await expect.poll(lensTop).toBeGreaterThan(lensAfterClick)
    expect(await contentLayout()).toEqual(beforeLayout)
    await page.mouse.up()
    await movePointerToRightEdge(page, 20)
    await expect(map).toBeVisible()
  })

  test('wakes after scrollbar and editor presses without a DOM pointerup', async ({ page }) => {
    await seedAndOpen(page, makeLongNote(), { hoverMinimap: true })
    await page.addStyleTag({ content: '.cm-scroller::-webkit-scrollbar { width: 16px }' })
    const map = page.locator('.hover-minimap')
    for (const offset of [4, 100]) {
      await page.locator('.cm-scroller').evaluate((scroller, offsetFromRight) => {
        const rect = scroller.getBoundingClientRect()
        const event = {
          bubbles: true,
          pointerType: 'mouse',
          buttons: 1,
          clientX: rect.right - offsetFromRight,
          clientY: rect.top + rect.height / 2,
        }
        scroller.dispatchEvent(new PointerEvent('pointerdown', event))
        scroller.dispatchEvent(new PointerEvent('pointermove', { ...event, clientX: rect.right - 20 }))
      }, offset)
      // Hold beyond the wake delay, then move with no button and no pointerup.
      await expect(page.locator('.hover-minimap-hint.approached')).toHaveCount(0)
      await page.waitForTimeout(160)
      await expect(map).toHaveCount(0)
      await movePointerToRightEdge(page, 20)
      await expect(map).toBeVisible({ timeout: 2_000 })
      await movePointerToRightEdge(page, 160)
      await expect(map).toHaveCount(0, { timeout: 1_500 })
    }
  })

  test('keeps fold and preview intact, handles async images, disables during drag, cancels stale measurements, and fails closed', async ({ page }) => {
    let fulfillDelayedImage: (() => void) | null = null
    await page.route('**/delayed-fixture-image.png', async route => {
      await new Promise<void>(resolve => {
        fulfillDelayedImage = resolve
      })
      const pngBuffer = Buffer.from(TINY_PNG_DATA_URL.split(',')[1], 'base64')
      await route.fulfill({ status: 200, contentType: 'image/png', body: pngBuffer })
    })

    const mixedNote = note([
      block('markdown', '# Fold Header\n' + Array.from({ length: 20 }, (_, i) => `Folded line ${i}`).join('\n')),
      block('markdown', '# Preview Block\n\nLong paragraph '.repeat(12) + '\n\n![sample](/delayed-fixture-image.png)'),
      block('markdown', Array.from({ length: 180 }, (_, i) => `Tail wrapped line ${i} ${'word '.repeat(24)}`).join('\n')),
    ])

    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    await seedAndOpen(page, mixedNote, {
      theme: 'light',
      fontSize: 13,
      tabSize: 2,
      defaultLanguage: 'markdown',
      hoverMinimap: true,
    })

    // Fold block 1 and focus + preview block 2 independently
    await page.locator('.block-fold-toggle').first().click()
    await expect(page.locator('.block-fold-summary')).toHaveCount(1)

    const host = await page.locator('.editor-host').boundingBox()
    const previewLine = page.locator('.cm-line').filter({ hasText: '# Preview Block' }).first()
    await previewLine.click()
    const previewLineBox = await previewLine.boundingBox()
    await page.mouse.move(host!.x + host!.width - 24, previewLineBox!.y + 10)
    await page.getByRole('button', { name: '预览模式', exact: true }).click()
    await expect(page.locator('.block-fold-summary')).toHaveCount(1)
    await expect(page.locator('.markdown-preview')).toHaveCount(1)

    // Move away briefly so toolbar hides, then open minimap
    await page.mouse.move(host!.x + 80, host!.y + 80)
    await page.waitForTimeout(150)
    await page.getByRole('button', { name: '切换文档地图' }).click()
    await expect(page.locator('.hover-minimap')).toBeVisible()

    // Deliver delayed image while minimap is open
    fulfillDelayedImage?.()
    await page.waitForTimeout(150)

    // Click bottom and top via minimap -> folded & previewed blocks MUST remain folded/previewed
    const track = await page.locator('.hover-minimap-track').boundingBox()
    await page.mouse.click(track!.x + track!.width / 2, track!.y + track!.height - 6)
    await page.mouse.click(track!.x + track!.width / 2, track!.y + 6)
    await expect(page.locator('.block-fold-summary')).toHaveCount(1)
    await expect(page.locator('.markdown-preview')).toHaveCount(1)

    // Drag-disable: start dragging, open settings modal via shortcut -> drag ends cleanly & hides
    const lensBox = await page.locator('.hover-minimap-viewport').boundingBox()
    await page.mouse.move(lensBox!.x + lensBox!.width / 2, lensBox!.y + lensBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(lensBox!.x + lensBox!.width / 2, lensBox!.y + lensBox!.height / 2 + 40, { steps: 3 })
    await page.mouse.up()
    await page.getByRole('button', { name: '设置' }).click()
    await expect(page.locator('.settings-panel')).toBeVisible()
    await expect(page.locator('.hover-minimap')).toHaveCount(0)

    // Also verify toggling off while modal open cleanly unmounts button, then re-enable
    const toggle = page.locator('label.settings-toggle-row').filter({ hasText: '悬停文档地图' }).locator('input[type="checkbox"]')
    await toggle.click()
    await expect(page.getByRole('button', { name: '切换文档地图' })).toHaveCount(0)
    await toggle.click()
    await page.getByRole('button', { name: '关闭设置' }).click()

    // Fail-closed test: simulate canvas getContext('2d') returning null
    await page.evaluate(() => {
      const proto = HTMLCanvasElement.prototype as unknown as {
        __origGetContext?: typeof HTMLCanvasElement.prototype.getContext
        getContext: typeof HTMLCanvasElement.prototype.getContext
      }
      proto.__origGetContext = proto.getContext
      proto.getContext = function () {
        return null
      } as typeof HTMLCanvasElement.prototype.getContext
    })
    await page.getByRole('button', { name: '切换文档地图' }).click()
    await expect(page.locator('.hover-minimap')).toHaveCount(0)

    // Restore canvas context and external reload cancellation test
    await page.evaluate(() => {
      const proto = HTMLCanvasElement.prototype as unknown as {
        __origGetContext?: typeof HTMLCanvasElement.prototype.getContext
        getContext: typeof HTMLCanvasElement.prototype.getContext
      }
      if (proto.__origGetContext) proto.getContext = proto.__origGetContext
    })
    await page.getByRole('button', { name: '切换文档地图' }).click()
    await expect(page.locator('.hover-minimap')).toBeVisible()
    const freshTrack = await page.locator('.hover-minimap-track').boundingBox()
    await page.mouse.click(freshTrack!.x + freshTrack!.width / 2, freshTrack!.y + freshTrack!.height - 6)
    await page.evaluate(() => {
      const buffers = JSON.parse(localStorage.getItem('vibenote:mock-buffers') || '[]')
      buffers[0].content = `${JSON.stringify({ formatVersion: '1.0.0', name: 'Reloaded' })}\n---block:markdown;auto=0;created=2026-12-10T01:00:00.000Z\n# Reloaded Top`
      localStorage.setItem('vibenote:mock-buffers', JSON.stringify(buffers))
      window.dispatchEvent(new CustomEvent('vibenote:buffer-changed', { detail: { path: 'minimap.txt' } }))
    })
    await expect(page.locator('.cm-line').filter({ hasText: '# Reloaded Top' })).toBeVisible()
    await page.waitForTimeout(100)
    const reloadedScrollTop = await page.evaluate(() => document.querySelector('.cm-scroller')!.scrollTop)
    expect(reloadedScrollTop).toBe(0)

    // Note switch cancellation: reload long note, click track bottom, immediately create new note -> new note stays at scrollTop 0
    await page.evaluate(val => {
      const buffers = JSON.parse(localStorage.getItem('vibenote:mock-buffers') || '[]')
      buffers[0].content = val
      localStorage.setItem('vibenote:mock-buffers', JSON.stringify(buffers))
      window.dispatchEvent(new CustomEvent('vibenote:buffer-changed', { detail: { path: 'minimap.txt' } }))
    }, makeLongNote(240))
    await expect(page.locator('.cm-line').filter({ hasText: 'Minimap Document' })).toBeVisible()
    if (!(await page.locator('.hover-minimap').isVisible())) {
      await page.getByRole('button', { name: '切换文档地图' }).click()
    }
    await expect(page.locator('.hover-minimap')).toBeVisible()
    const switchTrack = await page.locator('.hover-minimap-track').boundingBox()
    await page.mouse.click(switchTrack!.x + switchTrack!.width / 2, switchTrack!.y + switchTrack!.height - 6)
    await page.keyboard.press(`${modifier}+n`)
    await expect(page.locator('.window-title')).toHaveText('New External Note')
    await page.waitForTimeout(120)
    expect(await page.evaluate(() => document.querySelector('.cm-scroller')!.scrollTop)).toBe(0)
    expect(errors).toEqual([])
  })

  test('prioritizes existing controls and drag selection, supports keyboard, themes, narrow viewports, and reduced motion', async ({ page }) => {
    await seedAndOpen(page, makeLongNote(240), {
      theme: 'light',
      fontSize: 13,
      tabSize: 2,
      defaultLanguage: 'markdown',
      hoverMinimap: true,
    })

    // 1) Drag selection across right edge must NEVER open minimap
    const host = await page.locator('.editor-host').boundingBox()
    const lineBox = await page.locator('.cm-line').filter({ hasText: 'Minimap Document' }).first().boundingBox()
    await page.mouse.move(lineBox!.x + 20, lineBox!.y + lineBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(host!.x + host!.width - 8, host!.y + host!.height * 0.5, { steps: 10 })
    await page.waitForTimeout(160)
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await page.mouse.up()
    await page.mouse.move(host!.x + 40, host!.y + 40)

    // 2) Search panel gets pure position avoidance and Esc priority; cramped height hides minimap
    await page.keyboard.press(`${modifier}+f`)
    await expect(page.locator('.editor-search-panel')).toBeVisible()
    await openMinimapViaHover(page)
    const avoidance = await page.evaluate(() => {
      const searchRect = document.querySelector('.editor-search-panel')!.getBoundingClientRect()
      const mapRect = document.querySelector('.hover-minimap')!.getBoundingClientRect()
      const hostRect = document.querySelector('.editor-host')!.getBoundingClientRect()
      return { searchBottom: searchRect.bottom, mapTop: mapRect.top, rightGap: hostRect.right - mapRect.right }
    })
    expect(avoidance.mapTop).toBeGreaterThanOrEqual(avoidance.searchBottom + 7)
    expect(avoidance.rightGap).toBeGreaterThanOrEqual(16)
    // Cramped height below open search panel yields cleanly
    await page.setViewportSize({ width: 1280, height: 150 })
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 720 })
    // Focus inside search -> Esc closes search panel
    await page.locator('.editor-search-panel input[aria-label="搜索内容"]').focus()
    await page.keyboard.press('Escape')
    await expect(page.locator('.editor-search-panel')).toHaveCount(0)

    // Block toolbar + AI menu takes priority over minimap wake
    await page.locator('.cm-line:not(.block-delimiter-line)').first().click()
    const firstLineBox = await page.locator('.cm-line:not(.block-delimiter-line)').first().boundingBox()
    await page.mouse.move(host!.x + host!.width - 24, firstLineBox!.y + 8)
    await expect(page.locator('.block-toolbar')).toBeVisible()
    const toolbarBox = await page.locator('.block-toolbar').boundingBox()
    await page.mouse.move(toolbarBox!.x + toolbarBox!.width - 8, toolbarBox!.y + toolbarBox!.height / 2)
    await page.waitForTimeout(160)
    await expect(page.locator('.hover-minimap')).toHaveCount(0)

    // Move away so hover minimap closes cleanly before statusbar keyboard check
    await page.mouse.move(host!.x + 40, host!.y + 40)
    await expect(page.locator('.hover-minimap')).toHaveCount(0, { timeout: 1_500 })

    // 3) Keyboard access from status button + arrows + Home/End + contextual Esc back to button
    const statusButton = page.getByRole('button', { name: '切换文档地图' })
    await statusButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.hover-minimap')).toBeVisible()
    await expect(page.locator('.hover-minimap-track')).toBeFocused()
    await page.keyboard.press('End')
    await expect.poll(() => page.evaluate(() => document.querySelector('.cm-scroller')!.scrollTop)).toBeGreaterThan(200)
    await page.keyboard.press('Home')
    await expect.poll(() => page.evaluate(() => document.querySelector('.cm-scroller')!.scrollTop)).toBe(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await expect(statusButton).toBeFocused()

    // 4) Right-edge hint focus + Space + Esc
    await page.locator('.cm-line:not(.block-delimiter-line)').first().click()
    await movePointerToRightEdge(page, 54, 0.5)
    const hint = page.locator('.hover-minimap-hint')
    await expect(hint).toBeVisible()
    await hint.focus()
    await page.keyboard.press('Space')
    await expect(page.locator('.hover-minimap')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.hover-minimap')).toHaveCount(0)

    // 5) Dark theme + max font size keeps minimap width fixed (92px on desktop)
    await page.getByRole('button', { name: '设置' }).click()
    await page.locator('.settings-panel select').first().selectOption('dark')
    const fontInput = page.locator('.settings-panel input[type="number"]').first()
    await fontInput.fill('48')
    await fontInput.dispatchEvent('change')
    await page.getByRole('button', { name: '关闭设置' }).click()
    await expect(page.locator('.editor-pane.dark-theme')).toBeVisible()
    await statusButton.click()
    const bigFontWidth = await page.locator('.hover-minimap').evaluate(el => el.getBoundingClientRect().width)
    expect(bigFontWidth).toBe(92)
    await statusButton.click()

    // 6) Narrow viewport (<440px) disables passive hover wake while statusbar still opens
    await page.setViewportSize({ width: 420, height: 600 })
    await movePointerToRightEdge(page, 8, 0.5)
    await page.waitForTimeout(180)
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
    await statusButton.click()
    await expect(page.locator('.hover-minimap')).toBeVisible()
    const narrowLayout = await page.locator('.hover-minimap').evaluate(el => {
      const mapRect = el.getBoundingClientRect()
      const hostRect = document.querySelector('.editor-host')!.getBoundingClientRect()
      return { width: mapRect.width, rightGap: hostRect.right - mapRect.right }
    })
    expect(narrowLayout.width).toBe(56)
    expect(narrowLayout.rightGap).toBeGreaterThanOrEqual(16)
    await page.setViewportSize({ width: 299, height: 600 })
    await expect(page.locator('.hover-minimap')).toHaveCount(0)
  })

  test('supports touch/no-hover media and prefers-reduced-motion cleanly', async ({ browser }) => {
    const context = await browser.newContext({
      reducedMotion: 'reduce',
      hasTouch: true,
    })
    const page = await context.newPage()
    await page.emulateMedia({ reducedMotion: 'reduce', media: 'screen' })
    await seedAndOpen(page, makeLongNote(220), {
      theme: 'light',
      fontSize: 13,
      tabSize: 2,
      defaultLanguage: 'markdown',
      hoverMinimap: true,
    })

    // No-hover/touch shows right-edge hint immediately without needing mouse hover
    const touchHint = page.locator('.hover-minimap-hint')
    await expect(touchHint).toBeVisible()
    const hintStyle = await touchHint.evaluate(el => ({
      opacity: Number.parseFloat(getComputedStyle(el).opacity),
      pointerEvents: getComputedStyle(el).pointerEvents,
    }))
    expect(hintStyle.opacity).toBeGreaterThan(0.5)
    expect(hintStyle.pointerEvents).toBe('auto')
    await touchHint.click()
    await expect(page.locator('.hover-minimap')).toBeVisible()
    await page.keyboard.press('Escape')

    const statusButton = page.getByRole('button', { name: '切换文档地图' })
    await statusButton.click()
    await expect(page.locator('.hover-minimap')).toBeVisible()
    const transitionDuration = await page.locator('.hover-minimap').evaluate(el => getComputedStyle(el).transitionDuration)
    expect(transitionDuration).toBe('0s')
    await context.close()
  })

  test('renders distinct block structure, syntax tones, folded/preview states, and hover block preview cue', async ({ page }) => {
    const richNote = note([
      block('markdown', ['# 折叠归档章节', ...Array.from({ length: 14 }, (_, i) => `归档细节第 ${i + 1} 行`)].join('\n')),
      block('markdown', [
        '# 悬停地图视觉结构测试',
        '',
        'P0 优先关注：这是一个较长的中文合成段落，用来验证自动换行后会在缩略地图里真实呈现多行排版与行尾收短，而不是一条单调的灰色横线。',
        '- [x] 完成首版结构分层验证',
        '- [ ] 校验多语言 Block 渲染密度',
        '> 引用说明：保留克制的低饱和语法对比。',
        '| 维度 | 状态 | 备注 |',
        '| --- | --- | --- |',
        '| 结构 | 已对齐 | 按 Block 划分 |',
        '```ts',
        'export const ratio = 0.75',
        '```',
        `![Synthetic Card](${TINY_PNG_DATA_URL})`,
      ].join('\n')),
      block('json', JSON.stringify({
        hoverMinimap: true,
        trackWidth: 92,
        thresholds: [28, 110, 260],
        labels: { folded: '折叠', preview: '预览' },
      }, null, 2)),
      block('typescript', [
        'export function mapRegion(top: number, height: number) {',
        '  // Guard negative values cleanly',
        '  const safeTop = Math.max(0, top)',
        '  return { safeTop, height: height * 1.5 }',
        '}',
      ].join('\n')),
      block('markdown', [
        '## 预览态摘要块',
        '- 渲染后卡片内容保持稳定映射',
        '这是一段处于 Markdown 预览态的独立区块内容。',
      ].join('\n')),
      block('markdown', Array.from({ length: 120 }, (_, i) => `Tail filler line ${String(i + 1).padStart(3, '0')}`).join('\n')),
    ])

    await seedAndOpen(page, richNote, {
      theme: 'light',
      fontSize: 13,
      tabSize: 2,
      defaultLanguage: 'markdown',
      hoverMinimap: true,
      priorityLineEmphasis: true,
    })

    // Fold first block and preview fifth block
    await page.locator('.block-fold-toggle').first().click()
    await expect(page.locator('.block-fold-summary')).toHaveCount(1)

    const previewTarget = page.locator('.cm-line').filter({ hasText: '## 预览态摘要块' }).first()
    await previewTarget.scrollIntoViewIfNeeded()
    await previewTarget.click()
    const previewBox = await previewTarget.boundingBox()
    const hostBox = await page.locator('.editor-host').boundingBox()
    await page.mouse.move(hostBox!.x + hostBox!.width - 24, previewBox!.y + 8)
    await page.getByRole('button', { name: '预览模式', exact: true }).click()
    await expect(page.locator('.markdown-preview')).toHaveCount(1)

    await page.mouse.wheel(0, -1000)
    const beforeLayout = await page.evaluate(() => {
      const rect = document.querySelector('.cm-content')!.getBoundingClientRect()
      return { left: rect.left, width: rect.width }
    })

    await page.getByRole('button', { name: '切换文档地图' }).click()
    await expect(page.locator('.hover-minimap')).toBeVisible()
    await page.waitForTimeout(120)

    const openLayout = await page.evaluate(() => {
      const rect = document.querySelector('.cm-content')!.getBoundingClientRect()
      return { left: rect.left, width: rect.width }
    })
    expect(openLayout).toEqual(beforeLayout)

    // Verify canvas renders non-uniform pixel diversity across top/upper-mid/lower-mid regions
    const canvasMetrics = await page.evaluate(() => {
      const canvas = document.querySelector('.hover-minimap-canvas') as HTMLCanvasElement
      const ctx = canvas.getContext('2d')!
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const distinctColors = new Set<string>()
      const rowSignatures: number[] = []
      const stride = Math.max(1, Math.floor(canvas.height / 36))
      for (let y = 0; y < canvas.height; y += stride) {
        let nonBgSum = 0
        for (let x = 0; x < canvas.width; x += 2) {
          const offset = (y * canvas.width + x) * 4
          const r = data[offset]
          const g = data[offset + 1]
          const b = data[offset + 2]
          const a = data[offset + 3]
          if (a > 0) {
            distinctColors.add(`${r >> 4},${g >> 4},${b >> 4}`)
            nonBgSum += (r * 3 + g * 5 + b) % 97
          }
        }
        rowSignatures.push(nonBgSum)
      }
      const uniqueRowSignatures = new Set(rowSignatures).size
      return {
        distinctBucketedColors: distinctColors.size,
        uniqueRowSignatures,
      }
    })
    expect(canvasMetrics.distinctBucketedColors).toBeGreaterThanOrEqual(8)
    expect(canvasMetrics.uniqueRowSignatures).toBeGreaterThanOrEqual(10)

    // Sweep vertically along track and confirm hover preview pill tracks real block titles/badges
    const trackBox = await page.locator('.hover-minimap-track').boundingBox()
    const seenBadges = new Set<string>()
    const seenTitles: string[] = []
    for (let step = 0; step <= 24; step += 1) {
      const y = trackBox!.y + 2 + ((trackBox!.height - 6) * step) / 24
      await page.mouse.move(trackBox!.x + trackBox!.width / 2, y)
      const preview = page.locator('.hover-minimap-preview')
      if (await preview.count()) {
        const title = (await preview.locator('.hover-minimap-preview-title').textContent())?.trim() || ''
        if (title) seenTitles.push(title)
        const badgeLocator = preview.locator('.hover-minimap-preview-badge')
        if (await badgeLocator.count()) {
          const badge = (await badgeLocator.textContent())?.trim() || ''
          if (badge) seenBadges.add(badge)
        }
      }
    }

    expect(seenTitles.some(t => t.includes('折叠归档章节') || t.includes('悬停地图视觉结构测试'))).toBe(true)
    expect(seenBadges.has('折叠')).toBe(true)
    expect(seenBadges.has('JSON') || seenBadges.has('TS') || seenBadges.has('预览')).toBe(true)

    // Leaving track hides hover preview pill
    await page.mouse.move(hostBox!.x + 40, hostBox!.y + 40)
    await expect(page.locator('.hover-minimap-preview')).toHaveCount(0)
  })
})
