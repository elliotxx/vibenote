import MarkdownIt from 'markdown-it'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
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

type ImageSize = { width: number; ratio: number | null }
type ImageView = ImageOccurrence & { expanded: boolean; size: ImageSize | null }
type ImagePresentation = {
  images: Map<string, ImageView>
  liveByBlock: Map<number, ImageOccurrence[]>
  previewByBlock: Map<number, ImageOccurrence[]>
}

export const imageOccurrenceKey = ({ from, slot }: Pick<ImageOccurrence, 'from' | 'slot'>) => `${from}:${slot}`
export const setImageExpansion = StateEffect.define<{ image: ImageOccurrence; expanded: boolean }>()
export const setAllImageExpansion = StateEffect.define<boolean>()
export const setImageSize = StateEffect.define<{ image: ImageOccurrence; size: ImageSize | null }>()
export const minimumImageWidth = 96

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
      images.set(imageOccurrenceKey(image), { ...image, expanded: false, size: null })
    }
    if (live.length) liveByBlock.set(anchor, live)
    if (preview.length) previewByBlock.set(anchor, preview)
  }
  return { images, liveByBlock, previewByBlock }
}

export const imagePresentation = StateField.define<ImagePresentation>({
  create: scanImages,
  update(value, transaction) {
    const effects = transaction.effects.filter(effect => effect.is(setImageExpansion) || effect.is(setAllImageExpansion) || effect.is(setImageSize))
    if (!transaction.docChanged && !effects.length) return value
    const next = transaction.docChanged ? scanImages(transaction.state) : { ...value, images: new Map(value.images) }
    if (transaction.docChanged) {
      for (const image of value.images.values()) {
        if ((!image.expanded && image.size === null) || (image.slot && transaction.changes.touchesRange(image.from, image.to))) continue
        const from = transaction.changes.mapPos(image.from, image.slot ? -1 : 1)
        const mapped = next.images.get(imageOccurrenceKey({ from, slot: image.slot }))
        if (mapped?.src === image.src && mapped.to === transaction.changes.mapPos(image.to, -1)) {
          next.images.set(imageOccurrenceKey(mapped), { ...mapped, expanded: image.expanded, size: image.size })
        }
      }
    }
    for (const effect of effects) {
      if (effect.is(setImageExpansion)) {
        const image = next.images.get(imageOccurrenceKey(effect.value.image))
        if (image) next.images.set(imageOccurrenceKey(image), { ...image, expanded: effect.value.expanded })
      } else if (effect.is(setImageSize)) {
        const image = next.images.get(imageOccurrenceKey(effect.value.image))
        if (image?.src === effect.value.image.src) next.images.set(imageOccurrenceKey(image), { ...image, size: effect.value.size })
      } else if (effect.is(setAllImageExpansion)) {
        for (const [id, image] of next.images) {
          if (image.expanded !== effect.value) next.images.set(id, { ...image, expanded: effect.value })
        }
      }
    }
    return next
  },
})

// Source ranges are shared by live and full preview. Preview-only images also
// carry a slot, including identical URLs in ambiguous table cells.
function imageLayout(images: Map<string, ImageView>) {
  return Array.from(images, ([id, image]) => [id, image.to, image.src, image.alt])
}

export function rememberImageWidths(storage: Storage, notePath: string) {
  const storageKey = `vibenote:imageWidths:v1:${notePath}`
  const serialize = ({ images }: ImagePresentation) => {
    const widths = Array.from(images).flatMap(([id, image]) => image.size === null ? [] : [[id, image.size.width, image.size.ratio]])
    return widths.length ? JSON.stringify({ layout: imageLayout(images), widths }) : null
  }
  return [
    imagePresentation.init(state => {
      const presentation = scanImages(state)
      try {
        const saved = JSON.parse(storage.getItem(storageKey) ?? 'null')
        // A note edited outside this editor can have different source ranges.
        // Never apply a saved width to a different occurrence in that layout.
        if (saved && JSON.stringify(saved.layout) === JSON.stringify(imageLayout(presentation.images))) {
          for (const [id, width, ratio] of saved.widths) {
            const image = presentation.images.get(id)
            if (image && Number.isSafeInteger(width) && width >= minimumImageWidth) {
              image.size = { width, ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : null }
            }
          }
        }
      } catch {
        // Invalid or unavailable storage is equivalent to default widths.
      }
      return presentation
    }),
    EditorView.updateListener.of(update => {
      const previous = update.startState.field(imagePresentation)
      const current = update.state.field(imagePresentation)
      if (previous === current || !update.docChanged
        && !update.transactions.some(tr => tr.effects.some(effect => effect.is(setImageSize)))) return
      const saved = serialize(current)
      if (saved === serialize(previous)) return
      try {
        if (saved) storage.setItem(storageKey, saved)
        else storage.removeItem(storageKey)
      } catch {
        // Sizing still works for the current editor if storage is unavailable.
      }
    }),
  ]
}

export function imageSize(state: EditorState, image: ImageOccurrence) {
  return state.field(imagePresentation).images.get(imageOccurrenceKey(image))?.size ?? null
}

export function imageExpanded(state: EditorState, image: ImageOccurrence) {
  return state.field(imagePresentation).images.get(imageOccurrenceKey(image))?.expanded ?? false
}
