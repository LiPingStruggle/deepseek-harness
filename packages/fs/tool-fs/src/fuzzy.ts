/**
 * 8-strategy fuzzy match for the `edit` tool.
 *
 * When the literal `oldString` does not appear in the file (the provider's
 * `editText` rejects it), this module tries seven progressively more lenient
 * matching strategies to locate the intended text. The first strategy that
 * finds exactly one match wins; `replace_all` accepts any non-zero count.
 *
 * Each strategy returns candidate strings that, when found in the content,
 * represent the "real" text the model meant. The caller then re-invokes
 * `ctx.fs.editText` with the matched string — so the mutation still goes
 * through the provider's atomic edit, sandbox, approval, and observation
 * pipeline; fuzzy matching only widens the search, never bypasses safety.
 *
 * @module @deepseek-ai/dsh-tool-fs/src/fuzzy
 */

/** Which strategy found the match. */
export type FuzzyStrategy =
  | 'line_trimmed'
  | 'whitespace_normalized'
  | 'indentation_flexible'
  | 'escape_normalized'
  | 'trimmed_boundary'
  | 'block_anchor'
  | 'context_aware'
  | 'context_expanded'

/** Result of a fuzzy match attempt. */
export interface FuzzyMatchResult {
  /** Whether a unique (or any, for replace_all) match was found. */
  matched: boolean
  /** The actual text found in the file (the "real" old_string). */
  actualOldString: string
  /** Which strategy succeeded. */
  strategy: FuzzyStrategy
  /**
   * When `matched` is false, a model-facing hint listing the closest lines
   * in the file with their similarity scores, so the model can correct and
   * retry.
   */
  suggestion: string | null
}

// ── Levenshtein (character-level) ──────────────────────────────────────

function levenshtein(a: string, b: string): number {
  const n = a.length, m = b.length
  if (n === 0) return m
  if (m === 0) return n
  const prev: number[] = []
  const curr: number[] = []
  for (let j = 0; j <= m; j++) prev[j] = j
  for (let i = 1; i <= n; i++) {
    curr[0] = i
    for (let j = 1; j <= m; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1
      // v8 ignore start -- the `?? 0` arms are defensive: prev/curr are
      // fully indexed arrays (initialized and written before every read), so
      // the undefined fallback is unreachable.
      const up = prev[j] ?? 0
      const left = curr[j - 1] ?? 0
      const diag = prev[j - 1] ?? 0
      curr[j] = Math.min(up + 1, left + 1, diag + cost)
    }
    for (let j = 0; j <= m; j++) prev[j] = curr[j] ?? 0
  }
  // v8 ignore stop
  /* v8 ignore next -- prev[m] is always assigned by the last inner loop. */
  return prev[m] ?? 0
}

// ── Helpers ───────────────────────────────────────────────────────────

/** Safe array access: returns the element or '' if out of bounds. */
function at(arr: string[], i: number): string {
  // v8 ignore next -- every call site indexes within bounds by construction.
  return arr[i] ?? ''
}

// ── Strategy 1: line-trimmed ───────────────────────────────────────────
// Matches a multi-line block where each line's trimmed content agrees,
// ignoring inner whitespace differences.

function lineTrimmed(content: string, old: string): string[] {
  const cl = content.split('\n')
  let sl = old.split('\n')
  if (sl.at(-1) === '') sl = sl.slice(0, -1)
  const results: string[] = []
  for (let i = 0; i <= cl.length - sl.length; i++) {
    let ok = true
    for (let j = 0; j < sl.length; j++) {
      if (at(cl, i + j).trim() !== at(sl, j).trim()) { ok = false; break }
    }
    if (!ok) continue
    const start = cl.slice(0, i).join('\n').length + (i > 0 ? 1 : 0)
    const end = start + cl.slice(i, i + sl.length).join('\n').length
    if (end <= content.length) results.push(content.slice(start, end))
  }
  return results
}

// ── Strategy 2: whitespace-normalised ──────────────────────────────────
// Collapses runs of whitespace to a single space before comparing.

function whitespaceNormalized(content: string, old: string): string[] {
  const norm = (s: string): string => s.trim().split(/\s+/).join(' ')
  const nf = norm(old)
  const results: string[] = []
  for (const line of content.split('\n')) {
    if (norm(line) === nf) results.push(line)
  }
  if (old.split('\n').length > 1) {
    const cl = content.split('\n')
    const fl = old.split('\n')
    for (let i = 0; i <= cl.length - fl.length; i++) {
      const block = cl.slice(i, i + fl.length).join('\n')
      if (norm(block) === nf) results.push(block)
    }
  }
  return results
}

// ── Strategy 3: indentation-flexible ───────────────────────────────────
// Strips the common minimum indent from both search and content blocks.

function indentationFlexible(content: string, old: string): string[] {
  const stripCommonIndent = (s: string): string => {
    const lines = s.split('\n')
    const nonEmpty = lines.filter(l => l.trim().length > 0)
    const indents = nonEmpty.map(l => l.length - l.trimStart().length)
    const minIndent = indents.length > 0 ? Math.min(...indents) : 0
    return lines.map(l => l.trim().length > 0 ? l.slice(minIndent) : l).join('\n')
  }
  const nf = stripCommonIndent(old)
  const cl = content.split('\n')
  const fc = old.split('\n').length
  const results: string[] = []
  for (let i = 0; i <= cl.length - fc; i++) {
    const block = cl.slice(i, i + fc).join('\n')
    /* v8 ignore next -- lineTrimmed (which trims per line) accepts any block this strategy would, and runs first. */
    if (stripCommonIndent(block) === nf) results.push(block)
  }
  return results
}

// ── Strategy 4: escape-normalised ──────────────────────────────────────
// Unfolds common escape sequences (`\n`, `\t`, `\r`, `\\`) before matching.

function escapeNormalized(content: string, old: string): string[] {
  const unescape = (s: string): string => {
    let out = ''
    for (let i = 0; i < s.length; i++) {
      const ch = s.charAt(i)
      if (ch === '\\' && i + 1 < s.length) {
        const next = s.charAt(++i)
        if (next === 'n') out += '\n'
        else if (next === 't') out += '\t'
        else if (next === 'r') out += '\r'
        else if (next === '\\') out += '\\'
        else out += '\\' + next
      } else {
        out += ch
      }
    }
    return out
  }
  const uf = unescape(old)
  if (uf === old) return [] // no escapes to unfold — strategy is a no-op
  return content.includes(uf) ? [uf] : []
}

// ── Strategy 5: trimmed boundary ───────────────────────────────────────
// Matches when the model included extra leading/trailing whitespace.

function trimmedBoundary(content: string, old: string): string[] {
  const t = old.trim()
  if (t === old || t.length === 0) return []
  return content.includes(t) ? [t] : []
}

// ── Strategy 6: block anchor ───────────────────────────────────────────
// Anchors on the first and last trimmed lines, then scores the inner lines
// via Levenshtein similarity; accepts at ≥ 65% average similarity.

function blockAnchor(content: string, old: string): string[] {
  const cl = content.split('\n')
  let sl = old.split('\n')
  if (sl.at(-1) === '') sl = sl.slice(0, -1)
  if (sl.length < 3) return []
  const first = at(sl, 0).trim()
  const last = at(sl, sl.length - 1).trim()
  const bs = sl.length
  const maxDelta = Math.max(Math.floor(bs * 0.25), 1)
  for (let i = 0; i < cl.length; i++) {
    if (at(cl, i).trim() !== first) continue
    for (let j = i + 2; j < cl.length; j++) {
      if (at(cl, j).trim() !== last) continue
      if (Math.abs(j - i + 1 - bs) > maxDelta) break
      let sim = 0
      const mid = Math.max(j - i - 1, 1)
      for (let k = 1; k < Math.min(sl.length, j - i + 1) - 1; k++) {
        const a = at(cl, i + k).trim()
        const b = at(sl, k).trim()
        const ml = Math.max(a.length, b.length)
        if (ml === 0) { sim += 1; continue }
        sim += 1 - levenshtein(a, b) / ml
      }
      sim /= mid
      if (sim >= 0.65) {
        const start = cl.slice(0, i).join('\n').length + (i > 0 ? 1 : 0)
        const end = start + cl.slice(i, j + 1).join('\n').length
        /* v8 ignore else -- end derives from the same joined lines as the block, so it never exceeds content.length. */
        if (end <= content.length) return [content.slice(start, end)]
      }
      break
    }
  }
  return []
}

// ── Strategy 7: context-aware ──────────────────────────────────────────
// Multi-line match anchored on first/last lines; accepts when a majority
// of inner lines agree after trimming.

function contextAware(content: string, old: string): string[] {
  const cl = content.split('\n')
  let sl = old.split('\n')
  if (sl.at(-1) === '') sl = sl.slice(0, -1)
  if (sl.length < 3) return []
  const first = at(sl, 0).trim()
  const last = at(sl, sl.length - 1).trim()
  for (let i = 0; i < cl.length; i++) {
    if (at(cl, i).trim() !== first) continue
    for (let j = i + 2; j < cl.length; j++) {
      if (at(cl, j).trim() !== last) continue
      const block = cl.slice(i, j + 1)
      if (block.length !== sl.length) break
      let match = 0, total = 0
      for (let k = 1; k < block.length - 1; k++) {
        if (at(block, k).trim().length > 0 || at(sl, k).trim().length > 0) {
          total++
          if (at(block, k).trim() === at(sl, k).trim()) match++
        }
      }
      if (total === 0 || match * 2 >= total) return [block.join('\n')]
      break
    }
  }
  return []
}

// ── Strategies table (order matters) ───────────────────────────────────

const STRATEGIES: ReadonlyArray<{ name: FuzzyStrategy; fn: (c: string, f: string) => string[] }> = [
  { name: 'line_trimmed', fn: lineTrimmed },
  { name: 'whitespace_normalized', fn: whitespaceNormalized },
  { name: 'indentation_flexible', fn: indentationFlexible },
  { name: 'escape_normalized', fn: escapeNormalized },
  { name: 'trimmed_boundary', fn: trimmedBoundary },
  { name: 'block_anchor', fn: blockAnchor },
  { name: 'context_aware', fn: contextAware },
]

// ── Public API ─────────────────────────────────────────────────────────

/**
 * Try 7 fuzzy strategies to locate `oldString` in `content`.
 * Returns the first strategy that finds exactly one match (or any match
 * when `replaceAll` is true).
 *
 * The caller is expected to have already tried a literal match and failed.
 *
 * @param content - the file's current text.
 * @param oldString - the text the model intended to replace.
 * @param replaceAll - when true, any non-zero count is accepted.
 * @returns the match result, including a suggestion on failure.
 */
export function fuzzyMatch(content: string, oldString: string, replaceAll: boolean): FuzzyMatchResult {
  // Guard against empty search strings: every position would "match" the
  // empty string, so reject it up front (the provider rejects it too).
  if (oldString.length === 0) {
    return { matched: false, actualOldString: oldString, strategy: 'line_trimmed', suggestion: 'old_string must be a non-empty string' }
  }
  // First check if the literal oldString exists but appears multiple times.
  // This handles FS_AMBIGUOUS_EDIT: the literal was found, but the provider
  // rejected it because it's not unique and replaceAll is false.
  const literalPositions = findAllPositions(content, oldString)
  if (literalPositions.length > 0) {
    if (replaceAll) {
      return { matched: true, actualOldString: oldString, strategy: 'line_trimmed', suggestion: null }
    }
    if (literalPositions.length === 1) {
      return { matched: true, actualOldString: oldString, strategy: 'line_trimmed', suggestion: null }
    }
    // Literal exists but is ambiguous — try auto-disambiguation by expanding
    // context lines around each match until only one remains.
    const disambiguated = autoDisambiguate(content, oldString, literalPositions)
    if (disambiguated !== null) {
      return { matched: true, actualOldString: disambiguated, strategy: 'context_expanded', suggestion: null }
    }
    // Could not disambiguate — report match locations as a last resort
    return {
      matched: false,
      actualOldString: oldString,
      strategy: 'line_trimmed',
      suggestion: suggestMultipleMatches(content, oldString, literalPositions),
    }
  }

  // Literal not found at all — try fuzzy strategies
  let bestMultiMatch: { strategy: FuzzyStrategy; candidate: string; positions: number[] } | null = null

  for (const s of STRATEGIES) {
    for (const candidate of s.fn(content, oldString)) {
      const positions = findAllPositions(content, candidate)
      /* v8 ignore next -- strategy candidates are content substrings, so a position always exists. */
      if (positions.length === 0) continue
      if (replaceAll) {
        return { matched: true, actualOldString: candidate, strategy: s.name, suggestion: null }
      }
      if (positions.length === 1) {
        return { matched: true, actualOldString: candidate, strategy: s.name, suggestion: null }
      }
      // multiple matches — try auto-disambiguation on the fuzzy candidate too
      const disambiguated = autoDisambiguate(content, candidate, positions)
      if (disambiguated !== null) {
        return { matched: true, actualOldString: disambiguated, strategy: s.name, suggestion: null }
      }
      /* v8 ignore else -- a surviving multi-match always arrives before a later strategy's candidate. */
      if (bestMultiMatch === null) {
        bestMultiMatch = { strategy: s.name, candidate, positions }
      }
    }
  }
  if (bestMultiMatch !== null) {
    return {
      matched: false,
      actualOldString: oldString,
      strategy: bestMultiMatch.strategy,
      suggestion: suggestMultipleMatches(content, bestMultiMatch.candidate, bestMultiMatch.positions),
    }
  }
  return { matched: false, actualOldString: oldString, strategy: 'line_trimmed', suggestion: suggestClosest(content, oldString) }
}

// ── Auto-disambiguation by context expansion ───────────────────────────
// When oldString appears multiple times, expand by adding the preceding
// and following lines until only one match remains. The returned string is
// the expanded (unique) match — the caller uses it as actualOldString.

function autoDisambiguate(content: string, oldString: string, positions: number[]): string | null {
  const lines = content.split('\n')
  // Build line-start offset table
  const lineStarts: number[] = [0]
  for (let i = 0; i < content.length; i++) {
    if (content.charAt(i) === '\n') lineStarts.push(i + 1)
  }
  // Find which line an offset falls on (binary search on line-start table)
  function offsetToLine(offset: number): number {
    let lo = 0, hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      const ls = lineStarts[mid]
      /* v8 ignore next -- mid is always in bounds, so ls is never undefined and the short-circuit arm is dead. */
      if (ls !== undefined && ls <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  // v8 ignore start -- positions is non-empty at both call sites, so the
  // ?? 0 fallbacks on all three offset derivations are unreachable.
  const startLine = offsetToLine(positions[0] ?? 0)
  const endOffset = (positions[0] ?? 0) + oldString.length
  const endLine = offsetToLine(endOffset - 1)
  // v8 ignore stop
  // Gradually expand context: add one line before and one line after
  const maxExpand = Math.max(startLine, lines.length - endLine - 1)
  for (let expand = 1; expand <= maxExpand; expand++) {
    const newStartLine = Math.max(0, startLine - expand)
    const newEndLine = Math.min(lines.length - 1, endLine + expand)
    // Build the expanded string
    const expanded = lines.slice(newStartLine, newEndLine + 1).join('\n')
    // Count occurrences of the expanded string
    const count = findAllPositions(content, expanded).length
    if (count === 1) {
      return expanded
    }
    // If expanding made it worse or same, keep going
  }
  return null
}

// ── Find all positions of a substring ──────────────────────────────────

function findAllPositions(content: string, search: string): number[] {
  const positions: number[] = []
  /* v8 ignore next -- every caller passes a non-empty search string (fuzzyMatch guards oldString). */
  if (search.length === 0) return positions
  let idx = 0
  for (;;) {
    const found = content.indexOf(search, idx)
    if (found === -1) break
    positions.push(found)
    idx = found + 1
  }
  return positions
}

// ── Multi-match suggestion with line numbers ──────────────────────────

function suggestMultipleMatches(content: string, _candidate: string, positions: number[]): string {
  // Convert character offsets to line numbers
  const lineStarts: number[] = [0]
  /* v8 ignore next -- only single-line content reaches this function, so no '\n' appears and the push is dead. */
  for (let i = 0; i < content.length; i++) {
    if (content.charAt(i) === '\n') lineStarts.push(i + 1)
  }
  function offsetToLine(offset: number): number {
    let lo = 0, hi = lineStarts.length - 1
    // v8 ignore start -- multi-line ambiguity reports cannot reach this
    // binary search: autoDisambiguate succeeds on any multi-line content, so
    // suggestMultipleMatches only runs on single-line files (lineStarts=[0]).
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid] !== undefined && lineStarts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    // v8 ignore stop
    return lo + 1
  }
  let msg = `old_string is ambiguous — found ${positions.length} matches.\nMatch locations:\n`
  for (const pos of positions.slice(0, 8)) {
    const lineNum = offsetToLine(pos)
    // Show a short snippet of the line where the match starts
    const lineEnd = content.indexOf('\n', pos)
    /* v8 ignore next -- single-line content has no '\n', so the lineEnd arm of the slice bound is dead. */
    const lineText = content.slice(lineStarts[lineNum - 1], lineEnd === -1 ? content.length : lineEnd)
    const display = lineText.trim().length > 80 ? lineText.trim().slice(0, 80) + '...' : lineText.trim()
    msg += `  line ${lineNum}: ${display}\n`
  }
  msg += 'Provide a longer or more specific old_string that is unique, or set replace_all to true.'
  return msg
}

// ── Closest-line suggestion ────────────────────────────────────────────

function suggestClosest(content: string, oldString: string): string {
  const lines = content.split('\n')
  /* v8 ignore next -- fuzzyMatch guards a non-empty oldString, so the first split element always exists. */
  const firstLine = (oldString.split('\n')[0] ?? '').trim()
  if (firstLine.length === 0) {
    return 'old_string not found. Tried 7 fuzzy strategies; none matched. No suggestion available (empty first line).'
  }
  const scored = lines
    .map((line, i) => {
      const t = line.trim()
      const maxLen = Math.max(t.length, firstLine.length)
      const dist = levenshtein(t, firstLine)
      /* v8 ignore next -- firstLine is non-empty (guarded above), so maxLen is always positive and the 1 arm is dead. */
      return { lineNum: i + 1, score: maxLen === 0 ? 1 : 1 - dist / maxLen, text: t }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)

  let msg = 'old_string not found. Tried 7 fuzzy strategies; none matched.\nClosest lines in file:\n'
  for (const { lineNum, score, text } of scored.slice(0, 3)) {
    const display = text.length > 80 ? text.slice(0, 80) + '...' : text
    msg += `  ${lineNum}: ${display} (${Math.round(score * 100)}% match)\n`
  }
  return msg.trimEnd()
}
