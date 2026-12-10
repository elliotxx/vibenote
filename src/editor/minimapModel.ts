export const MINIMAP_HOVER_OPEN_DELAY = 110
export const MINIMAP_HOVER_CLOSE_DELAY = 260
export const MINIMAP_SHORT_DOC_SCROLL_THRESHOLD = 24
export const MINIMAP_MIN_LENS_HEIGHT = 28
export const MINIMAP_MAX_LINE_SAMPLE_CHARS = 96
export const MINIMAP_DEFAULT_ROW_PITCH = 2.5
export const MINIMAP_MIN_TRACK_HEIGHT = 72
export const MINIMAP_PANEL_PADDING_Y = 0
export const MINIMAP_SCROLLBAR_GUTTER = 16

export type MinimapLayout = {
  valid: boolean
  hoverEnabled: boolean
  width: number
  hotZoneWidth: number
  edgeInset: number
  top: number
  bottomInset: number
  trackHeight: number
}

export type MinimapScrollMetrics = {
  valid: boolean
  realDocHeight: number
  maxDocScroll: number
  scrollTop: number
  scrollRatio: number
  isShortDoc: boolean
}

export type MinimapViewportMapping = {
  valid: boolean
  overflowsTrack: boolean
  displayedHeight: number
  virtualHeight: number
  scaleDocToMap: number
  clientHeight: number
  windowOffset: number
  lensTop: number
  lensHeight: number
  lensTravel: number
  scrollRatio: number
}

export type MinimapVisibleSlice = {
  startIndex: number
  endIndex: number
}

export type MinimapLineKind = 'empty' | 'heading' | 'delimiter' | 'code' | 'list' | 'text'

export type MinimapLineSample = {
  kind: MinimapLineKind
  indent: number
  fill: number
  emphasis: number
}

export type MinimapBlockCategory = 'prose' | 'code' | 'data' | 'math'

export type MinimapTokenRole =
  | 'text'
  | 'heading'
  | 'delimiter'
  | 'fence'
  | 'quote'
  | 'list'
  | 'checkbox'
  | 'mention'
  | 'link'
  | 'keyword'
  | 'key'
  | 'string'
  | 'number'
  | 'comment'
  | 'priority-p0'
  | 'priority-p1'
  | 'priority-p2'
  | 'priority-p3'

export type MinimapTokenRun = {
  startCol: number
  endCol: number
  role: MinimapTokenRole
}

export type MinimapRichLineKind =
  | 'empty'
  | 'heading'
  | 'delimiter'
  | 'fence'
  | 'quote'
  | 'table'
  | 'image'
  | 'task-open'
  | 'task-done'
  | 'list'
  | 'code'
  | 'text'

export type MinimapRichLine = {
  kind: MinimapRichLineKind
  headingLevel: 0 | 1 | 2 | 3 | 4 | 5 | 6
  priority: 0 | 1 | 2 | 3 | null
  indentCols: number
  visualCols: number
  runs: MinimapTokenRun[]
}

export type MinimapBlockSummary = {
  title: string
  meta: string
  badge: string
}

const IMAGE_LINE_RE = /^\s*!\[[^\]]*\]\((?:<[^>]+>|[^)]+)\)/
const FENCE_LINE_RE = /^\s*(?:```|~~~)/
const PRIORITY_TOKEN_RE = /(?<![\p{L}\p{N}_])P([0-3])(?![\p{L}\p{N}_])/gu
const MENTION_TOKEN_RE = /(?<![\p{L}\p{N}_@./+\\-])@[\p{L}\p{N}_](?:[\p{L}\p{N}_-]{0,30}[\p{L}\p{N}_])?(?![\p{L}\p{N}_-])/gu
const LINK_TOKEN_RE = /\[[^\]]+\]\([^)]+\)|https?:\/\/\S+/g
const CODE_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'switch',
  'case', 'break', 'continue', 'import', 'export', 'from', 'default', 'async', 'await',
  'type', 'interface', 'class', 'extends', 'new', 'try', 'catch', 'finally', 'throw',
  'def', 'elif', 'pass', 'with', 'as', 'in', 'not', 'and', 'or', 'lambda', 'yield',
  'select', 'where', 'join', 'on', 'group', 'order', 'by', 'limit', 'insert', 'update',
  'delete', 'create', 'table', 'true', 'false', 'null', 'undefined', 'none', 'self',
])

export function isMarkdownFenceLine(rawText: string): boolean {
  return FENCE_LINE_RE.test(rawText)
}

export function minimapBlockCategory(language: string): MinimapBlockCategory {
  if (language === 'json' || language === 'yaml' || language === 'sql') return 'data'
  if (language === 'math') return 'math'
  if (language === 'markdown' || language === 'text') return 'prose'
  return 'code'
}

export function minimapBlockBadge(language: string, folded = false, preview = false): string {
  if (folded) return '折叠'
  if (preview) return '预览'
  switch (language) {
    case 'javascript':
      return 'JS'
    case 'typescript':
      return 'TS'
    case 'python':
      return 'PY'
    case 'json':
      return 'JSON'
    case 'sql':
      return 'SQL'
    case 'shell':
      return 'SH'
    case 'yaml':
      return 'YAML'
    case 'html':
      return 'HTML'
    case 'css':
      return 'CSS'
    case 'math':
      return 'MATH'
    case 'markdown':
    case 'text':
      return ''
    default:
      return language ? language.slice(0, 4).toUpperCase() : ''
  }
}

function blockLanguageName(language: string): string {
  if (language === 'markdown') return 'Markdown'
  if (language === 'text') return 'Text'
  if (language === 'javascript') return 'JavaScript'
  if (language === 'typescript') return 'TypeScript'
  return minimapBlockBadge(language) || language.toUpperCase()
}

export function charVisualCols(codePoint: number, tabSize = 2): number {
  if (codePoint === 9) return clamp(tabSize, 1, 8)
  if (
    codePoint >= 0x1100
    && (
      codePoint <= 0x115f
      || codePoint === 0x2329
      || codePoint === 0x232a
      || (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f)
      || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
      || (codePoint >= 0xf900 && codePoint <= 0xfaff)
      || (codePoint >= 0xfe10 && codePoint <= 0xfe19)
      || (codePoint >= 0xfe30 && codePoint <= 0xfe6f)
      || (codePoint >= 0xff00 && codePoint <= 0xff60)
      || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
      || codePoint >= 0x1f300
    )
  ) {
    return 2
  }
  return 1
}

function computeVisualColsAndMap(
  text: string,
  tabSize: number,
  maxCols: number,
): { colAtChar: number[]; totalCols: number; clippedLength: number } {
  const colAtChar = new Array<number>(text.length + 1)
  let col = 0
  let index = 0
  while (index < text.length) {
    colAtChar[index] = col
    const cp = text.codePointAt(index) ?? 32
    const charLen = cp > 0xffff ? 2 : 1
    const width = charVisualCols(cp, tabSize)
    if (col + width > maxCols) {
      break
    }
    col += width
    if (charLen === 2 && index + 1 < text.length) {
      colAtChar[index + 1] = col
    }
    index += charLen
  }
  colAtChar[index] = col
  for (let rest = index + 1; rest <= text.length; rest += 1) {
    colAtChar[rest] = col
  }
  return { colAtChar, totalCols: col, clippedLength: index }
}

function pushProseRuns(
  slice: string,
  colAtChar: number[],
  sliceOffset: number,
  baseRole: MinimapTokenRole,
  runs: MinimapTokenRun[],
) {
  const spans: Array<{ from: number; to: number; role: MinimapTokenRole }> = []
  PRIORITY_TOKEN_RE.lastIndex = 0
  for (const match of slice.matchAll(PRIORITY_TOKEN_RE)) {
    const idx = match.index ?? 0
    const level = match[1] as '0' | '1' | '2' | '3'
    spans.push({ from: idx, to: idx + match[0].length, role: `priority-p${level}` })
  }
  MENTION_TOKEN_RE.lastIndex = 0
  for (const match of slice.matchAll(MENTION_TOKEN_RE)) {
    const idx = match.index ?? 0
    spans.push({ from: idx, to: idx + match[0].length, role: 'mention' })
  }
  LINK_TOKEN_RE.lastIndex = 0
  for (const match of slice.matchAll(LINK_TOKEN_RE)) {
    const idx = match.index ?? 0
    spans.push({ from: idx, to: idx + match[0].length, role: 'link' })
  }
  spans.sort((a, b) => a.from - b.from || b.to - a.to)

  const roleAt = (charIdx: number): MinimapTokenRole => {
    for (let i = 0; i < spans.length; i += 1) {
      if (charIdx >= spans[i].from && charIdx < spans[i].to) return spans[i].role
    }
    return baseRole
  }

  let runStart = -1
  let runRole: MinimapTokenRole = baseRole
  let cjkBurstCols = 0

  const flush = (endChar: number) => {
    if (runStart < 0) return
    const startCol = colAtChar[sliceOffset + runStart]
    const endCol = colAtChar[sliceOffset + endChar]
    if (endCol > startCol) {
      runs.push({ startCol, endCol, role: runRole })
    }
    runStart = -1
    cjkBurstCols = 0
  }

  for (let i = 0; i < slice.length; i += 1) {
    const ch = slice[i]
    const isWhitespace = ch === ' ' || ch === '\t'
    const isClauseBreak = '，。；：、！？（）「」,.!?;:|'.includes(ch)
    if (isWhitespace || isClauseBreak) {
      flush(i)
      continue
    }
    const role = roleAt(i)
    const cp = slice.codePointAt(i) ?? 32
    const charCols = charVisualCols(cp, 2)
    if (runStart >= 0 && role !== runRole) {
      flush(i)
    }
    if (runStart < 0) {
      runStart = i
      runRole = role
      cjkBurstCols = charCols === 2 ? 2 : 0
    } else if (role === baseRole && charCols === 2) {
      cjkBurstCols += 2
      if (cjkBurstCols >= 18) {
        flush(i + (cp > 0xffff ? 2 : 1))
      }
    }
    if (cp > 0xffff) i += 1
  }
  flush(slice.length)
}

function classifyCodeCluster(token: string, language: string, isTrailingComment: boolean): MinimapTokenRole {
  if (isTrailingComment) return 'comment'
  const lower = token.toLowerCase()
  if ((language === 'json' || language === 'yaml') && /^"[^"]+"\s*:$/.test(token)) return 'key'
  if (/^["'`]/.test(token)) return 'string'
  if (/^\d+(?:\.\d+)?%?$/.test(token)) return 'number'
  const bare = lower.replace(/^[({[]+|[)}\],;:.]+$/g, '')
  if (CODE_KEYWORDS.has(bare)) return 'keyword'
  return 'text'
}

function pushCodeRuns(
  slice: string,
  colAtChar: number[],
  sliceOffset: number,
  language: string,
  runs: MinimapTokenRun[],
) {
  const trimmed = slice.trimStart()
  const isFullComment =
    trimmed.startsWith('//')
    || trimmed.startsWith('/*')
    || (trimmed.startsWith('--') && language === 'sql')
    || (trimmed.startsWith('#') && ['python', 'shell', 'yaml', 'code'].includes(language))

  const inlineCommentIdx = !isFullComment
    ? (language === 'sql' ? slice.indexOf('--') : language === 'python' || language === 'shell' || language === 'yaml' ? slice.indexOf('#') : slice.indexOf('//'))
    : -1

  // Highlight YAML keys like `name: value` cleanly
  const yamlKeyMatch = language === 'yaml' && !isFullComment
    ? /^([A-Za-z0-9_.-]+)(\s*:)(.*)$/.exec(slice)
    : null
  if (yamlKeyMatch) {
    const keyEnd = yamlKeyMatch[1].length + yamlKeyMatch[2].length
    const startCol = colAtChar[sliceOffset]
    const endCol = colAtChar[sliceOffset + keyEnd]
    if (endCol > startCol) {
      runs.push({ startCol, endCol, role: 'key' })
    }
    if (yamlKeyMatch[3]) {
      pushCodeRuns(yamlKeyMatch[3], colAtChar, sliceOffset + keyEnd, 'text', runs)
    }
    return
  }

  // Highlight JSON keys like `"model": "gpt"` cleanly
  const jsonKeyMatch = (language === 'json' || slice.trimStart().startsWith('"')) && !isFullComment
    ? /^(\s*"[^"]+"\s*:)(.*)$/.exec(slice)
    : null
  if (jsonKeyMatch) {
    const keyText = jsonKeyMatch[1]
    const leadingLen = keyText.length - keyText.trimStart().length
    const startCol = colAtChar[sliceOffset + leadingLen]
    const endCol = colAtChar[sliceOffset + keyText.length]
    if (endCol > startCol) {
      runs.push({ startCol, endCol, role: 'key' })
    }
    if (jsonKeyMatch[2]) {
      pushCodeRuns(jsonKeyMatch[2], colAtChar, sliceOffset + keyText.length, language, runs)
    }
    return
  }

  let cursor = 0
  while (cursor < slice.length) {
    while (cursor < slice.length && (slice[cursor] === ' ' || slice[cursor] === '\t')) {
      cursor += 1
    }
    if (cursor >= slice.length) break
    const start = cursor
    const quoteChar = slice[cursor]
    if (quoteChar === '"' || quoteChar === '\'' || quoteChar === '`') {
      cursor += 1
      while (cursor < slice.length && slice[cursor] !== quoteChar) {
        if (slice[cursor] === '\\' && cursor + 1 < slice.length) cursor += 1
        cursor += 1
      }
      if (cursor < slice.length) cursor += 1
    } else {
      while (cursor < slice.length && slice[cursor] !== ' ' && slice[cursor] !== '\t') {
        cursor += 1
      }
    }
    const token = slice.slice(start, cursor)
    const startCol = colAtChar[sliceOffset + start]
    const endCol = colAtChar[sliceOffset + cursor]
    if (endCol > startCol) {
      const inComment = isFullComment || (inlineCommentIdx >= 0 && start >= inlineCommentIdx)
      runs.push({
        startCol,
        endCol,
        role: classifyCodeCluster(token, language, inComment),
      })
    }
  }
}

export function analyzeMinimapLine(
  rawText: string,
  language: string,
  options: { inFence?: boolean; tabSize?: number; maxCols?: number } = {},
): MinimapRichLine {
  const tabSize = clamp(options.tabSize ?? 2, 1, 8)
  const maxCols = clamp(options.maxCols ?? 240, 48, 320)
  const bounded = rawText.slice(0, 260)
  const { colAtChar, totalCols, clippedLength } = computeVisualColsAndMap(bounded, tabSize, maxCols)
  const sample = bounded.slice(0, clippedLength)
  const trimmedStartLen = sample.length - sample.trimStart().length
  const indentCols = colAtChar[trimmedStartLen]
  const trimmed = sample.trim()

  if (!trimmed) {
    return {
      kind: 'empty',
      headingLevel: 0,
      priority: null,
      indentCols: 0,
      visualCols: 0,
      runs: [],
    }
  }

  const isProseLang = language === 'markdown' || language === 'text'
  const inFence = Boolean(options.inFence)

  if (language === 'markdown' && FENCE_LINE_RE.test(sample)) {
    const trimmedLen = trimmedStartLen + trimmed.length
    return {
      kind: 'fence',
      headingLevel: 0,
      priority: null,
      indentCols,
      visualCols: Math.max(indentCols + 6, totalCols),
      runs: [{ startCol: indentCols, endCol: Math.max(indentCols + 4, colAtChar[trimmedLen]), role: 'fence' }],
    }
  }

  let priority: 0 | 1 | 2 | 3 | null = null
  if (isProseLang && !inFence) {
    PRIORITY_TOKEN_RE.lastIndex = 0
    for (const match of sample.matchAll(PRIORITY_TOKEN_RE)) {
      const value = Number(match[1]) as 0 | 1 | 2 | 3
      if (priority === null || value < priority) priority = value
    }
  }

  if (isProseLang && !inFence && IMAGE_LINE_RE.test(sample)) {
    return {
      kind: 'image',
      headingLevel: 0,
      priority,
      indentCols,
      visualCols: Math.max(24, totalCols),
      runs: [],
    }
  }

  if (
    !inFence
    && (
      /^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)
      || (isProseLang && /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*$/.test(trimmed))
    )
  ) {
    const endCol = colAtChar[trimmedStartLen + trimmed.length]
    return {
      kind: 'delimiter',
      headingLevel: 0,
      priority: null,
      indentCols,
      visualCols: Math.max(indentCols + 8, totalCols),
      runs: [{ startCol: indentCols, endCol: Math.max(indentCols + 8, endCol), role: 'delimiter' }],
    }
  }

  const runs: MinimapTokenRun[] = []

  if (isProseLang && !inFence) {
    if (language === 'markdown') {
      const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed)
      if (headingMatch) {
        const level = clamp(headingMatch[1].length, 1, 6) as 1 | 2 | 3 | 4 | 5 | 6
        const bodyOffset = trimmedStartLen + headingMatch[1].length + (trimmed.length - headingMatch[1].length - headingMatch[2].length)
        pushProseRuns(headingMatch[2], colAtChar, bodyOffset, 'heading', runs)
        return {
          kind: 'heading',
          headingLevel: level,
          priority,
          indentCols,
          visualCols: totalCols,
          runs,
        }
      }

      const taskMatch = /^[-*+]\s+\[([ xX])\]\s*(.*)$/.exec(trimmed)
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x'
        const bodyOffset = trimmedStartLen + (trimmed.length - taskMatch[2].length)
        pushProseRuns(taskMatch[2], colAtChar, bodyOffset, 'text', runs)
        return {
          kind: checked ? 'task-done' : 'task-open',
          headingLevel: 0,
          priority,
          indentCols,
          visualCols: totalCols,
          runs,
        }
      }

      const quoteMatch = /^>\s*(.*)$/.exec(trimmed)
      if (quoteMatch) {
        const bodyOffset = trimmedStartLen + (trimmed.length - quoteMatch[1].length)
        pushProseRuns(quoteMatch[1], colAtChar, bodyOffset, 'quote', runs)
        return {
          kind: 'quote',
          headingLevel: 0,
          priority,
          indentCols,
          visualCols: totalCols,
          runs,
        }
      }

      const listMatch = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(trimmed)
      if (listMatch) {
        const bodyOffset = trimmedStartLen + (trimmed.length - listMatch[1].length)
        pushProseRuns(listMatch[1], colAtChar, bodyOffset, 'text', runs)
        return {
          kind: 'list',
          headingLevel: 0,
          priority,
          indentCols,
          visualCols: totalCols,
          runs,
        }
      }

      if (trimmed.startsWith('|') && trimmed.endsWith('|') && (trimmed.match(/\|/g)?.length ?? 0) >= 2) {
        let cellOffset = trimmedStartLen
        const rawCells = trimmed.split('|')
        for (let i = 0; i < rawCells.length; i += 1) {
          const cell = rawCells[i]
          if (cell.trim()) {
            pushProseRuns(cell, colAtChar, cellOffset, 'text', runs)
          }
          cellOffset += cell.length + 1
        }
        return {
          kind: 'table',
          headingLevel: 0,
          priority,
          indentCols,
          visualCols: totalCols,
          runs,
        }
      }
    }

    pushProseRuns(trimmed, colAtChar, trimmedStartLen, 'text', runs)
    return {
      kind: 'text',
      headingLevel: 0,
      priority,
      indentCols,
      visualCols: totalCols,
      runs,
    }
  }

  pushCodeRuns(trimmed, colAtChar, trimmedStartLen, inFence ? 'code' : language, runs)
  return {
    kind: 'code',
    headingLevel: 0,
    priority: null,
    indentCols,
    visualCols: totalCols,
    runs,
  }
}

export function summarizeMinimapBlock(
  lines: string[],
  language: string,
  lineCount: number,
  folded: boolean,
  preview: boolean,
): MinimapBlockSummary {
  const badge = minimapBlockBadge(language, folded, preview)
  const langLabel = blockLanguageName(language)

  let candidate = ''
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    if (FENCE_LINE_RE.test(trimmed)) continue
    if ((trimmed === '{' || trimmed === '[') && i + 1 < lines.length && lines.slice(i + 1).some(l => l.trim())) {
      continue
    }
    candidate = trimmed
    break
  }

  const cleaned = candidate
    .replace(/^#{1,6}\s+/u, '')
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s*)?/u, '')
    .replace(/^>\s*/u, '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/gu, (_, alt: string) => alt.trim() || '图片')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/[*_~`]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()

  const fallback = `空白 ${langLabel} 块`
  const baseTitle = cleaned || fallback
  const title = baseTitle.length > 28 ? `${baseTitle.slice(0, 27)}…` : baseTitle

  let meta = `${langLabel} · ${lineCount} 行`
  if (folded) meta = `已折叠 · ${lineCount} 行 · ${langLabel}`
  else if (preview) meta = `预览 · ${lineCount} 行`

  return { title, meta, badge }
}

function lineSalience(rich: MinimapRichLine): number {
  switch (rich.kind) {
    case 'image':
      return 100
    case 'heading':
      return 92 - rich.headingLevel * 2
    case 'task-open':
    case 'task-done':
      return rich.priority !== null ? 84 - rich.priority * 3 : 66
    case 'quote':
    case 'table':
    case 'fence':
    case 'delimiter':
      return rich.priority !== null ? 82 - rich.priority * 3 : 56
    case 'list':
      return rich.priority !== null ? 80 - rich.priority * 3 : 44
    case 'code':
    case 'text':
      if (rich.priority !== null) return 82 - rich.priority * 3
      return 20 + Math.min(18, Math.floor(rich.visualCols / 6))
    default:
      return 0
  }
}

export function selectRepresentativeLine(
  lines: string[],
  language: string,
  initialInFence = false,
): { text: string; offset: number; rich: MinimapRichLine; inFenceAfter: boolean; fenceAtSelected: boolean } {
  let inFence = initialInFence
  let bestIndex = 0
  let bestInFence = initialInFence
  let bestRich = analyzeMinimapLine(lines[0] ?? '', language, { inFence })
  let bestScore = -1

  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i]
    const toggledFence = language === 'markdown' && FENCE_LINE_RE.test(text)
    const rich = analyzeMinimapLine(text, language, { inFence })
    const score = lineSalience(rich)
    if (score > bestScore) {
      bestScore = score
      bestIndex = i
      bestRich = rich
      bestInFence = inFence
    }
    if (toggledFence) {
      inFence = !inFence
    }
  }

  return {
    text: lines[bestIndex] ?? '',
    offset: bestIndex,
    rich: bestRich,
    inFenceAfter: inFence,
    fenceAtSelected: bestInFence,
  }
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

export function computeMinimapLayout(
  hostWidth: number,
  hostHeight: number,
  searchBottomInset = 0,
  scrollbarWidth = 0,
): MinimapLayout {
  if (!Number.isFinite(hostWidth) || !Number.isFinite(hostHeight) || hostWidth <= 0 || hostHeight <= 0) {
    return {
      valid: false,
      hoverEnabled: false,
      width: 0,
      hotZoneWidth: 0,
      edgeInset: 0,
      top: 12,
      bottomInset: 0,
      trackHeight: 0,
    }
  }

  let width = 56
  let hotZoneWidth = 0
  const measuredScrollbar = Number.isFinite(scrollbarWidth) && scrollbarWidth > 0
    ? Math.ceil(scrollbarWidth)
    : 0
  const edgeInset = Math.max(MINIMAP_SCROLLBAR_GUTTER, measuredScrollbar)
  const bottomInset = 0
  let hoverEnabled = false

  if (hostWidth >= 760) {
    width = 92
    hotZoneWidth = 28
    hoverEnabled = true
  } else if (hostWidth >= 560) {
    width = 72
    hotZoneWidth = 20
    hoverEnabled = true
  } else if (hostWidth >= 440) {
    width = 60
    hotZoneWidth = 14
    hoverEnabled = true
  } else if (hostWidth < 300) {
    return {
      valid: false,
      hoverEnabled: false,
      width: 0,
      hotZoneWidth: 0,
      edgeInset: 0,
      top: 0,
      bottomInset: 0,
      trackHeight: 0,
    }
  }

  const safeSearchInset = Number.isFinite(searchBottomInset) && searchBottomInset > 0
    ? searchBottomInset
    : 0
  const top = safeSearchInset > 0 ? Math.ceil(safeSearchInset + 8) : 0
  const trackHeight = Math.floor(hostHeight - top - bottomInset - MINIMAP_PANEL_PADDING_Y * 2)

  if (trackHeight < MINIMAP_MIN_TRACK_HEIGHT) {
    return {
      valid: false,
      hoverEnabled: false,
      width,
      hotZoneWidth,
      edgeInset,
      top,
      bottomInset,
      trackHeight: 0,
    }
  }

  return {
    valid: true,
    hoverEnabled,
    width,
    hotZoneWidth,
    edgeInset,
    top,
    bottomInset,
    trackHeight,
  }
}

export function computeScrollMetrics(
  contentHeight: number,
  paddingTop: number,
  paddingBottom: number,
  clientHeight: number,
  scrollTop: number,
): MinimapScrollMetrics {
  if (
    !Number.isFinite(contentHeight)
    || !Number.isFinite(paddingTop)
    || !Number.isFinite(paddingBottom)
    || !Number.isFinite(clientHeight)
    || !Number.isFinite(scrollTop)
    || contentHeight <= 0
    || clientHeight <= 0
    || paddingTop < 0
    || paddingBottom < 0
  ) {
    return {
      valid: false,
      realDocHeight: 0,
      maxDocScroll: 0,
      scrollTop: 0,
      scrollRatio: 0,
      isShortDoc: true,
    }
  }

  const realDocHeight = Math.max(1, contentHeight - paddingTop - paddingBottom)
  const maxDocScroll = Math.max(0, realDocHeight - clientHeight)
  const clampedScrollTop = clamp(scrollTop, 0, maxDocScroll)
  const scrollRatio = maxDocScroll > 0 ? clampedScrollTop / maxDocScroll : 0

  return {
    valid: true,
    realDocHeight,
    maxDocScroll,
    scrollTop: clampedScrollTop,
    scrollRatio,
    isShortDoc: maxDocScroll <= MINIMAP_SHORT_DOC_SCROLL_THRESHOLD,
  }
}

export function computeViewportMapping(params: {
  trackHeight: number
  mapContentHeight: number
  realDocHeight: number
  clientHeight: number
  maxDocScroll: number
  scrollTop: number
}): MinimapViewportMapping {
  const {
    trackHeight,
    mapContentHeight,
    realDocHeight,
    clientHeight,
    maxDocScroll,
    scrollTop,
  } = params

  if (
    !Number.isFinite(trackHeight)
    || !Number.isFinite(mapContentHeight)
    || !Number.isFinite(realDocHeight)
    || !Number.isFinite(clientHeight)
    || !Number.isFinite(maxDocScroll)
    || !Number.isFinite(scrollTop)
    || trackHeight <= 0
    || realDocHeight <= 0
    || clientHeight <= 0
  ) {
    return {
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
    }
  }

  const safeContentHeight = Math.max(MINIMAP_MIN_LENS_HEIGHT, mapContentHeight)
  const overflowsTrack = safeContentHeight > trackHeight

  if (maxDocScroll <= 0) {
    const displayedHeight = Math.min(trackHeight, safeContentHeight)
    return {
      valid: true,
      overflowsTrack: false,
      displayedHeight,
      virtualHeight: displayedHeight,
      scaleDocToMap: displayedHeight / realDocHeight,
      clientHeight,
      windowOffset: 0,
      lensTop: 0,
      lensHeight: displayedHeight,
      lensTravel: 0,
      scrollRatio: 0,
    }
  }

  const ratio = clamp(scrollTop / maxDocScroll, 0, 1)
  const displayedHeight = overflowsTrack ? trackHeight : Math.min(trackHeight, safeContentHeight)
  const virtualHeight = overflowsTrack ? safeContentHeight : displayedHeight
  const rawLensHeight = (clientHeight / realDocHeight) * virtualHeight
  const minLens = Math.min(displayedHeight, MINIMAP_MIN_LENS_HEIGHT)
  const lensHeight = clamp(rawLensHeight, minLens, displayedHeight)
  const lensTravel = Math.max(0, displayedHeight - lensHeight)
  const windowOffset = overflowsTrack ? ratio * Math.max(0, safeContentHeight - trackHeight) : 0
  const lensTop = ratio * lensTravel

  return {
    valid: true,
    overflowsTrack,
    displayedHeight,
    virtualHeight,
    scaleDocToMap: virtualHeight / realDocHeight,
    clientHeight,
    windowOffset,
    lensTop,
    lensHeight,
    lensTravel,
    scrollRatio: ratio,
  }
}

export function scrollTopForTrackClick(
  trackY: number,
  mapping: MinimapViewportMapping,
  maxDocScroll: number,
): number {
  if (!mapping.valid || mapping.lensTravel <= 0 || maxDocScroll <= 0 || !Number.isFinite(trackY)) {
    return 0
  }
  if (mapping.scaleDocToMap > 0 && mapping.clientHeight > 0) {
    const clampedTrackY = clamp(trackY, 0, mapping.displayedHeight)
    const mapY = mapping.windowOffset + clampedTrackY
    const docY = mapY / mapping.scaleDocToMap
    return clamp(docY - mapping.clientHeight / 2, 0, maxDocScroll)
  }
  const targetLensTop = clamp(trackY - mapping.lensHeight / 2, 0, mapping.lensTravel)
  return (targetLensTop / mapping.lensTravel) * maxDocScroll
}

export function scrollTopForDrag(
  dragStartLensTop: number,
  deltaY: number,
  lensTravel: number,
  lockedMaxDocScroll: number,
): number {
  if (
    !Number.isFinite(dragStartLensTop)
    || !Number.isFinite(deltaY)
    || !Number.isFinite(lensTravel)
    || !Number.isFinite(lockedMaxDocScroll)
    || lensTravel <= 0
    || lockedMaxDocScroll <= 0
  ) {
    return 0
  }
  const targetLensTop = clamp(dragStartLensTop + deltaY, 0, lensTravel)
  return (targetLensTop / lensTravel) * lockedMaxDocScroll
}

export function computeVisibleSlice(
  totalUnits: number,
  unitPitch: number,
  trackHeight: number,
  windowOffset: number,
): MinimapVisibleSlice {
  if (totalUnits <= 0 || unitPitch <= 0 || trackHeight <= 0) {
    return { startIndex: 0, endIndex: 0 }
  }
  const safeOffset = Math.max(0, windowOffset)
  const startIndex = clamp(Math.floor(safeOffset / unitPitch) - 2, 0, totalUnits)
  const visibleCount = Math.ceil(trackHeight / unitPitch) + 4
  const endIndex = clamp(startIndex + visibleCount, startIndex, totalUnits)
  return { startIndex, endIndex }
}

export function estimateWrappedLines(charLength: number, charsPerLine: number): number {
  if (!Number.isFinite(charLength) || charLength <= 0) return 1
  if (!Number.isFinite(charsPerLine) || charsPerLine <= 8) return 1
  return clamp(Math.ceil(charLength / charsPerLine), 1, 24)
}

export function classifyMinimapLine(rawText: string, language: string): MinimapLineSample {
  const sample = rawText.slice(0, MINIMAP_MAX_LINE_SAMPLE_CHARS)
  const trimmed = sample.trim()
  if (!trimmed) {
    return { kind: 'empty', indent: 0, fill: 0, emphasis: 0 }
  }

  let leadingSpaces = 0
  for (let index = 0; index < sample.length; index += 1) {
    const ch = sample[index]
    if (ch === ' ') leadingSpaces += 1
    else if (ch === '\t') leadingSpaces += 2
    else break
  }

  const indent = clamp(leadingSpaces / MINIMAP_MAX_LINE_SAMPLE_CHARS, 0, 0.35)
  const fill = clamp(trimmed.length / MINIMAP_MAX_LINE_SAMPLE_CHARS, 0.14, 1 - indent)

  if (language === 'markdown' && /^#{1,6}\s/.test(trimmed)) {
    return { kind: 'heading', indent, fill: Math.max(0.32, fill), emphasis: 1 }
  }
  if (/^(?:-{3,}|\*{3,}|_{3,}|```.*)$/.test(trimmed)) {
    return { kind: 'delimiter', indent, fill: Math.max(0.28, fill), emphasis: 0.7 }
  }
  if (/^(?:[-*+]|\d+[.)]|\[[ xX]\])\s/.test(trimmed)) {
    return { kind: 'list', indent, fill, emphasis: 0.55 }
  }
  const isCodeLanguage = language !== 'markdown' && language !== 'text'
  return {
    kind: isCodeLanguage ? 'code' : 'text',
    indent,
    fill,
    emphasis: isCodeLanguage ? 0.5 : 0.4,
  }
}
