import MarkdownIt from 'markdown-it'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import { blockField } from './blocks'
import { imagePreviewSource } from './imagePreview'

export const imageMarkdown = new MarkdownIt({ html: false, linkify: false })
const normalizeLink = imageMarkdown.normalizeLink.bind(imageMarkdown)
const validateLink = imageMarkdown.validateLink.bind(imageMarkdown)
imageMarkdown.normalizeLink = url => url.startsWith('/') ? imagePreviewSource(url) : normalizeLink(url)
imageMarkdown.validateLink = url => url.startsWith('file://') || validateLink(url)

// Reuse the built-in rule and record which part of the inline source it consumed.
const imageRule = new MarkdownIt().inline.ruler
imageRule.enableOnly('image')
const [parseImage] = imageRule.getRules('')
imageMarkdown.inline.ruler.at('image', (state, silent) => {
  const from = state.pos
  if (!parseImage(state, silent)) return false
  if (!silent) {
    const token = state.tokens.at(-1)!
    token.meta = { ...token.meta, imageFrom: from, imageTo: state.pos }
  }
  return true
})

export interface ImageOccurrence {
  from: number
  to: number
  slot: number
  src: string
  alt: string
}

type ImageView = ImageOccurrence & { expanded: boolean }
type ImagePresentation = {
  images: Map<string, ImageView>
  liveByBlock: Map<number, ImageOccurrence[]>
  previewByBlock: Map<number, ImageOccurrence[]>
}

const key = ({ from, slot }: Pick<ImageOccurrence, 'from' | 'slot'>) => `${from}:${slot}`
export const setImageExpansion = StateEffect.define<{ image: ImageOccurrence; expanded: boolean }>()
export const setAllImageExpansion = StateEffect.define<boolean>()

type MarkdownToken = ReturnType<typeof imageMarkdown.parse>[number]

function imageSourceRange(token: MarkdownToken, from: unknown, to: unknown, lines: string[], offsets: number[]) {
  if (!token.map || typeof from !== 'number' || typeof to !== 'number') return
  const [start, end] = token.map
  const inlineLines = token.content.split('\n')
  const before = token.content.slice(0, from).split('\n')
  const lineIndex = before.length - 1
  const column = before[lineIndex].length
  const inlineLine = inlineLines[lineIndex]
  const sourceLine = lines[start + lineIndex]
  const length = to - from
  // A renderable token need not have a uniquely mappable source line (for
  // example, identical table cells). Only exact single-line spans are shared.
  if (end - start !== inlineLines.length || sourceLine === undefined || column + length > inlineLine.length) return
  const offset = sourceLine.indexOf(inlineLine)
  if (offset === -1 || offset !== sourceLine.lastIndexOf(inlineLine)) return
  const position = offsets[start + lineIndex] + offset + column
  return { from: position, to: position + length }
}

function markdownImages(content: string, anchor: number) {
  const lines = content.split('\n')
  let offset = anchor
  const offsets = lines.map(line => {
    const start = offset
    offset += line.length + 1
    return start
  })
  const claims = new Map<number, number>()
  const candidates = imageMarkdown.parse(content, {}).flatMap(token => (token.children || []).flatMap(child => {
    if (child.type !== 'image') return []
    const src = imagePreviewSource(String(child.attrGet('src') ?? ''))
    if (!src) return []
    const range = imageSourceRange(token, child.meta?.imageFrom, child.meta?.imageTo, lines, offsets)
    if (range) claims.set(range.from, (claims.get(range.from) || 0) + 1)
    return [{
      range, src, reference: Boolean(child.meta?.label),
      alt: imageMarkdown.renderer.renderInlineAsText(child.children || [], imageMarkdown.options, {}),
    }]
  }))
  const live: ImageOccurrence[] = []
  const preview = candidates.map(({ range, src, alt, reference }, index) => {
    const exact = range && claims.get(range.from) === 1 ? range : undefined
    const image = exact
      ? { ...exact, slot: 0, src, alt }
      : { from: anchor, to: anchor + content.length, slot: index + 1, src, alt }
    if (exact && !reference) live.push(image)
    return image
  })
  return { live, preview }
}

function plainTextImages(content: string, anchor: number) {
  const images: ImageOccurrence[] = []
  for (const match of content.matchAll(/!\[([^\]\n]*)]\((<([^>]+)>|([^)]+))\)/g)) {
    const src = imagePreviewSource((match[3] || match[4] || '').trim())
    if (!src) continue
    const from = anchor + match.index!
    images.push({ from, to: from + match[0].length, slot: 0, src, alt: match[1] })
  }
  return images
}

function scanImages(state: EditorState): ImagePresentation {
  const images = new Map<string, ImageView>()
  const liveByBlock = new Map<number, ImageOccurrence[]>()
  const previewByBlock = new Map<number, ImageOccurrence[]>()
  for (const block of state.field(blockField)) {
    const anchor = block.content.from
    const content = state.doc.sliceString(anchor, block.content.to)
    if (!content.includes('![')) continue

    const { live, preview } = block.language === 'markdown'
      ? markdownImages(content, anchor)
      : { live: plainTextImages(content, anchor), preview: [] }
    for (const image of block.language === 'markdown' ? preview : live) {
      images.set(key(image), { ...image, expanded: false })
    }
    if (live.length) liveByBlock.set(anchor, live)
    if (preview.length) previewByBlock.set(anchor, preview)
  }
  return { images, liveByBlock, previewByBlock }
}

export const imagePresentation = StateField.define<ImagePresentation>({
  create: scanImages,
  update(value, transaction) {
    const effects = transaction.effects.filter(effect => effect.is(setImageExpansion) || effect.is(setAllImageExpansion))
    if (!transaction.docChanged && !effects.length) return value
    const next = transaction.docChanged ? scanImages(transaction.state) : { ...value, images: new Map(value.images) }
    if (transaction.docChanged) {
      for (const image of value.images.values()) {
        if (!image.expanded || (image.slot && transaction.changes.touchesRange(image.from, image.to))) continue
        const from = transaction.changes.mapPos(image.from, image.slot ? -1 : 1)
        const mapped = next.images.get(key({ from, slot: image.slot }))
        if (mapped?.src === image.src && mapped.to === transaction.changes.mapPos(image.to, -1)) {
          next.images.set(key(mapped), { ...mapped, expanded: true })
        }
      }
    }
    for (const effect of effects) {
      if (effect.is(setImageExpansion)) {
        const image = next.images.get(key(effect.value.image))
        if (image) next.images.set(key(image), { ...image, expanded: effect.value.expanded })
      } else if (effect.is(setAllImageExpansion)) {
        for (const [id, image] of next.images) {
          if (image.expanded !== effect.value) next.images.set(id, { ...image, expanded: effect.value })
        }
      }
    }
    return next
  },
})

export function imageExpanded(state: EditorState, image: ImageOccurrence) {
  return state.field(imagePresentation).images.get(key(image))?.expanded ?? false
}

export function imageExpansionEffect(view: EditorView, image: ImageOccurrence) {
  return setImageExpansion.of({ image, expanded: !imageExpanded(view.state, image) })
}

export function toggleFocusedImage(view: EditorView, image: ImageOccurrence) {
  view.dispatch({ effects: imageExpansionEffect(view, image) })
  // CodeMirror can replace a widget when its geometry changes.
  const frame = view.contentDOM.querySelector<HTMLElement>(`[data-image-occurrence="${key(image)}"]`)
  frame?.focus({ preventScroll: true })
}

type ImageAction = { image: ImageOccurrence; edit: () => void }

const imageActions = new WeakMap<HTMLElement, ImageAction>()
const resizeDoubleClickInterval = 280
const doubleClickSlop = 4

type ImageClick = ImageAction & {
  document: EditorState['doc']
  x: number
  y: number
  time: number
  expanded: boolean
}

function imageActionAt(event: MouseEvent) {
  const frame = event.target instanceof Element ? event.target.closest<HTMLElement>('.image-frame') : null
  return frame ? imageActions.get(frame) : undefined
}

export const imagePointerGestures = ViewPlugin.fromClass(class {
  private firstClick: ImageClick | undefined

  private readonly view: EditorView

  constructor(view: EditorView) {
    this.view = view
    view.dom.addEventListener('mousedown', this.onMouseDown, true)
    view.dom.addEventListener('click', this.onClick, true)
    view.dom.addEventListener('wheel', this.clear, { capture: true, passive: true })
    view.dom.addEventListener('keydown', this.clear, true)
    view.dom.addEventListener('contextmenu', this.clear, true)
  }

  destroy() {
    const { dom } = this.view
    dom.removeEventListener('mousedown', this.onMouseDown, true)
    dom.removeEventListener('click', this.onClick, true)
    dom.removeEventListener('wheel', this.clear, true)
    dom.removeEventListener('keydown', this.clear, true)
    dom.removeEventListener('contextmenu', this.clear, true)
  }

  private clear = () => { this.firstClick = undefined }

  private secondClick(event: MouseEvent, action: ImageAction | undefined) {
    const first = this.firstClick
    if (!first || event.detail === 0 || event.button !== 0 || this.view.state.doc !== first.document) return
    if (Math.abs(event.clientX - first.x) > doubleClickSlop || Math.abs(event.clientY - first.y) > doubleClickSlop) return
    if (action && key(action.image) !== key(first.image)) return
    if (event.detail < 2 && (action || event.timeStamp - first.time > resizeDoubleClickInterval)) return
    if (imageExpanded(this.view.state, first.image) === first.expanded) return
    return first
  }

  private onMouseDown = (event: MouseEvent) => {
    const action = imageActionAt(event)
    if (event.button === 0 && (action || this.secondClick(event, action))) {
      event.preventDefault()
      event.stopPropagation()
    } else {
      this.clear()
    }
  }

  private onClick = (event: MouseEvent) => {
    if (event.button !== 0) return
    const action = imageActionAt(event)
    const first = this.secondClick(event, action)
    this.clear()
    if (!action && !first) return
    event.preventDefault()
    event.stopPropagation()
    if (first) {
      // The first click may have moved the image out from under the pointer.
      this.view.dispatch({ effects: setImageExpansion.of({ image: first.image, expanded: first.expanded }) })
      first.edit()
      return
    }
    if (!action) return
    const { image } = action
    if (event.detail === 0 || document.activeElement?.getAttribute('data-image-occurrence') === key(image)) {
      toggleFocusedImage(this.view, image)
    } else {
      this.view.dispatch({ effects: imageExpansionEffect(this.view, image) })
    }
    if (event.detail > 0) {
      this.firstClick = {
        ...action,
        document: this.view.state.doc,
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        expanded: !imageExpanded(this.view.state, image),
      }
    }
  }
})

type Dimensions = { width: number; height: number }
const dimensionsByEditor = new WeakMap<EditorView, Map<string, Dimensions>>()

export function bindImageFrame(
  frame: HTMLElement, img: HTMLImageElement, view: EditorView, image: ImageOccurrence, expanded: boolean, edit: () => void,
) {
  const { src } = image
  frame.dataset.imageOccurrence = key(image)
  imageActions.set(frame, { image, edit })
  let dimensions = dimensionsByEditor.get(view)
  if (!dimensions) dimensionsByEditor.set(view, dimensions = new Map())
  const cache = dimensions
  frame.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'F2') {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'F2') edit()
      else toggleFocusedImage(view, image)
      return
    }
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    if (!img.naturalWidth || !window.vibenote.image.showContextMenu) return
    const rect = img.getBoundingClientRect()
    const x = Math.floor((Math.max(0, rect.left) + Math.min(window.innerWidth, rect.right)) / 2)
    const y = Math.floor((Math.max(0, rect.top) + Math.min(window.innerHeight, rect.bottom)) / 2)
    if (document.elementFromPoint(x, y) !== img) return
    event.preventDefault()
    event.stopPropagation()
    window.vibenote.image.showContextMenu(x, y)
  })
  const onLoad = () => {
    if (!img.naturalWidth || !img.naturalHeight) return
    cache.set(src, { width: img.naturalWidth, height: img.naturalHeight })
    updateImageFrame(frame, view, src, frame.classList.contains('image-expanded'))
  }
  img.addEventListener('load', onLoad)
  updateImageFrame(frame, view, src, expanded)
  if (img.getAttribute('src') !== src) img.src = src
  if (img.complete) onLoad()
}

export function updateImageFrame(frame: HTMLElement, view: EditorView, src: string, expanded: boolean) {
  const dimensions = expanded ? dimensionsByEditor.get(view)?.get(src) : undefined
  frame.classList.toggle('image-expanded', expanded)
  frame.setAttribute('aria-pressed', String(expanded))
  frame.style.removeProperty('--image-display-width')
  frame.style.removeProperty('--image-display-ratio')
  if (!dimensions) return
  const ratio = dimensions.width / dimensions.height
  frame.style.setProperty('--image-display-width', `${Math.min(520, dimensions.width, 340 * ratio)}px`)
  frame.style.setProperty('--image-display-ratio', `${ratio}`)
}
