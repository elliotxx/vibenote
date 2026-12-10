import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MINIMAP_MAX_LINE_SAMPLE_CHARS,
  MINIMAP_MIN_LENS_HEIGHT,
  MINIMAP_SHORT_DOC_SCROLL_THRESHOLD,
  analyzeMinimapLine,
  charVisualCols,
  classifyMinimapLine,
  computeMinimapLayout,
  computeScrollMetrics,
  computeViewportMapping,
  computeVisibleSlice,
  estimateWrappedLines,
  minimapBlockBadge,
  minimapBlockCategory,
  scrollTopForDrag,
  scrollTopForTrackClick,
  selectRepresentativeLine,
  summarizeMinimapBlock,
} from '../../src/editor/minimapModel.ts'

test('computeScrollMetrics strips scroll-tail padding and detects short docs', () => {
  // viewport = 600, real text height = 610 (within <= 24px threshold), tail padding = 570
  const shortDoc = computeScrollMetrics(1180, 0, 570, 600, 120)
  assert.equal(shortDoc.valid, true)
  assert.equal(shortDoc.realDocHeight, 610)
  assert.equal(shortDoc.maxDocScroll, 10)
  assert.equal(shortDoc.isShortDoc, true)
  assert.equal(shortDoc.scrollTop, 10)
  assert.equal(shortDoc.scrollRatio, 1)

  const scrollableDoc = computeScrollMetrics(
    2400 + 570,
    0,
    570,
    600,
    900,
  )
  assert.equal(scrollableDoc.valid, true)
  assert.equal(scrollableDoc.realDocHeight, 2400)
  assert.equal(scrollableDoc.maxDocScroll, 1800)
  assert.equal(scrollableDoc.isShortDoc, false)
  assert.equal(scrollableDoc.scrollRatio, 0.5)
  assert.ok(MINIMAP_SHORT_DOC_SCROLL_THRESHOLD === 24)
})

test('computeScrollMetrics fails closed on invalid or non-positive measurements', () => {
  assert.equal(computeScrollMetrics(0, 0, 0, 600, 0).valid, false)
  assert.equal(computeScrollMetrics(1000, 0, 0, 0, 0).valid, false)
  assert.equal(computeScrollMetrics(Number.NaN, 0, 0, 600, 0).valid, false)
  assert.equal(computeScrollMetrics(1000, -1, 0, 600, 0).valid, false)
})

test('computeMinimapLayout adapts breakpoints, reserves scrollbar gutter, disables hover when narrow, and avoids search panel', () => {
  const wide = computeMinimapLayout(1100, 720, 0)
  assert.deepEqual(
    {
      valid: wide.valid,
      hoverEnabled: wide.hoverEnabled,
      width: wide.width,
      hotZoneWidth: wide.hotZoneWidth,
      edgeInset: wide.edgeInset,
      top: wide.top,
      bottomInset: wide.bottomInset,
      trackHeight: wide.trackHeight,
    },
    { valid: true, hoverEnabled: true, width: 92, hotZoneWidth: 28, edgeInset: 16, top: 0, bottomInset: 0, trackHeight: 720 },
  )

  const wideScrollbar = computeMinimapLayout(1100, 720, 0, 18)
  assert.equal(wideScrollbar.edgeInset, 18)

  const mid = computeMinimapLayout(640, 600, 54)
  assert.equal(mid.valid, true)
  assert.equal(mid.hoverEnabled, true)
  assert.equal(mid.width, 72)
  assert.equal(mid.hotZoneWidth, 20)
  assert.equal(mid.top, 62)
  assert.equal(mid.trackHeight, 538)

  const narrow = computeMinimapLayout(400, 500, 54, 15)
  assert.equal(narrow.valid, true)
  assert.equal(narrow.hoverEnabled, false)
  assert.equal(narrow.width, 56)
  assert.equal(narrow.edgeInset, 16)
  assert.equal(narrow.top, 62)
  assert.equal(narrow.trackHeight, 438)

  const crampedBelowSearch = computeMinimapLayout(900, 140, 180, 16)
  assert.equal(crampedBelowSearch.valid, false)
  assert.equal(crampedBelowSearch.trackHeight, 0)

  const tooNarrow = computeMinimapLayout(299, 600, 54, 16)
  assert.equal(tooNarrow.valid, false)
  assert.equal(tooNarrow.width, 0)
  assert.equal(tooNarrow.trackHeight, 0)
})

const overflowingViewport = {
  trackHeight: 600,
  mapContentHeight: 2000,
  realDocHeight: 20000,
  clientHeight: 600,
  maxDocScroll: 19400,
  scrollTop: 9700,
}

test('track clicks center the displayed document position within an overflowing minimap', () => {
  const { trackHeight, maxDocScroll } = overflowingViewport
  const mapping = computeViewportMapping(overflowingViewport)
  assert.equal(mapping.valid, true)
  assert.equal(mapping.overflowsTrack, true)
  assert.equal(mapping.displayedHeight, trackHeight)
  assert.equal(mapping.virtualHeight, 2000)
  assert.equal(mapping.scaleDocToMap, 0.1)
  assert.equal(mapping.clientHeight, 600)
  assert.equal(mapping.lensHeight, 60)
  assert.equal(mapping.windowOffset, 700)
  assert.equal(mapping.lensTop, mapping.lensTravel / 2)
  assert.equal(scrollTopForTrackClick(100, mapping, maxDocScroll), 7700)
  assert.equal(scrollTopForTrackClick(0, mapping, maxDocScroll), 6700)
  assert.equal(scrollTopForTrackClick(trackHeight, mapping, maxDocScroll), 12700)

  const atTop = computeViewportMapping({ ...overflowingViewport, scrollTop: 0 })
  const atBottom = computeViewportMapping({ ...overflowingViewport, scrollTop: maxDocScroll })
  assert.equal(scrollTopForTrackClick(0, atTop, maxDocScroll), 0)
  assert.equal(scrollTopForTrackClick(trackHeight, atBottom, maxDocScroll), maxDocScroll)
})

test('track clicks use the displayed map height for a non-overflowing document', () => {
  const maxDocScroll = 1800
  const mapping = computeViewportMapping({
    trackHeight: 600,
    mapContentHeight: 300,
    realDocHeight: 2400,
    clientHeight: 600,
    maxDocScroll,
    scrollTop: 0,
  })
  assert.equal(mapping.overflowsTrack, false)
  assert.equal(mapping.displayedHeight, 300)
  assert.equal(scrollTopForTrackClick(0, mapping, maxDocScroll), 0)
  assert.equal(scrollTopForTrackClick(150, mapping, maxDocScroll), maxDocScroll / 2)
  assert.equal(scrollTopForTrackClick(300, mapping, maxDocScroll), maxDocScroll)
})

test('lens dragging spans the full locked scroll range from different window offsets', () => {
  const maxDocScroll = 239400
  const lockedMaxDocScroll = 180000
  for (const scrollTop of [0, maxDocScroll / 2, maxDocScroll]) {
    const { lensHeight, lensTop, lensTravel } = computeViewportMapping({
      ...overflowingViewport,
      mapContentHeight: 10000,
      realDocHeight: 240000,
      maxDocScroll,
      scrollTop,
    })
    assert.equal(lensHeight, MINIMAP_MIN_LENS_HEIGHT)
    assert.equal(scrollTopForDrag(lensTop, -lensTravel, lensTravel, lockedMaxDocScroll), 0)
    assert.equal(scrollTopForDrag(lensTop, lensTravel / 2 - lensTop, lensTravel, lockedMaxDocScroll), lockedMaxDocScroll / 2)
    assert.equal(scrollTopForDrag(lensTop, lensTravel, lensTravel, lockedMaxDocScroll), lockedMaxDocScroll)
  }
})

test('computeVisibleSlice bounds draw count to viewport capacity on huge docs', () => {
  const slice = computeVisibleSlice(50000, 2.5, 500, 40000)
  assert.ok(slice.startIndex >= 15990 && slice.startIndex <= 16000)
  assert.ok(slice.endIndex - slice.startIndex <= 210)
})

test('classifyMinimapLine truncates sampling cleanly and estimateWrappedLines clamps', () => {
  const heading = classifyMinimapLine(`## ${'a'.repeat(400)}`, 'markdown')
  assert.equal(heading.kind, 'heading')
  assert.equal(heading.fill, 1)
  assert.ok(MINIMAP_MAX_LINE_SAMPLE_CHARS === 96)

  assert.equal(classifyMinimapLine('   ', 'text').kind, 'empty')
  assert.equal(classifyMinimapLine('  - [x] task item', 'markdown').kind, 'list')
  assert.equal(classifyMinimapLine('  const value = 42', 'typescript').kind, 'code')
  assert.equal(estimateWrappedLines(160, 80), 2)
  assert.equal(estimateWrappedLines(10000, 60), 24)
})

test('charVisualCols and minimapBlockCategory/Badge distinguish block types cleanly', () => {
  assert.equal(charVisualCols('中'.codePointAt(0)), 2)
  assert.equal(charVisualCols('A'.codePointAt(0)), 1)
  assert.equal(charVisualCols(9, 4), 4)

  assert.equal(minimapBlockCategory('markdown'), 'prose')
  assert.equal(minimapBlockCategory('typescript'), 'code')
  assert.equal(minimapBlockCategory('json'), 'data')
  assert.equal(minimapBlockCategory('math'), 'math')

  assert.equal(minimapBlockBadge('markdown', false, false), '')
  assert.equal(minimapBlockBadge('markdown', true, false), '折叠')
  assert.equal(minimapBlockBadge('markdown', false, true), '预览')
  assert.equal(minimapBlockBadge('javascript', false, false), 'JS')
  assert.equal(minimapBlockBadge('typescript', false, false), 'TS')
  assert.equal(minimapBlockBadge('json', false, false), 'JSON')
})

test('analyzeMinimapLine preserves CJK widths, prose gaps, markdown landmarks, and code roles', () => {
  const h1 = analyzeMinimapLine('# P0 架构评审：部署与回滚', 'markdown')
  assert.equal(h1.kind, 'heading')
  assert.equal(h1.headingLevel, 1)
  assert.equal(h1.priority, 0)
  assert.ok(h1.runs.some(run => run.role === 'priority-p0'))
  assert.ok(h1.runs.some(run => run.role === 'heading'))
  assert.ok(h1.visualCols > '# P0 架构评审：部署与回滚'.length)

  const openTask = analyzeMinimapLine('  - [ ] 待确认事项 @helper https://example.com', 'markdown')
  assert.equal(openTask.kind, 'task-open')
  assert.ok(openTask.runs.some(run => run.role === 'mention'))
  assert.ok(openTask.runs.some(run => run.role === 'link'))

  const doneTask = analyzeMinimapLine('- [x] 已归档条目', 'markdown')
  assert.equal(doneTask.kind, 'task-done')

  const quote = analyzeMinimapLine('> 关键结论与说明', 'markdown')
  assert.equal(quote.kind, 'quote')
  assert.equal(quote.runs[0]?.role, 'quote')

  const table = analyzeMinimapLine('| 模块 | 状态 | 备注 |', 'markdown')
  assert.equal(table.kind, 'table')
  assert.equal(table.runs.length, 3)

  const image = analyzeMinimapLine('![Diagram](/synthetic/diagram.png)', 'markdown')
  assert.equal(image.kind, 'image')

  const jsonLine = analyzeMinimapLine('  "timeoutMs": 260 // keep', 'json')
  assert.equal(jsonLine.kind, 'code')
  assert.ok(jsonLine.runs.some(run => run.role === 'key'))
  assert.ok(jsonLine.runs.some(run => run.role === 'number'))
  assert.ok(jsonLine.runs.some(run => run.role === 'comment'))

  const tsLine = analyzeMinimapLine('export const count = "ok"', 'typescript')
  assert.equal(tsLine.kind, 'code')
  assert.ok(tsLine.runs.some(run => run.role === 'keyword'))
  assert.ok(tsLine.runs.some(run => run.role === 'string'))
})

test('summarizeMinimapBlock and selectRepresentativeLine retain block identity across dense buckets', () => {
  const jsonSummary = summarizeMinimapBlock(['{', '  "mode": "local",', '  "enabled": true', '}'], 'json', 14, false, false)
  assert.equal(jsonSummary.badge, 'JSON')
  assert.match(jsonSummary.title, /"mode": "local"/)
  assert.equal(jsonSummary.meta, 'JSON · 14 行')

  const foldedSummary = summarizeMinimapBlock(['### 折叠章节标题', '正文行'], 'markdown', 24, true, false)
  assert.equal(foldedSummary.badge, '折叠')
  assert.equal(foldedSummary.title, '折叠章节标题')
  assert.match(foldedSummary.meta, /已折叠 · 24 行/)

  const rep = selectRepresentativeLine(
    ['plain filler line', '## Important Section', '![Asset](/a.png)', 'another line'],
    'markdown',
    false,
  )
  assert.equal(rep.offset, 2)
  assert.equal(rep.rich.kind, 'image')

  const fenceTrack = selectRepresentativeLine(['```ts', 'const x = 1', '```'], 'markdown', false)
  assert.equal(fenceTrack.inFenceAfter, false)
})
