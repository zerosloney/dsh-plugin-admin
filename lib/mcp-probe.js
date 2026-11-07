/**
 * MCP connectivity probe stack, extracted from index.js.
 *
 * The probe speaks the same newline-delimited JSON-RPC (stdio) /
 * Streamable HTTP protocol the dsh-mcp-client plugin uses, but with a
 * strict budget so a wedged server can never hang the panel. The module
 * is self-contained on purpose: the mcpAdmin RPC surface in index.js
 * imports `probeMcpServer` / `validateMcpConfig`, the pnpm runner reuses
 * `killProcessTree`, and the self-check drives `normalizeMcpToolResult` /
 * `scrubbedProbeEnv` directly.
 *
 * Zero dsh imports on purpose.
 *
 * @module dsh-plugin-admin/mcp-probe
 */

import { spawn } from 'node:child_process'
import { messageOf } from './patch-utils.js'

// MCP connectivity probe knobs: the probe speaks the same newline-delimited
// JSON-RPC (stdio) / Streamable HTTP protocol the dsh-mcp-client plugin uses,
// but with a strict budget so a wedged server can never hang the panel.
const MCP_PROBE_TIMEOUT_MS = 10_000
const MCP_PROBE_HTTP_TIMEOUT_MS = 8_000
const MCP_PROBE_MAX_RESPONSE_BYTES = 256 * 1024

// A tools/call does real work (unlike a listing) — give it its own budget.
const MCP_TOOLCALL_TIMEOUT_MS = 60_000
// Bound one tool result's rendered text so a chatty tool cannot flood the UI.
const MCP_TOOLCALL_TEXT_MAX_CHARS = 16_000
// Bound the protocol `structuredContent` passthrough separately: it rides the
// payload verbatim, so an uncapped structured blob would flood the browser
// even though the rendered text above is already capped.
const MCP_TOOLCALL_STRUCTURED_MAX_CHARS = 65_536

/**
 * Terminate a process and its whole descendant tree.
 *
 * Asynchronous on purpose. `taskkill` used to run through `spawnSync` with a
 * 5-second budget, which froze the WHOLE host event loop for that long whenever
 * the tree was slow to die — i.e. exactly in the case the kill exists for
 * (every session, panel and timer stops with it). The direct-child kill is still
 * deterministic, and the tree walk now happens off the loop; a `taskkill` that
 * fails still falls back to it.
 *
 * @param {number} pid - process id to kill.
 * @param {{ spawnFn?: typeof spawn, killFn?: (pid: number, signal: string) => void }} [options]
 *   injectable seams for tests (the real `spawn` / `process.kill` otherwise).
 * @returns {void} the caller is never blocked and never awaits the tree walk.
 */
export function killProcessTree(pid, options = {}) {
  if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 0) return
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawn
  const killFn = typeof options.killFn === 'function'
    ? options.killFn
    : (/** @type {number} */ target, /** @type {string} */ signal) => { process.kill(target, signal) }
  /** SIGKILL (not the SIGTERM default): the caller is already past its budget,
   *  so the fallback must not grant a wedged process a graceful exit window it
   *  can ignore. */
  const killDirect = () => {
    try { killFn(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  if (process.platform === 'win32') {
    // taskkill /T walks the tree; /F forces. With shell:true the direct child is
    // cmd.exe, and its children (pnpm + node) would otherwise survive a bare
    // kill(). taskkill is also what establishes that this pid was really ours —
    // so only a taskkill that could not RUN at all (spawn error, e.g. ENOENT)
    // falls back to the bare kill. A taskkill that RAN and exited non-zero
    // means the pid is already gone (or belongs to someone else): the tree we
    // wanted dead is dead, and a bare kill here is exactly the recycled-pid
    // stray-kill this path must never produce.
    try {
      const child = spawnFn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      child.on?.('error', () => killDirect())
      child.unref?.()
      return
    } catch {
      // taskkill could not even be spawned
    }
  }
  killDirect()
}

/** 垂死进程的回收预算：win32 的 taskkill /T /F 在毫秒到百毫秒级走完进程树；
 * 超过这个预算仍未确认死亡就放行调用方——后续的清单还原方向不变，只是不再
 * 等（还原是 best-effort 卫生，不能变成无界的停顿）。 */
const TREE_DEATH_BUDGET_MS = 2_000
const TREE_DEATH_POLL_MS = 25

/**
 * Kill a process tree and resolve once the direct pid is confirmed dead.
 *
 * {@link killProcessTree} is deliberately fire-and-forget (its callers must
 * never block), but a caller whose NEXT step rewrites files the dying process
 * may still write — runPnpm's manifest restore after a timeout — must not race
 * the corpse: win32's taskkill walks the tree asynchronously, and a pnpm whose
 * network resolution lands in that window re-mutates package.json AFTER the
 * restore, voiding it. This helper kills, then polls the same ESRCH death
 * standard the lock takeover uses (EPERM / any other probe failure reads
 * ALIVE) for a bounded budget and ALWAYS resolves: the budget is a ceiling,
 * not a correctness dependency. On POSIX only the direct child is signalled —
 * the direct child IS the manifest writer (pnpm itself), so confirming its
 * death is what closes the restore race; surviving grandchildren hold no
 * manifest handles.
 * @param {number|undefined} pid - the direct child pid.
 * @param {{ spawnFn?: typeof spawn, killFn?: (pid: number, signal: string|0) => void,
 *   budgetMs?: number, pollMs?: number }} [options] - injectable seams for tests.
 *   The probe's liveness check is `kill(pid, 0)` — signal 0 (no signal) rides
 *   the same seam so tests can script the death timeline.
 * @returns {Promise<void>}
 */
export function killTreeAndAwaitDeath(pid, options = {}) {
  if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 0) return Promise.resolve()
  killProcessTree(pid, { spawnFn: options.spawnFn, killFn: options.killFn })
  const budgetMs = typeof options.budgetMs === 'number' && options.budgetMs > 0 ? options.budgetMs : TREE_DEATH_BUDGET_MS
  const pollMs = typeof options.pollMs === 'number' && options.pollMs > 0 ? options.pollMs : TREE_DEATH_POLL_MS
  const killFn = typeof options.killFn === 'function'
    ? options.killFn
    : (/** @type {number} */ target, /** @type {string|0} */ signal) => { process.kill(target, signal) }
  return new Promise((resolve) => {
    const deadline = Date.now() + budgetMs
    const probe = () => {
      let dead = false
      try {
        killFn(pid, 0)
      } catch (/** @type {any} */ error) {
        dead = error !== null && typeof error === 'object' && error.code === 'ESRCH'
      }
      if (dead || Date.now() >= deadline) {
        resolve()
        return
      }
      const t = setTimeout(probe, pollMs)
      t.unref?.()
    }
    probe()
  })
}

/**
 * UTF-8 byte length of one output chunk. Node hands data handlers either a
 * Buffer (no encoding set) or a string (an encoding was set); both cases must be
 * measured in BYTES, because every cap in this file is a byte budget.
 * @param {Buffer|string} chunk
 * @returns {number}
 */
function byteLengthOf(chunk) {
  return typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.length
}

/**
 * Recursively strip `undefined` values (typert's JSON boundary rejects them —
 * a field present with `undefined` fails "business result failed boundary
 * validation"). Arrays keep their length; object keys with undefined values
 * are removed.
 * @param {any} value - any JSON-ish value.
 * @returns {any} a copy with every undefined leaf removed.
 */
export function jsonSafe(value) {
  if (value === undefined) return undefined
  if (Array.isArray(value)) return value.map(jsonSafe)
  if (value !== null && typeof value === 'object') {
    /** @type {Record<string, any>} */
    const out = {}
    for (const key of Object.keys(value)) {
      const next = jsonSafe((/** @type {Record<string, any>} */ (value))[key])
      if (next !== undefined) out[key] = next
    }
    return out
  }
  return value
}

/**
 * Normalize one MCP `tools/call` result into the payload the playground UI
 * renders: concatenated text blocks (bounded), the raw content array, and the
 * protocol's error flag. Shaped per the MCP spec — `content` blocks plus an
 * optional `structuredContent`.
 * @param {any} result - the JSON-RPC result of tools/call (may be partial).
 * @returns {{ isError: boolean, text: string, truncated: boolean, content: any[], structured?: unknown }}.
 */
export function normalizeMcpToolResult(result) {
  const safe = (result !== null && typeof result === 'object') ? result : {}
  const blocks = Array.isArray(safe.content) ? safe.content : []
  let text = ''
  for (const block of blocks) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      text += (text === '' ? '' : '\n') + block.text
    } else {
      let rendered
      try { rendered = JSON.stringify(block) } catch { rendered = String(block) }
      text += (text === '' ? '' : '\n') + '[' + (block && block.type ? block.type : 'block') + '] ' + rendered
    }
    if (text.length > MCP_TOOLCALL_TEXT_MAX_CHARS) {
      return { isError: safe.isError === true, text: text.slice(0, MCP_TOOLCALL_TEXT_MAX_CHARS) + '\n…[截断]', truncated: true, content: blocks.slice(0, 32) }
    }
  }
  /** @type {{ isError: boolean, text: string, truncated: boolean, content: any[], structured?: unknown, structuredTruncated?: boolean }} */
  const out = { isError: safe.isError === true, text, truncated: false, content: blocks }
  if (safe.structuredContent !== undefined) {
    // Bound the structured passthrough: it ships to the browser verbatim, so
    // an oversized blob degrades to a preview instead of flooding the panel.
    let structuredText = ''
    try { structuredText = JSON.stringify(safe.structuredContent) ?? '' } catch { structuredText = '' }
    if (structuredText.length > MCP_TOOLCALL_STRUCTURED_MAX_CHARS) {
      out.structured = { truncated: true, preview: structuredText.slice(0, MCP_TOOLCALL_STRUCTURED_MAX_CHARS) }
      out.structuredTruncated = true
    } else {
      out.structured = safe.structuredContent
    }
  }
  return out
}

/**
 * tools/list items → { [toolName]: requiredParamNames[] }, keeping only tools
 * that declare at least one required input. The playground renders this as a
 * visible hint (plus a skeleton example) so users fill the server's real
 * parameter names instead of guessing from a static sample — e.g. fetcher's
 * fetch_url wants `url`, and a generic `path` example sends them into a
 * "URL parameter is required" dead end.
 * @param {any} tools - raw tools/list result array.
 */
function toolRequiredMap(tools) {
  /** @type {Record<string, string[]>} */
  const out = {}
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string') continue
    const schema = tool.inputSchema
    if (schema === null || typeof schema !== 'object') continue
    const required = Array.isArray(schema.required) ? schema.required.filter((/** @type {any} */ item) => typeof item === 'string') : []
    if (required.length > 0) out[tool.name] = required
  }
  return out
}

/**
 * Whether a callRequest carries the exact shape probeMcpStdio/probeMcpHttp
 * stringify into JSON-RPC params: a non-empty tool name plus a JSON-object
 * arguments bag.
 * @param {any} callRequest - candidate { tool, arguments }.
 */
function isValidToolCallRequest(callRequest) {
  return callRequest !== null && typeof callRequest === 'object'
    && typeof callRequest.tool === 'string' && callRequest.tool !== ''
    && callRequest.arguments !== null && typeof callRequest.arguments === 'object'
    && !Array.isArray(callRequest.arguments)
}

/** env-map keys are environment variable names; header-map keys are HTTP tokens. */
const MCP_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
const MCP_HEADER_KEY = /^[A-Za-z0-9-]+$/

// dsh's own reconnect baseline, mirrored for write-boundary validation: the
// values are `RECONNECT_DEFAULTS` in @deepseek-ai/dsh-mcp-client
// (mcp-client/src/connection.ts), and the ceiling is the host's
// MAX_TIMER_DELAY_MS (packages/util/timeout). resolveReconnectPolicy resolves
// these defaults BEFORE judging the initial<=max invariant — a row carrying
// only one side must be judged against the other side's default, not against
// undefined.
const MCP_RECONNECT_DEFAULTS = Object.freeze({ initialDelayMs: 500, maxDelayMs: 30_000 })
const MCP_MAX_TIMER_DELAY_MS = 2_147_483_647

/**
 * Validate one plain string-valued map (env / headers) at the write boundary:
 * the serializer emits keys unquoted, so a key outside the name grammar (or a
 * non-string value dsh's `z.dict(String)` would reject at boot) must be
 * rejected here instead of corrupting cordis.patch.yml.
 * @param {any} map - candidate map (may be undefined).
 * @param {string} label - field name for error messages.
 * @param {RegExp} keyPattern - the key grammar.
 */
function assertMcpStringMap(map, label, keyPattern) {
  if (map === undefined) return
  if (map === null || typeof map !== 'object' || Array.isArray(map)) {
    throw new Error(`mcp-admin: ${label} must be a string-keyed object of strings`)
  }
  for (const [key, value] of Object.entries(map)) {
    if (!keyPattern.test(key)) {
      throw new Error(`mcp-admin: ${label} key '${key}' is not a valid name`)
    }
    if (typeof value !== 'string') {
      throw new Error(`mcp-admin: ${label}['${key}'] must be a string`)
    }
  }
}

/**
 * Validate one MCP entry config at the RPC write boundary, field-for-field
 * against @deepseek-ai/dsh-mcp-client's Config schema and its
 * resolveReconnectPolicy: mcpEntryLines serializes whatever it is handed, so
 * a mistyped field that only dsh's load-time schema would reject would
 * corrupt cordis.patch.yml and fail the whole profile at the next boot.
 * Stricter than the zod schema in two deliberate ways: toolCallTimeoutMs must
 * be positive (a zero/negative timeout can only misbehave), and reconnect
 * delay inversion is rejected against RESOLVED defaults — the host's
 * resolveReconnectPolicy fills both sides before judging, so a one-sided row
 * is judged against the missing side's default (judging raw values let
 * `initialDelayMs` alone through and failed the profile at boot).
 * @param {Record<string, any>} cfg - config object whose transport/serverName/command/url the
 *   caller has already validated.
 */
export function validateMcpConfig(cfg) {
  const allowed = cfg.transport === 'stdio'
    ? ['transport', 'serverName', 'command', 'args', 'env', 'cwd', 'toolCallTimeoutMs', 'maxInstructionBytes', 'failOnStartupError', 'reconnect']
    : ['transport', 'serverName', 'url', 'headers', 'toolCallTimeoutMs', 'maxInstructionBytes', 'failOnStartupError', 'reconnect']
  const unknown = Object.keys(cfg).filter(key => !allowed.includes(key))
  if (unknown.length > 0) {
    throw new Error(`mcp-admin: config carries unknown fields for ${cfg.transport}: ${unknown.join(', ')} (allowed: ${allowed.join(', ')})`)
  }
  if (cfg.transport === 'stdio') {
    if (cfg.args !== undefined && (!Array.isArray(cfg.args) || !cfg.args.every((/** @type {any} */ arg) => typeof arg === 'string'))) {
      throw new Error('mcp-admin: args must be an array of strings')
    }
    // A double quote cannot appear in a real argv token. Explicit `args`
    // entries travel verbatim into the probe's Windows .cmd-shim wrapping
    // (cross-spawn style), where an embedded quote could terminate the
    // quoted token early and let the tail be reinterpreted. (An inline
    // `command` line is different: its quotes belong to the user's own
    // parsing and splitCommandLine consumes them before any spawn.)
    const quote = (/** @type {string} */ label, /** @type {any} */ value) => {
      if (typeof value === 'string' && value.includes('"')) {
        throw new Error(`mcp-admin: ${label} must not contain double quotes (they cannot cross the Windows .cmd shim quoting; put the whole invocation into command instead)`)
      }
    }
    for (const arg of cfg.args ?? []) quote('args entry', arg)
    // Control characters are the one gate the checks above leave open, and the
    // one that matters most: cmd.exe is a LINE-oriented parser, so a `\n`
    // embedded in an args entry acts as a command separator inside the
    // /d /s /c wrapper string — the well-known .cmd-shim injection vector — and
    // it crosses the quote gate verbatim (no quote needed). Real argv tokens
    // never carry bare C0 controls, so the refusal cannot misfire.
    const control = (/** @type {string} */ label, /** @type {any} */ value) => {
      if (typeof value === 'string' && /[\u0000-\u001f]/.test(value)) {
        throw new Error(`mcp-admin: ${label} must not contain control characters (a newline acts as a command separator inside the Windows .cmd shim's wrapped command line)`)
      }
    }
    for (const arg of cfg.args ?? []) control('args entry', arg)
    // The converse case of the args gate above: with explicit args, `command`
    // rides as the FIRST token of the same cmd.exe-wrapped invocation, and
    // cmd.exe has no `\"` escape (a backslash is literal there), so a quote in
    // command closes the wrapper's quoting early and the tail (`&`, `|`, …)
    // becomes live command syntax. An inline `command` line (args empty or
    // absent) is exempt: splitCommandLine consumes its quotes as user parsing
    // before any spawn.
    if (Array.isArray(cfg.args) && cfg.args.length > 0 && typeof cfg.command === 'string' && cfg.command.includes('"')) {
      throw new Error('mcp-admin: command must not contain double quotes when args is non-empty (cmd.exe has no escape for a quote inside the wrapped invocation; move the quoted part into args, or drop args and write the whole invocation inline into command)')
    }
    // `command` is gated for control characters REGARDLESS of args: with
    // explicit args it is the first token of the same wrapped invocation (the
    // quote gate's rationale), and inline (args empty) splitCommandLine treats
    // a newline as token CONTENT — the newline then rides into the wrapper
    // through escapeCmdArg's quoting. Real executable names/paths never carry
    // bare C0 controls.
    if (typeof cfg.command === 'string') control('command', cfg.command)
    assertMcpStringMap(cfg.env, 'env', MCP_ENV_KEY)
    if (cfg.cwd !== undefined && typeof cfg.cwd !== 'string') {
      throw new Error('mcp-admin: cwd must be a string')
    }
  } else {
    assertMcpStringMap(cfg.headers, 'headers', MCP_HEADER_KEY)
  }
  if (cfg.toolCallTimeoutMs !== undefined
    && (typeof cfg.toolCallTimeoutMs !== 'number' || !Number.isFinite(cfg.toolCallTimeoutMs) || cfg.toolCallTimeoutMs <= 0)) {
    throw new Error('mcp-admin: toolCallTimeoutMs must be a positive finite number (ms)')
  }
  // Same ceiling as reconnect's delays (MCP_MAX_TIMER_DELAY_MS): a raw value
  // beyond it passes the positivity check but makes AbortSignal.timeout fire
  // immediately — every tools/call then fails instantly with a timeout that
  // has nothing to do with the server's real liveness. The stdio transport
  // additionally ignores this field today, but the write boundary validates
  // the row as the host will read it, not as one transport happens to.
  if (cfg.toolCallTimeoutMs !== undefined && cfg.toolCallTimeoutMs > MCP_MAX_TIMER_DELAY_MS) {
    throw new Error(`mcp-admin: toolCallTimeoutMs must be a positive finite number no greater than ${MCP_MAX_TIMER_DELAY_MS} (ms)`)
  }
  // Both of dsh's transport Configs accept this byte cap as a positive integer
  // (z.number().step(1).min(1)); leaving it unrecognized would reject the whole
  // config as carrying an unknown field, so a hand-written row could never be
  // re-saved from the panel without silently losing the cap.
  if (cfg.maxInstructionBytes !== undefined
    && (!Number.isInteger(cfg.maxInstructionBytes) || cfg.maxInstructionBytes < 1)) {
    throw new Error('mcp-admin: maxInstructionBytes must be a positive integer (bytes)')
  }
  if (cfg.failOnStartupError !== undefined && typeof cfg.failOnStartupError !== 'boolean') {
    throw new Error('mcp-admin: failOnStartupError must be a boolean')
  }
  if (cfg.reconnect !== undefined) {
    if (cfg.reconnect === null || typeof cfg.reconnect !== 'object' || Array.isArray(cfg.reconnect)) {
      throw new Error('mcp-admin: reconnect must be an object')
    }
    const reconnectKeys = ['enabled', 'initialDelayMs', 'maxDelayMs', 'maxAttempts']
    const reconnectUnknown = Object.keys(cfg.reconnect).filter(key => !reconnectKeys.includes(key))
    if (reconnectUnknown.length > 0) {
      throw new Error(`mcp-admin: reconnect carries unknown fields: ${reconnectUnknown.join(', ')} (allowed: ${reconnectKeys.join(', ')})`)
    }
    if (cfg.reconnect.enabled !== undefined && typeof cfg.reconnect.enabled !== 'boolean') {
      throw new Error('mcp-admin: reconnect.enabled must be a boolean')
    }
    for (const key of ['initialDelayMs', 'maxDelayMs']) {
      const value = cfg.reconnect[key]
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
        throw new Error(`mcp-admin: reconnect.${key} must be a positive finite number (ms)`)
      }
      // Same ceiling as the host (MAX_TIMER_DELAY_MS): a raw value beyond it
      // passes the positivity check but fails dsh's boot-time resolve.
      if (value !== undefined && value > MCP_MAX_TIMER_DELAY_MS) {
        throw new Error(`mcp-admin: reconnect.${key} must be a positive finite number no greater than ${MCP_MAX_TIMER_DELAY_MS} (ms)`)
      }
    }
    // Host parity: resolveReconnectPolicy fills BOTH defaults first, THEN
    // judges the initial<=max invariant — so a row carrying only one side is
    // validated against the other side's default. Comparing the raw values
    // instead let a one-sided row through (`60000 > undefined` is false), and
    // the row then failed dsh's boot-time resolve, refusing the whole profile
    // — exactly the startup failure this write boundary exists to prevent.
    const initialDelayMs = cfg.reconnect.initialDelayMs ?? MCP_RECONNECT_DEFAULTS.initialDelayMs
    const maxDelayMs = cfg.reconnect.maxDelayMs ?? MCP_RECONNECT_DEFAULTS.maxDelayMs
    if (initialDelayMs > maxDelayMs) {
      throw new Error('mcp-admin: reconnect.initialDelayMs must be less than or equal to reconnect.maxDelayMs')
    }
    // Same lower bound as the host Config schema (z.number().step(1).min(1)):
    // 0 would land in cordis.patch.yml and only fail dsh's boot-time Config
    // validation — exactly the startup failure this write boundary exists to
    // prevent.
    if (cfg.reconnect.maxAttempts !== undefined
      && (!Number.isInteger(cfg.reconnect.maxAttempts) || cfg.reconnect.maxAttempts < 1)) {
      throw new Error('mcp-admin: reconnect.maxAttempts must be a positive integer (dsh requires at least 1)')
    }
  }
}

/**
 * Run a best-effort connectivity probe against one MCP server configuration.
 *
 * stdio: spawn the configured command (the same way the mcp-client plugin's
 * StdioClientTransport does — default env + explicit env, cwd applied, no
 * shell), then speak newline-delimited JSON-RPC: `initialize`, followed by
 * `notifications/initialized`, then `tools/list` (so the tool count and
 * serverInfo come from the real handshake). The process is killed with its
 * whole descendant tree when the probe finishes or times out, and the stderr
 * tail is captured for a diagnosable failure message.
 *
 * streamable-http: POST an `initialize` request with the Accept header the
 * MCP SDK uses, wait for the JSON response (or the first SSE event carrying
 * the matching id), then `ping` and `tools/list`. The probe reports the
 * server's declared identity and capability summary.
 *
 * Never throws: it returns { ok, ... } so the UI can render per-entry results
 * without try/catch around every call site.
 *
 * @param {Record<string, any>} cfg - normalized MCP entry config ({ transport, serverName, ... }).
 * @param {any} [callRequest] - optional { tool, arguments } follow-up tools/call.
 * @returns probe result: {{ ok: true, serverInfo, toolCount, transport, ms }} or
 *   { ok: false, error, transport, ms, stderr? }.
 */
export async function probeMcpServer(cfg, callRequest) {
  const startedAt = Date.now()
  const ms = () => Date.now() - startedAt
  // Same trust boundary as the tools/call guard below: a caller that hands
  // over no config at all must get the documented { ok: false } shape, not a
  // TypeError escaping the catch (which re-reads cfg.transport).
  if (cfg === null || typeof cfg !== 'object') {
    return jsonSafe({
      ok: false,
      transport: '',
      ms: ms(),
      error: 'invalid MCP config: an object with a transport is required',
    })
  }
  // Trust-boundary guard on the internal seam: mcpAdmin/callTool validates
  // its own arguments at the RPC boundary with a user-facing message, but
  // this choke point must hold regardless of the caller — a malformed
  // request would otherwise be stringified straight into the MCP params.
  if (callRequest !== undefined && !isValidToolCallRequest(callRequest)) {
    return jsonSafe({
      ok: false,
      transport: String(cfg.transport),
      ms: ms(),
      error: 'invalid tools/call request: a non-empty tool name and a JSON-object arguments bag are required',
    })
  }
  let outcome
  try {
    if (cfg.transport === 'stdio') {
      const probe = await gatedProbe(() => probeMcpStdio(cfg, callRequest))
      outcome = { ...probe, ok: probe.ok, transport: 'stdio' }
    } else if (cfg.transport === 'streamable-http') {
      const probe = await gatedProbe(() => probeMcpHttp(cfg, callRequest))
      outcome = { ...probe, ok: probe.ok, transport: 'streamable-http' }
    } else {
      outcome = { ok: false, transport: String(cfg.transport ?? ''), ms: ms(), error: 'unknown transport' }
    }
  } catch (error) {
    outcome = { ok: false, transport: String(cfg.transport ?? ''), ms: ms(), error: error instanceof Error ? error.message : messageOf(error) }
  }
  // The typert gateway boundary rejects undefined-valued fields.
  return jsonSafe(outcome)
}

/** 并发探测上限：每次探测（listing 或 tools/call）都是一次真实子进程握手
 * （Windows 收尾还要再起一个 taskkill /tmp），HTTP 路径各挂到 60s 预算。
 * 陈旧页签的轮询、连点 playground 或脚本化 RPC 原本可以并发拉起任意个子
 * 进程——进程级 FIFO 信号量把同时在飞的探测钳到 4 个，超出的排队而非叠
 * 子进程。探测是自限的一次性动作，排队延迟无面板后果。 */
const MCP_PROBE_CONCURRENCY = 4
let probeInFlight = 0
/** @type {Array<() => void>} */
const probeWaiters = []

/**
 * Run one probe under the global concurrency gate. The slot hand-off
 * increments INSIDE the waiter's resolver: a bare resolve would leave a tick
 * where the freed slot is visible to a brand-new caller AND the woken waiter,
 * overselling the gate by one.
 * @template T
 * @param {() => Promise<T>} thunk
 * @returns {Promise<T>}
 */
async function gatedProbe(thunk) {
  if (probeInFlight >= MCP_PROBE_CONCURRENCY) {
    await new Promise((resolve) => {
      probeWaiters.push(() => { probeInFlight += 1; resolve(undefined) })
    })
  } else {
    probeInFlight += 1
  }
  try {
    return await thunk()
  } finally {
    probeInFlight -= 1
    const next = probeWaiters.shift()
    if (next !== undefined) next()
  }
}

/**
 * Env names dsh's scrubbedParentEnv (packages/subprocess/subprocess) strips
 * before handing an MCP stdio server its child environment: any name matching
 * KEY|PASSWORD|SECRET|TOKEN (case-insensitive, anywhere in the name) plus
 * every DSH_-prefixed managed fact. The probe launches the same server binary
 * the real dsh-mcp-client would, so it must not hand the process more ambient
 * secrets than the real launch does — probing an untrusted server would
 * otherwise leak the host's credentials into it.
 */
const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i
const DSH_ENV_PREFIX = 'DSH_'

/**
 * Build the probe child's environment the way the real dsh-mcp-client builds
 * its stdio transport's: the scrubbed parent env as the base, the entry's
 * explicit `env` layered on top (explicit entries deliberately survive the
 * scrub). Mirrors scrubbedParentEnv()+config.env without importing dsh.
 *
 * Proxy variables survive the scrub on BOTH sides (they match neither the
 * sensitive-name pattern nor the DSH_ prefix). dsh's proxy overlay additionally
 * sets NODE_USE_ENV_PROXY=1 whenever the user exported a proxy, which is what
 * makes Node-based MCP servers actually honor it — mirror that trigger so the
 * probe sees the same connectivity the real launch does. The full policy
 * resolution (SOCKS splitting, loopback NO_PROXY merge) stays out of scope:
 * the probe approximates, it does not reimplement @deepseek-ai/dsh-http-proxy.
 * @param {Record<string, any>|undefined} extra - the entry's configured env overlay (may be undefined).
 * @returns {Record<string, string>} a fresh environment safe to hand to the probed server process.
 */
export function scrubbedProbeEnv(extra) {
  /** @type {Record<string, string>} */
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !SENSITIVE_ENV_PATTERN.test(key) && !key.toUpperCase().startsWith(DSH_ENV_PREFIX)) {
      env[key] = value
    }
  }
  // Same trigger as proxyEnvironmentForChild: a user-exported proxy route
  // (either casing of HTTP(S)_PROXY or ALL_PROXY) activates the overlay.
  // Deliberate trade-off, kept in step with the real launch: proxy variables
  // are what give the server its egress route, and a proxy URL with embedded
  // credentials (http://user:pass@host) therefore rides along — the probe
  // hands the same ambient facts the real dsh-mcp-client launch would.
  if (env.HTTP_PROXY !== undefined || env.http_proxy !== undefined
    || env.HTTPS_PROXY !== undefined || env.https_proxy !== undefined
    || env.ALL_PROXY !== undefined || env.all_proxy !== undefined) {
    env.NODE_USE_ENV_PROXY = '1'
  }
  if (extra !== null && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) env[key] = value
    }
  }
  return env
}

/**
 * Spawn an MCP stdio server command the way the real dsh-mcp-client plugin
 * does: the MCP SDK's StdioClientTransport uses cross-spawn, which on Windows
 * wraps `.cmd`/`.bat` shims (npx, npm, pnpm) in `cmd.exe /d /s /c` so they
 * resolve through PATHEXT — and node ≥18.20 (CVE-2024-27980) refuses to spawn
 * those without a shell (EINVAL) anyway. `.exe`/`.com` spawn directly, like
 * cross-spawn. This helper mirrors that behavior so the probe tests what dsh
 * actually launches; the first cut had `.bat`/`.cmd` in the WRONG branch, so
 * every `.cmd` shim server dsh can run failed its probe with EINVAL.
 * @param {string} command - executable name (possibly a .cmd shim).
 * @param {string[]} args - argument list.
 * @param {Record<string, any>} options - spawn options (cwd/env/stdio).
 * @returns the spawned ChildProcess.
 */
function spawnMcpCommand(command, args, options) {
  if (process.platform === 'win32' && !/\.(exe|com)$/i.test(command)) {
    // Same shape cross-spawn produces: cmd.exe /d /s /c "<escaped command and args>".
    const shellCommand = [command, ...args].map(escapeCmdArg).join(' ')
    return spawn(process.env.comspec || 'cmd.exe', ['/d', '/s', '/c', '"' + shellCommand + '"'], {
      ...options,
      shell: false,
      windowsVerbatimArguments: true,
      windowsHide: true,
    })
  }
  return spawn(command, args, { ...options, shell: false, windowsHide: process.platform === 'win32' })
}

/**
 * Escape one token for a Windows cmd.exe /c command line, using cross-spawn's
 * verbatim-argv quoting rules: double the backslash runs that precede a quote
 * (a lone `\` before `\"` would be read as escaping the BACKSLASH, leaving the
 * quote active), escape each quote as `\"`, and double trailing backslashes
 * (they would otherwise escape the closing quote the wrapper adds).
 */
/** @param {string} arg */
function escapeCmdArg(arg) {
  const text = String(arg)
  // Only wrap when the token carries whitespace or cmd metacharacters. `^`
  // forces quoting too: bare, cmd consumes it as an escape character, while
  // inside double quotes it stays literal.
  if (/^[A-Za-z0-9_\-./:\\@~=+#]+$/.test(text)) return text
  return '"' + text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1') + '"'
}
export { escapeCmdArg }

/**
 * Split an inline command line into argv tokens, honoring double AND single
 * quotes so quoted paths with spaces ("C:\Program Files\...") stay one token
 * — and a quote character of the OTHER kind inside a quoted run (an
 * apostrophe inside double quotes) is content, not a delimiter. Used to turn
 * a user's `command: "npx -y fetcher-mcp"` into [npx, -y, fetcher-mcp].
 * @param line - the raw command string.
 * @returns array of tokens (never empty for a non-blank line).
 */
/** @param {string} line */
function splitCommandLine(line) {
  const tokens = []
  let current = ''
  /** @type {string|null} */
  let quote = /** @type {any} */ (null)
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote !== null) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (current !== '') {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current !== '') tokens.push(current)
  return tokens
}

/**
 * MCP stdio probe: spawn + newline-delimited JSON-RPC handshake.
 * @param cfg - stdio config.
 * @param callRequest - optional { tool, arguments } — after tools/list the
 *   probe continues with a real `tools/call` (MCP Inspector's core gesture)
 *   and reports the normalized result instead of stopping at the listing.
 * @returns {Promise<{ok: any, serverInfo?: any, toolCount?: any, tools?: any, toolRequired?: any, toolCall?: any, error?: any, stderr?: any}>}.
 */
/** @param {Record<string, any>} cfg
 * @param {any} [callRequest] */
function probeMcpStdio(cfg, callRequest) {
  return new Promise((resolve) => {
    let settled = false
    /** @type {any} */
    let child
    // Probe state carried beside (not on) the ChildProcess instance — the
    // process object belongs to node:child_process, not to this handshake.
    /** @type {Record<string, any>} */
    const state = {}
    let stderr = ''
    /** Bytes seen on stdout / stderr (the caps are BYTE budgets — see the data handlers). */
    let stdoutBytes = 0
    let stderrBytes = 0
    let buffer = ''
    let nextId = 1
    const pending = new Map()

    const finish = (/** @type {any} */ outcome) => {
      if (settled) return
      settled = true
      // Success paths (tools/list answered, tools/call returned) must release
      // the probe budget timer — it stays armed otherwise and only no-ops via
      // the settled guard up to 60s later, pinning the host loop on shutdown.
      clearTimeout(timer)
      if (child && child.pid) killProcessTree(child.pid)
      resolve(outcome)
    }
    const fail = (/** @type {string} */ error, /** @type {Record<string, any>} */ extra = {}) => finish({ ok: false, error, stderr: stderr.trim().slice(-2_000) || undefined, ...extra })

    // Kill the probe if the server never answers. A tool execution is allowed
    // a far longer budget than a listing — tools do real work.
    const budget = callRequest ? MCP_TOOLCALL_TIMEOUT_MS : MCP_PROBE_TIMEOUT_MS
    const timer = setTimeout(() => {
      fail(`probe timed out after ${budget}ms — no JSON-RPC response`, { stderr: stderr.trim().slice(-2_000) || undefined })
    }, budget)

    /** One raw stdin line with the same closed-stream/backpressure guard as
     * send() — a server that died mid-handshake must not turn the write into
     * an unhandled EPIPE (the stdin 'error' handler is the safety net). */
    const writeLine = (/** @type {string} */ line) => {
      if (child.stdin && !child.stdin.writableEnded && !child.stdin.write(line + '\n')) {
        child.stdin.once('drain', () => {})
      }
    }
    /** @param {string} method
     * @param {Record<string, any>} [params] */
    const send = (method, params) => {
      const id = nextId++
      const message = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      pending.set(id, method)
      writeLine(message)
      return id
    }
    const onLine = (/** @type {string} */ line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return // ignore non-JSON lines (some servers log to stdout)
      }
      if (message && message.id !== undefined && pending.has(message.id)) {
        if (message.error) {
          fail(`server rejected ${pending.get(message.id)}: ${message.error.message || JSON.stringify(message.error)}`)
          return
        }
        const method = pending.get(message.id)
        pending.delete(message.id)
        if (method === 'initialize') {
          const info = message.result?.serverInfo
          if (info) state.serverInfo = info
          // After initialize the client must send notifications/initialized.
          writeLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
          // Then ask for the tool list (the real dsh-mcp-client does this too).
          send('tools/list')
          return
        }
        if (method === 'tools/list') {
          const tools = Array.isArray(message.result?.tools) ? message.result.tools : []
          // tools/call outcomes report the listing count; the initialize
          // result carries no tools, so this is the only genuine source.
          state.toolCount = tools.length
          const names = tools
            .map((/** @type {any} */ tool) => (tool && typeof tool === 'object' && typeof tool.name === 'string') ? tool.name : null)
            .filter((/** @type {any} */ name) => name !== null)
          if (callRequest) {
            if (!names.includes(callRequest.tool)) {
              fail(`tool '${callRequest.tool}' is not offered by this server (offers: ${names.join(', ') || 'none'})`)
              return
            }
            send('tools/call', { name: callRequest.tool, arguments: callRequest.arguments })
            return
          }
/** @type {Record<string, any>} */
          const outcome = {
            ok: true,
            serverInfo: state.serverInfo || undefined,
            toolCount: tools.length,
            tools: names,
            toolRequired: toolRequiredMap(tools),
          }
          if (state.probeInlineWarning) outcome.warning = state.probeInlineWarning
          finish(outcome)
          return
        }
        if (method === 'tools/call') {
          finish({
            ok: true,
            serverInfo: state.serverInfo || undefined,
            toolCount: typeof state.toolCount === 'number' ? state.toolCount : undefined,
            toolCall: normalizeMcpToolResult(message.result),
          })
        }
      }
    }

    try {
      // Guard configs whose EXPLICIT args carry a double quote (legacy rows
      // predating the write-boundary rejection): they cannot cross the
      // Windows .cmd-shim wrapping. An inline `command` line is fine — its
      // quotes belong to the user's own parsing and splitCommandLine
      // consumes them before any spawn.
      const quotedArgs = Array.isArray(cfg.args) && cfg.args.some((/** @type {any} */ arg) => typeof arg === 'string' && arg.includes('"'))
      if (quotedArgs) {
        finish({ ok: false, error: 'args 含双引号——请去掉引号，或把整行调用写进 command 让探测自动拆分' })
        return
      }
      // Mirror of validateMcpConfig's command gate: with explicit args the
      // command is the first token of the cmd.exe-wrapped invocation, and
      // cmd.exe has no `\"` escape — a quote there closes the wrapper's
      // quoting early and the tail escapes into live command syntax. (An
      // inline command line is fine: splitCommandLine consumes its quotes.)
      const quotedCommandWithArgs = Array.isArray(cfg.args) && cfg.args.length > 0
        && typeof cfg.command === 'string' && cfg.command.includes('"')
      if (quotedCommandWithArgs) {
        finish({ ok: false, error: 'command 含双引号且 args 非空——cmd.exe 包装的调用里引号会提前闭合（cmd.exe 不认 \\" 转义），尾部会逃逸为命令分隔符；请把引号内容挪进 args，或清空 args 让探测自动拆分整行 command' })
        return
      }
      // Mirror of validateMcpConfig's control-character gate, for rows written
      // before it existed (or hand-edited into cordis.patch.yml): a newline
      // inside an args entry — or in an inline command, where splitCommandLine
      // keeps it as token CONTENT — is a command separator inside the Windows
      // .cmd-shim wrapper. Same refusal shape as the quote checks above: name
      // the reason, stop before the spawn.
      const hasControlChars = (/** @type {unknown} */ value) => typeof value === 'string' && /[\u0000-\u001f]/.test(value)
      if ((Array.isArray(cfg.args) && cfg.args.some(hasControlChars))
        || (typeof cfg.command === 'string' && hasControlChars(cfg.command))) {
        finish({ ok: false, error: 'args/command 含控制字符——cmd.exe 是行式解析器，包装命令行里的换行等效命令分隔符；请去掉换行等控制字符后重试' })
        return
      }
      // The dsh-mcp-client plugin treats `command` as the executable name and
      // `args` as the argument list. Users often write the whole invocation
      // inline ("npx -y fetcher-mcp"); split it so the probe tests the same
      // thing they meant. When args ARE configured they win (that's the
      // plugin-faithful shape). The probe still flags the divergence so the
      // UI can warn that dsh itself would fail to launch this config.
      const inlineCommand = Array.isArray(cfg.args) && cfg.args.length > 0
        ? [cfg.command, ...cfg.args]
        : splitCommandLine(cfg.command)
      const command = inlineCommand[0]
      const args = inlineCommand.slice(1)
      const wasInline = Array.isArray(cfg.args) && cfg.args.length > 0 ? false : inlineCommand.length > 1
      // cmd.exe expands %VAR% INSIDE double quotes and has no escape for it in
      // command-line context (^% is batch-file lore) — an argument carrying %
      // routed through the .cmd shim path is silently corrupted, so the probe
      // would test an invocation the server will never actually receive. Same
      // refusal shape as the quote check above: name the reason, stop before
      // the spawn. (.exe/.com spawn directly and pass % through untouched.)
      if (process.platform === 'win32' && !/\.(exe|com)$/i.test(command)
        && [command, ...args].some((/** @type {any} */ a) => typeof a === 'string' && a.includes('%'))) {
        finish({ ok: false, error: 'args 含 % —— Windows cmd.exe 会在双引号内展开 %VAR% 且无转义写法，参数无法忠实送达；请去掉 %，或把 command 直接指向 .exe 可执行文件以绕开 cmd 路由' })
        return
      }
      child = spawnMcpCommand(command, args, {
        cwd: cfg.cwd || undefined,
        // Same base the real dsh-mcp-client transport uses: the scrubbed
        // parent env (credential-shaped and DSH_* names stripped) plus the
        // entry's explicit env — the probe must not leak more ambient
        // secrets into the probed server than a real launch would.
        env: scrubbedProbeEnv(cfg.env),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      // A server that dies mid-handshake turns pending stdin writes into
      // EPIPE 'error' events on this stream — unhandled, Node re-raises them
      // as an uncaught exception and takes the whole host down. Probe
      // failures surface through the child 'error'/'close' handlers instead.
      child.stdin?.on('error', () => {})
      if (wasInline) state.probeInlineWarning = `command 含整行调用（${cfg.command}）。探测已自动拆分执行成功，但 dsh 实际要求 command 仅为可执行名、参数放 args（如 command: npx + args: [-y, fetcher-mcp]），否则 dsh 启动该 MCP 服务器会失败——请在编辑表单中把命令拆分到 args 后保存。`
    } catch (error) {
      clearTimeout(timer)
      finish({ ok: false, error: `failed to spawn '${cfg.command}': ${error.message}` })
      return
    }

    // 流式 UTF-8 解码：chunk 是 Buffer，`buffer += chunk` 的隐式按块 toString
    // 会把跨块边界的多字节字符切碎成 U+FFFD——CJK/emoji 工具名从此在面板显示
    // 乱码、callTool 的名字比对误报 not offered。TextDecoder({stream:true}) 把
    // 不完整序列留在解码器里，与 HTTP 路径同款；字节帽仍按原始 chunk 计
    //（byteLengthOf），不受解码影响。stderr 在 close 时冲尾，退出诊断的
    // 最后一行不再可能以残缺字符收尾。
    const stdoutDecoder = new TextDecoder()
    const stderrDecoder = new TextDecoder()
    child.stdout?.on('data', (/** @type {any} */ chunk) => {
      // BYTES, not UTF-16 code units: `String.length` counts code units, so a
      // CJK/emoji-heavy response could reach ~1 MiB while the message below
      // claimed to have hit a 256 KiB budget. Every other cap in this plugin is
      // byte-based; counting chunks keeps this O(1) per chunk. (There is no
      // stdout TEXT accumulator: parsing rides `buffer`, stderr is the only
      // diagnostic surface, and an unbounded `stdout` string would grow for the
      // probe's whole lifetime — past the byte cap, past settle — for nothing.)
      stdoutBytes += byteLengthOf(chunk)
      if (stdoutBytes > MCP_PROBE_MAX_RESPONSE_BYTES) {
        fail('server response exceeded ' + MCP_PROBE_MAX_RESPONSE_BYTES + ' bytes')
        return
      }
      buffer += stdoutDecoder.decode(chunk, { stream: true })
      let index
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (line.trim() !== '') onLine(line)
      }
    })
    child.stderr?.on('data', (/** @type {any} */ chunk) => {
      stderr += stderrDecoder.decode(chunk, { stream: true })
      stderrBytes += byteLengthOf(chunk)
      if (stderrBytes > MCP_PROBE_MAX_RESPONSE_BYTES) {
        stderr = stderr.slice(-MCP_PROBE_MAX_RESPONSE_BYTES)
        stderrBytes = MCP_PROBE_MAX_RESPONSE_BYTES   // the tail is a character window; stop re-measuring
      }
    })
    child.on('error', (/** @type {any} */ error) => {
      clearTimeout(timer)
      fail(error.code === 'ENOENT'
        ? `command not found: ${cfg.command.trim().split(/\s+/)[0]}`
        : `failed to start '${cfg.command}': ${error.message}`)
    })
    child.on('close', (/** @type {any} */ code) => {
      stderr += stderrDecoder.decode()
      if (!settled) {
        clearTimeout(timer)
        const tail = stderr.trim().slice(-2_000)
        fail(`server process exited with code ${String(code)}${tail ? ': ' + tail : ''}`)
      }
    })

    // Kick off the handshake once the process is up. If spawn already failed
    // the 'error' event settles first.
    child.on('spawn', () => {
      send('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'dsh-plugin-admin', version: '0.0.1' },
      })
    })
  })
}

/**
 * MCP streamable-http probe: POST initialize over HTTP and wait for a
 * response. Handles both plain-JSON and SSE (text/event-stream) responses.
 * @param cfg - streamable-http config.
 * @returns {Promise<{ok: any, serverInfo?: any, toolCount?: any, tools?: any, toolRequired?: any, pingOk?: any, error?: any}>}.
 *   `tools`/`toolRequired` ride along when the server answered tools/list.
 */
/** @param {Record<string, any>} cfg
 * @param {any} [callRequest] */
function probeMcpHttp(cfg, callRequest) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (/** @type {any} */ outcome) => {
      if (settled) return
      settled = true
      resolve(outcome)
    }
    const fail = (/** @type {string} */ error) => finish({ ok: false, error })
    // A tools/call does real work (unlike a listing) — longer budget.
    const budget = callRequest ? MCP_TOOLCALL_TIMEOUT_MS : MCP_PROBE_HTTP_TIMEOUT_MS
    // Every step of the sequence (initialize, ping, tools/list, tools/call)
    // rides that same budget: a cold-start server that is slow to answer the
    // handshake or the listing must not be failed at the short probe timeout
    // while the tool-call budget is still open. The outer timer below still
    // bounds the whole probe.
    const stepTimeoutMs = budget
    const timer = setTimeout(() => {
      fail(`probe timed out after ${budget}ms — no HTTP response from ${cfg.url}`)
    }, budget)

    const doProbe = async () => {
      try {
        const init = {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(cfg.headers || {}),
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-11-25',
              capabilities: {},
              clientInfo: { name: 'dsh-plugin-admin', version: '0.0.1' },
            },
          }),
        }
        const controller = new AbortController()
        const abortTimer = setTimeout(() => controller.abort(), stepTimeoutMs)
        let response
        try {
          response = await fetch(cfg.url, { ...init, signal: controller.signal })
        } finally {
          clearTimeout(abortTimer)
        }
        if (!response.ok) {
          fail(`HTTP ${response.status} ${response.statusText} from ${cfg.url}`)
          return
        }
        const contentType = (response.headers.get('content-type') || '').toLowerCase()
        let serverInfo
        /** The NEGOTIATED protocol version — the server may answer with an
         * older one than we requested, and the follow-up header must carry
         * what was agreed, not what we asked for. */
        let negotiatedProtocol = /** @type {any} */ (null)
        let matched = false
        if (contentType.includes('text/event-stream')) {
          if (response.body === null) {
            fail('MCP server returned an empty body')
            return
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let acc = ''
          // Byte-based, like every other cap (stdio measures BYTES — see the
          // budget comment there): a CJK/emoji-heavy answer reaches the label
          // value at up to 3x the code-unit count.
          let accBytes = 0
          while (true) {
            const { done, value } = await reader.read()
            if (settled) {
              // The budget timer fired (or a sibling failure landed) while we
              // were awaiting a frame — stop consuming and release the stream
              // instead of draining it to the server's whim.
              try { reader.cancel() } catch { /* stream already gone */ }
              return
            }
            if (done) break
            acc += decoder.decode(value, { stream: true })
            accBytes += value.byteLength
            if (accBytes > MCP_PROBE_MAX_RESPONSE_BYTES) {
              try { reader.cancel() } catch { /* stream already gone */ }
              fail('server response exceeded ' + MCP_PROBE_MAX_RESPONSE_BYTES + ' bytes')
              return
            }
            // SSE frames: "data: {...}\n\n"
            const frames = acc.split('\n\n')
            acc = frames.pop() ?? ''
            for (const frame of frames) {
              // SSE concatenates every `data:` line of a frame with '\n'; a
              // server that wraps one JSON payload across several of them
              // must not be read as only its last fragment.
              const dataLines = []
              for (const line of frame.split('\n')) {
                if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
              }
              if (dataLines.length === 0) continue
              try {
                const message = JSON.parse(dataLines.join('\n'))
                if (message.id === 1) {
                  matched = true
                  serverInfo = message.result?.serverInfo
                  negotiatedProtocol = message.result?.protocolVersion
                }
              } catch {
                // ignore malformed SSE data frames
              }
            }
            if (matched) {
              // The initialize answer is in hand: release the stream instead
              // of draining it — a stateful server that holds the per-request
              // SSE open would otherwise run the probe into its budget timer
              // even though the handshake already succeeded.
              try { reader.cancel() } catch { /* stream already gone */ }
              break
            }
          }
          if (!matched) {
            fail('no initialize response in the SSE stream from ' + cfg.url)
            return
          }
        } else {
          // Read the JSON body through the SAME bounded, settle-aware loop as
          // the SSE branch: the initialize fetch's AbortController is closed
          // once the headers land, so a plain response.text() here would hang
          // or buffer unboundedly past the probe budget.
          const reader = response.body?.getReader()
          const decoder = new TextDecoder()
          let text = ''
          let textBytes = 0
          while (reader !== undefined) {
            const { done, value } = await reader.read()
            if (settled) {
              try { reader.cancel() } catch { /* stream already gone */ }
              return
            }
            if (done) break
            text += decoder.decode(value, { stream: true })
            textBytes += value.byteLength
            if (textBytes > MCP_PROBE_MAX_RESPONSE_BYTES) {
              try { reader.cancel() } catch { /* stream already gone */ }
              fail('server response exceeded ' + MCP_PROBE_MAX_RESPONSE_BYTES + ' bytes')
              return
            }
          }
          let message
          try {
            message = JSON.parse(text)
          } catch {
            fail('server returned non-JSON response from ' + cfg.url)
            return
          }
          if (message.id !== 1) {
            fail('server returned a response without the initialize id from ' + cfg.url)
            return
          }
          if (message.error) {
            fail('server rejected initialize: ' + (message.error.message || JSON.stringify(message.error)))
            return
          }
          serverInfo = message.result?.serverInfo
          negotiatedProtocol = message.result?.protocolVersion
        }
        // Stateful servers mint a session at initialize; every follow-up
        // must carry it or the server answers as a stranger. The negotiated
        // protocol version rides the follow-ups too (MCP 2025-06-18+): a
        // server that validates the header strictly used to answer every
        // ping/tools/list/tools/call as a protocol violation, making the
        // probe read MORE broken than the real SDK's session.
        const sessionId = response.headers.get('mcp-session-id')
        const followHeaders = {
          ...init.headers,
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
          ...(typeof negotiatedProtocol === 'string' && negotiatedProtocol !== ''
            ? { 'MCP-Protocol-Version': negotiatedProtocol }
            : {}),
        }
        // 展开整个 init（method: POST 必须保留，body 由每个后续调用覆盖），
        // 只替换 headers——只发 { headers } 会把 POST 丢成默认 GET。
        const followInit = (sessionId !== null || (typeof negotiatedProtocol === 'string' && negotiatedProtocol !== ''))
          ? { ...init, headers: followHeaders }
          : init
        // MCP lifecycle: the client MUST send notifications/initialized right
        // after the initialize answer, before anything else — the stdio branch
        // has always done this, and so does the real SDK client. A server that
        // validates session state used to reject this probe's ping/tools/list
        // while the real mount worked, so "test connection" misled users into
        // deleting a working server. A notification has no reply to match: 202
        // / empty bodies are success, and a failure is NOT fatal — it only
        // rides the probe's diagnostics.
        let initializedNoticeError = /** @type {any} */ (null)
        try {
          const notice = await fetch(cfg.url, {
            ...followInit,
            signal: AbortSignal.timeout(stepTimeoutMs),
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
          })
          if (!notice.ok) initializedNoticeError = `notifications/initialized answered HTTP ${notice.status} ${notice.statusText}`
          // Nothing to parse in a notification's answer — release the body so
          // the connection returns to the pool instead of pinning the server.
          try { await notice.body?.cancel() } catch { /* body absent or already gone */ }
        } catch (error) {
          initializedNoticeError = `notifications/initialized failed: ${error instanceof Error ? error.message : messageOf(error)}`
        }
        // Optional follow-up ping to prove the session stays usable, then
        // ask for the tool list so the UI can show what the server offers.
        let pingOk = true
        /** @type {any[]} */
  let toolList = []
        /** @type {string|null} */
        let toolListError = /** @type {any} */ (null)
        try {
          const ping = await fetch(cfg.url, {
            ...followInit,
            signal: AbortSignal.timeout(stepTimeoutMs),
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: {} }),
          })
          if (!ping.ok) pingOk = false
          if (pingOk) {
            const listed = await httpToolList(cfg.url, followInit, stepTimeoutMs)
            toolList = listed.tools
            toolListError = listed.error
          }
        } catch {
          pingOk = false
        }
        const tools = toolList.map(tool => tool.name)
        const outcome = {
          ok: true,
          serverInfo,
          toolCount: tools.length,
          tools,
          toolRequired: toolRequiredMap(toolList),
          pingOk,
          // Filled below when the caller requested a tools/call follow-up.
          // Cast the null so the property is typed `any` rather than pinned to
          // the literal `null` by the initializer (strictNullChecks rejects the assignment below).
          toolCall: /** @type {any} */ (null),
          // Only present when the listing failed — the panel would otherwise
          // read an empty roster as "this server offers no tools".
          ...(toolListError === null ? {} : { toolListError }),
          // Only present when the lifecycle notification could not be
          // delivered — non-fatal, but the panel can show why a strict
          // server still limped.
          ...(initializedNoticeError === null ? {} : { initializedNoticeError }),
        }
        if (callRequest) {
          if (toolListError !== null) {
            fail(`could not list this server's tools: ${toolListError}`)
            return
          }
          if (!tools.includes(callRequest.tool)) {
            fail(`tool '${callRequest.tool}' is not offered by this server (offers: ${tools.join(', ') || 'none'})`)
            return
          }
          outcome.toolCall = await httpToolCall(cfg.url, followInit, callRequest.tool, callRequest.arguments,
            typeof cfg.toolCallTimeoutMs === 'number' && Number.isFinite(cfg.toolCallTimeoutMs) && cfg.toolCallTimeoutMs > 0
              ? cfg.toolCallTimeoutMs
              : MCP_TOOLCALL_TIMEOUT_MS)
        }
        finish(outcome)
      } catch (error) {
        fail(error instanceof Error && error.name === 'AbortError'
          ? `connection to ${cfg.url} timed out`
          : `HTTP request to ${cfg.url} failed: ${error instanceof Error ? error.message : messageOf(error)}`)
      } finally {
        clearTimeout(timer)
      }
    }
    void doProbe()
  })
}

/**
 * Read one fetch response body as text under a hard length cap — the same
 * bound the SSE reader loops enforce on their accumulation. A plain-JSON
 * reply is fully buffered before parsing, so without the cap a misbehaving
 * server could balloon host memory on a non-SSE answer while every other
 * read path stays bounded.
 * @param {any} response - the fetch Response to read.
 * @param {number} maxBytes - cap on the accumulated text length.
 * @returns the body text.
 * @throws {Error} when the body exceeds the cap.
 */
export async function readBoundedText(response, maxBytes) {
  const reader = response.body !== null && typeof response.body === 'object' && typeof response.body.getReader === 'function'
    ? response.body.getReader()
    : null
  if (reader === null) {
    // No streamable body (unusual fetch implementations): read whole, then
    // enforce the cap on the result — the check still fails loud, it just
    // cannot bound the buffering. Byte-measured like the streaming path.
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('server response exceeded ' + maxBytes + ' bytes')
    return text
  }
  const decoder = new TextDecoder()
  let acc = ''
  let accBytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    acc += decoder.decode(value, { stream: true })
    accBytes += value.byteLength
    if (accBytes > maxBytes) {
      try { reader.cancel() } catch { /* stream already gone */ }
      throw new Error('server response exceeded ' + maxBytes + ' bytes')
    }
  }
  return acc + decoder.decode()
}

/**
 * Fire one `tools/call` against a streamable-http MCP server, handling both
 * plain-JSON and SSE responses. Best-effort: any transport failure returns a
 * normalized error-shaped result instead of throwing.
 * @param {string} url - MCP endpoint URL.
 * @param {Record<string, any>} init - base request init (headers, session id already applied).
 * @param {string} name - tool name.
 * @param {Record<string, any>} args - tool arguments object (MCP `arguments`).
 * @param {number} [timeoutMs] - per-request budget; defaults to the module cap.
 *   The entry's own `toolCallTimeoutMs` rides through when set (host Config
 *   field) — a probe should mirror what the real client would wait.
 * @returns normalizeMcpToolResult-shaped payload.
 */
async function httpToolCall(url, init, name, args, timeoutMs = MCP_TOOLCALL_TIMEOUT_MS) {
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : MCP_TOOLCALL_TIMEOUT_MS
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(budget),
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name, arguments: args } }),
    })
    if (!response.ok) {
      return { isError: true, text: `HTTP ${response.status} ${response.statusText}`, truncated: false, content: [] }
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    /** @type {Record<string, any>|null} */
    let message = /** @type {any} */ (null)
    if (contentType.includes('text/event-stream')) {
      if (response.body === null) {
        return { isError: true, text: 'MCP server returned an empty body', truncated: false, content: [] }
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let acc = ''
      let accBytes = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        acc += decoder.decode(value, { stream: true })
        accBytes += value.byteLength
        // 与其他读路径同一份上限（字节计量，同 stdio）：server 只要不发带匹配
        // id 的帧（或永不发帧边界），acc 会一直涨到 AbortSignal 超时——本地快
        // 速端点足以吃掉数 GB。超限即放弃，预算定时器照常收尾其余连接。
        if (accBytes > MCP_PROBE_MAX_RESPONSE_BYTES) {
          try { reader.cancel() } catch { /* stream already gone */ }
          return { isError: true, text: `SSE response exceeded the ${MCP_PROBE_MAX_RESPONSE_BYTES}-byte probe cap`, truncated: true, content: [] }
        }
        const frames = acc.split('\n\n')
        acc = frames.pop() ?? ''
        for (const frame of frames) {
          // Every `data:` line of a frame belongs to the same payload (SSE
          // joins them with '\n'); keeping only the last one would drop a
          // multi-line JSON answer on the floor.
          const dataLines = []
          for (const line of frame.split('\n')) {
            if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (dataLines.length === 0) continue
          try {
            const parsed = JSON.parse(dataLines.join('\n'))
            if (parsed.id === 4) { message = parsed; break }
          } catch {
            // ignore malformed SSE data frames
          }
        }
        if (message !== null) {
          // The tools/call answer is in hand: cancel the reader so a server
          // that keeps the per-request SSE open cannot pin the connection
          // until the timeout signal fires.
          try { reader.cancel() } catch { /* stream already gone */ }
          break
        }
      }
    } else {
      // Same bound as every other read path (see readBoundedText): a
      // plain-JSON reply is fully buffered before parsing, so the cap is
      // what keeps a misbehaving server from ballooning host memory.
      message = JSON.parse(await readBoundedText(response, MCP_PROBE_MAX_RESPONSE_BYTES))
    }
    if (message === null) {
      return { isError: true, text: 'no tools/call response in the SSE stream', truncated: false, content: [] }
    }
    if (message.error) {
      return { isError: true, text: 'server rejected tools/call: ' + (message.error.message || JSON.stringify(message.error)), truncated: false, content: [] }
    }
    return normalizeMcpToolResult(message.result)
  } catch (error) {
    return { isError: true, text: 'tools/call failed: ' + (error instanceof Error ? error.message : messageOf(error)), truncated: false, content: [] }
  }
}

/**
 * Ask a streamable-http MCP server for its tool list (tools/list), handling
 * both plain-JSON and SSE responses. Best-effort: a transport failure comes
 * back as `{ tools: [], error }` rather than a throw, so the caller can tell
 * "this server offers no tools" apart from "the listing itself failed".
 * @param {string} url - MCP endpoint URL.
 * @param {Record<string, any>} init - base request init (headers).
 * @param {number} timeoutMs - per-request budget (the probe's own step budget).
 * @returns {Promise<{ tools: Record<string, any>[]; error: string|null; }>} the raw tool objects
 * (name-carrying), so callers can derive both the name list and each tool's
 * inputSchema-required params.
 */
async function httpToolList(url, init, timeoutMs = MCP_PROBE_HTTP_TIMEOUT_MS) {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
    })
    if (!response.ok) return { tools: [], error: `HTTP ${response.status} ${response.statusText}` }
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    let tools = []
    if (contentType.includes('text/event-stream')) {
      if (response.body === null) {
        return { tools: [], error: 'MCP server returned an empty body' }
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let acc = ''
      let accBytes = 0
      let matched = false
      while (!matched) {
        const { done, value } = await reader.read()
        if (done) break
        acc += decoder.decode(value, { stream: true })
        accBytes += value.byteLength
        // Same cap as httpToolCall's SSE branch (byte-measured, like stdio): a
        // server that streams frames without a matching id must not balloon
        // host memory until the timeout signal fires.
        if (accBytes > MCP_PROBE_MAX_RESPONSE_BYTES) {
          try { reader.cancel() } catch { /* stream already gone */ }
          return { tools: [], error: `SSE response exceeded the ${MCP_PROBE_MAX_RESPONSE_BYTES}-byte probe cap` }
        }
        const frames = acc.split('\n\n')
        acc = frames.pop() ?? ''
        for (const frame of frames) {
          // Same per-frame join as httpToolCall: SSE spreads one payload
          // across consecutive `data:` lines.
          const dataLines = []
          for (const line of frame.split('\n')) {
            if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (dataLines.length === 0) continue
          try {
            const message = JSON.parse(dataLines.join('\n'))
            if (message.id === 3 && Array.isArray(message.result?.tools)) {
              tools = message.result.tools
              matched = true
            }
          } catch {
            // ignore malformed SSE data frames
          }
        }
        if (matched) {
          // Stop draining once the listing arrived — same early-release rule
          // as httpToolCall's SSE branch.
          try { reader.cancel() } catch { /* stream already gone */ }
        }
      }
      // The stream ENDED without a frame carrying our id: that is a failed
      // listing, not an empty one — answering `tools: []` here rendered the
      // failure as "this server has no tools" in the panel (the initialize
      // path makes the same distinction with its own no-response error).
      if (!matched) {
        return { tools: [], error: 'no tools/list response in the SSE stream' }
      }
    } else {
      const text = await readBoundedText(response, MCP_PROBE_MAX_RESPONSE_BYTES)
      const message = JSON.parse(text)
      // Same rule for the plain-JSON shape: a body that parses but does not
      // carry the reply to OUR id is a failed listing, not an empty tool set.
      if (!Array.isArray(message.result?.tools)) {
        return { tools: [], error: message.error !== undefined && message.error !== null
          ? `tools/list 失败：${typeof message.error === 'object' && message.error !== null ? JSON.stringify(message.error) : String(message.error)}`
          : 'tools/list response carried no tool array' }
      }
      tools = message.result.tools
    }
    return {
      tools: tools.filter((/** @type {any} */ tool) => tool !== null && typeof tool === 'object' && typeof tool.name === 'string'),
      error: null,
    }
  } catch (error) {
    return {
      tools: [],
      error: error instanceof Error ? error.message : messageOf(error),
    }
  }
}
