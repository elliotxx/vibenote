import MarkdownIt from 'markdown-it'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { blockField } from './blocks'
import { imagePreviewSource } from './imagePreview'

export const imageMarkdown = new MarkdownIt({ html: false, linkify: false })
const normalizeLink = imageMarkdown.normalizeLink.bind(imageMarkdown)
const validateLink = imageMarkdown.validateLink.bind(imageMarkdown)
imageMarkdown.normalizeLink = url => url.startsWith('/') ? imagePreviewSource(url) : normalizeLink(url)
imageMarkdown.validateLink = url => url.startsWith('file://') || validateLink(url)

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

function scanImages(state: EditorState): ImagePresentation {
  const images = new Map<string, ImageView>()
  const liveByBlock = new Map<number, ImageOccurrence[]>()
  const previewByBlock = new Map<number, ImageOccurrence[]>()
  for (const block of state.field(blockField)) {
    const anchor = block.content.from
    const content = state.doc.sliceString(anchor, block.content.to)
    if (!content.includes('![')) continue

    const live: ImageOccurrence[] = []
    for (const match of content.matchAll(/!\[([^\]\n]*)]\((<([^>]+)>|([^)]+))\)/g)) {
      const src = imagePreviewSource((match[3] || match[4] || '').trim())
      if (!src) continue
      const from = anchor + match.index!
      const image = { from, to: from + match[0].length, slot: 0, src, alt: match[1] }
      images.set(key(image), { ...image, expanded: false })
      live.push(image)
    }
    if (live.length) liveByBlock.set(anchor, live)
    if (block.language !== 'markdown') continue

    // Only inline tokens can consume a live occurrence. markdown-it sets meta.label
    // on reference images, including collapsed and shortcut references.
    const preview: ImageOccurrence[] = []
    const matches = new Map<string, ImageOccurrence[]>()
    for (const image of live) {
      const src = imageMarkdown.normalizeLink(image.src)
      const occurrences = matches.get(src) || []
      occurrences.push(image)
      matches.set(src, occurrences)
    }
    for (const token of imageMarkdown.parse(content, {})) {
      for (const child of token.children || []) {
        if (child.type !== 'image') continue
        const src = imagePreviewSource(String(child.attrGet('src') ?? ''))
        if (!src) continue
        const liveImage = child.meta?.label ? undefined : matches.get(src)?.shift()
        const image = liveImage || {
          from: anchor, to: anchor, slot: preview.length + 1, src, alt: child.content,
        }
        if (!images.has(key(image))) images.set(key(image), { ...image, expanded: false })
        preview.push(image)
      }
    }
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
        if (!image.expanded) continue
        const from = transaction.changes.mapPos(image.from, image.slot ? -1 : 1)
        const mapped = next.images.get(key({ from, slot: image.slot }))
        if (mapped?.src === image.src && (image.slot || mapped.to === transaction.changes.mapPos(image.to, -1))) {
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

type Dimensions = { width: number; height: number }
const dimensionsByEditor = new WeakMap<EditorView, Map<string, Dimensions>>()

export function bindImageFrame(
  frame: HTMLElement, img: HTMLImageElement, view: EditorView, image: ImageOccurrence, expanded: boolean,
) {
  const { src } = image
  frame.dataset.imageOccurrence = key(image)
  let dimensions = dimensionsByEditor.get(view)
  if (!dimensions) dimensionsByEditor.set(view, dimensions = new Map())
  const cache = dimensions
  frame.addEventListener('keydown', event => {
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
