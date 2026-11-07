/**
 * Runtime overlay admin — one-click enablement of the full-text session search
 * capability the shipped web composition mounts OFF by default: a pure
 * profile-patch composition with no dependency installs of its own.
 *
 * 全文会话检索 (searchEnable): the base bundle mounts
 *     `@deepseek-ai/dsh-session-query-sqlite` with `path: ':memory:'` and
 *     `openAt: never` — searchSessions fails with SESSION_QUERY_SEARCH_DISABLED
 *     and the official sidebar search matches titles/workspace names only.
 *     Enabling writes an id-targeted config override row into the profile
 *     cordis.patch.yml: a durable index path under $DSH_HOME and
 *     `openAt: first-search` (defers the node:sqlite import and index build to
 *     the first search, per the base row's own guidance). The session-query
 *     package is a base-layer row, so the override needs no install.
 *
 * The write rides the apply()'s shared serial queue (the same
 * cordis.patch.yml as pluginAdmin / mcpAdmin / commandHookAdmin) and lands as an atomic temp+rename write. Row edits
 * preserve sibling entries and unknown config keys — only the documented
 * keys (path/openAt) are touched.
 *
 * @module dsh-plugin-admin/overlay-admin
 */

import { join } from 'node:path'
import { PROFILE_PATCH_FILENAME, appendTopLevelBlocks, dshHome, entryDisabled, entryEndAt, entryOwnKeyIndents, makeSerialQueue, matchRowIdLine, mutateProfilePatch, profileDirOf, readPatchLines, topLevelBlocks, yamlScalar } from './patch-utils.js'
import { invocationsFor } from './rpc-manifest.js'
import { auditService } from './audit-log.js'

// Re-exported for `verify-overlays.mjs`, which drives the row-grammar helpers
// through this module (the overlay editor is their only production consumer
// left now that the schedule-overlay writer is gone).
export { entryDisabled, matchRowIdLine } from './patch-utils.js'

export const OVERLAY_NAMESPACE = 'overlayAdmin'
export const SEARCH_ROW_ID = 'session-query-sqlite'
export const SEARCH_INDEX_FILENAME = 'sessions-search-index.sqlite'
/** openAt values that mean "search enabled" when found in an override row. */
export const SEARCH_OPEN_AT_ENABLED = ['first-search', 'startup']

/* ========================================================================== */
/*                       Row line grammar (pure helpers)                      */
/* ========================================================================== */

/**
 * Locate the LAST top-level block carrying a row with the exact id (later
 * layers win per the loader's patch semantics). The entry span runs from its
 * `- id:` line to the next sibling list item at the same indent, or the block
 * end — whichever comes first.
 * @param {string[]} lines - patch file lines.
 * @param {string} rowId - exact row id to find.
 * @returns {{ blockIndex: number, blockEndIndex: number, entryStart: number, entryEnd: number, indent: string } | null}
 */
export function findRowEntry(lines, rowId) {
  const blocks = topLevelBlocks(lines)
  for (let b = blocks.length - 1; b >= 0; b--) {
    const block = blocks[b]
    for (let i = block.index; i < block.endIndex; i++) {
      const match = matchRowIdLine(lines[i])
      if (match === null || match.id !== rowId) continue
      const end = entryEndAt(lines, i, block.endIndex, match.indent)
      return { blockIndex: block.index, blockEndIndex: block.endIndex, entryStart: i, entryEnd: end, indent: match.indent }
    }
  }
  return null
}

/**
 * The `openAt:` scalar of the row's own config block, parsed with the shared
 * scalar rules (JSON first, then quote stripping). The block's key indent is
 * fixed by its FIRST mapping key — the same "first own-key indent wins,
 * anything deeper is nested" rule {@link entryOwnKeyIndents} applies to the
 * entry's own flags (and {@link rebuildSearchEntry} writes by) — so an
 * `openAt:` under a nested key never reads as the row's own value, no matter
 * which one comes first in reading order. Reading a nested lookalike here made
 * searchEnable report "present" while the real openAt stayed `never`: the user
 * was told search is on, and it stayed off after the announced restart.
 * @param {string[]} entryLines - the entry's own lines (first is the `- id:` line).
 * @returns {string | undefined}
 */
export function entryOpenAt(entryLines) {
  const indentMatch = /^(\s*)- id:/.exec(entryLines[0] ?? '')
  const idIndent = indentMatch !== null ? indentMatch[1] : ''
  const configIndent = idIndent + '  '
  const configLineIndex = entryLines.findIndex((line, index) => index > 0 && line.startsWith(configIndent + 'config:'))
  if (configLineIndex === -1) return undefined
  // The config block ends at the first non-blank line at or below the
  // entry's own key indent (a sibling key such as `disabled:`) — the same
  // bound rebuildSearchEntry writes within.
  let blockEnd = entryLines.length
  for (let i = configLineIndex + 1; i < entryLines.length; i++) {
    const line = entryLines[i]
    if (line.trim() === '') continue
    if ((line.length - line.trimStart().length) <= configIndent.length) {
      blockEnd = i
      break
    }
  }
  // The block's own key indent: its first mapping key fixes it (YAML
  // guarantee); comment lines carry no indent of the block's own.
  let blockKeyIndent = null
  for (let i = configLineIndex + 1; i < blockEnd; i++) {
    const keyMatch = /^(\s*)([^\s#][^:]*):/.exec(entryLines[i])
    if (keyMatch !== null) {
      blockKeyIndent = keyMatch[1]
      break
    }
  }
  if (blockKeyIndent === null) return undefined
  const ownPrefix = blockKeyIndent + 'openAt:'
  for (let i = configLineIndex + 1; i < blockEnd; i++) {
    const line = entryLines[i]
    if (!line.startsWith(ownPrefix)) continue
    const match = /\s*(.+?)\s*(?:#.*)?$/.exec(line.slice(ownPrefix.length))
    if (match !== null) {
      const value = yamlScalar(match[1])
      return typeof value === 'string' ? value : String(value)
    }
  }
  return undefined
}

/**
 * Canonical bare id-override block for the search row: a durable index path
 * plus `openAt: first-search`. Forward slashes keep the YAML clean on Windows
 * and are accepted by node:sqlite on every platform.
 * @param {string} indexPath - absolute durable index file path.
 * @returns {string[]}
 */
export function buildSearchOverrideBlockLines(indexPath) {
  return [
    `- id: ${SEARCH_ROW_ID}`,
    '  config:',
    `    path: ${JSON.stringify(indexPath.split('\\').join('/'))}`,
    '    openAt: first-search',
  ]
}

/**
 * Rebuild one search-row entry in place, preserving its shape (bare or
 * nested) and every unknown config key, while normalizing `path` and
 * `openAt` to the canonical enabled values. Only flat `path:`/`openAt:` lines
 * at the entry's own key indent are rewritten; nested structures under other
 * keys are copied verbatim.
 *
 * A flow-style one-line `config: {...}` is refused with a clear error instead
 * of being silently mangled into invalid YAML — hand-normalize the row first.
 *
 * The config block is delimited by INDENT: it ends at the first following line
 * at or below the entry's own key indent (a sibling key such as `disabled:`).
 * The canonical keys are therefore spliced into the block rather than appended
 * to the entry — appending after such a sibling key emits a YAML document the
 * Loader cannot parse, and a boot-critical patch that fails to parse stops dsh
 * from starting.
 * @param {string[]} entryLines - the entry's own lines (first is the `- id:` line).
 * @param {string} indexPath - absolute durable index file path.
 * @returns {string[]} the rebuilt entry lines.
 */
export function rebuildSearchEntry(entryLines, indexPath) {
  const indentMatch = /^(\s*)- id:/.exec(entryLines[0] ?? '')
  const idIndent = indentMatch !== null ? indentMatch[1] : ''
  const configIndent = idIndent + '  '
  const keyIndent = idIndent + '    '
  const configLineIndex = entryLines.findIndex((line, index) => index > 0 && line.startsWith(configIndent + 'config:'))
  if (configLineIndex === -1) {
    // A row without a config block: author one from scratch, keeping the shape.
    return [
      ...entryLines,
      configIndent + 'config:',
      `${keyIndent}path: ${JSON.stringify(indexPath.split('\\').join('/'))}`,
      `${keyIndent}openAt: first-search`,
    ]
  }
  const configInline = entryLines[configLineIndex].slice((configIndent + 'config:').length).trim()
  if (configInline !== '') {
    throw new Error(`overlay-admin: ${SEARCH_ROW_ID} 行的 config 是流式单行写法，无法安全就地改写 — 请先把 ${PROFILE_PATCH_FILENAME} 中该行整理为块状 config 后重试`)
  }
  // The block runs to the first non-blank line indented at or below `config:`.
  let blockEnd = entryLines.length
  for (let i = configLineIndex + 1; i < entryLines.length; i++) {
    const line = entryLines[i]
    if (line.trim() === '') continue
    const indent = line.slice(0, line.length - line.trimStart().length)
    if (indent.length <= configIndent.length) {
      blockEnd = i
      break
    }
  }
  // The block's OWN key indent, as written: the canonical shape puts keys at
  // idIndent+4, but a hand-edited row may use any deeper indent. Removing the
  // old path/openAt lines at the canonical indent while emitting the new ones
  // there too left the hand-indent originals in place — a YAML duplicate-key
  // parse error on a boot-critical file. The first mapping line of the block
  // IS the base indent (YAML guarantee), so detect it and use it for BOTH the
  // removal and the re-emission.
  let blockKeyIndent = keyIndent
  for (let i = configLineIndex + 1; i < blockEnd; i++) {
    const line = entryLines[i]
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const indent = line.slice(0, line.length - line.trimStart().length)
    if (indent.length > configIndent.length) blockKeyIndent = indent
    break
  }
  /**
   * Build a predicate dropping one key's own line at the block's key indent.
   * @param {string} key - the config key to remove (e.g. `path`, `openAt`).
   * @returns {(line: string) => boolean} true for lines that are NOT that key.
   */
  const removeKeyLine = (key) => {
    const pattern = new RegExp(`^${blockKeyIndent}(?:(['"])?${key}\\1):`)
    return (line) => !pattern.test(line)
  }
  const kept = entryLines
    .slice(configLineIndex + 1, blockEnd)
    .filter(removeKeyLine('path'))
    .filter(removeKeyLine('openAt'))
  // Blank separators that sat at the end of the block belong after the new keys.
  let trailingBlanks = 0
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') {
    kept.pop()
    trailingBlanks++
  }
  return [
    ...entryLines.slice(0, configLineIndex + 1),
    ...kept,
    `${blockKeyIndent}path: ${JSON.stringify(indexPath.split('\\').join('/'))}`,
    `${blockKeyIndent}openAt: first-search`,
    ...Array.from({ length: trailingBlanks }, () => ''),
    ...entryLines.slice(blockEnd),
  ]
}

/* ========================================================================== */
/*                          Apply (service + RPC)                             */
/* ========================================================================== */

/**
 * Drop the entry's OWN `disabled: true` line(s) (same indent rule entryDisabled
 * reads: id-line indent +2 canonically, +4 in hand-edited files). Deeper
 * `disabled:` keys inside the config payload are user data and survive.
 * @param {string[]} entryLines - the row's own lines (first is the `- id:` line).
 * @returns {string[]} the lines without the row's own disabled flag.
 */
function stripOwnDisabledLines(entryLines) {
  const ownIndents = entryOwnKeyIndents(entryLines)
  return entryLines.filter((line) => {
    const keyMatch = /^(\s*)disabled:\s*true\s*(?:#.*)?$/.exec(line)
    return keyMatch === null || !ownIndents.includes(keyMatch[1])
  })
}

/**
 * Mount the overlayAdmin remote on the host context.
 * @param {Record<string, any>} ctx - host context (only ctx.baseUrl / ctx.provide / ctx.effect used).
 * @param {Record<string, any>} [options] - `{ enqueue, audit }`; absent enqueue falls back to a
 *   local serial queue (tests), absent audit leaves the service unwrapped.
 * @returns {Array<Record<string, unknown>>} the overlayAdmin invocation descriptors for the unified
 *   typert registration.
 */
export function applyOverlayAdmin(ctx, options = {}) {
  // Lazy, memoized-once profileDir resolution: a host without baseUrl must
  // still mount this surface (the index.js mountSurface contract) — the first
  // profile-dependent RPC reports the named profileDirUnavailable gap instead
  // (see patch-utils.profileDirOf). Same process, same baseUrl, so one
  // positive resolution is cached for good.
  /** @type {string | null} */
  let cachedProfileDir = null
  const profileDir = () => {
    if (cachedProfileDir === null) cachedProfileDir = profileDirOf(ctx.baseUrl)
    return cachedProfileDir
  }
  const enqueue = typeof options.enqueue === 'function' ? options.enqueue : makeSerialQueue()

  const overlayService = {
    /**
     * Read-only diagnostic: what the profile patch currently says about the
     * search overlay (NOT the mounted ground truth — a --patch overlay or the
     * base bundle may differ; the client detects the capability live via the
     * typed error).
     * @returns diagnostic shape for tests and future UI.
     */
    async status() {
    const { lines } = readPatchLines(profileDir())
    const search = findRowEntry(lines, SEARCH_ROW_ID)
      return {
        profilePatchPath: join(profileDir(), PROFILE_PATCH_FILENAME),
        indexPath: join(dshHome(), SEARCH_INDEX_FILENAME),
        search: {
          rowPresent: search !== null,
          openAt: search !== null ? entryOpenAt(lines.slice(search.entryStart, search.entryEnd)) ?? null : null,
          // The row's own disabled flag: a row that reads enabled here but
          // carries `disabled: true` is OFF at the host — the exact trap
          // searchEnable now clears.
          disabledRow: search !== null && entryDisabled(lines.slice(search.entryStart, search.entryEnd)) === true,
        },
      }
    },

    /**
     * Enable full-text session search by authoring (or normalizing) the
     * id-targeted override row for the session-query-sqlite base row.
     * Idempotent: a row already enabling search (openAt first-search/startup)
     * is left untouched — the user's custom index path or journalMode
     * survives. A row whose OWN `disabled: true` flag is set (hand-added, or
     * another tool's) is ENABLED here by clearing the flag: the host skips a
     * disabled row entirely, so only rewriting openAt reported "enabled"
     * while search stayed off after the restart the panel announces.
     * @returns {Promise<{ state: "enabled" | "present"; path?: any; openAt?: any; restartRequired?: any; clearedDisabled?: boolean; }>}
     */
    async searchEnable() {
      return enqueue(() => {
        const indexPath = join(dshHome(), SEARCH_INDEX_FILENAME)
        // The lock spans the READ too (mutateProfilePatch): another dsh instance
        // on this profile may be editing the same row right now.
        const { value } = mutateProfilePatch(profileDir(), (lines) => {
          const entry = findRowEntry(lines, SEARCH_ROW_ID)
          if (entry !== null) {
            const entryLines = lines.slice(entry.entryStart, entry.entryEnd)
            const openAt = entryOpenAt(entryLines)
            // `openAt` is undefined when the entry declares no scalar at all,
            // which is not one of the enabled values — narrow before the
            // membership test instead of widening the list's element type.
            const enabledOpenAt = openAt !== undefined && SEARCH_OPEN_AT_ENABLED.includes(openAt)
            const disabledRow = entryDisabled(entryLines) === true
            if (enabledOpenAt && !disabledRow) {
              return { value: { state: 'present', openAt: openAt ?? null } }
            }
            // Strip the row's OWN disabled flag (the same indent rule
            // entryDisabled reads) so the enable is real; nested payload
            // `disabled:` keys are user data and survive.
            const stripped = disabledRow ? stripOwnDisabledLines(entryLines) : entryLines
            const rebuilt = enabledOpenAt ? stripped : rebuildSearchEntry(stripped, indexPath)
            return {
              next: [...lines.slice(0, entry.entryStart), ...rebuilt, ...lines.slice(entry.entryEnd)],
              value: {
                state: 'enabled',
                path: indexPath,
                openAt: 'first-search',
                restartRequired: true,
                ...(disabledRow ? { clearedDisabled: true } : {}),
              },
            }
          }
          return {
            next: appendTopLevelBlocks(lines, [buildSearchOverrideBlockLines(indexPath)]),
            value: { state: 'enabled', path: indexPath, openAt: 'first-search', restartRequired: true },
          }
        })
        return value
      })
    },

  }

  const binding = Object.freeze({ service: overlayService, serviceKey: OVERLAY_NAMESPACE, namespace: OVERLAY_NAMESPACE })
  Object.defineProperty(overlayService, 'typertRemote', { value: binding, enumerable: false })
  // `searchEnable` rewrites the boot-critical profile patch to switch on
  // full-text search over the whole session corpus: privileged, so it rides the
  // trail like every other mutating verb.
  auditService(overlayService, OVERLAY_NAMESPACE, options.audit)
  ctx.effect(() => { ctx.provide(OVERLAY_NAMESPACE, overlayService) }, 'plugin-admin/overlayAdmin: provide')

  return overlayInvocations()
}

/**
 * The overlayAdmin invocation descriptors for the unified typert descriptor
 * (the registry allows ONE registration per package name).
 * @returns {Array<Record<string, unknown>>}
 */
export function overlayInvocations() {
  return invocationsFor(OVERLAY_NAMESPACE)
}
