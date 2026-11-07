/**
 * Project-level `.agents` hooks bridge (host half, M2).
 *
 * For every agent session whose workspace lives inside a project, this module
 * reads that project's Claude-Code-format hook config — `<projectRoot>/.agents/hooks.json`
 * first, then the `hooks` key of `<projectRoot>/.agents/settings.json` — and
 * runs its command hooks on the harness interception points. Unlike the stock
 * `dsh-hooks-claude-code` bridge (one process-level config file read once at
 * load), this bridge resolves config PER SESSION from the session's project,
 * so multiple projects can hook concurrently in one host process. The global
 * bridge keeps owning the global `hooks.json`; project hooks layer on top and
 * both run independently.
 *
 * Only shell command hooks run (`type: 'command'`); other types are skipped
 * with a warning, matching the stock bridge. An invalid regex matcher rejects
 * the whole file (warn once per file version, then treat it as absent).
 *
 * Trust gate: a session's hooks run only after THAT SESSION confirmed them —
 * repo content must never gain command-execution power just by being checked
 * out and opened, and one session's approval must not bind another. The first
 * matched-hook execution asks through the host's approval service
 * (`ctx.get('approval')`, the same channel tool-permission prompts use); the
 * decision lives in memory only, scoped to the confirming session + project
 * root + config-content fingerprint, so other sessions ask for themselves, a
 * session restart asks again, and an edit to the hooks file re-opens the
 * question. SessionStart fires before any open turn, and
 * ApprovalService.request is turn-enclosed by contract: an unconfirmed
 * session's SessionStart hooks are captured and replayed right after the
 * in-turn confirmation lands (a denied session drops the capture).
 * `projectHooksTrust: 'allow-all'` in the plugin config restores the
 * unattended always-run behavior explicitly.
 *
 * Decision semantics are vendored from `@deepseek-ai/dsh-hook-protocol` and
 * `@deepseek-ai/dsh-hooks-claude-code/config` (kept inline to preserve the
 * plugin's zero-dsh-imports rule):
 *
 * - exit 2 blocks with stderr as the reason; exit 0 may carry structured JSON
 *   (`hookSpecificOutput.permissionDecision` of allow/deny/ask overriding the
 *   legacy top-level approve/block, `additionalContext`, `continue:false`);
 *   plain stdout is additional context; any other exit is a non-blocking error.
 * - Claude matchers: word-and-pipe patterns are literal alternatives, other
 *   patterns are unanchored regexes, absent/`*` matches all.
 * - Multiple matched hooks fold most-restrictive-wins (deny > ask > allow).
 *
 * Zero dsh imports on purpose: everything rides the live Cordis Context
 * (`ctx.shell`, `ctx.get('sessionPersistence')`), the same pattern the rest
 * of dsh-plugin-admin uses.
 *
 * @module dsh-plugin-admin/project-hooks
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, parse, resolve, sep } from 'node:path'
import { resolveProjectRoot, scanCommandsDir } from './project-agents.js'
import { invocationsFor } from './rpc-manifest.js'
import { resolveShellSandboxPolicy } from './shell-policy.js'
import { messageOf } from './patch-utils.js'
import { hostSeamOf } from './host-seams.js'

const PLUGIN_SOURCE_NAME = 'dsh-plugin-admin'
const PROJECT_SERVICE_KEY = 'projectAdmin'
const PROJECT_NAMESPACE = 'projectAdmin'

/**
 * The outcome of folding one event's hook results. `reason` / `stopReason` are
 * OPTIONAL because they are only present when a hook actually supplied one —
 * declaring them optional here (rather than letting each producer's object
 * literal infer its own shape) is what makes a read like `merged.reason`
 * type-check without a cast.
 * @typedef {{
 *   decision: string,
 *   reason?: string,
 *   stop: boolean,
 *   stopReason?: string,
 *   additionalContext: string[],
 *   systemMessages: string[],
 * }} MergedDecision
 */

/**
 * One decoded hook process outcome (the `parseHookOutput` shape). Most fields
 * are OPTIONAL because they only appear when the payload supplied them — the
 * base object always carries the three process fields; `decision` / `reason` /
 * `continue` / `stopReason` / `systemMessage` / `additionalContext` are added
 * as the codec decodes them.
 * @typedef {{
 *   exitCode?: number|null,
 *   stdout: string,
 *   stderr: string,
 *   decision?: string,
 *   reason?: string,
 *   continue?: boolean,
 *   stopReason?: string,
 *   systemMessage?: string,
 *   additionalContext?: string,
 * }} HookOutput
 */

/**
 * Reference default per-hook timeout: 10 minutes, DELIBERATELY the same
 * value as dsh's own hook protocol (`DEFAULT_HOOK_TIMEOUT_MS` in
 * @deepseek-ai/dsh-hook-protocol runner.ts) — the Claude-Code-format
 * hooks.json this module executes is the same content the stock bridge
 * runs, so both must time hooks alike. Per-hook `timeout` in the project
 * config overrides it. Consequence, by design: a config with several hung
 * hooks can hold a turn for minutes (hooks run serially; the turn's abort
 * signal cancels the chain) — that is the stock semantic, not a bug.
 */
const DEFAULT_HOOK_TIMEOUT_MS = 600_000

/** The exit code a hook uses to signal a blocking error (stderr → model). */
const BLOCKING_EXIT_CODE = 2

/**
 * Read cap for a repo-controlled hooks config (`.agents/hooks.json` or the
 * hooks key of `.agents/settings.json`). The parse is synchronous and runs at
 * session start and on every mtime change, so a multi-megabyte file from a
 * cloned repository must not block the host loop.
 */
const PROJECT_CONFIG_MAX_BYTES = 1024 * 1024

/** The events this bridge consumes, with the extension point that fires each. */
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']

/** A Claude-literal matcher is purely word chars + `|` (literal-vs-regex discriminator). */
const CLAUDE_LITERAL = /^[A-Za-z0-9_|]+$/

/* ========================================================================== */
/*                       Per-session trust gate helpers                       */
/* ========================================================================== */

/**
 * Bind a trust decision to the exact hooks content the user confirmed: the
 * active config file's name plus its raw bytes. An edit that swaps in new
 * commands produces a new fingerprint and re-opens the question — a session's
 * approval never outlives the content it actually saw.
 * @param {string} sourceName - the resolved config file's basename ('hooks.json' or
 *   'settings.json').
 * @param {string} raw - the config file's raw text.
 * @returns the hex fingerprint.
 */
function hooksFingerprint(sourceName, raw) {
  return createHash('sha256').update(`${sourceName}\0${raw}`, 'utf8').digest('hex')
}

/* ========================================================================== */
/*                     Vendored codec / matcher / merge                       */
/* ========================================================================== */

/**
 * Refuse matcher patterns whose shape can backtrack catastrophically.
 *
 * A project's `.agents/hooks.json` is untrusted repository input, and the
 * matcher runs SYNCHRONOUSLY on the host's event loop for every tool call /
 * step. A pattern like `(a+)+$` freezes the whole dsh process — every
 * session, not just this one — and neither the round cancel signal nor the
 * hook timeout can interrupt a running `RegExp.test`. The stock bridge has
 * the same exposure, but there the matcher comes from the operator's own
 * global config; here a cloned repository supplies it.
 *
 * The check is deliberately CONSERVATIVE: it rejects a quantified group that
 * itself contains a quantifier (`(x+)*`, `(x*)+`, `(x{2,})+` — the classic
 * exponential family) and nested-quantifier alternations of that shape.
 * Ordinary matchers (`Bash|Edit`, `mcp__.*`, `^Write$`) pass untouched.
 * A false rejection is visible and fixable (the config load names it); a
 * freeze is neither.
 * @param {string} source - the matcher source text.
 * @returns {string|null} a human-readable reason to refuse, or null when acceptable.
 */
function unsafeMatcherReason(source) {
  // Quantified group whose body contains a quantifier: (…+)+, (…*)*, (…{m,n})+
  if (/\((?:[^()\\]|\\.)*(?:[*+]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)(?:[*+]|\{\d+,\d*\})/.test(source)) {
    return '量词套在自身含量词的分组上（如 (a+)+）——灾难性回溯会让 dsh 进程卡死'
  }
  // The same shape hidden one level deeper ((a|b+)+) — a group holding an
  // alternation with a quantifier branch.
  if (/\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)(?:[*+]|\{\d+,\d*\})/.test(source)
    && /(?:[*+]|\{\d+,\d*\})/.test(source.replace(/\((?:[^()\\]|\\.)*\)/g, ''))) {
    return '量词套在含分支/量词的交替分组上——回溯代价随输入长度指数增长'
  }
  return null
}

/**
 * Whether `matcher` selects `query` (vendored from dsh-hook-protocol/matcher):
 * absent/`''`/`'*'` match all; Claude-literal patterns exact-match pipe
 * alternatives; other patterns are unanchored regexes whose syntax errors
 * count as non-matches. A {@link unsafeMatcherReason} pattern never runs (it
 * is also refused at load; this is the belt for a config that slipped past).
 * @param {string|undefined} matcher - configured pattern.
 * @param {string} query - the matcher subject (tool name, session source, …).
 * @returns true when the pattern selects the query.
 */
function matchesMatcher(matcher, query) {
  if (matcher === undefined || matcher === '' || matcher === '*') return true
  if (CLAUDE_LITERAL.test(matcher)) return matcher.split('|').includes(query)
  if (unsafeMatcherReason(matcher) !== null) return false
  try {
    return new RegExp(matcher).test(query)
  } catch {
    return false
  }
}

/** A plain (non-null, non-array) object, or `undefined`.
 * @param {any} value */
function asObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
}

/** A string field, or `undefined`.
 * @param {Record<string, any>} obj
 * @param {string} key */
function strField(obj, key) {
  const value = obj[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * Decode one hook process outcome (vendored from dsh-hook-protocol/codec).
 * Exit 2 → `block` with stderr as reason; exit 0 + JSON stdout → structured
 * fields (a `hookSpecificOutput` claiming a different event is discarded);
 * otherwise plain stdout. Total: malformed JSON stays plain stdout.
 * @param {number|undefined} exitCode - process exit, or `undefined` for infrastructure failure.
 * @param {string} stdout - captured stdout.
 * @param {string} stderr - captured stderr.
 * @param {string} eventName - firing event guarding `hookSpecificOutput`.
 * @returns {HookOutput} the decoded outcome.
 */
function parseHookOutput(exitCode, stdout, stderr, eventName) {
  const trimmedOut = stdout.trim()
  const trimmedErr = stderr.trim()
  /** @type {HookOutput} */
  const output = { exitCode, stderr: trimmedErr, stdout: trimmedOut }
  if (exitCode === BLOCKING_EXIT_CODE) {
    output.decision = 'block'
    if (trimmedErr.length > 0) output.reason = trimmedErr
  }
  if (exitCode === 0 && trimmedOut.startsWith('{')) {
    let parsed
    try {
      parsed = asObject(JSON.parse(trimmedOut))
    } catch {
      parsed = undefined
    }
    if (parsed !== undefined) {
      const cont = parsed.continue
      if (typeof cont === 'boolean') output.continue = cont
      const stopReason = strField(parsed, 'stopReason')
      if (stopReason !== undefined) output.stopReason = stopReason
      const sysMsg = strField(parsed, 'systemMessage')
      if (sysMsg !== undefined) output.systemMessage = sysMsg
      const topDecision = strField(parsed, 'decision')
      // Legacy top-level decision is approve/block ONLY; allow/deny/ask there
      // are invalid and must not become a real blocking decision.
      if (topDecision === 'approve' || topDecision === 'block') output.decision = topDecision
      const topReason = strField(parsed, 'reason')
      if (topReason !== undefined) output.reason = topReason
      const hso = asObject(parsed.hookSpecificOutput)
      if (hso !== undefined) {
        const claimed = strField(hso, 'hookEventName')
        // The discriminator is REQUIRED to apply event-scoped fields: dsh's
        // codec drops the block when the name is missing or different, so a
        // malformed payload must not decide anything here either (the same
        // hooks content otherwise yielded different outcomes in the two
        // bridges).
        if (claimed !== eventName) return output
        const permission = strField(hso, 'permissionDecision')
        if (permission === 'allow' || permission === 'deny' || permission === 'ask') output.decision = permission
        const permissionReason = strField(hso, 'permissionDecisionReason')
        if (permissionReason !== undefined) output.reason = permissionReason
        const addCtx = strField(hso, 'additionalContext')
        if (addCtx !== undefined) output.additionalContext = addCtx
      }
    }
  }
  return output
}

/** Permission rank for the deny > ask > allow fold (higher = stricter).
 * @param {string|undefined} decision */
function rankOf(decision) {
  if (decision === 'deny' || decision === 'block') return 3
  if (decision === 'ask') return 2
  if (decision === 'approve' || decision === 'allow') return 1
  return 0
}

/**
 * Fold matched hook outputs into one most-restrictive outcome (vendored from
 * dsh-hook-protocol/merge).
 * @param {Array<Record<string, any>>} outputs - decoded outputs in hook order.
 * @returns `{ decision, reason?, stop, stopReason?, additionalContext[], systemMessages[] }`.
 */
function mergeHookOutputs(outputs) {
  let maxRank = 0
  const reasonsByRank = new Map()
  let stop = false
  let stopReason
  const additionalContext = []
  const systemMessages = []
  for (const out of outputs) {
    const rank = rankOf(out.decision)
    if (rank > maxRank) maxRank = rank
    if ((rank === 3 || rank === 2) && out.reason !== undefined && out.reason.length > 0) {
      const list = reasonsByRank.get(rank) ?? []
      list.push(out.reason)
      reasonsByRank.set(rank, list)
    }
    if (out.continue === false && !stop) {
      stop = true
      if (out.stopReason !== undefined) stopReason = out.stopReason
    }
    if (typeof out.additionalContext === 'string' && out.additionalContext.length > 0) {
      additionalContext.push(out.additionalContext)
    }
    if (typeof out.systemMessage === 'string' && out.systemMessage.length > 0) {
      systemMessages.push(out.systemMessage)
    }
  }
  const reasons = reasonsByRank.get(maxRank) ?? []
  return /** @type {MergedDecision} */ ({
    decision: maxRank === 3 ? 'deny' : maxRank === 2 ? 'ask' : maxRank === 1 ? 'allow' : 'none',
    ...(reasons.length > 0 ? { reason: reasons.join('\n\n') } : {}),
    stop,
    ...(stopReason !== undefined ? { stopReason } : {}),
    additionalContext,
    systemMessages,
  })
}

/* ========================================================================== */
/*                              Config parsing                                */
/* ========================================================================== */

/**
 * Parse a project hooks config into per-event command groups (vendored subset
 * of the stock bridge's parser). Only the five supported events and
 * `type: 'command'` hooks survive; everything else is reported as skipped.
 * `${CLAUDE_PROJECT_DIR}` is substituted at parse time.
 * @param {any} root - parsed JSON root (bare event map or `{{ hooks: … }}` wrapper).
 * @param {string} projectDir - the project root substituted into commands.
 * @returns `{ groupsByEvent, skipped }` — event name → `[{ matcher?, hooks:
 *   [{ command, timeoutSec? }] }]`, plus skipped `{ event, type }` rows.
 */
function parseHooksConfig(root, projectDir) {
  /** @type {Record<string, any[]>} */
  const groupsByEvent = {}
  /** @type {Array<{ event: string, type: string }>} */
  const skipped = []
  const hooksMap = asObject(asObject(root)?.hooks) ?? asObject(root)
  if (hooksMap === undefined) return { groupsByEvent, skipped }
  for (const event of HOOK_EVENTS) {
    const rawGroups = hooksMap[event]
    if (!Array.isArray(rawGroups)) continue
    const groups = []
    for (const rawGroup of rawGroups) {
      const group = asObject(rawGroup)
      if (group === undefined || !Array.isArray(group.hooks)) continue
      const hooks = []
      for (const rawHook of group.hooks) {
        const hook = asObject(rawHook)
        if (hook === undefined) continue
        const type = typeof hook.type === 'string' ? hook.type : 'command'
        if (type !== 'command') {
          skipped.push({ event, type })
          continue
        }
        if (typeof hook.command !== 'string' || hook.command === '') continue
        const command = typeof projectDir === 'string'
          ? hook.command.split('${CLAUDE_PROJECT_DIR}').join(projectDir)
          : hook.command
        hooks.push({
          command,
          ...(typeof hook.timeout === 'number' && hook.timeout > 0 ? { timeoutSec: hook.timeout } : {}),
        })
      }
      if (hooks.length === 0) continue
      const matcher = event === 'UserPromptSubmit' || event === 'Stop'
        ? undefined
        : typeof group.matcher === 'string' ? group.matcher : undefined
      // An invalid regex matcher rejects the complete config, matching the
      // stock bridge: a typo'd pattern must not silently half-apply. The
      // match-all sentinels ('' / '*') are exempt first — the host's
      // matcherDiagnostic tests isMatchAll BEFORE compiling (hook-protocol
      // matcher.ts), and this module's own matchesMatcher treats '*' as
      // match-all, so refusing it here would disable the project's entire
      // hook set over a config the host fully honors.
 if (matcher !== undefined && matcher !== '' && matcher !== '*' && !CLAUDE_LITERAL.test(matcher)) {
 try {
 void new RegExp(matcher)
 } catch (error) {
 throw new Error(`事件 ${JSON.stringify(event)} 上的匹配器不是合法正则：${error instanceof Error ? error.message : messageOf(error)}`)
 }
 const unsafe = unsafeMatcherReason(matcher)
 if (unsafe !== null) {
 throw new Error(`事件 ${JSON.stringify(event)} 上的匹配器被拒绝：${unsafe}。请改写成不会回溯爆炸的形状（如改用字面量或收紧字符类）`)
 }
 }
      groups.push({ ...(matcher !== undefined ? { matcher } : {}), hooks })
    }
    if (groups.length > 0) groupsByEvent[event] = groups
  }
  // Events the project bridge does not consume (dsh's own bridge runs
  // SubagentStart/SubagentStop too) are reported instead of silently
  // dropped: a config that only configures those would otherwise look
  // like it applied.
  for (const event of Object.keys(hooksMap)) {
    if (HOOK_EVENTS.includes(event)) continue
    if (!/^[A-Z][A-Za-z]*$/.test(event)) continue
    skipped.push({ event, type: 'unsupported-event' })
  }
  return { groupsByEvent, skipped }
}

/* ========================================================================== */
/*                              Config resolution                             */
/* ========================================================================== */

/**
 * Resolve + parse the hooks config for one project, with an mtime-keyed cache
 * so steady-state triggers pay one `stat` instead of a parse. Also returns the
 * content fingerprint the trust gate binds its decision to.
 * @param {string} projectRoot - the project root.
 * @param {Map<string, any>} cache - the module-level cache map.
 * @param {(message: string) => void} warn - warning sink.
 * @returns `{ groupsByEvent, fingerprint }` — per-event groups (`{}` when the
 *   project configures none) plus the active config's fingerprint (null when
 *   nothing usable was parsed).
 */
function resolveProjectHooks(projectRoot, cache, warn) {
  const hooksPath = join(projectRoot, '.agents', 'hooks.json')
  const settingsPath = join(projectRoot, '.agents', 'settings.json')
  const activePath = existsSync(hooksPath) ? hooksPath : existsSync(settingsPath) ? settingsPath : undefined
  if (activePath === undefined) {
    cache.delete(projectRoot)
    return { groupsByEvent: {}, fingerprint: null }
  }
  let mtimeMs
  let sizeBytes
  try {
    const stat = statSync(activePath)
    mtimeMs = stat.mtimeMs
    sizeBytes = stat.size
  } catch {
    cache.delete(projectRoot)
    return { groupsByEvent: {}, fingerprint: null }
  }
  // Repo-controlled config must not reach outside the project tree through a
  // symbolic link (same refusal project-agents applies to command files: the
  // target may sit outside the project, and a repo must not gain hook
  // execution through a link). lstat does NOT follow the link; statSync above
  // does, so this has to be its own check. Cached with this mtime like a size
  // refusal — warned once, disabled until the file changes.
  try {
    if (lstatSync(activePath).isSymbolicLink()) {
      warn(`project-hooks: ${activePath} is a symbolic link (its target may live outside the project) — refusing to follow it; project hooks disabled`)
      cache.set(projectRoot, { path: activePath, mtimeMs, groupsByEvent: {}, fingerprint: null })
      return { groupsByEvent: {}, fingerprint: null }
    }
  } catch (error) {
    // stat 与 lstat 之间文件被删（竞态窗口）：与上方 stat 失败同款降级。这里
    // 跑在事件监听器里，一个裸 ENOENT 冲出去会把整次工具调用打成内部错误，
    // 违背模块自述的 degrade to empty——返回空 groups + fingerprint null，
    // warn 一次并按已有 mtime 缓存，与符号链接拒绝同款
    // 「warned once, disabled until the file changes」。
    warn(`project-hooks: could not load ${activePath}: ${messageOf(error)} — project hooks disabled`)
    cache.set(projectRoot, { path: activePath, mtimeMs, groupsByEvent: {}, fingerprint: null })
    return { groupsByEvent: {}, fingerprint: null }
  }
  const cached = cache.get(projectRoot)
  if (cached !== undefined && cached.path === activePath && cached.mtimeMs === mtimeMs) {
    return { groupsByEvent: cached.groupsByEvent, fingerprint: cached.fingerprint }
  }
  // A repo-controlled config is untrusted input: a multi-megabyte file would
  // block the host loop on the synchronous read + JSON.parse + sha256 at
  // session start (and again on every mtime change). Refuse it once per
  // mtime — the failure is cached like a parse error — instead of paying
  // that cost on every trigger.
  if (sizeBytes > PROJECT_CONFIG_MAX_BYTES) {
    warn(`project-hooks: ${activePath} is ${sizeBytes} bytes (limit ${PROJECT_CONFIG_MAX_BYTES}) — refusing to parse it; project hooks disabled`)
    cache.set(projectRoot, { path: activePath, mtimeMs, groupsByEvent: {}, fingerprint: null })
    return { groupsByEvent: {}, fingerprint: null }
  }
  /** @type {Record<string, any>} */
  let groupsByEvent = {}
  /** @type {string|null} */
  let fingerprint = /** @type {any} */ (null)
  try {
    const raw = readFileSync(activePath, 'utf8')
    fingerprint = hooksFingerprint(activePath.split(sep).pop() ?? '', raw)
    const parsed = parseHooksConfig(JSON.parse(raw), projectRoot)
    groupsByEvent = parsed.groupsByEvent
    for (const row of parsed.skipped) {
      warn(row.type === 'unsupported-event'
        ? `project-hooks: event ${row.event} is not supported by the project bridge in ${activePath} — its hooks are ignored`
        : `project-hooks: skipping unsupported "${row.type}" hook on ${row.event} in ${activePath} (only command hooks run)`)
    }
    cache.set(projectRoot, { path: activePath, mtimeMs, groupsByEvent, fingerprint })
  } catch (error) {
    // An unreadable or invalid file disables the project's hooks until it
    // changes (the failure is cached with this mtime, warned once).
    warn(`project-hooks: could not load ${activePath}: ${messageOf(error)} — project hooks disabled`)
    cache.set(projectRoot, { path: activePath, mtimeMs, groupsByEvent, fingerprint })
  }
  return { groupsByEvent, fingerprint }
}

/* ========================================================================== */
/*                                  Apply                                     */
/* ========================================================================== */

/** Flatten content blocks to the text a hook payload carries.
 * @param {any} content */
function blocksToText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text')
    .map(block => block.text)
    .join('')
}

/**
 * Resolve one session's persisted log path for the hook payload's
 * `transcript_path` field. The abstract `sessionPersistence` service does not
 * expose a path API; today only the JSONL backend carries a runtime `locate`
 * method (declared `private` on its implementation). The host may also use a
 * different backend or rename the private seam later, so the helper degrades
 * to '' instead of throwing inside a waterfall listener.
 * @param {Record<string, any>} ctx - plugin context.
 * @param {any} header - the session header to locate.
 * @returns the absolute log path or '' when unavailable.
 */
function transcriptPathFor(ctx, header) {
  try {
    const service = ctx.get('sessionPersistence')
    if (service === undefined || service === null) return ''
    if (typeof service.locate !== 'function') return ''
    return service.locate(header)?.path ?? ''
  } catch {
    return ''
  }
}

/** A plugin-admin-sourced user message (the shape `agent.inject` / enter decisions take).
 * dsh 0.1.7 (V4 sessions) RETIRED the shared `kind: 'plugin'` wrapper — native
 * admission throws `SessionFormatError` on it — so this module owns its kind,
 * the same producer-owned pattern the schedule package rides (`kind: 'schedule'`). */
/** @param {string} text */
function pluginMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'plugin-admin', plugin: PLUGIN_SOURCE_NAME },
  }
}

/**
 * Mount the project hooks bridge. Requires `shell` on the plugin context
 * (declare it in the host plugin's inject list).
 * @param {Record<string, any>} ctx - plugin context carrying shell and (optionally) sessionPersistence.
 * @param {Object} [options] - `{ settings? }` — the plugin's cordis config row. Set
 *   `projectHooks: false` to disable the module entirely, or
 *   `projectHooksTrust: 'allow-all'` to run project hooks without the
 *   first-execution confirmation (unattended deployments; the default
 *   `'confirm'` asks through the approval service before a project's hooks
 *   run for the first time).
 * @param {Record<string, any>|null} [options.settings] - the plugin's cordis config row.
 * @returns the invocation descriptor array (empty; no remote surface in M2).
 */
export function applyProjectHooks(ctx, options = {}) {
  const settings = options.settings !== null && typeof options.settings === 'object' ? options.settings : {}
  if (settings.projectHooks === false) return []
  const trustMode = settings.projectHooksTrust === 'allow-all' ? 'allow-all' : 'confirm'

  /** projectRoot -> { path, mtimeMs, groupsByEvent, fingerprint } — mtime-keyed config cache. */
  const cache = new Map()
  /** Detached SessionStart hook runs, aborted at teardown. */
  const detached = new AbortController()
  /** sessionId -> captured SessionStart `source`, replayed once the session's
   * in-turn confirmation lands (the ask itself is turn-enclosed). */
  const pendingSessionStarts = new Map()
  /** `sessionId\0projectRoot\0fingerprint` -> 'allowed' | 'denied' — the
   * per-session trust state. Memory only: a decision lives exactly as long
   * as its session does, LRU-bounded. */
  const sessionDecisions = new Map()
  /** Upper bound on remembered decisions, so a runaway host cannot grow the map. */
  const SESSION_DECISIONS_CAP = 1000
  /** decisionKey -> pending first ask; concurrent triggers of one session
   * share the ask instead of stacking prompts. */
  /** @type {Map<string, Promise<boolean>>} */
  const inflightAsks = new Map()
  /** Decision keys settled on a TRANSIENT non-grant (no channel, cancelled,
   * unavailable, ask threw): skipped until the session ends, with no
   * remembered decision — a new session starts fresh. */
  const sessionSkips = new Set()
  /** Conditions already warned about — one warning per condition, not per trigger. */
  const warnedKeys = new Set()

  /** @param {string} message */
  function warn(message) {
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // A missing or throwing logger must never break the bridge.
    }
  }

  /** @param {string} message */
  function info(message) {
    try {
      ctx.logger?.info?.(message)
    } catch {
      // A missing or throwing logger must never break the bridge.
    }
  }

  /** @param {string} key
   * @param {string} message */
  function warnOnceKey(key, message) {
    if (warnedKeys.has(key)) return
    warnedKeys.add(key)
    warn(message)
  }

  /** Remember one decision with delete-before-set LRU recency. */
  /** @param {string} decisionKey
   * @param {string} decision */
  function rememberDecision(decisionKey, decision) {
    sessionDecisions.delete(decisionKey)
    while (sessionDecisions.size >= SESSION_DECISIONS_CAP) {
      const oldest = sessionDecisions.keys().next().value
      if (oldest === undefined) break
      sessionDecisions.delete(oldest)
    }
    sessionDecisions.set(decisionKey, decision)
  }

  /**
   * One approval round for a session+project+fingerprint through the host
   * approval service (the same channel tool-permission prompts use). Never
   * rejects; resolves to whether hooks may run. Grants and denials are
   * remembered for THIS session only; transient non-grants (no channel,
   * cancelled, unavailable, ask threw) skip until the session ends without a
   * remembered decision — a new session starts fresh.
   */
  /** @param {any} agent
   * @param {string} projectRoot
   * @param {string} decisionKey
   * @param {string} fingerprint
   * @param {any} signal */
  async function askProjectHooks(agent, projectRoot, decisionKey, fingerprint, signal) {
    const approval = ctx.get('approval')
    if (approval === undefined || typeof approval.request !== 'function' || agent === undefined) {
      sessionSkips.add(decisionKey)
      warnOnceKey(`no-channel\0${decisionKey}`,
        'project-hooks: approval 服务不可用，未确认会话的 hooks 跳过执行（本会话内不再重试；无人值守部署可用 projectHooksTrust: "allow-all" 显式放行）')
      return false
    }
    let outcome
    try {
      outcome = await approval.request({
        agent,
        toolName: 'project-hooks',
        reason: `项目 ${projectRoot} 的 .agents hooks（配置指纹 ${fingerprint.slice(0, 12)}…）尚未经本会话确认；允许在本会话中运行这些命令钩子吗？`,
        ...(signal !== undefined ? { signal } : {}),
      })
    } catch (error) {
      // E.g. asked outside an open turn: skip for this session — concurrent
      // triggers share the skip, later sessions ask for themselves.
      sessionSkips.add(decisionKey)
      warnOnceKey(`ask-failed\0${decisionKey}`,
        `project-hooks: 确认请求失败（${error instanceof Error ? error.message : messageOf(error)}），本会话内跳过该项目 hooks`)
      return false
    }
    if (outcome === 'allowed-once') {
      rememberDecision(decisionKey, 'allowed')
      return true
    }
    if (outcome === 'rejected') {
      rememberDecision(decisionKey, 'denied')
      warnOnceKey(`denied\0${decisionKey}`,
        `project-hooks: 本会话拒绝了项目 ${projectRoot} 的 hooks，跳过执行（新会话会重新询问）`)
      return false
    }
    sessionSkips.add(decisionKey)
    warnOnceKey(`transient\0${decisionKey}`,
      `project-hooks: 本会话的项目 hooks 确认未完成（${String(outcome)}），本会话内跳过执行`)
    return false
  }

  /**
   * Whether `agent`'s session may run `projectRoot`'s hooks (content
   * `fingerprint`). The session's remembered decision decides when present;
   * anything else asks when the caller sits inside a turn (canAsk) and fails
   * closed otherwise. Never rejects.
   */
  /** @param {any} agent
   * @param {string} projectRoot
   * @param {string|null} fingerprint
   * @param {any} signal
   * @param {boolean} canAsk
   * @param {string} event
   * @param {string} matchQuery */
  async function hooksTrustAllows(agent, projectRoot, fingerprint, signal, canAsk, event, matchQuery) {
    if (trustMode === 'allow-all') return true
    if (fingerprint === null) return false
    const sessionId = agent?.session?.header?.id
    const sessionKey = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
    const decisionKey = `${sessionKey ?? 'anon'}\0${projectRoot}\0${fingerprint}`
    const remembered = sessionDecisions.get(decisionKey)
    if (remembered !== undefined) return remembered === 'allowed'
    if (sessionSkips.has(decisionKey)) return false
    if (!canAsk) {
      // SessionStart fires before any open turn and ApprovalService.request
      // is turn-enclosed by contract — capture the event source and replay
      // the SessionStart hooks right after the session confirms in-turn.
      if (sessionKey !== null && event === 'SessionStart') pendingSessionStarts.set(sessionId, String(matchQuery ?? ''))
      info(`project-hooks: 会话 ${String(sessionId)} 尚未确认项目 ${projectRoot} 的 hooks，${event} 钩子将在确认后补跑`)
      return false
    }
    let settled = inflightAsks.get(decisionKey)
    if (settled === undefined) {
      settled = askProjectHooks(agent, projectRoot, decisionKey, fingerprint, signal).catch(() => false)
      inflightAsks.set(decisionKey, settled)
      void settled.then((allowed) => {
        inflightAsks.delete(decisionKey)
        if (allowed) void drainPendingSessionStart(agent)
        else if (sessionKey !== null) pendingSessionStarts.delete(sessionId)
      })
    }
    return settled
  }

  /**
   * Re-run a captured SessionStart once its session confirmed: the session's
   * remembered grant makes the gate pass immediately, so the hooks run
   * detached and any additionalContext lands (late, but still early in the
   * turn that confirmed it).
   */
  /** @param {any} agent */
  async function drainPendingSessionStart(agent) {
    const sessionId = agent?.session?.header?.id
    if (typeof sessionId !== 'string') return
    const captured = pendingSessionStarts.get(sessionId)
    if (captured === undefined) return
    pendingSessionStarts.delete(sessionId)
    await runSessionStartHooks(agent, captured)
  }

  /**
   * Run every command hook configured for one CC event whose matcher selects
   * `matchQuery`, with the payload on stdin, and fold the outcomes. Hooks of
   * a project whose config has not been confirmed yet never execute.
   * @param {any} agent - the receiving agent (session cwd is the hook workdir).
   * @param {string} event - the CC event name (also the config key).
   * @param {string} matchQuery - the matcher subject (`''` for matcherless events).
   * @param {Record<string, any>} payload - the CC-shaped stdin payload.
   * @param {any} signal - the owning operation's cancellation signal.
   * @param {boolean} canAsk - whether the caller sits inside an open turn (an
   *   approval request is only legal there; SessionStart passes false).
   * @returns the folded outcome.
   */
  async function runEvent(agent, event, matchQuery, payload, signal, canAsk) {
    const empty = /** @type {MergedDecision} */ ({ decision: 'none', stop: false, additionalContext: [], systemMessages: [] })
    const headerCwd = agent?.session?.header?.cwd
    if (typeof headerCwd !== 'string' || headerCwd === '') return empty
    // Workdir resolution (host parity, hooks-claude-code runPoint): prefer the
    // host working-directory service — its projection follows a session `cd`,
    // while header.cwd is only the creation-time snapshot, so after a `cd` the
    // two sides would resolve different projects and run different hook sets
    // for the same session. Header cwd stays the degradation path for hosts
    // without the service (this branch is skipped entirely there — behavior
    // unchanged); an ensure failure degrades the same way instead of taking
    // the event down.
    let cwd = headerCwd
    const workingDirectory = hostSeamOf(ctx, 'workingDirectory')
    if (workingDirectory !== undefined && typeof workingDirectory.ensure === 'function') {
      try {
        const ensured = await workingDirectory.ensure(agent, signal)
        if (typeof ensured === 'string' && ensured !== '') cwd = ensured
      } catch (error) {
        warn(`project-hooks: workingDirectory.ensure 失败（${error instanceof Error ? error.message : messageOf(error)}）——回退 header.cwd`)
      }
    }
    const projectRoot = resolveProjectRoot(cwd)
    const resolved = resolveProjectHooks(projectRoot, cache, warn)
    const groups = resolved.groupsByEvent[event] ?? []
    if (groups.length === 0) {
      // A SessionStart-only project never reaches the in-turn ask through its
      // own groups: SessionStart itself fires with canAsk=false (capture only),
      // and every in-turn event of the same project found no groups and used
      // to return here — the captured hooks then waited for an ask that no
      // trigger would ever make ("将在确认后补跑" was a promise nothing kept).
      // An in-turn trigger of the SAME project is therefore the ask's last
      // chance: hooksTrustAllows dedups concurrent asks (inflightAsks),
      // remembers the decision and drains the captured SessionStart on allow
      // through its own settled handler, so one call with canAsk=true closes
      // the loop. Fire-and-forget: this event has no hooks of its own to run,
      // so the pipeline must not wait on the dialog.
      const kickSessionId = agent?.session?.header?.id
      if (canAsk && typeof kickSessionId === 'string' && kickSessionId !== ''
        && pendingSessionStarts.has(kickSessionId)) {
        void hooksTrustAllows(agent, projectRoot, resolved.fingerprint, signal, true, event, matchQuery).catch(() => {})
      }
      return empty
    }
    if (!(await hooksTrustAllows(agent, projectRoot, resolved.fingerprint, signal, canAsk, event, matchQuery))) return empty
    const shell = hostSeamOf(ctx, 'shell')
    // dsh 0.1.7 converged ShellExecutor on `resolve()` + `execute()`; the old
    // `run(spec)` verb is gone. Requiring `run` here made this whole bridge a
    // silent no-op on every supported build (the guard warned and returned
    // empty), so the check follows the current seam.
    if (shell === undefined || typeof shell.resolve !== 'function' || typeof shell.execute !== 'function') {
      warn('project-hooks: no usable shell service on this context (needs resolve() + execute()) — project hooks cannot run')
      return empty
    }
    // The hook command runs under the CALLING SESSION's sandbox policy, exactly
    // as the same command would through the model's bash tool. Resolving without
    // the session (the executor's own fallback) would silently apply the
    // deployment default and ignore a session switched to `read-only`.
    //
    // A composition that mounts a confining executor without ctx.sandboxPolicy
    // is the same class of gap as a missing shell service: warn and run NOTHING.
    // The alternative — letting it propagate — would take the whole turn down
    // over a deployment misconfiguration, and the one thing that must never
    // happen is running the hook unconfined.
    let sandboxPolicy
    try {
      sandboxPolicy = resolveShellSandboxPolicy(ctx, shell, agent)
    } catch (error) {
      warn('project-hooks: ' + (error instanceof Error ? error.message : messageOf(error)) + ' — project hooks cannot run')
      return empty
    }
    const outputs = []
    for (const group of groups) {
      if (!matchesMatcher(group.matcher, matchQuery)) continue
      for (const hook of group.hooks) {
        const request = shell.resolve({
          command: hook.command,
          timeoutMs: hook.timeoutSec !== undefined ? hook.timeoutSec * 1000 : DEFAULT_HOOK_TIMEOUT_MS,
          // The payload cwd follows the LIVE workdir (host parity — the official
          // bridge overwrites the caller's `cwd` with the ensured workdir), not
          // the creation snapshot the callers seeded.
          stdin: JSON.stringify({ ...payload, cwd }) + '\n',
          ...(signal !== undefined ? { signal } : {}),
          workdir: cwd,
          env: { CLAUDE_PROJECT_DIR: projectRoot },
          ...(sandboxPolicy !== undefined ? { sandboxPolicy } : {}),
        })
        let output
        try {
          // execute() returns the live handle; result() is its foreground
          // projection (ShellRunResult: exitCode/signal/timedOut/aborted +
          // collected stdout/stderr).
          const handle = await shell.execute(request)
          const result = await handle.result()
          output = parseHookOutput(result.exitCode ?? undefined, result.stdout.text, result.stderr.text, event)
        } catch (error) {
          // A hook that cannot run is a non-blocking error; the turn proceeds.
          const message = error instanceof Error ? error.message : messageOf(error)
          output = parseHookOutput(undefined, '', message, event)
        }
        outputs.push(output)
      }
    }
    return mergeHookOutputs(outputs)
  }

  /**
   * Run the SessionStart hooks of `agent`'s project detached, injecting any
   * additionalContext when they resolve. Called by the session-start handler
   * for confirmed sessions and by the confirmation drain for captured ones.
   */
  /** @param {any} agent
   * @param {string} source */
  async function runSessionStartHooks(agent, source) {
    const merged = await runEvent(
      agent,
      'SessionStart',
      source,
      {
        session_id: agent?.session?.header?.id ?? '',
        transcript_path: transcriptPathFor(ctx, agent?.session?.header),
        cwd: agent?.session?.header?.cwd ?? '',
        hook_event_name: 'SessionStart',
        source,
      },
      detached.signal,
      false,
    )
    // A detached run can outlive the bridge (HMR/uninstall); an aborted
    // teardown must not inject context into a half-unwound tree.
    if (detached.signal.aborted) return
    if (merged.additionalContext.length > 0) agent.inject(pluginMessage(merged.additionalContext.join('\n\n')))
  }

  // SessionStart runs detached: a confirmed session runs immediately; an
  // unconfirmed one is captured in the gate and replayed by
  // drainPendingSessionStart once the session confirms in-turn.
  //
  // dsh 0.1.6 renamed `agent/session-start` to `agent/created` (same announce
  // step, same payload + `source`), and `agent/session-start` appears nowhere in
  // dsh >= 0.1.7-rc.2 — the floor this plugin declares. The first subscription is
  // therefore inert on every SUPPORTED build; it is kept as a zero-cost belt for
  // pre-0.1.6 hosts, which are out of contract. The WeakSet below exists only to
  // de-duplicate those two subscriptions, so hooks run exactly once either way.
  const startedAgents = new WeakSet()
  /** @type {({ agent, source }: { agent: any, source: string }) => void} */
  const onAgentStart = ({ agent, source }) => {
    if (agent === null || typeof agent !== 'object' || startedAgents.has(agent)) return
    startedAgents.add(agent)
    runSessionStartHooks(agent, source).catch((error) => {
      warn(`project-hooks: SessionStart hook failed: ${messageOf(error)}`)
    })
  }
  ctx.on('agent/session-start', onAgentStart)
  ctx.on('agent/created', onAgentStart)

  // Session teardown: drop the captured SessionStart and every decision/skip
  // scoped to the session, so the trust state cannot grow with dead sessions.
  ctx.on('agent/disposed', (/** @type {{ agent: any }} */ { agent }) => {
    const sessionId = agent?.session?.header?.id
    if (typeof sessionId !== 'string') return
    pendingSessionStarts.delete(sessionId)
    const prefix = `${sessionId}\0`
    for (const key of [...sessionDecisions.keys()]) {
      if (key.startsWith(prefix)) sessionDecisions.delete(key)
    }
    for (const key of [...sessionSkips.keys()]) {
      if (key.startsWith(prefix)) sessionSkips.delete(key)
    }
  })

  // UserPromptSubmit: deny rejects the step; context-only appends to a
  // downstream enter decision. Waterfall: next() MUST be called to delegate.
  ctx.on('agent/pre-step', async (/** @type {{ agent: any, messages: any[], signal: any }} */ { agent, messages, signal }, /** @type {() => Promise<any>} */ next) => {
    // 空批次（如后台 compaction / projection 刷新触发的 step）没有用户提交，
    // 镜像官方桥 hooks-claude-code 的同款守卫：直接放行，不跑 hook 也不注入。
    if (messages.length === 0) return next()
    const prompt = blocksToText(messages.flatMap(message => message.content ?? []))
    const merged = await runEvent(
      agent,
      'UserPromptSubmit',
      '',
      {
        session_id: agent?.session?.header?.id ?? '',
        transcript_path: transcriptPathFor(ctx, agent?.session?.header),
        cwd: agent?.session?.header?.cwd ?? '',
        hook_event_name: 'UserPromptSubmit',
        prompt,
      },
      signal,
      true,
    )
    if (merged.decision === 'deny') {
      // The host's PreStepDecision.reject carries NO reason (the loop just ends
      // the turn as `blocked`), so the hook's exit-2/JSON reason cannot reach
      // the user through this seam — PreToolUse/PostToolUse can, this one
      // cannot. Log it instead of dropping it silently.
      if (merged.reason) ctx.logger?.warn?.(`project-hooks: UserPromptSubmit hook denied the prompt: ${merged.reason}`)
      return { kind: 'reject' }
    }
    const downstream = await next()
    if (merged.additionalContext.length === 0) return downstream
    if (downstream.kind !== 'enter') return downstream
    return { kind: 'enter', messages: [...downstream.messages, pluginMessage(merged.additionalContext.join('\n\n'))] }
  })

  // PreToolUse: matcher subject is the tool name.
  ctx.on('tools/pre-execute', async (/** @type {any} */ exec, /** @type {() => Promise<any>} */ next) => {
    const merged = await runEvent(
      exec.agent,
      'PreToolUse',
      exec.name,
      {
        session_id: exec.agent?.session?.header?.id ?? '',
        transcript_path: transcriptPathFor(ctx, exec.agent?.session?.header),
        cwd: exec.agent?.session?.header?.cwd ?? '',
        hook_event_name: 'PreToolUse',
        tool_name: exec.name,
        tool_input: exec.arguments,
        tool_use_id: exec.callId,
      },
      exec.signal,
      true,
    )
    if (merged.decision === 'deny') return { kind: 'deny', reason: merged.reason ?? 'blocked by project PreToolUse hook' }
    if (merged.decision === 'ask') return { kind: 'ask', ...(merged.reason !== undefined ? { reason: merged.reason } : {}) }
    return next()
  })

  // PostToolUse: deny blocks with feedback; context-only prepends onto the
  // downstream decision (a downstream block carries it too). Waterfall.
  ctx.on('tools/post-execute', async (/** @type {any} */ exec, /** @type {any} */ result, /** @type {() => Promise<any>} */ next) => {
    const merged = await runEvent(
      exec.agent,
      'PostToolUse',
      exec.name,
      {
        session_id: exec.agent?.session?.header?.id ?? '',
        transcript_path: transcriptPathFor(ctx, exec.agent?.session?.header),
        cwd: exec.agent?.session?.header?.cwd ?? '',
        hook_event_name: 'PostToolUse',
        tool_name: exec.name,
        tool_input: exec.arguments,
        tool_use_id: exec.callId,
        tool_response: blocksToText(result?.content),
      },
      exec.signal,
      true,
    )
    const context = merged.additionalContext.length > 0 ? pluginMessage(merged.additionalContext.join('\n\n')) : undefined
    if (merged.decision === 'deny') {
      return {
        kind: 'block',
        feedback: [{ type: 'text', text: merged.reason ?? 'blocked by project PostToolUse hook' }],
        ...(context !== undefined ? { additionalContexts: [context] } : {}),
      }
    }
    const downstream = await next()
    if (context === undefined) return downstream
    return { ...downstream, additionalContexts: [context, ...downstream.additionalContexts ?? []] }
  })

  // Stop: a blocking hook steers a continuation message (the machine then
  // observes pending input and runs another step).
  //
  // 续跑上限：一个总是 deny 的 Stop 钩子是 repo 可控输入（.agents/hooks.json
  // 随仓库走），曾能让每个 turn 结束都被拒绝 → steer → 再跑 → 再拒绝，直到用
  // 户手动取消——无限烧 token。官方桥同位代码有 TODO(stop-loop-guard) 未修，
  // 插件侧先加护栏：按会话计连续 deny 次数，到帽即放行停止（不再 steer）并告
  // 警；任何一次非 deny 断链归零。帽取 3：正常的「还有收尾要做」钩子一两次续
  // 跑就完成，连续 3 次拒绝几乎必然是无条件拒绝的钩子。
  const STOP_CONTINUE_CAP = 3
  /** sessionId → 连续 Stop-hook deny 次数（LRU 有界，与 sessionSkips 同纪律）。 */
  const stopContinueCounts = new Map()
  const STOP_CONTINUE_TRACK_CAP = 1000

  ctx.on('agent/turn-stopping', async (/** @type {{ agent: any, signal: any }} */ { agent, signal }) => {
    const merged = await runEvent(
      agent,
      'Stop',
      '',
      {
        session_id: agent?.session?.header?.id ?? '',
        transcript_path: transcriptPathFor(ctx, agent?.session?.header),
        cwd: agent?.session?.header?.cwd ?? '',
        hook_event_name: 'Stop',
        stop_hook_active: false,
      },
      signal,
      true,
    )
    const sessionId = agent?.session?.header?.id ?? ''
    if (merged.decision === 'deny') {
      const count = (stopContinueCounts.get(sessionId) ?? 0) + 1
      stopContinueCounts.delete(sessionId)
      stopContinueCounts.set(sessionId, count)
      if (stopContinueCounts.size > STOP_CONTINUE_TRACK_CAP) {
        const oldest = stopContinueCounts.keys().next()
        if (!oldest.done) stopContinueCounts.delete(oldest.value)
      }
      if (count > STOP_CONTINUE_CAP) {
        ctx.logger?.warn?.(`project-hooks: Stop 钩子已连续 ${count} 次拒绝停止（session ${sessionId || '(unknown)'}）——达到续跑上限，本次放行停止；请检查该项目的 .agents Stop 钩子（无条件拒绝即无限续跑），修正后计数自动重置`)
        return
      }
      agent.steer(pluginMessage(merged.reason ?? 'continue: blocked by project Stop hook'))
      return
    }
    // 非 deny：连续拒绝链断掉，计数归零。
    stopContinueCounts.delete(sessionId)
  })

  // Unload cascade: abort detached runs and drop the config + trust state.
  ctx.effect(() => () => {
    detached.abort(new Error('project-hooks bridge disposed'))
    cache.clear()
    pendingSessionStarts.clear()
    sessionDecisions.clear()
    stopContinueCounts.clear()
    inflightAsks.clear()
    sessionSkips.clear()
  }, 'plugin-admin/project-hooks: teardown')

  return []
}

/* ========================================================================== */
/*                          Project Admin remote                              */
/* ========================================================================== */

/**
 * List one directory's skill bundles for the panel (display only — discovery
 * itself is native `dsh-skill-filesystem` behavior): directory bundles with a
 * SKILL.md and flat markdown files.
 * @param {string} dir - the `.agents/skills` directory.
 * @returns skill names sorted.
 */
function listSkillNames(dir) {
  let names = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(dir, entry.name, 'SKILL.md'))) names.push(entry.name)
      else if (entry.isFile() && entry.name.endsWith('.md')) names.push(entry.name.slice(0, -'.md'.length))
    }
  } catch {
    return []
  }
  return names.sort()
}

/**
 * Whether `cwd` is plausibly tied to this dsh instance: equal to, inside, or
 * an ancestor of a workspace the registry knows. The inspector is read-only,
 * but without this fence any authenticated web-origin caller could enumerate
 * `.agents` trees anywhere on disk. Ancestors stay allowed ONLY when they are
 * a plausible project root (contain `.git`) — the upward `.git` walk needs to
 * resolve a project root above a workspace directory (monorepo checkouts),
 * but a blanket ancestor allowance would let `E:\`-style paths pass the fence
 * for every workspace at once. Comparison is case-insensitive on Windows.
 * @param {any} registry - ctx.workspaceRegistry (undefined from cordis `ctx.get`
 *   on degraded hosts, or the null of this plugin's own `workspaceRegistryOf` —
 *   both mean "no registry").
 * @param {string} cwd - the caller-supplied project path.
 */
export function cwdInKnownWorkspaces(registry, cwd) {
  // SHAPE BEFORE FILESYSTEM, on the CALLER'S spelling: merely resolving a
  // caller-supplied `\\server\share\...` (or its POSIX `//server/share` form,
  // which covers the `//?/` namespace spellings too) makes Windows perform an
  // outbound SMB authentication, so a refusal AFTER `realpathSync` below would
  // come too late — the same failure mode `canonicalWorkspacePath` documents
  // and refuses first (see lib/workspace-path.js). A remote spelling can never
  // sit inside a known workspace, so answering false here is the same verdict
  // without the network round-trip. Deliberately a local predicate, not an
  // import of workspace-path.js: that module already imports THIS function,
  // and the cycle buys one line (the two modules must refuse the same shapes).
  if (typeof cwd === 'string' && (cwd.startsWith('\\\\') || cwd.startsWith('//'))) return false
  // `!= null` covers both absent shapes: undefined (cordis) and null
  // (workspaceRegistryOf's normalization). A TypeError here would turn the
  // workspace gate's clean refusal into a crash.
  const workspaces = registry != null && typeof registry.list === 'function' ? registry.list() : []
  if (workspaces.length === 0) return false
  // Canonicalize through the REAL filesystem, not lexically: a symlink/junction
  // inside a workspace resolves to an arbitrary directory, and a lexical
  // `resolve()` cannot see it — `projectAdmin/list`'s cwd would then pass the
  // fence while realpath points somewhere else entirely (the same gate in
  // assertTrustedCliPaths already canonicalizes through realpathIfExists;
  // this one lagged). A path that does not exist has no realpath — fall back
  // to the lexical spelling so a stale registry entry keeps its old behavior.
  // Deliberately a local helper, not an import of workspace-path.js: that
  // module already imports THIS function, and the cycle buys three lines.
  const canonical = (/** @type {string} */ value) => {
    let real = null
    try { real = realpathSync(value) } catch { real = null }
    const resolved = real ?? resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const target = canonical(cwd)
  return workspaces.some((/** @type {any} */ ws) => {
    if (ws === null || typeof ws !== 'object' || typeof ws.path !== 'string' || ws.path === '') return false
    const root = canonical(ws.path)
    // 工作区信任根的同一条 belt：经官方
    // workspace-controller 到达的注册不走本插件的形状栅格（canonicalWorkspacePath
    // 只守 workspaceAdmin/create 自己的口），而盘根/UNC 形状的注册会让下面的
    // startsWith 判定把整个盘（或整个 UNC share）一次放进信任面——workflow
    // 保存库与 projectAdmin 的 cwd 围栏共用这个谓词，工作区不是盘根，这种
    // 注册形状不成为信任根。只跳过根形状的**工作区**（root），不影响合法
    // 注册与其祖先目录的正常包含/祖先判定。
    if (parse(root).root === root || root.startsWith('\\\\') || root.startsWith('//')) return false
    if (target === root || target.startsWith(root + sep)) return true
    return root.startsWith(target + sep) && existsSync(join(target, '.git'))
  })
}

/**
 * The `projectAdmin` remote (panel-facing read-only view of one project's
 * `.agents` directory): what the commands scanner / hooks bridge / native
 * skill discovery see, including per-file load errors. Lives in this module
 * because it reuses the hooks parser; project-agents is imported one-way.
 * @param {Record<string, any>} ctx - plugin context.
 * @returns the invocation descriptor array for the unified typert registration.
 */
export function applyProjectAdmin(ctx) {
  const service = {
    /**
     * Read-only overview of `<cwd>/.agents`: commands, hooks, and skills with
     * their load status. Never throws for a missing directory — every section
     * degrades to empty; a malformed hooks file reports `hooksError`. The cwd
     * must relate to a workspace dsh knows (see cwdInKnownWorkspaces).
     * @param {any} cwdArg - the project-side cwd (string, or `{ cwd }` per the gateway binding).
     * @returns the panel payload.
     */
    async list(cwdArg) {
      const cwd = typeof cwdArg === 'string'
        ? cwdArg
        : (cwdArg !== null && typeof cwdArg === 'object' && typeof cwdArg.cwd === 'string' ? cwdArg.cwd : '')
      if (cwd.trim() === '') throw new Error('projectAdmin: 需要一个 cwd 路径')
      // `ctx.get(...)`, NOT `ctx.workspaceRegistry`: Cordis refuses a direct
      // service property read that the plugin did not declare in its `inject`
      // list ("cannot get property \"workspaceRegistry\" without inject"), and
      // workspaceRegistry is deliberately NOT a hard dependency here (a degraded
      // host has no workspace service at all). Found by the real-host smoke:
      // projectAdmin/list answered `gateway/internal` on a real dsh while every
      // fake-ctx check was green, because a stub context has no such guard.
      if (!cwdInKnownWorkspaces(ctx.get('workspaceRegistry'), cwd)) {
        throw new Error('projectAdmin: cwd 不在 dsh 已知工作区内（也非其内部/上级目录），已拒绝读取；请从会话列表选择，或先在 dsh 中打开该项目')
      }
      const projectRoot = resolveProjectRoot(cwd)
      const agentsDir = join(projectRoot, '.agents')

      const commandsDir = join(agentsDir, 'commands')
      const commandScan = existsSync(commandsDir) ? scanCommandsDir(commandsDir) : { entries: [], errors: [] }
      const commands = [
        ...commandScan.entries.map(entry => ({ name: entry.name, description: entry.description })),
        ...commandScan.errors.map(row => ({ name: row.name, description: '', fileError: row.error })),
      ]

      const hooksJsonPath = join(agentsDir, 'hooks.json')
      const settingsPath = join(agentsDir, 'settings.json')
      const hooksSource = existsSync(hooksJsonPath) ? 'hooks.json' : existsSync(settingsPath) ? 'settings.json' : null
      let hooks = []
      let hooksError
      if (hooksSource !== null) {
        try {
          const sourcePath = join(agentsDir, hooksSource)
          // Same untrusted-input cap the runtime parse uses: a huge config
          // must not block the panel's read either.
          const sourceSize = statSync(sourcePath).size
          if (sourceSize > PROJECT_CONFIG_MAX_BYTES) {
            hooksError = `配置 ${sourceSize} 字节超过 ${PROJECT_CONFIG_MAX_BYTES} 上限，未解析（项目钩子按不可用处理）`
          } else {
            const raw = JSON.parse(readFileSync(sourcePath, 'utf8'))
            const parsed = parseHooksConfig(raw, projectRoot)
            for (const [event, groups] of Object.entries(parsed.groupsByEvent)) {
              for (const group of groups) {
                for (const hook of group.hooks) {
                  hooks.push({ event, matcher: group.matcher ?? '', command: hook.command, timeoutSec: hook.timeoutSec ?? null })
                }
              }
            }
            // Unsupported / non-command entries are surfaced instead of
            // silently vanishing from the panel's view of the file.
            for (const row of parsed.skipped) {
              hooks.push({
                event: row.event,
                matcher: '',
                command: '',
                timeoutSec: null,
                error: row.type === 'unsupported-event'
                  ? '项目桥不支持该事件（其钩子被忽略）'
                  : `仅支持 command 类型钩子（${row.type} 被忽略）`,
              })
            }
          }
        } catch (error) {
          hooksError = String(error instanceof Error ? error.message : error)
        }
      }

      const skillsDir = join(agentsDir, 'skills')
      const skills = existsSync(skillsDir) ? listSkillNames(skillsDir).map(name => ({ name })) : []

      return { projectRoot, commands, hooks: [...hooks, ...(hooksError !== undefined ? [{ event: '', matcher: '', command: '', timeoutSec: null, error: hooksError }] : [])], hooksSource, skills }
    },
  }
  const binding = Object.freeze({ service, serviceKey: PROJECT_SERVICE_KEY, namespace: PROJECT_NAMESPACE })
  Object.defineProperty(service, 'typertRemote', { value: binding, enumerable: false })
  ctx.effect(() => { ctx.provide(PROJECT_SERVICE_KEY, service) }, 'plugin-admin/projectAdmin: provide')

  return invocationsFor(PROJECT_NAMESPACE)
}
