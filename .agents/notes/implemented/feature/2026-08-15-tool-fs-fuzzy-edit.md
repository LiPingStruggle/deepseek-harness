# Agent Note: Fuzzy edit fallback with automatic disambiguation

Status: implemented

English | [中文](2026-08-15-tool-fs-fuzzy-edit.zh.md)

> The `edit` tool's default behavior is unchanged: it still requires one literal match unless `replace_all` is set. This note is a feature addition on top of that contract, gated behind an opt-in `fuzzy` argument.

## Problem

The `edit` tool rejects a two common classes of model-generated input with opaque errors:

1. The literal `old_string` is not present because the model reproduced the intended text with minor differences — leading/trailing whitespace, collapsed or expanded inner whitespace, different indentation, escaped `\n` instead of real newlines. The provider raises `FS_EDIT_NOT_FOUND` and the model must re-read and guess again.
2. The literal `old_string` matches more than once with `replace_all` unset. The provider raises `FS_AMBIGUOUS_EDIT` (`old_string matched N times`) but does not say *where* the matches are, so the model cannot easily narrow its search.

Both failures force a wasteful read → retry loop and, in the ambiguous case, provide no locatable guidance.

## Decision

`applyEditTool` gains an optional `fuzzy: boolean` argument (`false` by default). When the literal `editText` invocation throws and `fuzzy` is set, the tool re-reads the file and runs a pure fuzzy engine (`fuzzy.ts`) that tries seven progressively more lenient strategies — `line_trimmed`, `whitespace_normalized`, `indentation_flexible`, `escape_normalized`, `trimmed_boundary`, `block_anchor`, `context_aware` — in that order. The first strategy that yields exactly one candidate (or any candidate under `replace_all`) wins; the tool then re-invokes `editText` with the matched real string.

The retry still goes through the provider's atomic `editText`, and the observation-policy slot is re-resolved via the same `fs/edit-intent` waterfall before the retry, so sandbox, approval, and observation guarantees are unchanged. Fuzzy matching only widens the literal search; it never bypasses safety.

### Multiple matches auto-disambiguate

When a strategy yields several matches, `autoDisambiguate` expands the matched block outward one line at a time (before and after) until only one occurrence remains, and retries with that unique expanded text. This resolves the common "the same line appears in several functions" case without guessing.

When expansion is impossible — the only path is single-line content where every line-match is a substring of one line and there is no neighboring line to add — the tool reports `FS_AMBIGUOUS_EDIT` with every match location (line number + trimmed snippet) appended to the error message, so the model can supply a more specific `old_string`.

### Safety controls

- `fuzzy` defaults to `false`; official behavior for existing callers is untouched.
- The tool never picks one of several matches silently outside the auto-expansion path; the expansion result is a *unique* string verified against the whole file before retry.
- `replace_all` remains exactly as before: any non-zero count is accepted and replaced uniformly.

## Alternatives considered

**Automatically expanding on every ambiguity, even without `fuzzy`** — rejected. It would change the default contract and could mask a genuinely wrong `old_string` the model should be told to fix.

**Picking the first match when disambiguation fails** — rejected. It is unsafe: silently replacing one of several identical occurrences is rarely what the caller meant, and there is no trustworthy ordering.

**Only reporting match locations, never auto-expanding** — rejected in favor of the implemented hybrid: single-line content has no line to expand, so it degrades to the location report, but multi-line ambiguity usually has a unique neighborhood the tool can resolve safely.

## Consequences

The `edit` tool accepts a `fuzzy` flag that, on a literal miss, may retry against a leniently matched or auto-expanded string. The extra `readText` and the second `editText` are conditional on a literal failure and on `fuzzy: true`, so default callers see no additional I/O. The fuzzy engine is a new pure module with its own 39-test unit suite; the shared fake provider in `tools.spec.ts` now mirrors the real provider's `FS_EDIT_NOT_FOUND` / `FS_AMBIGUOUS_EDIT` semantics so the fallback path is unit-tested end to end.

`fuzzy.ts` and `edit.ts` keep per-file 100% coverage; the genuinely unreachable defensive arms carry `/* v8 ignore … */` comments with stated reasons per the quality-gates policy.

## Verification

The `fuzzy.spec.ts` unit suite covers every strategy's happy path and edge cases (trailing-newline search, mid-file blocks, all-blank search, unknown escapes, close-but-not-equal lines, single-line disambiguation failure), plus `replace_all`. The `tools.spec.ts` integration tests drive the tool through the fake provider: a fuzzy miss, a successful lenient retry, and an ambiguous single-line failure that surfaces all match locations. `pnpm run test -- packages/fs/tool-fs`, `typecheck`, `lint`, and `doc-sync` pass; the harness's per-file 100% coverage gate holds for the whole `fs/tool-fs/src` package.
