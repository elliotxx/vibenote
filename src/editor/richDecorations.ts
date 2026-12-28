import { markdownLanguage } from '@codemirror/lang-markdown'
import { EditorSelection, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import {
  blockField,
  foldedBlockField,
  isBlockFolded,
  isMarkdownBlockPreviewed,
  isMarkdownSource,
  markdownBlockPreviewField,
  markdownSourceField,
  type ScratchBlock,
} from './blocks'
import {
  bindImageFrame,
  imageExpanded,
  imageExpansionEffect,
  toggleFocusedImage,
  imagePresentation,
  updateImageFrame,
  type ImageOccurrence,
} from './imagePresentation'

export type ActiveImageLine = {
  from: number
  to: number
  edit: boolean
  cursor?: 'left' | 'right'
}

export const setActiveImageLine = StateEffect.define<ActiveImageLine | null>({
  map(value, changes) {
    if (!value) return null
    return {
      ...value,
      from: changes.mapPos(value.from),
      to: changes.mapPos(value.to),
    }
  },
})

export const activeImageLineField = StateField.define<ActiveImageLine | null>({
  create() {
    return null
  },
  update(value, transaction) {
    let next = value
    if (next && transaction.docChanged) {
      next = {
        ...next,
        from: transaction.changes.mapPos(next.from),
        to: transaction.changes.mapPos(next.to),
      }
    }
    for (const effect of transaction.effects) {
      if (effect.is(setActiveImageLine)) {
        next = effect.value
      }
    }
    return next
  },
})

const imageClickTimers = new WeakMap<EditorView, Map<number, ReturnType<typeof setTimeout>>>()

class ImageWidget extends WidgetType {
  readonly image: ImageOccurrence
  private readonly cursor: 'left' | 'right' | null
  private readonly expanded: boolean

  constructor(image: ImageOccurrence, cursor: 'left' | 'right' | null, expanded: boolean) {
    super()
    this.image = image
    this.cursor = cursor
    this.expanded = expanded
  }

  private sameImage(other: ImageWidget) {
    return this.image.src === other.image.src && this.image.alt === other.image.alt
      && this.image.from === other.image.from && this.image.to === other.image.to
  }

  eq(other: ImageWidget) {
    return this.sameImage(other) && this.cursor === other.cursor && this.expanded === other.expanded
  }

  updateDOM(wrap: HTMLElement, view: EditorView, previous: ImageWidget) {
    if (!this.sameImage(previous)) return false
    this.updateFrame(wrap, view)
    return true
  }

  private updateFrame(wrap: HTMLElement, view: EditorView) {
    for (const side of ['left', 'right']) {
      wrap.classList.toggle(`image-widget-cursor-${side}`, this.cursor === side)
    }
    updateImageFrame(wrap, view, this.image.src, this.expanded)
  }

  toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'image-widget image-frame'
    wrap.tabIndex = 0
    wrap.role = 'button'
    wrap.setAttribute('aria-label', this.image.alt || '图片')
    wrap.title = '切换图片尺寸。双击或按 F2 编辑 Markdown'
    const select = () => {
      const line = view.state.doc.lineAt(this.image.from)
      view.dispatch({
        selection: EditorSelection.cursor(line.from),
        effects: setActiveImageLine.of({ from: line.from, to: line.to, edit: false }),
      })
      view.focus()
    }
    let timers = imageClickTimers.get(view)
    if (!timers) imageClickTimers.set(view, timers = new Map())
    const clicks = timers
    const { from } = this.image
    const cancelResize = () => {
      clearTimeout(clicks.get(from))
      clicks.delete(from)
    }
    const edit = () => {
      cancelResize()
      const line = view.state.doc.lineAt(from)
      view.dispatch({
        selection: EditorSelection.cursor(from),
        effects: setActiveImageLine.of({ from: line.from, to: line.to, edit: true }),
        scrollIntoView: true,
      })
      view.focus()
    }
    wrap.addEventListener('mousedown', event => {
      event.preventDefault()
      event.stopPropagation()
    })
    wrap.addEventListener('click', event => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      if (event.detail === 0) {
        cancelResize()
        toggleFocusedImage(view, this.image)
        return
      }
      if (event.detail > 1) {
        edit()
        return
      }
      cancelResize()
      const doc = view.state.doc
      select()
      // Selection is immediate for editing. Only resizing waits for a second click.
      clicks.set(from, setTimeout(() => {
        clicks.delete(from)
        if (view.dom.isConnected && view.state.doc === doc) {
          view.dispatch({ effects: imageExpansionEffect(view, this.image) })
        }
      }, 280))
    })
    wrap.addEventListener('dblclick', event => {
      event.preventDefault()
      event.stopPropagation()
      if (wrap.isConnected) edit()
    })
    wrap.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'F2') return
      event.preventDefault()
      event.stopPropagation()
      cancelResize()
      if (event.key === 'F2') edit()
      else toggleFocusedImage(view, this.image)
    })
    const image = document.createElement('img')
    image.alt = this.image.alt || '图片'
    wrap.appendChild(image)
    this.updateFrame(wrap, view)
    bindImageFrame(wrap, image, view, this.image, this.expanded)
    return wrap
  }
}

class MathResultWidget extends WidgetType {
  private readonly value: string

  constructor(value: string) {
    super()
    this.value = value
  }

  eq(other: MathResultWidget) {
    return this.value === other.value
  }

  toDOM() {
    const element = document.createElement('span')
    element.className = 'math-result'
    element.textContent = ` = ${this.value}`
    return element
  }
}

class TaskCheckboxWidget extends WidgetType {
  private readonly checked: boolean
  private readonly from: number
  private readonly to: number

  constructor(checked: boolean, from: number, to: number) {
    super()
    this.checked = checked
    this.from = from
    this.to = to
  }

  eq(other: TaskCheckboxWidget) {
    return this.checked === other.checked && this.from === other.from && this.to === other.to
  }

  toDOM(view: EditorView) {
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.className = 'markdown-task-checkbox'
    checkbox.checked = this.checked
    checkbox.title = this.checked ? 'Mark task as incomplete' : 'Mark task as complete'
    checkbox.addEventListener('mousedown', event => {
      event.preventDefault()
      event.stopPropagation()
    })
    checkbox.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      const next = this.checked ? '[ ]' : '[x]'
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: next },
        selection: EditorSelection.cursor(this.from + next.length),
        scrollIntoView: true,
      })
      view.focus()
    })
    return checkbox
  }
}

export const richDecorations = ViewPlugin.fromClass(
  class {
    decorations

    constructor(view: EditorView) {
      this.decorations = buildRichDecorations(view)
    }

    update(update: any) {
      if (update.docChanged || presentationStateChanged(update) || hasActiveImageLineEffect(update)) {
        this.decorations = buildRichDecorations(update.view)
      }
    }
  },
  {
    decorations: plugin => plugin.decorations,
  },
)

function presentationStateChanged(update: any) {
  return update.startState.field(blockField) !== update.state.field(blockField) ||
    update.startState.field(imagePresentation) !== update.state.field(imagePresentation) ||
    update.startState.field(foldedBlockField) !== update.state.field(foldedBlockField) ||
    update.startState.field(markdownBlockPreviewField) !== update.state.field(markdownBlockPreviewField) ||
    update.startState.field(markdownSourceField) !== update.state.field(markdownSourceField)
}

function hasActiveImageLineEffect(update: any) {
  return update.transactions.some((transaction: any) =>
    transaction.effects.some((effect: any) => effect.is(setActiveImageLine)),
  )
}

function buildRichDecorations(view: EditorView) {
  const decorations: any[] = []
  const { state } = view
  const blocks = state.field(blockField)
  for (const block of blocks) {
    if (isMarkdownBlockPreviewed(state, block) || isMarkdownSource(state, block) || isBlockFolded(state, block)) continue
    addSyntaxMarks(decorations, state, block)
    addPriorityMarks(decorations, state, block)
    addMentionMarks(decorations, state, block)
    addTaskCheckboxes(decorations, state, block)
    addImageWidgets(decorations, state, block)
    addMathResults(decorations, state, block)
  }
  return Decoration.set(decorations, true)
}

type TextRange = {
  from: number
  to: number
}

function addPriorityMarks(decorations: any[], state: any, block: ScratchBlock) {
  if (!['markdown', 'text'].includes(block.language)) return

  const content = state.doc.sliceString(block.content.from, block.content.to)
  const excluded = block.language === 'markdown' ? markdownDecorationExclusions(content) : []
  const priorityPattern = /(?<![\p{L}\p{N}_])P[0-3](?![\p{L}\p{N}_])/gu
  const linePriorities = new Map<number, number>()

  for (const match of content.matchAll(priorityPattern)) {
    const from = match.index!
    const to = from + match[0].length
    if (excluded.some(range => from >= range.from && to <= range.to)) continue
    decorations.push(Decoration.mark({
      class: `tok-priority tok-priority-${match[0].toLowerCase()}`,
    }).range(block.content.from + from, block.content.from + to))

    const lineFrom = state.doc.lineAt(block.content.from + from).from
    const priority = Number(match[0][1])
    const current = linePriorities.get(lineFrom)
    if (current === undefined || priority < current) linePriorities.set(lineFrom, priority)
  }

  for (const [lineFrom, priority] of linePriorities) {
    decorations.push(Decoration.line({
      attributes: { class: `priority-line priority-line-p${priority}` },
    }).range(lineFrom))
  }

  if (linePriorities.size > 0) {
    let line = state.doc.lineAt(block.content.from)
    while (line.from <= block.content.to && line.to >= block.content.from) {
      decorations.push(Decoration.line({
        attributes: { class: 'priority-block-line' },
      }).range(line.from))
      if (line.to >= block.content.to || line.number >= state.doc.lines) break
      line = state.doc.line(line.number + 1)
    }
  }
}

function addMentionMarks(decorations: any[], state: any, block: ScratchBlock) {
  if (!['markdown', 'text'].includes(block.language)) return

  const content = state.doc.sliceString(block.content.from, block.content.to)
  const excluded = block.language === 'markdown' ? markdownDecorationExclusions(content) : []
  const mentionPattern = /(?<![\p{L}\p{N}_@./+\\-])@[\p{L}\p{N}_](?:[\p{L}\p{N}_-]{0,30}[\p{L}\p{N}_])?(?![\p{L}\p{N}_-])/gu

  for (const match of content.matchAll(mentionPattern)) {
    const from = match.index!
    const to = from + match[0].length
    if (excluded.some(range => from >= range.from && to <= range.to)) continue
    decorations.push(Decoration.mark({ class: 'tok-mention' }).range(
      block.content.from + from,
      block.content.from + to,
    ))
  }
}

function markdownDecorationExclusions(content: string): TextRange[] {
  const excludedNodes = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'Link', 'Image', 'Autolink'])
  const ranges: TextRange[] = []
  const cursor = markdownLanguage.parser.parse(content).cursor()

  do {
    if (excludedNodes.has(cursor.name)) ranges.push({ from: cursor.from, to: cursor.to })
  } while (cursor.next())

  return ranges
}

function addSyntaxMarks(decorations: any[], state: any, block: ScratchBlock) {
  const content = state.doc.sliceString(block.content.from, block.content.to)
  const patterns = syntaxPatterns(block.language)
  for (const [className, pattern] of patterns) {
    for (const match of content.matchAll(pattern)) {
      const from = block.content.from + match.index!
      const to = from + match[0].length
      decorations.push(Decoration.mark({ class: className }).range(from, to))
    }
  }
}

function syntaxPatterns(language: string): Array<[string, RegExp]> {
  if (language === 'json') {
    return [
      ['tok-key', /"[^"\n]+(?="\s*:)/g],
      ['tok-string', /"([^"\\]|\\.)*"/g],
      ['tok-number', /\b-?\d+(?:\.\d+)?\b/g],
      ['tok-keyword', /\b(true|false|null)\b/g],
    ]
  }
  if (['javascript', 'typescript'].includes(language)) {
    return [
      ['tok-keyword', /\b(const|let|var|function|return|import|export|from|async|await|if|else|class|new)\b/g],
      ['tok-string', /(['"`])(?:\\.|(?!\1).)*\1/g],
      ['tok-number', /\b\d+(?:\.\d+)?\b/g],
      ['tok-comment', /\/\/.*$/gm],
    ]
  }
  if (language === 'markdown') {
    return [
      ['tok-code-block', /```[\s\S]*?```/g],
      ['tok-heading', /^#{1,6}\s.+$/gm],
      ['tok-quote', /^>\s.*$/gm],
      ['tok-link', /(?<!!)\[[^\]\n]+]\((<[^>\n]+>|[^)\n]+)\)/g],
      ['tok-image', /!\[[^\]\n]*]\((<[^>\n]+>|[^)\n]+)\)/g],
      ['tok-inline-code', /`[^`\n]+`/g],
    ]
  }
  if (language === 'sql') {
    return [
      ['tok-keyword', /\b(select|from|where|join|left|right|inner|group|by|order|insert|update|delete|with|as|on|and|or)\b/gi],
      ['tok-string', /'[^'\n]*'/g],
      ['tok-number', /\b\d+(?:\.\d+)?\b/g],
    ]
  }
  if (language === 'python') {
    return [
      ['tok-keyword', /\b(def|class|import|from|return|if|else|elif|for|while|in|with|as|None|True|False)\b/g],
      ['tok-string', /(['"])(?:\\.|(?!\1).)*\1/g],
      ['tok-comment', /#.*$/gm],
    ]
  }
  return []
}

function addTaskCheckboxes(decorations: any[], state: any, block: ScratchBlock) {
  if (block.language !== 'markdown') return
  const content = state.doc.sliceString(block.content.from, block.content.to)
  const taskPattern = /^(\s*[-*+]\s+)\[([ xX])]\s+/gm
  for (const match of content.matchAll(taskPattern)) {
    const from = block.content.from + match.index! + match[1].length
    const to = from + 3
    decorations.push(Decoration.replace({
      widget: new TaskCheckboxWidget(match[2].toLowerCase() === 'x', from, to),
    }).range(from, to))
  }
}

function addImageWidgets(decorations: any[], state: any, block: ScratchBlock) {
  for (const image of (state.field(imagePresentation).liveByBlock.get(block.content.from) || []) as ImageOccurrence[]) {
    const { from, to } = image
    if (activeImageIsBeingEdited(state, from, to)) continue
    const widget = new ImageWidget(image, activeImageCursor(state, from, to), imageExpanded(state, image))
    decorations.push(Decoration.replace({ widget }).range(from, to))
  }
}

function activeImageIsBeingEdited(state: any, from: number, to: number) {
  const active = state.field(activeImageLineField, false)
  return Boolean(active?.edit && active.from <= from && active.to >= to)
}

function activeImageCursor(state: any, from: number, to: number) {
  const active = state.field(activeImageLineField, false)
  if (!active?.cursor || active.edit) return null
  return active.from <= from && active.to >= to ? active.cursor : null
}

function addMathResults(decorations: any[], state: any, block: ScratchBlock) {
  if (block.language !== 'math') return
  const content = state.doc.sliceString(block.content.from, block.content.to)
  let offset = 0
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (trimmed && /^[\d+\-*/().\s]+$/.test(trimmed)) {
      try {
        const value = Function(`"use strict"; return (${trimmed})`)()
        const lineEnd = block.content.from + offset + line.length
        decorations.push(Decoration.widget({ widget: new MathResultWidget(String(value)), side: 1 }).range(lineEnd))
      } catch {
        // Invalid expressions stay as plain text.
      }
    }
    offset += line.length + 1
  }
}
