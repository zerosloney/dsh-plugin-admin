/**
 * Source-level contract probe against the dsh checkout this plugin rides.
 *
 * dsh-plugin-admin imports NOTHING from dsh on purpose — every integration
 * point is duck-typed against the live Cordis context, and the verify scripts
 * stub those services, so a core contract change surfaces only as silent
 * breakage in a real deployment (the 2026-09 SessionHandle.read() return-shape
 * change broke three panel features with a fully green `npm test`). This probe
 * closes that gap the cheap way: it reads the checkout's TypeScript SOURCES
 * (the source of truth, no build needed) and asserts the distinctive
 * signatures the plugin rides still exist. A changed contract fails loud here,
 * listing exactly which probe drifted.
 *
 * This is a drift ALARM, not a type checker: probes target stable, load-bearing
 * lines, so routine refactors pass while contract changes trip them. When one
 * trips, diff the named file against the plugin expectation before upgrading.
 *
 * Checkout resolution: $DSH_CHECKOUT, else the sibling `deepseek-harness`
 * directory. Missing checkout → SKIP (exit 0), so `npm test` stays green on
 * machines without one.
 *
 * Run: node scripts/integration-check.mjs
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
/** The plugin's own client sources: the atom imports live here (see the
 * ui-primitives probe). Resolved in the PLUGIN tree, not the checkout. */
const PLUGIN_CLIENT_DIR = join(here, '..', 'src', 'client')
/** The plugin's own lib sources (host-duck-typing mirrors the probes pin). */
const PLUGIN_LIB_DIR = join(here, '..', 'lib')
const CHECKOUT = process.env.DSH_CHECKOUT ?? join(here, '..', '..', 'deepseek-harness')

if (!existsSync(join(CHECKOUT, 'package.json'))) {
  // On a developer machine without a checkout this is a legitimate SKIP. Under
  // CI it is NOT: a probe that skipped every contract reports the same green as
  // one that enforced them, which is exactly how upstream drift reaches a
  // release unnoticed. CI must check the pinned ref out first (see
  // .github/workflows/ci.yml) and hand its path over in DSH_CHECKOUT.
  const message = `integration-check: no dsh checkout at ${CHECKOUT}`
  if (process.env.CI !== undefined && process.env.CI !== '') {
    console.error(message)
    console.error('  CI must check out the pinned dsh ref and set DSH_CHECKOUT before running the gate — '
      + 'a skipped seam probe enforces nothing (see .github/workflows/ci.yml).')
    process.exit(1)
  }
  console.log(`${message} — SKIP (set DSH_CHECKOUT to probe the real contracts)`)
  process.exit(0)
}

/** Slash-normalized file text, or null when the file is absent. */
function readSource(rel) {
  const path = join(CHECKOUT, ...rel.split('/'))
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

/** Resolve an `export … from './x.ts'` specifier against the importing file. */
function resolveSpecifier(fromRel, specifier) {
  const parts = fromRel.split('/').slice(0, -1)
  for (const segment of specifier.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') parts.pop()
    else parts.push(segment)
  }
  const path = parts.join('/')
  // `.tsx`/`.jsx` are as real as `.ts` here: the icon barrel is `index.tsx`,
  // and rejecting it silently turned a star re-export into "not exported".
  return /\.(?:[cm]?[jt]sx?)$/.test(path) ? path : `${path}.ts`
}

/**
 * A package ENTRY POINT's public type surface: the file itself plus every
 * module it re-exports with `export * from './x.ts'` / `export { … } from
 * './x.ts'`.
 *
 * Why: upstream moves declarations into their own module and keeps the entry
 * point as a barrel. 45568662 "refactor(tools): separate scoped executors from
 * tool registration" moved the tool decision unions from
 * packages/core/tools/src/index.ts into contracts.ts and left index.ts:407 as
 * `export * from './contracts.ts'` — the entry point the plugin's types
 * resolve through, and the contract, are unchanged. A probe that greps only
 * the barrel file therefore reports a false drift. Probes opt in with
 * `followReexports: true` (the merged text is only correct for probes whose
 * checks are all positive assertions; the rest stay single-file).
 *
 * Bounded to two re-export levels, each module read once, so a cycle cannot
 * loop. Returns null when the entry point itself is absent.
 */
function readBarrel(rel) {
  const merge = (sourceRel, depth, seen) => {
    if (depth < 0 || seen.has(sourceRel)) return ''
    const text = readSource(sourceRel)
    if (text === null) return ''
    seen.add(sourceRel)
    let merged = text
    for (const match of text.matchAll(/export\s+(?:\*|\{[^}]*\})\s*from\s*'(\.[^']+)'/g)) {
      merged += `\n${merge(resolveSpecifier(sourceRel, match[1]), depth - 1, seen)}`
    }
    return merged
  }
  const path = join(CHECKOUT, ...rel.split('/'))
  return existsSync(path) ? merge(rel, 2, new Set()) : null
}

/**
 * The top-level parameters of a `callee(…)` declaration: comma-split at
 * nesting depth 0 so generic and object parameter types survive. Returns null
 * when the callee is not declared or its parentheses do not balance.
 */
function paramsOf(text, callee) {
  const at = text.indexOf(`${callee}(`)
  if (at === -1) return null
  const open = at + callee.length
  let depth = 0
  let close = -1
  for (let index = open; index < text.length; index++) {
    if (text[index] === '(') depth++
    else if (text[index] === ')' && --depth === 0) {
      close = index
      break
    }
  }
  if (close === -1) return null
  const params = []
  let current = ''
  let nesting = 0
  for (const ch of text.slice(open + 1, close)) {
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') nesting++
    else if (ch === ')' || ch === ']' || ch === '}') nesting--
    else if (ch === '>' && nesting > 0 && !current.trimEnd().endsWith('=')) nesting--
    if (ch === ',' && nesting === 0) {
      params.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim() !== '') params.push(current.trim())
  return params
}

/**
 * The body of a top-level declaration: from its header line to the first
 * column-0 closing brace (TypeScript top-level blocks are not indented).
 */
function blockOf(text, headerNeedle) {
  const at = text.indexOf(headerNeedle)
  if (at === -1) return null
  const end = text.indexOf('\n}', at)
  return end === -1 ? text.slice(at) : text.slice(at, end)
}

/** Literal-substring check builder (fixed strings, no regex escaping). */
const has = (...needles) => (text) => needles.every(needle => text.includes(needle))

/** Every contract the plugin rides. One drifted check = one loud failure. */
const PROBES = [
  {
    id: 'SessionHeader shape',
    file: 'packages/core/session/src/types.ts',
    checks: [
      ['SessionHeader block exists', t => blockOf(t, 'export interface SessionHeader') !== null],
      ['SessionHeader carries NO title (display title lives in projections/session-title events)', t => !/readonly title[?:]/.test(blockOf(t, 'export interface SessionHeader'))],
      // `origin` is a NAMED alias on 0.3.0+ (`SessionOrigin`, widened to
      // subagent | side | rewind) and an inline literal on the 0.2.x baseline;
      // the plugin only ever compares it, so accept either spelling.
      ['SessionHeader keeps id/createdAt/cwd/isSeeded/origin/delegationDepth', t => {
        const block = blockOf(t, 'export interface SessionHeader')
        return has('readonly id: SessionId', 'readonly createdAt: number', 'readonly cwd?: string', 'readonly isSeeded: boolean', 'readonly delegationDepth?: number')(block)
          && (block.includes("readonly origin?: 'subagent'") || block.includes('readonly origin?: SessionOrigin'))
      }],
      ['SESSION_FORMAT_VERSION constant still declared', t => /SESSION_FORMAT_VERSION = \d+/.test(t)],
    ],
  },
  {
    id: 'SessionHandle.read result',
    file: 'packages/session/session-persistence/src/handle.ts',
    checks: [
      [
        'read() returns { eventState, events } (current) or the bare event array (legacy) — readEventsOf tolerates exactly these two',
        t => {
          const wrapper = /read\(offset\?: number, length\?: number, options\?: SessionHandleReadOptions\): Promise<SessionHandleReadResult>/.test(t)
          const bare = /read\(offset\?: number, length\?: number, options\?: SessionHandleReadOptions\): Promise<readonly SessionEvent\[\]>/.test(t)
          if (wrapper) return /readonly events: readonly SessionEvent\[\]/.test(t)
          return bare
        },
      ],
    ],
  },
  {
    id: 'JSONL physical layout (sessionLogDirFor mirror)',
    file: 'packages/session/session-persistence-jsonl/src/format.ts',
    checks: [
      ['encodeSegment ~XXXX escape unchanged', t => t.includes("out += '~' + code.toString(16).toUpperCase().padStart(4, '0')")],
      ['projectKey slug wrap --…-- and 251 bound unchanged', t => t.includes('return `--${slug.slice(0, 251)}--`')],
      ['generation log lives inside sessionDir(root, cwd, id)', t => t.includes('join(sessionDir(root, cwd, id)')],
      ['projectKey separator set still / \\ :', t => /if \(ch === '\/' \|\| ch === '\\\\' \|\| ch === ':'\)/.test(t)],
    ],
  },
  {
    id: 'commands registry contract',
    file: 'packages/interaction/commands/src/types.ts',
    checks: [
      ['CommandInputDescriptor.attachments flag', t => /readonly attachments\?: boolean/.test(blockOf(t, 'export interface CommandInputDescriptor'))],
      ['CommandResult kinds success/error', t => has("kind: 'success'", "kind: 'error'")(blockOf(t, 'export type CommandResult'))],
    ],
  },
  {
    id: 'agent runtime surface',
    file: 'packages/core/agent/src/runtime-types.ts',
    checks: [
      ['steer/inject/followup take a UserMessage', t => has('steer(message: UserMessage)', 'inject(message: UserMessage)', 'followup(message: UserMessage)')(t)],
      ['Agent exposes its scoped ctx', t => t.includes('readonly ctx: Context')],
      ["AgentStatus is 'idle' | 'running'", t => /AgentStatus = 'idle' \| 'running'/.test(t)],
      ["waterfall/emit events: pre-step, session-start/created, disposed, turn-stopping", t => {
        // dsh 0.1.6-alpha.2 absorbed `agent/session-start` into `agent/created`
        // (the same announce step, payload plus a `source: SessionStartSource`
        // discriminator); older builds used the separate `'agent/session-start'`
        // event. The plugin subscribes to BOTH edges, de-duplicated per agent
        // (project-agents.js / project-hooks.js), so accepting either here stays
        // honest instead of masking a dropped subscription.
        const hasSessionStart = t.includes("'agent/session-start'") || t.includes("'agent/created'")
        return has("'agent/pre-step'", "'agent/disposed'", "'agent/turn-stopping'")(t) && hasSessionStart
      }],
      ['PreStepDecision keeps reject/enter', t => has("kind: 'reject'", "kind: 'enter'")(blockOf(t, 'export type PreStepDecision'))],
    ],
  },
  {
    id: 'tool decision unions',
    file: 'packages/core/tools/src/index.ts',
    // index.ts is a BARREL: 45568662 moved these declarations into
    // contracts.ts and left `export * from './contracts.ts'` behind, so the
    // probing text is the entry point's whole public surface — exactly what the
    // plugin's types resolve through — not just the one file that used to hold
    // it.
    followReexports: true,
    checks: [
      ['PreToolDecision deny/ask', t => {
        // dsh 0.1.6-alpha.2 added an optional `info?: ToolErrorInfo` after the
        // deny branch's `reason: string`, and added a new `'cancel'` variant.
        // Match the discriminators plus the `reason` field project-hooks
        // actually emits, instead of the full branch literal.
        const block = blockOf(t, 'export type PreToolDecision')
        if (block === null) return false
        return /kind: 'deny'/.test(block) && /kind: 'ask'/.test(block) && /reason: string/.test(block)
      }],
      // dsh 0.3.0 inserted `info?: ToolErrorInfo` between `feedback` and
      // `additionalContexts`. The plugin only builds that branch with those two
      // fields, so require both and ignore what sits between them.
      ['PostToolDecision block carries feedback + additionalContexts', t => {
        const block = blockOf(t, 'export type PostToolDecision')
        return /kind: 'block';[\s\S]*?feedback: ContentBlock\[\];/.test(block) && block.includes('additionalContexts?: UserMessage[]')
      }],
      ['ToolExecutionInput exposes name/arguments', t => has('readonly name: string', 'readonly arguments: unknown')(blockOf(t, 'export interface ToolExecutionInput'))],
    ],
  },
  {
    id: 'approval outcomes',
    file: 'packages/interaction/user-approval/src/index.ts',
    checks: [
      ["outcomes are exactly allowed-once/rejected/cancelled/unavailable", t => t.includes("['allowed-once', 'rejected', 'cancelled', 'unavailable']")],
    ],
  },
  {
    id: 'sessionQuery search contract',
    file: 'packages/session-query/session-query/src/types.ts',
    checks: [
      ['SessionSearchRequest rides { query, limit }', t => has('query: string', 'limit?: number')(blockOf(t, 'export interface SessionSearchRequest'))],
      ['SessionSearchPage carries items', t => /items: readonly T\[\]/.test(blockOf(t, 'export interface SessionSearchPage'))],
      ['SessionEventSearchHit carries snippet', t => /snippet: string/.test(blockOf(t, 'export interface SessionEventSearchHit'))],
    ],
  },
  {
    // N-19: the 全文搜索 banner in the sessions panel only appears when the
    // host reports this exact code. The plugin reads `error.code` off the thrown
    // value (lib/session-admin.js:2031) and turns it into a message prefix the
    // client matches. If upstream renames the code the banner silently dies —
    // a dead UI, not an error — so the literal is pinned on both the declaration
    // and the throw site.
    id: 'session-query search-disabled error code',
    // Ordered candidates across layouts: 0.2.x keeps the package under
    // packages/experimental/tool-session-query, the 0.1.7 support floor still
    // ships it as packages/session-query/* (the experimental split came later).
    // The probe pins the CONTRACT, not one path.
    files: [
      'packages/experimental/tool-session-query/src/service-boundary.ts',
      'packages/session-query/tool-session-query/src/service-boundary.ts',
    ],
    checks: [
      ['SESSION_QUERY_SEARCH_DISABLED is a declared boundary code',
        t => /SESSION_QUERY_SEARCH_DISABLED\s*:\s*\{/.test(t) && /code:\s*'SESSION_QUERY_SEARCH_DISABLED'/.test(t)],
    ],
  },
  {
    // The other half of N-19: the code has to be THROWN by the backend the
    // plugin actually calls, not merely declared in a type table.
    id: 'session-query search-disabled throw site',
    file: 'packages/session-query/session-query-sqlite/src/index.ts',
    checks: [
      ['the sqlite backend throws SESSION_QUERY_SEARCH_DISABLED', t => t.includes("'SESSION_QUERY_SEARCH_DISABLED'")],
    ],
  },
  {
    // P1-C follow-up: the premise this probe used to pin has COLLAPSED. dsh
    // 0.2.2 made the session binding optional — create(request,
    // actorSessionId?, signal?) — and gave session-less tasks an official
    // path: the Remote form (remoteCreate) passes undefined as the actor
    // session. This probe's own trigger clause said that collapse means the
    // cron panel's justification "should be reconsidered (not silently
    // kept)"; the plugin still ships its own cron (lib/cron-admin.js) and
    // never calls ctx.schedule, so that reconsideration is now DUE on the
    // roadmap. The probe pins the CURRENT semantics so any further shift
    // (session binding re-tightened, the Remote create path dropped) still
    // trips.
    id: 'schedule create() session semantics',
    file: 'packages/schedule/schedule/src/index.ts',
    checks: [
      ['create(request, actorSessionId?, signal?) — the session binding is optional since 0.2.2',
        t => /async\s+create\(\s*request:\s*ScheduleCreateRequest,\s*actorSessionId\?:\s*SessionId/.test(t)],
      ["@Remote('create') remoteCreate is the official session-less path (actor session = undefined)",
        t => /@Remote\('create'\)\s+async remoteCreate\(request: ScheduleCreateRequest, signal\?: AbortSignal\)/.test(t)
          && t.includes('this.create(request, undefined, signal)')],
      ['catalog() reads the whole Host catalogue, not one session',
        t => /@Remote\('catalog'\)/.test(t)],
      ['create() accepts a cron selector through request.timing (ScheduleTiming keeps a kind:\'cron\' member)',
        t => t.includes('createScheduleRecord(id, request.title, request.prompt, request.timing, now)')
          && (() => {
            const types = readSource('packages/schedule/schedule/src/types.ts')
            return types !== null && /\{ readonly kind: 'cron'; readonly cron: CronInput \}/.test(types)
          })()
          && (() => {
            const update = readSource('packages/schedule/schedule/src/update.ts')
            return update !== null && update.includes("case 'cron': return createCronScheduleRecord(id, prompt, timing.cron, now, title)")
          })()],
    ],
  },
  {
    id: 'projection-cache read face (display title + token totals)',
    // The plugin reads a stored Session's cached title and token totals. dsh
    // 0.2.x served them as `sessionProjectionCache.cachedSnapshot(header)`;
    // 0.3.0 removed that facade and serves the same checkpoint through
    // `sessionProjections.getProjectionsFromCache(header, keys?, options?)`.
    // lib/session-admin.js `projectionSnapshotOf` reads whichever exists, so
    // the contract this probe pins is: a cache read that takes the stored
    // SessionHeader, keeps every later parameter optional, and hands back a
    // `values` map.
    files: [
      'packages/session/session-projection/src/index.ts',
      'packages/session/session-projection-cache/src/index.ts',
    ],
    checks: [
      ['a cache read takes the stored SessionHeader and exposes the values map', () => {
        const projection = readSource('packages/session/session-projection/src/index.ts') ?? ''
        const cache = readSource('packages/session/session-projection-cache/src/index.ts') ?? ''
        const optionalRest = (params) => params.slice(1).every(param => /\?\s*:/.test(param) || param.includes('='))
        // 0.3.0+: the projection service face. Keys and options are optional,
        // so the plugin's `(header, keys, options)` call stays type-safe.
        // paramsOf takes the FIRST occurrence, and this package documents the
        // call in prose above the method; start at the definition line.
        const atDefinition = projection.search(/\n\s*getProjectionsFromCache\(/)
        const modern = atDefinition === -1 ? null : paramsOf(projection.slice(atDefinition), 'getProjectionsFromCache')
        if (modern !== null && modern.length > 0 && /^header\??\s*:\s*SessionHeader$/.test(modern[0]) && optionalRest(modern)) {
          return /ProjectionSnapshot\s*\|\s*undefined/.test(projection)
        }
        // 0.1.7–0.2.x: the cache service face. A second parameter must remain
        // the projection-key filter — a re-added event-count cut would change
        // what the read means even though the call still compiles.
        const legacy = paramsOf(cache, 'cachedSnapshot')
        if (legacy === null || legacy.length === 0) return false
        if (!/^meta\??\s*:\s*SessionHeader$/.test(legacy[0])) return false
        return optionalRest(legacy)
          && (legacy.length === 1 || /ProjectionKey|keyof\s+SessionProjectionMap/.test(legacy[1]))
      }],
    ],
  },
  {
    id: 'projection-cache checkpoint identity',
    file: 'packages/session/session-projection-cache/src/index.ts',
    checks: [
      ['identityOf only rejects non-zero cut on unseeded headers', t => /!header\.isSeeded && cut !== 0/.test(t)],
    ],
  },
  {
    id: 'agentPresets catalog',
    file: 'packages/preset/agent-preset-registry/src/index.ts',
    checks: [
      ['list() is async (the webhook panel awaits it)', t => /async list\(\): Promise<AgentPreset\[\]>/.test(t)],
    ],
  },
  {
    id: 'subprocess handle + collect mode',
    file: 'packages/subprocess/subprocess/src/types.ts',
    checks: [
      ['handle exposes collected/done/terminate', t => has('readonly collected: SubprocessCollectedOutputs', 'readonly done: Promise<SubprocessOutcome>', 'terminate()')(t)],
      ['collect disposition is bounded { maxBytes }', t => /maxBytes: number/.test(t)],
      ["stdin 'ignore' disposition exists", t => t.includes("'ignore'")],
    ],
  },
  {
    id: 'TokenUsage fields (usage dashboard)',
    file: 'packages/llm/llm/src/types.ts',
    checks: [
      ['TokenUsage keeps inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens', t => has('inputTokens: number', 'outputTokens: number', 'cacheReadTokens?: number', 'cacheWriteTokens?: number')(blockOf(t, 'export interface TokenUsage'))],
    ],
  },
  {
    id: 'MessageSourceMap',
    file: 'packages/llm/llm/src/message.ts',
    checks: [
      // dsh 0.1.7 (V4 sessions) retired the shared `kind: 'plugin'` wrapper:
      // every producer owns its kind. The session admission REFUSES
      // kind:'plugin' outright, so the plugin's project-hooks bridge must
      // write its own `plugin-admin` kind (see lib/project-hooks.js).
      ['user source exists, the shared plugin wrapper is gone', t => has("user: { kind: 'user' }")(blockOf(t, 'export interface MessageSourceMap')) && !/plugin: \{ kind: 'plugin'/.test(t)],
      ['ContextFormed keeps the notice form', t => /readonly form: 'notice'/.test(t)],
    ],
  },
  {
    id: 'webhook source extension',
    // dsh main moved the webhook package to experimental/ (0.2.x keeps the old
    // layout); the CONTRACT members are unchanged across both.
    files: ['packages/experimental/webhook/src/types.ts', 'packages/webhook/webhook/src/types.ts'],
    checks: [
      // 0.4.0 moved the augmentation target to the '@deepseek-ai/dsh-llm/types' subpath;
      // the member shape is unchanged. Accept both module specifiers, match on the interface.
      ["MessageSourceMap webhook member (kind/provider/source/deliveryId/ruleId/form 'notice')", t => (t.includes("declare module '@deepseek-ai/dsh-llm/types'") || t.includes("declare module '@deepseek-ai/dsh-llm'")) && has("readonly kind: 'webhook'", "readonly form: 'notice'", 'readonly deliveryId', 'readonly ruleId')(blockOf(t, 'interface MessageSourceMap'))],
    ],
  },
  {
    id: 'commands invocation shape',
    file: 'packages/interaction/commands/src/index.ts',
    checks: [
      ['handler invocation exposes rawInput (makeHandler substitutes it)', t => t.includes('readonly rawInput: string')],
    ],
  },
  {
    id: 'webhookRuntime seam',
    files: ['packages/experimental/webhook/src/index.ts', 'packages/webhook/webhook/src/index.ts'],
    checks: [
      ['register()/dispatch() exist (generic methods)', t => /\sregister[<(]/.test(t) && /\sdispatch[<(]/.test(t)],
    ],
  },
  {
    id: 'gateway receiver binding',
    file: 'packages/api/gateway/src/index.ts',
    checks: [
      ['Reflect.apply keeps the service receiver (service methods may use `this`)', t => t.includes('Reflect.apply(prepared.method, prepared.receiver, prepared.args)')],
    ],
  },
  {
    id: 'typert descriptor shape',
    file: 'packages/typert/protocol/src/types.ts',
    checks: [
      ['InvocationDescriptor keeps id/service/namespace/method/invocation/parameters/result', t => has('readonly id: string', 'readonly service: string', 'readonly namespace: string', 'readonly method: string', 'readonly invocation:', 'readonly parameters: readonly InvocationParameterDescriptor[]', 'readonly result: TypertCodec')(blockOf(t, 'export interface InvocationDescriptor'))],
      ["direct invocation kind + { name, wire, source: 'json' } parameters", t => has("{ readonly kind: 'direct' }", "readonly name: string", 'readonly wire: string', "readonly source: 'json' | 'lookup'")(t)],
    ],
  },
  {
    id: 'workspaceRegistry seam',
    file: 'packages/workspace/workspace/src/index.ts',
    checks: [
      ['service key workspaceRegistry + archived-set members', t => has("super(ctx, 'workspaceRegistry')", 'archivedSessionIds', 'archiveSession(', 'unarchiveSession(', 'requireState(', 'enqueueOperation(')(t)],
    ],
  },
  {
    id: 'workspace entity detach',
    file: 'packages/workspace/workspace/src/entity.ts',
    checks: [
      ['detachSession(sessionId) exists (deleteSession accounting)', t => /detachSession\(sessionId: SessionId\)/.test(t)],
    ],
  },
  {
    id: 'settings describe seam',
    file: 'packages/settings/settings/src/index.ts',
    checks: [
      ['describe(options?: SettingsDescribeOptions): SettingsDescriptor[] exists (settings-section read)', t => /describe\(options\?: SettingsDescribeOptions\): SettingsDescriptor\[\]/.test(t)],
      ['descriptor carries ns + serialized schema', t => has('ns: SettingsNamespace', 'schema: unknown')(blockOf(t, 'export interface SettingsDescriptor'))],
      // dsh 0.1.7 narrowed `applies` to the literal 'live' (the former
      // SettingsApplies union) — the plugin treats anything !== 'restart'
      // as live, so the narrowing is behavior-compatible.
      ['descriptor carries value/revision/user/applies/secrets (config read + write-only secrets)', t => has('value: unknown', 'revision: number', 'user?: unknown', "applies: 'live'", 'secrets?: RedactedSecret[]')(blockOf(t, 'export interface SettingsDescriptor'))],
      ['SettingsPathOp keeps set/unset', t => has("op: 'set'", "op: 'unset'")(t)],
    ],
  },
  {
    id: 'shell seam (project hooks)',
    file: 'packages/shell/shell/src/types.ts',
    checks: [
      ['request carries workdir/timeoutMs/stdin/env', t => has('workdir?', 'timeoutMs?', 'stdin?')(t)],
    ],
  },
  {
    id: 'shell executor verbs (resolve + execute, never run)',
    // lib/project-hooks.js:664 and lib/workflow-engine.js:364 drive the seam as
    // execute(resolve(request)) then await handle.result(). The 0.1.7
    // convergence replaced the old run(spec)/start(spec) pair, so probing only
    // types.ts FIELDS (the entry above) let `shell.run(...)` ship dead against
    // the very baseline docs/COMPAT.md declares — this entry pins the METHOD
    // names, which is the axis that drifted.
    file: 'packages/shell/shell/src/index.ts',
    checks: [
      ['abstract resolve(request) → spec', t => t.includes('abstract resolve(request: ShellExecRequest): ShellExecSpec')],
      ['abstract execute(spec) → ShellExecution handle', t => t.includes('abstract execute(spec: ShellExecSpec): Promise<ShellExecution>')],
      ['the removed run()/start() verbs stay removed', t => !/abstract (run|start)\(/.test(t)],
      ['the service key stays shell', t => t.includes("super(ctx, 'shell')")],
    ],
  },
  {
    id: 'shell execution handle foreground projection',
    // The result shape the two call sites read: exitCode/stdout.text/stderr.text
    // (project-hooks) and exitCode/stdout/stderr/timedOut/aborted
    // (workflow-engine), reached only through result().
    file: 'packages/shell/shell/src/types.ts',
    checks: [
      ['execute() handle exposes result(): Promise<ShellRunResult>', t => t.includes('result(): Promise<ShellRunResult>')],
      ['ShellRunResult keeps exitCode/timedOut/aborted', t => has('exitCode: number | null', 'timedOut: boolean', 'aborted: boolean')(blockOf(t, 'export interface ShellRunResult'))],
      ['ShellRunResult streams stay CollectedOutput (read through .text)', t => has('stdout: CollectedOutput', 'stderr: CollectedOutput')(blockOf(t, 'export interface ShellRunResult'))],
      ['ShellExecRequest accepts a resolved sandboxPolicy (lib/shell-policy.js passes one)', t => t.includes('sandboxPolicy?: SandboxExecutionPolicy | undefined')],
    ],
  },
  {
    id: 'sandbox policy service (session-addressed resolve)',
    // lib/shell-policy.js resolves the CALLING SESSION's policy. Three contracts
    // make that necessary, and each drifting silently changes the security
    // meaning of the plugin's shell use.
    file: 'packages/sandbox/sandbox-policy/src/index.ts',
    checks: [
      ['SandboxPolicyRequest carries an optional session', t => has('session?: Session', 'mode?: SandboxMode')(blockOf(t, 'export interface SandboxPolicyRequest'))],
      ['resolve(request = {}) stays callable without a session (agentless fallback)', t => t.includes('resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy {')],
      // The boundary is still the calling session's directory, but 0.3.0 asks
      // the working-directory service first (a Session can be moved) and only
      // then falls back to the header cwd; the pre-0.3.0 spelling read the
      // header alone. Either order keeps the plugin's per-call policy read
      // confined to the calling session.
      ['the session cwd becomes the workspace boundary', t => t.includes('session?.header.cwd ?? this.workspaceRoot')
        || t.includes("this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd")],
    ],
  },
  {
    id: 'sandbox policy reference call sites (parity with the tool layer)',
    // tool-bash resolves the policy from the session and fails loud when a
    // confining executor has no ctx.sandboxPolicy — the behaviour this plugin
    // now mirrors. If it changes, the parity argument must be revisited.
    file: 'packages/shell/tool-bash/src/index.ts',
    checks: [
      // 0.4.0 adds the delegation parent's token to the same per-call resolve;
      // older hosts pass only the agent session. Whitespace-normalized so the
      // multi-line object literal and the former one-liner both match.
      ['the tool layer resolves the policy per call from the agent session (and, on 0.4+, the parent token)', t => {
        const flat = t.replace(/\s+/g, ' ')
        return flat.includes('sandboxPolicy?.resolve({ ...exec.agent === undefined ? {} : { session: exec.agent.session }, ...exec.parent === undefined ? {} : { parent: exec.parent.token }, })')
          || t.includes('sandboxPolicy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })')
      }],
      ['a confining executor without ctx.sandboxPolicy fails loud there too', t => t.includes('the mounted bash executor confines but ctx.sandboxPolicy is missing')],
    ],
  },
  {
    id: 'confining executor falls back to a SESSION-LESS policy',
    // This fallback is exactly what an omitted `sandboxPolicy` hits: the
    // deployment default, with the calling session's override dropped. Pinning
    // it documents why the plugin must pass a policy rather than rely on it.
    file: 'packages/shell/pwsh-sandbox/src/index.ts',
    checks: [
      ['request.sandboxPolicy wins; the service default is only the fallback', t => t.includes('sandboxPolicy: request.sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()')],
    ],
  },
  {
    id: 'shell executor confinement advertisement',
    file: 'packages/shell/shell/src/index.ts',
    checks: [
      ['a confining executor advertises it through the sandboxMode getter', t => t.includes('get sandboxMode(): SandboxMode | undefined {')],
    ],
  },
  {
    id: 'shell service key',
    file: 'packages/shell/shell/src/index.ts',
    checks: [
      ["service key 'shell' (plugin inject list)", t => t.includes("super(ctx, 'shell')")],
    ],
  },
  {
    id: 'base composition rows',
    file: 'packages/bundle/base/cordis.patch.yml',
    checks: [
      ['JSONL root stays dshHomePath(sessions) (session log dir derivation)', t => t.includes("root: !!js dshHomePath('sessions')")],
      ['plugin inject keys composed: typert/commands/subagent/tools', t => has('id: typert', 'id: commands', 'id: subagent', 'id: tools')(t)],
    ],
  },
  {
    id: 'client bundle declaration',
    file: 'packages/client/modules/src/index.ts',
    checks: [
      ['dsh.client platform validation (lib/client.js factory registration)', t => /dsh\.client|platform/.test(t)],
    ],
  },
  {
    id: 'mcp-client config keys (mcpAdmin serializer mirror)',
    file: 'packages/mcp/mcp-client/src/index.ts',
    checks: [
      ['toolCallTimeoutMs/failOnStartupError/reconnect config fields', t => has('toolCallTimeoutMs', 'failOnStartupError', 'reconnect')(t)],
      // 热应用按 registry 里的 runtime 注册名找 mcp-client fiber，而注册名是包
      // **导出的** name（`export const name = 'mcp-client'`），不是包名——按包名
      // 匹配在真宿主上 fibers 恒空。宿主改名 = 本探针先红，先补 lib/mcp-admin.js
      // hotApplyMcpEntry 的匹配集再升级。
      ['the exported runtime name stays inside lib/mcp-admin.js\'s fiber match set (drift = update hotApplyMcpEntry)', t => {
        const m = t.match(/export const name = '([^']+)'/)
        if (m === null) return false
        const plugin = readFileSync(join(PLUGIN_LIB_DIR, 'mcp-admin.js'), 'utf8')
        return plugin.includes(`name !== '${m[1]}'`)
      }],
    ],
  },
  {
    id: 'AgentHandle capture shape (installAgentHandleCapture keys)',
    file: 'packages/core/agent/src/index.ts',
    checks: [
      // The handle-capture wrapper only captures objects with these members
      // (closeSession dispose path); a rename here silently degrades online
      // close to "restart to delete".
      ['AgentHandle keeps agent + dispose(): Promise<void>', t => /export interface AgentHandle \{[\s\S]*?agent: Agent[\s\S]*?dispose\(\): Promise<void>/.test(t)],
    ],
  },
  {
    id: 'JSONL private locate (transcript_path hook payload)',
    file: 'packages/session/session-persistence-jsonl/src/index.ts',
    checks: [
      // project-hooks transcriptPathFor duck-types this private method and
      // degrades to '' when absent — the probe only warns about payload drift.
      ['locate(meta: SessionHeader): SessionLocation still declared', t => /private locate\(meta: SessionHeader\): SessionLocation \{/.test(t)],
    ],
  },
  {
    id: 'loader fiber.update seam (MCP + hooks hot-apply)',
    // lib/patch-utils.js:hotApplyFiberConfig centralizes BOTH hot-apply paths
    // (MCP entry edits + hooks-bridge reloads) on fiber.update(config, noSave=true).
    // 0.2.2 moved WHERE noSave is consumed: Cordis update() itself now gates the
    // persistence notification (`if (!noSave) … emit('internal/commit', …)`), and
    // the loader persists programmatic updates through its `internal/commit` hook
    // (vendor/loader/src/index.ts) — the `internal/update` waterfall no longer
    // carries noSave. What the plugin rides is UNCHANGED: the two-positional call
    // form and the "noSave ⇒ don't write the config back" semantic. Until dsh
    // publishes a first-class config-patch hot-apply API (G1), the seam's removal
    // must fail loud here instead of silently turning every hot-apply into a
    // "需重启" fallback.
    file: 'vendor/cordis/src/fiber.ts',
    checks: [
      ['Fiber.update(config, noSave) still declared (return annotation may vary)', t => /update\(config: any, noSave = false\)/.test(t)],
      ['update() itself gates the persistence notification on noSave', t => t.includes("if (!noSave) fiber.context.emit('internal/commit', fiber, config)")],
      ['the update() doc still spells noSave as persistence suppression', t => t.includes('@param noSave Suppress the persistence notification when true.')],
      // The loader side of the seam: this hook is what would rewrite the entry
      // config (and commit the tree) if noSave stopped suppressing the commit.
      ['the loader still persists programmatic updates through its internal/commit hook', () => {
        const loader = readSource('vendor/loader/src/index.ts')
        return loader !== null && loader.includes("ctx.on('internal/commit', (fiber, config) => {")
          && loader.includes('entry.options.config =') && loader.includes('.tree.commit(')
      }],
    ],
  },
  {
    id: 'subagents.start seam (workflow engine)',
    file: 'packages/subagent/subagent/src/index.ts',
    checks: [
      // workflow-engine spawns children through this surface; a signature
      // drift here silently breaks every workflow agent() call. TWO shapes
      // across supported hosts: dsh main replaced the public positional
      // start() with the activation manager (`startActivation(spec:
      // SubagentActivationSpec)` — the plugin duck-types that when present,
      // see lib/workflow-engine.js runAgent), while ≤ 0.2.1.x exposes the
      // positional `start(name, request)` the engine calls directly. Either
      // satisfies the seam.
      ['start surface: activation manager (dsh main) or positional start(name, request) (≤ 0.2.1)', t => t.includes('startActivation(spec: SubagentActivationSpec)') || t.includes('async start(name: string, request: SubagentStartRequest): Promise<SubagentRun>')],
    ],
  },
  {
    id: 'SubagentStartRequest / SubagentRun shape (workflow engine)',
    file: 'packages/subagent/subagent/src/types.ts',
    checks: [
      // There is NO provider field on the request — the plugin passes it as the
      // positional start() name. If a provider key ever appears here, reconcile
      // lib/workflow-engine.js runAgent() before shipping.
      ['request.prompt is a ContentBlock array; request.parent is the caller Agent', t => has('readonly prompt: ContentBlock[]', 'readonly parent: Agent')(blockOf(t, 'export interface SubagentStartRequest'))],
      // pre-0.4: request carries outputSchema + agentOptions (facade opts.schema / opts.model).
      // 0.4.0 removed outputSchema/structured; runAgent() emulates opts.schema as a JSON
      // text contract, so the probe requires agentOptions and checks the removal is paired.
      ['request carries agentOptions (opts.model); outputSchema is present pre-0.4 or absent with SubagentResult.structured on 0.4+', t => {
        const request = blockOf(t, 'export interface SubagentStartRequest')
        if (request === null || !request.includes('readonly agentOptions?: AgentOptions')) return false
        if (request.includes('readonly outputSchema?: ObjectJsonSchema')) return true
        const result = blockOf(t, 'export interface SubagentResult')
        return result !== null && !result.includes('readonly structured?: unknown')
      }],
      ['SubagentRun exposes result + dispose()', t => has('readonly result: Promise<SubagentResult>', 'dispose(): Promise<void>')(blockOf(t, 'export interface SubagentRun {'))],
      ["stopReason map keeps 'completed' (non-completed maps to a null step outcome)", t => /completed: 'completed'/.test(blockOf(t, 'export interface SubagentStopReasonMap'))],
      // runAgent 对 startActivation 先递嵌套形（`request:` 装任务字段）、TypeError
      // 后按打平形重试——恰好覆盖两种已发布的 spec 拓扑。出现第三种拓扑时两个
      // 形状都会被新宿主拒绝（两侧失败点都在副作用前，安全，但结果仍是全 null），
      // 必须响亮失败点名要改哪里。
      ['SubagentActivationSpec is a KNOWN topology: nested `readonly request:` (≤ 0.2.2-rc.1) OR flattened `extends Omit<SubagentStartRequest` (main) — a third shape means the plugin dual-shape compat in workflow-engine.js is STALE, update runAgent', t => {
        const block = blockOf(t, 'export interface SubagentActivationSpec')
        if (block === null) return false
        return /readonly request:/.test(block) || /extends Omit<SubagentStartRequest,/.test(block)
      }],
    ],
  },
  {
    id: 'jobs.start hook contract (workflow run bridging)',
    file: 'packages/jobs/jobs/src/types.ts',
    checks: [
      // dsh 0.1.7 renamed JobStart to JobSpec, the producer's run() now
      // receives the JobHandle face, and `owner` is a SessionId (the plugin
      // passes parent.id, no longer the Agent object).
      ['JobSpec.run(job) returns JobHooks synchronously', t => t.includes('run(job: JobHandle): JobHooks')],
      ['JobSpec.owner is a SessionId (not the 0.1.6 Agent instance)', t => /owner\?: SessionId/.test(blockOf(t, 'export interface JobSpec'))],
      ['JobHooks.cancel is sync + done is Promise<JobOutcome>', t => has('cancel(reason?: string): void', 'done: Promise<JobOutcome>')(blockOf(t, 'export interface JobHooks'))],
      ["JobOutcome.status is 'completed' | 'killed' | 'failed' (workflow-runs maps run status onto these)", t => t.includes("status: 'completed' | 'killed' | 'failed'")],
    ],
  },
  {
    id: 'tool registry duplicate-name throw (workflow_admin naming)',
    file: 'packages/core/tools/src/index.ts',
    checks: [
      // register() rejects duplicates within the global layer — the plugin's
      // tool must never collide with the builtin tool-workflow default name.
      ['register() rejects duplicate tool names', t => t.includes('is already registered')],
    ],
  },
  {
    id: 'scope layer duplicate insert (NamedEntries)',
    file: 'packages/core/scope/src/store.ts',
    checks: [
      ['NamedEntries.insert throws instead of shadowing', t => t.includes('if (data.has(name)) throw this.duplicateError(name)')],
    ],
  },
  {
    id: 'slots service runtime (client)',
    // Phase E reads ctx.slots.entries() to decide which panels the official UI
    // has taken over. If this signature moves, auto-yield silently stops firing.
    // 0.3.0 made ui-slots a dynamic plugin package: the runtime lives in the
    // `/client` subpath, and the package root is an empty Host entry.
    files: ['packages/client/ui-slots/src/client/index.ts', 'packages/client/ui-slots/src/index.ts'],
    checks: [
      ['entries(key) returns the stored entries', t => t.includes('entries(key: string): readonly StoredEntry[] {')],
      ['StoredEntry carries its registration options', t => t.includes('entries: readonly StoredEntry[]')],
    ],
  },
  {
    id: 'locale runtime (client)',
    file: 'packages/client/locale/src/client/index.ts',
    checks: [
      ['register(ns, locale, dict) returns a disposer', t => t.includes('register(ns: string, locale: string, dict: LocaleDict): () => void')],
      ['register accepts the { zh, en } form', t => t.includes('register(ns: string, localeOrDicts: string | Record<string, LocaleDict>, dict?: LocaleDict): () => void {')],
      ['bind(ns) returns a translate function', t => t.includes('bind(ns: string): Translate {')],
      ['subscribe(fn) returns an unsubscribe', t => t.includes('subscribe(fn: () => void): () => void {')],
      ['setLocale(id) switches the language', t => t.includes('setLocale(id: string): void {')],
    ],
  },
  {
    id: 'webServer route contract (host)',
    // The webhook endpoint rides a prefix route and its hardening reads the
    // peer address off the Node request, so the route shape is load-bearing.
    file: 'packages/host/webserver/src/index.ts',
    checks: [
      ['WebRouteKind covers prefix matching', t => t.includes("export type WebRouteKind = 'exact' | 'prefix'")],
      // 0.3.0 appends the admitted Peer as an optional third parameter (and
      // makes the handler async-capable); a two-parameter handler still
      // satisfies the type, which is what the plugin's prefix route is.
      ['WebRoute handler receives (req, res[, peer])', t => /handler: \(req: IncomingMessage, res: ServerResponse(?:, peer\?: PeerScope)?\) => void(?:\s*\|\s*Promise<void>)?/.test(t)],
      // The plugin calls the PUBLIC `register({ kind: 'prefix', path, handler })`
      // and returns the disposer as its cordis effect teardown; it never reads
      // the private tables. 73931626be widened the prefix map's value type to
      // `WebRoute | WebResourceRoute` and added readResource — neither reaches
      // the plugin — so pin the registration surface and the longest-prefix
      // dispatch it rides, not the Map's literal generic.
      //
      // The parameter type is spelled both ways across releases: the 0.2.1
      // baseline takes a bare `WebRoute` (the plugin only ever passes one), and
      // later hosts widen it to `WebRoute | WebResourceRoute`. Both accept the
      // plugin's call, so accept either spelling — the load-bearing parts are
      // the returned disposer and the longest-prefix dispatch below.
      ['register(prefix route) returns the disposer and longest-prefix wins', t => /register\(route:\s*WebRoute(\s*\|\s*WebResourceRoute)?\):\s*\(\)\s*=>\s*void\s*\{/.test(t)
        && t.includes("route.kind === 'exact' ? this.exact : this.prefixes")
        && t.includes('prefix.length > best.path.length')],
    ],
  },
  {
    id: 'ui-primitives atom exports (host)',
    // The panels import the shell's shared atoms as build-time externals: a
    // renamed or removed export is not a type error here (esbuild leaves the
    // specifier external), it is a RUNTIME "missed the module table" failure at
    // bundle load. So this probe reads OUR OWN import statements and checks every
    // name against the upstream export list — the one drift the harness's stub
    // cannot see.
    // 0.3.0 made ui-primitives a dynamic plugin package: the barrel is the
    // `/client` subpath and the package root is an empty Host entry.
    files: ['packages/client/ui-primitives/src/client/index.ts', 'packages/client/ui-primitives/src/index.ts'],
    checks: [
      ['every atom the client sources import is exported upstream', t => {
        const names = new Set()
        for (const file of readdirSync(PLUGIN_CLIENT_DIR, { recursive: true }).map((f) => f.split(/[\\/]/).join('/')).filter((f) => f.endsWith('.js'))) {
          const source = readFileSync(join(PLUGIN_CLIENT_DIR, file), 'utf8')
          for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@deepseek-ai\/dsh-client-ui-primitives'/g)) {
            for (const part of m[1].split(',')) {
              const name = part.trim().split(/\s+as\s+/)[0].trim()
              if (name !== '') names.add(name)
            }
          }
        }
        // Fail loud when the import shape itself moved: a vacuous pass here would
        // hide exactly the rename this probe exists for.
        if (names.size === 0) return false
        const exported = new Set()
        for (const m of t.matchAll(/export\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'/g)) {
          for (const part of m[1].split(',')) {
            const name = part.trim().split(/\s+as\s+/).pop().trim()
            if (name !== '') exported.add(name)
          }
        }
        // A star re-export is how the icon barrel reaches the package surface
        // (`export * from './icons/index.tsx'`). Without following it the probe
        // would reject every icon the shell genuinely exports — and the honest
        // fix is to read the barrel, not to drop the icon import.
        for (const m of t.matchAll(/export\s*\*\s*from\s*'([^']+)'/g)) {
        const barrel = readSource(resolveSpecifier('packages/client/ui-primitives/src/client/index.ts', m[1]))
          ?? readSource(resolveSpecifier('packages/client/ui-primitives/src/index.ts', m[1]))
          if (barrel === null) continue
          for (const inner of barrel.matchAll(/export\s*(?:const|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
            exported.add(inner[1])
          }
        }
        return [...names].every((name) => exported.has(name))
      }],
      ['the upstream export list parses to something (not an empty match)', t => /export \{ (Button|Input) \}/.test(t)],
    ],
  },
  {
    id: 'gateway strict codec contract (host)',
    // Phase D2 rides this: the gateway validates every JSON parameter with
    // codec.create().parse(value). If the mode name or the call shape moves,
    // our hand-written schemas stop being consulted — silently.
    file: 'packages/api/gateway/src/index.ts',
    checks: [
      ['strict codecs are parsed at the boundary', t => t.includes('if (codec.mode === \'strict\') {') && t.includes('codec.create().parse(value)')],
      ['a failed parse is reported as input-invalid', t => t.includes("'gateway/input-invalid'")],
      ['arguments are checked against the declared wires', t => t.includes('args fields do not match the descriptor')],
    ],
  },
  {
    id: 'typert registry codec validation (host)',
    file: 'packages/typert/registry/src/service.ts',
    checks: [
      ['src-json passes through untouched', t => t.includes("if (codec.mode === 'src-json') return")],
      ['strict codecs must name a type symbol and supply create()', t => t.includes('strict codec has no create() factory')],
    ],
  },
  {
    id: 'session lifecycle events (usage observer)',
    // lib/index.js's usage observer listens for all four and branches on it
    // receives: `.id`, `.firstLiveSeq === 0` (the log started empty in THIS
    // process, so the accumulator saw every event) and `.header.createdAt/.cwd`.
    // The NAMES were unpinned until now: a rename would silently stop the usage
    // ledger observing live sessions — no probe, no verify script, no error.
    file: 'packages/core/session/src/index.ts',
    checks: [
      ['session/created delivers the session handle', t => blockOf(t, 'interface Events').includes("'session/created'(this: Scoped<Session>, session: Session): void")],
      ['session/disposed delivers the session handle', t => blockOf(t, 'interface Events').includes("'session/disposed'(this: Scoped<Session>, session: Session): void")],
      ['session/event delivers (session, event) — the fold reads both', t => blockOf(t, 'interface Events').includes("'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent): void")],
      ['session/flush is the awaited drain point', t => blockOf(t, 'interface Events').includes("'session/flush'(this: Scoped<Session>, session: Session): Promise<void> | void")],
      // 0.3.0 keeps the `Session` interface in its own module (session.ts) and
      // the events in the package entry; the fields the observer reads are
      // unchanged, so read the interface where it lives.
      ['Session exposes id + firstLiveSeq + header (what the observer reads)', t => has('readonly id: SessionId', 'readonly firstLiveSeq: SessionLogOffset', 'readonly header: SessionHeader')(t + '\n' + (readSource('packages/core/session/src/session.ts') ?? ''))],
    ],
  },
  {
    id: 'storageDomain facility (projection-cache cleanup)',
    // lib/session-admin.js deletes a deleted session's projection-cache row through
    // this facility: get('session_projcache') → table('sessions') → delete(id).
    file: 'packages/storage/storage-domain/src/index.ts',
    checks: [
      ['the service is provided as storageDomain', t => t.includes("provide('storageDomain', facility)")],
      ['get(name) hands back the opened domain', t => t.includes('get(name: string): DomainImpl | undefined')],
      ['the host lookup map exposes ctx.storageDomain', t => t.includes('storageDomain: DomainFacility')],
    ],
  },
  {
    id: 'storage domain table surface (projection-cache cleanup)',
    file: 'packages/storage/storage-domain/src/domain.ts',
    checks: [
      ['table(name) returns a key/value table', t => t.includes('table(name: string): KvTable<string, unknown>')],
      ['the table delete is awaitable', t => t.includes('delete(key: K): Promise<boolean>')],
    ],
  },
  {
    id: 'subagentModelSelection service key',
    // lib/subagent-admin.js:1885 only asks whether the key EXISTS (it feeds a
    // boolean into entry validation), so the probe pins key + mountability.
    file: 'packages/subagent/tool-subagent/src/model-selection-settings.ts',
    checks: [
      ['the service key is subagentModelSelection', t => t.includes("super(ctx, 'subagentModelSelection')")],
      ['it is a mountable plugin, so the key exists once the host composes it', t => t.includes('export default SubagentModelSelectionConfig')],
    ],
  },
  {
    id: 'plugin admission rule (engines.dsh first, else dsh peers)',
    // lib/peer-compat.js mirrors the host's admission rule. The host added an
    // `engines.dsh` branch that DECIDES ALONE (peers ignored); the mirror did
    // not, so a package failing engines.dsh got a clean precheck while the
    // host skipped it at boot. Pin the branch so the next upstream change
    // fails this probe instead of shipping a silent mismatch.
    file: 'packages/boot/app-boot/src/plugin-compatibility.ts',
    checks: [
      // Two shapes across the supported range, and BOTH are correct for their
      // release: from 0.2.x the host added the `engines.dsh`-decides-alone
      // branch; the 0.1.7 support floor (docs/COMPAT.md) predates it and
      // resolves peers only. lib/peer-compat.js mirrors the HOST it runs on, so
      // the probe must accept either shape rather than pin the newer one — the
      // drift it exists to catch is "our mirror disagrees with THIS host",
      // which lib/peer-compat.js's own tests pin per version.
      ['engines.dsh decides alone (0.2.x) OR peers-only resolution (0.1.7 floor)',
        t => t.includes("if (Object.hasOwn(engines, 'dsh')) {") || t.includes("if (!Object.hasOwn(fields, 'peerDependencies')) return undefined")],
      ['peerDependencies are skipped entirely when engines.dsh decides (0.2.x) OR still resolved (0.1.7 floor)',
        t => t.includes("if (!Object.hasOwn(fields, 'peerDependencies')) return {}") || t.includes("if (!Object.hasOwn(fields, 'peerDependencies')) return undefined")],
    ],
  },
  {
    id: 'dsh GitRunner environment discipline (untrusted repositories)',
    // lib/session-admin.js runs git in session workspaces, which are
    // untrusted checkouts. It mirrors the host's own defence: ambient
    // GIT_CONFIG_KEY_n is neutralised (count 0) and terminal prompts/locks
    // stay off.
    file: 'packages/deliverables/workspace-changes/src/git.ts',
    checks: [
      ['GIT_CONFIG_COUNT=0 is injected so ambient config keys are ignored', t => t.includes("GIT_CONFIG_COUNT: '0'")],
      ['terminal prompts and optional locks stay off', t => t.includes("GIT_TERMINAL_PROMPT: '0'") && t.includes("GIT_OPTIONAL_LOCKS: '0'")],
    ],
  },
  {
    id: 'slots.inject lifetime contract (client panels)',
    // src/client/impl.js:858 wraps every panel registration in
    // `ctx.slots.inject(slot, () => ctx.slots.register(options, component))` and
    // keeps the returned disposer. The declaration is NOT in the ui-slots package
    // (that package owns register/entries): the renderer registry composes it, so
    // the earlier ui-slots-only probe left the panel-injection path unchecked.
    file: 'packages/client/ui-renderer/src/client/registry.ts',
    checks: [
      ['inject(key, callback) returns one disposer for the wait + active effect', t => t.includes('inject(key: keyof SlotMap & string, callback: () => SlotInjectionEffect): () => void {')],
      ['the callback runs inside the caller\'s effect, so unload disposes the entry', t => t.includes('slots.inject(${JSON.stringify(key)}): declaration')],
      ['a declaration collapse re-runs the callback (the panels rely on remount)', t => t.includes('unsubscribe = this._core.subscribeDeclaration(key, changed)')],
    ],
  },
  {
    id: 'slots.register signature + option keys (client panels)',
    // Same 0.3.0 layout move as the entries probe above.
    files: ['packages/client/ui-slots/src/client/index.ts', 'packages/client/ui-slots/src/index.ts'],
    checks: [
      ['register(options, component) returns the entry disposer', t => t.includes('register(options: ErasedOptions, component: unknown): () => void {')],
      ['ErasedOptions keeps the keys the panels pass (name/id/order/inject)', t => has('name: string', 'id?: string | undefined', 'order?: number | undefined', 'inject?: ((...args: any) => Record<string, unknown>) | undefined')(blockOf(t, 'interface ErasedOptions'))],
    ],
  },
  {
    id: 'commands.register signature + invocation fields',
    // lib/command-hook-admin.js:737 registers user commands; its handler
    // destructures `{ agent, rawInput, attachments }` (makeHandler), and
    // lib/workflow-command.js reads `invocation.agent` / `invocation.rawInput`.
    file: 'packages/interaction/commands/src/index.ts',
    checks: [
      ['register(definition) returns the command disposer', t => t.includes('register(definition: CommandDefinition): () => void {')],
      ['CommandInvocation carries agent + rawInput + attachments', t => has('readonly agent: Agent', 'readonly rawInput: string', 'readonly attachments: readonly (ImageBlock | FileBlock)[]')(blockOf(t, 'export interface CommandInvocation'))],
      ['CommandDefinition requires name + description + handler', t => has('readonly name: string', 'readonly description: string', 'readonly handler: (invocation: CommandInvocation) => CommandResult | Promise<CommandResult>')(blockOf(t, 'export interface CommandDefinition'))],
    ],
  },
  {
    id: 'sessions.get(id) liveness probe (host)',
    // lib/session-admin.js asks whether a session id is live before steering it.
    // 0.3.0 moved the store implementation out of core/session into its own
    // package; the service key and the lookup result are the contract.
    files: ['packages/core/session-store/src/index.ts', 'packages/core/session/src/index.ts'],
    checks: [
      ['the service key is sessions', t => t.includes("super(ctx, 'sessions')")],
      ['get(id) returns the live Session or undefined', t => t.includes('get(id: SessionId): Session | undefined {')
        || t.includes('get(id: SessionId): SessionInterface | undefined {')],
    ],
  },
  {
    id: 'client sessions refresh (sidebar nudge after delete)',
    // src/client/impl.js:687 nudges the sidebar through the CLIENT sessions
    // service (key `sessions`, injected by ui-session) so a deleted session does
    // not linger until reload.
    file: 'packages/api/session-controller/src/client/contract/sessions.ts',
    checks: [
      ['ISessions.refresh() refreshes the host-authoritative list', t => t.includes('refresh(): Promise<void>')],
      ['ISessions.refreshProjections(sessionId) reloads one projection', t => t.includes('refreshProjections(sessionId: SessionId): Promise<void>')],
    ],
  },
]

/* ------------------------------- runner ---------------------------------- */

const failures = []
let passed = 0
for (const probe of PROBES) {
  // `files` (when present) is an ordered candidate list across checkout
  // layouts: upstream moves packages between releases (webhook →
  // experimental/webhook on main), and the probe targets the CONTRACT, not
  // one path. First existing candidate wins; `file` stays the single-path form.
  const candidates = probe.files ?? [probe.file]
  let text = null
  let usedFile = null
  for (const candidate of candidates) {
    // `followReexports` widens the probe to the entry point's whole public
    // surface (the file plus what it re-exports), so a declaration that moved
    // into its own module behind a barrel keeps being enforced.
    const source = probe.followReexports === true ? readBarrel(candidate) : readSource(candidate)
    if (source !== null) {
      text = source
      usedFile = probe.followReexports === true ? `${candidate} + re-exports` : candidate
      break
    }
  }
  if (text === null) {
    failures.push(`${probe.id} — FILE NOT FOUND: ${candidates.join(' | ')} (checkout layout changed?)`)
    continue
  }
  for (const [description, check] of probe.checks) {
    let ok = false
    try {
      ok = check(text) === true
    } catch {
      ok = false
    }
    if (ok) {
      passed++
    } else {
      failures.push(`${probe.id} — ${description}\n    at ${usedFile}`)
    }
  }
}

if (failures.length > 0) {
  console.error(`integration-check FAILED: ${failures.length} contract(s) drifted against ${CHECKOUT}`)
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  console.error('  Diff the named files against the plugin expectation before upgrading dsh-plugin-admin.')
  process.exit(1)
}
console.log(`integration-check OK: ${passed} contracts probed against ${CHECKOUT}`)
