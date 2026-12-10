<script setup lang="ts">
import type { EditorView } from '@codemirror/view'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { blockField, isBlockFolded, isMarkdownBlockPreviewed } from '../editor/blocks'
import {
  MINIMAP_DEFAULT_ROW_PITCH,
  MINIMAP_HOVER_CLOSE_DELAY,
  MINIMAP_HOVER_OPEN_DELAY,
  analyzeMinimapLine,
  clamp,
  computeMinimapLayout,
  computeScrollMetrics,
  computeViewportMapping,
  isMarkdownFenceLine,
  minimapBlockBadge,
  minimapBlockCategory,
  scrollTopForDrag,
  scrollTopForTrackClick,
  selectRepresentativeLine,
  summarizeMinimapBlock,
  type MinimapBlockCategory,
  type MinimapLayout,
  type MinimapRichLine,
  type MinimapScrollMetrics,
  type MinimapTokenRole,
  type MinimapViewportMapping,
} from '../editor/minimapModel'

type MinimapBlockCacheEntry = {
  index: number
  from: number
  to: number
  language: string
  category: MinimapBlockCategory
  badge: string
  summaryTitle: string
  summaryMeta: string
  summaryCols: number
  lineCount: number
  folded: boolean
  preview: boolean
  startLine: number
  endLine: number
  top: number
  bottom: number
  blockEven: boolean
  isBlockStart: boolean
}

type HoveredBlockCue = {
  top: number
  title: string
  meta: string
  badge: string
}

const MAX_EXACT_BLOCK_LINES = 320
const MAX_WRAP_SUBROWS = 8

const props = defineProps<{
  view: EditorView | null
  hostElement: HTMLElement | null
  theme: 'light' | 'dark'
  fontSize: number
  priorityLineEmphasis?: boolean
  modalOpen: boolean
  searchVisible: boolean
  blockAiMenuOpen: boolean
  aiPopoverInteracting: boolean
  reloadEpoch: number
  docUpdateTick: number
  pinned: boolean
  statusTrigger: HTMLButtonElement | null
}>()

const emit = defineEmits<{
  (event: 'update:pinned', value: boolean): void
  (event: 'active-change', value: { visible: boolean; dragging: boolean; scrollingByMinimap: boolean }): void
}>()

const trackElement = ref<HTMLElement | null>(null)
const canvasElement = ref<HTMLCanvasElement | null>(null)
const hintButton = ref<HTMLButtonElement | null>(null)

const hoverOpen = ref(false)
const hintApproached = ref(false)
const dragging = ref(false)
const scrollingByMinimap = ref(false)
const measurementFailed = ref(false)
const isShortDoc = ref(true)
const hoveredBlock = ref<HoveredBlockCue | null>(null)
const layoutState = ref<MinimapLayout>(computeMinimapLayout(0, 0, 0))
const currentMapping = ref<MinimapViewportMapping>({
  valid: false,
  overflowsTrack: false,
  displayedHeight: 0,
  virtualHeight: 0,
  scaleDocToMap: 0,
  clientHeight: 0,
  windowOffset: 0,
  lensTop: 0,
  lensHeight: 0,
  lensTravel: 0,
  scrollRatio: 0,
})
const currentScrollMetrics = ref<MinimapScrollMetrics>({
  valid: false,
  realDocHeight: 0,
  maxDocScroll: 0,
  scrollTop: 0,
  scrollRatio: 0,
  isShortDoc: true,
})

let isComponentMounted = false
let measurementEpoch = 0
let structureDirty = true
let cachedDocHeight = 0
let cachedScaleDocToMap = 0
let cachedBlocks: MinimapBlockCacheEntry[] = []

let openTimer: number | null = null
let closeTimer: number | null = null
let scrollSuppressTimer: number | null = null
let redrawRaf: number | null = null
let clickConvergeRaf: number | null = null

let hostResizeObserver: ResizeObserver | null = null
let searchResizeObserver: ResizeObserver | null = null
let observedHost: HTMLElement | null = null
let observedScroller: HTMLElement | null = null
let observedContentDom: HTMLElement | null = null
let windowListenersAttached = false

let editorPointerDragging = false
let escSuppressed = false
let openedBy: 'hover' | 'hint' | 'status' | null = null
let activePointerId: number | null = null
let activeCaptureElement: HTMLElement | null = null
let dragStartClientY = 0
let dragStartLensTop = 0
let dragLensTravel = 0
let lockedMaxDocScroll = 0
let dragVirtualScrollTop = 0
let dragDidMove = false

let pendingClick: {
  anchorPos: number | null
  viewportOffset: number
  pinnedTop: boolean
  pinnedBottom: boolean
} | null = null

const panelOpen = computed(() =>
  !props.modalOpen
  && !measurementFailed.value
  && layoutState.value.valid
  && (props.pinned || hoverOpen.value || dragging.value),
)

const canShowHint = computed(() =>
  !props.modalOpen
  && !measurementFailed.value
  && layoutState.value.valid
  && !isShortDoc.value
  && !panelOpen.value,
)

const panelStyle = computed(() => ({
  top: `${layoutState.value.top}px`,
  right: `${layoutState.value.edgeInset}px`,
  bottom: `${layoutState.value.bottomInset}px`,
  width: `${layoutState.value.width}px`,
}))

const hintStyle = computed(() => ({
  right: `${layoutState.value.edgeInset + 6}px`,
  bottom: '8px',
}))

const lensStyle = computed(() => ({
  transform: `translateY(${Math.round(currentMapping.value.lensTop)}px)`,
  height: `${Math.max(0, Math.round(currentMapping.value.lensHeight))}px`,
}))

const ariaScrollPercent = computed(() =>
  Math.round(clamp(currentScrollMetrics.value.scrollRatio, 0, 1) * 100),
)

function emitActiveState() {
  emit('active-change', {
    visible: panelOpen.value,
    dragging: dragging.value,
    scrollingByMinimap: scrollingByMinimap.value,
  })
}

function clearTimers() {
  if (openTimer !== null) {
    window.clearTimeout(openTimer)
    openTimer = null
  }
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
  if (scrollSuppressTimer !== null) {
    window.clearTimeout(scrollSuppressTimer)
    scrollSuppressTimer = null
  }
}

function cancelFrames() {
  if (redrawRaf !== null) {
    window.cancelAnimationFrame(redrawRaf)
    redrawRaf = null
  }
  if (clickConvergeRaf !== null) {
    window.cancelAnimationFrame(clickConvergeRaf)
    clickConvergeRaf = null
  }
  pendingClick = null
}

function releaseDragCapture() {
  if (activeCaptureElement && activePointerId !== null) {
    try {
      if (activeCaptureElement.hasPointerCapture?.(activePointerId)) {
        activeCaptureElement.releasePointerCapture(activePointerId)
      }
    } catch {
      // Ignore already released or detached pointer capture handles.
    }
  }
  activeCaptureElement = null
  activePointerId = null
  dragging.value = false
  dragDidMove = false
  lockedMaxDocScroll = 0
}

function detachPanelRuntimeListeners() {
  if (observedScroller) {
    observedScroller.removeEventListener('scroll', onEditorScroll)
    observedScroller = null
  }
  if (observedContentDom) {
    observedContentDom.removeEventListener('load', onContentMediaSettled, true)
    observedContentDom.removeEventListener('error', onContentMediaSettled, true)
    observedContentDom = null
  }
  if (searchResizeObserver) {
    searchResizeObserver.disconnect()
    searchResizeObserver = null
  }
}

function detachHostWakeListeners() {
  if (observedHost) {
    observedHost.removeEventListener('pointermove', onHostPointerActivity)
    observedHost.removeEventListener('mouseleave', onHostMouseLeave)
    observedHost.removeEventListener('pointerdown', onHostPointerDownCapture, true)
    observedHost = null
  }
  if (hostResizeObserver) {
    hostResizeObserver.disconnect()
    hostResizeObserver = null
  }
  if (windowListenersAttached) {
    window.removeEventListener('pointerup', onWindowPointerRelease, true)
    window.removeEventListener('pointercancel', onWindowPointerRelease, true)
    window.removeEventListener('blur', onWindowBlur)
    windowListenersAttached = false
  }
}

function clearCanvasSurface() {
  const canvas = canvasElement.value
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

function cleanup() {
  measurementEpoch += 1
  clearTimers()
  cancelFrames()
  releaseDragCapture()
  detachPanelRuntimeListeners()
  detachHostWakeListeners()
  clearCanvasSurface()
  cachedBlocks = []
  cachedDocHeight = 0
  cachedScaleDocToMap = 0
  structureDirty = true
  hoverOpen.value = false
  hintApproached.value = false
  hoveredBlock.value = null
  scrollingByMinimap.value = false
  editorPointerDragging = false
  escSuppressed = false
  openedBy = null
  emitActiveState()
}

function measureSearchBottomInset(): number {
  if (!props.searchVisible || !observedHost) return 0
  const searchEl = observedHost.querySelector<HTMLElement>('.editor-search-panel')
  if (!searchEl) return 0
  const hostRect = observedHost.getBoundingClientRect()
  const searchRect = searchEl.getBoundingClientRect()
  if (searchRect.height <= 0) return 0
  return Math.max(0, searchRect.bottom - hostRect.top)
}

function refreshLayoutAndDocEligibility(): boolean {
  const host = props.hostElement
  const editor = props.view
  if (!host || !editor) {
    layoutState.value = computeMinimapLayout(0, 0, 0)
    isShortDoc.value = true
    measurementFailed.value = true
    return false
  }
  const rect = host.getBoundingClientRect()
  const scrollbarWidth = Math.max(0, editor.scrollDOM.offsetWidth - editor.scrollDOM.clientWidth)
  const layout = computeMinimapLayout(rect.width, rect.height, measureSearchBottomInset(), scrollbarWidth)
  layoutState.value = layout
  if (!layout.valid) {
    measurementFailed.value = true
    return false
  }
  try {
    const metrics = computeScrollMetrics(
      editor.contentHeight,
      editor.documentPadding.top,
      editor.documentPadding.bottom,
      editor.scrollDOM.clientHeight,
      editor.scrollDOM.scrollTop,
    )
    if (!metrics.valid) {
      measurementFailed.value = true
      return false
    }
    currentScrollMetrics.value = metrics
    isShortDoc.value = metrics.isShortDoc
    measurementFailed.value = false
    return true
  } catch {
    measurementFailed.value = true
    return false
  }
}

function isBlockingControlAtPoint(clientX: number, clientY: number, target: EventTarget | null): boolean {
  if (props.modalOpen || props.blockAiMenuOpen || props.aiPopoverInteracting) return true
  const blockingSelector = '.editor-search-panel, .block-toolbar, .block-ai-menu, .scroll-jump-button, .ai-quick-actions, .ai-suggestion-popover, .modal-backdrop'
  if (target instanceof Element && target.closest(blockingSelector)) {
    return true
  }
  const host = props.hostElement
  if (host) {
    const toolbar = host.querySelector<HTMLElement>('.block-toolbar')
    if (toolbar) {
      const rect = toolbar.getBoundingClientRect()
      if (
        clientX >= rect.left - 4
        && clientX <= rect.right + 4
        && clientY >= rect.top - 4
        && clientY <= rect.bottom + 10
      ) {
        return true
      }
    }
    const popover = host.querySelector<HTMLElement>('.ai-suggestion-popover:not(.hidden)')
    if (popover) {
      const rect = popover.getBoundingClientRect()
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return true
      }
    }
    const jump = host.querySelector<HTMLElement>('.scroll-jump-button')
    if (jump) {
      const rect = jump.getBoundingClientRect()
      if (clientX >= rect.left - 4 && clientX <= rect.right + 4 && clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
        return true
      }
    }
  }
  return false
}

function scheduleHoverOpen() {
  if (openTimer !== null) return
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
  openTimer = window.setTimeout(() => {
    openTimer = null
    if (!isComponentMounted || props.modalOpen || props.blockAiMenuOpen || props.aiPopoverInteracting || editorPointerDragging) {
      return
    }
    if (!refreshLayoutAndDocEligibility() || !layoutState.value.hoverEnabled || isShortDoc.value) {
      return
    }
    openedBy = openedBy ?? 'hover'
    hoverOpen.value = true
  }, MINIMAP_HOVER_OPEN_DELAY)
}

function cancelHoverOpen() {
  if (openTimer !== null) {
    window.clearTimeout(openTimer)
    openTimer = null
  }
}

function scheduleHoverClose() {
  cancelHoverOpen()
  if (!hoverOpen.value || props.pinned || dragging.value) return
  if (closeTimer !== null) return
  closeTimer = window.setTimeout(() => {
    closeTimer = null
    if (!dragging.value && !props.pinned) {
      hoverOpen.value = false
      if (openedBy === 'hover') openedBy = null
    }
  }, MINIMAP_HOVER_CLOSE_DELAY)
}

function cancelHoverClose() {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
}

function isInMinimapZone(event: MouseEvent, hostRect: DOMRect, width: number) {
  const { edgeInset, top, bottomInset } = layoutState.value
  const distFromRight = hostRect.right - event.clientX
  return distFromRight >= 0
    && distFromRight <= edgeInset + width
    && event.clientY >= hostRect.top + top - 4
    && event.clientY <= hostRect.bottom - bottomInset + 4
}

function onHostPointerDownCapture(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest('.hover-minimap, .hover-minimap-hint')) {
    return
  }
  if (event.target instanceof Element && event.target.closest('.cm-editor')) {
    const host = props.hostElement
    // The native scrollbar belongs to .cm-editor but can consume pointerup.
    editorPointerDragging = host !== null
      && host.getBoundingClientRect().right - event.clientX > layoutState.value.edgeInset
    cancelHoverOpen()
    hintApproached.value = false
  }
}

function onWindowPointerRelease() {
  editorPointerDragging = false
}

function onWindowBlur() {
  editorPointerDragging = false
  cancelHoverOpen()
  cancelHoverClose()
  hintApproached.value = false
  if (dragging.value) releaseDragCapture()
  hoverOpen.value = false
  if (props.pinned) emit('update:pinned', false)
  emitActiveState()
}

function onHostPointerActivity(event: MouseEvent) {
  if (event.buttons === 0) editorPointerDragging = false
  if (!isComponentMounted || props.modalOpen) return
  if (dragging.value) return
  if (event.buttons !== 0) {
    cancelHoverOpen()
    hintApproached.value = false
    return
  }
  const host = props.hostElement
  if (!host) return
  if (!refreshLayoutAndDocEligibility()) {
    cancelHoverOpen()
    hintApproached.value = false
    hoverOpen.value = false
    return
  }
  if (isBlockingControlAtPoint(event.clientX, event.clientY, event.target)) {
    cancelHoverOpen()
    hintApproached.value = false
    scheduleHoverClose()
    return
  }

  const hostRect = host.getBoundingClientRect()
  const distFromRight = hostRect.right - event.clientX

  const layout = layoutState.value
  const approachWidth = Math.max(layout.edgeInset + layout.hotZoneWidth + 32, 72)
  hintApproached.value = !isShortDoc.value
    && layout.hoverEnabled
    && distFromRight >= 0
    && distFromRight <= approachWidth
    && event.clientY >= hostRect.top + 8
    && event.clientY <= hostRect.bottom

  const insideOpenPanelZone = panelOpen.value
    && isInMinimapZone(event, hostRect, layout.width + 10)

  const insideWakeStrip = layout.hoverEnabled
    && !isShortDoc.value
    && isInMinimapZone(event, hostRect, layout.hotZoneWidth)

  if (!insideWakeStrip) {
    escSuppressed = false
  }

  if (insideOpenPanelZone || (insideWakeStrip && !escSuppressed)) {
    cancelHoverClose()
    if (!panelOpen.value) {
      scheduleHoverOpen()
    }
  } else {
    cancelHoverOpen()
    if (hoverOpen.value) {
      scheduleHoverClose()
    }
  }
}

function onHostMouseLeave() {
  cancelHoverOpen()
  escSuppressed = false
  hintApproached.value = false
  hoveredBlock.value = null
  if (hoverOpen.value && !dragging.value && !props.pinned) {
    scheduleHoverClose()
  }
}

function onPanelMouseEnter() {
  if (dragging.value || props.modalOpen) return
  cancelHoverClose()
}

function onPanelMouseLeave(event: MouseEvent) {
  if (dragging.value) return
  hoveredBlock.value = null
  const host = props.hostElement
  if (host && isInMinimapZone(event, host.getBoundingClientRect(), layoutState.value.width + 10)) {
    return
  }
  scheduleHoverClose()
}

function onContentMediaSettled() {
  if (!panelOpen.value) return
  structureDirty = true
  scheduleRedraw()
}

function onEditorScroll() {
  if (!panelOpen.value) return
  scheduleRedraw()
}

function syncPanelRuntimeListeners() {
  const editor = props.view
  const shouldListen = panelOpen.value && Boolean(editor)

  if (!shouldListen) {
    detachPanelRuntimeListeners()
    return
  }

  if (editor && observedScroller !== editor.scrollDOM) {
    if (observedScroller) observedScroller.removeEventListener('scroll', onEditorScroll)
    observedScroller = editor.scrollDOM
    observedScroller.addEventListener('scroll', onEditorScroll, { passive: true })
  }

  if (editor && observedContentDom !== editor.contentDOM) {
    if (observedContentDom) {
      observedContentDom.removeEventListener('load', onContentMediaSettled, true)
      observedContentDom.removeEventListener('error', onContentMediaSettled, true)
    }
    observedContentDom = editor.contentDOM
    observedContentDom.addEventListener('load', onContentMediaSettled, true)
    observedContentDom.addEventListener('error', onContentMediaSettled, true)
  }

  if (props.searchVisible && props.hostElement) {
    const searchEl = props.hostElement.querySelector<HTMLElement>('.editor-search-panel')
    if (searchEl && !searchResizeObserver) {
      searchResizeObserver = new ResizeObserver(() => {
        if (!isComponentMounted) return
        if (!refreshLayoutAndDocEligibility()) {
          failClosedHide()
          return
        }
        scheduleRedraw()
      })
      searchResizeObserver.observe(searchEl)
    }
  } else if (searchResizeObserver) {
    searchResizeObserver.disconnect()
    searchResizeObserver = null
  }
}

function attachHostListeners() {
  const host = props.hostElement
  if (host && observedHost !== host) {
    detachHostWakeListeners()
    observedHost = host
    host.addEventListener('pointermove', onHostPointerActivity, { passive: true })
    host.addEventListener('mouseleave', onHostMouseLeave, { passive: true })
    host.addEventListener('pointerdown', onHostPointerDownCapture, true)
    hostResizeObserver = new ResizeObserver(() => {
      if (!isComponentMounted) return
      const ok = refreshLayoutAndDocEligibility()
      if (!ok) {
        failClosedHide()
        return
      }
      if (panelOpen.value) scheduleRedraw()
    })
    hostResizeObserver.observe(host)
  }
  if (!windowListenersAttached) {
    window.addEventListener('pointerup', onWindowPointerRelease, true)
    window.addEventListener('pointercancel', onWindowPointerRelease, true)
    window.addEventListener('blur', onWindowBlur)
    windowListenersAttached = true
  }
}

function failClosedHide() {
  measurementEpoch += 1
  cancelFrames()
  clearTimers()
  releaseDragCapture()
  measurementFailed.value = true
  hoverOpen.value = false
  hintApproached.value = false
  hoveredBlock.value = null
  if (props.pinned) emit('update:pinned', false)
  clearCanvasSurface()
  emitActiveState()
}

function rebuildStructure(editor: EditorView): boolean {
  try {
    const state = editor.state
    const doc = state.doc
    const blocks = state.field(blockField, false)
    if (!blocks) {
      cachedBlocks = []
      cachedDocHeight = 0
      return false
    }

    const docPadTop = Math.max(0, editor.documentPadding.top)
    const realDocHeight = Math.max(
      1,
      editor.contentHeight - docPadTop - editor.documentPadding.bottom,
    )
    if (!Number.isFinite(realDocHeight) || realDocHeight <= 0) return false

    const nextBlocks: MinimapBlockCacheEntry[] = []
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index]
      const fromPos = clamp(block.content.from, 0, doc.length)
      const toPos = clamp(block.content.to, fromPos, doc.length)
      const startInfo = editor.lineBlockAt(fromPos)
      const endInfo = toPos === fromPos ? startInfo : editor.lineBlockAt(toPos)
      const startLine = doc.lineAt(fromPos).number
      const endLine = Math.max(startLine, doc.lineAt(toPos).number)
      const lineCount = Math.max(1, endLine - startLine + 1)
      const folded = isBlockFolded(state, block)
      const preview = isMarkdownBlockPreviewed(state, block)

      const sampleCount = Math.min(12, lineCount)
      const sampleLines: string[] = []
      for (let i = 0; i < sampleCount; i += 1) {
        sampleLines.push(doc.line(startLine + i).text)
      }
      const summary = summarizeMinimapBlock(sampleLines, block.language, lineCount, folded, preview)
      const firstMeaningful = sampleLines.find(text => text.trim() && !isMarkdownFenceLine(text)) ?? ''
      const summaryCols = analyzeMinimapLine(firstMeaningful, block.language).visualCols

      const top = Math.max(0, startInfo.top - docPadTop)
      const bottom = Math.max(top + 8, endInfo.bottom - docPadTop)

      nextBlocks.push({
        index,
        from: fromPos,
        to: toPos,
        language: block.language,
        category: minimapBlockCategory(block.language),
        badge: minimapBlockBadge(block.language, folded, preview),
        summaryTitle: summary.title,
        summaryMeta: summary.meta,
        summaryCols,
        lineCount,
        folded,
        preview,
        startLine,
        endLine,
        top,
        bottom,
        blockEven: index % 2 === 0,
        isBlockStart: index > 0,
      })
    }
    cachedBlocks = nextBlocks
    cachedDocHeight = realDocHeight
    structureDirty = false
    return true
  } catch {
    cachedBlocks = []
    cachedDocHeight = 0
    return false
  }
}

type MinimapPalette = ReturnType<typeof readThemePalette>

function readThemePalette() {
  const host = props.hostElement || document.documentElement
  const computed = getComputedStyle(host)
  const get = (token: string, fallback: string) => computed.getPropertyValue(token).trim() || fallback
  const dark = props.theme === 'dark'
  return {
    blockEvenBg: get('--surface-editor', dark ? '#1a1e26' : '#fbfcfe'),
    blockOddBg: get('--surface-block-alt', dark ? '#202631' : '#eef5f1'),
    gutterEvenBg: get('--surface-gutter-even', dark ? '#171b22' : '#f1f4f8'),
    gutterOddBg: get('--surface-gutter-odd', dark ? '#1c222d' : '#e6efe9'),
    codeSurfaceBg: get('--surface-soft', dark ? '#242b38' : '#edf2f8'),
    controlBg: get('--surface-control', dark ? '#242933' : '#f8fafc'),
    activeBlockBg: get('--accent-tint', dark ? '#2d3752' : '#e6ecfa'),
    line: get('--line', dark ? '#384152' : '#dce3ec'),
    lineSoft: get('--line-soft', dark ? '#2d3442' : '#e8edf2'),
    ink: get('--ink', dark ? '#e2e8f0' : '#1e293b'),
    inkSoft: get('--ink-soft', dark ? '#bec7d5' : '#475569'),
    muted: get('--muted', dark ? '#8d99ab' : '#64748b'),
    faint: get('--faint', dark ? '#5d697d' : '#9aa6b8'),
    accent: get('--accent', dark ? '#7e9cf2' : '#4b68cf'),
    mention: get('--mention-ink', dark ? '#a5b4fc' : '#5850ec'),
    success: get('--success', dark ? '#4ade80' : '#2f855a'),
    tokKeyword: dark ? 'oklch(80% 0.11 292)' : 'oklch(48% 0.13 292)',
    tokKey: dark ? 'oklch(78% 0.1 252)' : 'oklch(45% 0.11 252)',
    tokString: dark ? 'oklch(78% 0.09 164)' : 'oklch(42% 0.1 164)',
    tokNumber: dark ? 'oklch(80% 0.1 70)' : 'oklch(48% 0.11 58)',
    tokLink: dark ? 'oklch(80% 0.075 252)' : 'oklch(43% 0.08 252)',
    priority: [
      {
        mark: dark ? 'oklch(76% 0.1 25)' : 'oklch(50% 0.13 27)',
        row: dark ? 'oklch(70% 0.17 24 / 0.22)' : 'oklch(55% 0.2 24 / 0.18)',
      },
      {
        mark: dark ? 'oklch(78% 0.09 75)' : 'oklch(54% 0.105 65)',
        row: dark ? 'oklch(76% 0.13 78 / 0.20)' : 'oklch(68% 0.15 78 / 0.16)',
      },
      {
        mark: dark ? 'oklch(76% 0.07 250)' : 'oklch(48% 0.085 250)',
        row: dark ? 'oklch(70% 0.11 255 / 0.18)' : 'oklch(55% 0.13 255 / 0.14)',
      },
      {
        mark: dark ? 'oklch(72% 0.03 245)' : 'oklch(50% 0.035 245)',
        row: dark ? 'oklch(68% 0.025 245 / 0.12)' : 'oklch(60% 0.02 245 / 0.10)',
      },
    ],
  }
}

function tokenStyleForRole(
  role: MinimapTokenRole,
  palette: MinimapPalette,
  category: MinimapBlockCategory,
  inPreview: boolean,
): { color: string; alpha: number } {
  switch (role) {
    case 'heading':
      return { color: palette.ink, alpha: 0.86 }
    case 'delimiter':
    case 'fence':
      return { color: palette.faint, alpha: 0.65 }
    case 'quote':
      return { color: palette.inkSoft, alpha: 0.6 }
    case 'keyword':
      return { color: palette.tokKeyword, alpha: 0.85 }
    case 'key':
      return { color: palette.tokKey, alpha: 0.88 }
    case 'string':
      return { color: palette.tokString, alpha: 0.82 }
    case 'number':
      return { color: palette.tokNumber, alpha: 0.84 }
    case 'comment':
      return { color: palette.faint, alpha: 0.72 }
    case 'mention':
      return { color: palette.mention, alpha: 0.88 }
    case 'link':
      return { color: palette.tokLink, alpha: 0.84 }
    case 'priority-p0':
      return { color: palette.priority[0].mark, alpha: 0.96 }
    case 'priority-p1':
      return { color: palette.priority[1].mark, alpha: 0.94 }
    case 'priority-p2':
      return { color: palette.priority[2].mark, alpha: 0.92 }
    case 'priority-p3':
      return { color: palette.priority[3].mark, alpha: 0.88 }
    default:
      if (category === 'code' || category === 'data' || category === 'math') {
        return { color: palette.inkSoft, alpha: 0.64 }
      }
      return { color: inPreview ? palette.inkSoft : palette.muted, alpha: inPreview ? 0.66 : 0.62 }
  }
}

function drawImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  palette: MinimapPalette,
) {
  const cardW = Math.max(14, Math.round(width * 0.68))
  const cardH = Math.round(clamp(height - 2, 5, 44))
  const cardY = Math.round(y + Math.max(0.5, (height - cardH) * 0.5))
  ctx.globalAlpha = 0.42
  ctx.fillStyle = palette.activeBlockBg
  ctx.fillRect(x, cardY, cardW, cardH)
  ctx.globalAlpha = 0.72
  ctx.strokeStyle = palette.muted
  ctx.lineWidth = 1
  ctx.strokeRect(x + 0.5, cardY + 0.5, cardW - 1, Math.max(2, cardH - 1))
  if (cardH >= 11 && cardW >= 18) {
    ctx.globalAlpha = 0.58
    ctx.beginPath()
    ctx.arc(x + 6, cardY + 5, 1.5, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(x + 4, cardY + cardH - 3)
    ctx.lineTo(x + cardW * 0.42, cardY + cardH * 0.48)
    ctx.lineTo(x + cardW * 0.66, cardY + cardH * 0.72)
    ctx.lineTo(x + cardW * 0.84, cardY + cardH * 0.56)
    ctx.lineTo(x + cardW - 3, cardY + cardH - 3)
    ctx.stroke()
  }
}

function drawRichLine(
  ctx: CanvasRenderingContext2D,
  rich: MinimapRichLine,
  lineY: number,
  lineH: number,
  params: {
    railWidth: number
    drawX: number
    drawWidth: number
    cssHeight: number
    charsPerRow: number
    palette: MinimapPalette
    category: MinimapBlockCategory
    inFence: boolean
    inPreview: boolean
    priorityEmphasis: boolean
    allowMultiRow: boolean
  },
) {
  const {
    railWidth,
    drawX,
    drawWidth,
    cssHeight,
    charsPerRow,
    palette,
    category,
    inFence,
    inPreview,
    priorityEmphasis,
    allowMultiRow,
  } = params

  if (lineY + lineH < -2 || lineY > cssHeight + 2) return

  if (rich.kind === 'image') {
    drawImagePlaceholder(ctx, drawX, lineY, drawWidth, lineH, palette)
    return
  }

  if (rich.kind === 'fence') {
    ctx.globalAlpha = 0.62
    ctx.fillStyle = palette.faint
    ctx.fillRect(drawX, Math.round(lineY + lineH * 0.5), Math.max(10, drawWidth * 0.5), 1)
    return
  }

  if (rich.kind === 'delimiter') {
    ctx.globalAlpha = 0.72
    ctx.fillStyle = palette.line
    ctx.fillRect(drawX, Math.round(lineY + lineH * 0.5), Math.max(12, drawWidth * 0.88), 1)
    return
  }

  if (rich.kind === 'empty') return

  if (inFence) {
    ctx.globalAlpha = 0.52
    ctx.fillStyle = palette.codeSurfaceBg
    ctx.fillRect(drawX - 1, lineY, drawWidth + 2, lineH)
    ctx.globalAlpha = 0.78
    ctx.fillStyle = palette.line
    ctx.fillRect(drawX - 1, lineY, 1.5, lineH)
  }

  if (rich.priority !== null) {
    const pStyle = palette.priority[rich.priority]
    if (priorityEmphasis) {
      ctx.globalAlpha = 0.92
      ctx.fillStyle = pStyle.row
      ctx.fillRect(drawX - 1, lineY, drawWidth + 2, lineH)
    }
    ctx.globalAlpha = 0.95
    ctx.fillStyle = pStyle.mark
    ctx.fillRect(1, Math.round(lineY + 0.5), Math.max(2, railWidth - 2), clamp(lineH - 1, 2, 4))
  }

  const indentPx = Math.min(drawWidth * 0.34, (rich.indentCols / charsPerRow) * drawWidth)

  if (rich.kind === 'quote') {
    ctx.globalAlpha = 0.78
    ctx.fillStyle = palette.muted
    ctx.fillRect(drawX + indentPx, lineY + 0.5, 1.5, Math.max(2, lineH - 1))
  } else if (rich.kind === 'task-open' || rich.kind === 'task-done') {
    const boxY = Math.round(lineY + Math.max(0.5, (Math.min(lineH, 4) - 2.5) * 0.5))
    const boxX = Math.round(drawX + indentPx)
    if (rich.kind === 'task-done') {
      ctx.globalAlpha = 0.88
      ctx.fillStyle = palette.success
      ctx.fillRect(boxX, boxY, 2.5, 2.5)
    } else {
      ctx.globalAlpha = 0.78
      ctx.strokeStyle = palette.muted
      ctx.lineWidth = 0.9
      ctx.strokeRect(boxX + 0.25, boxY + 0.25, 2.2, 2.2)
    }
  } else if (rich.kind === 'list') {
    ctx.globalAlpha = 0.75
    ctx.fillStyle = palette.inkSoft
    ctx.fillRect(Math.round(drawX + indentPx + 0.5), Math.round(lineY + 0.8), 1.8, 1.8)
  }

  const totalCols = Math.max(1, rich.visualCols)
  const visualRows = allowMultiRow && lineH >= 4.2 && totalCols > charsPerRow
    ? clamp(Math.ceil(totalCols / charsPerRow), 1, Math.min(MAX_WRAP_SUBROWS, Math.max(1, Math.floor(lineH / 1.8))))
    : 1

  const subRowStep = lineH / visualRows
  const barH = rich.kind === 'heading'
    ? (rich.headingLevel <= 1 ? 2.8 : rich.headingLevel === 2 ? 2.3 : 1.9)
    : clamp(subRowStep * 0.56, 1.35, 2.15)
  const effectiveCategory: MinimapBlockCategory = inFence ? 'code' : category

  for (let rowIdx = 0; rowIdx < visualRows; rowIdx += 1) {
    const rowStartCol = rowIdx * charsPerRow
    const rowEndCol = rowStartCol + charsPerRow
    const rowY = lineY + rowIdx * subRowStep + Math.max(0.2, (subRowStep - barH) * 0.45)
    if (rowY + barH < -1 || rowY > cssHeight + 1) continue

    for (let r = 0; r < rich.runs.length; r += 1) {
      const run = rich.runs[r]
      if (run.endCol <= rowStartCol || run.startCol >= rowEndCol) continue
      const clippedStart = Math.max(run.startCol, rowStartCol) - rowStartCol
      const clippedEnd = Math.min(run.endCol, rowEndCol) - rowStartCol
      if (clippedEnd <= clippedStart) continue

      const x = drawX + (clippedStart / charsPerRow) * drawWidth
      const w = Math.max(2, ((clippedEnd - clippedStart) / charsPerRow) * drawWidth)
      const clampedW = Math.min(w, Math.max(1, drawX + drawWidth - x))
      if (clampedW <= 0.5) continue

      const style = tokenStyleForRole(run.role, palette, effectiveCategory, inPreview)
      ctx.globalAlpha = style.alpha
      ctx.fillStyle = style.color
      ctx.fillRect(x, rowY, clampedW, barH)
    }
  }

  if (rich.kind === 'heading' && rich.headingLevel === 1) {
    ctx.globalAlpha = 0.72
    ctx.fillStyle = palette.line
    ctx.fillRect(drawX, Math.min(cssHeight - 1, Math.round(lineY + barH + 1.5)), drawWidth * 0.86, 1)
  }
}

function drawBlockBadge(
  ctx: CanvasRenderingContext2D,
  badge: string,
  visibleTop: number,
  visibleBottom: number,
  cssWidth: number,
  palette: MinimapPalette,
) {
  const height = visibleBottom - visibleTop
  if (!badge || height < 15 || cssWidth < 56) return

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, visibleTop, cssWidth, height)
  ctx.clip()

  ctx.font = '600 7px ui-monospace, SFMono-Regular, Menlo, sans-serif'
  const textWidth = ctx.measureText(badge).width
  const padX = 3.5
  const pillW = Math.round(textWidth + padX * 2)
  const pillH = 10
  const pillX = Math.max(8, Math.round(cssWidth - pillW - 4))
  const pillY = Math.round(visibleTop + 2.5)

  ctx.globalAlpha = 0.78
  ctx.fillStyle = palette.controlBg
  ctx.fillRect(pillX, pillY, pillW, pillH)
  ctx.globalAlpha = 0.72
  ctx.strokeStyle = palette.line
  ctx.lineWidth = 0.8
  ctx.strokeRect(pillX + 0.4, pillY + 0.4, pillW - 0.8, pillH - 0.8)

  ctx.globalAlpha = 0.92
  ctx.fillStyle = palette.muted
  ctx.textBaseline = 'middle'
  ctx.fillText(badge, pillX + padX, pillY + pillH / 2 + 0.3)
  ctx.restore()
}

function drawCanvasFrame() {
  const editor = props.view
  const host = props.hostElement
  const canvas = canvasElement.value
  const track = trackElement.value
  if (!editor || !host || !canvas || !track || !panelOpen.value) return

  if (!refreshLayoutAndDocEligibility()) {
    failClosedHide()
    return
  }

  if (
    !dragging.value
    && (structureDirty || cachedBlocks.length === 0 || Math.abs(cachedDocHeight - currentScrollMetrics.value.realDocHeight) > 1)
  ) {
    if (!rebuildStructure(editor)) {
      failClosedHide()
      return
    }
  }

  const ctx = canvas.getContext('2d')
  if (!ctx) {
    failClosedHide()
    return
  }

  const layout = layoutState.value
  const metrics = currentScrollMetrics.value
  const effectiveScrollTop = dragging.value && lockedMaxDocScroll > 0 && metrics.maxDocScroll > 0
    ? clamp((dragVirtualScrollTop / lockedMaxDocScroll) * metrics.maxDocScroll, 0, metrics.maxDocScroll)
    : metrics.scrollTop

  const lineHeightPx = Math.max(12, props.fontSize * 1.36)
  const mapContentHeight = Math.max(
    MINIMAP_DEFAULT_ROW_PITCH * 2,
    (metrics.realDocHeight / lineHeightPx) * MINIMAP_DEFAULT_ROW_PITCH,
  )

  const mapping = computeViewportMapping({
    trackHeight: layout.trackHeight,
    mapContentHeight,
    realDocHeight: metrics.realDocHeight,
    clientHeight: editor.scrollDOM.clientHeight,
    maxDocScroll: metrics.maxDocScroll,
    scrollTop: effectiveScrollTop,
  })
  if (!mapping.valid) {
    failClosedHide()
    return
  }
  currentMapping.value = mapping

  const cssWidth = Math.max(1, track.clientWidth || layout.width - 2)
  const cssHeight = Math.max(1, track.clientHeight || layout.trackHeight)
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const targetWidth = Math.round(cssWidth * dpr)
  const targetHeight = Math.round(cssHeight * dpr)
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth
    canvas.height = targetHeight
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, cssWidth, cssHeight)

  const palette = readThemePalette()
  const scaleDocToMap = mapContentHeight / Math.max(1, cachedDocHeight || metrics.realDocHeight)
  cachedScaleDocToMap = scaleDocToMap
  const docPadTop = Math.max(0, editor.documentPadding.top)
  const windowTop = mapping.windowOffset
  const windowBottom = windowTop + cssHeight
  const railWidth = cssWidth >= 54 ? 5 : 3
  const drawX = railWidth + 3
  const drawWidth = Math.max(8, cssWidth - drawX - 4)
  const doc = editor.state.doc
  const cursorHead = editor.state.selection.main.head
  const editorContentWidth = Math.max(240, editor.contentDOM?.clientWidth || 720)
  const approxCharAdvance = Math.max(6, props.fontSize * 0.58)
  const charsPerRow = clamp(Math.floor((editorContentWidth - 28) / approxCharAdvance), 34, 108)
  const priorityEmphasis = Boolean(props.priorityLineEmphasis)

  for (let i = 0; i < cachedBlocks.length; i += 1) {
    const block = cachedBlocks[i]
    const blockMapTop = block.top * scaleDocToMap
    const blockMapBottom = Math.max(blockMapTop + (block.folded ? 7 : 4), block.bottom * scaleDocToMap)
    if (blockMapBottom < windowTop || blockMapTop > windowBottom) continue

    const visibleTop = Math.max(0, blockMapTop - windowTop)
    const visibleBottom = Math.min(cssHeight, blockMapBottom - windowTop)
    const visibleHeight = Math.max(1, visibleBottom - visibleTop)
    const isActiveBlock = cursorHead >= block.from && cursorHead <= block.to

    // Block body surface + quiet translucent container differentiation
    ctx.globalAlpha = block.blockEven ? 0.14 : 0.42
    ctx.fillStyle = block.blockEven ? palette.blockEvenBg : palette.blockOddBg
    ctx.fillRect(railWidth + 1, visibleTop, Math.max(1, cssWidth - railWidth - 1), visibleHeight)

    if (block.category === 'code' || block.category === 'data' || block.category === 'math') {
      ctx.globalAlpha = block.blockEven ? 0.24 : 0.30
      ctx.fillStyle = palette.codeSurfaceBg
      ctx.fillRect(railWidth + 1, visibleTop, Math.max(1, cssWidth - railWidth - 1), visibleHeight)
    } else if (block.preview) {
      ctx.globalAlpha = 0.08
      ctx.fillStyle = palette.accent
      ctx.fillRect(railWidth + 1, visibleTop, Math.max(1, cssWidth - railWidth - 1), visibleHeight)
    }

    if (isActiveBlock) {
      ctx.globalAlpha = 0.15
      ctx.fillStyle = palette.activeBlockBg
      ctx.fillRect(railWidth + 1, visibleTop, Math.max(1, cssWidth - railWidth - 1), visibleHeight)
    }

    // Mini gutter mirroring Vibenote's left block gutter
    ctx.globalAlpha = 0.48
    ctx.fillStyle = block.blockEven ? palette.gutterEvenBg : palette.gutterOddBg
    ctx.fillRect(0, visibleTop, railWidth, visibleHeight)

    if (block.preview) {
      ctx.globalAlpha = 0.6
      ctx.fillStyle = palette.accent
      ctx.fillRect(1, visibleTop, Math.max(1.5, railWidth - 2), visibleHeight)
    } else if (block.category !== 'prose') {
      ctx.globalAlpha = 0.62
      ctx.fillStyle = block.category === 'code'
        ? palette.tokKeyword
        : block.category === 'data'
          ? palette.tokString
          : palette.tokNumber
      ctx.fillRect(1, visibleTop, Math.max(1.5, railWidth - 2), visibleHeight)
    }

    if (isActiveBlock) {
      ctx.globalAlpha = 0.92
      ctx.fillStyle = palette.accent
      ctx.fillRect(0, visibleTop, 2, visibleHeight)
    }

    ctx.globalAlpha = 0.72
    ctx.fillStyle = palette.lineSoft
    ctx.fillRect(railWidth, visibleTop, 1, visibleHeight)

    if (block.isBlockStart && blockMapTop >= windowTop - 1 && blockMapTop <= windowBottom + 1) {
      ctx.globalAlpha = 0.96
      ctx.fillStyle = palette.line
      ctx.fillRect(0, Math.round(blockMapTop - windowTop), cssWidth, 1.5)
    }

    if (block.folded) {
      const capH = clamp(visibleHeight - 2, 5, 11)
      const capY = Math.round(visibleTop + Math.max(0.5, (visibleHeight - capH) * 0.5))
      ctx.globalAlpha = 0.85
      ctx.fillStyle = palette.controlBg
      ctx.fillRect(drawX - 1, capY, drawWidth + 2, capH)
      ctx.globalAlpha = 0.8
      ctx.strokeStyle = palette.line
      ctx.lineWidth = 0.8
      ctx.strokeRect(drawX - 0.5, capY + 0.5, drawWidth + 1, Math.max(2, capH - 1))

      // Tiny folded chevron + proportional summary bar + count marker
      const midY = capY + capH * 0.5
      ctx.globalAlpha = 0.86
      ctx.fillStyle = palette.inkSoft
      ctx.beginPath()
      ctx.moveTo(drawX + 1.5, midY - 2)
      ctx.lineTo(drawX + 4, midY)
      ctx.lineTo(drawX + 1.5, midY + 2)
      ctx.closePath()
      ctx.fill()

      const ratio = clamp(block.summaryCols / charsPerRow, 0.24, 0.58)
      const barW = Math.max(8, drawWidth * ratio)
      ctx.globalAlpha = 0.82
      ctx.fillRect(drawX + 6, Math.round(midY - 1), barW, 2)

      drawBlockBadge(ctx, block.badge, visibleTop, visibleBottom, cssWidth, palette)
      continue
    }

    const totalLines = Math.max(1, block.endLine - block.startLine + 1)
    const blockMapHeight = Math.max(4, blockMapBottom - blockMapTop)

    let firstLine = block.startLine
    let lastLine = block.endLine
    if (totalLines > 40) {
      const queryTopY = clamp(Math.max(block.top, windowTop / scaleDocToMap), block.top, block.bottom) + docPadTop
      const queryBottomY = clamp(Math.min(block.bottom, windowBottom / scaleDocToMap), block.top, block.bottom) + docPadTop
      try {
        const startPosInfo = editor.lineBlockAtHeight(queryTopY)
        const endPosInfo = editor.lineBlockAtHeight(queryBottomY)
        firstLine = clamp(doc.lineAt(startPosInfo.from).number - 1, block.startLine, block.endLine)
        lastLine = clamp(doc.lineAt(endPosInfo.from).number + 1, firstLine, block.endLine)
      } catch {
        const startFrac = clamp((windowTop - blockMapTop) / blockMapHeight, 0, 1)
        const endFrac = clamp((windowBottom - blockMapTop) / blockMapHeight, 0, 1)
        firstLine = block.startLine + Math.floor(startFrac * totalLines)
        lastLine = Math.min(block.endLine, block.startLine + Math.ceil(endFrac * totalLines))
      }
    }

    let inFence = false
    if (block.language === 'markdown' && firstLine > block.startLine) {
      const scanStart = Math.max(block.startLine, firstLine - 80)
      for (let ln = scanStart; ln < firstLine; ln += 1) {
        if (isMarkdownFenceLine(doc.line(ln).text)) {
          inFence = !inFence
        }
      }
    }

    const sliceLines = Math.max(1, lastLine - firstLine + 1)
    if (sliceLines <= MAX_EXACT_BLOCK_LINES && !block.preview) {
      for (let lineNo = firstLine; lineNo <= lastLine; lineNo += 1) {
        if (lineNo < 1 || lineNo > doc.lines) continue
        const line = doc.line(lineNo)
        const lineText = line.text
        const isFence = block.language === 'markdown' && isMarkdownFenceLine(lineText)
        const lineBlock = editor.lineBlockAt(line.from)
        const lineY = (lineBlock.top - docPadTop) * scaleDocToMap - windowTop
        const lineH = Math.max(1.5, lineBlock.height * scaleDocToMap)
        const rich = analyzeMinimapLine(lineText, block.language, { inFence })
        drawRichLine(ctx, rich, lineY, lineH, {
          railWidth,
          drawX,
          drawWidth,
          cssHeight,
          charsPerRow,
          palette,
          category: block.category,
          inFence: inFence && !isFence,
          inPreview: false,
          priorityEmphasis,
          allowMultiRow: true,
        })
        if (isFence) {
          inFence = !inFence
        }
      }
    } else {
      const maxSlots = Math.max(1, Math.ceil(visibleHeight / MINIMAP_DEFAULT_ROW_PITCH))
      const step = Math.max(1, Math.ceil(sliceLines / maxSlots))
      for (let lineNo = firstLine; lineNo <= lastLine; lineNo += step) {
        if (lineNo < 1 || lineNo > doc.lines) continue
        const bucketEnd = Math.min(lastLine, lineNo + step - 1)
        const bucketTexts: string[] = []
        for (let b = lineNo; b <= bucketEnd; b += 1) {
          bucketTexts.push(doc.line(b).text)
        }
        const selected = selectRepresentativeLine(bucketTexts, block.language, inFence)
        const selectedLineNo = lineNo + selected.offset
        const lineProgress = (selectedLineNo - block.startLine) / Math.max(1, totalLines)
        const slotY = blockMapTop + lineProgress * blockMapHeight - windowTop
        const slotH = selected.rich.kind === 'image'
          ? clamp((blockMapHeight / Math.max(1, totalLines)) * (block.preview ? 2 : 1.4), 6, 36)
          : block.preview && selected.rich.visualCols > charsPerRow
            ? clamp(Math.ceil(selected.rich.visualCols / charsPerRow) * 2.1, 2.2, 12)
            : clamp((blockMapHeight / Math.max(1, totalLines)) * step, 1.8, 3.2)

        drawRichLine(ctx, selected.rich, slotY, slotH, {
          railWidth,
          drawX,
          drawWidth,
          cssHeight,
          charsPerRow,
          palette,
          category: block.category,
          inFence: selected.fenceAtSelected && selected.rich.kind !== 'fence',
          inPreview: block.preview,
          priorityEmphasis,
          allowMultiRow: block.preview,
        })
        inFence = selected.inFenceAfter
      }
    }

    drawBlockBadge(ctx, block.badge, visibleTop, visibleBottom, cssWidth, palette)
  }
  ctx.globalAlpha = 1
}

function scheduleRedraw() {
  if (!isComponentMounted || !panelOpen.value) return
  if (redrawRaf !== null) return
  const epoch = measurementEpoch
  redrawRaf = window.requestAnimationFrame(() => {
    redrawRaf = null
    if (epoch !== measurementEpoch || !isComponentMounted || !panelOpen.value) return
    drawCanvasFrame()
  })
}

function applyMinimapScroll(editor: EditorView, nextScrollTop: number) {
  scrollingByMinimap.value = true
  emitActiveState()
  editor.scrollDOM.scrollTop = nextScrollTop
  if (scrollSuppressTimer !== null) window.clearTimeout(scrollSuppressTimer)
  scrollSuppressTimer = window.setTimeout(() => {
    scrollSuppressTimer = null
    scrollingByMinimap.value = false
    emitActiveState()
  }, 160)
}

function scheduleClickConvergence() {
  if (clickConvergeRaf !== null) {
    window.cancelAnimationFrame(clickConvergeRaf)
    clickConvergeRaf = null
  }
  const captured = pendingClick
  if (!captured) return
  const epoch = measurementEpoch
  clickConvergeRaf = window.requestAnimationFrame(() => {
    clickConvergeRaf = null
    if (epoch !== measurementEpoch || !isComponentMounted || !panelOpen.value || props.modalOpen || dragging.value) {
      return
    }
    const editor = props.view
    if (!editor) return
    const settled = computeScrollMetrics(
      editor.contentHeight,
      editor.documentPadding.top,
      editor.documentPadding.bottom,
      editor.scrollDOM.clientHeight,
      editor.scrollDOM.scrollTop,
    )
    if (!settled.valid) {
      failClosedHide()
      return
    }
    if (captured.pinnedBottom) {
      if (Math.abs(editor.scrollDOM.scrollTop - settled.maxDocScroll) > 2) {
        applyMinimapScroll(editor, settled.maxDocScroll)
      }
    } else if (captured.pinnedTop) {
      if (editor.scrollDOM.scrollTop > 2) {
        applyMinimapScroll(editor, 0)
      }
    } else if (captured.anchorPos !== null) {
      try {
        const clampedPos = clamp(captured.anchorPos, 0, editor.state.doc.length)
        const blockInfo = editor.lineBlockAt(clampedPos)
        const target = clamp(blockInfo.top - captured.viewportOffset, 0, settled.maxDocScroll)
        if (Math.abs(target - editor.scrollDOM.scrollTop) > 4) {
          applyMinimapScroll(editor, target)
        }
      } catch {
        failClosedHide()
      }
    }
    pendingClick = null
    scheduleRedraw()
  })
}

function onTrackPointerDown(event: PointerEvent) {
  if (event.button !== 0 || props.modalOpen) return
  const editor = props.view
  const track = trackElement.value
  if (!editor || !track) return
  event.preventDefault()

  if (!refreshLayoutAndDocEligibility()) {
    failClosedHide()
    return
  }

  drawCanvasFrame()
  const metrics = currentScrollMetrics.value
  const mapping = currentMapping.value
  if (!metrics.valid || !mapping.valid) {
    failClosedHide()
    return
  }
  if (metrics.maxDocScroll <= 0 || mapping.lensTravel <= 0) return

  const trackRect = track.getBoundingClientRect()
  const trackY = clamp(event.clientY - trackRect.top, 0, mapping.displayedHeight)
  const insideLens = trackY >= mapping.lensTop && trackY <= mapping.lensTop + mapping.lensHeight

  let startLensTop = mapping.lensTop
  if (!insideLens) {
    const targetScroll = scrollTopForTrackClick(trackY, mapping, metrics.maxDocScroll)
    const pinnedBottom = targetScroll >= metrics.maxDocScroll - 2
    const pinnedTop = targetScroll <= 2
    let anchorPos: number | null = null
    let viewportOffset = 0
    if (!pinnedTop && !pinnedBottom) {
      try {
        const docPadTop = Math.max(0, editor.documentPadding.top)
        const probeY = clamp(targetScroll + editor.scrollDOM.clientHeight * 0.5, 0, Math.max(0, metrics.realDocHeight - 1)) + docPadTop
        const info = editor.lineBlockAtHeight(probeY)
        anchorPos = clamp(info.from, 0, editor.state.doc.length)
        viewportOffset = info.top - targetScroll
      } catch {
        failClosedHide()
        return
      }
    }
    pendingClick = { anchorPos, viewportOffset, pinnedTop, pinnedBottom }
    applyMinimapScroll(editor, targetScroll)
    startLensTop = (targetScroll / metrics.maxDocScroll) * mapping.lensTravel
    dragVirtualScrollTop = targetScroll
    scheduleRedraw()
  } else {
    pendingClick = null
    dragVirtualScrollTop = metrics.scrollTop
  }

  dragging.value = true
  dragDidMove = false
  dragStartClientY = event.clientY
  dragStartLensTop = startLensTop
  dragLensTravel = mapping.lensTravel
  lockedMaxDocScroll = metrics.maxDocScroll
  activePointerId = event.pointerId
  activeCaptureElement = track
  try {
    track.setPointerCapture(event.pointerId)
  } catch {
    // Allow fallback drag events if pointer capture is unavailable.
  }
  emitActiveState()
}

function updateHoveredBlockFromClientY(clientY: number) {
  const track = trackElement.value
  if (
    !track
    || !panelOpen.value
    || props.modalOpen
    || layoutState.value.width < 64
    || cachedBlocks.length === 0
    || cachedScaleDocToMap <= 0
  ) {
    hoveredBlock.value = null
    return
  }

  const trackRect = track.getBoundingClientRect()
  const trackY = clamp(clientY - trackRect.top, 0, Math.max(1, trackRect.height))
  const mapY = currentMapping.value.windowOffset + trackY

  let matched = cachedBlocks.find(block => {
    const blockMapTop = block.top * cachedScaleDocToMap
    const blockMapBottom = Math.max(blockMapTop + (block.folded ? 7 : 4), block.bottom * cachedScaleDocToMap)
    return mapY >= blockMapTop - 1 && mapY <= blockMapBottom + 1
  })
  if (!matched && mapY > (cachedBlocks[cachedBlocks.length - 1]?.bottom ?? 0) * cachedScaleDocToMap) {
    matched = cachedBlocks[cachedBlocks.length - 1]
  }
  if (!matched) {
    hoveredBlock.value = null
    return
  }

  hoveredBlock.value = {
    top: Math.round(clamp(trackY - 16, 6, Math.max(6, layoutState.value.trackHeight - 44))),
    title: matched.summaryTitle,
    meta: matched.summaryMeta,
    badge: matched.badge,
  }
}

function onTrackPointerLeave() {
  if (!dragging.value) {
    hoveredBlock.value = null
  }
}

function onTrackPointerMove(event: PointerEvent) {
  if (!panelOpen.value || props.modalOpen) return
  updateHoveredBlockFromClientY(event.clientY)
  if (!dragging.value || event.pointerId !== activePointerId) return
  const editor = props.view
  if (!editor) {
    releaseDragCapture()
    return
  }
  const deltaY = event.clientY - dragStartClientY
  if (Math.abs(deltaY) > 2) {
    dragDidMove = true
    pendingClick = null
    if (clickConvergeRaf !== null) {
      window.cancelAnimationFrame(clickConvergeRaf)
      clickConvergeRaf = null
    }
  }
  const nextScroll = scrollTopForDrag(dragStartLensTop, deltaY, dragLensTravel, lockedMaxDocScroll)
  dragVirtualScrollTop = nextScroll
  applyMinimapScroll(editor, nextScroll)
  scheduleRedraw()
}

function onTrackPointerUp(event: PointerEvent) {
  if (!dragging.value) return
  if (activePointerId !== null && event.pointerId !== activePointerId) return
  const shouldConvergeClick = !dragDidMove && pendingClick !== null
  releaseDragCapture()
  structureDirty = true
  emitActiveState()
  if (shouldConvergeClick) {
    scheduleClickConvergence()
  } else {
    scheduleRedraw()
  }

  const host = props.hostElement
  if (host && !isInMinimapZone(event, host.getBoundingClientRect(), layoutState.value.width + 10)) {
    scheduleHoverClose()
  }
}

async function openPinned(source: 'hint' | 'status') {
  if (props.modalOpen) return
  if (!refreshLayoutAndDocEligibility()) return
  openedBy = source
  if (!props.pinned) emit('update:pinned', true)
  await nextTick()
  scheduleRedraw()
  trackElement.value?.focus()
}

function toggleFromHint() {
  if (panelOpen.value && props.pinned) {
    closeAndRestoreFocus()
  } else {
    void openPinned('hint')
  }
}

function toggleFromStatusButton() {
  if (panelOpen.value) {
    closeAndRestoreFocus(true)
  } else {
    void openPinned('status')
  }
}

function closeAndRestoreFocus(preferStatus = false) {
  cancelHoverOpen()
  cancelHoverClose()
  releaseDragCapture()
  const origin = preferStatus ? 'status' : openedBy
  escSuppressed = origin === 'hover' || !preferStatus
  hoverOpen.value = false
  emit('update:pinned', false)
  emitActiveState()
  void nextTick(() => {
    if (origin === 'status' && props.statusTrigger?.isConnected) {
      props.statusTrigger.focus()
      openedBy = null
      return
    }
    if (origin === 'hint' && hintButton.value?.isConnected && canShowHint.value) {
      hintButton.value.focus()
      openedBy = null
      return
    }
    openedBy = null
    props.view?.focus()
  })
}

function onTrackKeydown(event: KeyboardEvent) {
  const editor = props.view
  if (!editor || props.modalOpen) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeAndRestoreFocus()
    return
  }

  if (!refreshLayoutAndDocEligibility()) {
    failClosedHide()
    return
  }

  const metrics = currentScrollMetrics.value
  if (metrics.maxDocScroll <= 0) return

  const lineStep = Math.max(24, Math.round(props.fontSize * 3))
  const pageStep = Math.max(120, Math.round(editor.scrollDOM.clientHeight * 0.8))
  let targetScroll: number | null = null

  if (event.key === 'ArrowDown') targetScroll = metrics.scrollTop + lineStep
  else if (event.key === 'ArrowUp') targetScroll = metrics.scrollTop - lineStep
  else if (event.key === 'PageDown') targetScroll = metrics.scrollTop + pageStep
  else if (event.key === 'PageUp') targetScroll = metrics.scrollTop - pageStep
  else if (event.key === 'Home') targetScroll = 0
  else if (event.key === 'End') targetScroll = metrics.maxDocScroll

  if (targetScroll === null) return
  event.preventDefault()
  event.stopPropagation()
  applyMinimapScroll(editor, clamp(targetScroll, 0, metrics.maxDocScroll))
  scheduleRedraw()
}

function onHintKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    hintApproached.value = false
    props.view?.focus()
  }
}

watch(panelOpen, active => {
  syncPanelRuntimeListeners()
  emitActiveState()
  if (active) {
    structureDirty = true
    void nextTick(() => scheduleRedraw())
  } else {
    hoveredBlock.value = null
    clearCanvasSurface()
    cancelFrames()
  }
}, { flush: 'sync' })

watch(() => props.modalOpen, open => {
  if (open) {
    cancelHoverOpen()
    cancelHoverClose()
    releaseDragCapture()
    hintApproached.value = false
    hoverOpen.value = false
    if (props.pinned) emit('update:pinned', false)
    emitActiveState()
  } else {
    refreshLayoutAndDocEligibility()
  }
})

watch(() => props.searchVisible, () => {
  syncPanelRuntimeListeners()
  void nextTick(() => {
    refreshLayoutAndDocEligibility()
    if (panelOpen.value) scheduleRedraw()
  })
})

watch(() => [props.docUpdateTick, props.fontSize, props.theme, props.priorityLineEmphasis], () => {
  if (!dragging.value) structureDirty = true
  refreshLayoutAndDocEligibility()
  if (panelOpen.value) scheduleRedraw()
})

watch(() => props.reloadEpoch, () => {
  measurementEpoch += 1
  cancelFrames()
  structureDirty = true
  cachedBlocks = []
  refreshLayoutAndDocEligibility()
  if (panelOpen.value) scheduleRedraw()
})

watch(() => [props.hostElement, props.view], () => {
  if (!isComponentMounted) return
  cleanup()
  attachHostListeners()
  refreshLayoutAndDocEligibility()
  syncPanelRuntimeListeners()
})

watch(() => props.pinned, (pinned, prevPinned) => {
  if (pinned && !prevPinned && openedBy === null) {
    openedBy = 'status'
  }
})

onMounted(() => {
  isComponentMounted = true
  attachHostListeners()
  refreshLayoutAndDocEligibility()
  syncPanelRuntimeListeners()
})

onBeforeUnmount(() => {
  isComponentMounted = false
  cleanup()
})

defineExpose({
  toggleFromStatusButton,
})
</script>

<template>
  <button
    v-if="canShowHint"
    ref="hintButton"
    type="button"
    class="hover-minimap-hint"
    :class="{ approached: hintApproached }"
    :style="hintStyle"
    title="打开文档地图"
    aria-label="打开文档地图"
    aria-haspopup="true"
    :aria-expanded="panelOpen"
    @mousedown.prevent
    @click="toggleFromHint"
    @keydown="onHintKeydown"
  >
    地图
  </button>

  <aside
    v-if="panelOpen"
    class="hover-minimap"
    :class="{ dragging, 'below-search': layoutState.top > 0 }"
    :style="panelStyle"
    aria-label="文档地图"
    @mouseenter="onPanelMouseEnter"
    @mouseleave="onPanelMouseLeave"
    @mousedown.stop
  >
    <div
      v-if="hoveredBlock"
      class="hover-minimap-preview"
      :style="{ transform: `translateY(${hoveredBlock.top}px)` }"
      aria-hidden="true"
    >
      <span v-if="hoveredBlock.badge" class="hover-minimap-preview-badge">{{ hoveredBlock.badge }}</span>
      <div class="hover-minimap-preview-copy">
        <span class="hover-minimap-preview-title">{{ hoveredBlock.title }}</span>
        <span class="hover-minimap-preview-meta">{{ hoveredBlock.meta }}</span>
      </div>
    </div>
    <div
      ref="trackElement"
      class="hover-minimap-track"
      role="scrollbar"
      tabindex="0"
      aria-label="文档地图导航"
      aria-orientation="vertical"
      :aria-valuemin="0"
      :aria-valuemax="100"
      :aria-valuenow="ariaScrollPercent"
      @mousedown.prevent
      @pointerdown="onTrackPointerDown"
      @pointermove="onTrackPointerMove"
      @pointerup="onTrackPointerUp"
      @pointercancel="onTrackPointerUp"
      @pointerleave="onTrackPointerLeave"
      @keydown="onTrackKeydown"
    >
      <canvas ref="canvasElement" class="hover-minimap-canvas" aria-hidden="true" />
      <div
        class="hover-minimap-viewport"
        :class="{ dragging }"
        :style="lensStyle"
        aria-hidden="true"
      />
    </div>
  </aside>
</template>
