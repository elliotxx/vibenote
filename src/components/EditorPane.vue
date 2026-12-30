<script setup lang="ts">
import { Compartment, EditorSelection, EditorState } from '@codemirror/state'
import { addCursorAbove, addCursorBelow, defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { indentMarkdownList, listIndentationField } from '../editor/listIndentation'
import {
  crosshairCursor,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  AlignLeft,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  Eye,
  FilePlus2,
  Keyboard,
  Maximize2,
  Minimize2,
  ListTodo,
  Map as MapIcon,
  Pencil,
  Replace,
  ReplaceAll,
  Search,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-vue-next'
import * as prettier from 'prettier/standalone'
import { blockDelimiter, loadNote, serializeNote, type LoadedNote } from '../common/noteFormat'
import { getLanguage, languages } from '../common/languages'
import {
  activeBlock,
  autoDetectPlugin,
  blockDecorations,
  blockField,
  blockGutterDecorations,
  currentBlockText,
  deleteCurrentBlock,
  delimiterChangeProtection,
  foldedBlockChangeProtection,
  foldedBlockField,
  insertBlockAtEnd,
  insertBlockAtStart,
  insertBlockAfterCurrent,
  insertBlockBeforeCurrent,
  internalBlockEdit,
  isBlockFolded,
  isMarkdownBlockPreviewed,
  isMarkdownSource,
  markdownBlockMode,
  markdownSourceField,
  markdownBlockPreviewChangeProtection,
  markdownBlockPreviewField,
  protectDelimiters,
  replaceBlockFolds,
  replaceBlockLanguage,
  setBlockFold,
  setMarkdownBlockPreview,
  setMarkdownSource,
  splitCurrentBlock,
  type ScratchBlock,
  type MarkdownBlockMode,
} from '../editor/blocks'
import {
  blockFoldDecorations,
  blockFoldLineNumberMarkers,
  blockFoldWidgetLineNumberMarker,
  expandBlock,
  toggleBlockFold,
} from '../editor/blockFold'
import { activeImageLineField, richDecorations, setActiveImageLine } from '../editor/richDecorations'
import { imagePresentation, rememberImageWidths, setAllImageExpansion } from '../editor/imagePresentation'
import { imagePointerGestures } from '../editor/imageInteractions'
import { markdownBlockPreview } from '../editor/markdownBlockPreview'
import { markdownStrongPreview } from '../editor/markdownStrongPreview'
import { readCursorAnchor, validateCursorAnchor, writeCursorAnchor } from '../editor/cursorSession'
import {
  findEditorSearchMatches,
  searchDecorationField,
  setSearchDecorations,
  type EditorSearchMatch,
  type EditorSearchScope,
} from '../editor/search'
import { selectionMatchHighlighter } from '../editor/selectionMatches'
import { EDITOR_FONT_DEFAULT, useWorkspaceStore } from '../stores/workspace'
import HoverMinimap from './HoverMinimap.vue'

const store = useWorkspaceStore()
const props = defineProps<{ modalOpen?: boolean }>()
const emit = defineEmits<{
  (event: 'toggle-settings'): void
  (event: 'toggle-shortcuts'): void
}>()
const editorHost = ref<HTMLElement | null>(null)
const editorMount = ref<HTMLElement | null>(null)
const imageToggleButton = ref<HTMLButtonElement | null>(null)
const imageCount = ref(0)
const allImagesExpanded = ref(false)
const imageToggleLabel = computed(() => allImagesExpanded.value ? '全部缩略图' : '全部展开')
const languageSelect = ref<HTMLSelectElement | null>(null)
const currentBlock = ref<ScratchBlock | null>(null)
const currentMarkdownMode = ref<MarkdownBlockMode>('live')
const markdownModes = [
  { mode: 'source', label: '源码模式', icon: Code2 },
  { mode: 'live', label: '半预览模式', icon: Pencil },
  { mode: 'preview', label: '预览模式', icon: Eye },
] as const
const currentBlockFolded = ref(false)
const cursorLabel = ref('1:1')
const searchInput = ref<HTMLInputElement | null>(null)
const replaceInput = ref<HTMLInputElement | null>(null)
const searchVisible = ref(false)
const searchReplaceVisible = ref(false)
const searchQuery = ref('')
const searchReplacement = ref('')
const searchScope = ref<EditorSearchScope>('block')
const searchCaseSensitive = ref(false)
const searchMatches = ref<EditorSearchMatch[]>([])
const searchActiveIndex = ref(-1)
const aiPendingCount = ref(0)
const aiStatus = ref('')
const blockToolbar = ref({ visible: false, top: 0 })
const blockAiMenuOpen = ref(false)
const blockAiMenuAbove = ref(false)
const blockAiTrigger = ref<HTMLButtonElement | null>(null)
const blockAiMenu = ref<HTMLElement | null>(null)

function closeBlockAiMenu(restoreFocus = false) {
  blockAiMenuOpen.value = false
  if (restoreFocus) blockAiTrigger.value?.focus()
  scheduleBlockToolbarUpdate()
}

async function toggleBlockAiMenu() {
  if (blockAiMenuOpen.value) {
    closeBlockAiMenu(true)
    return
  }
  const trigger = blockAiTrigger.value?.getBoundingClientRect()
  const host = editorHost.value?.getBoundingClientRect()
  blockAiMenuAbove.value = Boolean(trigger && host && trigger.bottom + 112 > host.bottom)
  blockAiMenuOpen.value = true
  await nextTick()
  blockAiMenu.value?.querySelector<HTMLButtonElement>('button')?.focus()
}

function onBlockAiMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeBlockAiMenu(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const items = Array.from(blockAiMenu.value?.querySelectorAll<HTMLButtonElement>('button') || [])
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[index]?.focus()
}

function onBlockAiOutsidePointer(event: PointerEvent) {
  if (blockAiMenuOpen.value && !(event.target instanceof Element && event.target.closest('.block-ai-actions'))) {
    closeBlockAiMenu()
  }
}

function onBlockAiFocusOut(event: FocusEvent) {
  if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.block-ai-actions'))) closeBlockAiMenu()
}

function runBlockAiAction(action: 'polish' | 'extract-todos') {
  closeBlockAiMenu()
  view?.focus()
  return action === 'polish' ? runAiSuggestion() : runAiTodoExtraction()
}

watch(() => currentBlock.value?.content.from, () => closeBlockAiMenu())
type ScrollJumpTarget = 'top' | 'bottom'
const scrollJump = ref({ visible: false, target: 'bottom' as ScrollJumpTarget })
const aiQuickActions = ref({
  visible: false,
  top: 0,
  left: 0,
  placement: 'above' as 'above' | 'below',
  range: '',
  editing: false,
  instruction: '',
})
const aiQuickEditorInput = ref<HTMLInputElement | null>(null)
type AiSuggestionFrame = {
  top: number
  left: number
  width: number
  height: number
}
type AiPopoverInteraction = {
  suggestionId: string
  type: 'move' | 'resize'
  pointerId: number
  startX: number
  startY: number
  startFrame: AiSuggestionFrame
}
type AiSuggestionStatus = 'generating' | 'ready' | 'error' | 'stale'
type AiSuggestionPresentation = 'diff' | 'answer'
type AiSuggestionCard = {
  id: string
  mode: AiCompletionMode
  presentation: AiSuggestionPresentation
  status: AiSuggestionStatus
  sourceText: string
  instruction: string
  language: string
  sourceDirty: boolean
  content: string
  message: string
  startedAt: number
  from: number
  to: number
  scope: 'selection' | 'block'
  top: number
  left: number
  anchorOffsetTop: number
  anchorOffsetLeft: number
  visible: boolean
  width: number
  height: number
}
const aiSuggestions = ref<AiSuggestionCard[]>([])
const aiElapsedNow = ref(0)
const aiPopoverInteraction = ref<AiPopoverInteraction | null>(null)
type AiDiffSegment = { text: string; changed: boolean }
type AiDiffLine = { key: string; segments: AiDiffSegment[]; changed: boolean }
type AiSuggestionDiff = { sourceLines: AiDiffLine[]; targetLines: AiDiffLine[]; changed: boolean }
type AiDiffToken = { text: string; changed: boolean }
let view: EditorView | null = null
const editorViewRef = shallowRef<EditorView | null>(null)
const minimapRef = ref<{ toggleFromStatusButton: () => void } | null>(null)
const minimapStatusButton = ref<HTMLButtonElement | null>(null)
const minimapPinned = ref(false)
const minimapState = ref({ visible: false, dragging: false, scrollingByMinimap: false })
const minimapDocTick = ref(0)
const minimapReloadEpoch = ref(0)
const minimapActive = computed(() => store.settings.hoverMinimap && (minimapState.value.visible || minimapState.value.dragging))
const minimapScrolling = computed(() => store.settings.hoverMinimap && minimapState.value.scrollingByMinimap)

function onMinimapActiveChange(state: { visible: boolean; dragging: boolean; scrollingByMinimap: boolean }) {
  minimapState.value = state
  if (state.visible || state.dragging) {
    if (!blockAiMenuOpen.value) setBlockToolbarPointerActive(false)
    hideScrollJump()
  }
}

function toggleMinimapFromStatus() {
  minimapRef.value?.toggleFromStatusButton()
}

watch(() => store.settings.hoverMinimap, enabled => {
  if (!enabled) {
    minimapPinned.value = false
    minimapState.value = { visible: false, dragging: false, scrollingByMinimap: false }
  }
})
const indentationCompartment = new Compartment()
const priorityLineEmphasisCompartment = new Compartment()
let note: LoadedNote | null = null
let saveTimer: number | null = null
let cursorSaveTimer: number | null = null
let aiStatusTimer: number | null = null
let aiElapsedTimer: number | null = null
let blockToolbarFrame: number | null = null
const blockToolbarPointerActive = ref(false)
let editorScrollElement: HTMLElement | null = null
let editorHostResizeObserver: ResizeObserver | null = null
let scrollJumpHideTimer: number | null = null
let scrollJumpFrame: number | null = null
let lastEditorScrollTop = 0
let lastEditorScrollTime = 0
let unsubscribeEditorCommand: (() => void) | null = null
let unsubscribeQuitFlush: (() => void) | null = null
let editorBufferPath: string | null = null
const pendingImagePastes = new Set<{ selection: EditorSelection; target: EditorSelection }>()
let zoomReadingPosition: {
  document: EditorState['doc']
  position: number
  side: -1 | 1
  offset: number
} | null = null
const AI_POPOVER_MIN_WIDTH = 560
const AI_POPOVER_MIN_HEIGHT = 260
const AI_POPOVER_WIDTH_FACTOR = 34
const AI_POPOVER_HEIGHT_FACTOR = 22
const AI_POPOVER_MIN_MARGIN = 12
const AI_POPOVER_COMPACT_HEIGHT = 160
const AI_LOADING_POPOVER_MIN_WIDTH = 320
const AI_LOADING_POPOVER_MAX_WIDTH = 400
const AI_LOADING_POPOVER_MIN_HEIGHT = 80
const AI_LOADING_POPOVER_MAX_HEIGHT = 104
const AI_QUICK_ACTIONS_HEIGHT = 36
const AI_QUICK_ACTIONS_MARGIN = 10
const AI_QUICK_EDITOR_HEIGHT = 42
const AI_QUICK_EDITOR_GAP = 8
const SCROLL_JUMP_EDGE_TOLERANCE = 2
const SCROLL_JUMP_MIN_DELTA = 8
const SCROLL_JUMP_LARGE_DELTA = 96
const SCROLL_JUMP_MIN_VELOCITY = 0.5
const SCROLL_JUMP_HIDE_DELAY = 1500
const BLOCK_TOOLBAR_HOT_ZONE_WIDTH = 184
const BLOCK_TOOLBAR_HOT_ZONE_HEIGHT = 88
const BLOCK_TOOLBAR_HEIGHT = 38
const BLOCK_TOOLBAR_GAP = 4

const searchResultLabel = computed(() => {
  if (!searchQuery.value) return '输入关键词'
  if (searchMatches.value.length === 0) return '无结果'
  return `${searchActiveIndex.value + 1} / ${searchMatches.value.length}`
})

const activeLanguage = computed({
  get: () => currentBlock.value?.language || store.settings.defaultLanguage,
  set: value => {
    if (view && currentBlock.value) {
      expandBlock(view, currentBlock.value)
      replaceBlockLanguage(view, currentBlock.value, value, currentBlock.value.auto)
      updateStatus(view)
      scheduleSave()
    }
  },
})

const autoMode = computed({
  get: () => Boolean(currentBlock.value?.auto),
  set: value => {
    if (view && currentBlock.value) {
      expandBlock(view, currentBlock.value)
      replaceBlockLanguage(view, currentBlock.value, currentBlock.value.language, value)
      updateStatus(view)
      scheduleSave()
    }
  },
})

const canFormatCurrentBlock = computed(() => {
  if (!currentBlock.value || currentBlock.value.language === 'math' || currentBlockFolded.value) return false
  return Boolean(getLanguage(currentBlock.value.language).prettier)
})

const cursorStatus = computed(() => {
  const [line = '1', column = '1'] = cursorLabel.value.split(':')
  return `${line}:${column}`
})

const recoveryStatus = computed(() => {
  const count = store.recoveries.length
  if (count === 0) return ''
  return count === 1 ? '发现可恢复草稿' : `发现 ${count} 个可恢复草稿`
})
const currentRecovery = computed(() => store.recoveries.find(item => item.identifier === store.currentPath) || null)
const statusMessage = computed(() => aiStatus.value || recoveryStatus.value)
const statusTone = computed(() => {
  const message = statusMessage.value
  if (!message) return ''
  return message.includes('失败') || message.includes('错误') || message.includes('required') ? 'error' : 'info'
})

onMounted(() => {
  mountEditor()
  unsubscribeEditorCommand = window.vibenote.commands.onEditorCommand(onEditorCommand)
  unsubscribeQuitFlush = window.vibenote.lifecycle.onFlushBeforeQuit(requestId => {
    try {
      flushSaveSync()
    } finally {
      window.vibenote.lifecycle.confirmFlushBeforeQuit(requestId)
    }
  })
  window.addEventListener('vibenote:goto-line', onGotoLine as EventListener)
  window.addEventListener('vibenote:buffer-changed', onExternalBufferChanged)
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener('pointerdown', onBlockAiOutsidePointer, true)
  window.addEventListener('focus', onWindowFocus)
  if (editorHost.value) {
    editorHostResizeObserver = new ResizeObserver(onEditorHostResize)
    editorHostResizeObserver.observe(editorHost.value)
  }
  window.addEventListener('beforeunload', flushSaveSync)
  window.addEventListener('pagehide', flushSaveSync)
})

onBeforeUnmount(() => {
  pendingImagePastes.clear()
  flushSaveSync()
  if (aiStatusTimer) window.clearTimeout(aiStatusTimer)
  if (aiElapsedTimer !== null) {
    window.clearInterval(aiElapsedTimer)
    aiElapsedTimer = null
  }
  if (blockToolbarFrame) window.cancelAnimationFrame(blockToolbarFrame)
  if (scrollJumpHideTimer) window.clearTimeout(scrollJumpHideTimer)
  if (scrollJumpFrame) window.cancelAnimationFrame(scrollJumpFrame)
  stopAiPopoverInteraction()
  editorScrollElement?.removeEventListener('scroll', onEditorScroll)
  editorScrollElement = null
  unsubscribeEditorCommand?.()
  unsubscribeEditorCommand = null
  unsubscribeQuitFlush?.()
  unsubscribeQuitFlush = null
  window.removeEventListener('vibenote:goto-line', onGotoLine as EventListener)
  window.removeEventListener('vibenote:buffer-changed', onExternalBufferChanged)
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener('pointerdown', onBlockAiOutsidePointer, true)
  window.removeEventListener('focus', onWindowFocus)
  editorHostResizeObserver?.disconnect()
  editorHostResizeObserver = null
  window.removeEventListener('beforeunload', flushSaveSync)
  window.removeEventListener('pagehide', flushSaveSync)
  view?.destroy()
  view = null
  editorViewRef.value = null
})

function setAiStatus(message: string, autoClear = false) {
  if (aiStatusTimer) {
    window.clearTimeout(aiStatusTimer)
    aiStatusTimer = null
  }
  aiStatus.value = message
  if (autoClear && message) {
    aiStatusTimer = window.setTimeout(() => {
      if (aiStatus.value === message) aiStatus.value = ''
      aiStatusTimer = null
    }, 2800)
  }
}

function dismissAiSuggestion(id: string) {
  if (aiPopoverInteraction.value?.suggestionId === id) stopAiPopoverInteraction()
  aiSuggestions.value = aiSuggestions.value.filter(suggestion => suggestion.id !== id)
}

function updateAiSuggestion(id: string, patch: Partial<AiSuggestionCard>) {
  aiSuggestions.value = aiSuggestions.value.map(suggestion => (
    suggestion.id === id ? { ...suggestion, ...patch } : suggestion
  ))
}

watch(
  () => aiSuggestions.value.some(suggestion => suggestion.status === 'generating'),
  (hasGeneratingSuggestion) => {
    if (hasGeneratingSuggestion && aiElapsedTimer === null) {
      aiElapsedNow.value = performance.now()
      aiElapsedTimer = window.setInterval(() => {
        aiElapsedNow.value = performance.now()
      }, 100)
      return
    }
    if (!hasGeneratingSuggestion && aiElapsedTimer !== null) {
      window.clearInterval(aiElapsedTimer)
      aiElapsedTimer = null
    }
  },
  { flush: 'sync' },
)

function aiSuggestionElapsed(suggestion: AiSuggestionCard) {
  const elapsedSeconds = Math.max(0, aiElapsedNow.value - suggestion.startedAt) / 1000
  return `${elapsedSeconds.toFixed(1)}s`
}

function sanitizeAiErrorMessage(value: unknown) {
  const message = typeof value === 'string' && value.trim() ? value.trim() : '请求失败'
  return message
    .replace(/\b(?:https?|file):\/\/[^\s)]+/giu, '[地址已隐藏]')
    .replace(/\/(?:Users|home|private|var|tmp)\/[^\s)]+/gu, '[路径已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]+\b/gu, '[凭据已隐藏]')
    .replace(/\b((?:authorization|api[-_ ]?key)\s*[:=]\s*)[^\s,;]+/giu, '$1[凭据已隐藏]')
    .slice(0, 240)
}

function toggleAutoMode() {
  autoMode.value = !autoMode.value
}

watch(
  () => [
    store.settings.fontSize,
    store.settings.tabSize,
    store.settings.theme,
    store.settings.priorityLineEmphasis,
  ],
  () => {
    applyEditorViewSettings(view)
    clampAiSuggestionFrames()
  },
)

function priorityLineEmphasisExtensions() {
  return [
    EditorView.editorAttributes.of({
      class: store.settings.priorityLineEmphasis ? 'priority-line-emphasis' : '',
    }),
    ...(store.settings.priorityLineEmphasis ? [highlightActiveLineGutter()] : []),
  ]
}

function applyEditorViewSettings(editor: EditorView | null) {
  if (!editor) return
  const previousFontSize = editor.dom.style.getPropertyValue('--editor-font-size')
  const fontSize = `${store.settings.fontSize}px`
  const readingPosition = previousFontSize && previousFontSize !== fontSize
    ? captureZoomReadingPosition(editor)
    : null
  const zoomAnchor = readingPosition ? zoomReadingPosition : null
  editor.dom.style.setProperty('--editor-font-size', fontSize)
  editorHost.value?.style.setProperty('--editor-font-size', fontSize)
  const tabSize = Math.min(8, Math.max(2, Math.trunc(store.settings.tabSize || 4)))
  editor.dispatch({
    effects: [
      indentationCompartment.reconfigure([
        EditorState.tabSize.of(tabSize),
        indentUnit.of(' '.repeat(tabSize)),
      ]),
      priorityLineEmphasisCompartment.reconfigure(
        priorityLineEmphasisExtensions(),
      ),
      ...(readingPosition ? [readingPosition] : []),
    ],
  })
  editor.dom.classList.toggle('dark-editor', store.settings.theme === 'dark')
  editor.requestMeasure()
  window.requestAnimationFrame(() => {
    if (editor !== view) return
    editor.requestMeasure()
    if (!zoomAnchor || zoomReadingPosition !== zoomAnchor || zoomAnchor.document !== editor.state.doc) return
    // Widget heights and viewport anchoring may settle after the initial zoom scroll.
    const rect = editor.coordsAtPos(zoomAnchor.position, zoomAnchor.side)
    if (!rect) return
    const delta = rect.top - editor.scrollDOM.getBoundingClientRect().top - zoomAnchor.offset
    if (Math.abs(delta) > 1) editor.scrollDOM.scrollTop += delta
  })
}

function captureZoomReadingPosition(editor: EditorView) {
  const viewport = editor.scrollDOM.getBoundingClientRect()
  let anchor = zoomReadingPosition
  // Reading coordinates flushes a pending CodeMirror measurement. Keep the
  // same character even across separate zoom bursts while it is still aligned.
  const previousRect = anchor?.document === editor.state.doc
    ? editor.coordsAtPos(anchor.position, anchor.side)
    : null
  if (!anchor || !previousRect || Math.abs(previousRect.top - viewport.top - anchor.offset) > 2) {
    const sampleY = viewport.top + 9
    const content = editor.contentDOM.getBoundingClientRect()
    const point = editor.posAndSideAtCoords({ x: Math.max(content.left, viewport.left) + 1, y: sampleY })
    const rect = point && editor.coordsAtPos(point.pos, point.assoc)
    if (!point || !rect || rect.bottom <= viewport.top || rect.top > sampleY) {
      // When the top of the viewport is occupied by a widget, retain its block offset.
      clearZoomReadingPosition()
      return editor.scrollSnapshot()
    }
    anchor = { document: editor.state.doc, position: point.pos, side: point.assoc, offset: rect.top - viewport.top }
  }
  zoomReadingPosition = anchor
  return EditorView.scrollIntoView(EditorSelection.cursor(anchor.position, anchor.side), {
    y: 'start',
    yMargin: anchor.offset,
    xMargin: 0,
  })
}

function clearZoomReadingPosition() {
  zoomReadingPosition = null
}

const selectionRightFill = ViewPlugin.fromClass(class {
  readonly view: EditorView
  private layer: HTMLElement
  private frame = 0
  private scroller: HTMLElement | null = null
  private onScroll = () => this.schedule()

  constructor(view: EditorView) {
    this.view = view
    this.layer = document.createElement('div')
    this.layer.className = 'selection-right-fill-layer'
    this.view.dom.appendChild(this.layer)
    this.scroller = this.view.dom.querySelector<HTMLElement>('.cm-scroller')
    this.scroller?.addEventListener('scroll', this.onScroll, { passive: true })
    this.syncSelectionState()
    this.schedule()
  }

  update(update: ViewUpdate) {
    if (update.selectionSet || update.docChanged) this.syncSelectionState()
    if (
      update.selectionSet ||
      update.docChanged ||
      update.viewportChanged ||
      update.geometryChanged
    ) {
      this.schedule()
    }
  }

  destroy() {
    if (this.frame) window.cancelAnimationFrame(this.frame)
    this.scroller?.removeEventListener('scroll', this.onScroll)
    this.view.dom.classList.remove('has-text-selection')
    this.layer.remove()
  }

  private syncSelectionState() {
    const hasSelection = this.view.state.selection.ranges.some(range => !range.empty)
    this.view.dom.classList.toggle('has-text-selection', hasSelection)
  }

  private schedule() {
    if (this.frame) window.cancelAnimationFrame(this.frame)
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0
      this.render()
    })
  }

  private render() {
    this.layer.replaceChildren()
    const backgrounds = Array.from(
      this.view.dom.querySelectorAll<HTMLElement>('.cm-selectionBackground'),
    )
    const terminalCoords = this.view.state.selection.ranges
      .filter(range => !range.empty)
      .map(range => this.view.coordsAtPos(range.to))
      .filter(coords => coords !== null)

    for (const background of backgrounds) {
      const rect = background.getBoundingClientRect()
      background.classList.toggle(
        'selection-terminal-line',
        terminalCoords.some(coords => (
          rect.bottom > coords.top + 1 && rect.top < coords.bottom - 1
        )),
      )
    }

    if (!this.hasMultilineSelection()) return

    const scroller = this.view.dom.querySelector<HTMLElement>('.cm-scroller')
    if (!scroller) return

    const editorRect = this.view.dom.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    const rightEdge = scrollerRect.left + scroller.clientWidth
    for (const background of backgrounds) {
      const rect = background.getBoundingClientRect()
      if (background.classList.contains('selection-terminal-line')) continue
      if (rect.width <= 0 || rect.height <= 0 || rect.right >= rightEdge - 1) continue
      if (rect.bottom <= scrollerRect.top || rect.top >= scrollerRect.bottom) continue

      const fill = document.createElement('div')
      fill.className = 'selection-right-fill'
      fill.style.left = `${rect.right - editorRect.left}px`
      fill.style.top = `${rect.top - editorRect.top}px`
      fill.style.width = `${Math.max(0, rightEdge - rect.right)}px`
      fill.style.height = `${rect.height}px`
      this.layer.appendChild(fill)
    }
  }

  private hasMultilineSelection() {
    return this.view.state.selection.ranges.some((range) => {
      if (range.empty) return false
      const fromLine = this.view.state.doc.lineAt(range.from).number
      const toLine = this.view.state.doc.lineAt(range.to).number
      return fromLine !== toLine
    })
  }
})

const editorScrollTail = ViewPlugin.fromClass(class {
  readonly view: EditorView
  private frame = 0
  private resizeObserver: ResizeObserver

  constructor(view: EditorView) {
    this.view = view
    this.resizeObserver = new ResizeObserver(() => this.schedule())
    this.resizeObserver.observe(view.scrollDOM)
    this.schedule()
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || update.geometryChanged) {
      this.schedule()
    }
  }

  destroy() {
    if (this.frame) window.cancelAnimationFrame(this.frame)
    this.resizeObserver.disconnect()
  }

  private schedule() {
    if (this.frame) return
    this.frame = window.requestAnimationFrame(() => this.measure())
  }

  private measure() {
    this.frame = 0
    const finalLine = this.view.viewport.to >= this.view.state.doc.length
      ? Array.from(this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-line:not(.block-delimiter-line)')).at(-1)
      : null
    const finalLineHeight = finalLine?.getBoundingClientRect().height || this.view.defaultLineHeight
    const tailHeight = Math.max(0, this.view.scrollDOM.clientHeight - finalLineHeight)
    const value = `${tailHeight}px`
    if (this.view.dom.style.getPropertyValue('--editor-scroll-tail') !== value) {
      this.view.dom.style.setProperty('--editor-scroll-tail', value)
    }
  }
})

function syncSearchDecorations() {
  if (!view) return
  view.dispatch({
    effects: setSearchDecorations.of({
      matches: searchVisible.value ? searchMatches.value : [],
      activeIndex: searchVisible.value ? searchActiveIndex.value : -1,
    }),
  })
}

function refreshSearchResults() {
  if (!view || !searchVisible.value) return
  const previous = searchMatches.value[searchActiveIndex.value]
  const matches = findEditorSearchMatches(
    view.state,
    searchQuery.value,
    searchScope.value,
    searchCaseSensitive.value,
  )
  searchMatches.value = matches
  if (matches.length === 0) {
    searchActiveIndex.value = -1
  } else {
    const previousIndex = previous
      ? matches.findIndex(match => match.from === previous.from && match.to === previous.to)
      : -1
    const selectionHead = view.state.selection.main.head
    const nextIndex = matches.findIndex(match => match.from >= selectionHead)
    searchActiveIndex.value = previousIndex >= 0 ? previousIndex : (nextIndex >= 0 ? nextIndex : 0)
  }
  syncSearchDecorations()
}

function focusEditorSearch(withReplace: boolean) {
  nextTick(() => {
    const input = withReplace && searchQuery.value ? replaceInput.value : searchInput.value
    input?.focus()
    input?.select()
  })
}

function openEditorSearch(
  editor: EditorView,
  withReplace = false,
  scope: EditorSearchScope = searchScope.value,
) {
  const selection = editor.state.selection.main
  const selectedText = selection.empty ? '' : editor.state.sliceDoc(selection.from, selection.to)
  if (selectedText && !selectedText.includes('\n')) {
    searchQuery.value = selectedText
  }
  searchScope.value = scope
  searchVisible.value = true
  searchReplaceVisible.value = withReplace
  refreshSearchResults()
  focusEditorSearch(withReplace)
  return true
}

function closeEditorSearch() {
  searchVisible.value = false
  searchMatches.value = []
  searchActiveIndex.value = -1
  syncSearchDecorations()
  nextTick(() => view?.focus())
}

function activateSearchMatch(index: number) {
  if (!view || searchMatches.value.length === 0) return
  const normalized = (index + searchMatches.value.length) % searchMatches.value.length
  const match = searchMatches.value[normalized]
  const block = view.state.field(blockField).find(candidate => candidate.content.from <= match.from && candidate.content.to >= match.to)
  searchActiveIndex.value = normalized
  view.dispatch({
    selection: EditorSelection.range(match.from, match.to),
    effects: [
      ...(block && isBlockFolded(view.state, block)
        ? [setBlockFold.of({ anchor: block.content.from, folded: false })]
        : []),
      EditorView.scrollIntoView(match.from, { y: 'center' }),
    ],
  })
  updateStatus(view)
  syncSearchDecorations()
}

function navigateSearch(direction: 1 | -1) {
  if (!searchVisible.value) {
    if (view) openEditorSearch(view)
    return true
  }
  if (searchMatches.value.length === 0) return true
  const start = searchActiveIndex.value < 0 ? (direction > 0 ? -1 : 0) : searchActiveIndex.value
  activateSearchMatch(start + direction)
  return true
}

function setEditorSearchScope(scope: EditorSearchScope) {
  if (searchScope.value === scope) return
  searchScope.value = scope
  refreshSearchResults()
}

function toggleEditorSearchCase() {
  searchCaseSensitive.value = !searchCaseSensitive.value
  refreshSearchResults()
}

function toggleEditorSearchReplace() {
  searchReplaceVisible.value = !searchReplaceVisible.value
  if (searchReplaceVisible.value) nextTick(() => replaceInput.value?.focus())
}

function replaceCurrentSearchMatch() {
  if (!view || searchMatches.value.length === 0) return
  const match = searchMatches.value[Math.max(searchActiveIndex.value, 0)]
  const block = view.state.field(blockField).find(candidate => candidate.content.from <= match.from && candidate.content.to >= match.to)
  if (!snapshotCurrentSync('search-replace')) return
  view.dispatch({
    changes: { from: match.from, to: match.to, insert: searchReplacement.value },
    selection: EditorSelection.cursor(match.from + searchReplacement.value.length),
    effects: block && isBlockFolded(view.state, block)
      ? setBlockFold.of({ anchor: block.content.from, folded: false })
      : undefined,
    annotations: internalBlockEdit.of(true),
    userEvent: 'input.replace',
  })
  refreshSearchResults()
  if (searchMatches.value.length > 0) activateSearchMatch(Math.min(searchActiveIndex.value, searchMatches.value.length - 1))
}

function replaceAllSearchMatches() {
  if (!view || searchMatches.value.length === 0) return
  const editor = view
  if (!snapshotCurrentSync(searchScope.value === 'block' ? 'search-replace-block' : 'search-replace-document')) return
  const matches = searchMatches.value
  const firstFrom = matches[0].from
  const foldedAnchors = new Set(
    editor.state.field(blockField)
      .filter(block => isBlockFolded(editor.state, block) && matches.some(match => match.from < block.content.to && match.to > block.content.from))
      .map(block => block.content.from),
  )
  editor.dispatch({
    changes: matches.map(match => ({
      from: match.from,
      to: match.to,
      insert: searchReplacement.value,
    })),
    selection: EditorSelection.cursor(firstFrom + searchReplacement.value.length),
    effects: [...foldedAnchors].map(anchor => setBlockFold.of({ anchor, folded: false })),
    annotations: internalBlockEdit.of(true),
    userEvent: 'input.replace.all',
  })
  refreshSearchResults()
}

function onSearchInputKeydown(event: KeyboardEvent) {
  if (applySearchModeShortcut(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeEditorSearch()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    navigateSearch(event.shiftKey ? -1 : 1)
  }
}

function onReplaceInputKeydown(event: KeyboardEvent) {
  if (applySearchModeShortcut(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeEditorSearch()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    replaceCurrentSearchMatch()
  }
}

function applySearchModeShortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  const primary = event.metaKey || event.ctrlKey
  const openCurrentFind = primary && key === 'f' && !event.shiftKey && !event.altKey
  const openDocumentFind = primary && key === 'f' && event.shiftKey && !event.altKey
  const openCurrentReplace = primary && key === 'r' && !event.shiftKey && !event.altKey
  const openDocumentReplace = primary && key === 'r' && event.shiftKey && !event.altKey
  if (!openCurrentFind && !openDocumentFind && !openCurrentReplace && !openDocumentReplace) return false
  const withReplace = openCurrentReplace || openDocumentReplace
  const scope: EditorSearchScope = openDocumentFind || openDocumentReplace ? 'document' : 'block'
  event.preventDefault()
  event.stopPropagation()
  if (!searchVisible.value) {
    if (view) openEditorSearch(view, withReplace, scope)
    return true
  }
  searchScope.value = scope
  searchReplaceVisible.value = withReplace
  refreshSearchResults()
  focusEditorSearch(withReplace)
  return true
}

let searchRefreshQueued = false
let applyingExternalReload = false

async function onExternalBufferChanged(event: Event) {
  const change = (event as CustomEvent<{ path: string }>).detail
  if (!view || !note || change.path !== editorBufferPath) return
  note.content = view.state.doc.toString()
  if (serializeNote(note) !== store.currentContent) {
    setAiStatus('检测到外部更新；当前草稿将在冲突恢复区保留')
    return
  }
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  try {
    await store.openBuffer(editorBufferPath)
    const refreshed = loadNote(store.currentContent)
    applyingExternalReload = true
    pendingImagePastes.clear()
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: refreshed.content },
      annotations: internalBlockEdit.of(true),
    })
    note = refreshed
    restorePersistedBlockFolds(view)
    if (store.settings.hoverMinimap) minimapReloadEpoch.value += 1
    setAiStatus('已加载外部更新', true)
  } catch (error) {
    setAiStatus(`外部更新加载失败：${error instanceof Error ? error.message : '无法读取文件'}`)
  } finally {
    applyingExternalReload = false
  }
}

function syncImageExpansion(editor: EditorView) {
  const { images } = editor.state.field(imagePresentation)
  imageCount.value = images.size
  allImagesExpanded.value = images.size > 0 && Array.from(images.values()).every(image => image.expanded)
}

function toggleAllImages() {
  view?.dispatch({ effects: setAllImageExpansion.of(!allImagesExpanded.value) })
}

function focusImageToggle(editor: EditorView) {
  if (!imageCount.value || searchVisible.value) return false
  updateBlockToolbar(editor, true)
  if (!blockToolbar.value.visible) return false
  void nextTick(() => imageToggleButton.value?.focus({ preventScroll: true }))
  return true
}

async function pasteImage(editor: EditorView, file: File) {
  const documentPath = store.currentPath
  const storageMode = store.settings.imageStorage
  const scrollTop = editor.scrollDOM.scrollTop
  const selection = editor.state.selection
  const active = activeImageLineRange(editor)
  const target = active
    ? EditorSelection.create([EditorSelection.range(active.from, active.to)])
    : selection
  const pending = { selection, target }
  const isCurrent = () => pendingImagePastes.has(pending) && view === editor && store.currentPath === documentPath
  pendingImagePastes.add(pending)
  try {
    const data = await file.arrayBuffer()
    if (!isCurrent()) return
    const imagePath = await window.vibenote.image.save({ mime: file.type, data, documentPath, storageMode })
    if (!isCurrent()) return
    const markdown = `![image](<${imagePath}>)`
    const changes = editor.state.changes(pending.target.ranges.map(({ from, to }) => ({ from, to, insert: markdown })))
    const followCaret = editor.state.selection.eq(pending.selection)
    editor.dispatch({
      changes,
      ...(followCaret ? {
        selection: EditorSelection.cursor(changes.mapPos(pending.target.main.to, 1)),
        effects: setActiveImageLine.of(null),
        scrollIntoView: editor.hasFocus && editor.scrollDOM.scrollTop === scrollTop,
      } : {}),
      annotations: internalBlockEdit.of(true),
      userEvent: 'input.paste',
    })
  } catch {
    if (isCurrent()) setAiStatus('图片粘贴失败', true)
  } finally {
    pendingImagePastes.delete(pending)
  }
}

function scheduleSearchRefresh() {
  if (searchRefreshQueued || !searchVisible.value) return
  searchRefreshQueued = true
  queueMicrotask(() => {
    searchRefreshQueued = false
    refreshSearchResults()
  })
}

function mountEditor() {
  if (!editorHost.value || !editorMount.value) return
  editorBufferPath = store.currentPath
  note = loadNote(store.currentContent)
  if (!note.content.includes('---block:')) {
    note.content = blockDelimiter(store.settings.defaultLanguage, true).trimStart() + note.content
  }

  const state = EditorState.create({
    doc: note.content,
    extensions: [
      lineNumbers({
        formatNumber(lineNo, state) {
          if (lineNo < 1 || lineNo > state.doc.lines) return ''
          const line = state.doc.line(lineNo)
          const block = state.field(blockField).find(item => item.content.from <= line.to && item.content.to >= line.from)
          if (!block) return ''
          const blockStartLine = contentStartLineNumber(state, block)
          if (lineNo < blockStartLine) return ''
          return String(lineNo - blockStartLine + 1)
        },
      }),
      history(),
      listIndentationField,
      indentationCompartment.of([
        EditorState.tabSize.of(store.settings.tabSize),
        indentUnit.of(' '.repeat(store.settings.tabSize)),
      ]),
      priorityLineEmphasisCompartment.of(
        priorityLineEmphasisExtensions(),
      ),
      EditorState.allowMultipleSelections.of(true),
      drawSelection(),
      rectangularSelection(),
      crosshairCursor(),
      EditorView.clickAddsSelectionRange.of(event => event.altKey && event.button === 0),
      highlightActiveLine(),
      keymap.of([
        { key: 'Mod-Alt-[', run: toggleCurrentBlockFoldFromKeymap },
        { key: 'Mod-Alt-Enter', run: splitBlockFromKeymap },
        { key: 'Mod-Shift-Enter', run: addBlockAtEnd },
        { key: 'Shift-Alt-Enter', run: addBlockAtStart },
        { key: 'Alt-Enter', run: addBlockBeforeCurrent },
        { key: 'Mod-Enter', run: addBlockAfterCurrent },
        { key: 'Mod-Shift-d', run: removeBlockFromKeymap },
        { key: 'Ctrl-Shift-d', run: removeBlockFromKeymap },
        { key: 'Mod-a', run: selectCurrentBlockOrAll },
        { key: 'Mod-Alt-ArrowUp', run: addCursorAbove },
        { key: 'Mod-Alt-ArrowDown', run: addCursorBelow },
        { key: 'Mod-ArrowUp', run: moveToPreviousBlock },
        { key: 'Mod-ArrowDown', run: moveToNextBlock },
        { key: 'Mod-l', run: focusLanguageSelector },
        { key: 'F6', run: focusImageToggle },
        { key: 'Shift-Alt-f', run: formatBlockFromKeymap },
        { key: 'Mod-b', run: editor => wrapMarkdownSelection(editor, '**', '**', 'bold') },
        { key: 'Mod-i', run: editor => wrapMarkdownSelection(editor, '*', '*', 'italic') },
        { key: 'Mod-k', run: insertMarkdownLink },
        { key: 'Mod-f', preventDefault: true, run: editor => openEditorSearch(editor, false, 'block') },
        { key: 'Mod-Shift-f', preventDefault: true, run: editor => openEditorSearch(editor, false, 'document') },
        { key: 'Mod-r', preventDefault: true, run: editor => openEditorSearch(editor, true, 'block') },
        { key: 'Mod-Shift-r', preventDefault: true, run: editor => openEditorSearch(editor, true, 'document') },
        { key: 'Mod-g', preventDefault: true, run: () => navigateSearch(1) },
        { key: 'Mod-Shift-g', preventDefault: true, run: () => navigateSearch(-1) },
        { key: 'Mod-Shift-8', run: editor => toggleMarkdownList(editor, 'unordered') },
        { key: 'Mod-Shift-7', run: editor => toggleMarkdownList(editor, 'ordered') },
        { key: 'Enter', run: continueMarkdownListFromKeymap },
        { key: 'Backspace', run: removeImageOrBlankBlockFromDeleteKey },
        { key: 'Delete', run: removeImageOrBlankBlockFromDeleteKey },
        { key: 'ArrowLeft', run: editor => revealCursorAroundActiveImage(editor, 'left') },
        { key: 'ArrowRight', run: editor => revealCursorAroundActiveImage(editor, 'right') },
        { key: 'Tab', run: editor => indentMarkdownList(editor), shift: editor => indentMarkdownList(editor, true) },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.lineWrapping,
      EditorView.theme({
        '&': {
          height: '100%',
          fontSize: 'var(--editor-font-size)',
        },
        '.cm-scroller': {
          fontFamily: 'JetBrains Mono, SFMono-Regular, Menlo, Consolas, monospace',
          lineHeight: '1.36',
          overflowX: 'hidden',
        },
        '.cm-content': {
          padding: '0 0 var(--editor-scroll-tail, 120px) 0',
        },
        '.cm-line': {
          padding: '1px 10px',
        },
        '.cm-gutters': {
          background: 'var(--surface-soft)',
          borderRight: '2px solid oklch(87.5% 0.012 226)',
          color: 'var(--faint)',
          fontFamily: 'JetBrains Mono, SFMono-Regular, Menlo, Consolas, monospace',
          lineHeight: '1.36',
        },
        '.cm-lineNumbers .cm-gutterElement': {
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: 'calc(var(--editor-font-size) * 1.8 + 18px)',
          padding: '0 calc(var(--editor-font-size) * 0.22)',
          lineHeight: '1.36',
          textAlign: 'center',
        },
        '.cm-lineNumbers': {
          minWidth: 'calc(var(--editor-font-size) * 1.8 + 18px)',
        },
        '.cm-activeLine': {
          backgroundColor: 'var(--active-line-bg)',
        },
        '.cm-activeLineGutter': {
          backgroundColor: 'var(--active-line-bg)',
          color: 'var(--ink-soft)',
          fontWeight: '700',
        },
        '.cm-selectionLayer': {
          zIndex: '5',
          pointerEvents: 'none',
        },
        '.cm-cursorLayer': {
          zIndex: '6',
        },
        '&.image-line-focused .cm-cursorLayer': {
          opacity: '0',
        },
        '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
          backgroundColor: 'var(--selection-bg)',
        },
        '.cm-selectionMatch': {
          borderRadius: '3px',
          backgroundColor: 'oklch(74% 0.09 252 / 0.62)',
        },
      }),
      selectionMatchHighlighter,
      selectionRightFill,
      editorScrollTail,
      blockField,
      markdownBlockPreviewField,
      markdownSourceField,
      foldedBlockField,
      searchDecorationField,
      blockDecorations,
      blockGutterDecorations,
      blockFoldLineNumberMarkers,
      blockFoldWidgetLineNumberMarker,
      EditorView.editorAttributes.compute([blockField], state => {
        const blocks = state.field(blockField)
        const lastIndex = blocks.length - 1
        if (lastIndex < 0) return { class: '' }
        return { class: lastIndex % 2 === 0 ? 'last-block-even' : 'last-block-odd' }
      }),
      activeImageLineField,
      editorBufferPath ? rememberImageWidths(window.localStorage, editorBufferPath) : imagePresentation,
      imagePointerGestures,
      richDecorations,
      markdownStrongPreview,
      markdownBlockPreview,
      blockFoldDecorations,
      protectDelimiters,
      delimiterChangeProtection,
      markdownBlockPreviewChangeProtection,
      foldedBlockChangeProtection,
      autoDetectPlugin,
      EditorView.domEventHandlers({
        keydown(event, view) {
          return handleEditorShortcut(event, view)
        },
        click(event, view) {
          return openMarkdownLinkFromClick(event, view)
        },
        copy(event, view) {
          return copyVisibleSelection(event, view)
        },
        cut(event, view) {
          return cutVisibleSelection(event, view)
        },
        paste(event, view) {
          const items = Array.from(event.clipboardData?.items || [])
          const image = items.find(item => item.type.startsWith('image/'))
          const activeImageLine = activeImageLineRange(view)
          if (!image) {
            if (!activeImageLine) return false
            const text = event.clipboardData?.getData('text/plain') || ''
            event.preventDefault()
            view.dispatch({
              changes: { from: activeImageLine.from, to: activeImageLine.to, insert: text },
              selection: EditorSelection.cursor(activeImageLine.from + text.length),
              effects: setActiveImageLine.of(null),
              annotations: internalBlockEdit.of(true),
              userEvent: 'input.paste',
            })
            scheduleSave()
            return true
          }
          event.preventDefault()
          const file = image.getAsFile()
          if (file) void pasteImage(view, file)
          return true
        },
      }),
      EditorView.updateListener.of(update => {
        const previewChanged = update.transactions.some(transaction =>
          transaction.effects.some(effect => effect.is(setMarkdownBlockPreview) || effect.is(setMarkdownSource)),
        )
        const foldChanged = update.transactions.some(transaction =>
          transaction.effects.some(effect => effect.is(setBlockFold) || effect.is(replaceBlockFolds)),
        )
        if (update.docChanged || foldChanged) syncFoldMetadata(update.view)
        if (update.docChanged) {
          for (const pending of pendingImagePastes) {
            let targetRemoved = false
            update.changes.iterChangedRanges((from, to) => {
              if (from === to) return
              targetRemoved ||= pending.target.ranges.some(range => range.empty
                ? from < range.from && to > range.to
                : from <= range.from && to >= range.to)
            })
            if (targetRemoved) {
              pendingImagePastes.delete(pending)
              continue
            }
            pending.selection = pending.selection.map(update.changes)
            pending.target = pending.target.map(update.changes)
          }
          mapAiSuggestionRanges(update)
          if (!applyingExternalReload) scheduleSave()
          scheduleSearchRefresh()
        }
        if (foldChanged && !applyingExternalReload) scheduleSave()
        if (update.startState.field(imagePresentation) !== update.state.field(imagePresentation)) syncImageExpansion(update.view)
        if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged || previewChanged || foldChanged) {
          clearImageEditWhenSelectionLeaves(update.view)
          updateImageFocusClass(update.view)
          if (normalizeSelectionToBlockContent(update.view)) return
          updateStatus(update.view)
          scheduleBlockToolbarUpdate(update.view)
        }
        if (update.docChanged || update.selectionSet) {
          scheduleCursorSave(update.view)
        }
        if (update.selectionSet && searchVisible.value && searchScope.value === 'block') {
          scheduleSearchRefresh()
        }
        if (
          store.settings.hoverMinimap
          && (update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged || previewChanged || foldChanged)
        ) {
          minimapDocTick.value += 1
        }
      }),
    ],
  })

  view = new EditorView({ state, parent: editorMount.value })
  editorViewRef.value = view
  editorScrollElement = view.scrollDOM
  lastEditorScrollTop = editorScrollElement.scrollTop
  lastEditorScrollTime = performance.now()
  editorScrollElement.addEventListener('scroll', onEditorScroll, { passive: true })
  applyEditorViewSettings(view)
  restoreCursorOrMoveToEditableContent(view)
  restorePersistedBlockFolds(view)
  syncImageExpansion(view)
  updateImageFocusClass(view)
  updateStatus(view)
  scheduleBlockToolbarUpdate(view)
  view.focus()
}

function contentStartLineNumber(state: EditorState, block: ScratchBlock) {
  const line = state.doc.lineAt(block.content.from)
  if (line.to < block.content.from && line.number < state.doc.lines) {
    return line.number + 1
  }
  return line.number
}

function moveCursorToEditableContent(editor: EditorView) {
  const firstBlock = editor.state.field(blockField)[0]
  if (!firstBlock) return
  editor.dispatch({
    selection: EditorSelection.cursor(firstBlock.content.from),
    effects: EditorView.scrollIntoView(firstBlock.content.from, { y: 'start' }),
  })
}

function restoreCursorOrMoveToEditableContent(editor: EditorView) {
  const identifier = editorBufferPath
  const blocks = editor.state.field(blockField)
  const stored = identifier ? readCursorAnchor(window.localStorage, identifier) : null
  const anchor = validateCursorAnchor(
    stored,
    editor.state.doc.length,
    blocks.map(block => block.delimiter),
  )
  if (anchor === null) {
    moveCursorToEditableContent(editor)
    return
  }
  editor.dispatch({
    selection: EditorSelection.cursor(anchor),
    effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
  })
}

function restorePersistedBlockFolds(editor: EditorView) {
  const ranges = note?.metadata.foldedRanges || []
  const selectionHead = editor.state.selection.main.head
  const entries = editor.state.field(blockField)
    .filter(block => ranges.some(range => range.from === block.content.from && range.to === block.content.to))
    .map(block => ({
      anchor: block.content.from,
      resumeOffset: selectionHead >= block.content.from && selectionHead <= block.content.to
        ? selectionHead - block.content.from
        : 0,
    }))
  if (ranges.length === 0 && editor.state.field(foldedBlockField).length === 0) return
  editor.dispatch({ effects: replaceBlockFolds.of(entries) })
}

function syncFoldMetadata(editor: EditorView) {
  if (!note) return
  const entries = editor.state.field(foldedBlockField)
  const blocks = editor.state.field(blockField)
  const ranges = entries.flatMap(entry => {
    const block = blocks.find(candidate => candidate.content.from === entry.anchor)
    return block ? [{ from: block.content.from, to: block.content.to }] : []
  })
  if (ranges.length > 0) note.metadata.foldedRanges = ranges
  else delete note.metadata.foldedRanges
}

function scheduleCursorSave(editor: EditorView) {
  if (cursorSaveTimer) window.clearTimeout(cursorSaveTimer)
  const identifier = editorBufferPath
  const anchor = editor.state.selection.main.head
  cursorSaveTimer = window.setTimeout(() => {
    cursorSaveTimer = null
    if (identifier) writeCursorAnchor(window.localStorage, identifier, anchor)
  }, 200)
}

function flushCursorSaveSync() {
  if (cursorSaveTimer) {
    window.clearTimeout(cursorSaveTimer)
    cursorSaveTimer = null
  }
  if (view && editorBufferPath) {
    writeCursorAnchor(window.localStorage, editorBufferPath, view.state.selection.main.head)
  }
}

function focusEditorContent() {
  if (!view) return
  const block = activeBlock(view.state) || view.state.field(blockField)[0]
  if (block && view.state.selection.main.head < block.content.from) {
    view.dispatch({ selection: EditorSelection.cursor(block.content.from) })
  }
  view.focus()
}

function visibleTextForRange(state: EditorState, from: number, to: number) {
  const blocks = state.field(blockField)
  const parts: string[] = []

  for (const block of blocks) {
    const partFrom = Math.max(from, block.content.from)
    const partTo = Math.min(to, block.content.to)
    if (partFrom >= partTo) continue

    const text = state.doc.sliceString(partFrom, partTo)
    if (parts.length > 0 && text.length > 0) {
      const previous = parts[parts.length - 1]
      if (!previous.endsWith('\n') && !text.startsWith('\n')) {
        parts.push('\n')
      }
    }
    parts.push(text)
  }

  return parts.join('')
}

function visibleSelectionText(editor: EditorView) {
  const ranges = editor.state.selection.ranges.filter(range => !range.empty)
  if (ranges.length === 0) return null
  return ranges
    .map(range => visibleTextForRange(editor.state, range.from, range.to))
    .join('\n')
}

function visibleSelectionRange(editor: EditorView) {
  const ranges = editor.state.selection.ranges.filter(range => !range.empty)
  if (ranges.length === 0) return null
  return {
    from: Math.min(...ranges.map(range => range.from)),
    to: Math.max(...ranges.map(range => range.to)),
  }
}

function sameBlockPosition(block: ScratchBlock | null, candidate: ScratchBlock) {
  return Boolean(block &&
    block.delimiter.from === candidate.delimiter.from &&
    block.content.from === candidate.content.from &&
    block.range.to === candidate.range.to)
}

function blockForAiSource(editor: EditorView) {
  const blocks = editor.state.field(blockField)
  const head = editor.state.selection.main.head
  const inContent = blocks.find(block => block.content.from <= head && block.content.to >= head)
  if (inContent) return inContent

  const active = activeBlock(editor.state)
  if (active) return active

  const matchingCurrent = blocks.find(block => sameBlockPosition(currentBlock.value, block))
  if (matchingCurrent) return matchingCurrent

  return blocks.find(block => block.content.to >= head) || blocks[blocks.length - 1]
}

function aiSourceForEditor(editor: EditorView) {
  const selectionRange = visibleSelectionRange(editor)
  const selected = visibleSelectionText(editor)?.trim()
  const block = blockForAiSource(editor)
  const blockText = block
    ? editor.state.doc.sliceString(block.content.from, block.content.to).trim()
    : ''
  return {
    input: selected || blockText,
    language: block?.language || store.settings.defaultLanguage,
    scope: selected ? 'selection' as const : 'block' as const,
    range: selectionRange || (block ? { from: block.content.from, to: block.content.to } : null),
  }
}

function sanitizeAiBlockContent(content: string) {
  return content
    .replace(/^---block:.*$/gm, '---')
    .trim()
}

function todoBodyFromLine(line: string) {
  return line.match(/^\s*[-*]\s*\[[ xX]\]\s*(.+?)\s*$/)?.[1]?.trim() || ''
}

function isLikelyActionableTodo(body: string) {
  const text = body.trim()
  if (!text || /[:：]\s*$/.test(text)) return false
  if (/^(讨论|交流|周报内容|AI\s*工具对齐|模式调整|本周目标|下阶段规划)$/i.test(text)) return false

  return /(确认|判断|修复|处理|重启|读|推进|跟进|申请|建设|支持|交付|评估|测试|验证|自测|跑|收集|补齐|打标|通知|登录|扫描|使用|分析|解决|优化|覆盖|联调|归因|治理|拆解|上线|发布|检查|整理|迁移|接入|创建|更新|改|写|看|找|补|review|fix|update|verify|test|ship|release|deploy|implement|support|create)/i.test(text)
}

function sanitizeAiTodoContent(content: string) {
  return sanitizeAiBlockContent(content)
    .split('\n')
    .map(line => todoBodyFromLine(line))
    .filter(body => isLikelyActionableTodo(body))
    .map(body => `- [ ] ${body}`)
    .join('\n')
    .trim()
}

function insertAiBlockAfterCurrent(editor: EditorView, content: string, options: { todo?: boolean } = {}) {
  const cleanContent = options.todo ? sanitizeAiTodoContent(content) : sanitizeAiBlockContent(content)
  if (!cleanContent) return false

  const blocks = editor.state.field(blockField)
  const block = activeBlock(editor.state) || blocks[blocks.length - 1]
  const position = block?.range.to ?? editor.state.doc.length
  const delimiter = blockDelimiter('markdown', false)
  const insert = `${delimiter}${cleanContent}`

  editor.dispatch({
    changes: { from: position, to: position, insert },
    selection: EditorSelection.cursor(position + insert.length),
    annotations: internalBlockEdit.of(true),
    scrollIntoView: true,
  })
  editor.focus()
  updateStatus(editor)
  scheduleSave()
  return true
}

function aiSuggestionFrameBounds() {
  const host = editorHost.value
  const hostRect = host?.getBoundingClientRect()
  const hostWidth = Math.max(1, hostRect?.width ?? window.innerWidth)
  const hostHeight = Math.max(1, hostRect?.height ?? window.innerHeight)
  const margin = Math.max(AI_POPOVER_MIN_MARGIN, Math.round(store.settings.fontSize * 0.7))
  const verticalMargin = hostHeight < AI_POPOVER_COMPACT_HEIGHT ? 4 : margin
  const availableWidth = Math.max(1, hostWidth - margin * 2)
  const availableHeight = Math.max(1, hostHeight - verticalMargin * 2)
  return {
    hostWidth,
    hostHeight,
    margin,
    verticalMargin,
    minWidth: Math.min(AI_POPOVER_MIN_WIDTH, availableWidth),
    minHeight: Math.min(AI_POPOVER_MIN_HEIGHT, availableHeight),
    maxWidth: availableWidth,
    maxHeight: availableHeight,
  }
}

function defaultAiSuggestionSize(): Pick<AiSuggestionFrame, 'width' | 'height'> {
  const bounds = aiSuggestionFrameBounds()
  return {
    width: Math.min(
      bounds.maxWidth,
      Math.max(bounds.minWidth, Math.round(store.settings.fontSize * AI_POPOVER_WIDTH_FACTOR)),
    ),
    height: Math.min(
      bounds.maxHeight,
      Math.max(bounds.minHeight, Math.round(store.settings.fontSize * AI_POPOVER_HEIGHT_FACTOR)),
    ),
  }
}

function loadingAiSuggestionInset(bounds: ReturnType<typeof aiSuggestionFrameBounds>) {
  return Math.min(
    Math.max(bounds.margin * 2, 20),
    Math.floor(Math.min(bounds.hostWidth, bounds.hostHeight) / 3),
  )
}

function loadingAiSuggestionVerticalInset(bounds: ReturnType<typeof aiSuggestionFrameBounds>) {
  return bounds.hostHeight < AI_POPOVER_COMPACT_HEIGHT
    ? bounds.verticalMargin
    : loadingAiSuggestionInset(bounds)
}

function loadingAiSuggestionSize(): Pick<AiSuggestionFrame, 'width' | 'height'> {
  const bounds = aiSuggestionFrameBounds()
  const inset = loadingAiSuggestionInset(bounds)
  const availableWidth = Math.max(1, bounds.hostWidth - inset * 2)
  const headerHeight = Math.min(
    44,
    Math.max(36, store.settings.fontSize * 2.3),
  )
  const loadingRowHeight = Math.min(
    56,
    Math.max(44, store.settings.fontSize * 2.9),
  )
  // Reserve space for the popover border as well as both fixed-height rows.
  const requiredHeight = Math.ceil(headerHeight + loadingRowHeight + 2)
  return {
    width: Math.min(
      availableWidth,
      AI_LOADING_POPOVER_MAX_WIDTH,
      Math.max(AI_LOADING_POPOVER_MIN_WIDTH, Math.round(store.settings.fontSize * 22)),
    ),
    height: Math.min(
      Math.max(1, bounds.hostHeight - loadingAiSuggestionVerticalInset(bounds) * 2),
      AI_LOADING_POPOVER_MAX_HEIGHT,
      Math.max(AI_LOADING_POPOVER_MIN_HEIGHT, requiredHeight),
    ),
  }
}

function clampAiSuggestionFrame(frame: AiSuggestionFrame): AiSuggestionFrame {
  const bounds = aiSuggestionFrameBounds()
  const width = Math.min(Math.max(frame.width, bounds.minWidth), bounds.maxWidth)
  const height = Math.min(Math.max(frame.height, bounds.minHeight), bounds.maxHeight)
  const minLeft = bounds.margin
  const minTop = bounds.verticalMargin
  const maxLeft = Math.max(minLeft, bounds.hostWidth - width - bounds.margin)
  const maxTop = Math.max(minTop, bounds.hostHeight - height - bounds.verticalMargin)
  return {
    top: Math.min(Math.max(frame.top, minTop), maxTop),
    left: Math.min(Math.max(frame.left, minLeft), maxLeft),
    width,
    height,
  }
}

function aiSuggestionAnchorPosition(editor: EditorView, from: number) {
  const host = editorHost.value
  if (!host || !editor.visibleRanges.some(range => range.from <= from && from <= range.to)) return null
  const coords = editor.coordsAtPos(from)
  if (!coords) return null
  const scrollerRect = editor.scrollDOM.getBoundingClientRect()
  // coordsAtPos can resolve positions just outside CodeMirror's rendered
  // viewport. Treat those anchors as offscreen so a completed card never
  // reappears at a clamped viewport edge after the user has scrolled away.
  if (coords.bottom <= scrollerRect.top || coords.top >= scrollerRect.bottom) return null
  const hostRect = host.getBoundingClientRect()
  return {
    top: coords.bottom - hostRect.top,
    left: coords.left - hostRect.left,
  }
}

function loadingAiSuggestionPosition(editor: EditorView, from: number, width: number) {
  const bounds = aiSuggestionFrameBounds()
  const anchor = aiSuggestionAnchorPosition(editor, from)
  const inset = loadingAiSuggestionInset(bounds)
  const left = Math.min(
    Math.max(inset, (bounds.hostWidth - width) / 2),
    Math.max(inset, bounds.hostWidth - width - inset),
  )
  return {
    top: Math.max(inset, (anchor?.top ?? inset) + bounds.margin),
    left,
  }
}

function clampLoadingAiSuggestionFrame(frame: AiSuggestionFrame): AiSuggestionFrame {
  const bounds = aiSuggestionFrameBounds()
  const inset = loadingAiSuggestionInset(bounds)
  const verticalInset = loadingAiSuggestionVerticalInset(bounds)
  const maxWidth = Math.max(1, bounds.hostWidth - inset * 2)
  const maxHeight = Math.max(1, bounds.hostHeight - verticalInset * 2)
  const width = Math.min(Math.max(1, frame.width), maxWidth)
  const height = Math.min(Math.max(1, frame.height), maxHeight)
  return {
    top: Math.min(Math.max(frame.top, verticalInset), Math.max(verticalInset, bounds.hostHeight - height - verticalInset)),
    left: Math.min(Math.max(frame.left, inset), Math.max(inset, bounds.hostWidth - width - inset)),
    width,
    height,
  }
}

function syncAiSuggestionPositions(editor = view) {
  if (!editor || aiSuggestions.value.length === 0) return
  const compact = (editorHost.value?.clientHeight ?? window.innerHeight) < AI_POPOVER_COMPACT_HEIGHT
  aiSuggestions.value = aiSuggestions.value.map(suggestion => {
    const anchor = aiSuggestionAnchorPosition(editor, suggestion.from)
    if (!anchor) return { ...suggestion, visible: false }
    const frame = {
      top: anchor.top + suggestion.anchorOffsetTop,
      left: anchor.left + suggestion.anchorOffsetLeft,
      width: suggestion.width,
      height: suggestion.height,
    }
    const clampFrame = suggestion.status === 'generating' ? clampLoadingAiSuggestionFrame : clampAiSuggestionFrame
    return { ...suggestion, ...(compact ? clampFrame(frame) : frame), visible: true }
  })
}

function updateAiSuggestionFrame(id: string, frame: AiSuggestionFrame) {
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion) return
  const nextFrame = suggestion.status === 'generating'
    ? clampLoadingAiSuggestionFrame(frame)
    : clampAiSuggestionFrame(frame)
  const anchor = view ? aiSuggestionAnchorPosition(view, suggestion.from) : null
  updateAiSuggestion(id, {
    ...nextFrame,
    visible: Boolean(anchor),
    anchorOffsetTop: anchor ? nextFrame.top - anchor.top : suggestion.anchorOffsetTop,
    anchorOffsetLeft: anchor ? nextFrame.left - anchor.left : suggestion.anchorOffsetLeft,
  })
}

function tokenizeDiffText(value: string) {
  const tokens: string[] = []
  const pattern = /\r\n|\n|[ \t]+|[A-Za-z0-9_@./:-]+|\p{Script=Han}+|[^\s]/gu
  let match: RegExpExecArray | null
  while ((match = pattern.exec(value))) {
    tokens.push(match[0])
  }
  return tokens
}

function mergeDiffToken(tokens: AiDiffToken[], text: string, changed: boolean) {
  if (!text) return
  const previous = tokens[tokens.length - 1]
  if (previous && previous.changed === changed && previous.text !== '\n' && text !== '\n') {
    previous.text += text
    return
  }
  tokens.push({ text, changed })
}

function diffTextTokens(sourceText: string, targetText: string) {
  const source = tokenizeDiffText(sourceText)
  const target = tokenizeDiffText(targetText)
  const sourceDiff: AiDiffToken[] = []
  const targetDiff: AiDiffToken[] = []
  const columnCount = target.length + 1
  const table = new Uint32Array((source.length + 1) * columnCount)

  for (let sourceIndex = source.length - 1; sourceIndex >= 0; sourceIndex -= 1) {
    for (let targetIndex = target.length - 1; targetIndex >= 0; targetIndex -= 1) {
      const offset = sourceIndex * columnCount + targetIndex
      table[offset] = source[sourceIndex] === target[targetIndex]
        ? table[(sourceIndex + 1) * columnCount + targetIndex + 1] + 1
        : Math.max(
          table[(sourceIndex + 1) * columnCount + targetIndex],
          table[sourceIndex * columnCount + targetIndex + 1],
        )
    }
  }

  let sourceIndex = 0
  let targetIndex = 0
  while (sourceIndex < source.length && targetIndex < target.length) {
    if (source[sourceIndex] === target[targetIndex]) {
      mergeDiffToken(sourceDiff, source[sourceIndex], false)
      mergeDiffToken(targetDiff, target[targetIndex], false)
      sourceIndex += 1
      targetIndex += 1
    } else if (
      table[(sourceIndex + 1) * columnCount + targetIndex] >=
      table[sourceIndex * columnCount + targetIndex + 1]
    ) {
      mergeDiffToken(sourceDiff, source[sourceIndex], true)
      sourceIndex += 1
    } else {
      mergeDiffToken(targetDiff, target[targetIndex], true)
      targetIndex += 1
    }
  }

  while (sourceIndex < source.length) {
    mergeDiffToken(sourceDiff, source[sourceIndex], true)
    sourceIndex += 1
  }
  while (targetIndex < target.length) {
    mergeDiffToken(targetDiff, target[targetIndex], true)
    targetIndex += 1
  }

  return { sourceDiff, targetDiff }
}

function tokensToDiffLines(tokens: AiDiffToken[], keyPrefix: string): AiDiffLine[] {
  const lines: AiDiffLine[] = []
  let segments: AiDiffSegment[] = []
  let changed = false

  const pushLine = () => {
    lines.push({
      key: `${keyPrefix}-${lines.length}`,
      changed,
      segments: segments.length > 0 ? segments : [{ text: ' ', changed: false }],
    })
    segments = []
    changed = false
  }

  for (const token of tokens) {
    const parts = token.text.split('\n')
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) pushLine()
      const part = parts[index]
      if (!part) continue
      const previous = segments[segments.length - 1]
      if (previous && previous.changed === token.changed) {
        previous.text += part
      } else {
        segments.push({ text: part, changed: token.changed })
      }
      changed = changed || token.changed
    }
  }

  pushLine()
  return lines
}

function buildAiSuggestionDiff(sourceText: string, targetText: string): AiSuggestionDiff {
  const { sourceDiff, targetDiff } = diffTextTokens(sourceText, targetText)
  const sourceLines = tokensToDiffLines(sourceDiff, 'source')
  const targetLines = tokensToDiffLines(targetDiff, 'target')
  return {
    sourceLines,
    targetLines,
    changed: sourceLines.some(line => line.changed) || targetLines.some(line => line.changed),
  }
}

function createAiSuggestionCard(
  editor: EditorView,
  source: ReturnType<typeof aiSourceForEditor>,
  mode: AiCompletionMode,
  instruction = '',
  presentation: AiSuggestionPresentation = 'diff',
) {
  if (!source.range) return null
  const size = loadingAiSuggestionSize()
  const position = loadingAiSuggestionPosition(editor, source.range.from, size.width)
  const frame = clampLoadingAiSuggestionFrame({ ...position, ...size })
  const anchor = aiSuggestionAnchorPosition(editor, source.range.from)
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `ai-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const suggestion: AiSuggestionCard = {
    id,
    mode,
    presentation,
    status: 'generating',
    sourceText: source.input,
    instruction,
    language: source.language,
    sourceDirty: false,
    content: '',
    message: mode === 'extract-todos' ? '提取 Todo 中' : presentation === 'answer' ? '正在回答' : '优化表述中',
    startedAt: performance.now(),
    from: source.range.from,
    to: source.range.to,
    scope: source.scope,
    anchorOffsetTop: frame.top - (anchor?.top ?? 0),
    anchorOffsetLeft: frame.left - (anchor?.left ?? 0),
    visible: Boolean(anchor),
    ...frame,
  }
  aiSuggestions.value = [...aiSuggestions.value, suggestion]
  return suggestion
}

function expandedAiSuggestionFrame(suggestion: AiSuggestionCard) {
  const size = defaultAiSuggestionSize()
  // Expand around the compact loading card instead of jumping back to the text anchor.
  const topDelta = (suggestion.height - size.height) / 2
  const leftDelta = (suggestion.width - size.width) / 2
  const unboundedFrame = {
    top: suggestion.top + topDelta,
    left: suggestion.left + leftDelta,
    ...size,
  }
  const anchor = view ? aiSuggestionAnchorPosition(view, suggestion.from) : null
  const frame = anchor ? clampAiSuggestionFrame(unboundedFrame) : unboundedFrame
  return {
    ...frame,
    // Completion must remain attached to the original source range. When the
    // source is outside the viewport, keep the card hidden until it returns.
    visible: Boolean(anchor),
    anchorOffsetTop: anchor ? frame.top - anchor.top : suggestion.anchorOffsetTop + topDelta,
    anchorOffsetLeft: anchor ? frame.left - anchor.left : suggestion.anchorOffsetLeft + leftDelta,
  }
}

function completeAiSuggestion(id: string, content: string) {
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion) return false
  const cleanContent = sanitizeAiBlockContent(content)
  if (!cleanContent) {
    updateAiSuggestion(id, {
      ...expandedAiSuggestionFrame(suggestion),
      status: 'error',
      message: suggestion.presentation === 'answer' ? '没有可展示的回答' : '没有可展示的建议',
      content: '',
    })
    return false
  }
  updateAiSuggestion(id, {
    ...expandedAiSuggestionFrame(suggestion),
    status: 'ready',
    message: suggestion.presentation === 'answer' ? '已生成回答' : '已生成建议',
    content: cleanContent,
  })
  return true
}

function failAiSuggestion(id: string, message: string) {
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion) return
  updateAiSuggestion(id, {
    ...expandedAiSuggestionFrame(suggestion),
    status: 'error',
    message,
  })
}

function markAiSuggestionStale(id: string) {
  updateAiSuggestion(id, {
    status: 'stale',
    message: '原文已变化，请复制、插入新块或回到原文后重新生成',
  })
}

function resetAiSuggestionForRetry(suggestion: AiSuggestionCard) {
  if (!view) return null
  if (!sourceStillMatchesSuggestion(suggestion)) {
    markAiSuggestionStale(suggestion.id)
    setAiStatus('AI：原文已变化，请回到原文后重新生成')
    return null
  }

  const size = loadingAiSuggestionSize()
  const position = loadingAiSuggestionPosition(view, suggestion.from, size.width)
  const frame = clampLoadingAiSuggestionFrame({ ...position, ...size })
  const anchor = aiSuggestionAnchorPosition(view, suggestion.from)
  updateAiSuggestion(suggestion.id, {
    ...frame,
    status: 'generating',
    sourceDirty: false,
    content: '',
    startedAt: performance.now(),
    message: suggestion.mode === 'extract-todos'
      ? '提取 Todo 中'
      : suggestion.presentation === 'answer'
        ? '正在回答'
        : '优化表述中',
    visible: Boolean(anchor),
    anchorOffsetTop: anchor ? frame.top - anchor.top : suggestion.anchorOffsetTop,
    anchorOffsetLeft: anchor ? frame.left - anchor.left : suggestion.anchorOffsetLeft,
  })
  return aiSuggestions.value.find(item => item.id === suggestion.id) ?? null
}

function aiSuggestionDiff(suggestion: AiSuggestionCard) {
  if (suggestion.presentation !== 'diff' || !suggestion.content) return null
  return buildAiSuggestionDiff(suggestion.sourceText, suggestion.content)
}

function sourceStillMatchesSuggestion(suggestion: AiSuggestionCard) {
  if (!view) return false
  if (suggestion.sourceDirty) return false
  if (suggestion.from < 0 || suggestion.to > view.state.doc.length || suggestion.from > suggestion.to) return false
  return view.state.doc.sliceString(suggestion.from, suggestion.to) === suggestion.sourceText
}

function replaceWithAiSuggestion(id: string) {
  if (!view) return
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion || suggestion.status !== 'ready') return
  if (!sourceStillMatchesSuggestion(suggestion)) {
    markAiSuggestionStale(id)
    setAiStatus('AI：原文已变化，未替换', true)
    return
  }
  if (!snapshotCurrentSync('ai-polish-replace')) return
  view.dispatch({
    changes: { from: suggestion.from, to: suggestion.to, insert: suggestion.content },
    selection: EditorSelection.cursor(suggestion.from + suggestion.content.length),
    annotations: internalBlockEdit.of(true),
    scrollIntoView: true,
  })
  dismissAiSuggestion(id)
  view.focus()
  updateStatus(view)
  scheduleSave()
  setAiStatus('AI：已替换原文', true)
}

function insertAiSuggestionAsBlock(id: string) {
  if (!view) return
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion || !suggestion.content || suggestion.status === 'generating') return
  const content = suggestion.content
  if (!snapshotCurrentSync('ai-polish-insert-block')) return
  if (insertAiBlockAfterCurrent(view, content)) {
    dismissAiSuggestion(id)
    setAiStatus('AI：已插入新块', true)
  } else {
    setAiStatus('AI：没有可插入内容')
  }
}

async function copyAiSuggestion(id: string) {
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion?.content) return
  try {
    await navigator.clipboard.writeText(suggestion.content)
    setAiStatus('AI：已复制建议', true)
  } catch {
    setAiStatus('AI：复制失败')
  }
}

function gotoAiSuggestionSource(id: string) {
  if (!view) return
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion) return
  const from = Math.max(0, Math.min(suggestion.from, view.state.doc.length))
  const to = Math.max(from, Math.min(suggestion.to, view.state.doc.length))
  view.dispatch({
    selection: suggestion.scope === 'selection'
      ? EditorSelection.range(from, to)
      : EditorSelection.cursor(from),
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  })
  view.focus()
}

function mapAiSuggestionRanges(update: ViewUpdate) {
  if (aiSuggestions.value.length === 0) return
  aiSuggestions.value = aiSuggestions.value.map(suggestion => {
    let sourceChanged = false
    update.changes.iterChangedRanges((fromA, toA) => {
      if (sourceChanged) return
      if (fromA === toA) {
        sourceChanged = fromA >= suggestion.from && fromA <= suggestion.to
        return
      }
      sourceChanged = fromA < suggestion.to && toA > suggestion.from
    })
    return {
      ...suggestion,
      sourceDirty: suggestion.sourceDirty || sourceChanged,
      from: update.changes.mapPos(suggestion.from, 1),
      to: update.changes.mapPos(suggestion.to, -1),
    }
  })
  syncAiSuggestionPositions(update.view)
}

function activeImageLineRange(editor: EditorView) {
  const activeImageLine = editor.state.field(activeImageLineField, false)
  const selection = editor.state.selection.main
  if (!activeImageLine || activeImageLine.cursor || !selection.empty) return null
  if (selection.head < activeImageLine.from || selection.head > activeImageLine.to) return null
  return activeImageLine
}

function activeImageLineAtSelection(editor: EditorView) {
  const activeImageLine = editor.state.field(activeImageLineField, false)
  const selection = editor.state.selection.main
  if (!activeImageLine || !selection.empty) return null
  if (selection.head < activeImageLine.from || selection.head > activeImageLine.to) return null
  return activeImageLine
}

function updateImageFocusClass(editor: EditorView) {
  const activeImageLine = activeImageLineAtSelection(editor)
  editor.dom.classList.toggle('image-line-focused', Boolean(activeImageLine && !activeImageLine.edit))
}

function revealCursorAroundActiveImage(editor: EditorView, direction: 'left' | 'right') {
  const activeImageLine = editor.state.field(activeImageLineField, false)
  if (activeImageLine?.edit) return false

  if (activeImageLine?.cursor) {
    const shouldLeaveImage =
      (activeImageLine.cursor === 'left' && direction === 'left') ||
      (activeImageLine.cursor === 'right' && direction === 'right')

    if (shouldLeaveImage) {
      const target = adjacentVisibleLinePosition(editor, activeImageLine, direction)
      if (target === null) return true
      editor.dispatch({
        selection: EditorSelection.cursor(target),
        effects: setActiveImageLine.of(null),
        scrollIntoView: true,
      })
      editor.focus()
      updateStatus(editor)
      updateImageFocusClass(editor)
      return true
    }

    setImageCursor(editor, activeImageLine, direction)
    return true
  }

  const selectedImageLine = activeImageLineAtSelection(editor)
  if (selectedImageLine) {
    setImageCursor(editor, selectedImageLine, direction)
    return true
  }

  const boundaryMove = imageArrowBoundaryMove(editor, direction)
  if (!boundaryMove) return false
  setImageCursor(editor, boundaryMove.imageLine, boundaryMove.cursor)
  return true
}

function setImageCursor(editor: EditorView, imageLine: { from: number, to: number, edit: boolean }, cursor: 'left' | 'right') {
  const target = cursor === 'left' ? imageLine.from : imageLine.to
  editor.dispatch({
    selection: EditorSelection.cursor(target),
    effects: setActiveImageLine.of({ from: imageLine.from, to: imageLine.to, edit: false, cursor }),
    scrollIntoView: true,
  })
  editor.focus()
  updateStatus(editor)
  updateImageFocusClass(editor)
}

function imageArrowBoundaryMove(editor: EditorView, direction: 'left' | 'right') {
  const selection = editor.state.selection.main
  if (!selection.empty) return null

  const imageLines = allImageLines(editor)
  const boundaryImage = imageLines.find(imageLine => {
    if (direction === 'left') return selection.head === imageLine.to
    return selection.head === imageLine.from
  })
  if (boundaryImage) {
    return { imageLine: boundaryImage, cursor: direction } as const
  }

  const visibleLines = visibleContentLines(editor)
  const currentLineIndex = visibleLines.findIndex(line => line.from <= selection.head && selection.head <= line.to)
  if (currentLineIndex === -1) return null

  if (direction === 'left' && selection.head === visibleLines[currentLineIndex].from && currentLineIndex > 0) {
    const previousLine = visibleLines[currentLineIndex - 1]
    const previousImage = imageLines.find(imageLine => previousLine.from <= imageLine.from && imageLine.to <= previousLine.to)
    return previousImage ? { imageLine: previousImage, cursor: 'right' as const } : null
  }

  if (direction === 'right' && selection.head === visibleLines[currentLineIndex].to && currentLineIndex < visibleLines.length - 1) {
    const nextLine = visibleLines[currentLineIndex + 1]
    const nextImage = imageLines.find(imageLine => nextLine.from <= imageLine.from && imageLine.to <= nextLine.to)
    return nextImage ? { imageLine: nextImage, cursor: 'left' as const } : null
  }

  return null
}

function allImageLines(editor: EditorView) {
  return editor.state.field(blockField).flatMap(block => imageLinesInBlock(editor, block))
}

function visibleContentLines(editor: EditorView) {
  const lines: Array<{ from: number, to: number }> = []
  for (const block of editor.state.field(blockField)) {
    const firstLine = editor.state.doc.lineAt(block.content.from).number
    const lastLine = editor.state.doc.lineAt(block.content.to).number
    for (let lineNumber = firstLine; lineNumber <= lastLine; lineNumber += 1) {
      const line = editor.state.doc.line(lineNumber)
      const from = Math.max(line.from, block.content.from)
      const to = Math.min(line.to, block.content.to)
      if (from <= to) lines.push({ from, to })
    }
  }
  return lines
}

function imageLinesInBlock(editor: EditorView, block: ScratchBlock) {
  if (isMarkdownSource(editor.state, block)) return []
  const images = editor.state.field(imagePresentation).liveByBlock.get(block.content.from) || []
  return images.map(({ from, to }) => ({ from, to, edit: false }))
}

function adjacentVisibleLinePosition(editor: EditorView, activeImageLine: { from: number, to: number }, direction: 'left' | 'right') {
  const lines = visibleContentLines(editor)
  const index = lines.findIndex(line => line.from <= activeImageLine.from && line.to >= activeImageLine.from)
  if (index === -1) return null
  if (direction === 'left') {
    return index > 0 ? lines[index - 1].to : null
  }
  return index < lines.length - 1 ? lines[index + 1].from : null
}

function clearImageEditWhenSelectionLeaves(editor: EditorView) {
  const activeImageLine = editor.state.field(activeImageLineField, false)
  if (!activeImageLine?.edit && !activeImageLine?.cursor) return

  const selection = editor.state.selection.main
  const stillInsideImageLine =
    selection.from >= activeImageLine.from &&
    selection.to <= activeImageLine.to

  if (stillInsideImageLine) return

  editor.dispatch({ effects: setActiveImageLine.of(null) })
}

function markdownPreviewSelectionText() {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return null
  const anchorElement = selection.anchorNode instanceof Element
    ? selection.anchorNode
    : selection.anchorNode.parentElement
  const preview = anchorElement?.closest('.markdown-preview')
  if (!(preview instanceof HTMLElement) || !preview.contains(selection.focusNode)) return null
  return selection.toString()
}

function copyVisibleSelection(event: ClipboardEvent, editor: EditorView) {
  const previewText = markdownPreviewSelectionText()
  if (previewText !== null) {
    event.clipboardData?.setData('text/plain', previewText)
    event.preventDefault()
    return true
  }
  const activeImageLine = activeImageLineRange(editor)
  const text = activeImageLine
    ? editor.state.doc.sliceString(activeImageLine.from, activeImageLine.to)
    : visibleSelectionText(editor)
  if (text === null) return false
  event.clipboardData?.setData('text/plain', text)
  event.preventDefault()
  return true
}

function selectedContentSegments(editor: EditorView) {
  const blocks = editor.state.field(blockField)
  const segments: Array<{ from: number, to: number }> = []

  for (const range of editor.state.selection.ranges) {
    if (range.empty) continue
    for (const block of blocks) {
      const from = Math.max(range.from, block.content.from)
      const to = Math.min(range.to, block.content.to)
      if (from < to) segments.push({ from, to })
    }
  }

  return segments
    .sort((left, right) => left.from - right.from || left.to - right.to)
    .reduce<Array<{ from: number, to: number }>>((merged, segment) => {
      const previous = merged[merged.length - 1]
      if (previous && segment.from <= previous.to) {
        previous.to = Math.max(previous.to, segment.to)
      } else {
        merged.push({ ...segment })
      }
      return merged
    }, [])
}

function cutVisibleSelection(event: ClipboardEvent, editor: EditorView) {
  const previewText = markdownPreviewSelectionText()
  if (previewText !== null) {
    event.clipboardData?.setData('text/plain', previewText)
    event.preventDefault()
    return true
  }
  const activeImageLine = activeImageLineRange(editor)
  const text = activeImageLine
    ? editor.state.doc.sliceString(activeImageLine.from, activeImageLine.to)
    : visibleSelectionText(editor)
  if (text === null) return false

  event.clipboardData?.setData('text/plain', text)
  event.preventDefault()

  if (activeImageLine) {
    editor.dispatch({
      changes: { from: activeImageLine.from, to: activeImageLine.to, insert: '' },
      selection: EditorSelection.cursor(activeImageLine.from),
      effects: setActiveImageLine.of(null),
      annotations: internalBlockEdit.of(true),
      userEvent: 'delete.cut',
    })
    updateStatus(editor)
    scheduleSave()
    return true
  }

  const segments = selectedContentSegments(editor)
  if (segments.length === 0) return true

  editor.dispatch({
    changes: segments.map(segment => ({ from: segment.from, to: segment.to, insert: '' })),
    selection: EditorSelection.cursor(segments[0].from),
    annotations: internalBlockEdit.of(true),
    userEvent: 'delete.cut',
  })
  updateStatus(editor)
  scheduleSave()
  return true
}

function normalizeSelectionToBlockContent(editor: EditorView) {
  const selection = editor.state.selection.main
  if (!selection.empty) return false

  const block = blockForToolbar(editor)
  if (!block || selection.head >= block.content.from) return false

  editor.dispatch({
    selection: EditorSelection.cursor(block.content.from),
  })
  return true
}

function updateStatus(editor: EditorView) {
  const block = activeBlock(editor.state)
  currentBlock.value = block || null
  currentMarkdownMode.value = block ? markdownBlockMode(editor.state, block) : 'live'
  currentBlockFolded.value = Boolean(block && isBlockFolded(editor.state, block))
  const line = editor.state.doc.lineAt(editor.state.selection.main.head)
  const blockStartLine = block ? contentStartLineNumber(editor.state, block) : 1
  cursorLabel.value = `${line.number - blockStartLine + 1}:${editor.state.selection.main.head - line.from + 1}`
}

function scheduleBlockToolbarUpdate(editor = view) {
  if (blockToolbarFrame) {
    window.cancelAnimationFrame(blockToolbarFrame)
  }
  blockToolbarFrame = window.requestAnimationFrame(() => {
    blockToolbarFrame = null
    updateBlockToolbar(editor)
    updateAiQuickActions(editor)
  })
}

function hideAiQuickActions() {
  if (!aiQuickActions.value.visible) return
  aiQuickActions.value = { ...aiQuickActions.value, visible: false }
}

function preserveAiQuickActionSelection(event: MouseEvent) {
  if (event.target instanceof HTMLInputElement) return
  event.preventDefault()
}

function updateAiQuickActions(editor: EditorView | null) {
  const quickEditorHasFocus = aiQuickActions.value.editing
    && document.activeElement === aiQuickEditorInput.value
  if (
    !editor ||
    !editorHost.value ||
    (!editor.hasFocus && !quickEditorHasFocus) ||
    !store.settings.ai.enabled ||
    !store.settings.ai.hasApiKey
  ) {
    hideAiQuickActions()
    return
  }

  const range = visibleSelectionRange(editor)
  if (!range) {
    hideAiQuickActions()
    return
  }

  const selectionIsVisible = editor.visibleRanges.some(visible =>
    visible.to >= range.from && visible.from <= range.to,
  )
  const startCoords = editor.coordsAtPos(range.from, -1)
  const endCoords = editor.coordsAtPos(range.to, -1)
  if (!selectionIsVisible || !startCoords || !endCoords) {
    hideAiQuickActions()
    return
  }

  const hostRect = editorHost.value.getBoundingClientRect()
  const left = hostRect.width / 2
  const requiredAboveSpace = AI_QUICK_ACTIONS_HEIGHT + AI_QUICK_ACTIONS_MARGIN + AI_QUICK_EDITOR_GAP + AI_QUICK_EDITOR_HEIGHT
  const placement = startCoords.top - hostRect.top >= requiredAboveSpace ? 'above' : 'below'
  const top = placement === 'above'
    ? startCoords.top - hostRect.top - AI_QUICK_ACTIONS_HEIGHT - AI_QUICK_ACTIONS_MARGIN
    : Math.min(
        hostRect.height - AI_QUICK_ACTIONS_HEIGHT - AI_QUICK_ACTIONS_MARGIN,
        endCoords.bottom - hostRect.top + AI_QUICK_ACTIONS_MARGIN,
      )
  const rangeKey = `${range.from}:${range.to}`
  const keepsEditorState = aiQuickActions.value.range === rangeKey

  aiQuickActions.value = {
    ...aiQuickActions.value,
    visible: true,
    top: Math.max(AI_QUICK_ACTIONS_MARGIN, top),
    left,
    placement,
    range: rangeKey,
    editing: keepsEditorState ? aiQuickActions.value.editing : false,
    instruction: keepsEditorState ? aiQuickActions.value.instruction : '',
  }
}

function updateBlockToolbar(editor: EditorView | null, revealForKeyboard = false) {
  const toolbarFocused = Boolean(document.activeElement?.closest('.block-toolbar'))
  const shouldReveal = revealForKeyboard || blockToolbarPointerActive.value || blockAiMenuOpen.value || toolbarFocused
  if (
    !editor
    || !editorHost.value
    || !shouldReveal
    || (minimapActive.value && !blockAiMenuOpen.value)
  ) {
    blockToolbar.value = { ...blockToolbar.value, visible: false }
    return
  }

  const block = blockForToolbar(editor)
  if (!block) {
    blockToolbar.value = { ...blockToolbar.value, visible: false }
    return
  }

  const blockIsVisible = editor.visibleRanges.some(range =>
    range.to >= block.content.from && range.from <= block.content.to,
  )
  if (!blockIsVisible) {
    blockToolbar.value = { ...blockToolbar.value, visible: false }
    return
  }

  const hostRect = editorHost.value.getBoundingClientRect()
  blockToolbar.value = {
    visible: true,
    top: blockToolbarTop(editor, block, hostRect),
  }
}

function onEditorScroll() {
  if (blockAiMenuOpen.value) closeBlockAiMenu()
  if (!imageToggleButton.value || document.activeElement !== imageToggleButton.value) hideBlockToolbar()
  updateScrollJump()
  syncAiSuggestionPositions()
  scheduleBlockToolbarUpdate()
}

function hideBlockToolbar() {
  blockToolbarPointerActive.value = false
  blockAiMenuOpen.value = false
  blockToolbar.value = { ...blockToolbar.value, visible: false }
}

function onEditorInteraction(event: Event) {
  if (!(event instanceof KeyboardEvent && (
    ['Control', 'Meta', 'Shift'].includes(event.key)
    || ((event.ctrlKey || event.metaKey) && ['=', '+', '-', '0'].includes(event.key))
  ))) clearZoomReadingPosition()
  if (event.target instanceof Element && event.target.closest('.cm-editor')
    && !event.target.closest('.image-frame')) {
    hideBlockToolbar()
  }
}

function onEditorHostMouseMove(event: MouseEvent) {
  if (event.buttons !== 0) return
  if (minimapActive.value && !blockAiMenuOpen.value) {
    setBlockToolbarPointerActive(false)
    return
  }
  // Keep the target while moving up to actions that float over the previous block.
  if (!blockToolbar.value.visible || !isBlockToolbarRevealArea(event.clientX, event.clientY)) {
    activatePresentedBlockAtY(event.clientY)
  }
  setBlockToolbarPointerActive(isBlockToolbarRevealArea(event.clientX, event.clientY))
}

function activatePresentedBlockAtY(clientY: number) {
  if (!view) return
  const presentation = Array.from(view.dom.querySelectorAll<HTMLElement>('.markdown-preview, .block-fold-summary'))
    .find(element => {
      const rect = element.getBoundingClientRect()
      return clientY >= rect.top && clientY <= rect.bottom
    })
  const anchor = Number(presentation?.dataset.contentAnchor)
  if (!Number.isInteger(anchor)) return
  const block = view.state.field(blockField).find(item => item.content.from === anchor)
  if (!block) return
  currentBlock.value = block
  currentMarkdownMode.value = markdownBlockMode(view.state, block)
  currentBlockFolded.value = isBlockFolded(view.state, block)
}

function blockForToolbar(editor: EditorView) {
  const tracked = currentBlock.value
  if (tracked && (isMarkdownBlockPreviewed(editor.state, tracked) || isBlockFolded(editor.state, tracked))) return tracked
  return activeBlock(editor.state)
}

function isBlockToolbarHotZone(clientX: number, clientY: number) {
  if (!editorHost.value || !view) return false
  const rect = editorHost.value.getBoundingClientRect()
  const block = blockForToolbar(view)
  if (!block) return false
  const top = rect.top + Math.max(8, blockToolbarAnchorTop(view, block, rect))
  return clientX >= rect.right - BLOCK_TOOLBAR_HOT_ZONE_WIDTH
    && clientX <= rect.right
    && clientY >= top
    && clientY <= Math.min(rect.bottom, top + BLOCK_TOOLBAR_HOT_ZONE_HEIGHT)
}

function blockToolbarAnchorTop(editor: EditorView, block: ScratchBlock, hostRect: DOMRect) {
  const presentation = editor.dom.querySelector<HTMLElement>(
    `.markdown-preview[data-content-anchor="${block.content.from}"], .block-fold-summary[data-content-anchor="${block.content.from}"]`,
  )
  const top = presentation
    ? presentation.getBoundingClientRect().top
    : editor.documentTop + editor.lineBlockAt(block.content.from).top
  return top - hostRect.top
}

function blockToolbarTop(editor: EditorView, block: ScratchBlock, hostRect: DOMRect) {
  const anchorTop = blockToolbarAnchorTop(editor, block, hostRect)
  const aboveTop = anchorTop - BLOCK_TOOLBAR_HEIGHT - BLOCK_TOOLBAR_GAP
  return aboveTop >= 8 ? aboveTop : Math.max(8, anchorTop + BLOCK_TOOLBAR_GAP)
}

function isBlockToolbarRevealArea(clientX: number, clientY: number) {
  if (isBlockToolbarHotZone(clientX, clientY)) return true

  const toolbar = document.querySelector<HTMLElement>('.block-toolbar')
  if (!toolbar) return false
  const rect = toolbar.getBoundingClientRect()
  const hostRect = editorHost.value?.getBoundingClientRect()
  const block = view && blockForToolbar(view)
  const bridgeBottom = view && block && hostRect
    ? hostRect.top + blockToolbarAnchorTop(view, block, hostRect) + BLOCK_TOOLBAR_GAP
    : rect.bottom
  return clientX >= rect.left
    && clientX <= rect.right
    && clientY >= rect.top
    && clientY <= Math.max(rect.bottom, bridgeBottom)
}

function setBlockToolbarPointerActive(active: boolean) {
  if (active === blockToolbarPointerActive.value) return
  blockToolbarPointerActive.value = active
  scheduleBlockToolbarUpdate()
}

function onEditorHostMouseLeave(event: MouseEvent) {
  setBlockToolbarPointerActive(isBlockToolbarRevealArea(event.clientX, event.clientY))
}

function onBlockToolbarMouseEnter() {
  setBlockToolbarPointerActive(true)
}

function onBlockToolbarMouseLeave(event: MouseEvent) {
  setBlockToolbarPointerActive(isBlockToolbarRevealArea(event.clientX, event.clientY))
}

function updateScrollJump() {
  const scroller = editorScrollElement
  if (!scroller) return

  const now = performance.now()
  const scrollTop = scroller.scrollTop
  const delta = scrollTop - lastEditorScrollTop
  const elapsed = Math.max(1, now - lastEditorScrollTime)
  const distance = Math.abs(delta)
  const velocity = distance / elapsed
  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)

  lastEditorScrollTop = scrollTop
  lastEditorScrollTime = now

  if (minimapActive.value || minimapScrolling.value) {
    hideScrollJump()
    return
  }

  if (distance < SCROLL_JUMP_MIN_DELTA) return

  const target: ScrollJumpTarget = delta < 0 ? 'top' : 'bottom'
  const atTarget = target === 'top'
    ? scrollTop <= SCROLL_JUMP_EDGE_TOLERANCE
    : maxScrollTop - scrollTop <= SCROLL_JUMP_EDGE_TOLERANCE

  if (atTarget) {
    hideScrollJump()
    return
  }

  if (distance < SCROLL_JUMP_LARGE_DELTA && velocity < SCROLL_JUMP_MIN_VELOCITY) return

  scrollJump.value = { visible: true, target }
  scheduleScrollJumpHide()
}

function scheduleScrollJumpHide() {
  if (scrollJumpHideTimer) window.clearTimeout(scrollJumpHideTimer)
  scrollJumpHideTimer = window.setTimeout(() => {
    scrollJump.value = { ...scrollJump.value, visible: false }
    scrollJumpHideTimer = null
  }, SCROLL_JUMP_HIDE_DELAY)
}

function hideScrollJump() {
  if (scrollJumpHideTimer) {
    window.clearTimeout(scrollJumpHideTimer)
    scrollJumpHideTimer = null
  }
  scrollJump.value = { ...scrollJump.value, visible: false }
}

function jumpEditorScroll() {
  const scroller = editorScrollElement
  if (!scroller) return

  const target = scrollJump.value.target
  hideScrollJump()
  if (scrollJumpFrame) {
    window.cancelAnimationFrame(scrollJumpFrame)
    scrollJumpFrame = null
  }

  if (target === 'top') {
    scroller.scrollTop = 0
    lastEditorScrollTop = scroller.scrollTop
    lastEditorScrollTime = performance.now()
  } else {
    scrollEditorToBottom()
  }
}

function scrollEditorToBottom(remainingFrames = 3) {
  const scroller = editorScrollElement
  if (!scroller) return

  scroller.scrollTop = scroller.scrollHeight
  if (remainingFrames <= 0) {
    scrollJumpFrame = null
    return
  }

  scrollJumpFrame = window.requestAnimationFrame(() => {
    scrollEditorToBottom(remainingFrames - 1)
  })
}

function onEditorHostResize() {
  clampAiSuggestionFrames()
  scheduleBlockToolbarUpdate()
}

function clampAiSuggestionFrames() {
  if (aiSuggestions.value.length === 0) return
  aiSuggestions.value.forEach(suggestion => {
    updateAiSuggestionFrame(suggestion.id, clampAiSuggestionFrame(suggestion))
  })
}

function aiSuggestionCurrentFrame(id: string): AiSuggestionFrame | null {
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion) return null
  return {
    top: suggestion.top,
    left: suggestion.left,
    width: suggestion.width,
    height: suggestion.height,
  }
}

function startAiPopoverMove(event: PointerEvent, id: string) {
  if (event.button !== 0) return
  const frame = aiSuggestionCurrentFrame(id)
  if (!frame) return
  event.preventDefault()
  stopAiPopoverInteraction()
  aiPopoverInteraction.value = {
    suggestionId: id,
    type: 'move',
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    startFrame: frame,
  }
  window.addEventListener('pointermove', onAiPopoverPointerMove)
  window.addEventListener('pointerup', onAiPopoverPointerUp)
  window.addEventListener('pointercancel', onAiPopoverPointerUp)
}

function startAiPopoverResize(event: PointerEvent, id: string) {
  if (event.button !== 0) return
  const frame = aiSuggestionCurrentFrame(id)
  if (!frame) return
  event.preventDefault()
  stopAiPopoverInteraction()
  aiPopoverInteraction.value = {
    suggestionId: id,
    type: 'resize',
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    startFrame: frame,
  }
  window.addEventListener('pointermove', onAiPopoverPointerMove)
  window.addEventListener('pointerup', onAiPopoverPointerUp)
  window.addEventListener('pointercancel', onAiPopoverPointerUp)
}

function onAiPopoverPointerMove(event: PointerEvent) {
  const interaction = aiPopoverInteraction.value
  if (!interaction || interaction.pointerId !== event.pointerId) return
  event.preventDefault()
  const deltaX = event.clientX - interaction.startX
  const deltaY = event.clientY - interaction.startY
  const nextFrame = interaction.type === 'move'
    ? {
      ...interaction.startFrame,
      left: interaction.startFrame.left + deltaX,
      top: interaction.startFrame.top + deltaY,
    }
    : {
      ...interaction.startFrame,
      width: interaction.startFrame.width + deltaX,
      height: interaction.startFrame.height + deltaY,
    }
  updateAiSuggestionFrame(interaction.suggestionId, nextFrame)
}

function onAiPopoverPointerUp(event: PointerEvent) {
  const interaction = aiPopoverInteraction.value
  if (interaction && interaction.pointerId !== event.pointerId) return
  stopAiPopoverInteraction()
}

function stopAiPopoverInteraction() {
  aiPopoverInteraction.value = null
  window.removeEventListener('pointermove', onAiPopoverPointerMove)
  window.removeEventListener('pointerup', onAiPopoverPointerUp)
  window.removeEventListener('pointercancel', onAiPopoverPointerUp)
}

function scheduleSave() {
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    flushSave()
  }, 350)
}

function flushSave() {
  if (!view || !note) return
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  syncFoldMetadata(view)
  note.content = view.state.doc.toString()
  const raw = serializeNote(note)
  store.saveBuffer(editorBufferPath, raw)
    .catch(error => {
      setAiStatus(`保存失败：${error instanceof Error ? error.message : '无法写入文件'}`)
      void store.refreshRecoveries()
    })
}

function flushSaveSync() {
  flushCursorSaveSync()
  if (!view || !note) return
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  syncFoldMetadata(view)
  note.content = view.state.doc.toString()
  try {
    store.saveBufferSync(editorBufferPath, serializeNote(note))
  } catch (error) {
    setAiStatus(`保存失败：${error instanceof Error ? error.message : '无法写入文件'}`)
    void store.refreshRecoveries()
  }
}

function snapshotCurrentSync(reason: string) {
  if (!view || !note) return false
  syncFoldMetadata(view)
  note.content = view.state.doc.toString()
  try {
    store.snapshotBufferSync(editorBufferPath, serializeNote(note), reason)
    void store.refreshRecoveries()
    return true
  } catch (error) {
    setAiStatus(`数据保护失败：${error instanceof Error ? error.message : '无法创建快照'}`)
    return false
  }
}

function addBlockAfterActive() {
  if (!view) return
  insertBlockAfterCurrent(view, store.settings.defaultLanguage, true, currentBlock.value || undefined)
  updateStatus(view)
  scheduleBlockToolbarUpdate(view)
  scheduleSave()
}

async function restoreRecoveryDraft() {
  if (!view || !note || !store.currentPath || !currentRecovery.value) return
  try {
    const recovery = await store.readRecovery(store.currentPath)
    const recovered = loadNote(recovery.content).content.trim()
    if (!recovered) {
      setAiStatus('恢复草稿为空', true)
      return
    }
    if (!snapshotCurrentSync('restore-recovery')) return

    const doc = view.state.doc.toString()
    const body = recovered.startsWith('---block:')
      ? recovered
      : `${blockDelimiter(store.settings.defaultLanguage, true).trimStart()}${recovered}`
    const insert = `${doc.endsWith('\n') || doc.length === 0 ? '' : '\n'}${body}`
    const from = view.state.doc.length
    view.dispatch({
      changes: { from, insert },
      selection: EditorSelection.cursor(from + insert.length),
      annotations: internalBlockEdit.of(true),
      scrollIntoView: true,
    })
    view.focus()
    updateStatus(view)
    scheduleSave()
    setAiStatus('已插入恢复草稿', true)
  } catch (error) {
    setAiStatus(`恢复失败：${error instanceof Error ? error.message : '无法读取恢复草稿'}`)
  }
}

function removeBlock() {
  if (!view) return
  removeBlockFromKeymap(view, currentBlock.value || undefined)
}

function toggleCurrentBlockFold() {
  if (!view || !currentBlock.value) return
  toggleBlockFold(view, currentBlock.value)
  updateStatus(view)
  scheduleBlockToolbarUpdate(view)
}

function toggleCurrentBlockFoldFromKeymap(editor: EditorView) {
  const block = activeBlock(editor.state)
  if (!block) return false
  const toggled = toggleBlockFold(editor, block)
  if (toggled) {
    updateStatus(editor)
    scheduleBlockToolbarUpdate(editor)
  }
  return toggled
}

function setCurrentMarkdownMode(mode: MarkdownBlockMode) {
  if (!view || currentBlock.value?.language !== 'markdown') return
  const block = currentBlock.value
  if (markdownBlockMode(view.state, block) === mode && !isBlockFolded(view.state, block)) return
  const enabled = mode === 'preview'
  const selection = view.state.selection.main
  const selectionBelongsToBlock = selection.head >= block.content.from
    && selection.head <= block.content.to
  const blockStartTop = view.documentTop + view.lineBlockAt(block.content.from).top
  const viewportTop = view.scrollDOM.getBoundingClientRect().top + view.documentPadding.top
  const visualAnchorTop = enabled && selectionBelongsToBlock
    ? Math.max(blockStartTop, viewportTop)
    : undefined
  const visualOffset = enabled && selectionBelongsToBlock
    ? Math.max(0, (viewportTop - blockStartTop) / view.scaleY)
    : 0
  view.dispatch({
    effects: [
      setBlockFold.of({ anchor: block.content.from, folded: false }),
      setMarkdownBlockPreview.of({
        anchor: block.content.from,
        enabled,
        visualOffset,
      }),
      ...(!enabled ? [setMarkdownSource.of({ anchor: block.content.from, enabled: mode === 'source' })] : []),
      setActiveImageLine.of(null),
    ],
    ...(!selectionBelongsToBlock ? { selection: EditorSelection.cursor(block.content.from) } : {}),
  })
  if (visualAnchorTop !== undefined) {
    const editor = view
    const alignPreviewToVisualAnchor = () => {
      if (view !== editor) return
      const preview = editor.dom.querySelector<HTMLElement>(
        `.markdown-preview[data-content-anchor="${block.content.from}"]`,
      )
      if (!preview) return
      const offset = preview.getBoundingClientRect().top - visualAnchorTop
      if (Math.abs(offset) > 0.5) editor.scrollDOM.scrollTop += offset
    }
    window.requestAnimationFrame(() => {
      alignPreviewToVisualAnchor()
      window.requestAnimationFrame(alignPreviewToVisualAnchor)
    })
  }
  if (!enabled) view.focus()
  updateStatus(view)
  scheduleBlockToolbarUpdate(view)
}

function removeBlockFromKeymap(editor: EditorView, target?: ScratchBlock) {
  if (!snapshotCurrentSync('delete-block')) return true
  if (deleteCurrentBlock(editor, target)) {
    updateStatus(editor)
    scheduleSave()
  }
  return true
}

function removeBlankBlockFromDeleteKey(editor: EditorView) {
  const selection = editor.state.selection.main
  if (!selection.empty) return false

  const block = activeBlock(editor.state)
  if (!block || selection.head < block.content.from || selection.head > block.content.to) return false

  const content = editor.state.doc.sliceString(block.content.from, block.content.to)
  if (content.trim().length > 0) return false

  const blocks = editor.state.field(blockField)
  if (blocks.length <= 1) return true

  if (!snapshotCurrentSync('delete-empty-block')) return true

  const index = blocks.indexOf(block)
  const previousBlock = blocks[index - 1]
  const nextBlock = blocks[index + 1]
  const target = previousBlock
    ? blockSelectionRange(previousBlock, editor).to
    : nextBlock.content.from
  const deleteFrom = previousBlock && editor.state.doc.sliceString(block.range.from - 1, block.range.from) === '\n'
    ? block.range.from - 1
    : block.range.from

  editor.dispatch({
    changes: { from: deleteFrom, to: block.range.to, insert: '' },
    selection: { anchor: target },
    annotations: internalBlockEdit.of(true),
    scrollIntoView: true,
  })
  editor.focus()
  updateStatus(editor)
  scheduleSave()
  return true
}

function removeImageOrBlankBlockFromDeleteKey(editor: EditorView) {
  return removeActiveImageLineFromDeleteKey(editor) || removeBlankBlockFromDeleteKey(editor)
}

function removeActiveImageLineFromDeleteKey(editor: EditorView) {
  const activeImageLine = activeImageLineRange(editor)
  if (!activeImageLine || activeImageLine.edit) return false

  const line = editor.state.doc.lineAt(activeImageLine.from)
  const block = activeBlock(editor.state)
  if (!block || line.from < block.content.from || line.to > block.content.to) return false

  if (!snapshotCurrentSync('delete-image')) return true

  let deleteFrom = line.from
  let deleteTo = line.to
  if (line.to < block.content.to) {
    deleteTo += 1
  } else if (line.from > block.content.from) {
    deleteFrom -= 1
  }

  editor.dispatch({
    changes: { from: deleteFrom, to: deleteTo, insert: '' },
    selection: EditorSelection.cursor(deleteFrom),
    effects: setActiveImageLine.of(null),
    annotations: internalBlockEdit.of(true),
    userEvent: 'delete.image',
    scrollIntoView: true,
  })
  editor.focus()
  updateStatus(editor)
  scheduleSave()
  return true
}

function addBlockAfterCurrent(editor: EditorView) {
  insertBlockAfterCurrent(editor, store.settings.defaultLanguage, true)
  scheduleSave()
  return true
}

function addBlockBeforeCurrent(editor: EditorView) {
  insertBlockBeforeCurrent(editor, store.settings.defaultLanguage, true)
  scheduleSave()
  return true
}

function addBlockAtStart(editor: EditorView) {
  insertBlockAtStart(editor, store.settings.defaultLanguage, true)
  scheduleSave()
  return true
}

function addBlockAtEnd(editor: EditorView) {
  insertBlockAtEnd(editor, store.settings.defaultLanguage, true)
  scheduleSave()
  return true
}

function splitBlockFromKeymap(editor: EditorView) {
  const block = activeBlock(editor.state)
  if (block) expandBlock(editor, block)
  splitCurrentBlock(editor, currentBlock.value?.language || store.settings.defaultLanguage, currentBlock.value?.auto ?? true)
  scheduleSave()
  return true
}

function blockSelectionRange(block: ScratchBlock, editor: EditorView) {
  let to = block.content.to
  while (to > block.content.from) {
    const char = editor.state.doc.sliceString(to - 1, to)
    if (char !== '\n' && char !== '\r') break
    to -= 1
  }
  return { from: block.content.from, to }
}

function selectCurrentBlockOrAll(editor: EditorView) {
  const block = activeBlock(editor.state)
  if (!block) return false
  const range = blockSelectionRange(block, editor)
  const selection = editor.state.selection.main
  const selectedCurrentBlock = selection.from === range.from && selection.to === range.to
  editor.dispatch({
    selection: selectedCurrentBlock
      ? EditorSelection.range(0, editor.state.doc.length)
      : EditorSelection.range(range.from, range.to),
    scrollIntoView: true,
  })
  return true
}

function moveToBlock(editor: EditorView, offset: number) {
  const blocks = editor.state.field(blockField)
  if (blocks.length === 0) return false
  const current = activeBlock(editor.state)
  const index = current ? blocks.indexOf(current) : 0
  const next = blocks[Math.min(Math.max(index + offset, 0), blocks.length - 1)]
  if (!next || next === current) return true
  editor.dispatch({
    selection: EditorSelection.cursor(next.content.from),
    effects: EditorView.scrollIntoView(next.content.from, { y: 'center' }),
  })
  editor.focus()
  return true
}

function moveToPreviousBlock(editor: EditorView) {
  return moveToBlock(editor, -1)
}

function moveToNextBlock(editor: EditorView) {
  return moveToBlock(editor, 1)
}

function formatBlockFromKeymap() {
  void formatBlock()
  return true
}

function focusLanguageSelector() {
  languageSelect.value?.focus()
  languageSelect.value?.click()
  return true
}

function activeMarkdownBlock(editor: EditorView) {
  const block = activeBlock(editor.state)
  if (!block || block.language !== 'markdown') return null
  return block
}

function selectionWithinBlock(editor: EditorView, block: ScratchBlock) {
  const selection = editor.state.selection.main
  return selection.from >= block.content.from && selection.to <= block.content.to
}

function dispatchMarkdownEdit(editor: EditorView, spec: Parameters<EditorView['dispatch']>[0]) {
  editor.dispatch(spec)
  editor.focus()
  updateStatus(editor)
  scheduleSave()
}

function wrapMarkdownSelection(editor: EditorView, prefix: string, suffix: string, placeholder: string) {
  const block = activeMarkdownBlock(editor)
  if (!block || !selectionWithinBlock(editor, block)) return false

  const selection = editor.state.selection.main
  const selected = selection.empty
    ? placeholder
    : editor.state.doc.sliceString(selection.from, selection.to)
  const insert = `${prefix}${selected}${suffix}`
  const anchor = selection.from + prefix.length
  const head = anchor + selected.length

  dispatchMarkdownEdit(editor, {
    changes: { from: selection.from, to: selection.to, insert },
    selection: EditorSelection.range(anchor, head),
    scrollIntoView: true,
  })
  return true
}

function insertMarkdownLink(editor: EditorView) {
  const block = activeMarkdownBlock(editor)
  if (!block || !selectionWithinBlock(editor, block)) return false

  const selection = editor.state.selection.main
  const label = selection.empty
    ? 'text'
    : editor.state.doc.sliceString(selection.from, selection.to)
  const insert = `[${label}](url)`
  const urlFrom = selection.from + label.length + 3

  dispatchMarkdownEdit(editor, {
    changes: { from: selection.from, to: selection.to, insert },
    selection: EditorSelection.range(urlFrom, urlFrom + 3),
    scrollIntoView: true,
  })
  return true
}

function markdownLinkAt(editor: EditorView, pos: number) {
  const block = editor.state.field(blockField).find(item => item.language === 'markdown' && pos >= item.content.from && pos <= item.content.to)
  if (!block) return null

  const text = editor.state.doc.sliceString(block.content.from, block.content.to)
  const linkPattern = /(?<!!)\[([^\]\n]+)]\((<([^>\n]+)>|([^)]+))\)/g
  for (const match of text.matchAll(linkPattern)) {
    const from = block.content.from + match.index!
    const to = from + match[0].length
    if (pos < from || pos > to) continue

    const url = (match[3] || match[4] || '').trim()
    if (!/^https?:\/\//i.test(url)) return null
    return { url, from, to }
  }
  return null
}

function openMarkdownLinkFromClick(event: MouseEvent, editor: EditorView) {
  if (!event.metaKey && !event.ctrlKey) return false

  const pos = editor.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos === null) return false

  const link = markdownLinkAt(editor, pos)
  if (!link) return false

  event.preventDefault()
  event.stopPropagation()
  void window.vibenote.shell.openExternal(link.url).catch(error => {
    console.error('Failed to open external link', error)
  })
  return true
}

function toggleMarkdownList(editor: EditorView, kind: 'ordered' | 'unordered') {
  const block = activeMarkdownBlock(editor)
  if (!block || !selectionWithinBlock(editor, block)) return false

  const selection = editor.state.selection.main
  const firstLine = editor.state.doc.lineAt(selection.from)
  const lastLine = editor.state.doc.lineAt(Math.max(selection.from, selection.to))
  const changes: Array<{ from: number, to: number, insert: string }> = []
  let orderedIndex = 1

  for (let lineNumber = firstLine.number; lineNumber <= lastLine.number; lineNumber += 1) {
    const line = editor.state.doc.line(lineNumber)
    const from = Math.max(line.from, block.content.from)
    const to = Math.min(line.to, block.content.to)
    const text = editor.state.doc.sliceString(from, to)
    if (!text.trim()) continue

    const unordered = text.match(/^(\s*)([-*+])\s+/)
    const ordered = text.match(/^(\s*)\d+\.\s+/)
    const indent = text.match(/^\s*/)?.[0] || ''

    if (kind === 'unordered') {
      if (unordered) {
        changes.push({ from: from + unordered[1].length, to: from + unordered[0].length, insert: '' })
      } else if (ordered) {
        changes.push({ from: from + ordered[1].length, to: from + ordered[0].length, insert: '- ' })
      } else {
        changes.push({ from: from + indent.length, to: from + indent.length, insert: '- ' })
      }
      continue
    }

    const marker = `${orderedIndex}. `
    orderedIndex += 1
    if (ordered) {
      changes.push({ from: from + ordered[1].length, to: from + ordered[0].length, insert: '' })
    } else if (unordered) {
      changes.push({ from: from + unordered[1].length, to: from + unordered[0].length, insert: marker })
    } else {
      changes.push({ from: from + indent.length, to: from + indent.length, insert: marker })
    }
  }

  if (changes.length === 0) return false
  dispatchMarkdownEdit(editor, {
    changes,
    selection: EditorSelection.cursor(selection.from),
    scrollIntoView: true,
  })
  return true
}

function continueMarkdownListFromKeymap(editor: EditorView) {
  const block = activeMarkdownBlock(editor)
  const selection = editor.state.selection.main
  if (!block || !selection.empty || !selectionWithinBlock(editor, block)) return false

  const line = editor.state.doc.lineAt(selection.head)
  if (line.from < block.content.from || line.to > block.content.to) return false

  const text = editor.state.doc.sliceString(line.from, line.to)
  const cursorOffset = selection.head - line.from
  const beforeCursor = text.slice(0, cursorOffset)
  const afterCursor = text.slice(cursorOffset)
  const unordered = beforeCursor.match(/^(\s*)([-*+])\s+(\[[ xX]\]\s+)?(.*)$/)
  const ordered = beforeCursor.match(/^(\s*)(\d+)\.\s+(.*)$/)

  if (!unordered && !ordered) return false

  const marker = unordered
    ? `${unordered[1]}${unordered[2]} ${unordered[3] || ''}`
    : `${ordered![1]}${Number.parseInt(ordered![2], 10) + 1}. `
  const markerLength = unordered
    ? unordered[1].length + unordered[2].length + 1 + (unordered[3]?.length || 0)
    : ordered![1].length + ordered![2].length + 2
  const itemTextBeforeCursor = unordered ? unordered[4] : ordered![3]
  const shouldExitList = itemTextBeforeCursor.trim().length === 0 && afterCursor.trim().length === 0

  if (shouldExitList) {
    dispatchMarkdownEdit(editor, {
      changes: { from: line.from, to: line.from + markerLength, insert: '' },
      selection: EditorSelection.cursor(line.from),
      scrollIntoView: true,
    })
    return true
  }

  dispatchMarkdownEdit(editor, {
    changes: { from: selection.head, to: selection.head, insert: `\n${marker}` },
    selection: EditorSelection.cursor(selection.head + marker.length + 1),
    scrollIntoView: true,
  })
  return true
}

function handleEditorShortcut(event: KeyboardEvent, editor: EditorView) {
  const primary = event.metaKey || event.ctrlKey
  const key = event.key.toLowerCase()
  let handled = false

  if (key === 'n' && primary) {
    void store.createExternalFile()
    handled = true
  } else if (key === 'o' && primary) {
    void store.openExternalFile()
    handled = true
  } else if (key === ',' && primary && !event.shiftKey && !event.altKey) {
    emit('toggle-settings')
    handled = true
  } else if (key === 'arrowleft' && !primary && !event.altKey && !event.shiftKey) {
    handled = revealCursorAroundActiveImage(editor, 'left')
  } else if (key === 'arrowright' && !primary && !event.altKey && !event.shiftKey) {
    handled = revealCursorAroundActiveImage(editor, 'right')
  } else if ((key === 'backspace' || key === 'delete') && removeImageOrBlankBlockFromDeleteKey(editor)) {
    handled = true
  } else if (key === 'enter' && primary && event.altKey) {
    handled = splitBlockFromKeymap(editor)
  } else if (key === 'enter' && primary && event.shiftKey) {
    handled = addBlockAtEnd(editor)
  } else if (key === 'enter' && event.altKey && event.shiftKey) {
    handled = addBlockAtStart(editor)
  } else if (key === 'enter' && event.altKey) {
    handled = addBlockBeforeCurrent(editor)
  } else if (key === 'enter' && primary) {
    handled = addBlockAfterCurrent(editor)
  } else if (key === 'd' && primary && event.shiftKey) {
    handled = removeBlockFromKeymap(editor)
  } else if (key === 'a' && primary) {
    handled = selectCurrentBlockOrAll(editor)
  } else if (key === 'arrowup' && primary && event.altKey) {
    handled = addCursorAbove(editor)
  } else if (key === 'arrowdown' && primary && event.altKey) {
    handled = addCursorBelow(editor)
  } else if (key === 'arrowup' && primary) {
    handled = moveToPreviousBlock(editor)
  } else if (key === 'arrowdown' && primary) {
    handled = moveToNextBlock(editor)
  } else if (key === '[' && primary && event.altKey) {
    handled = toggleCurrentBlockFoldFromKeymap(editor)
  } else if (key === 'l' && primary) {
    handled = focusLanguageSelector()
  } else if ((key === '=' || key === '+') && primary) {
    handled = adjustEditorFontSize(1)
  } else if (key === '-' && primary) {
    handled = adjustEditorFontSize(-1)
  } else if (key === '0' && primary) {
    handled = resetEditorFontSize()
  } else if (key === 'f' && event.altKey && event.shiftKey) {
    handled = formatBlockFromKeymap()
  } else if (key === 'b' && primary) {
    handled = wrapMarkdownSelection(editor, '**', '**', 'bold')
  } else if (key === 'i' && primary) {
    handled = wrapMarkdownSelection(editor, '*', '*', 'italic')
  } else if (key === 'k' && primary) {
    handled = insertMarkdownLink(editor)
  } else if ((key === '*' || key === '8') && primary && event.shiftKey) {
    handled = toggleMarkdownList(editor, 'unordered')
  } else if ((key === '&' || key === '7') && primary && event.shiftKey) {
    handled = toggleMarkdownList(editor, 'ordered')
  }

  if (handled) {
    event.preventDefault()
    event.stopPropagation()
  }
  return handled
}

function runEditorCommand(command: EditorCommand, editor: EditorView) {
  if (command === 'file:new') {
    void store.createExternalFile()
    return true
  }
  if (command === 'file:open') {
    void store.openExternalFile()
    return true
  }
  if (command === 'settings:toggle') {
    emit('toggle-settings')
    return true
  }
  if (command === 'shortcuts:toggle') {
    emit('toggle-shortcuts')
    return true
  }
  if (command === 'search:block') return openEditorSearch(editor, false, 'block')
  if (command === 'search:document') return openEditorSearch(editor, false, 'document')
  if (command === 'replace:block') return openEditorSearch(editor, true, 'block')
  if (command === 'replace:document') return openEditorSearch(editor, true, 'document')
  if (command === 'block:split') return splitBlockFromKeymap(editor)
  if (command === 'block:add-end') return addBlockAtEnd(editor)
  if (command === 'block:add-start') return addBlockAtStart(editor)
  if (command === 'block:add-before') return addBlockBeforeCurrent(editor)
  if (command === 'block:add-after') return addBlockAfterCurrent(editor)
  if (command === 'block:delete') return removeBlockFromKeymap(editor)
  if (command === 'block:select') return selectCurrentBlockOrAll(editor)
  if (command === 'block:previous') return moveToPreviousBlock(editor)
  if (command === 'block:next') return moveToNextBlock(editor)
  if (command === 'block:fold-toggle') return toggleCurrentBlockFoldFromKeymap(editor)
  if (command === 'block:format') return formatBlockFromKeymap()
  if (command === 'cursor:add-above') return addCursorAbove(editor)
  if (command === 'cursor:add-below') return addCursorBelow(editor)
  if (command === 'language:focus') return focusLanguageSelector()
  if (command === 'view:font-increase') return adjustEditorFontSize(1)
  if (command === 'view:font-decrease') return adjustEditorFontSize(-1)
  if (command === 'view:font-reset') return resetEditorFontSize()
  return false
}

function adjustEditorFontSize(delta: number) {
  store.setEditorFontSize(store.settings.fontSize + delta)
  return true
}

function resetEditorFontSize() {
  store.setEditorFontSize(EDITOR_FONT_DEFAULT)
  return true
}

function onEditorCommand(command: EditorCommand) {
  if (!view) return
  if (command.startsWith('search:') || command.startsWith('replace:') || command === 'settings:toggle' || command === 'shortcuts:toggle') {
    runEditorCommand(command, view)
    return
  }
  if (isFormControl(document.activeElement)) return
  runEditorCommand(command, view)
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!view || event.defaultPrevented) return
  if (applySearchModeShortcut(event)) return
  if (searchVisible.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeEditorSearch()
    return
  }
  const primary = event.metaKey || event.ctrlKey
  if (primary && event.key === ',' && !event.shiftKey && !event.altKey) {
    closeBlockAiMenu()
    event.preventDefault()
    event.stopPropagation()
    emit('toggle-settings')
    return
  }
  if (primary && event.key === '/' && !event.shiftKey && !event.altKey) {
    event.preventDefault()
    event.stopPropagation()
    emit('toggle-shortcuts')
    return
  }
  const target = event.target as HTMLElement | null
  if (isFormControl(target)) return
  handleEditorShortcut(event, view)
}

function isFormControl(element: EventTarget | Element | null) {
  if (!(element instanceof Element)) return false
  if (element.closest('.cm-editor')) return false
  return Boolean(element.closest('input, select, textarea, button, [contenteditable="true"]'))
}

function onWindowFocus() {
  window.setTimeout(() => {
    focusEditorContent()
  }, 50)
}

async function copyBlock() {
  if (!view) return
  const block = blockForToolbar(view)
  if (!block) return
  try {
    await navigator.clipboard.writeText(currentBlockText(view, block))
    setAiStatus('已复制此块', true)
  } catch {
    setAiStatus('复制失败，请重试', true)
  }
}

async function formatBlock() {
  if (!view || !currentBlock.value) return
  const block = currentBlock.value
  expandBlock(view, block)
  const language = getLanguage(block.language)
  const content = currentBlockText(view, block)
  if (block.language === 'math' || !language.prettier) return
  try {
    const formatted = await prettier.format(content, {
      parser: language.prettier.parser,
      plugins: language.prettier.plugins as any,
      tabWidth: store.settings.tabSize,
    })
    if (formatted === content) return
    if (!snapshotCurrentSync('format-block')) return
    view.dispatch({
      changes: { from: block.content.from, to: block.content.to, insert: formatted },
      selection: { anchor: Math.min(block.content.from + formatted.length, view.state.doc.length) },
      annotations: internalBlockEdit.of(true),
    })
    scheduleSave()
  } catch (error) {
    console.log('Failed to format block:', error)
  }
}

async function requestAiSuggestion(suggestion: AiSuggestionCard) {
  aiPendingCount.value += 1
  setAiStatus(suggestion.presentation === 'answer' ? 'AI：正在回答' : 'AI：优化表述中')
  try {
    const result = await store.completeWithAi({
      input: suggestion.sourceText,
      language: suggestion.language,
      scope: suggestion.scope,
      mode: suggestion.mode,
      ...(suggestion.instruction ? { instruction: suggestion.instruction } : {}),
      ...(suggestion.presentation === 'answer' ? { intent: 'answer' as const } : {}),
    })
    if (!result.ok) {
      const message = sanitizeAiErrorMessage(result.message)
      setAiStatus(`AI：${message}`)
      failAiSuggestion(suggestion.id, message)
      return
    }
    if (!completeAiSuggestion(suggestion.id, result.content)) {
      setAiStatus(suggestion.presentation === 'answer' ? 'AI：没有可展示的回答' : 'AI：没有可展示的建议')
      return
    }
    setAiStatus(suggestion.presentation === 'answer' ? 'AI：已生成回答' : 'AI：已生成建议', true)
  } catch (error) {
    const message = sanitizeAiErrorMessage(error instanceof Error ? error.message : error)
    failAiSuggestion(suggestion.id, message)
    setAiStatus(`AI：${message}`)
  } finally {
    aiPendingCount.value = Math.max(0, aiPendingCount.value - 1)
  }
}

async function retryAiSuggestion(id: string) {
  const suggestion = aiSuggestions.value.find(item => item.id === id)
  if (!suggestion || suggestion.status !== 'error') return
  const retryingSuggestion = resetAiSuggestionForRetry(suggestion)
  if (!retryingSuggestion) return
  await requestAiSuggestion(retryingSuggestion)
}

async function runAiAction(
  mode: AiCompletionMode,
  instruction = '',
  presentation: AiSuggestionPresentation = 'diff',
) {
  if (!view) return

  const block = blockForToolbar(view)
  if (block) expandBlock(view, block)

  setAiStatus('')
  const source = aiSourceForEditor(view)
  if (!source.input) {
    setAiStatus('AI：没有可发送内容')
    return
  }

  const suggestion = mode === 'polish'
    ? createAiSuggestionCard(view, source, mode, instruction, presentation)
    : null
  if (mode === 'polish' && !suggestion) {
    setAiStatus('AI：没有可发送内容')
    return
  }

  if (suggestion) {
    await requestAiSuggestion(suggestion)
    return
  }

  aiPendingCount.value += 1
  setAiStatus(mode === 'extract-todos' ? 'AI：提取 Todo 中' : 'AI：优化表述中')
  try {
    const result = await store.completeWithAi({
      input: source.input,
      language: source.language,
      scope: source.scope,
      mode,
      ...(instruction ? { instruction } : {}),
    })
    if (!result.ok) {
      setAiStatus(`AI：${sanitizeAiErrorMessage(result.message)}`)
      return
    }
    if (!snapshotCurrentSync(mode === 'extract-todos' ? 'ai-extract-todos' : 'ai-polish')) return
    if (!insertAiBlockAfterCurrent(view, result.content, { todo: mode === 'extract-todos' })) {
      setAiStatus(mode === 'extract-todos' ? 'AI：没有识别到明确 Todo' : 'AI：没有可插入内容')
      return
    }
    setAiStatus(mode === 'extract-todos' ? 'AI：已插入 Todo' : 'AI：已插入优化版本', true)
  } catch (error) {
    const message = sanitizeAiErrorMessage(error instanceof Error ? error.message : error)
    setAiStatus(`AI：${message}`)
  } finally {
    aiPendingCount.value = Math.max(0, aiPendingCount.value - 1)
  }
}

function runAiQuickAction(
  mode: AiCompletionMode,
  instruction = '',
  presentation: AiSuggestionPresentation = 'diff',
) {
  hideAiQuickActions()
  return runAiAction(mode, instruction, presentation)
}

async function openAiQuickEditor() {
  aiQuickActions.value = { ...aiQuickActions.value, editing: true }
  await nextTick()
  aiQuickEditorInput.value?.focus()
}

async function closeAiQuickEditor() {
  aiQuickActions.value = { ...aiQuickActions.value, editing: false, instruction: '' }
  await nextTick()
  view?.focus()
}

function customAiPresentation(instruction: string): AiSuggestionPresentation {
  const questionPattern = /[?？]|你觉得|你认为|怎么看|写得怎么样|为什么|怎么(?:样|办)|如何|是否|能不能|可以吗|请问|分析(?:一下)?|评价(?:一下)?|评估(?:一下)?|解释(?:一下)?|有什么问题/u
  return questionPattern.test(instruction) ? 'answer' : 'diff'
}

function submitAiQuickEditor() {
  const instruction = aiQuickActions.value.instruction.trim()
  if (!instruction) {
    aiQuickEditorInput.value?.focus()
    return
  }
  return runAiQuickAction('polish', instruction, customAiPresentation(instruction))
}

function runAiSuggestion() {
  return runAiAction('polish')
}

function runAiTodoExtraction() {
  return runAiAction('extract-todos')
}

function onGotoLine(event: CustomEvent<SearchResult>) {
  if (!view) return
  const detail = event.detail
  const line = Math.min(detail.line, view.state.doc.lines)
  const docLine = view.state.doc.line(line)
  const pos = Math.min(docLine.from + detail.column, docLine.to)
  const block = view.state.field(blockField).find(candidate => candidate.content.from <= pos && candidate.content.to >= pos)
  view.dispatch({
    selection: EditorSelection.cursor(pos),
    effects: [
      ...(block && isBlockFolded(view.state, block)
        ? [setBlockFold.of({ anchor: block.content.from, folded: false })]
        : []),
      EditorView.scrollIntoView(pos, { y: 'center' }),
    ],
  })
  view.focus()
}
</script>

<template>
  <section class="editor-pane" :class="{ 'dark-theme': store.settings.theme === 'dark' }">
    <div
      ref="editorHost"
      class="editor-host"
      :class="{ 'dark-theme': store.settings.theme === 'dark' }"
      @mousedown.self="focusEditorContent"
      @keydown.capture="onEditorInteraction"
      @beforeinput.capture="onEditorInteraction"
      @pointerdown.capture="onEditorInteraction"
      @wheel.capture.passive="clearZoomReadingPosition"
      @mousemove.capture="onEditorHostMouseMove"
      @mouseleave="onEditorHostMouseLeave"
    >
      <div ref="editorMount" class="editor-mount" />
      <Transition name="editor-search">
        <aside
          v-if="searchVisible"
          class="editor-search-panel"
          role="search"
          aria-label="文档搜索与替换"
          @mousedown.stop
        >
          <div class="editor-search-row">
            <button
              type="button"
              class="editor-search-toggle"
              :title="searchReplaceVisible ? '折叠替换' : '展开替换'"
              :aria-label="searchReplaceVisible ? '折叠替换' : '展开替换'"
              :aria-expanded="searchReplaceVisible"
              @click="toggleEditorSearchReplace"
            >
              <ChevronDown v-if="searchReplaceVisible" :size="16" />
              <ChevronRight v-else :size="16" />
            </button>
            <div class="editor-search-scope" aria-label="搜索范围">
              <button
                type="button"
                :class="{ active: searchScope === 'block' }"
                :aria-pressed="searchScope === 'block'"
                @click="setEditorSearchScope('block')"
              >
                当前块
              </button>
              <button
                type="button"
                :class="{ active: searchScope === 'document' }"
                :aria-pressed="searchScope === 'document'"
                @click="setEditorSearchScope('document')"
              >
                全文
              </button>
            </div>
            <label class="editor-search-field">
              <Search :size="15" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="searchQuery"
                type="text"
                placeholder="搜索"
                autocomplete="off"
                spellcheck="false"
                aria-label="搜索内容"
                @input="refreshSearchResults"
                @keydown="onSearchInputKeydown"
              >
              <span class="editor-search-count" aria-live="polite">{{ searchResultLabel }}</span>
            </label>
            <button
              type="button"
              class="editor-search-icon-button"
              :class="{ active: searchCaseSensitive }"
              :aria-pressed="searchCaseSensitive"
              title="区分大小写"
              aria-label="区分大小写"
              @click="toggleEditorSearchCase"
            >
              <CaseSensitive :size="17" />
            </button>
            <div class="editor-search-navigation" aria-label="搜索结果导航">
              <button type="button" title="上一个（Shift + Enter）" aria-label="上一个结果" @click="navigateSearch(-1)">
                <ChevronUp :size="16" />
              </button>
              <button type="button" title="下一个（Enter）" aria-label="下一个结果" @click="navigateSearch(1)">
                <ChevronDown :size="16" />
              </button>
            </div>
            <button
              type="button"
              class="editor-search-icon-button editor-search-close"
              title="关闭（Esc）"
              aria-label="关闭搜索"
              @click="closeEditorSearch"
            >
              <X :size="16" />
            </button>
          </div>
          <Transition name="editor-search-replace">
            <div v-if="searchReplaceVisible" class="editor-search-replace-row">
              <span class="editor-search-row-spacer" aria-hidden="true" />
              <span class="editor-search-scope-spacer" aria-hidden="true" />
              <label class="editor-search-field editor-search-replace-field">
                <Replace :size="15" aria-hidden="true" />
                <input
                  ref="replaceInput"
                  v-model="searchReplacement"
                  type="text"
                  placeholder="替换为"
                  autocomplete="off"
                  spellcheck="false"
                  aria-label="替换内容"
                  @keydown="onReplaceInputKeydown"
                >
              </label>
              <div class="editor-search-replace-actions">
                <button
                  type="button"
                  class="editor-search-replace-button"
                  :disabled="searchMatches.length === 0"
                  title="替换当前结果（Enter）"
                  aria-label="替换当前结果"
                  @click="replaceCurrentSearchMatch"
                >
                  <Replace :size="15" />
                </button>
                <button
                  type="button"
                  class="editor-search-replace-button"
                  :disabled="searchMatches.length === 0"
                  :title="searchScope === 'block' ? '替换当前块全部结果' : '替换全文全部结果'"
                  :aria-label="searchScope === 'block' ? '替换当前块' : '替换全文'"
                  @click="replaceAllSearchMatches"
                >
                  <ReplaceAll :size="15" />
                </button>
              </div>
            </div>
          </Transition>
        </aside>
      </Transition>
      <Transition name="scroll-jump">
        <button
          v-if="scrollJump.visible"
          type="button"
          class="scroll-jump-button"
          :title="scrollJump.target === 'top' ? '回到顶部' : '直达底部'"
          :aria-label="scrollJump.target === 'top' ? '回到顶部' : '直达底部'"
          :data-tooltip="scrollJump.target === 'top' ? '回到顶部' : '直达底部'"
          @mousedown.prevent
          @click="jumpEditorScroll"
        >
          <ArrowUpToLine v-if="scrollJump.target === 'top'" :size="16" />
          <ArrowDownToLine v-else :size="16" />
        </button>
      </Transition>
      <div
        v-if="aiQuickActions.visible"
        class="ai-quick-actions"
        :class="{ 'is-below': aiQuickActions.placement === 'below' }"
        :style="{
          top: `${aiQuickActions.top}px`,
          left: `${aiQuickActions.left}px`,
          transform: 'translateX(-50%)',
        }"
        role="toolbar"
        aria-label="AI 快捷操作"
        @mousedown="preserveAiQuickActionSelection"
      >
        <form
          v-if="aiQuickActions.editing"
          class="ai-quick-editor"
          aria-label="自定义编辑要求"
          @submit.prevent="submitAiQuickEditor"
        >
          <input
            ref="aiQuickEditorInput"
            v-model="aiQuickActions.instruction"
            type="text"
            placeholder="描述如何修改，或直接提问"
            aria-label="自定义修改或提问"
            @keydown.esc.prevent="closeAiQuickEditor"
          />
          <button type="submit" title="提交编辑要求" aria-label="提交编辑要求">
            <ArrowUp :size="15" />
          </button>
        </form>
        <button
          type="button"
          title="自定义修改或提问"
          @click="openAiQuickEditor"
        >
          <Pencil :size="14" />
          编辑
        </button>
        <span aria-hidden="true" />
        <button
          type="button"
          title="改写选区并查看差异"
          @click="runAiQuickAction('polish')"
        >
          <Sparkles :size="14" />
          改写
        </button>
        <span aria-hidden="true" />
        <button
          type="button"
          title="从选区提取可执行 Todo"
          @click="runAiQuickAction('extract-todos')"
        >
          <ListTodo :size="14" />
          提取 Todo
        </button>
      </div>
      <aside
        v-for="suggestion in aiSuggestions"
        :key="suggestion.id"
        class="ai-suggestion-popover"
        :class="{
          moving: aiPopoverInteraction?.suggestionId === suggestion.id && aiPopoverInteraction?.type === 'move',
          resizing: aiPopoverInteraction?.suggestionId === suggestion.id && aiPopoverInteraction?.type === 'resize',
          loading: suggestion.status === 'generating',
          answer: suggestion.presentation === 'answer',
          hidden: !suggestion.visible,
        }"
        :style="{
          '--editor-font-size': `${store.settings.fontSize}px`,
          '--ai-popover-top': `${suggestion.top}px`,
          left: `${suggestion.left}px`,
          width: `${suggestion.width}px`,
          height: `${suggestion.height}px`,
        }"
        :aria-label="suggestion.presentation === 'answer' ? 'AI 回复' : 'AI 表述优化建议'"
        @mousedown.stop
      >
        <header class="ai-suggestion-header" title="拖动建议窗口" @pointerdown="startAiPopoverMove($event, suggestion.id)">
          <div>
            <strong>{{ suggestion.presentation === 'answer' ? 'AI 回复' : 'AI 建议' }}</strong>
            <span>
              {{ suggestion.presentation === 'answer'
                ? suggestion.scope === 'selection' ? '针对选区' : '针对当前块'
                : suggestion.scope === 'selection' ? '表述优化 / 选区' : '表述优化 / 当前块' }}
            </span>
          </div>
          <button
            type="button"
            class="ai-suggestion-close"
            title="关闭建议"
            aria-label="关闭建议"
            @pointerdown.stop
            @click="dismissAiSuggestion(suggestion.id)"
          >
            <X :size="14" />
          </button>
        </header>
        <div v-if="suggestion.status === 'generating'" class="ai-suggestion-loading" role="status" aria-live="polite">
          <span class="ai-loading-pixels" aria-hidden="true">
            <span v-for="index in 9" :key="index" />
          </span>
          <span class="ai-suggestion-loading-copy">
            <span class="ai-suggestion-loading-label">{{ suggestion.message || '正在生成建议' }}</span>
            <span class="ai-suggestion-loading-elapsed" aria-hidden="true">{{ aiSuggestionElapsed(suggestion) }}</span>
          </span>
        </div>
        <template v-else>
          <div class="ai-suggestion-content" role="region" aria-label="建议内容" tabindex="0">
            <div v-if="suggestion.status === 'error'" class="ai-suggestion-error-state">
              <strong>AI：{{ suggestion.message || '请求失败' }}</strong>
              <span>请检查网络和 API 设置后重试，原文不会被修改。</span>
            </div>
            <template v-else-if="suggestion.presentation === 'answer'">
              <div class="ai-answer-body">
                <p>{{ suggestion.content }}</p>
              </div>
            </template>
            <template v-else>
              <p v-if="suggestion.status === 'stale'" class="ai-suggestion-message stale">
                {{ suggestion.message || '原文已经变化，请回到原文确认后再替换。' }}
              </p>
              <p v-if="aiSuggestionDiff(suggestion) && !aiSuggestionDiff(suggestion)?.changed" class="ai-suggestion-empty-diff">
                AI 返回内容与原文基本一致，未检测到文字差异。
              </p>
              <div class="ai-suggestion-body">
                <div class="ai-suggestion-column">
                  <span>原文</span>
                  <div class="ai-diff-lines" data-testid="ai-diff-source">
                    <div
                      v-for="line in aiSuggestionDiff(suggestion)?.sourceLines || []"
                      :key="line.key"
                      class="ai-diff-line"
                      :class="{ changed: line.changed }"
                    >
                      <span
                        v-for="(segment, index) in line.segments"
                        :key="index"
                        class="ai-diff-segment"
                        :class="{ removed: segment.changed }"
                      >{{ segment.text }}</span>
                    </div>
                  </div>
                </div>
                <div class="ai-suggestion-column suggestion">
                  <span>优化后</span>
                  <div class="ai-diff-lines" data-testid="ai-diff-target">
                    <div
                      v-for="line in aiSuggestionDiff(suggestion)?.targetLines || []"
                      :key="line.key"
                      class="ai-diff-line"
                      :class="{ changed: line.changed }"
                    >
                      <span
                        v-for="(segment, index) in line.segments"
                        :key="index"
                        class="ai-diff-segment"
                        :class="{ added: segment.changed }"
                      >{{ segment.text }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </div>
          <footer class="ai-suggestion-actions" :class="`is-${suggestion.status}`">
            <span class="ai-suggestion-status">{{ suggestion.message || (suggestion.status === 'ready' ? '已生成建议' : '等待中') }}</span>
            <button
              type="button"
              class="ghost-button compact"
              title="回到这条建议对应的原文"
              @click="gotoAiSuggestionSource(suggestion.id)"
            >
              回到原文
            </button>
            <button
              v-if="suggestion.status === 'error'"
              type="button"
              class="primary-button"
              title="重新生成这条建议"
              @click="retryAiSuggestion(suggestion.id)"
            >
              重试
            </button>
            <button
              v-else-if="suggestion.presentation === 'diff' && suggestion.status === 'ready'"
              type="button"
              class="primary-button"
              title="用优化后的内容替换原文"
              :disabled="suggestion.status !== 'ready'"
              @click="replaceWithAiSuggestion(suggestion.id)"
            >
              替换原文
            </button>
            <button
              v-if="suggestion.status !== 'error'"
              type="button"
              class="secondary-button"
              title="将优化后的内容插入为新块"
              :disabled="!suggestion.content.trim()"
              @click="insertAiSuggestionAsBlock(suggestion.id)"
            >
              插入新块
            </button>
            <button
              v-if="suggestion.status !== 'error'"
              type="button"
              class="ghost-button compact"
              title="复制优化后的内容"
              :disabled="!suggestion.content.trim()"
              @click="copyAiSuggestion(suggestion.id)"
            >
              <Copy :size="13" />
              复制
            </button>
          </footer>
          <span class="ai-suggestion-resize-handle" title="调整建议窗口大小" @pointerdown.stop="startAiPopoverResize($event, suggestion.id)" />
        </template>
      </aside>
      <HoverMinimap
        v-if="store.settings.hoverMinimap"
        ref="minimapRef"
        v-model:pinned="minimapPinned"
        :view="editorViewRef"
        :host-element="editorHost"
        :theme="store.settings.theme"
        :font-size="store.settings.fontSize"
        :priority-line-emphasis="store.settings.priorityLineEmphasis"
        :modal-open="Boolean(props.modalOpen)"
        :search-visible="searchVisible"
        :block-ai-menu-open="blockAiMenuOpen"
        :ai-popover-interacting="Boolean(aiPopoverInteraction)"
        :reload-epoch="minimapReloadEpoch"
        :doc-update-tick="minimapDocTick"
        :status-trigger="minimapStatusButton"
        @active-change="onMinimapActiveChange"
      />
    </div>

    <footer class="statusbar" :class="{ 'has-feedback': statusMessage || currentRecovery }">
      <div class="statusbar-left">
        <span class="status-coordinate" title="当前光标位置">{{ cursorStatus }}</span>
        <div class="status-block-meta">
        <label class="status-language" title="当前块语言（Cmd/Ctrl+L）">
          <select ref="languageSelect" v-model="activeLanguage" aria-label="Current block language">
            <option v-for="language in languages" :key="language.token" :value="language.token">
              {{ language.name }}
            </option>
          </select>
        </label>
        <button
          type="button"
          class="status-auto-toggle"
          :class="{ active: currentBlock?.auto }"
          title="切换当前块自动识别语言"
          :aria-pressed="Boolean(currentBlock?.auto)"
          @click="toggleAutoMode"
        >
          {{ currentBlock?.auto ? '自动' : '手动' }}
        </button>
        </div>
      </div>

      <div class="statusbar-center" aria-live="polite">
        <button
          v-if="currentRecovery"
          type="button"
          class="status-recovery-button"
          title="将可恢复草稿插入为新块"
          @click="restoreRecoveryDraft"
        >
          恢复草稿
        </button>
        <span v-if="statusMessage" class="status-feedback" :class="statusTone" :title="statusMessage">
          {{ statusMessage }}
        </span>
      </div>

      <div
        v-if="blockToolbar.visible"
        class="block-toolbar"
        :class="{ 'ai-menu-open': blockAiMenuOpen }"
        role="group"
        :style="{ top: `${blockToolbar.top}px` }"
        aria-label="当前块操作"
        @mouseenter="onBlockToolbarMouseEnter"
        @mouseleave="onBlockToolbarMouseLeave"
      >
        <button
          class="block-action-button"
          title="在此块后新建块（Cmd/Ctrl+Enter）"
          aria-label="在此块后新建块"
          data-tooltip="在此块后新建块"
          @mousedown.prevent
          @click="addBlockAfterActive"
        >
          <FilePlus2 :size="14" />
        </button>
        <button
          class="block-action-button"
          title="复制此块"
          aria-label="复制此块"
          data-tooltip="复制此块"
          @mousedown.prevent
          @click="copyBlock"
        >
          <Copy :size="14" />
        </button>
        <div class="block-ai-actions" @focusout="onBlockAiFocusOut">
          <button
            ref="blockAiTrigger"
            class="block-action-button block-ai-trigger"
            :disabled="!store.settings.ai.enabled || !store.settings.ai.hasApiKey"
            title="AI 块操作"
            aria-label="AI 块操作"
            aria-haspopup="menu"
            :aria-expanded="blockAiMenuOpen"
            @mousedown.prevent
            @click="toggleBlockAiMenu"
            @keydown.down.prevent="toggleBlockAiMenu"
          >
            <Sparkles :size="14" />
            <span>AI</span>
            <ChevronDown :size="11" />
          </button>
          <div
            v-if="blockAiMenuOpen"
            ref="blockAiMenu"
            class="block-ai-menu"
            :class="{ above: blockAiMenuAbove }"
            role="menu"
            aria-label="AI 块操作菜单"
            @keydown="onBlockAiMenuKeydown"
          >
            <button role="menuitem" title="AI 优化选区或此块表述" @mousedown.prevent @click="runBlockAiAction('polish')">
              <Sparkles :size="15" />优化表述
            </button>
            <button role="menuitem" title="AI 提取选区或此块 Todo" @mousedown.prevent @click="runBlockAiAction('extract-todos')">
              <ListTodo :size="15" />提取 Todo
            </button>
          </div>
        </div>
        <button
          class="block-action-button"
          :disabled="!canFormatCurrentBlock"
          title="格式化当前块（Shift+Alt+F）"
          aria-label="格式化当前块"
          data-tooltip="格式化当前块"
          @mousedown.prevent
          @click="formatBlock"
        >
          <AlignLeft :size="14" />
        </button>
        <span class="block-toolbar-divider" aria-hidden="true"></span>
        <button
          class="block-action-button"
          :title="currentBlockFolded ? '展开此块（Cmd/Ctrl+Option+[）' : '折叠此块（Cmd/Ctrl+Option+[）'"
          :aria-label="currentBlockFolded ? '展开此块' : '折叠此块'"
          :data-tooltip="currentBlockFolded ? '展开此块' : '折叠此块'"
          @mousedown.prevent
          @click="toggleCurrentBlockFold"
        >
          <ChevronDown v-if="currentBlockFolded" :size="14" />
          <ChevronRight v-else :size="14" />
        </button>
        <div
          v-if="currentBlock?.language === 'markdown'"
          class="block-markdown-modes"
          role="group"
          aria-label="Markdown 显示模式"
        >
          <button
            v-for="option in markdownModes"
            :key="option.mode"
            class="block-action-button"
            :title="option.label"
            :aria-label="option.label"
            :data-tooltip="option.label"
            :aria-pressed="currentMarkdownMode === option.mode && !currentBlockFolded"
            @mousedown.prevent
            @click="setCurrentMarkdownMode(option.mode)"
          >
            <component :is="option.icon" :size="14" />
          </button>
        </div>
        <button
          v-if="imageCount && !searchVisible"
          ref="imageToggleButton"
          type="button"
          class="block-action-button"
          :aria-label="imageToggleLabel"
          :data-tooltip="imageToggleLabel"
          :title="imageToggleLabel"
          aria-keyshortcuts="F6"
          @mousedown.prevent
          @click="toggleAllImages"
          @keydown.esc.stop.prevent="focusEditorContent"
        >
          <Minimize2 v-if="allImagesExpanded" :size="14" aria-hidden="true" />
          <Maximize2 v-else :size="14" aria-hidden="true" />
        </button>
        <span class="block-toolbar-divider" aria-hidden="true"></span>
        <button
          class="block-action-button danger"
          title="删除此块（Cmd/Ctrl+Shift+D）"
          aria-label="删除此块"
          data-tooltip="删除此块"
          @mousedown.prevent
          @click="removeBlock"
        >
          <Trash2 :size="14" />
        </button>
      </div>

      <div class="statusbar-actions">
        <button
          v-if="store.settings.hoverMinimap"
          ref="minimapStatusButton"
          type="button"
          class="status-icon-button"
          :class="{ active: minimapActive }"
          title="文档地图"
          aria-label="切换文档地图"
          aria-haspopup="true"
          :aria-expanded="minimapActive"
          :aria-pressed="minimapPinned"
          @click="toggleMinimapFromStatus"
        >
          <MapIcon :size="15" />
        </button>
        <button class="status-icon-button danger" title="删除当前块（Cmd/Ctrl+Shift+D）" aria-label="删除当前块" @click="removeBlock">
          <Trash2 :size="15" />
        </button>
        <button class="status-icon-button" title="快捷键" aria-label="快捷键" @click="emit('toggle-shortcuts')">
          <Keyboard :size="15" />
        </button>
        <button class="status-icon-button" title="设置" @click="emit('toggle-settings')">
          <Settings :size="15" />
        </button>
      </div>
    </footer>
  </section>
</template>
