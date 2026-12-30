export class ImageLightbox {
  private readonly overlay: HTMLDivElement
  private readonly image: HTMLImageElement
  private scale = 1
  private x = 0
  private y = 0
  private pan: { pointer: number; x: number; y: number } | null = null

  constructor(doc: Document, src: string, alt: string, close: () => void) {
    this.overlay = doc.createElement('div')
    this.overlay.className = 'image-lightbox'
    this.overlay.setAttribute('role', 'dialog')
    this.overlay.setAttribute('aria-label', alt)
    this.overlay.setAttribute('aria-modal', 'true')

    this.image = doc.createElement('img')
    this.image.src = src
    this.image.alt = alt
    this.image.draggable = false
    this.overlay.append(this.image)
    doc.body.append(this.overlay)

    this.overlay.addEventListener('mousedown', event => event.preventDefault())
    this.overlay.addEventListener('click', event => {
      if (event.target === this.overlay) close()
    })
    this.overlay.addEventListener('wheel', this.zoom, { passive: false })
    this.image.addEventListener('pointerdown', this.startPan)
    this.image.addEventListener('pointermove', this.movePan)
    this.image.addEventListener('lostpointercapture', () => {
      this.pan = null
      this.image.classList.remove('image-lightbox-panning')
    })
  }

  destroy() {
    this.overlay.remove()
  }

  private render() {
    this.image.style.transform = `translate3d(${this.x}px, ${this.y}px, 0) scale(${this.scale})`
  }

  private zoom = (event: WheelEvent) => {
    event.preventDefault()
    const rect = this.overlay.getBoundingClientRect()
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? rect.height : 1
    const scale = Math.max(1, Math.min(20, this.scale * Math.exp(-event.deltaY * unit * 0.002)))
    const ratio = scale / this.scale
    if (scale === 1) {
      this.x = 0
      this.y = 0
    } else {
      const x = event.clientX - rect.left - rect.width / 2
      const y = event.clientY - rect.top - rect.height / 2
      this.x = x - (x - this.x) * ratio
      this.y = y - (y - this.y) * ratio
    }
    this.scale = scale
    this.render()
  }

  private startPan = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return
    this.pan = { pointer: event.pointerId, x: event.clientX - this.x, y: event.clientY - this.y }
    this.image.setPointerCapture(event.pointerId)
    this.image.classList.add('image-lightbox-panning')
  }

  private movePan = (event: PointerEvent) => {
    if (this.pan?.pointer !== event.pointerId) return
    this.x = event.clientX - this.pan.x
    this.y = event.clientY - this.pan.y
    this.render()
  }
}
