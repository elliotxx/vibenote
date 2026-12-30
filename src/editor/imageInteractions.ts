import { ViewPlugin, type EditorView } from '@codemirror/view'
import type { EditorState } from '@codemirror/state'
import { ImageLightbox } from './imageLightbox'
import {
  imageExpanded, imageOccurrenceKey, imageSize, minimumImageWidth,
  setImageExpansion, setImageSize, type ImageOccurrence,
} from './imagePresentation'

function imageExpansionEffect(view: EditorView, image: ImageOccurrence) {
  return setImageExpansion.of({ image, expanded: !imageExpanded(view.state, image) })
}

function toggleFocusedImage(view: EditorView, image: ImageOccurrence) {
  view.dispatch({ effects: imageExpansionEffect(view, image) })
  // CodeMirror can replace a widget when its geometry changes.
  const frame = view.contentDOM.querySelector<HTMLElement>(`[data-image-occurrence="${imageOccurrenceKey(image)}"]`)
  frame?.focus({ preventScroll: true })
}

type ImageAction = { image: ImageOccurrence; edit: () => void }

const imageActions = new WeakMap<HTMLElement, ImageAction>()
const imageEditClickInterval = 280
const doubleClickSlop = 4

type ImageClick = ImageAction & {
  document: EditorState['doc']
  x: number
  y: number
  time: number
  expanded: boolean
}

function frameAt(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('.image-frame') : null
}

function resizeEdge(frame: HTMLElement, event: MouseEvent) {
  if (!frame.classList.contains('image-expanded') || isEnlargeControl(event.target)) return false
  const rect = frame.getBoundingClientRect()
  return event.clientX >= rect.right - 8 && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom
}

function isEnlargeControl(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest('.image-enlarge'))
}

function maxImageWidth(frame: HTMLElement) {
  // An image can be inside an inline Markdown link or emphasis.
  let parent = frame.parentElement
  while (parent && getComputedStyle(parent).display === 'inline') parent = parent.parentElement
  if (!parent) return frame.offsetWidth
  const style = getComputedStyle(parent)
  return parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
}

type ImageDrag = {
  frame: HTMLElement
  image: ImageOccurrence
  pointer: number
  startX: number
  startWidth: number
  width: number | null
}

export const imagePointerGestures = ViewPlugin.fromClass(class {
  private firstClick: ImageClick | undefined
  private drag: ImageDrag | null = null
  private suppressClick = false
  private resizeHover: HTMLElement | null = null
  private pointer: { x: number; y: number } | null = null
  private spaceHandled = false
  private lightbox: ImageLightbox | null = null

  private readonly view: EditorView

  constructor(view: EditorView) {
    this.view = view
    view.dom.addEventListener('pointerdown', this.onPointerDown, true)
    view.dom.addEventListener('pointerup', this.endDrag, true)
    view.dom.addEventListener('pointercancel', this.cancelDrag, true)
    view.dom.addEventListener('lostpointercapture', this.cancelDrag, true)
    view.dom.addEventListener('mousedown', this.onMouseDown, true)
    view.dom.addEventListener('click', this.onClick, true)
    view.dom.addEventListener('dblclick', this.onDoubleClick, true)
    view.dom.addEventListener('wheel', this.clear, { capture: true, passive: true })
    view.dom.addEventListener('keydown', this.clear, true)
    view.dom.addEventListener('contextmenu', this.clear, true)
    view.dom.ownerDocument.addEventListener('pointermove', this.onPointerMove, true)
    view.dom.ownerDocument.addEventListener('pointerleave', this.onPointerLeave)
    view.dom.ownerDocument.defaultView?.addEventListener('keydown', this.onKeyDown, true)
    view.dom.ownerDocument.defaultView?.addEventListener('keyup', this.onKeyUp, true)
    view.dom.ownerDocument.defaultView?.addEventListener('blur', this.onBlur)
  }

  destroy() {
    const { dom } = this.view
    this.closeLightbox()
    dom.removeEventListener('pointerdown', this.onPointerDown, true)
    dom.removeEventListener('pointerup', this.endDrag, true)
    dom.removeEventListener('pointercancel', this.cancelDrag, true)
    dom.removeEventListener('lostpointercapture', this.cancelDrag, true)
    dom.removeEventListener('mousedown', this.onMouseDown, true)
    dom.removeEventListener('click', this.onClick, true)
    dom.removeEventListener('dblclick', this.onDoubleClick, true)
    dom.removeEventListener('wheel', this.clear, true)
    dom.removeEventListener('keydown', this.clear, true)
    dom.removeEventListener('contextmenu', this.clear, true)
    dom.ownerDocument.removeEventListener('pointermove', this.onPointerMove, true)
    dom.ownerDocument.removeEventListener('pointerleave', this.onPointerLeave)
    dom.ownerDocument.defaultView?.removeEventListener('keydown', this.onKeyDown, true)
    dom.ownerDocument.defaultView?.removeEventListener('keyup', this.onKeyUp, true)
    dom.ownerDocument.defaultView?.removeEventListener('blur', this.onBlur)
  }

  private clear = () => { this.firstClick = undefined }

  private secondClick(event: MouseEvent, action: ImageAction | undefined) {
    const first = this.firstClick
    if (!first || event.detail === 0 || event.button !== 0 || this.view.state.doc !== first.document) return
    if (Math.abs(event.clientX - first.x) > doubleClickSlop || Math.abs(event.clientY - first.y) > doubleClickSlop) return
    if (action && imageOccurrenceKey(action.image) !== imageOccurrenceKey(first.image)) return
    if (event.detail < 2 && (action || event.timeStamp - first.time > imageEditClickInterval)) return
    if (imageExpanded(this.view.state, first.image) === first.expanded) return
    return first
  }

  private onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary) return
    this.suppressClick = false
    const frame = frameAt(event.target)
    const action = frame && imageActions.get(frame)
    if (event.button !== 0 || event.metaKey || !frame || !action || !resizeEdge(frame, event)) return
    this.clear()
    this.drag = { frame, image: action.image, pointer: event.pointerId,
      startX: event.clientX, startWidth: frame.getBoundingClientRect().width, width: null }
    frame.setPointerCapture(event.pointerId)
    frame.classList.add('image-resizing')
    event.preventDefault()
    event.stopPropagation()
  }

  private onPointerMove = (event: PointerEvent) => {
    if (!event.isPrimary) return
    this.pointer = { x: event.clientX, y: event.clientY }
    const drag = this.drag
    if (drag?.pointer === event.pointerId) {
      const dx = event.clientX - drag.startX
      if (drag.width === null && Math.abs(dx) < 2) return
      const max = maxImageWidth(drag.frame)
      drag.width = Math.round(Math.min(max, Math.max(minimumImageWidth, drag.startWidth + dx)))
      drag.frame.style.setProperty('--image-display-width', `${drag.width}px`)
      this.view.requestMeasure()
      return
    }
    const candidate = frameAt(event.target)
    const frame = candidate && this.view.dom.contains(candidate) && resizeEdge(candidate, event) ? candidate : null
    this.setResizeHover(frame)
  }

  private setResizeHover(frame: HTMLElement | null) {
    if (frame === this.resizeHover) return
    this.resizeHover?.classList.remove('image-resize-hover')
    frame?.classList.add('image-resize-hover')
    this.resizeHover = frame
  }

  private onPointerLeave = () => {
    this.pointer = null
    this.setResizeHover(null)
  }

  private onBlur = () => {
    this.onPointerLeave()
    this.spaceHandled = false
  }

  private takeDrag(event: PointerEvent) {
    if (this.drag?.pointer !== event.pointerId) return null
    const drag = this.drag
    this.drag = null
    drag.frame.classList.remove('image-resizing')
    return drag
  }

  private endDrag = (event: PointerEvent) => {
    const drag = this.takeDrag(event)
    if (!drag) return
    this.suppressClick = true
    this.setResizeHover(resizeEdge(drag.frame, event) ? drag.frame : null)
    if (drag.width === null) return
    if (drag.width >= minimumImageWidth && drag.width !== Math.round(drag.startWidth)) {
      const dimensions = dimensionsByEditor.get(this.view)?.get(drag.image.src)
      const ratio = dimensions ? dimensions.width / dimensions.height : null
      this.view.dispatch({ effects: setImageSize.of({ image: drag.image, size: { width: drag.width, ratio } }) })
    }
    // Restore the state-derived style even if the drag ended at its starting width.
    updateImageFrame(drag.frame, this.view, drag.image, imageExpanded(this.view.state, drag.image))
  }

  private cancelDrag = (event: PointerEvent) => {
    const drag = this.takeDrag(event)
    if (drag) updateImageFrame(drag.frame, this.view, drag.image, imageExpanded(this.view.state, drag.image))
  }

  private openLightbox(image: ImageOccurrence) {
    this.clear()
    this.lightbox ??= new ImageLightbox(this.view.dom.ownerDocument, image.src, image.alt || '图片', this.closeLightbox)
  }

  private closeLightbox = () => {
    this.lightbox?.destroy()
    this.lightbox = null
  }

  private onKeyDown = (event: KeyboardEvent) => {
    const space = event.key === ' '
    if (this.lightbox || (space && this.spaceHandled)) {
      event.preventDefault()
      event.stopPropagation()
      if (space) this.spaceHandled = true
      if (event.key === 'Escape' || (space && !event.repeat)) this.closeLightbox()
      return
    }
    if (!space || !this.pointer || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const { x, y } = this.pointer
    const frame = frameAt(this.view.dom.ownerDocument.elementFromPoint(x, y))
    const action = frame && this.view.dom.contains(frame) && imageActions.get(frame)
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    this.spaceHandled = true
    if (!event.repeat) this.openLightbox(action.image)
  }

  private onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== ' ' || !this.spaceHandled) return
    this.spaceHandled = false
    event.preventDefault()
    event.stopPropagation()
  }

  private onDoubleClick = (event: MouseEvent) => {
    const frame = frameAt(event.target)
    const action = frame && imageActions.get(frame)
    if (!frame || !action || !(event.metaKey || isEnlargeControl(event.target) || resizeEdge(frame, event))) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.metaKey && resizeEdge(frame, event)) {
      this.view.dispatch({ effects: setImageSize.of({ image: action.image, size: null }) })
    }
  }

  private onMouseDown = (event: MouseEvent) => {
    const frame = frameAt(event.target)
    const action = frame ? imageActions.get(frame) : undefined
    if (event.button === 0 && (action || this.secondClick(event, action))) {
      event.preventDefault()
      event.stopPropagation()
    } else {
      this.clear()
    }
  }

  private onClick = (event: MouseEvent) => {
    if (event.button !== 0) return
    if (this.suppressClick && event.detail > 0) {
      this.suppressClick = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const frame = frameAt(event.target)
    const action = frame ? imageActions.get(frame) : undefined
    if (action && (event.metaKey || isEnlargeControl(event.target))) {
      event.preventDefault()
      event.stopPropagation()
      this.openLightbox(action.image)
      return
    }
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
    if (event.detail === 0 || document.activeElement?.getAttribute('data-image-occurrence') === imageOccurrenceKey(image)) {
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
  img.draggable = false
  frame.dataset.imageOccurrence = imageOccurrenceKey(image)
  imageActions.set(frame, { image, edit })
  let dimensions = dimensionsByEditor.get(view)
  if (!dimensions) dimensionsByEditor.set(view, dimensions = new Map())
  const cache = dimensions
  frame.addEventListener('keydown', event => {
    if (isEnlargeControl(event.target)) return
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
    if (!frame.classList.contains('image-resizing')) {
      updateImageFrame(frame, view, image, frame.classList.contains('image-expanded'))
      if (frame.isConnected && frame.classList.contains('image-expanded')) view.requestMeasure()
    }
  }
  img.addEventListener('load', onLoad)
  updateImageFrame(frame, view, image, expanded)
  if (img.getAttribute('src') !== src) img.src = src
  if (img.complete) onLoad()
}

export function updateImageFrame(frame: HTMLElement, view: EditorView, image: ImageOccurrence, expanded: boolean) {
  const dimensions = expanded ? dimensionsByEditor.get(view)?.get(image.src) : undefined
  frame.classList.toggle('image-expanded', expanded)
  frame.setAttribute('aria-pressed', String(expanded))

  const enlarge = frame.querySelector('.image-enlarge')
  if (expanded && !enlarge) {
    const button = frame.ownerDocument.createElement('button')
    button.type = 'button'
    button.className = 'image-enlarge'
    button.setAttribute('aria-label', '查看大图')
    frame.append(button)
  } else if (!expanded) {
    enlarge?.remove()
  }

  const custom = expanded ? imageSize(view.state, image) : null
  // Reserve the proportional height before the browser finishes loading a
  // newly mounted image, including when expanding after an app restart.
  const ratio = dimensions ? dimensions.width / dimensions.height : custom?.ratio
  const defaultWidth = dimensions && ratio ? Math.min(520, dimensions.width, 340 * ratio) : null
  const width = custom?.width ?? defaultWidth
  if (width !== null) frame.style.setProperty('--image-display-width', `${width}px`)
  else frame.style.removeProperty('--image-display-width')
  if (ratio) frame.style.setProperty('--image-display-ratio', `${ratio}`)
  else frame.style.removeProperty('--image-display-ratio')
}
