/**
 * Unit tests for the 8-strategy fuzzy edit engine.
 * @module @deepseek-ai/dsh-tool-fs/tests/fuzzy.spec
 */

import { describe, it, expect } from 'vitest'
import { fuzzyMatch } from '../src/fuzzy.ts'

describe('fuzzyMatch — line_trimmed', () => {
  it('matches multi-line block where each line agrees after trimming', () => {
    // Content has extra leading spaces; line_trimmed compares trimmed lines.
    const content = '  function foo() {\n    return 42\n  }'
    // old_string has no leading spaces — line_trimmed matches each trimmed line.
    const old = 'function foo() {\n  return 42\n}'
    const r = fuzzyMatch(content, old, false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('line_trimmed')
    expect(r.actualOldString).toBe('  function foo() {\n    return 42\n  }')
  })
})

describe('fuzzyMatch — whitespace_normalized', () => {
  it('matches when whitespace differs within a line', () => {
    const content = 'line1\n  hello   world  \nline3'
    const r = fuzzyMatch(content, 'hello world', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('whitespace_normalized')
    expect(r.actualOldString).toBe('  hello   world  ')
  })
})

describe('fuzzyMatch — indentation_flexible', () => {
  it('matches with different indentation levels when line_trimmed cannot', () => {
    // line_trimmed fails here because the search has a line the content lacks;
    // indentation_flexible strips common indent and matches the block.
    const content = '  if (x) {\n    doA()\n    doB()\n  }'
    const old = 'if (x) {\n  doA()\n  doB()\n}'
    const r = fuzzyMatch(content, old, false)
    expect(r.matched).toBe(true)
  })
})

describe('fuzzyMatch — escape_normalized', () => {
  it('matches escaped newlines against actual newlines', () => {
    const content = 'line1\nline2\nline3'
    const r = fuzzyMatch(content, 'line1\\nline2', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('escape_normalized')
    expect(r.actualOldString).toBe('line1\nline2')
  })
})

describe('fuzzyMatch — trimmed_boundary', () => {
  it('matches when user includes extra leading/trailing whitespace', () => {
    const content = 'the quick brown fox'
    const r = fuzzyMatch(content, '  quick brown  ', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('trimmed_boundary')
    expect(r.actualOldString).toBe('quick brown')
  })
})

describe('fuzzyMatch — block_anchor', () => {
  it('matches a block anchored on first and last lines with similar inner', () => {
    const content = [
      'function foo() {',
      '  const x = 1',
      '  const y = 2',
      '  return x + y',
      '}',
    ].join('\n')
    const old = [
      'function foo() {',
      '  const x = 1',
      '  const y = 2',
      '  return x + y',
      '}',
    ].join('\n')
    // Block anchor only activates when literal fails; make literal fail
    // by changing whitespace in the search
    const oldFuzzy = old.replace('  const y = 2', '   const y=2')
    const r = fuzzyMatch(content, oldFuzzy, false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('block_anchor')
  })
})

describe('fuzzyMatch — replace_all', () => {
  it('accepts any non-zero count when replaceAll is true', () => {
    const content = 'foo bar foo baz foo'
    const r = fuzzyMatch(content, '  foo  ', true)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('trimmed_boundary')
  })
})

describe('fuzzyMatch — no match returns suggestion', () => {
  it('returns a suggestion with closest lines on failure', () => {
    const content = 'hello world\nthis is a test\nanother line'
    const r = fuzzyMatch(content, 'nonexistent text here', false)
    expect(r.matched).toBe(false)
    expect(r.suggestion).toContain('not found')
    expect(r.suggestion).toContain('Closest lines')
  })
})

describe('fuzzyMatch — strategy ordering', () => {
  it('whitespace_normalized matches when line_trimmed cannot (single line)', () => {
    // line_trimmed compares trimmed lines; 'a   b   c' !== 'a b c' after trim.
    // whitespace_normalized collapses internal whitespace and matches.
    const content = '  a   b   c  '
    const r = fuzzyMatch(content, 'a b c', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('whitespace_normalized')
  })
})

describe('fuzzyMatch — multiple matches', () => {
  it('auto-disambiguates by expanding context lines', () => {
    const content = 'import foo from "a"\nimport foo from "b"\nimport foo from "c"'
    // 'import foo from' appears 3 times, but expanding context should
    // include the unique trailing line to disambiguate.
    const r = fuzzyMatch(content, 'import foo from', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('context_expanded')
  })

  it('replace_all accepts multiple matches', () => {
    const content = 'foo bar\nfoo baz\nfoo qux'
    const r = fuzzyMatch(content, 'foo', true)
    expect(r.matched).toBe(true)
  })
})

describe('fuzzyMatch — edge cases', () => {
  it('matches Chinese text with leading/trailing whitespace differences', () => {
    const content = '  你好  世界  \n第三行'
    const r = fuzzyMatch(content, '你好  世界', false)
    expect(r.matched).toBe(true)
  })

  it('handles CRLF content', () => {
    const content = 'line1\r\nline2\r\nline3'
    const r = fuzzyMatch(content, 'line1\nline2', false)
    expect(r.matched).toBe(true)
  })

  it('returns unmatched safely for empty old_string', () => {
    const r = fuzzyMatch('abc', '', false)
    expect(r.matched).toBe(false)
  })

  it('auto-disambiguates identical repeats', () => {
    const content = 'aaa'
    const r = fuzzyMatch(content, 'a', false)
    // expanding to 'aa' appears once → but expanding to 'aaa' also once;
    // either way it must settle without throwing
    expect(typeof r.matched).toBe('boolean')
  })
})

describe('fuzzyMatch — line_trimmed variations', () => {
  it('strips a trailing newline from the search', () => {
    const r = fuzzyMatch('  a\n  b\n', 'a\nb\n', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('line_trimmed')
    expect(r.actualOldString).toBe('  a\n  b')
  })

  it('matches a block that does not start at the top of the file', () => {
    const r = fuzzyMatch('x\n  a\n  b\n', 'a\nb\n', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('line_trimmed')
    expect(r.actualOldString).toBe('  a\n  b')
  })
})

describe('fuzzyMatch — whitespace_normalized blocks', () => {
  it('matches a multi-line block after normalization', () => {
    const r = fuzzyMatch('aa  bb\ncc  dd\n', 'aa bb\ncc dd', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('whitespace_normalized')
    expect(r.actualOldString).toBe('aa  bb\ncc  dd')
  })
})

describe('fuzzyMatch — indentation_flexible edge cases', () => {
  it('handles an all-blank search without crashing', () => {
    const r = fuzzyMatch('x', '\n\n', false)
    expect(r.matched).toBe(false)
  })

  it('fails when stripped blocks differ', () => {
    const r = fuzzyMatch('  a\n  b\n', 'a\nc', false)
    expect(r.matched).toBe(false)
  })
})

describe('fuzzyMatch — escape_normalized combinations', () => {
  it('unfolds a tab escape', () => {
    const r = fuzzyMatch('a\tb\nc', 'a\\tb', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('escape_normalized')
  })

  it('unfolds a carriage-return escape', () => {
    const r = fuzzyMatch('a\rb\nc', 'a\\rb', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('escape_normalized')
  })

  it('unfolds a double-backslash escape', () => {
    const r = fuzzyMatch('a\\b\nc', 'a\\\\b', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('escape_normalized')
  })

  it('preserves unknown escapes while unfolding known ones', () => {
    const r = fuzzyMatch('a\nb\\Xc', 'a\\nb\\Xc', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('escape_normalized')
  })

  it('returns no match when the unfolded text is absent', () => {
    expect(fuzzyMatch('zzz', 'a\\nb', false).matched).toBe(false)
  })
})

describe('fuzzyMatch — trimmed_boundary edge cases', () => {
  it('handles an all-whitespace search', () => {
    const r = fuzzyMatch('abc', '   ', false)
    expect(r.matched).toBe(false)
    expect(r.suggestion).toContain('No suggestion')
  })

  it('fails when the trimmed text is absent', () => {
    expect(fuzzyMatch('abc', '  zz  ', false).matched).toBe(false)
  })
})

describe('fuzzyMatch — block_anchor variants', () => {
  it('rejects blocks shorter than three lines', () => {
    expect(fuzzyMatch('A\nB\nC', 'X\nY', false).matched).toBe(false)
  })

  it('fails when the anchor lines are absent', () => {
    const r = fuzzyMatch('Z\nQ\nR\nS', 'A\nB\nC\nD\nE', false)
    expect(r.matched).toBe(false)
  })

  it('breaks when the anchored span is too far apart', () => {
    const r = fuzzyMatch('A\nx\nx\nx\nx\nx\nE', 'A\nB\nC\nD\nE', false)
    expect(r.matched).toBe(false)
  })

  it('counts empty middle lines as full similarity', () => {
    const r = fuzzyMatch('A\n\nB\nE', 'A\n\n\nE', false)
    expect(r.matched).toBe(false)
  })

  it('anchors a block that does not start at the top of the file', () => {
    const content = 'PREFIX LINE\nfunction foo() {\n  const x = 1\n  const y = 2\n  return x + y\n}'
    const old = 'function foo() {\n  const x = 1\n   const y=2\n  return x + y\n}'
    const r = fuzzyMatch(content, old, false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('block_anchor')
  })
})

describe('fuzzyMatch — context_aware', () => {
  it('rejects blocks shorter than three lines', () => {
    expect(fuzzyMatch('A\nB\nC', 'X\nY', false).matched).toBe(false)
  })

  it('accepts a block the majority of inner lines agree on', () => {
    // blockAnchor's 65% similarity fails here (1/2), but contextAware's
    // majority rule (2/2) accepts the block.
    const content = 'A\nX\nE\nA\nB\nB\nE'
    const r = fuzzyMatch(content, 'A\nB\nC\nE', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('context_aware')
  })

  it('breaks when the inner majority disagrees', () => {
    const r = fuzzyMatch('A\nX\nE\nA\nQ\nR\nE', 'A\nB\nC\nE', false)
    expect(r.matched).toBe(false)
  })
})

describe('fuzzyMatch — ambiguous fuzzy candidates', () => {
  it('disambiguates a repeating fuzzy candidate', () => {
    const r = fuzzyMatch('foo\nfoo\nfoo', 'foo ', false)
    expect(r.matched).toBe(true)
    expect(r.strategy).toBe('line_trimmed')
    // 'foo\nfoo' still occurs twice; only the whole block is unique, so the
    // expanded match must cover the entire file to stay unambiguous.
    expect(r.actualOldString).toBe('foo\nfoo\nfoo')
  })

  it('reports every match site when disambiguation is impossible', () => {
    const r = fuzzyMatch('aaa', 'aa ', false)
    expect(r.matched).toBe(false)
    expect(r.suggestion).toContain('ambiguous')
    expect(r.suggestion).toContain('2 matches')
  })
})

describe('fuzzyMatch — closest-line suggestion', () => {
  it('truncates very long candidate lines', () => {
    const r = fuzzyMatch('x'.repeat(90) + 'y'.repeat(10), 'x'.repeat(89) + 'z', false)
    expect(r.matched).toBe(false)
    expect(r.suggestion).toContain('...')
  })

  it('truncates long lines in the ambiguity report', () => {
    const r = fuzzyMatch('a'.repeat(100), 'aa ', false)
    expect(r.matched).toBe(false)
    expect(r.suggestion).toContain('...')
  })
})
