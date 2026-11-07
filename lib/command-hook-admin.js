/**
 * Command & hook administration host half, merged from the former standalone
 * dsh-command-hook-admin plugin. Zero dsh imports on purpose: everything rides
 * the live Cordis Context (services by key) and plain-data typert
 * registration, the same pattern the rest of dsh-plugin-admin uses.
 *
 * Two stores, two lifecycles:
 *
 * 1. Slash commands — JSON files under `<dshHome>/commands/*.json`, registered
 *    LIVE into `ctx.commands` (the in-memory human-command registry). The
 *    handler steers the stored prompt (with `$ARGUMENTS` substituted) into the
 *    receiving agent, the same shape plan-mode's `/plan` handler uses. A
 *    debounced fs.watch re-registers on external edits, so file and UI agree
 *    without a restart.
 *
 * 2. Hooks — one Claude-Code-format `hooks.json` (the exact file the stock
 *    `hooks-claude-code` bridge reads via its `configPath`; both the bare
 *    event map and the `{ hooks: … }` wrapper form are read, and the write
 *    path preserves whichever form it found). Disabled entries move to a
 *    `hooks.disabled.json` sidecar so the stock bridge (which runs every
 *    entry it parses, with no enabled flag) never fires them. The bridge
 *    parses its file once at apply time, so after each write the plugin
 *    restarts the mounted bridge entry through `fiber.update(config, true)`
 *    — the same restart path the loader itself uses on config changes —
 *    which re-runs the load-time read without touching the profile patch
 *    file; the panel reports the true reload outcome.
 *
 * 3. Bridge package lifecycle (solidified into this plugin): the stock bridge
 *    `@deepseek-ai/dsh-hooks-claude-code` can be installed (pnpm add in the
 *    profile) and mounted (a `cordis.patch.yml` row pointing `configPath` at
 *    this plugin's hooksPath) right from the panel, and uninstalled again —
 *    both riding the shared serial operation queue with pluginAdmin /
 *    mcpAdmin, which edit the same profile files.
 *
 * Remote surface — namespace `commandHookAdmin` over the /api RPC gateway:
 *
 *    listCommands() / saveCommand(entry) / deleteCommand(name)
 *    listHooks()    / saveHook(entry)    / deleteHook(id) / setHookEnabled(id, enabled)
 *    bridgeInstall() / bridgeRemove()
 *
 * @module dsh-plugin-admin/command-hook-admin
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch } from 'node:fs'
import { join } from 'node:path'

import { invocationsFor } from './rpc-manifest.js'
import { auditService } from './audit-log.js'
import { hostSeamOf } from './host-seams.js'
import {
  dshHome,
  hotApplyFiberConfig,
  profileDirOf,
  topLevelBlocks,
  harnessLockstepVersion,
  ensureProfileDependency,
  hostPeerLinkSpec,
  writePnpmOverride,
  profileDependencyInstalled,
  manifestDependencySpec,
  appendTopLevelBlocks,
  canonicalWatchPath,
  makeSerialQueue,
  mutateProfilePatch,
  readPatchLines,
  withFileLock,
  writeJsonAtomic,
  yamlScalar,
 messageOf,
} from './patch-utils.js'

const SERVICE_KEY = 'commandHookAdmin'
const NAMESPACE = 'commandHookAdmin'

/** The stock hooks bridge this panel can install and mount from the UI. */
export const BRIDGE_PACKAGE = '@deepseek-ai/dsh-hooks-claude-code'
/** Patch-row id used when this plugin mounts the bridge itself. */
const BRIDGE_ROW_ID = 'hooks-claude-code'

/**
 * The second stock hooks bridge — Codex format. Same install/remove
 * shape as `BRIDGE_PACKAGE`, but the underlying hooks.json file is a
 * different one (Codex-format) and the row id carries a distinct name
 * so the two mounts compose side-by-side without collision.
 */
export const CODEX_BRIDGE_PACKAGE = '@deepseek-ai/dsh-hooks-codex'
/** Patch-row id used when this plugin mounts the Codex bridge. */
const CODEX_BRIDGE_ROW_ID = 'hooks-codex'

/** Same name grammar the host command registry enforces. */
export const COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u

/** The events the stock Claude-Code bridge parses (packages/hooks/hooks-claude-code). */
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop']

/** Events whose matcher the bridge discards (no matcher subject exists). */
const MATCHERLESS_EVENTS = new Set(['UserPromptSubmit', 'Stop'])


/** fs.watch coalescing window: Windows editors fire several events per save. */
const WATCH_DEBOUNCE_MS = 300

/** Placeholder for an images-only command: the registry rejects an empty input hint. */
const INPUT_HINT_FALLBACK = '[<input>]'

/**
 * One managed command as this module reads/validates it: the disk shape plus
 * an optional `fileError` set instead of throwing on malformed files.
 * @typedef {{
 *   name: string,
 *   description: string,
 *   inputHint: string|null,
 *   prompt: string,
 *   images: boolean,
 *   enabled: boolean,
 *   fileError?: string,
 * }} CommandEntry
 */

/**
 * One flat managed hook entry (active store or disabled sidecar): the command
 * shape every managed verb addresses.
 * @typedef {{
 *   event: string,
 *   matcher: string,
 *   command: string,
 *   timeoutSec: number|null,
 *   enabled: boolean,
 *   id?: string,
 *   foreign?: undefined,
 * }} ManagedHookEntry
 */

/**
 * A foreign (non-command) active entry: the bridge only skips these types
 * (hooks-claude-code src/config.ts:97), so the parsed hook object rides along
 * and is re-emitted verbatim on rewrite — read-only bookkeeping no verb
 * addresses (locateHook skips foreign ids). The `?: undefined` twins of the
 * managed fields are the union discriminant (`entry.foreign === true`
 * narrows); typing them undefined-only keeps both shapes honest.
 * @typedef {{
 *   event: string,
 *   matcher: string,
 *   foreign: true,
 *   foreignType: string,
 *   raw: Record<string, any>,
 *   enabled: boolean,
 *   id?: string,
 *   command?: undefined,
 *   timeoutSec?: undefined,
 * }} ForeignHookEntry
 */

/** @typedef {ManagedHookEntry | ForeignHookEntry} HookEntry */

/**
 * A top-level patch block span (`topLevelBlocks` in patch-utils).
 * @typedef {{ index: number, endIndex: number }} BlockSpan
 */

/* ========================================================================== */
/*                                  Storage                                   */
/* ========================================================================== */


/**
 * Read and parse a JSON file.
 * @param {string} path - file path.
 * @returns the parsed value, or null when the file is absent.
 * @throws {Error} when the file exists but is not valid JSON.
 */
function readJsonOrNull(path) {
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8'))
}

/* ------------------------------- commands --------------------------------- */

/**
 * @param {string} commandsDir - the command store directory.
 * @returns sorted command file names (`<name>.json`, stem only; empty when
 * the directory vanished mid-listing).
 */
function commandFileNames(commandsDir) {
  const names = []
  try {
    for (const entry of readdirSync(commandsDir)) {
      if (entry.endsWith('.json')) names.push(entry.slice(0, -'.json'.length))
    }
  } catch {
    return []
  }
  return names.sort()
}

/**
 * Read one command file and validate its shape.
 * @param {string} commandsDir - the command store directory.
 * @param {string} name - filename stem (candidate command name).
 * @returns {CommandEntry} the normalized command entry, with `fileError` set instead of throwing.
 */
function readCommandFile(commandsDir, name) {
  const path = join(commandsDir, `${name}.json`)
  let raw
  try {
    raw = readJsonOrNull(path)
  } catch (error) {
    return { name, description: '', inputHint: null, prompt: '', images: false, enabled: false, fileError: `JSON 解析失败：${messageOf(error)}` }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { name, description: '', inputHint: null, prompt: '', images: false, enabled: false, fileError: '文件内容不是 JSON 对象' }
  }
  /** @type {CommandEntry} */
  const entry = {
    name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : name,
    description: typeof raw.description === 'string' ? raw.description : '',
    inputHint: typeof raw.inputHint === 'string' && raw.inputHint.trim() !== '' ? raw.inputHint : null,
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    images: raw.images === true,
    enabled: raw.enabled !== false,
  }
  if (entry.name !== name) entry.fileError = `文件名 "${name}" 与内容 name "${entry.name}" 不一致`
  // Symmetry with the RPC save path (normalizeCommandInput rejects an empty
  // prompt): a file whose prompt is blank must not join the live registry
  // only to fail at invocation time with the panel still showing it active.
  if (entry.fileError === undefined && entry.prompt.trim() === '') entry.fileError = '提示词为空'
  return entry
}

/* --------------------------------- hooks ---------------------------------- */

/**
 * Stable, content-derived hook id. The former positional ids
 * (`event/groupIndex/hookIndex`, `disabled/index`) drifted whenever a sibling
 * entry was deleted, so two panels editing concurrently could resolve a stale
 * id to the WRONG entry after one of them deleted; the content hash survives
 * index shifts and self-heals id drift on the next list.
 * @param {string} prefix - id namespace: the event name (active store) or 'disabled'
 *   (sidecar store).
 * @param {{ event: string, matcher?: string|null, command: string, timeoutSec: number|null }} entry -
 *   { event, matcher, command, timeoutSec } whose content is hashed.
 * @returns e.g. `PreToolUse/3fa2b91c` or `disabled/3fa2b91c`.
 */
function hookEntryId(prefix, entry) {
  const hash = createHash('sha256')
    .update(`${entry.event}\0${entry.matcher ?? ''}\0${entry.command}\0${entry.timeoutSec === null || entry.timeoutSec === undefined ? '' : String(entry.timeoutSec)}`, 'utf8')
    .digest('hex')
    .slice(0, 8)
  return `${prefix}/${hash}`
}

/**
 * Assign stable ids in place; exact duplicates within one store get a `~n`
 * suffix so ids stay unique (React keys, single-entry deletes) while the
 * first occurrence keeps the bare id.
 * @template {HookEntry} T
 * @param {T[]} entries - flat entries WITHOUT ids yet.
 * @param {(entry: T) => string} makeBase - (entry) => the bare content id.
 * @returns {T[]} the same entries with `id` set.
 */
function assignStableHookIds(entries, makeBase) {
  const seen = new Map()
  for (const entry of entries) {
    const base = makeBase(entry)
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    entry.id = n === 0 ? base : `${base}~${n}`
  }
  return entries
}

/**
 * Read the ACTIVE hooks file (Claude-Code format) into flat managed entries.
 * Foreign content (events outside our list, extra group fields) is preserved
 * on write by keeping the parsed tree; only the events we manage are rebuilt.
 * @param {string} hooksPath - the active hooks.json path.
 * @returns {{ root: Record<string, any>, entries: HookEntry[], fileError?: string }} — the parsed
 *   root (or {}) and flat entries; `fileError` is set instead of throwing when the
 *   file exists but is not valid JSON, so one corrupted file degrades instead
 *   of bricking every hooks RPC.
 */
function readActiveHooks(hooksPath) {
  let root
  try {
    root = readJsonOrNull(hooksPath)
  } catch (error) {
    return { root: {}, entries: [], fileError: `JSON 解析失败：${messageOf(error)}` }
  }
  if (root === null || typeof root !== 'object' || Array.isArray(root)) root = {}
  // The bridge accepts both `{ hooks: {...} }` and the bare event map; we
  // author the bare map (our own file), and read either form. Precedence
  // when a hand-authored file carries BOTH: the wrapper wins — top-level
  // event keys are ignored on read AND dropped on the next save
  // (rebuildActiveHooks preserves only wrapper events plus unknown
  // non-event keys). Keep managed events inside a single form.
  const eventsMap = root && typeof root.hooks === 'object' && root.hooks !== null && !Array.isArray(root.hooks)
    ? root.hooks
    : root
  // 上下文类型钉住 push 形状：没有它，字面量 `foreign: true` 被拓宽成 boolean，
  // 数组就不再 assignable 给 HookEntry[]。
  /** @type {HookEntry[]} */
  const entries = []
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(eventsMap?.[event]) ? eventsMap[event] : []
    for (const group of Array.isArray(groups) ? groups : []) {
      const matcher = typeof group?.matcher === 'string' ? group.matcher : ''
      const hooks = Array.isArray(group?.hooks) ? group.hooks : []
      for (const hook of hooks) {
        if (hook === null || typeof hook !== 'object') continue
        // 外来类型不收编为可编辑条目：判据与宿主桥同款（hooks-claude-code
        // src/config.ts:97 — `typeof hook.type === 'string' ? hook.type :
        // 'command'`，即无 type / 非字符串 type 一律按 command 受管）。整文件
        // 重建曾把 {"type":"prompt",…} 改写成空 command——桥只跳过这类钩子、
        // 从不改写文件，插件改型即销毁内容。
        if (typeof hook.type === 'string' && hook.type !== 'command') {
          entries.push({ event, matcher, foreign: true, foreignType: hook.type, raw: hook, enabled: true })
          continue
        }
        entries.push({
          event,
          matcher,
          command: typeof hook.command === 'string' ? hook.command : '',
          timeoutSec: typeof hook.timeout === 'number' && hook.timeout > 0 ? hook.timeout : null,
          enabled: true,
        })
      }
    }
  }
  // Entries carry stable content ids now (the legacy format this replaces
  // was positional: `event/groupIndex/hookIndex`). Foreign ids hash the raw
  // JSON (they have no command field to hash) so two reads of the same
  // object agree.
  return {
    root,
    entries: assignStableHookIds(entries, entry => hookEntryId(entry.event, entry.foreign === true
      ? { event: entry.event, matcher: entry.matcher, command: JSON.stringify(entry.raw), timeoutSec: null }
      : entry)),
  }
}

/**
 * Read the DISABLED sidecar into flat entries.
 * @param {string} disabledPath - the sidecar path.
 * @returns {{entries: ManagedHookEntry[], fileError?: string}} — flat disabled entries; `fileError` is
 *   set instead of throwing when the sidecar is not valid JSON.
 */
function readDisabledHooks(disabledPath) {
  let root
  try {
    root = readJsonOrNull(disabledPath)
  } catch (error) {
    return { entries: [], fileError: `JSON 解析失败：${messageOf(error)}` }
  }
  /** @type {Array<Record<string, any>>} */
  const list = root !== null && typeof root === 'object' && Array.isArray(root.entries) ? root.entries : []
  const entries = list
    .filter(entry => entry !== null && typeof entry === 'object')
    .map((entry) => ({
      event: typeof entry.event === 'string' ? entry.event : '',
      matcher: typeof entry.matcher === 'string' ? entry.matcher : '',
      command: typeof entry.command === 'string' ? entry.command : '',
      timeoutSec: typeof entry.timeoutSec === 'number' && entry.timeoutSec > 0 ? entry.timeoutSec : null,
      enabled: false,
    }))
    .filter(entry => HOOK_EVENTS.includes(entry.event))
  return {
    entries: assignStableHookIds(entries, entry => hookEntryId('disabled', entry)),
  }
}

/**
 * Refuse hook mutations while either store is unreadable: writes rebuild the
 * file from the parsed tree, so proceeding would silently replace malformed
 * content the admin may still want to recover by hand.
 * @param {string} hooksPath - the active hooks.json path.
 * @param {string} disabledPath - the disabled sidecar path.
 */
function assertHooksStoresWritable(hooksPath, disabledPath) {
  const active = readActiveHooks(hooksPath)
  if (active.fileError !== undefined) {
    throw new Error(`hooks.json 解析失败，已拒绝修改以保护文件内容（${active.fileError}）。请手工修复或删除该文件后重试：${hooksPath}`)
  }
  const disabled = readDisabledHooks(disabledPath)
  if (disabled.fileError !== undefined) {
    throw new Error(`hooks.disabled.json 解析失败，已拒绝修改以保护文件内容（${disabled.fileError}）。请手工修复或删除该文件后重试：${disabledPath}`)
  }
}

/**
 * Rebuild the managed events of a hooks root from flat enabled entries: every
 * entry becomes its own matcher group (one hook per group is also exactly how
 * new entries are authored). Events with no entries are dropped. Unknown keys
 * survive untouched. A `{ hooks: … }` wrapper — which the stock bridge and
 * readActiveHooks both prefer over the bare event map — stays the write
 * target, so a wrapped file never ends up with stale wrapper content beside
 * ignored top-level events. Foreign (non-command) entries re-emit their raw
 * parsed hook object verbatim: the bridge only skips those types, so a
 * rewrite that reshaped them would destroy content it never owned.
 * @param {Record<string, any>} root - the parsed hooks.json root (mutated copy is returned).
 * @param {HookEntry[]} entries - flat enabled entries.
 * @returns the next root object.
 */
function rebuildActiveHooks(root, entries) {
  /** @type {Record<string, any>} */
  const next = {}
  const wrapped = typeof root.hooks === 'object' && root.hooks !== null && !Array.isArray(root.hooks)
  // `__proto__` 特跳：JSON.parse 可以把它造成自有键，普通赋值触发的是原型
  // setter——键被丢弃、next 的原型反被改写。宿主桥从不读它，跳过即诚实。
  for (const key of Object.keys(root)) {
    if (key === '__proto__') continue
    if (!HOOK_EVENTS.includes(key) && !(key === 'hooks' && wrapped)) next[key] = root[key]
  }
  let target = next
  if (wrapped) {
    target = {}
    for (const key of Object.keys(root.hooks)) {
      if (key === '__proto__') continue
      if (!HOOK_EVENTS.includes(key)) target[key] = root.hooks[key]
    }
    next.hooks = target
  }
  /** @type {Map<string, HookEntry[]>} */
  const byEvent = new Map()
  for (const entry of entries) {
    if (!byEvent.has(entry.event)) byEvent.set(entry.event, /** @type {HookEntry[]} */ ([]))
    byEvent.get(entry.event)?.push(entry)
  }
  for (const [event, list] of byEvent) {
    target[event] = list.map(entry => {
      // 外来条目按解析原样回写：raw 就是 parse 出的对象引用，键序保持原文件
      // 顺序；受管动词从不触碰它，只随整文件重建换一个宿主组。绝不改型。
      if (entry.foreign === true) {
        return {
          ...(entry.matcher !== '' ? { matcher: entry.matcher } : {}),
          hooks: [entry.raw],
        }
      }
      return {
        ...(entry.matcher !== '' ? { matcher: entry.matcher } : {}),
        hooks: [{
          type: 'command',
          command: entry.command,
          ...(entry.timeoutSec !== null ? { timeout: entry.timeoutSec } : {}),
        }],
      }
    })
  }
  return next
}

/* ========================================================================== */
/*                                Validation                                  */
/* ========================================================================== */

/**
 * Validate a user-supplied matcher the way the bridge would: `*` is the
 * match-all sentinel; a literal alternation of identifiers (`read|edit`) —
 * the same `[A-Za-z0-9_|]` set the bridge's CLAUDE_LITERAL uses, so a matcher
 * carrying `-`/`:` is NOT a literal list but a non-anchored regex — passes as
 * a plain identifier list; anything else must compile as a JavaScript RegExp.
 * An invalid regex would make the stock bridge reject its whole config at
 * load — refuse it here instead.
 * @param {string} event - hook event name.
 * @param {string} matcher - raw matcher string ('' = match all).
 * @throws {Error} when the matcher cannot compile and is not a literal list.
 */
function assertMatcher(event, matcher) {
  if (matcher === '' || MATCHERLESS_EVENTS.has(event)) return
  if (matcher === '*') return
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return
  try {
    new RegExp(matcher)
  } catch (error) {
    throw new Error(`匹配器不是合法的正则或工具名列表：${error instanceof Error ? error.message : messageOf(error)}`)
  }
}

/** Upper bound for a per-hook `timeoutSec` override. The value lands in
 * hooks.json and is consumed by the official hooks bridge, so an unbounded
 * entry turns "timeout" into "never" (a hung hook then stalls the turn until
 * the session is cancelled). A day is far past any real hook's budget. */
const MAX_HOOK_TIMEOUT_SEC = 86_400
/** 命令行文本上限：hooks.json 是持久配置，且命令会原样交给桥经 ctx.shell 执行——
 * 无界字符串既放大落盘文件，也让一次误粘贴把执行参数折叠成天文数字。32K 与
 * webhook prompt 的预算同级，远超任何真实 hook 命令。 */
const MAX_HOOK_COMMAND_CHARS = 32_000
/** matcher 上限：编译为匹配串（见 assertMatcher），1K 远超任何真实匹配形状。 */
const MAX_HOOK_MATCHER_CHARS = 1_000
/** 命令 prompt 上限：与 hook command 的 32K 预算同级——它会被原样折叠进一次
 * 会话输入，无界文本既放大落盘文件，也让一次误粘贴变成天文数字的 prompt。 */
const MAX_COMMAND_PROMPT_CHARS = 32_000
/** 命令描述上限：只是面板列表的展示文案，1K 与 matcher 的预算同级。 */
const MAX_COMMAND_DESC_CHARS = 1_000

/**
 * Validate and normalize one hook entry from the RPC boundary.
 * @param {any} raw - the incoming entry (untyped RPC boundary).
 * @returns the normalized entry.
 * @throws {Error} on invalid event, empty/oversized command, bad timeout/matcher.
 */
function normalizeHookInput(raw) {
  if (raw === null || typeof raw !== 'object') throw new Error('钩子条目格式错误')
  const event = typeof raw.event === 'string' ? raw.event : ''
  if (!HOOK_EVENTS.includes(event)) {
    throw new Error(`事件必须是 ${HOOK_EVENTS.join(' / ')} 之一`)
  }
  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  if (command === '') throw new Error('命令不能为空')
  if (command.length > MAX_HOOK_COMMAND_CHARS) {
    throw new Error(`命令不能超过 ${MAX_HOOK_COMMAND_CHARS} 字符`)
  }
  /** @type {number|null} */
  let timeoutSec = /** @type {any} */ (null)
  if (raw.timeoutSec !== undefined && raw.timeoutSec !== null && raw.timeoutSec !== '') {
    const value = Number(raw.timeoutSec)
    if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
      throw new Error('超时必须是正整数（秒）')
    }
    if (value > MAX_HOOK_TIMEOUT_SEC) {
      throw new Error(`超时不能超过 ${MAX_HOOK_TIMEOUT_SEC} 秒（24 小时）`)
    }
    timeoutSec = value
  }
  const matcher = typeof raw.matcher === 'string' ? raw.matcher.trim() : ''
  if (matcher.length > MAX_HOOK_MATCHER_CHARS) {
    throw new Error(`matcher 不能超过 ${MAX_HOOK_MATCHER_CHARS} 字符`)
  }
  assertMatcher(event, matcher)
  return { event, matcher, command, timeoutSec }
}

/**
 * Validate and normalize one command entry from the RPC boundary.
 * @param {any} raw - the incoming entry (untyped RPC boundary).
 * @returns the normalized entry.
 * @throws {Error} on bad name, empty description, or empty prompt.
 */
function normalizeCommandInput(raw) {
  if (raw === null || typeof raw !== 'object') throw new Error('命令条目格式错误')
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!COMMAND_NAME.test(name)) {
    throw new Error(`命令名称必须匹配 ${String(COMMAND_NAME)}（小写字母开头，可含数字、-、_）`)
  }
  const description = typeof raw.description === 'string' ? raw.description.trim() : ''
  if (description === '') throw new Error('描述不能为空')
  if (description.length > MAX_COMMAND_DESC_CHARS) {
    throw new Error(`描述不能超过 ${MAX_COMMAND_DESC_CHARS} 字符`)
  }
  const prompt = typeof raw.prompt === 'string' ? raw.prompt : ''
  if (prompt.trim() === '') throw new Error('提示词不能为空')
  if (prompt.length > MAX_COMMAND_PROMPT_CHARS) {
    throw new Error(`提示词不能超过 ${MAX_COMMAND_PROMPT_CHARS} 字符`)
  }
  const inputHint = typeof raw.inputHint === 'string' && raw.inputHint.trim() !== '' ? raw.inputHint.trim() : null
  return {
    name,
    description,
    inputHint,
    prompt,
    images: raw.images === true,
    enabled: raw.enabled !== false,
  }
}

/* ========================================================================== */
/*                          Profile patch (bridge row)                       */
/* ========================================================================== */

/**
 * Whether a top-level block mounts the stock hooks bridge.
 * @param {string[]} lines - patch file lines.
 * @param {BlockSpan} block - block span.
 */
function isBridgeBlock(lines, block) {
  for (let i = block.index; i < block.endIndex; i++) {
    if (/^\s*name:\s*['"]@deepseek-ai\/dsh-hooks-claude-code['"]\s*$/.test(lines[i])) return true
  }
  return false
}

/**
 * Serialize the bridge mount row this plugin authors. The entry rides an
 * `- insert:` wrapper: a bare top-level `- id:` row is an id-targeted
 * OVERRIDE the loader drops when no base entry carries that id (the base
 * bundles never define `hooks-claude-code`), so the wrapper is the only
 * shape that actually composes. `configPath` is the absolute hooks.json this
 * panel manages — the bridge resolves it relative to the process cwd
 * otherwise, so the absolute form is the only safe default.
 * @param {string} configPath - absolute hooks file path.
 * @returns YAML lines.
 */
function bridgeRowLines(configPath) {
  return [
    '- insert:',
    `    - id: ${BRIDGE_ROW_ID}`,
    `      name: '${BRIDGE_PACKAGE}'`,
    '      config:',
    `        configPath: ${JSON.stringify(configPath)}`,
  ]
}

/**
 * Serialize the Codex bridge mount row this plugin authors. Same `- insert:`
 * wrapper as `bridgeRowLines` — a bare top-level `- id:` would be a
 * non-targeted override the loader drops because no base bundle defines
 * `hooks-codex`. `configPath` points at the Codex-format hooks file
 * (`<dshHome>/hooks.codex.json` by default).
 * @param {string} configPath - absolute Codex hooks file path.
 * @returns YAML lines.
 */
function codexBridgeRowLines(configPath) {
  return [
    '- insert:',
    `    - id: ${CODEX_BRIDGE_ROW_ID}`,
    `      name: '${CODEX_BRIDGE_PACKAGE}'`,
    '      config:',
    `        configPath: ${JSON.stringify(configPath)}`,
  ]
}

/**
 * Whether a top-level block mounts the Codex hooks bridge.
 * @param {string[]} lines - patch file lines.
 * @param {BlockSpan} block - block span.
 */
function isCodexBridgeBlock(lines, block) {
  for (let i = block.index; i < block.endIndex; i++) {
    if (/^\s*name:\s*['"]@deepseek-ai\/dsh-hooks-codex['"]\s*$/.test(lines[i])) return true
  }
  return false
}

/**
 * Whether a bridge block is in the loader-compliant `- insert:` shape (as
 * opposed to a legacy bare `- id:` row, which the loader silently drops).
 * @param {string[]} lines - patch file lines.
 * @param {BlockSpan} block - block span.
 */
function isInsertShapedBlock(lines, block) {
  return /^- insert:/.test(lines[block.index] ?? '')
}

/**
 * The `configPath` scalar a bridge block declares, or null when the block
 * carries none (or the value parses to something other than a non-empty
 * string). The bridge reads ONLY this key at apply time, so the panel must
 * compare the declared path against the hooks file it edits — a row pointing
 * elsewhere means every panel save "reloads" a bridge that is still reading
 * the other file.
 * @param {string[]} lines - patch file lines.
 * @param {BlockSpan|null} block - block span.
 * @returns the declared path, or null.
 */
function bridgeConfigPathOf(lines, block) {
  if (block === undefined || block === null) return null
  for (let i = block.index; i < block.endIndex; i++) {
    const match = /^\s*configPath:\s*(.+?)\s*$/.exec(lines[i] ?? '')
    if (match === null) continue
    const value = yamlScalar(match[1])
    return typeof value === 'string' && value !== '' ? value : null
  }
  return null
}

/**
 * Whether two paths denote the same file: separators unified, trailing
 * slashes dropped, and — on win32 — compared case-insensitively. Purely
 * lexical on purpose: the panel compares the patch's declared path against
 * the file it manages, and neither is required to exist yet.
 * @param {string|null} a - one path (may be null).
 * @param {string|null} b - the other path (may be null).
 */
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const na = a.replace(/\\/g, '/').replace(/\/+$/, '')
  const nb = b.replace(/\\/g, '/').replace(/\/+$/, '')
  if (na === nb) return true
  return process.platform === 'win32' && na.toLowerCase() === nb.toLowerCase()
}

/**
 * Rewrite a bridge block's `configPath` to the given path: an existing
 * `configPath:` line keeps its indentation and gains the new
 * JSON-stringified value; a block without one gets the line inserted after
 * its `config:` line (or after the `name:` line when no config block
 * exists). Every other line survives verbatim.
 * @param {string[]} lines - patch file lines.
 * @param {BlockSpan} block - the bridge block span.
 * @param {string} configPath - the absolute hooks file this panel manages.
 * @returns the next lines.
 */
function rewriteBridgeConfigPath(lines, block, configPath) {
  const blockLines = lines.slice(block.index, block.endIndex)
  let replaced = false
  for (let i = 0; i < blockLines.length; i++) {
    const match = /^(\s*)configPath:\s*(.+?)\s*$/.exec(blockLines[i] ?? '')
    if (match === null) continue
    blockLines[i] = `${match[1]}configPath: ${JSON.stringify(configPath)}`
    replaced = true
    break
  }
  if (!replaced) {
    let anchor = -1
    for (let i = 0; i < blockLines.length; i++) {
      if (/^\s*config:\s*$/.test(blockLines[i] ?? '')) { anchor = i; break }
    }
    if (anchor === -1) {
      for (let i = 0; i < blockLines.length; i++) {
        if (/^\s*name:\s*\S/.test(blockLines[i] ?? '')) { anchor = i; break }
      }
    }
    const indentMatch = anchor === -1 ? null : /^(\s*)/.exec(blockLines[anchor])
    // The entry's key indent: the id line's indent plus one level (2 spaces,
    // the shape bridgeRowLines authors).
    const idIndent = /^(\s*)- id:/.exec(blockLines[0] ?? '')
    const keyIndent = (idIndent !== null ? idIndent[1] : indentMatch !== null ? indentMatch[1] : '') + '  '
    const insertAt = anchor === -1 ? blockLines.length : anchor + 1
    blockLines.splice(insertAt, 0, `${keyIndent}configPath: ${JSON.stringify(configPath)}`)
  }
  return [...lines.slice(0, block.index), ...blockLines, ...lines.slice(block.endIndex)]
}

/* ========================================================================== */
/*                        Profile dependency plumbing                         */
/* ========================================================================== */

// profileDependencyInstalled, manifestDependencySpec, hostPeerLinkSpec,
// writePnpmOverride, harnessLockstepVersion, and ensureProfileDependency are
// imported from patch-utils.js. They are re-exported here for backward
// compatibility with existing call sites.
export {
  profileDependencyInstalled,
  manifestDependencySpec,
  hostPeerLinkSpec,
  writePnpmOverride,
  harnessLockstepVersion,
  ensureProfileDependency,
}
/* ========================================================================== */
/*                                  Apply                                     */
/* ========================================================================== */

/**
 * Build the steer-based handler for one managed command: substitute
 * `$ARGUMENTS` (or append the raw input), then steer a plain user message —
 * the exact runtime shape createUserMessage produces — with the durably
 * admitted image attachments ahead of the text block, the same content
 * shape the official /plan handler steers. Shared with the project-agents
 * module (markdown project commands steer the same shape).
 * @param {{ name: string, prompt: string }} entry - the managed command entry (`name` + `prompt`).
 * @returns {(req: { agent: any, rawInput: string, attachments: any[] }) => { kind: string, text: string }}
 *   the registry handler.
 */
export function makeHandler(entry) {
  return /** @type {(req: { agent: any, rawInput: string, attachments: any[] }) => { kind: string, text: string }} */ (({ agent, rawInput, attachments }) => {
    const args = rawInput.trim()
    let text = entry.prompt
    if (text.includes('$ARGUMENTS')) {
      text = text.split('$ARGUMENTS').join(args)
    } else if (args !== '') {
      text = `${text}\n\n${args}`
    }
    const blocks = Array.isArray(attachments) ? [...attachments] : []
    if (text.trim() !== '') blocks.push({ type: 'text', text })
    if (blocks.length === 0) {
      return { kind: 'error', text: `/${entry.name} 的提示词为空` }
    }
    agent.steer({
      id: randomUUID(),
      role: 'user',
      content: blocks,
      source: { kind: 'user' },
    })
    return { kind: 'success', text: `已发送 /${entry.name} 提示词` }
  })
}

/**
 * Mount the command & hook admin remote service, register managed commands
 * live, and watch the command directory for external edits.
 * @param {Record<string, any>} ctx - plugin context carrying typert and commands.
 * @param {Object} [options] - host-half plumbing: `{ enqueue?, runPnpm?, reconcileBundles?, settings?, audit? }`.
 *   `enqueue` serializes profile patch/manifest writes against the other
 *   admin remotes; `runPnpm(profileDir, args)` runs pnpm; `reconcileBundles()`
 *   syncs the profile bundle list after dependency changes; `settings` is the
 *   plugin's cordis config row carrying the optional `{ commandsDir,
 *   hooksPath, disabledPath }` overrides. All optional so tests can stub
 *   them; absent enqueue falls back to a local serial queue.
 * @param {Function} [options.enqueue] - serializes profile patch/manifest writes.
 * @param {(profileDir: string, args: string[]) => Promise<string>} [options.runPnpm] - pnpm runner.
 * @param {(() => void)|null} [options.reconcileBundles] - syncs the profile bundle list.
 * @param {Record<string, any>|null} [options.settings] - the plugin's cordis config row.
 * @param {any} [options.audit] - audit service sink.
 * @returns the commandHookAdmin invocation descriptors for the unified
 *   typert registration (the registry allows ONE registration per package).
 */
export function applyCommandHookAdmin(ctx, options = {}) {
  const settings = options.settings !== null && typeof options.settings === 'object' ? options.settings : {}
  const commandsDir = typeof settings.commandsDir === 'string' && settings.commandsDir.trim() !== ''
    ? settings.commandsDir
    : join(dshHome(), 'commands')
  const hooksPath = typeof settings.hooksPath === 'string' && settings.hooksPath.trim() !== ''
    ? settings.hooksPath
    : join(dshHome(), 'hooks.json')
  const disabledPath = typeof settings.disabledPath === 'string' && settings.disabledPath.trim() !== ''
    ? settings.disabledPath
    : join(dshHome(), 'hooks.disabled.json')
  // Codex-format hooks file: distinct path so the two bridges' hooks.json
  // copies don't collide. The panel does not yet offer a Codex-format
  // editor surface; the file is reserved for users who hand-author Codex
  // hooks and want the bridge to consume them. v1 bridge scope: install
  // + remove only.
  const codexHooksPath = typeof settings.codexHooksPath === 'string' && settings.codexHooksPath.trim() !== ''
    ? settings.codexHooksPath
    : join(dshHome(), 'hooks.codex.json')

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

  // The standalone plugin ran without a shared queue; here the host apply()
  // passes its serial queue so bridge install/remove cannot interleave with
  // pluginAdmin / mcpAdmin profile writes.
  const enqueue = typeof options.enqueue === 'function' ? options.enqueue : makeSerialQueue()
  const runPnpm = typeof options.runPnpm === 'function' ? options.runPnpm : null
  const reconcileBundles = typeof options.reconcileBundles === 'function' ? options.reconcileBundles : null

  if (!existsSync(commandsDir)) mkdirSync(commandsDir, { recursive: true })

  /* ---------------------- live command registration ---------------------- */

  /** Live disposers of the currently registered managed commands. */
  /** @type {Array<() => void>} */
  let commandDisposers = []
  /** name -> registration error for files that could not join the registry. */
  const registrationErrors = new Map()

  /* makeHandler is defined at module level below and shared with the
   * project-agents module (same steer shape for markdown commands). */

  /**
   * (Re)register every enabled managed command. Per-file failures (a name
   * colliding with a builtin command, for instance) are captured per entry so
   * one bad file can never take down the whole directory.
   */
  function reRegisterCommands() {
    // The plugin injects nothing, so `commands` may be absent on a placement
    // that does not mount @deepseek-ai/dsh-commands. Retire live registration
    // there with one warning instead of throwing once per stored command file.
    const commandsSeam = hostSeamOf(ctx, 'commands')
    if (commandsSeam === undefined) {
      for (const dispose of commandDisposers) {
        try {
          dispose()
        } catch {
          // Same cleanup rationale as below: the registry already dropped it.
        }
      }
      commandDisposers = []
      registrationErrors.clear()
      return
    }
    for (const dispose of commandDisposers) {
      try {
        dispose()
      } catch {
        // A registry that already dropped the entry (restart raced) — nothing to clean.
      }
    }
    commandDisposers = []
    registrationErrors.clear()
    for (const name of commandFileNames(commandsDir)) {
      const entry = readCommandFile(commandsDir, name)
      if (!entry.enabled || entry.fileError !== undefined) continue
      if (!COMMAND_NAME.test(entry.name)) {
        registrationErrors.set(entry.name, `名称必须匹配 ${String(COMMAND_NAME)}`)
        continue
      }
      try {
        commandDisposers.push(commandsSeam.register({
          name: entry.name,
          description: entry.description !== '' ? entry.description : '(未提供描述)',
          // An images-only command still needs the input descriptor, and the
          // registry rejects an empty hint — hence the placeholder fallback.
          // The core field is `attachments` (CommandInputDescriptor); the
          // store's `images` key stays the plugin-internal file format.
          ...(entry.inputHint !== null || entry.images
            ? { input: { hint: entry.inputHint ?? INPUT_HINT_FALLBACK, ...(entry.images ? { attachments: true } : {}) } }
            : {}),
          handler: makeHandler(entry),
        }))
      } catch (error) {
        registrationErrors.set(entry.name, error instanceof Error ? error.message : messageOf(error))
      }
    }
  }

  reRegisterCommands()

  /* Watch for external edits so file and registry stay in step without a
   * restart. Debounced: editors (and this plugin's own atomic writes) fire
   * several events per save on Windows. */
  let watchDisposer = () => {}
  /** False once the plugin unmounts: a scheduled re-arm must not resurrect the
   * watcher (or its timer) after teardown. */
  let commandsWatchDisposed = false
  /** One delayed self-re-arm may be pending after a watcher error. */
  /** @type {ReturnType<typeof setTimeout>|null} */
  let watchRearmTimer = /** @type {any} */ (null)
  function startCommandsWatch() {
    watchDisposer()
    watchDisposer = () => {}
    try {
      const watcher = watch(canonicalWatchPath(commandsDir), { persistent: false })
      // persistent:false plus unref: the watcher must never keep the dsh host
      // process alive on its own (a live uv fs_event on a since-deleted
      // directory can still wedge a drain on Windows otherwise).
      watcher.unref?.()
      /** @type {ReturnType<typeof setTimeout>|null} */
      let timer = /** @type {any} */ (null)
      watcher.on('change', () => {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          try {
            reRegisterCommands()
          } catch {
            // A mid-write directory state — the next event re-runs registration.
          }
        }, WATCH_DEBOUNCE_MS)
        // unref: the debounce must never pin the host process (a deleted
        // watched directory makes Windows fire deletion events endlessly, and
        // a ref'd timer would then wedge the drain forever).
        if (timer !== null) timer.unref?.()
      })
      // A vanished watch target (directory deleted/moved) used to be the end of
      // external-edit sync for the rest of the process life: the handler closed
      // the watcher and nothing ever rebuilt it, so a commands directory that
      // was removed and recreated went dark (saves still re-register via the
      // RPC path, hand edits did not). Stop watching the PATHOLOGICAL target,
      // then re-arm once after a beat: if the directory is really gone the
      // watch() below throws and the cycle ends in the catch; if it was
      // recreated (or the error was transient), the watcher is back.
      watcher.on('error', () => {
        watchDisposer()
        if (commandsWatchDisposed) return
        watchRearmTimer = setTimeout(() => { watchRearmTimer = null; startCommandsWatch() }, 2_000)
        watchRearmTimer.unref?.()
      })
      watchDisposer = () => {
        if (timer !== null) clearTimeout(timer)
        watcher.close()
      }
    } catch {
      // Watcher unavailable — saves still re-register synchronously via the RPC path.
    }
  }
  startCommandsWatch()

  /* ------------------------- hooks bridge reload ------------------------- */

  /**
   * Enumerate every fiber of the stock Claude-Code hooks bridge through the
   * boot-private Cordis plugin registry (`ctx.registry` — `ctx.get('loader')`
   * is the MODULE loader in this dsh build and carries no plugin entries), and
   * `runtime.name` carries each plugin's declared `export const name` — the
   * live signal for whether the bridge is actually composed in this process.
   * @returns the bridge fibers carrying an update() (may be empty; a fiber
   *   pending on a missing service still appears once its registry entry does).
   */
  function findBridgeFibers() {
    const registry = ctx.registry
    if (registry === undefined || typeof registry.entries !== 'function') return []
    const fibers = []
    try {
      for (const [, runtime] of registry.entries()) {
        // Exact-name whitelist: the stock bridge declares `name = 'hooks-claude-code'`;
        // the package-name form is tolerated in case a build registers the
        // full id. A substring match would also catch unrelated plugins
        // whose names merely contain the fragment.
        const name = String(runtime?.name ?? '')
        if (name !== 'hooks-claude-code' && name !== BRIDGE_PACKAGE) continue
        for (const fiber of runtime?.fibers ?? []) {
          if (fiber !== undefined && fiber !== null && typeof fiber.update === 'function') fibers.push(fiber)
        }
      }
    } catch {
      // A registry that vanishes mid-enumeration is a teardown race — report
      // not-mounted rather than throwing into the RPC boundary.
      return []
    }
    return fibers
  }

  /**
   * Enumerate every fiber of the stock Codex-format hooks bridge — the
   * `findBridgeFibers` twin. The plugin declares `name = 'hooks-codex'` (the
   * row id); the package-name form is tolerated for builds that register the
   * full id. A distinct whitelist on purpose: a substring match would also
   * catch the Claude bridge and report it as the Codex one.
   * @returns the Codex bridge fibers carrying an update().
   */
  function findCodexBridgeFibers() {
    const registry = ctx.registry
    if (registry === undefined || typeof registry.entries !== 'function') return []
    const fibers = []
    try {
      for (const [, runtime] of registry.entries()) {
        const name = String(runtime?.name ?? '')
        if (name !== CODEX_BRIDGE_ROW_ID && name !== CODEX_BRIDGE_PACKAGE) continue
        for (const fiber of runtime?.fibers ?? []) {
          if (fiber !== undefined && fiber !== null && typeof fiber.update === 'function') fibers.push(fiber)
        }
      }
    } catch {
      // A registry that vanishes mid-enumeration is a teardown race — report
      // not-mounted rather than throwing into the RPC boundary.
      return []
    }
    return fibers
  }

  /**
   * Restart the mounted bridge so it re-runs its load-time file read. The
   * supported path is the one the loader itself uses on config changes
   * (vendor loader `_patchContext`): `hotApplyFiberConfig` — i.e.
   * `fiber.update(config, noSave)` — is the documented "validate and apply new
   * config, then restart the plugin" entry point. Passing the fiber's original
   * row config gives a pure restart, and `noSave=true` keeps persistence hooks
   * from writing the profile patch file. The helper never throws, so a dead
   * seam is a `reloaded: false` + reason rather than an exception here; the
   * outcome reaches the panel, which claims "已生效" only when true.
   * @returns {Promise<{ mounted: any; reloaded: any; error?: any; }>}.
   */
  async function reloadBridge() {
    const fibers = findBridgeFibers()
    if (fibers.length === 0) return { mounted: false, reloaded: false }
    try {
      for (const fiber of fibers) {
        const config = fiber?.entry?.options?.config ?? fiber.config
        const outcome = await hotApplyFiberConfig(fiber, config)
        if (!outcome.applied) return { mounted: true, reloaded: false, error: outcome.reason }
      }
      // A row whose configPath points elsewhere reloads a bridge that keeps
      // reading the OTHER file: say so instead of letting the panel's green
      // "已生效" stand unrebutted.
      const { lines: patchLines } = readPatchLines(profileDir())
      const compliantRow = findBridgeRows().find(block => isInsertShapedBlock(patchLines, block))
      const declared = compliantRow === undefined ? null : bridgeConfigPathOf(patchLines, compliantRow)
      if (compliantRow !== undefined && !samePath(declared, hooksPath)) {
        ctx.logger?.warn?.(`command-hook-admin: 桥的 configPath（${declared ?? '缺省'}）与面板管理的 hooks 文件（${hooksPath}）不一致——本次保存不会生效，请在面板点「安装/修复桥」`)
      }
      return { mounted: true, reloaded: true }
    } catch (error) {
      return { mounted: true, reloaded: false, error: error instanceof Error ? error.message : messageOf(error) }
    }
  }

  /* --------------------------- hook list/write --------------------------- */

  /**
   * Flat view of active + disabled hooks for the panel, plus the bridge
   * lifecycle status the panel needs to render its install/uninstall affordances:
   * Foreign (non-command) hooks ride the list marked `foreign: true` so the
   * panel renders them as read-only rows instead of editable ones.
   * - bridgeMounted: the bridge entry is composed in this process (hot restart works);
   * - bridgeInstalled: the bridge package is a profile dependency;
   * - bridgeRowPresent: a loader-compliant (`- insert:`-shaped) bridge mount
   *   row exists in the profile patch file. Legacy bare `- id:` rows are dead
   *   text the loader drops, so they never count as present.
   * - the `codex*` twins carry the same three facts for the Codex bridge, whose
   *   row id / package / hooks file are all distinct from the Claude bridge's.
   * A freshly installed+mounted-but-not-restarted profile reports
   * installed && rowPresent && !mounted — the panel asks for one dsh restart.
   * @returns the listHooks payload.
   */
  function listHooks() {
    const activeRead = readActiveHooks(hooksPath)
    const disabledRead = readDisabledHooks(disabledPath)
    const { lines } = readPatchLines(profileDir())
    const compliantBridgeRow = findBridgeRows().find(block => isInsertShapedBlock(lines, block))
    const bridgeRowPresent = compliantBridgeRow !== undefined
    const codexBridgeRowPresent = findCodexBridgeRows().some(block => isInsertShapedBlock(lines, block))
    // The bridge reads only the row's own configPath, so a row pointing at a
    // different file makes every panel save a no-op that still reports green.
    // `configPath` is required by the bridge's schema: a row without one is
    // reported as a mismatch (null path), never as "fine".
    const bridgeConfigPath = compliantBridgeRow === undefined ? null : bridgeConfigPathOf(lines, compliantBridgeRow)
    const configPathMatches = !bridgeRowPresent
      ? true
      : bridgeConfigPath !== null && samePath(bridgeConfigPath, hooksPath)
    const fileErrors = [
      activeRead.fileError !== undefined ? `hooks.json：${activeRead.fileError}` : null,
      disabledRead.fileError !== undefined ? `hooks.disabled.json：${disabledRead.fileError}` : null,
    ].filter(Boolean)
    return {
      hooksPath,
      bridgePackage: BRIDGE_PACKAGE,
      bridgeMounted: findBridgeFibers().length > 0,
      bridgeInstalled: bridgePackageInstalled(),
      bridgeRowPresent,
      bridgeConfigPath,
      configPathMatches,
      // The Codex bridge reported through its own fields: the panel used to
      // read `codexBridgeInstalled` off this payload, which never carried it,
      // so the card fell back to "未安装" (and could never uninstall).
      codexHooksPath,
      codexBridgePackage: CODEX_BRIDGE_PACKAGE,
      codexBridgeMounted: findCodexBridgeFibers().length > 0,
      codexBridgeInstalled: codexBridgePackageInstalled(),
      codexBridgeRowPresent,
      ...(fileErrors.length > 0 ? { fileError: fileErrors.join('；') } : {}),
      hooks: [...activeRead.entries, ...disabledRead.entries],
    }
  }

  /**
   * Locate one flat entry by id across both stores.
   * @param {string} id - the entry id (`event/group/hook` or `disabled/index`).
   * @returns {{entry: any, enabled: boolean}|undefined} the entry and its store,
   *   or undefined when neither store knows the id.
   */
  function locateHook(id) {
    const { entries: active } = readActiveHooks(hooksPath)
    // foreign 条目不在可寻址之列：id 命中它们时按「不存在」拒绝（与命中
    // 已删除 id 同一条报错路径），受管动词因此绝不改写外来内容。
    const activeHit = active.find(entry => entry.id === id && entry.foreign !== true)
    if (activeHit !== undefined) return { entry: activeHit, enabled: true }
    const { entries: disabled } = readDisabledHooks(disabledPath)
    const disabledHit = disabled.find(entry => entry.id === id)
    if (disabledHit !== undefined) return { entry: disabledHit, enabled: false }
    return undefined
  }

  /**
   * Write the active hooks file from flat enabled entries (atomic).
   * Lock contract: callers run under `withFileLock(hooksPath)` — see saveHook;
   * this write is the tail of a read-modify-write that starts at the outer read.
   * @param {HookEntry[]} entries - enabled entries to persist.
   */
  function writeActiveHooks(entries) {
    const { root } = readActiveHooks(hooksPath)
    writeJsonAtomic(hooksPath, rebuildActiveHooks(root, entries))
  }

  /**
   * Write the disabled sidecar from flat disabled entries (atomic).
   * @param {ManagedHookEntry[]} entries - disabled entries to persist.
   */
  function writeDisabledHooks(entries) {
    if (entries.length === 0) {
      if (existsSync(disabledPath)) rmSync(disabledPath)
      return
    }
    writeJsonAtomic(disabledPath, {
      entries: entries.map(entry => ({
        event: entry.event,
        ...(entry.matcher !== '' ? { matcher: entry.matcher } : {}),
        command: entry.command,
        ...(entry.timeoutSec !== null ? { timeoutSec: entry.timeoutSec } : {}),
      })),
    })
  }

  /**
   * Heal a torn enable/disable migration. The two stores are written as two
   * independent atomic writes (see saveHook's rollback), but a crash BETWEEN
   * them — or a store written before the two-phase save existed — can leave the
   * SAME hook in both. The bridge runs whatever hooks.json carries, so a stale
   * disabled twin shows the hook twice in the panel and tells the user it is
   * off while it demonstrably fires. Mutations heal inside their own lock by
   * dropping the disabled twin of every enabled entry (same event, matcher and
   * command — the disabled sidecar is plugin bookkeeping, so nothing the host
   * reads is touched).
   * @returns {boolean} whether a torn duplicate was removed.
   */
  function healTornHookStores() {
    const { entries: active } = readActiveHooks(hooksPath)
    // foreign 条目不参与：sidecar 只装本插件写的 command 条目，外来钩子永远
    // 不会有 disabled 孪本，twin 键派生自 command 字段对它们也无意义。
    const managed = active.filter(entry => entry.foreign !== true)
    if (managed.length === 0) return false
    const { entries: disabled } = readDisabledHooks(disabledPath)
    const twin = (/** @type {{event: string, matcher: string, command?: string}} */ entry) =>
      `${entry.event}\u0000${entry.matcher}\u0000${entry.command}`
    const enabledKeys = new Set(managed.map(twin))
    const healed = disabled.filter(entry => !enabledKeys.has(twin(entry)))
    if (healed.length === disabled.length) return false
    writeDisabledHooks(healed)
    return true
  }

  /**
   * Upsert one hook: replace in place when `id` names an existing entry,
   * otherwise append. The enabled flag selects the target store, moving the
   * entry between them when it changed. The read-modify-write runs on the
   * shared serial queue — the same one guarding bridgeInstall/bridgeRemove —
   * so two concurrent RPCs cannot interleave their reads and silently drop
   * one update, AND under the cross-process file lock keyed on the active
   * hooks store, so a second dsh instance sharing this profile serializes
   * against it too (every other persistent store in this plugin locks its
   * read-modify-write; the hooks pair was the one writer that rode the serial
   * queue alone, and last-writer-wins across instances silently dropped the
   * other instance's hook). The disabled sidecar shares this single lock key:
   * both files are written only by this module's mutations, so one key is the
   * whole exclusion domain and no second lock ordering can exist.
   * @param {any} raw - the incoming entry ({ id?, event, matcher, command, timeoutSec, enabled }).
   * @returns the post-write listHooks payload.
   */
  async function saveHook(raw) {
    const next = normalizeHookInput(raw)
    const enabled = raw?.enabled !== false
    await enqueue(() => withFileLock(hooksPath, () => {
      assertHooksStoresWritable(hooksPath, disabledPath)
      // 撕裂自愈先行：双份残留在任何读-改-写之前摘除，下面的写入基于干净状态。
      healTornHookStores()
      const existing = typeof raw?.id === 'string' ? locateHook(raw.id) : undefined
      if (typeof raw?.id === 'string' && existing === undefined) {
        // An id the caller did NOT name an existing entry means the panel's
        // list is stale: another instance/window edited the entry away (the
        // content id changes when the content does) or deleted it. Appending
        // here would silently create a DUPLICATE (or revive a deleted hook,
        // which reloadBridge() then makes live) — deleteHook and
        // setHookEnabled both refuse an unknown id, so the edit path matches
        // them and the panel reports it instead of writing a second copy.
        throw new Error(`钩子不存在（可能已被其他窗口删除或修改）：${raw.id}`)
      }
      const { entries: active } = readActiveHooks(hooksPath)
      const { entries: disabled } = readDisabledHooks(disabledPath)
      const updated = { ...next, enabled }
      if (existing === undefined) {
        if (enabled) writeActiveHooks([...active, updated])
        else writeDisabledHooks([...disabled, updated])
      } else if (existing.enabled === enabled) {
        // raw.id 上面已验过只命中受管条目（foreign id 被 locateHook 按不存在
        // 拒绝），所以替换臂恒为受管形状——类型系统看不到这条运行时不变量，
        // 注解把它钉住，散开并集才不会产出两头都不像的杂交类型。
        if (enabled) writeActiveHooks(active.map(entry => (entry.id === raw.id ? /** @type {ManagedHookEntry} */ ({ ...entry, ...updated }) : entry)))
        else writeDisabledHooks(disabled.map(entry => (entry.id === raw.id ? /** @type {ManagedHookEntry} */ ({ ...entry, ...updated }) : entry)))
      } else if (enabled) {
        // 跨 store 迁移是两次独立的原子写：第二份失败时把第一份恢复为原内容，
        // 否则条目在两侧各留一半（一边两份、一边凭空消失），且只剩 RPC 载荷
        // 可救。回滚本身尽力而为——回滚失败时原始错误照常上抛，面板看到的
        // 仍是真实失败原因。
        const nextActive = [...active, updated]
        const nextDisabled = disabled.filter(entry => entry.id !== raw.id)
        writeActiveHooks(nextActive)
        try {
          writeDisabledHooks(nextDisabled)
        } catch (error) {
          try { writeActiveHooks(active) } catch { /* original error carries the report */ }
          throw error
        }
      } else {
        const nextActive = active.filter(entry => entry.id !== raw.id)
        const nextDisabled = [...disabled, updated]
        writeActiveHooks(nextActive)
        try {
          writeDisabledHooks(nextDisabled)
        } catch (error) {
          try { writeActiveHooks(active) } catch { /* original error carries the report */ }
          throw error
        }
      }
      }))
    const reload = await reloadBridge()
    return { ...listHooks(), reload }
  }

  /**
   * Remove one hook from whichever store holds it. Rides the shared serial
   * queue like saveHook (see above), under the same cross-process file lock
   * keyed on the active hooks store.
   * @param {string} id - the entry id.
   * @returns the post-write listHooks payload.
   */
  async function deleteHook(id) {
    await enqueue(() => withFileLock(hooksPath, () => {
      assertHooksStoresWritable(hooksPath, disabledPath)
      healTornHookStores()
      const existing = locateHook(id)
      if (existing === undefined) throw new Error(`钩子不存在：${String(id)}`)
      if (existing.enabled) {
        const { entries: active } = readActiveHooks(hooksPath)
        writeActiveHooks(active.filter(entry => entry.id !== id))
      } else {
        writeDisabledHooks(readDisabledHooks(disabledPath).entries.filter(entry => entry.id !== id))
      }
    }))
    const reload = await reloadBridge()
    return { ...listHooks(), reload }
  }

  /**
   * Toggle one hook's enabled state (move between active file and sidecar).
   * @param {string} id - the entry id.
   * @param {any} enabledArg - the enabled flag, or `{ enabled }` per the gateway's arg binding.
   * @returns the post-write listHooks payload.
   */
  async function setHookEnabled(id, enabledArg) {
    const enabled = enabledArg === true
      || (enabledArg !== null && typeof enabledArg === 'object' && enabledArg.enabled === true)
    const existing = locateHook(id)
    if (existing === undefined) throw new Error(`钩子不存在：${String(id)}`)
    if (existing.enabled === enabled) return listHooks()
    return saveHook({
      id,
      event: existing.entry.event,
      matcher: existing.entry.matcher,
      command: existing.entry.command,
      timeoutSec: existing.entry.timeoutSec,
      enabled,
    })
  }

  /* -------------------------- commands remote ---------------------------- */

  /**
   * Panel payload for the command store: every file with its live status.
   * @returns the listCommands payload.
   */
  function listCommands() {
    const commands = commandFileNames(commandsDir).map(name => {
      const entry = readCommandFile(commandsDir, name)
      return {
        ...entry,
        active: entry.enabled && entry.fileError === undefined && !registrationErrors.has(entry.name),
        conflict: registrationErrors.get(entry.name) ?? null,
      }
    })
    return { commandsDir, commands }
  }

  /**
   * Create or update one command file (rename-safe), then re-register live.
   * @param {any} raw - the incoming entry ({ originalName?, ...fields }).
   * @returns the post-write listCommands payload.
   */
  async function saveCommand(raw) {
    const entry = normalizeCommandInput(raw)
    const path = join(commandsDir, `${entry.name}.json`)
    // Write the new file BEFORE removing the old one: a failed write then
    // leaves the original command intact instead of losing both.
    // Same lock contract as saveHook: the shared serial queue only orders THIS
    // process, and two dsh instances on one profile each read the whole file
    // and write it back atomically — without the cross-process lock the second
    // rename silently discards the first save (delete-vs-save races too). One
    // lock over the directory covers save, rename (old+new paths) and delete;
    // the rename guards run inside it so the check and the rm cannot straddle
    // another instance's write.
    await enqueue(() => withFileLock(commandsDir, () => {
      /** @type {string|null} */
      let oldPath = /** @type {any} */ (null)
      if (typeof raw?.originalName === 'string' && raw.originalName !== entry.name) {
        // Trust-boundary guard on the rename path: the originalName travels
        // straight into a filesystem rm, so a value outside the registry's
        // name grammar (e.g. "../../../some/other.json") would silently reach
        // outside the command directory. Reuse the same grammar deleteCommand
        // applies to `name`.
        if (!COMMAND_NAME.test(raw.originalName)) {
          throw new Error(`原命令名称不合法：${raw.originalName}`)
        }
        oldPath = join(commandsDir, `${raw.originalName}.json`)
        if (!existsSync(oldPath)) throw new Error(`原命令文件不存在：${raw.originalName}.json`)
        if (existsSync(path)) throw new Error(`命令 ${entry.name} 已存在`)
      }
      writeJsonAtomic(path, {
        name: entry.name,
        description: entry.description,
        ...(entry.inputHint !== null ? { inputHint: entry.inputHint } : {}),
        prompt: entry.prompt,
        ...(entry.images ? { images: true } : {}),
        enabled: entry.enabled,
      })
      if (oldPath !== null) {
        // Windows EBUSY/EPERM on a fresh file is usually transient (AV scan,
        // indexer, another dsh instance mid-read), so a short synchronous retry
        // rides the same discipline as withFileLock's sleep. If it still fails,
        // the error must name the REAL state — the new file is already written,
        // so a bare EPERM would read as "save failed" while the truth is
        // "saved, but both commands now exist until the old file goes".
        /** @type {unknown} */
        let lastError
        const delays = [50, 150, 400]
        let removed = false
        // Bound is `<` on purpose: the last iteration must never reach the
        // sleep below it. With `<=` a 4th consecutive failure read delays[3]
        // === undefined and Atomics.wait's undefined timeout means +∞ — the
        // main thread (this runs inside the serial queue) froze forever and
        // the honest-error throw below was dead code.
        for (let attempt = 0; attempt < delays.length; attempt++) {
          try { rmSync(oldPath); removed = true; break } catch (error) { lastError = error }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt])
        }
        if (!removed) {
          throw new Error(`新命令「${entry.name}」已保存，但旧文件删除失败（${messageOf(lastError)}）：${oldPath} 仍存在，新旧两个命令当前并存——请关闭占用该文件的程序后手动删除`)
        }
      }
      return null
    }))
    reRegisterCommands()
    return listCommands()
  }

  /**
   * Delete one command file and re-register live.
   * @param {any} nameArg - the command name, or `{ name }` per the gateway's arg binding.
   * @returns the post-write listCommands payload.
   */
  async function deleteCommand(nameArg) {
    const name = typeof nameArg === 'string'
      ? nameArg
      : (nameArg !== null && typeof nameArg === 'object' && typeof nameArg.name === 'string' ? nameArg.name : '')
    if (!COMMAND_NAME.test(name)) throw new Error('命令名称不合法')
    const path = join(commandsDir, `${name}.json`)
    // Same lock contract as saveCommand (see above).
    await enqueue(() => withFileLock(commandsDir, () => {
      if (!existsSync(path)) throw new Error(`命令文件不存在：${name}.json`)
      rmSync(path)
      return null
    }))
    reRegisterCommands()
    return listCommands()
  }

  /* ----------------------- bridge package lifecycle ---------------------- */

  /**
   * Whether the stock bridge package is a dependency of the profile.
   * @returns true when present in the profile manifest dependencies.
   */
  function bridgePackageInstalled() {
    return profileDependencyInstalled(profileDir(), BRIDGE_PACKAGE)
  }

  /**
   * Whether the Codex bridge package is a dependency of the profile.
   * @returns true when present in the profile manifest dependencies.
   */
  function codexBridgePackageInstalled() {
    return profileDependencyInstalled(profileDir(), CODEX_BRIDGE_PACKAGE)
  }

  /**
   * Find the profile patch blocks that mount the stock bridge.
   * @returns array of { index, endIndex } block spans.
   */
  function findBridgeRows() {
    const { lines } = readPatchLines(profileDir())
    return topLevelBlocks(lines).filter(block => isBridgeBlock(lines, block))
  }

  /**
   * Find the profile patch blocks that mount the Codex bridge.
   * @returns array of { index, endIndex } block spans.
   */
  function findCodexBridgeRows() {
    const { lines } = readPatchLines(profileDir())
    return topLevelBlocks(lines).filter(block => isCodexBridgeBlock(lines, block))
  }

  /**
   * Install the stock hooks bridge into the profile: `pnpm add` the package
   * when it is not a dependency yet, then author the mount row in
   * `cordis.patch.yml` pointing `configPath` at this panel's hooks file. The
   * row composes at the next dsh boot — the panel reports the restart need
   * instead of pretending the bridge is live already. Rides the shared
   * serial queue: package.json and the patch file are written by
   * pluginAdmin / mcpAdmin too.
   * @returns {Promise<{ [key: string]: any; ok: any; action: any; output?: any; }>}.
   */
  async function bridgeInstall() {
    if (runPnpm === null) throw new Error('command-hook-admin: bridgeInstall requires the host pnpm runner')
    return enqueue(async () => {
      const dep = await ensureProfileDependency(profileDir(), BRIDGE_PACKAGE, runPnpm, reconcileBundles, harnessLockstepVersion(profileDir()))
      const action = dep.state === 'installed' ? 'installed' : 'already-installed'
      const output = dep.output
      // One critical section for the whole decision + write: the compliance
      // check, the row repair and the row authoring must all see (and replace)
      // the same revision of the file, or a concurrent instance's edit is
      // either judged against stale lines or silently overwritten.
      const row = mutateProfilePatch(profileDir(), (lines) => {
        const bridgeBlocks = topLevelBlocks(lines).filter(block => isBridgeBlock(lines, block))
        const compliantRow = bridgeBlocks.find(block => isInsertShapedBlock(lines, block))
        if (compliantRow !== undefined) {
          // A compliant row that points at ANOTHER file (hand-mounted before
          // this panel existed) silently no-ops every save the panel makes.
          // Install is the user's explicit "mount it for THIS panel" gesture,
          // so it repairs the path in place — the row keeps its shape and
          // every other line.
          const declared = bridgeConfigPathOf(lines, compliantRow)
          if (samePath(declared, hooksPath)) return { value: 'present' }
          return { next: rewriteBridgeConfigPath(lines, compliantRow, hooksPath), value: 'config-path-repaired' }
        }
        // Drop every legacy bare bridge row (the loader ignores them; they
        // only mislead the panel into claiming a mount exists), then author
        // the compliant insert-shaped row.
        const drop = new Set()
        for (const block of topLevelBlocks(lines)) {
          if (isBridgeBlock(lines, block)) {
            for (let i = block.index; i < block.endIndex; i++) drop.add(i)
          }
        }
        const kept = lines.filter((_, i) => !drop.has(i))
        // The file may carry a header comment plus a '[]' placeholder (an
        // empty YAML list) — a complete document that must be replaced, not
        // appended after (same trap the mcpAdmin upsert documents; see
        // appendTopLevelBlocks).
        return {
          next: appendTopLevelBlocks(kept, [bridgeRowLines(hooksPath)]),
          value: bridgeBlocks.length > 0 ? 'upgraded' : 'inserted',
        }
      }).value
      return { ok: true, action, row, ...(output !== '' ? { output } : {}), ...listHooks() }
    })
  }

  /**
   * Uninstall the stock hooks bridge: drop every bridge mount row from the
   * profile patch file, then `pnpm remove` the package when it is a
   * dependency. The change composes at the next dsh boot.
   * @returns {Promise<{ [key: string]: any; ok: any; action: any; rowsRemoved: any; output?: any; }>}.
   */
  async function bridgeRemove() {
    if (runPnpm === null) throw new Error('command-hook-admin: bridgeRemove requires the host pnpm runner')
    return enqueue(async () => {
      // The count that decides whether to write, the removal itself and the
      // write all see one revision of the file (see mutateProfilePatch); the
      // count is taken BEFORE the rows go away, which is what the panel reports.
      const rowsRemoved = mutateProfilePatch(profileDir(), (lines) => {
        const drop = new Set()
        let matched = 0
        for (const block of topLevelBlocks(lines)) {
          if (isBridgeBlock(lines, block)) {
            matched += 1
            for (let i = block.index; i < block.endIndex; i++) drop.add(i)
          }
        }
        if (matched === 0) return { value: 0 }
        // Lines, not joined text: when the bridge row is the file's only
        // content (the ordinary shape on a fresh profile — dsh's own bundle
        // selection writes the profile manifest, not this file) the remainder
        // is blank/comment-only. writePatchHoldingLock normalizes LINES to a
        // real empty sequence (`[]`) via patchLinesToText; joined text bypasses
        // that and persists `"\n"`, which yaml.load reads as undefined and dsh
        // refuses to boot ("must be a top-level YAML array"). Same trap
        // mcpAdmin's remove fixed in v1.27.15.
        const next = lines.filter((_, i) => !drop.has(i))
        return { next, value: matched }
      }).value
      let output = ''
      let action = 'row-removed'
      if (bridgePackageInstalled()) {
        output = await runPnpm(profileDir(), ['remove', BRIDGE_PACKAGE])
        action = 'uninstalled'
        if (reconcileBundles !== null) reconcileBundles()
      }
      return { ok: true, action, rowsRemoved, ...(output !== '' ? { output } : {}), ...listHooks() }
    })
  }

  /* ----------------------- codex bridge package lifecycle ----------------- */

  /**
   * Install the Codex-format hooks bridge into the profile: `pnpm add` the
   * package when it is not a dependency yet, then author the mount row in
   * `cordis.patch.yml` pointing `configPath` at `<dshHome>/hooks.codex.json`.
   * Mirror of `bridgeInstall` (Claude Code-format) — same `- insert:`
   * wrapper shape, same id-targeted drop of legacy bare rows, same shared
   * serial queue.
   *
   * @returns {Promise<{ ok: any; action: any; row?: any; output?: any; codexHooksPath: any; }>}.
   */
  async function codexBridgeInstall() {
    if (runPnpm === null) throw new Error('command-hook-admin: codexBridgeInstall requires the host pnpm runner')
    return enqueue(async () => {
      const dep = await ensureProfileDependency(profileDir(), CODEX_BRIDGE_PACKAGE, runPnpm, reconcileBundles, harnessLockstepVersion(profileDir()))
      const action = dep.state === 'installed' ? 'installed' : 'already-installed'
      const output = dep.output
      const row = mutateProfilePatch(profileDir(), (lines) => {
        const codexBlocks = topLevelBlocks(lines).filter(block => isCodexBridgeBlock(lines, block))
        if (codexBlocks.some(block => isInsertShapedBlock(lines, block))) return { value: 'present' }
        // Drop every legacy bare Codex bridge row, then author the compliant
        // insert-shaped one — all against the revision this write replaces.
        const drop = new Set()
        for (const block of codexBlocks) {
          for (let i = block.index; i < block.endIndex; i++) drop.add(i)
        }
        const kept = lines.filter((_, i) => !drop.has(i))
        return {
          next: appendTopLevelBlocks(kept, [codexBridgeRowLines(codexHooksPath)]),
          value: codexBlocks.length > 0 ? 'upgraded' : 'inserted',
        }
      }).value
      return { ok: true, action, row, codexHooksPath, ...(output !== '' ? { output } : {}) }
    })
  }

  /**
   * Uninstall the Codex-format hooks bridge: drop every Codex bridge mount
   * row from the profile patch file, then `pnpm remove` the package when
   * it is a dependency. Mirror of `bridgeRemove` (Claude Code-format).
   *
   * @returns {Promise<{ ok: any; action: any; rowsRemoved: any; output?: any; }>}.
   */
  async function codexBridgeRemove() {
    if (runPnpm === null) throw new Error('command-hook-admin: codexBridgeRemove requires the host pnpm runner')
    return enqueue(async () => {
      // Mirror of bridgeRemove: one critical section, count taken before the
      // rows are dropped (the panel reports how many were removed).
      const rowsRemoved = mutateProfilePatch(profileDir(), (lines) => {
        const drop = new Set()
        let matched = 0
        for (const block of topLevelBlocks(lines)) {
          if (isCodexBridgeBlock(lines, block)) {
            matched += 1
            for (let i = block.index; i < block.endIndex; i++) drop.add(i)
          }
        }
        if (matched === 0) return { value: 0 }
        // Lines, not joined text — same normalization contract as bridgeRemove
        // (see there): an empty remainder must reach disk as `[]`, not `"\n"`.
        const next = lines.filter((_, i) => !drop.has(i))
        return { next, value: matched }
      }).value
      let output = ''
      let action = 'row-removed'
      if (codexBridgePackageInstalled()) {
        output = await runPnpm(profileDir(), ['remove', CODEX_BRIDGE_PACKAGE])
        action = 'uninstalled'
        if (reconcileBundles !== null) reconcileBundles()
      }
      return { ok: true, action, rowsRemoved, ...(output !== '' ? { output } : {}) }
    })
  }

  /* ------------------------------ service -------------------------------- */

  const service = {
    listCommands,
    saveCommand,
    deleteCommand,
    listHooks,
    saveHook,
    deleteHook,
    setHookEnabled,
    bridgeInstall,
    bridgeRemove,
    codexBridgeInstall,
    codexBridgeRemove,
  }

  const binding = Object.freeze({ service, serviceKey: SERVICE_KEY, namespace: NAMESPACE })
  Object.defineProperty(service, 'typertRemote', { value: binding, enumerable: false })
  auditService(service, NAMESPACE, options.audit)
  ctx.effect(() => { ctx.provide(SERVICE_KEY, service) }, 'plugin-admin/commandHooks: provide')

  // Unload cascade: stop watching and drop every live registration. The
  // disposed flag + re-arm timer cleanup close what watchDisposer cannot see
  // (a self-re-arm scheduled by a watcher error moments before unload).
  ctx.effect(() => () => {
    commandsWatchDisposed = true
    if (watchRearmTimer !== null) clearTimeout(watchRearmTimer)
    watchRearmTimer = null
    watchDisposer()
    for (const dispose of commandDisposers) {
      try {
        dispose()
      } catch {
        // Registry already gone with the tree.
      }
    }
    commandDisposers = []
  }, 'plugin-admin/command-hooks: teardown')

  return commandHookInvocations()
}

/**
 * The `commandHookAdmin` invocation descriptors. The typert registry allows
 * ONE registration per package name, so these are returned to the host half
 * (dsh-plugin-admin registers a single unified descriptor for all its
 * namespaces) instead of being registered here.
 * @returns the invocation descriptor array for the unified registration.
 */
export function commandHookInvocations() {
  return invocationsFor(NAMESPACE)
}
