/**
 * Host-half self-check for the admin remotes (lib/index.js):
 * - Mounts apply() against a fake typert/workspaceRegistry/sessionPersistence context
 *   (the persistence mocks follow the REAL handle-based contract: list() returns
 *   { header, revision } snapshots, stat() observes one session, open(id, 'read')
 *   hands out a read handle with read(offset, length)/close)
 * - Drives sessionAdmin.deleteSession and asserts the targeted-detach contract:
 *   exactly ONE detachSession call, on the workspace that accounts the deleted
 *   session, and never on unrelated workspaces (a batch detach lets the
 *   registry's mutate-time membership prune strip whole workspace records —
 *   the bug that emptied workspace accounting and dumped sessions into
 *   ungrouped)
 * - Asserts log-dir removal (via the derived JSONL layout under $DSH_HOME),
 * the standard-layout fail-loud, archived-set cleanup, and the mount-time
 * loud-fail probes for the registry and persistence seams
 * - Drives the usage ledger end to end: usageReport() persists the live read,
 * deleteSession() snapshots the row BEFORE the log goes, and the next report
 * returns it flagged `deleted: true` with its tokens intact (a deleted
 * session must not shrink the 用量仪表盘 totals). The background sweep is
 * driven at a 30ms interval to prove it records with NO dashboard read, and
 * the live event observer (`session/created` + `session/event` +
 * `session/disposed`) is driven directly to prove a session that lives and
 * dies inside one interval is still recorded — and that a read can never
 * overwrite observer-owned numbers
 *
 * Run: node scripts/host-check.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/**
 * Delete a temp tree that may contain a directory LINK (symlink or Windows
 * junction).
 *
 * Why not a plain `rmSync(root, {recursive: true, force: true})`: a recursive
 * rm on a tree holding a junction is not portable. Node's own implementation
 * handles it, but an environment that shims `fs.rm` (this repo has been run
 * under one) can abort the whole operation with "Some operations were
 * aborted", which fails the GATE rather than the assertion — a red step that
 * says nothing about the plugin. Removing the link FIRST (unlink on a link
 * never touches its target) leaves a plain directory tree behind, so the
 * recursive delete afterwards has nothing exotic to walk.
 * @param {string} root
 * @param {readonly string[]} [links] - link paths inside `root`, if known.
 */
/**
 * Remove a directory LINK (symlink / Windows junction) without recursing into
 * its target. Returns whether the path is now free.
 *
 * A junction is a reparse point, not a directory: a non-recursive `rmSync`
 * leaves it behind, and the next `symlinkSync` on the same path answers EEXIST
 * — the gate passes once and fails on every rerun. `unlinkSync` is the correct
 * primitive, but a host with a shimmed fs may refuse it too; that is reported
 * as "not free" so the caller can skip rather than fail.
 * @param {string} path
 * @returns {boolean} true when nothing occupies the path afterwards.
 */
function clearJunction(path) {
  try {
    if (!existsSync(path)) return true
    if (lstatSync(path).isSymbolicLink()) unlinkSync(path)
    else rmSync(path, { recursive: true, force: true })
    return true
  } catch {
    return !existsSync(path)
  }
}

function removeTreeWithLinks(root, links = []) {
  for (const link of links) {
    try {
      if (existsSync(link) && lstatSync(link).isSymbolicLink()) unlinkSync(link)
    } catch { /* best effort: the recursive delete below is the fallback */ }
  }
  try {
    rmSync(root, { recursive: true, force: true })
  } catch (error) {
    // A shimmed rm can still refuse; the assertions have already run, so a
    // leftover temp directory must not turn a green gate red. Report it and
    // move on — `.host-check-tmp` is gitignored and recreated every run.
    console.warn(`host-check: could not remove ${root} (${error instanceof Error ? error.message : String(error)}) — leaving it in place`)
  }
}

// Every apply() call in this script mounts a command-hook fs.watch; collect
// each mount's effect disposers so the final cleanup can release them all —
// a live watcher on a since-deleted temp dir wedges the drain on Windows.
const globalEffectDisposers = []

const { apply: applyRaw, resolvePluginConfig, warnUnknownConfigKeys, VALIDATED_CONFIG_KEYS, PASSTHROUGH_CONFIG_KEYS, Config, localSpecPath, assertPnpmOperand, pnpmSpawnArgs, sessionLogDirFor, encodeSegmentOf, projectKeyOf, scrubbedProbeEnv, escapeCmdArg, compareSemver, bundleComposingRowIds, upsertDisableRows, removeDisableRows, shouldIgnoreScripts, withInstallScriptsPolicy, scrubbedPnpmEnv } = await import(new URL('../lib/index.js', import.meta.url).href)

/**
 * apply() ends by opening a child fiber for the RPC surface —
 * `ctx.inject(['typert'], cb)` (lib/index.js; vendor/cordis registry.ts:300).
 * A fake ctx without it throws, so every mount below goes through this wrapper,
 * which adds the minimal faithful stub: Cordis runs the callback on a child
 * context that resolves the named services; here the callback runs on the same
 * ctx, so a spread fake ctx still answers `this[name]` from its own properties.
 * The stub is installed in place (not copied) so `ctx.provided` assertions keep
 * observing the very object that was mounted.
 * @param {Record<string, any>} ctx - the fake context to mount on.
 * @param {Record<string, any>} [config] - the raw Loader row.
 * @returns {any} apply()'s return value.
 */
function apply(ctx, config) {
  if (typeof ctx.inject !== 'function') {
    ctx.inject = function (names, cb) {
      return cb(this)
    }
  }
  return applyRaw(ctx, config)
}
const { assertRevealablePath } = await import(new URL('../lib/workspace-path.js', import.meta.url).href)
const { isRegistryInstallSpec, assertInstallSpecAllowed } = await import(new URL('../lib/plugin-admin.js', import.meta.url).href)

// The log artifact deleteSession is expected to remove from disk. The plugin
// derives the physical directory from the JSONL backend's layout under
// $DSH_HOME, so the fixture directory must sit exactly where the derivation
// points (DSH_HOME is isolated further down, before this header is created).
const TARGET = 'session-target'
const targetHeader = { id: TARGET, cwd: 'E:/nowhere', createdAt: 1 }

const detachCalls = []
const workspaceOf = (name, sessionIds) => ({
  sessionIds,
  detachSession: async (id) => { detachCalls.push({ name, id }) },
})
// A accounts the target plus others; B is an unrelated workspace.
const workspaceA = workspaceOf('A', [TARGET, 'session-other-a'])
const workspaceB = workspaceOf('B', ['session-other-b'])

let nextState = null
// Isolate the command-hook store: applyCommandHookAdmin reads $DSH_HOME at
// mount (and creates + watches the commands dir), so point it at a temp home
// instead of the developer's real ~/.dsh. The session-log layout derivation
// reads the same variable at call time.
const chaHome = join(here, '../.host-check-tmp/dsh-home')
mkdirSync(join(chaHome, 'commands'), { recursive: true })
process.env.DSH_HOME = chaHome
const logDir = sessionLogDirFor(targetHeader)
rmSync(logDir, { recursive: true, force: true })
mkdirSync(logDir, { recursive: true })
writeFileSync(join(logDir, 'session.jsonl.zstd'), '{}\n')
// A cwd-less header lands under the backend's `_no-cwd` project directory
// (format.ts projectDir: cwd === undefined → '_no-cwd') instead of
// undefined — otherwise deleting such a session falls into the misleading
// "durable bytes but no log directory" fail-loud branch.
assert.equal(
  sessionLogDirFor({ id: 'no-cwd-session', cwd: undefined }),
  join(chaHome, 'sessions', '_no-cwd', 'no-cwd-session'),
  'cwd-less header derives the _no-cwd layout',
)
assert.equal(sessionLogDirFor({ id: '', cwd: undefined }), undefined, 'header without an id stays undefined')
// Typert registry emulation: the real registry (harness packages/typert/
// registry service.ts) allows ONE registration per package name and rejects
// duplicate invocation ids / endpoints — rules the permissive stub below used
// to hide (the merged plugin briefly registered two descriptors under the
// same package, which only explodes against the real registry).
const typertRegistrations = []
const typertRegister = (descriptor) => {
  if (typertRegistrations.some((d) => d.package === descriptor.package)) {
    throw new Error(`typert: Remote package "${descriptor.package}" is already registered`)
  }
  const seen = new Set()
  for (const invocation of descriptor.invocations) {
    const endpoint = `${invocation.namespace}/${invocation.method}`
    if (seen.has(endpoint)) throw new Error(`typert: endpoint "${endpoint}" is already registered`)
    if (typertRegistrations.some((d) => d.invocations.some((i) => i.id === invocation.id))) {
      throw new Error(`typert: invocation id "${invocation.id}" is already registered`)
    }
    seen.add(endpoint)
  }
  typertRegistrations.push(descriptor)
  return () => {}
}
// Minimal `subagents` service face for the workflow mount's gate: that mount
// reads it through ctx.get() and degrades when it is missing.
const subagentsStub = { list: () => [] }
const fakeCtx = {
  baseUrl: pathToFileURL(join(here, '..')).href,
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  provide: (key, service) => { fakeCtx.provided ??= {}; fakeCtx.provided[key] = service },
  // Collect (not run) the disposers so the final cleanup can release the
  // command-hook fs.watch — a live watcher on a deleted temp dir wedges the
  // drain on Windows.
  effect: (fn) => {
    const dispose = fn()
    if (typeof dispose === 'function') globalEffectDisposers.push(dispose)
  },
  // Real shape: services resolve through ctx.get(). `workspaceRegistry` is
  // optional (web-app only) — this deployment has one. `subagents` gates the
  // workflow *execution* path only: applyWorkflowAdmin keeps its descriptors
  // without it (an early return would drop all twelve workflow endpoints from
  // the descriptor, which on a real host 404s every workflowAdmin call), so this
  // stub exercises the mounted-and-usable shape rather than a degraded one.
  // `function` + this[name], not an arrow closing over fakeCtx: several blocks
  // below mount `{ ...fakeCtx, typert: <own collector> }`, and an arrow would
  // keep answering with the SHARED stub (which admits one registration per
  // process), colliding with the legacy mount. this[name] reads the ctx the
  // mount was actually given — what real Cordis does.
  get: function (name) {
    if (name === 'subagents') return subagentsStub
    return this[name]
  },
  // project-agents / project-hooks listen on agent lifecycle events; the
  // host-check only needs the registration to be observable, the listeners
  // never fire.
  on: (name, fn) => () => {},
  commands: {
    // The merged command-hook admin live-registers file-backed slash
    // commands; the host-check only needs the mount to be observable.
    register: (definition) => () => {},
  },
  typert: { register: typertRegister },
  workspaceRegistry: {
    list: () => [workspaceA, workspaceB],
    archivedSessionIds: [TARGET, 'session-stays'],
    // Real surface: the registry's own serialized unarchive verb.
    unarchiveSession: async (id) => {
      nextState = { archivedSessionIds: [TARGET, 'session-stays'].filter((x) => x !== id) }
    },
  },
  sessionPersistence: {
    // Real contract shape: list() returns { header, revision } snapshots,
    // stat() observes one session, open(id, 'read') hands out a read handle.
    list: async () => [{ header: targetHeader, revision: 'rev-target' }],
    stat: async (id) => (id === TARGET ? { header: targetHeader, revision: 'rev-target', sizeBytes: 3 } : undefined),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}

apply(fakeCtx)
assert.ok(fakeCtx.provided?.sessionAdmin, 'sessionAdmin service provided')
assert.ok(fakeCtx.provided?.pluginAdmin, 'pluginAdmin service provided')
assert.ok(fakeCtx.provided?.fsAdmin, 'fsAdmin service provided')
assert.ok(fakeCtx.provided?.mcpAdmin, 'mcpAdmin service provided')
assert.ok(fakeCtx.provided?.commandHookAdmin, 'commandHookAdmin service provided (merged)')
assert.ok(fakeCtx.provided?.workflowAdmin, 'workflowAdmin service provided (merged)')
/* ---------- every audited method exists on the mounted service ----------
 * Phase F3: `auditService` skips a row naming a method the service does not
 * have, so `pluginAdmin: [..., 'update']` promised a trail entry that could
 * never be written. The wrapped service keeps its own enumerable keys, so the
 * mounted object is exactly what the table must describe.
 */
{
  const { AUDITED_METHODS } = await import(new URL('../lib/audit-log.js', import.meta.url).href)
  for (const [namespace, methods] of Object.entries(AUDITED_METHODS)) {
    const service = fakeCtx.provided?.[namespace]
    assert.ok(service !== undefined, `${namespace} is provided (AUDITED_METHODS lists it)`)
    for (const method of methods) {
      assert.equal(
        typeof service[method],
        'function',
        `${namespace}.${method} exists on the mounted service (AUDITED_METHODS row)`,
      )
    }
  }
}
// One unified descriptor per package: all fourteen namespaces ride a single
// registration (a second `typert.register` under 'dsh-plugin-admin' would
// have thrown in the emulated registry above).
assert.equal(typertRegistrations.length, 1, 'exactly one typert registration')
assert.equal(typertRegistrations[0].package, 'dsh-plugin-admin')
assert.deepEqual(
  [...new Set(typertRegistrations[0].invocations.map((i) => i.namespace))].sort(),
  ['commandHookAdmin', 'cronAdmin', 'fsAdmin', 'mcpAdmin', 'overlayAdmin', 'pluginAdmin', 'projectAdmin', 'sessionAdmin', 'webhookAdmin', 'workflowAdmin', 'workspaceAdmin'],
  'unified descriptor carries all eleven namespaces',
)
/* ------------ one RPC table, both halves checked against it -------------
 * lib/rpc-manifest.js owns the wire surface. The host side is the mounted
 * descriptor captured above (namespace, method, parameter wires, service
 * key); the client side is scanned out of src/client/**. A method may be
 * absent from the browser half only through an explicit allow-list entry,
 * so an endpoint that loses its UI cannot hide (and a UI that calls a
 * method the host no longer mounts fails here instead of at click time).
 */
{
  const { RPC_MANIFEST, RPC_OPTIONAL_WIRES, RPC_DYNAMIC_CLIENT_TARGETS, RPC_DYNAMIC_CLIENT_PAYLOADS, RPC_HOST_ONLY_TARGETS } = await import(new URL('../lib/rpc-manifest.js', import.meta.url).href)
  const mounted = new Map(typertRegistrations[0].invocations.map((i) => [`${i.namespace}/${i.method}`, i]))
  const manifestTargets = new Set()
  for (const [ns, entry] of Object.entries(RPC_MANIFEST)) {
    for (const method of Object.keys(entry.methods)) manifestTargets.add(`${ns}/${method}`)
  }

  // 1. host side: the mounted surface IS the manifest.
  assert.deepEqual([...mounted.keys()].sort(), [...manifestTargets].sort(), 'mounted RPC surface matches lib/rpc-manifest.js')
  for (const [target, invocation] of mounted) {
    const [ns, method] = target.split('/')
    assert.deepEqual(invocation.parameters.map((p) => p.name), RPC_MANIFEST[ns].methods[method].params, `${target} parameter wires`)
    assert.equal(invocation.id, RPC_MANIFEST[ns].methods[method].id, `${target} invocation id`)
    assert.equal(invocation.service, RPC_MANIFEST[ns].serviceKey, `${target} service key`)
    assert.equal(invocation.invocation.kind, 'direct', `${target} invocation kind`)
  }

  // 1b. Phase D2: every JSON parameter rides a STRICT codec (the gateway calls
  //     create().parse(value) before the service sees the payload), the schema
  //     table is COMPLETE (no wire left unvalidated) and FAITHFUL (no orphan row).
  const { RPC_PARAM_SCHEMAS } = await import(new URL('../lib/rpc-manifest.js', import.meta.url).href)
  const { RPC_SCHEMA_NAMES } = await import(new URL('../lib/rpc-schema.js', import.meta.url).href)
  const usedSchemas = new Set()
  let strictParams = 0
  for (const [target, invocation] of mounted) {
    for (const parameter of invocation.parameters) {
      assert.equal(parameter.codec.mode, 'strict', `${target} parameter ${parameter.wire} rides a strict codec`)
      assert.ok(typeof parameter.codec.typeSymbol === 'string' && parameter.codec.typeSymbol.length > 0,
        `${target} parameter ${parameter.wire} names its wire type`)
      // Required unless the optional table says otherwise (the gateway enforces it).
      assert.equal(
        parameter.acceptsUndefined,
        (RPC_OPTIONAL_WIRES[target] ?? []).includes(parameter.wire),
        `${target} parameter ${parameter.wire} omission semantics match RPC_OPTIONAL_WIRES`,
      )
      const factory = parameter.codec.create()
      assert.equal(typeof factory.parse, 'function', `${target} parameter ${parameter.wire} factory parses`)
      assert.doesNotThrow(() => factory.parse(factory.sample()),
        `${target} parameter ${parameter.wire} accepts its own sample`)
      const schemaName = parameter.codec.typeSymbol.split(':').pop()
      assert.ok(RPC_SCHEMA_NAMES.includes(schemaName), `${target} parameter ${parameter.wire} names a declared schema`)
      usedSchemas.add(schemaName)
      strictParams += 1
    }
  }
  const rowErrors = []
  for (const [key, row] of Object.entries(RPC_PARAM_SCHEMAS)) {
    const [ns, method] = key.split('/')
    const spec = RPC_MANIFEST[ns]?.methods?.[method]
    if (spec === undefined) { rowErrors.push(`schema row ${key} has no manifest method`); continue }
    assert.deepEqual(Object.keys(row), spec.params,
      `${key} schema rows must cover exactly the declared wires, in order`)
  }
  for (const target of manifestTargets) {
    const spec = RPC_MANIFEST[target.split('/')[0]].methods[target.split('/')[1]]
    if (spec.params.length > 0 && RPC_PARAM_SCHEMAS[target] === undefined) {
      rowErrors.push(`${target} has parameters but no schema row`)
    }
  }
  assert.deepEqual(rowErrors, [], `D2 schema table drift:\n  ${rowErrors.join('\n  ')}`)
  console.log(`host-check D2: ${strictParams} parameters validated by strict codecs (schemas: ${[...usedSchemas].sort().join(', ')})`)

  // 2. client side: scan every call('ns/method', ...) site.
  const clientDir = join(here, '..', 'src', 'client')
  // Every module of the browser half (Phase B2 moved the panels out of the
  // entry; the panels/ tree followed in the apply() split — recurse, or the
  // scan silently stops seeing their call sites).
  const clientFiles = readdirSync(clientDir, { recursive: true })
    .map((file) => file.split(/[\\/]/).join('/'))
    .filter((file) => file.endsWith('.js')).sort()
  const clientText = clientFiles.map((file) => readFileSync(join(clientDir, file), 'utf8')).join('\n')
  const splitArgs = (text) => {
    const parts = []
    let depth = 0
    let current = ''
    let quote = ''
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]
      if (quote !== '') { current += ch; if (ch === quote && text[i - 1] !== '\\') quote = ''; continue }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; current += ch; continue }
      if ('([{'.includes(ch)) depth += 1
      else if (')]}'.includes(ch)) depth -= 1
      if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue }
      current += ch
    }
    parts.push(current)
    return parts
  }
  const clientSites = new Map()
  for (const match of clientText.matchAll(/\b(?:call|callRemote)\s*\(/g)) {
    const open = match.index + match[0].length - 1
    let depth = 0
    let end = -1
    let quote = ''
    for (let i = open; i < clientText.length; i += 1) {
      const ch = clientText[i]
      if (quote !== '') { if (ch === quote && clientText[i - 1] !== '\\') quote = ''; continue }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
      if (ch === '(') depth += 1
      else if (ch === ')') { depth -= 1; if (depth === 0) { end = i; break } }
    }
    if (end < 0) continue
    const args = splitArgs(clientText.slice(open + 1, end))
    const literal = /^'([A-Za-z]+)\/([A-Za-z0-9_]+)'$/.exec((args[0] ?? '').trim())
    if (literal === null) continue   // composed at runtime (see RPC_DYNAMIC_CLIENT_TARGETS)
    const target = `${literal[1]}/${literal[2]}`
    const payload = (args[1] ?? '').trim()
    let kind = 'none'
    let keys = []
    if (payload.startsWith('{')) {
      kind = 'object'
      keys = splitArgs(payload.slice(1, payload.lastIndexOf('}'))).map((part) => {
        const t = part.trim()
        if (t === '' || t.startsWith('...')) return null
        const km = /^([A-Za-z_$][\w$]*)\s*:/.exec(t) ?? /^([A-Za-z_$][\w$]*)\s*$/.exec(t)
        return km === null ? null : km[1]
      }).filter((k) => k !== null)
    } else if (payload !== '') kind = 'expr'   // variable/call: target check only
    if (!clientSites.has(target)) clientSites.set(target, [])
    clientSites.get(target).push({ kind, keys })
  }
  const clientTargets = new Set(clientSites.keys())
  // Targets whose payload is assembled at runtime: the key-by-key required-wire
  // check below cannot see them (kind 'expr'), so they must be declared in
  // RPC_DYNAMIC_CLIENT_PAYLOADS instead of silently escaping the gate.
  const dynamicPayloadTargets = new Set(
    [...clientSites].filter(([, sites]) => sites.some((site) => site.kind === 'expr')).map(([target]) => target),
  )
  const errors = []
  for (const target of clientTargets) {
    if (!manifestTargets.has(target)) errors.push(`client calls ${target} but the manifest does not declare it`)
  }
  const declaredDynamicPayloads = new Set(RPC_DYNAMIC_CLIENT_PAYLOADS.map((entry) => entry.target))
  for (const target of dynamicPayloadTargets) {
    if (!declaredDynamicPayloads.has(target)) {
      errors.push(`${target} passes a payload assembled at runtime — the required-wire check cannot see it; `
        + 'declare it in RPC_DYNAMIC_CLIENT_PAYLOADS (with the wires verified by hand) or build a literal payload')
    }
  }
  for (const entry of RPC_DYNAMIC_CLIENT_PAYLOADS) {
    if (!manifestTargets.has(entry.target)) errors.push(`RPC_DYNAMIC_CLIENT_PAYLOADS entry ${entry.target} is stale (not in the manifest)`)
    else if (!dynamicPayloadTargets.has(entry.target)) errors.push(`RPC_DYNAMIC_CLIENT_PAYLOADS entry ${entry.target} no longer passes a runtime payload — drop the exemption`)
    else if (typeof entry.why !== 'string' || entry.why.trim() === '') errors.push(`RPC_DYNAMIC_CLIENT_PAYLOADS entry ${entry.target} needs a reason`)
  }
  for (const [target, sites] of clientSites) {
    if (!manifestTargets.has(target)) continue
    const wires = RPC_MANIFEST[target.split('/')[0]].methods[target.split('/')[1]].params
    const optional = new Set(RPC_OPTIONAL_WIRES[target] ?? [])
    for (const site of sites) {
      if (site.kind !== 'object') continue
      for (const key of new Set(site.keys)) {
        if (!wires.includes(key)) errors.push(`${target} sends undeclared wire '${key}' (declared: ${wires.join(', ') || 'none'})`)
      }
      for (const wire of wires) {
        if (!optional.has(wire) && !site.keys.includes(wire)) errors.push(`${target} omits required wire '${wire}'`)
      }
    }
  }
  const exempt = new Set([...RPC_DYNAMIC_CLIENT_TARGETS, ...RPC_HOST_ONLY_TARGETS, ...Object.keys(RPC_OPTIONAL_WIRES).filter((t) => !clientTargets.has(t))])
  for (const target of [...RPC_DYNAMIC_CLIENT_TARGETS, ...RPC_HOST_ONLY_TARGETS]) {
    if (!manifestTargets.has(target)) errors.push(`allow-list entry ${target} is stale (not in the manifest)`)
  }
  for (const target of RPC_HOST_ONLY_TARGETS) {
    if (clientTargets.has(target)) errors.push(`host-only ${target} now has a client call site — move it out of RPC_HOST_ONLY_TARGETS`)
  }
  for (const target of manifestTargets) {
    if (!clientTargets.has(target) && !exempt.has(target)) errors.push(`${target} is mounted but no client surface reaches it (declare it dynamic or host-only)`)
  }
  assert.deepEqual(errors, [], `RPC surface drift:\n  ${errors.join('\n  ')}`)
  console.log(`host-check RPC: ${manifestTargets.size} methods across ${Object.keys(RPC_MANIFEST).length} namespaces match lib/rpc-manifest.js and ${clientTargets.size} client call targets`)
}
// Debug aid: `DSH_ADMIN_DUMP_RPC=<file> node scripts/host-check.mjs` writes the
// mounted RPC surface to that file as JSON (namespace, method, parameter
// names) — the raw material lib/rpc-manifest.js is authored from and checked
// against by the manifest block below.
if (typeof process.env.DSH_ADMIN_DUMP_RPC === 'string' && process.env.DSH_ADMIN_DUMP_RPC !== '') {
  writeFileSync(process.env.DSH_ADMIN_DUMP_RPC, JSON.stringify(typertRegistrations[0].invocations.map((i) => [i.namespace, i.method, i.parameters.map((p) => p.name), i.id]), null, 1))
}
// The workflow surface rides the same descriptor. What host-check uniquely
// guards here is that the mount REACHES the descriptor at all: the workflow
// mount reads `ctx.get('subagents')` and early-returns when it is missing, so
// before the fake context resolved that key the plugin silently shipped
// twelve namespaces in this harness (and all twelve workflow endpoints went
// unchecked). The engine/journal/tool wiring has its own verifiers
// (verify-workflow-*.mjs) — this block only pins the wire surface.
const wfIds = typertRegistrations[0].invocations.map((i) => i.id)
for (const tail of ['workflow/listRuns', 'workflow/getRun', 'workflow/startRun', 'workflow/stopRun', 'workflow/amendRun', 'workflow/resumeRun', 'workflow/answerRun', 'workflow/listSaved', 'workflow/getSaved', 'workflow/saveSaved', 'workflow/deleteSaved', 'workflow/runSaved']) {
  assert.ok(wfIds.includes(`dsh-plugin-admin/${tail}`), `unified descriptor carries ${tail}`)
}

// The overlay enablement invocations must all be present.
const overlayIds = typertRegistrations[0].invocations.map((i) => i.id)
for (const tail of ['overlay/status', 'overlay/searchEnable']) {
  assert.ok(overlayIds.includes(`dsh-plugin-admin/${tail}`), `unified descriptor carries ${tail}`)
}
// The merged command-hook invocations must all be present (commands + hooks
// + the solidified bridge lifecycle).
const chaIds = typertRegistrations[0].invocations.map((i) => i.id)
for (const tail of ['commands/listCommands', 'commands/saveCommand', 'commands/deleteCommand', 'hooks/listHooks', 'hooks/saveHook', 'hooks/deleteHook', 'hooks/setHookEnabled', 'hooks/bridgeInstall', 'hooks/bridgeRemove']) {
  assert.ok(chaIds.includes(`dsh-plugin-admin/${tail}`), `unified descriptor carries ${tail}`)
}


// fsAdmin.reveal validates its input before spawning anything — the path is
// handed to the OS verbatim, so it goes through assertRevealablePath (see the
// fuller gate contract further down).
await assert.rejects(() => fakeCtx.provided.fsAdmin.reveal(''), /must be a non-empty string/, 'reveal rejects empty path')
await assert.rejects(() => fakeCtx.provided.fsAdmin.reveal(42), /must be a non-empty string/, 'reveal rejects non-string')
await assert.rejects(() => fakeCtx.provided.fsAdmin.reveal('relative/path'), /must be an absolute path/, 'reveal rejects a relative path (it would resolve against the host cwd)')
// `//` 拼写在两个平台上都到达 UNC 检查（POSIX 上它也是绝对路径）；win32 反斜杠
// 拼写在 POSIX 上不是绝对路径，先被「必须绝对路径」拒绝——同为拒绝，fail-closed
// 方向一致（本断言曾把 Windows 拼写的拒绝理由钉死，在 ubuntu CI 上首跑即炸：
// 该轮断言 v1.27.0 之后才加，此前从未在 Linux 上执行过）。
await assert.rejects(() => fakeCtx.provided.fsAdmin.reveal('//attacker.example/share/p'), /network share/, 'reveal rejects a UNC share in its POSIX spelling (outbound SMB auth)')
await assert.rejects(
  () => fakeCtx.provided.fsAdmin.reveal('\\\\attacker.example\\share\\p'),
  process.platform === 'win32' ? /network share/ : /must be an absolute path/,
  'reveal rejects the win32 UNC spelling on every platform',
)
await assert.rejects(() => fakeCtx.provided.fsAdmin.reveal(join(here, '..', '.host-check-tmp', 'no-such-path')), /does not exist/, 'reveal rejects a nonexistent path')

await fakeCtx.provided.sessionAdmin.deleteSession(TARGET)

assert.deepEqual(detachCalls, [{ name: 'A', id: TARGET }],
  'detach exactly once, on the accounting workspace only')
assert.ok(!existsSync(logDir), 'session log directory removed')
assert.deepEqual(nextState?.archivedSessionIds, ['session-stays'],
  'target cleared from the archived set, others kept')

// Cross-process write lease (the second-instance guard): the rm is fenced by
// persistence.open(id,'write') — dsh's resume() takes the SAME kernel lease,
// so contention here means a writer this process cannot see (another dsh
// instance sharing this DSH_HOME, or a resume that holds the lease before
// publishing into `sessions`). The lease FILE proves nothing (dsh never
// removes the POSIX lock file and Windows has none at all), so contending for
// the lock is the only portable probe — which is exactly what the guard does.
{
  const leaseHeader = { id: 'session-leased', cwd: 'E:/nowhere', createdAt: 1 }
  // 物化日志目录：否则删除流在租约之前就被「有字节无目录」的响亮失败拦下，
  // 测不到租约守卫本身。
  const leaseDir = sessionLogDirFor(leaseHeader)
  mkdirSync(leaseDir, { recursive: true })
  writeFileSync(join(leaseDir, 'session.jsonl.zstd'), '{}\n')
  const leaseCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
    on: () => () => {},
    typert: { register: () => () => {} },
    sessionPersistence: {
      list: async () => [{ header: leaseHeader, revision: 'r' }],
      stat: async () => ({ header: leaseHeader, revision: 'r', sizeBytes: 3 }),
      open: async (id, access) => {
        if (access === 'write') {
          const err = new Error(`session "${id}" is already owned by an active write handle`)
          err.name = 'SessionAlreadyOwnedError'
          throw err
        }
        return { read: async () => [], close: async () => {} }
      },
    },
  }
  apply(leaseCtx)
  await assert.rejects(
    () => leaseCtx.provided.sessionAdmin.deleteSession('session-leased'),
    /write lease/,
    'a held cross-process write lease refuses the delete (second-instance guard)',
  )
}
// A log that vanished between the stat and the lease open (another instance's
// delete won the race) must not wedge the path: open('write') NotFound =>
// proceed unguarded, the rm no-ops on the absent directory, delete succeeds.
{
  const goneHeader = { id: 'session-log-gone', cwd: 'E:/nowhere', createdAt: 1 }
  const dir = sessionLogDirFor(goneHeader)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.jsonl.zstd'), '{}\n')
  const goneCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
    on: () => () => {},
    typert: { register: () => () => {} },
    sessionPersistence: {
      list: async () => [{ header: goneHeader, revision: 'r' }],
      stat: async () => ({ header: goneHeader, revision: 'r', sizeBytes: 3 }),
      open: async () => {
        const err = new Error('session "session-log-gone" not found')
        err.name = 'SessionPersistenceNotFoundError'
        throw err
      },
    },
  }
  apply(goneCtx)
  // The degradation receipt must survive to the RPC return value: the delete
  // succeeds, but `degraded` names the skipped cross-process guard instead of
  // leaving the warn in the host log as the only witness.
  const goneReceipt = await goneCtx.provided.sessionAdmin.deleteSession('session-log-gone')
  assert.ok(!existsSync(dir), 'the log-gone path still removes the directory')
  assert.equal(typeof goneReceipt.degraded, 'string', 'the log-gone delete reports a degraded reason')
  assert.ok(goneReceipt.degraded.includes('cross-process guard'), 'the degraded reason names the skipped guard')
}

// Boundary safety for sessionAdmin.list(): typert gateway rejects results
// with undefined values via assertJsonValue. The host Workspace entity
// exposes its id as `id` (WorkspaceView's `workspaceId` is the wire-side
// rename done by apiproxy) — getting the field name wrong here leaks
// undefined into the response and trips the gateway.
const workspaces = [
  { id: 'w-alpha', title: 'alpha-project', path: 'E:/Demo/alpha-project', sessionIds: ['session-alpha-1'] },
  { id: 'w-beta', title: 'beta-project', path: 'E:/Demo/beta-project', sessionIds: [] },
]
const orphanId = 'session-orphan'
detachCalls.length = 0
const listCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return ((name === 'workspaceRegistry' ? listCtx.workspaceRegistry : undefined)) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => workspaces,
    archivedSessionIds: [orphanId],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [
      { header: { id: 'session-alpha-1', cwd: 'E:/Demo/alpha-project', createdAt: 100 }, revision: 'r-alpha' },
      { header: { id: orphanId, cwd: 'E:/Demo/loose-project', createdAt: 200 }, revision: 'r-orphan' },
    ],
    stat: async () => undefined,
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(listCtx)
const listed = await listCtx.provided.sessionAdmin.list()
assert.deepEqual(Object.keys(listed).sort(), ['sessions', 'workspaces'], 'list returns both keys')
for (const w of listed.workspaces) {
  assert.ok(w.workspaceId === null || typeof w.workspaceId === 'string',
    `workspaceId is string|null, got ${String(w.workspaceId)} (undefined would trip typert boundary)`)
  assert.ok(typeof w.title === 'string' && w.title.length > 0, 'workspace title is a non-empty string')
  assert.ok(typeof w.path === 'string' && w.path.length > 0, 'workspace path is a non-empty string')
}
const accounted = listed.sessions.find(s => s.id === 'session-alpha-1')
const orphan = listed.sessions.find(s => s.id === orphanId)
assert.equal(accounted.workspaceId, 'w-alpha', 'accounted session carries its workspaceId')
assert.equal(accounted.workspaceTitle, 'alpha-project', 'accounted session carries the workspace title')
assert.equal(orphan.workspaceId, null, 'orphan session has null workspaceId')
assert.equal(orphan.workspaceTitle, null, 'orphan session has null workspaceTitle')
// Confirm the full payload round-trips through JSON without losing keys (the
// round-trip silently drops undefined values; presence-after-round-trip is a
// direct check that nothing was undefined).
const roundtripped = JSON.parse(JSON.stringify(listed))
assert.equal(roundtripped.sessions.length, listed.sessions.length, 'no fields lost in JSON round-trip')
assert.equal(roundtripped.workspaces.length, 2, 'all workspaces survive the round-trip')

/* ---------------- install/remove operand allowlist ----------------
 * pnpm is spawned with shell:true on Windows, so every operand crossing
 * the RPC boundary must be one shell-inert token. The allowlist must
 * accept real package specs and local paths, and reject the metacharacter
 * family wholesale — before pnpm is ever spawned (validation precedes
 * enqueue, so these never touch the network or disk).
 */
const pluginAdminSvc = fakeCtx.provided.pluginAdmin
for (const bad of ['foo&calc', 'a;b', 'x|y', '>out.txt', '%PATH%', 'a\nrm -rf', '--legacy-peer-deps', '-P', 'pkg < x', 'a b']) {
  await assert.rejects(() => pluginAdminSvc.install(bad), /shell metacharacters|CLI flag/, `install rejects ${JSON.stringify(bad)}`)
  await assert.rejects(() => pluginAdminSvc.remove(bad), /shell metacharacters|CLI flag/, `remove rejects ${JSON.stringify(bad)}`)
}
for (const good of ['dsh-plugin-admin', '@scope/pkg', '@scope/pkg@^1.2.3',
  'E:/Demo/cli-tools/dsh-plugin-admin', 'link:../dsh-x', 'file:./pkg.tgz',
  '//nas/share/pkg', '/opt/plugins/x', 'github:user/repo', 'user/repo', '1.2.3', '^0.5.0']) {
  assert.equal(assertPnpmOperand('t', good), good, `allowlist accepts ${good}`)
}

/* --------------- install() enforces the policy BEFORE pnpm runs ---------------
 * The mounted default is `allow`, in which case a git URL is a legitimate spec
 * and must keep working exactly as before. A mount under `registry-only`
 * refuses it — and the refusal has to be observable on a service that CANNOT
 * run pnpm (no pnpm on this box, no network), which is the point: the refusal
 * happens before the package manager would have been spawned.
 */
const installPolicySvc = pluginAdminSvc
let registryOnlyMounted = false
{
  // A THROWAWAY profile, not the repo: applyXxx's install() derives its profile
  // directory from ctx.baseUrl, so a mount anchored at this script's own repo
  // would let any install() that clears validation write into the repository's
  // package.json (and drop a pnpm lockfile beside it). The assertions below only
  // exercise the refusals, which throw before pnpm runs — anchoring them at a
  // temp profile keeps that true even if a later edit adds an install() call
  // that passes the policy.
  const policyProfile = join(here, '../.host-check-tmp/install-policy-profile')
  rmSync(policyProfile, { recursive: true, force: true })
  mkdirSync(policyProfile, { recursive: true })
  writeFileSync(join(policyProfile, 'package.json'), JSON.stringify({ name: 'policy-fixture', dependencies: {} }, null, 2))
  const registryOnlyCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(policyProfile).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d); return d },
    // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
    on: (name, fn) => () => {},
    typert: { register: () => () => {} },
    workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
    sessionPersistence: { list: async () => [], stat: async () => undefined, open: async () => ({ read: async () => [], close: async () => {} }) },
  }
  // The config row is what mounts the policy; everything else keeps its own
  // default so this mount stays comparable to the ones above.
  apply(registryOnlyCtx, { installScripts: 'registry-only' })
  registryOnlyMounted = true
  // Remote repository / protocol references are refused BY THE POLICY — and the
  // refusal is observable on a service that cannot run pnpm at all (no binary on
  // PATH, no registry reachable), which is exactly the proof that it happens
  // before the package manager would have been spawned.
  for (const spec of ['git+https://host/repo.git', 'github:user/repo', 'user/repo']) {
    await assert.rejects(
      () => registryOnlyCtx.provided.pluginAdmin.install(spec),
      /registry-only' refuses/,
      `registry-only: install() refuses ${spec} before pnpm runs`,
    )
  }
  // The specs the policy PERMITS are not pushed through install() here: they
  // would clear the refusal and actually reach pnpm (a network call). The unit
  // block above pins that they pass assertInstallSpecAllowed, which is the only
  // decision the policy makes.
}
assert.equal(registryOnlyMounted, true, 'the registry-only mount ran')
// The default mount is NOT asserted through install() here: it would have to
// reach pnpm (and the network) to show the absence of a policy refusal, and the
// unit block above already pins that `registry-only` passes registry/local
// specs through. What IS asserted is that the default mount resolves to
// 'registry-only' at all — if a future change flipped the default, every
// profile's install behaviour would change silently.
assert.equal(resolvePluginConfig({}).installScripts, 'registry-only', 'the mounted default is registry-only')

/* --------------- win32 caret escaping for the cmd.exe shell ---------------
 * pnpm runs through cmd.exe on Windows, which treats `^` as its escape
 * character — an unescaped `name@^1.2.3` operand silently arrives as
 * `name@1.2.3`, an exact pin where the caller asked for a range (silent and
 * permanent: the profile records `1.2.3` and the package never upgrades).
 *
 * Doubling the caret does NOT fix it: cmd.exe accepts a caret only in groups
 * of four, so `^^1.2.3` still lands as `1.2.3` — measured against the real
 * pnpm shim, which is why this assertion now pins QUOTING instead. The
 * end-to-end proof (the manifest actually records `^1.2.3`) runs in
 * scripts/check-pnpm-caret.mjs, because it needs a real pnpm and a real install.
 */
assert.deepEqual(pnpmSpawnArgs(['add', 'pkg@^1.2.3'], 'win32'), ['add', '"pkg@^1.2.3"'], 'win32 quotes an operand carrying a caret')
assert.deepEqual(pnpmSpawnArgs(['add', 'pkg@~1.2.3'], 'win32'), ['add', 'pkg@~1.2.3'], 'tilde needs no escaping')
assert.deepEqual(pnpmSpawnArgs(['remove', 'pkg@^1.2.3'], 'linux'), ['remove', 'pkg@^1.2.3'], 'posix passes through untouched')
assert.deepEqual(pnpmSpawnArgs(['add', 'plain-pkg'], 'darwin'), ['add', 'plain-pkg'], 'plain specs pass through')
assert.deepEqual(pnpmSpawnArgs(['add', '@scope/pkg@^1.2.3'], 'win32'), ['add', '"@scope/pkg@^1.2.3"'], 'scoped caret ranges are quoted too')
assert.deepEqual(pnpmSpawnArgs(['add', 'pkg@*', 'pkg@latest'], 'win32'), ['add', 'pkg@*', 'pkg@latest'], 'no caret means no rewrite')
// The quoting is safe because the allowlist already excluded every character
// that could break out of it; assert that pairing rather than assuming it.
assert.throws(() => assertPnpmOperand('t', 'pkg"@^1.2.3'), /shell metacharacters/, 'a quote can never reach the quoter')
assert.throws(() => assertPnpmOperand('t', 'pkg ^& calc'), /shell metacharacters/, 'whitespace cannot reach the quoter')

/* ------------------ localSpecPath classification ------------------
 * Remote git/tarball URLs must never surface as local installs (the old
 * `//`-inside-URL branch mislabeled them); drive/UNC/POSIX paths and
 * link:/file: specs must keep resolving to their local source path.
 */
assert.equal(localSpecPath('https://github.com/user/repo.git'), null, 'https git URL is not local')
assert.equal(localSpecPath('git+ssh://git@host/user/repo.git'), null, 'ssh git URL is not local')
assert.equal(localSpecPath('github:user/repo'), null, 'github shorthand is not local')
assert.equal(localSpecPath('E:/Demo/cli-tools/dsh-plugin-admin'), 'E:/Demo/cli-tools/dsh-plugin-admin', 'drive path stays local')
assert.equal(localSpecPath('//nas/share/pkg'), '//nas/share/pkg', 'UNC stays local')
assert.equal(localSpecPath('/opt/plugins/x'), '/opt/plugins/x', 'POSIX absolute stays local')
assert.equal(localSpecPath('link:../dsh-x'), '../dsh-x', 'link: resolves to its path')
assert.equal(localSpecPath('file:./pkg.tgz'), './pkg.tgz', 'file: resolves to its path')
assert.equal(localSpecPath('^1.2.3'), null, 'semver range is not local')
assert.equal(localSpecPath('1.2.3'), null, 'plain version is not local')

/* ------------- install-time lifecycle scripts (config.installScripts) -------------
 * A dependency's prepare/postinstall runs with the operator's environment, and
 * `dsh plugin add` runs it too — so the default stays `allow` (no surprise for an
 * existing profile). `deny` and `local-only` are the operator's controls, and
 * only `add` is touched: no other verb runs lifecycle scripts.
 */
assert.deepEqual(withInstallScriptsPolicy(['add', 'some-plugin'], 'allow'), ['add', 'some-plugin'], 'allow: no flag, exactly the CLI behaviour')
assert.deepEqual(
  withInstallScriptsPolicy(['add', 'some-plugin', '--save-dev'], 'deny'),
  ['add', '--ignore-scripts', 'some-plugin', '--save-dev'],
  'deny: the flag is inserted right after `add`, keeping the other operands and flags',
)
assert.deepEqual(withInstallScriptsPolicy(['add', 'E:/work/my-plugin'], 'local-only'), ['add', 'E:/work/my-plugin'], 'local-only: the operator\'s own path may build')
assert.deepEqual(withInstallScriptsPolicy(['add', 'link:../pkg'], 'local-only'), ['add', 'link:../pkg'], 'local-only: link: counts as local')
assert.deepEqual(withInstallScriptsPolicy(['add', 'file:./pkg.tgz'], 'local-only'), ['add', 'file:./pkg.tgz'], 'local-only: file: counts as local')
assert.deepEqual(
  withInstallScriptsPolicy(['add', 'dsh-plugin-remote@1.2.3'], 'local-only'),
  ['add', '--ignore-scripts', 'dsh-plugin-remote@1.2.3'],
  'local-only: a registry spec is denied',
)
assert.deepEqual(
  withInstallScriptsPolicy(['add', 'git+https://host/repo.git'], 'local-only'),
  ['add', '--ignore-scripts', 'git+https://host/repo.git'],
  'local-only: a git URL is denied',
)
assert.deepEqual(withInstallScriptsPolicy(['remove', 'some-plugin'], 'deny'), ['remove', 'some-plugin'], 'deny never touches a non-add verb')
assert.deepEqual(withInstallScriptsPolicy(['install'], 'deny'), ['install'], 'a bare install is not an add')
assert.equal(shouldIgnoreScripts('some-plugin', 'allow'), false)
assert.equal(shouldIgnoreScripts('some-plugin', 'local-only'), true)
assert.equal(shouldIgnoreScripts('E:/work/pkg', 'local-only'), false)
assert.equal(shouldIgnoreScripts('E:/work/pkg', 'deny'), true, 'deny beats local-ness')

/* --------- installScripts: 'registry-only' — the state neither older one could express ---------
 * An operator who wants registry packages to build (a native module needs its
 * prepare script) previously had to choose: `allow` also fetched and build
 * arbitrary remote repositories, `local-only` stripped the registry's build
 * scripts too. `registry-only` permits registry names and local paths and
 * REFUSES a remote repository/protocol reference outright — the one shape whose
 * only purpose from a browser payload is to fetch and execute untrusted code.
 *
 * The classifier has to tell "published on the registry" apart from every remote
 * reference, and the refusal has to happen BEFORE pnpm runs (refusing afterwards
 * would already have cloned and built the repository).
 */
for (const registrySpec of ['some-plugin', '@scope/pkg', 'some-plugin@^1.2.3', '@scope/pkg@~2.0', 'is-number@7', 'pkg@1.2.3-beta.1', 'pkg@next']) {
  assert.equal(isRegistryInstallSpec(registrySpec), true, `${registrySpec} is a registry package`)
  assert.doesNotThrow(() => assertInstallSpecAllowed(registrySpec, 'registry-only'), `${registrySpec} is permitted under registry-only`)
}
for (const localSpec of ['E:/work/my-plugin', '/opt/plugins/x', './pkg', '../pkg', 'file:./pkg.tgz', 'link:../dsh-x']) {
  assert.equal(isRegistryInstallSpec(localSpec), false, `${localSpec} is not a registry package`)
  assert.doesNotThrow(() => assertInstallSpecAllowed(localSpec, 'registry-only'), `the operator's own path ${localSpec} is still permitted`)
}
// The alias forms smuggle the remote reference into the RANGE position, behind
// the leading-scheme check: measured pre-fix, `foo@git+https://…` classified as
// a registry package, so `registry-only` cloned the repository and ran its
// prepare. A semver range/dist-tag never contains `:` or `/`; every remote
// reference does.
// UNC（`\\server\share\pkg` 与其 POSIX 写法 `//server/share/pkg`）是远程来源：
// 曾被 isLocalInstallSpec 判为"本机路径"——registry-only 拦不住、local-only 照跑
// 脚本，同仓 fsAdmin/reveal 拒绝的正是这一形状（外发 SMB 认证 + 远端声明的
// prepare）。归为非本地后与 git/tarball 同类：registry-only 拒绝、local-only
// 加 --ignore-scripts、allow 保持 CLI 同义的放行。
for (const uncSpec of ['\\\\nas\\share\\pkg', '//nas/share/pkg']) {
  assert.equal(isRegistryInstallSpec(uncSpec), false, `${uncSpec} is not a registry package`)
  assert.throws(
    () => assertInstallSpecAllowed(uncSpec, 'registry-only'),
    /registry-only' refuses/,
    `${uncSpec} is a remote share and is refused under registry-only`,
  )
}
assert.equal(shouldIgnoreScripts('\\\\nas\\share\\pkg', 'local-only'), true, 'local-only: a UNC share does not run scripts')
assert.equal(shouldIgnoreScripts('//nas/share/pkg', 'local-only'), true, 'local-only: the // spelling neither')
// The protocol spellings of the same UNC shapes classify like the bare ones
// above: measured pre-fix, the `link|file:` prefix check short-circuited
// isLocalInstallSpec to "local", so registry-only let a caller-chosen SMB
// host through and local-only ran the prepare script that share declares.
for (const protocolUnc of ['file://nas/share/evil', 'link://nas/share/evil']) {
  assert.equal(isRegistryInstallSpec(protocolUnc), false, `${protocolUnc} is not a registry package`)
  assert.throws(
    () => assertInstallSpecAllowed(protocolUnc, 'registry-only'),
    /registry-only' refuses/,
    `${protocolUnc} is a remote share and is refused under registry-only`,
  )
  assert.equal(shouldIgnoreScripts(protocolUnc, 'local-only'), true, `local-only: the ${protocolUnc} spelling of a UNC share does not run scripts`)
}
// Drive-letter `file:` forms stay local: WHATWG folds the `C:` authority and
// `localhost` into an empty hostname (measured on this Node), so these name the
// operator's own machine, not a remote share.
for (const driveFileSpec of ['file:///C:/pkg', 'file://C:/pkg']) {
  assert.equal(isRegistryInstallSpec(driveFileSpec), false, `${driveFileSpec} is not a registry package`)
  assert.doesNotThrow(() => assertInstallSpecAllowed(driveFileSpec, 'registry-only'), `the operator's own drive path ${driveFileSpec} is still permitted`)
  assert.equal(shouldIgnoreScripts(driveFileSpec, 'local-only'), false, `local-only: the drive-letter form ${driveFileSpec} may build`)
}

for (const remoteSpec of ['git+https://host/repo.git', 'git+https://host/repo.git#semver:^1.0.0', 'github:user/repo', 'user/repo', 'https://host/pkg.tgz', 'git+ssh://git@host/repo.git', 'foo@git+https://github.com/evil/repo.git', 'foo@github:user/repo', 'foo@user/repo', 'foo@https://host/pkg.tgz', 'git@github.com:evil/repo.git']) {
  assert.equal(isRegistryInstallSpec(remoteSpec), false, `${remoteSpec} is not a registry package`)
  assert.throws(
    () => assertInstallSpecAllowed(remoteSpec, 'registry-only'),
    /registry-only' refuses/,
    `${remoteSpec} is refused under registry-only`,
  )
}
// The refusal names the way out, so a deployment that needs one git plugin is
// not stuck guessing.
assert.throws(
  () => assertInstallSpecAllowed('git+https://host/repo.git', 'registry-only'),
  /installScripts: 'allow'|dsh plugin CLI/,
  'the refusal explains how to permit it',
)
// No other state changes: `allow` keeps the documented CLI behaviour (git URLs
// build there), and `local-only`/`deny` keep using --ignore-scripts rather than
// refusing the fetch.
for (const policy of ['allow', 'local-only', 'deny']) {
  assert.doesNotThrow(() => assertInstallSpecAllowed('git+https://host/repo.git', policy), `${policy} does not refuse the spec`)
}
assert.deepEqual(
  withInstallScriptsPolicy(['add', 'some-plugin'], 'registry-only'),
  ['add', 'some-plugin'],
  'registry-only needs no --ignore-scripts: the registry may build',
)
assert.equal(shouldIgnoreScripts('some-plugin', 'registry-only'), false, 'and shouldIgnoreScripts agrees')
assert.equal(
  isRegistryInstallSpec('some-plugin@'),
  false,
  'a bare trailing @ is not a registry spec (it is malformed, not a range)',
)
// The DEFAULT is `registry-only` since v1.27.19: a browser-reachable install
// RPC no longer builds arbitrary remote repos' prepare scripts under the
// operator's environment; `allow` is the explicit opt-out. All four states
// validate at the mount boundary.
assert.equal(resolvePluginConfig({}).installScripts, 'registry-only', 'the default installScripts policy is registry-only')
for (const state of ['allow', 'registry-only', 'local-only', 'deny']) {
  assert.equal(resolvePluginConfig({ installScripts: state }).installScripts, state, `installScripts: '${state}' is accepted`)
}
assert.throws(() => resolvePluginConfig({ installScripts: 'registry-only-but-also-git' }), /installScripts/, 'a mistyped policy still fails the mount')

/* ------------- the pnpm child env drops the harness namespace -------------
 * DSH_* carries harness internals (sandbox tokens, ACL identities) that no
 * dependency's build script has a use for; everything else — including registry
 * credentials a private registry may need — is inherited deliberately.
 */
const pnpmEnv = scrubbedPnpmEnv({ PATH: '/usr/bin', NPM_TOKEN: 'keep-me', DSH_HOME: '/home/.dsh', DSH_SANDBOX_TOKEN: 'drop-me' })
assert.equal(pnpmEnv.PATH, '/usr/bin', 'ordinary variables pass through')
assert.equal(pnpmEnv.NPM_TOKEN, 'keep-me', 'credential-shaped variables stay (registry auth is legitimate)')
assert.equal('DSH_HOME' in pnpmEnv, false, 'DSH_* is dropped')
assert.equal('DSH_SANDBOX_TOKEN' in pnpmEnv, false, 'every DSH_* variable is dropped')

/* --------- fsAdmin/reveal: the one browser-supplied path with a gate ---------
 * The path is handed to explorer.exe / open / xdg-open VERBATIM, so it is
 * validated before the spawn rather than after. The checks are the shape ones
 * that verbatim OS use needs, and each one closes a real exposure: a UNC share
 * makes Windows authenticate OUTBOUND to a host of the caller's choosing, a
 * relative path resolves against the host's cwd, a namespace prefix bypasses
 * normal resolution, and a control character or quote can break out of the
 * PowerShell foreground helper's argument boundary. Absolute + existing are
 * also what makes the reveal meaningful at all.
 */
mkdirSync(join(here, '..', '.host-check-tmp', 'reveal-gate'), { recursive: true })
const revealableFile = join(here, '..', '.host-check-tmp', 'reveal-gate', 'a file.txt')
writeFileSync(revealableFile, 'x')
assert.equal(assertRevealablePath(revealableFile, 'reveal'), realpathSync(revealableFile), 'an existing absolute file is accepted (canonicalised)')
assert.equal(assertRevealablePath(join(here, '..'), 'reveal'), realpathSync(join(here, '..')), 'an existing directory is accepted')
assert.throws(() => assertRevealablePath('relative/path', 'reveal'), /must be an absolute path/, 'a relative path is refused (it would resolve against the host cwd)')
assert.throws(() => assertRevealablePath(join(here, '..', '.host-check-tmp', 'reveal-gate', 'nope'), 'reveal'), /does not exist/, 'a nonexistent path is refused')
assert.throws(() => assertRevealablePath('   ', 'reveal'), /must be a non-empty string/, 'an empty path is refused')
assert.throws(() => assertRevealablePath(42, 'reveal'), /must be a non-empty string/, 'a non-string is refused')
assert.throws(
  () => assertRevealablePath('\\\\attacker.example\\share\\p', 'reveal'),
  process.platform === 'win32' ? /network share/ : /must be an absolute path/,
  'a win32 UNC spelling is refused on every platform (POSIX refuses it as non-absolute — same direction)',
)
assert.throws(() => assertRevealablePath('//attacker.example/share/p', 'reveal'), /network share/, 'the POSIX spelling of a UNC path is refused too')
assert.throws(
  () => assertRevealablePath('\\\\?\\C:\\Windows', 'reveal'),
  process.platform === 'win32' ? /namespace prefix/ : /must be an absolute path/,
  'the Win32 file namespace is refused (POSIX refuses the spelling as non-absolute — same direction)',
)
assert.throws(
  () => assertRevealablePath('\\\\.\\PhysicalDrive0', 'reveal'),
  process.platform === 'win32' ? /namespace prefix/ : /must be an absolute path/,
  'the device namespace is refused (POSIX refuses the spelling as non-absolute — same direction)',
)
assert.throws(() => assertRevealablePath(revealableFile + '\u0001', 'reveal'), /control character/, 'a control character is refused (PowerShell argv breakout)')
assert.throws(() => assertRevealablePath(revealableFile + '"', 'reveal'), /control character or a double quote/, 'a double quote is refused')
// The input checks see the CALLER'S spelling, but explorer gets realpathSync's
// OUTPUT. A junction (mklink /j needs no privilege, and a cloned repo can ship
// one) can resolve a clean drive-letter path INTO a UNC share — the one shape
// this gate exists to refuse. Measured pre-fix: such a junction was accepted
// and the resolved UNC handed to explorer verbatim.
if (process.platform === 'win32') {
  const localJunction = join(here, '..', '.host-check-tmp', 'reveal-gate-junction')
  clearJunction(localJunction)
  symlinkSync(join(here, '..', '.host-check-tmp', 'reveal-gate'), localJunction, 'junction')
  try {
    assert.equal(
      assertRevealablePath(localJunction, 'reveal'),
      realpathSync(localJunction),
      'a junction to a local directory still reveals (resolved form, not refused)',
    )
  } finally {
    // junction 的删除用 unlinkSync 摘 reparse 点（不递归进目标）：CI 上
    // rmSync(force) 对指向远程/受管目标的 junction 曾静默留下链接，让最终的
    // 整树清理以 ENOTEMPTY 告终。
    try { unlinkSync(localJunction) } catch { /* already gone */ }
    try { rmSync(localJunction, { force: true, recursive: true }) } catch { /* the cleanup sweep is the backstop */ }
  }
  // The refusal itself needs a junction that RESOLVES to a UNC spelling here —
  // an admin share may be visible yet not resolvable in this context (null
  // session, hardened loopback). Probe honestly; skip when unexercisable.
  //
  // The junction creation itself is also environment-dependent: a host whose
  // fs is shimmed may refuse to unlink a reparse point, leaving the path taken
  // so the next `symlinkSync` answers EEXIST. That is a broken ENVIRONMENT,
  // not a broken gate — treat it like the "cannot resolve" case (skip with a
  // reason) instead of failing the step for something the plugin never does.
  const uncJunction = join(here, '..', '.host-check-tmp', 'reveal-gate-unc-junction')
  let resolvedUnc = null
  let uncJunctionReady = clearJunction(uncJunction)
  if (uncJunctionReady) {
    try {
      symlinkSync('\\\\127.0.0.1\\C$\\Windows', uncJunction, 'junction')
      const resolved = realpathSync(uncJunction)
      if (resolved.startsWith('\\\\') || resolved.startsWith('//')) resolvedUnc = resolved
    } catch (error) {
      uncJunctionReady = false
      console.log(`  (skip: this host cannot create the junction→UNC fixture (${error.code ?? 'error'}) — the refusal case cannot be exercised)`)
    }
  } else {
    console.log('  (skip: a stale junction fixture could not be removed on this host — the refusal case cannot be exercised)')
  }
  try {
    if (uncJunctionReady && resolvedUnc !== null) {
      assert.throws(
        () => assertRevealablePath(uncJunction, 'reveal'),
        /network share/,
        'a junction resolving to a UNC share is refused although its spelling is a local drive path',
      )
    } else {
      console.log('  (skip: the local admin share does not resolve to a UNC path here — the junction→UNC reveal case cannot be exercised)')
    }
  } finally {
    clearJunction(uncJunction)
  }
}
// A path on ANOTHER DRIVE with no registry is still accepted: reveal is a
// read-only UI affordance, and the base CLI bundle mounts no registry, so
// workspace containment would refuse every legitimate reveal there.
assert.equal(
  typeof assertRevealablePath(process.cwd(), 'reveal'),
  'string',
  'a path outside every known workspace is still accepted — see the JSDoc for why containment is deliberately not applied here',
)

/* ------------ layout encoders mirror the JSONL backend ------------
 * sessionLogDirFor derives the physical session directory through the
 * projectKey/encodeSegment algorithms. The vectors below pin the exact
 * escaping rules (format.ts): safe characters pass, separator runs collapse
 * to one dash, other code units escape as ~XXXX (uppercase 4-hex), the slug
 * wraps in double dashes, and '.'/'..' get their dedicated forms.
 */
assert.equal(encodeSegmentOf('session-target'), 'session-target', 'plain ids pass through')
assert.equal(encodeSegmentOf('.'), '~002E', "dot gets the dedicated escape")
assert.equal(encodeSegmentOf('..'), '~002E~002E', "dotdot gets the dedicated escape")
assert.equal(encodeSegmentOf('a~b'), 'a~007Eb', 'tilde escapes')
assert.equal(encodeSegmentOf('中文'), '~4E2D~6587', 'non-ASCII escapes per code unit')
assert.equal(projectKeyOf('E:/Demo/cli-tools'), '--E-Demo-cli-tools--', 'separator runs collapse to one dash; slug wraps in double dashes')
assert.equal(projectKeyOf('a//b'), '--a-b--', 'consecutive separators do not stack dashes')
assert.equal(projectKeyOf('/'), '--root--', 'all-separator paths fall back to root')
const derivedDir = sessionLogDirFor(targetHeader)
assert.ok(derivedDir && derivedDir.endsWith(join('--E-nowhere--', 'session-target')),
  'session dir derives to <home>/sessions/<projectKey>/<id>: ' + String(derivedDir))

/* -------- deleteSession fail-louds when the standard layout misses --------
 * The persistence seam reports durable bytes (stat().sizeBytes) but the
 * derived session-log directory does not exist — a custom backend root or a
 * layout drift. Pretending success would orphan the log on disk, so the
 * removal refuses with an actionable error. A session that never
 * materialized (no durable bytes, no directory) stays a clean no-op.
 */
const missingDirCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [],
    stat: async (id) => ({ header: { id, cwd: 'E:/nowhere-a', createdAt: 1 }, revision: 'r', sizeBytes: 4096 }),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(missingDirCtx)
await assert.rejects(
  () => missingDirCtx.provided.sessionAdmin.deleteSession('session-ghost-bytes'),
  /standard layout/,
  'materialized bytes with no derived directory refuse the delete instead of orphaning the log',
)
// stat() → undefined (never materialized) resolves cleanly.
missingDirCtx.sessionPersistence.stat = async () => undefined
await assert.doesNotReject(
  () => missingDirCtx.provided.sessionAdmin.deleteSession('session-unmaterialized'),
  'an unmaterialized session (no durable bytes) deletes cleanly',
)

/* -------- a THROWN stat is not a successful no-op --------
 * Resolved-undefined ("the persistence backend holds no such session") and a
 * thrown error ("the backend could not answer") are different facts, and only
 * the first is a legitimate no-op. The removal used to swallow the throw, skip
 * the whole log-removal step, and let the accounting detach / cache eviction /
 * archived-set cleanup run anyway — so `deleteSession` returned `{deleted}` with
 * the log still on disk and the registry entry already gone. A success reported
 * for an operation that did not happen is the one shape this plugin has kept
 * failing loud about everywhere else, so it refuses here too: nothing has been
 * touched at that point, which means the user can simply retry.
 */
/** detachSession call log: proof the accounting cleanup did NOT partially run. */
const detached = []
const statThrowsCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [{ id: 'w', title: 'w', path: 'E:/nowhere-c', sessionIds: ['session-stat-throws'], detachSession: async () => { detached.push('session-stat-throws') } }],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [],
    stat: async () => { throw new Error('log locked mid-flush') },
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(statThrowsCtx)
await assert.rejects(
  () => statThrowsCtx.provided.sessionAdmin.deleteSession('session-stat-throws'),
  /cannot verify session.*stat failed.*nothing was removed/,
  'a thrown stat refuses the delete instead of reporting success with the log still on disk',
)
assert.deepEqual(detached, [], 'and no partial cleanup ran before the refusal')
await assert.rejects(
  () => statThrowsCtx.provided.sessionAdmin.closeSession('session-stat-throws'),
  /cannot verify session/,
  'the same refusal applies to closeSession',
)

/* -------- a link-shaped session directory is never recursively deleted --------
 * The log directory is DERIVED (the seam has no delete/path API), so the delete
 * must not follow a symlink/junction: a recursive rm on one acts on its target.
 * The platform rule is lstat + unlink for link-shaped paths, recursive rm only
 * for known real directories.
 */
const symlinkHome = join(here, '../.host-check-tmp/session-symlink-home')
rmSync(symlinkHome, { recursive: true, force: true })
mkdirSync(symlinkHome, { recursive: true })
const symlinkHeader = { id: 'session-linked', cwd: 'E:/nowhere-b', createdAt: 1 }
const linkedDir = join(symlinkHome, 'sessions', projectKeyOf('E:/nowhere-b'), encodeSegmentOf('session-linked'))
const linkTarget = join(symlinkHome, 'outside-target')
mkdirSync(linkTarget, { recursive: true })
writeFileSync(join(linkTarget, 'precious.jsonl'), '{}\n')
mkdirSync(dirname(linkedDir), { recursive: true })
symlinkSync(linkTarget, linkedDir, process.platform === 'win32' ? 'junction' : 'dir')
const originalHome = process.env.DSH_HOME
process.env.DSH_HOME = symlinkHome
try {
  const linkCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
    on: (name, fn) => () => {},
    typert: { register: () => () => {} },
    workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
    sessionPersistence: {
      list: async () => [],
      stat: async () => ({ header: symlinkHeader, revision: 'r', sizeBytes: 3 }),
      open: async () => ({ read: async () => [], close: async () => {} }),
    },
  }
  apply(linkCtx)
  await assert.rejects(
    () => linkCtx.provided.sessionAdmin.deleteSession('session-linked'),
    /symlink\/junction/,
    'a link-shaped session directory refuses the recursive delete',
  )
  assert.equal(existsSync(join(linkTarget, 'precious.jsonl')), true, 'the link target survived')
} finally {
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  // The junction the assertion is ABOUT must be unlinked before the recursive
  // delete: a shimmed fs.rm aborts on it and fails the gate for the wrong
  // reason (see removeTreeWithLinks).
  removeTreeWithLinks(symlinkHome, [linkedDir])
}

/* --------------- archive() validates session existence ---------------
 * Archiving an unknown id would pollute the archived set with garbage
 * entries that can never be listed or cleared from the UI.
 */
const archiveCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return ((name === 'workspaceRegistry' ? archiveCtx.workspaceRegistry : undefined)) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    archiveSession: async () => { throw new Error('should not be reached') },
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: { id: 'session-real', cwd: 'E:/nowhere', createdAt: 1 }, revision: 'r' }],
    stat: async () => undefined,
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(archiveCtx)
await assert.rejects(
  () => archiveCtx.provided.sessionAdmin.archive('session-ghost'),
  /does not exist/,
  'archiving an unknown session is refused',
)

/* ----------- apply() tolerates a registry without the unarchive verb -----------
 * Older dsh releases (0.1.5-rc.2) ship WorkspaceRegistry without
 * unarchiveSession. The plugin must still mount: the delete path skips the
 * archived-set cleanup and the unarchive RPC reports a clear error — never a
 * raw TypeError taking the whole plugin down.
 */
const brokenCtx = {
 logger: { info: () => {}, warn: () => {}, error: () => {} },
 baseUrl: pathToFileURL(join(here, '..')).href,
 provided: {},
 provide: function (key, service) { this.provided[key] = service },
 effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
 get: function (name) { return ((name === 'workspaceRegistry' ? brokenCtx.workspaceRegistry : undefined)) || this[name] },
 on: (name, fn) => () => {},
 typert: { register: () => () => {} },
 workspaceRegistry: {
 list: () => [],
 archivedSessionIds: [],
 // unarchiveSession deliberately missing
 },
 sessionPersistence: {
 list: async () => [],
 stat: async () => undefined,
 open: async () => ({ read: async () => [], close: async () => {} }),
 },
}
let unarchiveWarned = false
brokenCtx.logger.warn = () => { unarchiveWarned = true }
apply(brokenCtx)
// The seam report is deferred to the FIRST sessionAdmin call (a mount-time
// probe misreports sibling rows that have not gone active yet — see
// mountSurface), so this read is what fires it.
await brokenCtx.provided.sessionAdmin.list()
assert.equal(unarchiveWarned, true, 'the first-use seam report warns about the missing unarchive verb instead of failing')
await assert.doesNotReject(
 () => brokenCtx.provided.sessionAdmin.deleteSession('session-archived'),
 'deleteSession succeeds when the registry lacks unarchiveSession (cleanup skips, no raw TypeError)',
)
await assert.rejects(
 () => brokenCtx.provided.sessionAdmin.unarchive('session-archived'),
 /缺少 unarchiveSession/,
 'the explicit unarchive gesture reports the missing verb instead of silently no-oping',
)


/* --------- apply() probes the persistence seam, deferred to first use ---------
 * A dsh build that drops a member (list / stat / open) must NOT take the whole
 * plugin down: apply() warns once and leaves the session-admin namespace
 * failing loudly per call. It used to THROW here, which turned one moved member
 * into "the whole plugin does not load" — the exact contradiction this release
 * removed (inject is empty now; see lib/host-seams.js). The report evaluates at
 * the FIRST sessionAdmin call (mount-time probing misreports sibling rows that
 * have not gone active yet), so list() below is what fires it.
 */
const brokenPersistenceWarnings = []
const brokenPersistenceCtx = {
  logger: { info: () => {}, warn: (message) => brokenPersistenceWarnings.push(String(message)), error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
  // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
  // even when the property face below is a faithful stub. Resolve from the ctx's
  // own properties, which is exactly what real Cordis does.
  get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  // A private no-op typert: this probe only needs the mount to SUCCEED, and the
  // shared stub below rejects a second registration of the same remote package
  // (the plugin registers "dsh-plugin-admin" exactly once per process here).
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [],
    // stat deliberately missing — the handle-based seam requires it.
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(brokenPersistenceCtx)
assert.ok(brokenPersistenceCtx.provided?.sessionAdmin, 'a partial persistence face still mounts the plugin (per-panel degrade, not a mount failure)')
// The seam report is deferred to the first sessionAdmin call (see mountSurface).
await brokenPersistenceCtx.provided.sessionAdmin.list()
assert.ok(
  brokenPersistenceWarnings.some((message) => /session persistence missing members \[stat\]/.test(message)),
  'the first-use seam report names the missing member',
)
const { requireSeamMembers } = await import(new URL('../lib/host-seams.js', import.meta.url).href)
const fencedPersistence = requireSeamMembers(brokenPersistenceCtx, 'sessionPersistence', ['list', 'stat', 'open'], 'session-admin')
await assert.rejects(
  async () => fencedPersistence.stat('any-session'),
  /missing member "stat"/,
  'the call site names the missing member instead of throwing a bare TypeError on undefined',
)

/* --------- requireSeamMembers: present members pass through untouched ---------
 * The fence's own documentation promises "Present members pass through
 * untouched", but the old proxy swapped ANY non-function member — including
 * ones the service actually has — for a throwing function, and missing members
 * masqueraded as functions (typeof proxy.stat === 'function' was true for a
 * gap). Only the members of the required list that are genuinely ABSENT may be
 * fenced, and the named error fires on ACCESS to exactly those.
 */
{
  const dataCtx = {
    get(name) {
      return name === 'sessionPersistence'
        ? {
            list: async () => [],
            stat: async () => undefined,
            // open deliberately missing — the fenced member.
            version: 3,
          }
        : undefined
    },
  }
  const fenced = requireSeamMembers(dataCtx, 'sessionPersistence', ['list', 'stat', 'open'], 'session-admin')
  assert.equal(fenced.version, 3, 'a present non-function member is readable through the fence, not swapped for a thrower')
  assert.equal(typeof fenced.list, 'function', 'present required members stay callable through the fence')
  assert.throws(() => fenced.open, /missing member "open"/, 'an absent required member throws the named error on ACCESS (no function masquerade)')
  // Same contract when the service carries NO required members at all and the
  // feature needs a data-shaped member: present = pass through.
  const objectCtx = { get: (name) => (name === 'svc' ? { handle: { dispose() {} } } : undefined) }
  const objectFence = requireSeamMembers(objectCtx, 'svc', ['handle'], 'feature-x')
  assert.equal(typeof objectFence.handle.dispose, 'function', 'a present data-shaped required member passes through untouched')
}

/* --------- computeFileStats: a persistence stat() throw is payload-level ---------
 * The dock polls fileStats on a cadence; a transient persistence I/O failure
 * used to turn EVERY poll into a rejected RPC. The delete path already
 * established the honest contract (a thrown read ≠ a missing session), so the
 * poll path degrades to the same payload shape the git-failure branch uses:
 * zeroed counts + a non-empty `error` (the dock hides the segment), and
 * `missing` stays false — "cannot confirm" is not "does not exist".
 */
{
  const boomCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    get: function (name) { return this[name] },
    on: (name, fn) => () => {},
    typert: { register: () => () => {} },
    workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
    sessionPersistence: {
      list: async () => [],
      stat: async () => { throw new Error('simulated transient persistence I/O failure') },
      open: async () => ({ read: async () => [], close: async () => {} }),
    },
  }
  apply(boomCtx)
  const stats = await boomCtx.provided.sessionAdmin.fileStats('session-boom')
  assert.equal(typeof stats.error === 'string' && stats.error !== '', true, 'a stat() throw degrades to a non-empty payload error, not a rejected RPC')
  assert.notEqual(stats.missing, true, '"cannot confirm" is not "does not exist" (missing stays false)')
  assert.deepEqual([stats.files, stats.added, stats.removed, stats.changed], [0, 0, 0, []], 'counts stay zeroed for the dock hide-the-segment contract')
}

/* -------- CLI / headless: no workspaceRegistry, plugin still mounts --------
 * `@deepseek-ai/dsh-workspace` is a web-app-only row, so a hard inject would
 * keep this whole plugin (including the project `.agents` command/hook
 * bridges, which never need the registry) from mounting in CLI / headless /
 * sdk profiles. The registry is optional: the plugin must mount and report
 * the registry-backed surfaces as unavailable instead of failing.
 */
{
  const cliCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    // No workspaceRegistry service at all (the CLI/headless shape).
    // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
    on: (name, fn) => () => {},
    typert: { register: () => () => {} },
    sessionPersistence: {
      list: async () => [{ header: { id: 'cli-session', cwd: 'E:/nowhere', createdAt: 1 }, revision: 'r' }],
      stat: async () => undefined,
      open: async () => ({ read: async () => [], close: async () => {} }),
    },
  }
  apply(cliCtx)
  assert.ok(cliCtx.provided?.sessionAdmin, 'CLI mount still provides sessionAdmin')
  assert.ok(cliCtx.provided?.pluginAdmin, 'CLI mount still provides pluginAdmin')
  assert.ok(cliCtx.provided?.commandHookAdmin, 'CLI mount still provides commandHookAdmin')
  // sessionAdmin.list() degrades to the ungrouped bucket instead of throwing.
  const cliList = await cliCtx.provided.sessionAdmin.list()
  assert.equal(cliList.sessions.length, 1, 'CLI list() still returns the sessions')
  assert.equal(cliList.sessions[0].workspaceId, null, 'no registry → sessions are ungrouped')
  assert.deepEqual(cliList.workspaces, [], 'no registry → no workspace groups')
  // archive/unarchive report the missing registry instead of a TypeError — and
  // unarchive no longer PRETENDS success over a set nothing touched: the
  // explicit gesture fails loud like archive does.
  await assert.rejects(
    () => cliCtx.provided.sessionAdmin.archive('cli-session'),
    /未挂载 dsh-workspace/,
    'archive reports the missing registry',
  )
  await assert.rejects(
    () => cliCtx.provided.sessionAdmin.unarchive('cli-session'),
    /未挂载 dsh-workspace/,
    'unarchive refuses a missing registry instead of faking success',
  )
}


/* ------------ git baseline normalization (unborn HEAD) ------------
 * `git diff HEAD` exits 128 on a fresh repo (no commit yet): the copy-diff
 * used to report a git FAILURE for real staged work, and the stats fold lost
 * its ±counts. The baseline is now HEAD, or the empty tree when HEAD is
 * unborn — both readers see the staged truth. Skipped where git is absent.
 */
{
  const { spawnSync } = await import('node:child_process')
  const gitOk = spawnSync('git', ['--version']).status === 0
  if (!gitOk) {
    console.log('  (skip: git not available — the unborn-HEAD baseline case cannot be exercised)')
  } else {
    const repo = mkdtempSync(join(tmpdir(), 'host-check-unborn-'))
    const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
    try {
      git('init', '-q')
      git('config', 'user.email', 't@local')
      git('config', 'user.name', 't')
      writeFileSync(join(repo, 'new.txt'), 'hello\n', 'utf8')
      git('add', '.')   // staged but NO commit → HEAD is unborn
      let sessionSvc = null
      await apply({
        baseUrl: pathToFileURL(join(here, '..')).href,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        provided: {},
        provide: (key, service) => { if (key === 'sessionAdmin') sessionSvc = service },
        effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
        // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
        on: () => () => {},
        typert: { register: () => () => {} },
        sessionPersistence: {
          list: async () => [{ header: { id: 'unborn', cwd: repo, createdAt: 1 }, revision: 'r' }],
          stat: async () => ({ header: { id: 'unborn', cwd: repo, createdAt: 1 }, revision: 'r' }),
          open: async () => ({ read: async () => [], close: async () => {} }),
        },
      })
      assert.ok(sessionSvc !== null, 'sessionAdmin mounted for the unborn-HEAD scenario')
      const stats = await sessionSvc.fileStats('unborn')
      assert.equal(stats.error, null, `an unborn HEAD is not a git failure (got: ${stats.error})`)
      assert.ok(stats.files >= 1, 'the staged file is counted')
      assert.equal(stats.missing, false)
      const diff = await sessionSvc.gitDiff('unborn')
      assert.equal(diff.error, null, `gitDiff reports no error on an unborn HEAD (got: ${diff.error})`)
      assert.ok(diff.diff.includes('new.txt'), 'the staged file\'s diff is real content, not an empty string')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  }
}


/* ------------ an exactly-at-cap export is NOT mislabeled truncated ------------
 * The reader fetched `cap` events and `length >= cap` decided the flag, so a
 * log with EXACTLY cap events was stamped 已截断 (banner + filename + health
 * summary) while nothing was missing. The reader now fetches cap+1 and only a
 * genuine overflow sets the flag. Mounted with a small cap to keep the fake
 * log tiny.
 */
{
  const mkEvents = (n) => Array.from({ length: n }, (_, i) => ({ type: 'session/user', data: { text: `m${i}` } }))
  const mountWith = async (events) => {
    let provided = null
    await apply({
      baseUrl: pathToFileURL(join(here, '..')).href,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      provided: {},
      provide: function (key, service) { if (key === 'sessionAdmin') provided = service },
      effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
      // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
      on: () => () => {},
      typert: { register: () => () => {} },
      sessionPersistence: {
        list: async () => [{ header: { id: 'cap', createdAt: 1 }, revision: 'r' }],
        stat: async () => ({ header: { id: 'cap', createdAt: 1 }, revision: 'r' }),
        open: async () => ({ read: async (_from, limit) => events.slice(0, limit), close: async () => {} }),
      },
    }, { sessionExportEventCap: 3 })
    return provided
  }
  const atCap = await mountWith(mkEvents(3))
  assert.ok(atCap !== null, 'sessionAdmin mounted (at-cap scenario)')
  const exactExport = await atCap.exportSession('cap')
  assert.equal(exactExport.truncated, false, 'exactly cap events reads as COMPLETE')
  assert.ok(!exactExport.markdown.includes('内容已截断'), 'no truncation banner on a complete log')
  const overCap = await mountWith(mkEvents(4))
  const cutExport = await overCap.exportSession('cap')
  assert.equal(cutExport.truncated, true, 'cap+1 events reads as truncated')
  assert.ok(cutExport.markdown.includes('内容已截断'), 'the banner stamps a real cut')
  const health = await overCap.healthReport('cap')
  assert.ok(health.summary.includes('已截断'), 'the health summary carries the same flag')
}


/* ------------ mistyped config budgets fail loud at mount ------------
 * Deployment-varying knobs are validated Config fields: a wrong type must
 * reject the mount (dsh rule: misconfiguration fails loud), never silently
 * degrade the budget it tunes.
 */
{
  let threw = null
  try {
    // apply(ctx, config) — the config row is the SECOND argument.
    await apply({ baseUrl: pathToFileURL(join(here, '..')).href }, { gitTimeoutMs: 'soon' })
  } catch (error) {
    threw = error
  }
  assert.ok(threw !== null && /config\.gitTimeoutMs/.test(threw.message), 'mistyped config budget fails loud at mount: ' + threw)
}

/* ------------ the Config schema is what the Loader resolves ------------
 * dsh resolves a plugin config through `Config['~standard'].validate`
 * (vendor/cordis resolveConfig, Standard Schema v1) before apply mounts:
 * an absent row must yield the defaults, a mistyped one issues a message the
 * Loader turns into a ValidationError. Every DOCUMENTED key — the 14 tunables
 * and the 11 passthrough overrides — is validated; keys outside the
 * documented set ride through untouched and are reported once by
 * warnUnknownConfigKeys.
 */
{
  const resolved = Config['~standard'].validate(undefined)
  assert.ok(Array.isArray(resolved.issues) === false, 'absent config resolves without issues')
  assert.equal(resolved.value.pnpmTimeoutMs, 300_000, 'schema default matches the mount fallback (pnpmTimeoutMs)')
  assert.equal(resolved.value.sessionExportEventCap, 200_000, 'schema default matches the mount fallback (sessionExportEventCap)')
  assert.equal(resolved.value.usageSnapshotIntervalMs, 3_600_000, 'schema default matches the mount fallback (usageSnapshotIntervalMs)')
  assert.equal(resolvePluginConfig({ usageSnapshotIntervalMs: 0 }).usageSnapshotIntervalMs, 0, 'zero is a legal sweep interval (it disables the sweep)')
  const negativeSweep = Config['~standard'].validate({ usageSnapshotIntervalMs: -1 })
  assert.ok(
    Array.isArray(negativeSweep.issues) && /config\.usageSnapshotIntervalMs must be a non-negative/.test(negativeSweep.issues[0].message),
    'a negative sweep interval reports an issue: ' + JSON.stringify(negativeSweep),
  )
  const bad = Config['~standard'].validate({ sessionSearchLimit: 1.5 })
  assert.ok(Array.isArray(bad.issues) && /config\.sessionSearchLimit must be an integer/.test(bad.issues[0].message), 'mistyped knob reports an issue: ' + JSON.stringify(bad))
  const notMapping = Config['~standard'].validate('soon')
  assert.ok(Array.isArray(notMapping.issues) && /config must be a mapping/.test(notMapping.issues[0].message), 'non-mapping config reports an issue: ' + JSON.stringify(notMapping))
  // usageLedgerCap 的下限与 usage-ledger 的 resolver 同一区间：50 曾通过挂载
  // 校验却被 resolveLedgerCap 的 [100, MAX] 窗口静默换成默认 2000。
  assert.throws(
    () => resolvePluginConfig({ usageLedgerCap: 50 }),
    /usageLedgerCap must be between 100 and 100000/,
    'a below-floor ledger cap fails the mount instead of silently falling back',
  )
  assert.equal(resolvePluginConfig({ usageLedgerCap: 100 }).usageLedgerCap, 100, 'the floor itself is accepted')

  // The exported key lists are the contract the unknown-key report rides: the
  // resolved object must expose exactly the validated tunables, so a knob added
  // to the resolver without joining VALIDATED_CONFIG_KEYS (or the reverse) fails
  // here instead of reading as unknown at mount.
  assert.deepEqual(
    Object.keys(resolvePluginConfig(undefined)).sort(),
    [...VALIDATED_CONFIG_KEYS].sort(),
    'VALIDATED_CONFIG_KEYS matches the keys resolvePluginConfig actually fills in',
  )
  assert.equal(PASSTHROUGH_CONFIG_KEYS.length, 14, 'the documented passthrough list stays at 14 keys (auditLogPath in F3; webhookAllowRemote/webhookRateLimit in F4)')

  // The workspaceAdmin mount switch: absent stays 'legacy' (unchanged history),
  // 'off' is accepted, anything else fails the mount.
  assert.equal(resolvePluginConfig(undefined).workspaceAdmin, 'legacy', 'an absent workspaceAdmin switch defaults to legacy (history unchanged)')
  assert.equal(resolvePluginConfig({ workspaceAdmin: 'off' }).workspaceAdmin, 'off', 'the off value resolves through untouched')
  assert.throws(() => resolvePluginConfig({ workspaceAdmin: 'hidden' }), /config\.workspaceAdmin must be one of/, 'a mistyped workspaceAdmin switch fails the mount')

  // 'off' at MOUNT time: the service is not provided, the plugin mounts
  // anyway, and the descriptors stay on the wire (compat callers still see the
  // surface; calls fail at the gateway). Own collectors: the shared
  // typertRegistrations table admits exactly one registration per process.
  {
    let offRegistration = null
    const offCtx = {
      ...fakeCtx,
      // The spread carries fakeCtx's OWN `provided` bag (the legacy mount's
      // service map, workspaceAdmin included) — drop it, or the assertion
      // below reads the legacy mount's service, not this mount's decision.
      provided: undefined,
      provide: (key, service) => { offCtx.provided ??= {}; offCtx.provided[key] = service },
      typert: { register: (descriptor) => { offRegistration = descriptor; return () => {} } },
    }
    apply(offCtx, { workspaceAdmin: 'off' })
    assert.equal(offCtx.provided?.workspaceAdmin, undefined, "workspaceAdmin: 'off' mounts no workspaceAdmin service")
    assert.ok(offCtx.provided?.pluginAdmin && offCtx.provided?.sessionAdmin, "workspaceAdmin: 'off' keeps the rest of the plugin mounted")
    const wired = (offRegistration?.invocations ?? []).filter((i) => i.namespace === 'workspaceAdmin').length
    assert.ok(wired > 0, "workspaceAdmin: 'off' keeps the descriptors on the wire (compat surface intact)")
  }

  // Documented passthrough overrides keep their raw identity when valid...
  assert.equal(resolvePluginConfig({ commandsDir: 'x' }).commandsDir, 'x', 'a documented passthrough override keeps its raw value')
  assert.deepEqual(
    (({ projectCommands, projectHooksTrust, webhookHistoryCap }) => ({ projectCommands, projectHooksTrust, webhookHistoryCap }))(resolvePluginConfig({ projectCommands: false, projectHooksTrust: 'allow-all', webhookHistoryCap: 10 })),
    { projectCommands: false, projectHooksTrust: 'allow-all', webhookHistoryCap: 10 },
    'passthrough booleans, enums and caps survive resolution untouched',
  )
  // ...and mistyped ones fail the mount instead of silently doing nothing.
  for (const [label, row, pattern] of [
    ['commandsDir type', { commandsDir: 5 }, /config\.commandsDir must be a non-empty string/],
    ['hooksPath empty', { hooksPath: '' }, /config\.hooksPath must be a non-empty string/],
    ['projectCommands type', { projectCommands: 'yes' }, /config\.projectCommands must be a boolean/],
    ['projectHooksTrust domain', { projectHooksTrust: 'maybe' }, /config\.projectHooksTrust must be one of/],
    ['webhookHistoryCap type', { webhookHistoryCap: 'many' }, /config\.webhookHistoryCap must be a positive finite number/],
    ['webhookHistoryCap range', { webhookHistoryCap: 10_001 }, /config\.webhookHistoryCap must be between 1 and 10000/],
  ]) {
    const outcome = Config['~standard'].validate(row)
    assert.ok(
      Array.isArray(outcome.issues) && pattern.test(outcome.issues[0].message),
      label + ' reports an issue: ' + JSON.stringify(outcome),
    )
  }

  // Unknown keys are reported (once) but never fatal: the same row also carries
  // keys other readers own, and a typo must be visible without blocking a mount.
  const warned = []
  const unknown = warnUnknownConfigKeys({ commandsDir: 'x', pnpmTimoutMs: 1, sessionSearchLimmit: 2 }, { warn: (message) => warned.push(message) })
  assert.deepEqual(unknown, ['pnpmTimoutMs', 'sessionSearchLimmit'], 'unknown keys are returned sorted')
  assert.equal(warned.length, 1, 'unknown keys warn exactly once per call')
  assert.ok(/unknown config key\(s\) ignored: pnpmTimoutMs, sessionSearchLimmit/.test(warned[0]), 'the warn names the keys: ' + warned[0])
  warnUnknownConfigKeys({ pnpmTimoutMs: 1 }, { warn: (message) => warned.push(message) })
  assert.equal(warned.length, 1, 'a key is reported only once per process (an HMR re-apply stays quiet)')
  assert.deepEqual(warnUnknownConfigKeys(undefined, { warn: () => { throw new Error('must not warn') } }), [], 'an absent row reports nothing')
}

/* ------------ read() shape drift stays visible ------------
 * The current core wraps reads as { eventState, events }; an unrecognized
 * shape must surface as the row's summaryError, never fold into a healthy
 * empty session.
 */
{
  const driftHeader = { id: 'session-drift', cwd: 'E:/nowhere', createdAt: 1 }
  const shapeDriftCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
    on: () => () => {},
    typert: { register: () => () => {} },
    workspaceRegistry: {
      list: () => [],
      archivedSessionIds: [],
      unarchiveSession: async () => {},
    },
    sessionPersistence: {
      list: async () => [{ header: driftHeader, revision: 'rev-1' }],
      stat: async () => ({ header: driftHeader, revision: 'rev-1', sizeBytes: null }),
      open: async () => ({ read: async () => ({ nope: true }), close: async () => {} }),
    },
  }
  apply(shapeDriftCtx)
  const drifted = await shapeDriftCtx.provided.sessionAdmin.list()
  assert.match(drifted.sessions[0].summaryError, /unrecognized shape/, 'read shape drift surfaces as a per-session error row')
}


/* ------------ list() reuses the summary cache across calls ------------
 * With a stable revision the second list() must not re-read events; the
 * open-handle counter stays at the first-call count.
 */
let readCalls = 0
const cacheHeader = { id: 'session-cached', cwd: 'E:/nowhere', createdAt: 1 }
const cacheCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: cacheHeader, revision: 'rev-1' }],
    stat: async () => ({ header: cacheHeader, revision: 'rev-1', sizeBytes: null }),
    open: async () => ({
      read: async () => {
        readCalls++
        // Current core shape: SessionHandleReadResult ({ eventState, events }).
        // The bare-array shape older builds returned must keep working too —
        // covered by the array stubs throughout this file.
        return { eventState: 'shared-frozen', events: [{ type: 'session/title', data: { title: '缓存标题' } }] }
      },
      close: async () => {},
    }),
  },
}
apply(cacheCtx)
const first = await cacheCtx.provided.sessionAdmin.list()
const second = await cacheCtx.provided.sessionAdmin.list()
assert.equal(readCalls, 1, 'second list() reuses the cached summary (revision unchanged)')
assert.equal(first.sessions[0].title, '缓存标题', 'first list derives the title from events')
assert.equal(second.sessions[0].title, '缓存标题', 'second list serves the cached title')
// deleteSession must evict the cache entry: the next list() re-reads the
// (mock) events instead of serving a summary for a session that no longer
// exists — and the cache never accumulates dead sessions.
await cacheCtx.provided.sessionAdmin.deleteSession('session-cached')
const third = await cacheCtx.provided.sessionAdmin.list()
// The pre-delete snapshot adds its OWN read (readCalls 2): it no longer serves
// the cached prefix fold — it is the log's LAST reader, so it folds the WHOLE
// log through its own paged read before the rm (a truncated fold there would
// be the ledger's permanent final value). The list() after the delete re-reads
// (readCalls 3) because the delete evicted the cache entry.
assert.equal(readCalls, 3, 'deleteSession folds the whole log itself and evicts the cached summary (next list re-reads)')

/* ---------- list() keeps per-session summary read failures visible ----------
 * A broken event log must not masquerade as an empty, healthy session; failed
 * reads also bypass the revision cache so a later refresh can recover.
 */
let failedOpenCalls = 0
const summaryFailureCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [], archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: { id: 'session-unreadable', cwd: 'E:/nowhere', createdAt: 1 }, revision: 'rev-broken' }],
    stat: async () => undefined,
    open: async () => { failedOpenCalls++; throw new Error('event log unreadable') },
  },
}
apply(summaryFailureCtx)
const failedFirst = await summaryFailureCtx.provided.sessionAdmin.list()
const failedSecond = await summaryFailureCtx.provided.sessionAdmin.list()
assert.equal(failedFirst.sessions[0].summaryError, 'event log unreadable', 'list exposes the per-session summary error')
assert.equal(failedOpenCalls, 2, 'summary failures are retried instead of cached by revision')
assert.equal(failedSecond.sessions[0].summaryError, 'event log unreadable', 'retry failure remains visible')

/* -------- deleteSession re-checks that a session did not become live --------
 * The initial check happens before awaiting persistence.stat(). If the session
 * opens during that await, the final guard (right before the rm) must preserve
 * its log directory.
 */
const becomingLiveHeader = { id: 'session-became-live', cwd: 'E:/nowhere', createdAt: 1 }
const becomingLiveDir = sessionLogDirFor(becomingLiveHeader)
rmSync(becomingLiveDir, { recursive: true, force: true })
mkdirSync(becomingLiveDir, { recursive: true })
writeFileSync(join(becomingLiveDir, 'session.jsonl.zstd'), '{}\n')
const liveAfterStat = new Map()
const becomingLiveCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return (name === 'sessions' ? { get: (id) => liveAfterStat.get(id) } : undefined) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [], archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [],
    stat: async () => {
      liveAfterStat.set('session-became-live', { id: 'session-became-live' })
      return { header: becomingLiveHeader, revision: 'r', sizeBytes: 3 }
    },
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(becomingLiveCtx)
await assert.rejects(
  () => becomingLiveCtx.provided.sessionAdmin.deleteSession('session-became-live'),
  /became live/,
  'deletion refuses a session that becomes live after the initial check',
)
assert.ok(existsSync(becomingLiveDir), 'live session log directory remains intact')
rmSync(becomingLiveDir, { recursive: true, force: true })

/* -------- liveness is decided by BOTH registries, not just `sessions` --------
 * dsh's own drain wait consults `agents` AND `sessions`
 * (agent-loop: `agents.get(id) === undefined && sessions.get(id) === undefined`).
 * Checking `sessions` alone is not a liveness test: `resume()` takes the write
 * lease and the in-directory `session.lock` BEFORE `setupAndPublish` inserts
 * into the session store, so a session can hold a live writer while
 * `sessions.get(id)` is still undefined. Deleting in that window destroys a
 * live writer's log (and its lease file, forfeiting POSIX exclusion).
 */
const agentsOnlyHeader = { id: 'session-agents-only', cwd: 'E:/nowhere', createdAt: 1 }
const agentsOnlyDir = sessionLogDirFor(agentsOnlyHeader)
rmSync(agentsOnlyDir, { recursive: true, force: true })
mkdirSync(agentsOnlyDir, { recursive: true })
writeFileSync(join(agentsOnlyDir, 'session.jsonl.zstd'), '{}\n')
const agentsOnlyCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The session is live in `agents` ONLY — the exact window this guards.
  get: function (name) { return (name === 'agents'
    ? { get: (id) => (id === 'session-agents-only' ? { session: { id } } : undefined) }
    : name === 'sessions' ? { get: () => undefined } : undefined) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
  sessionPersistence: {
    list: async () => [],
    stat: async () => ({ header: agentsOnlyHeader, revision: 'r', sizeBytes: 3 }),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(agentsOnlyCtx)
await assert.rejects(
  () => agentsOnlyCtx.provided.sessionAdmin.deleteSession('session-agents-only'),
  /is live — close it before deleting/,
  'a session live only in the agents registry is refused (both registries consulted)',
)
assert.ok(existsSync(agentsOnlyDir), 'the agents-live session log directory remains intact')
rmSync(agentsOnlyDir, { recursive: true, force: true })

/* -------- deleteSession is idempotent, and serializes against itself --------
 * A double-clicked row (or a panel retry) issues two deletes for one id. Both
 * must settle — the second observes the desired end state (no directory), NOT
 * the layout-drift failure that the same reading produces for a session whose
 * bytes live somewhere the derived path never named.
 */
const idempotentHeader = { id: 'session-idempotent', cwd: 'E:/nowhere', createdAt: 1 }
const idempotentDir = sessionLogDirFor(idempotentHeader)
rmSync(idempotentDir, { recursive: true, force: true })
mkdirSync(idempotentDir, { recursive: true })
writeFileSync(join(idempotentDir, 'session.jsonl.zstd'), '{}\n')
const idempotentCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return (name === 'sessions' ? { get: () => undefined } : undefined) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
  sessionPersistence: {
    list: async () => [],
    stat: async () => ({ header: idempotentHeader, revision: 'r', sizeBytes: 3 }),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(idempotentCtx)
const idempotentAdmin = idempotentCtx.provided.sessionAdmin
const concurrentDeletes = await Promise.allSettled([
  idempotentAdmin.deleteSession('session-idempotent'),
  idempotentAdmin.deleteSession('session-idempotent'),
])
assert.deepEqual(
  concurrentDeletes.map((r) => r.status),
  ['fulfilled', 'fulfilled'],
  'two concurrent deletes of one id both settle (serialized, idempotent)',
)
assert.ok(!existsSync(idempotentDir), 'the log directory is removed exactly once and stays gone')
const repeatDelete = await idempotentAdmin.deleteSession('session-idempotent')
assert.deepEqual(repeatDelete, { deleted: 'session-idempotent', degraded: null }, 'a later repeat delete still reports success (degraded null = normally guarded)')
// The layout-drift case must STILL fail loud — idempotence must not swallow it.
const driftHeader = { id: 'session-drift-bytes', cwd: 'E:/nowhere', createdAt: 1 }
const driftCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return (name === 'sessions' ? { get: () => undefined } : undefined) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
  sessionPersistence: {
    list: async () => [],
    stat: async () => ({ header: driftHeader, revision: 'r', sizeBytes: 4096 }),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
rmSync(sessionLogDirFor(driftHeader), { recursive: true, force: true })
apply(driftCtx)
await assert.rejects(
  () => driftCtx.provided.sessionAdmin.deleteSession('session-drift-bytes'),
  /durable bytes but no log directory exists at the standard layout/,
  'a never-materialized session still fails loud (idempotence does not mask layout drift)',
)

/* ------------------- mcpAdmin manages cordis.patch.yml -------------------
 * list/upsert/remove must round-trip real YAML entries against a temp
 * profile: upsert adds a stdio + http entry, list reads them back, remove
 * deletes one, and the final file stays valid YAML.
 */
const mcpProfile = join(here, '../.host-check-tmp/mcp-profile')
mkdirSync(mcpProfile, { recursive: true })
writeFileSync(join(mcpProfile, 'package.json'), JSON.stringify({ name: 'mcp-test-profile', dependencies: { '@deepseek-ai/dsh-mcp-client': '0.1.1-rc.2' } }))
writeFileSync(join(mcpProfile, 'cordis.patch.yml'), '[]\n')
// Live dsh-mcp-client fiber stand-in: update() records every hot-apply so
// the upsert path can be asserted to restart the server in place.
const mcpFiberUpdates = []
const mcpLiveFiber = {
  entry: { options: { config: { transport: 'stdio', serverName: 'github', command: 'npx' } } },
  update: async (config, noSave) => { mcpFiberUpdates.push({ config, noSave }) },
}
const mcpCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(mcpProfile).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  registry: {
    entries: function* () {
      yield ['dsh-mcp-client', { name: '@deepseek-ai/dsh-mcp-client', fibers: [mcpLiveFiber] }]
    },
  },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [],
    stat: async () => undefined,
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(mcpCtx)
const mcp = mcpCtx.provided.mcpAdmin
assert.ok(mcp, 'mcpAdmin service provided')
assert.equal((await mcp.list()).entries.length, 0, 'fresh profile has no MCP entries')
const created = await mcp.upsert({
  id: 'mcp-github',
  config: {
    transport: 'stdio', serverName: 'github', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: 'tok' },
    cwd: 'E:/Demo', toolCallTimeoutMs: 45_000, failOnStartupError: true,
    reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 },
  },
})
assert.equal(created.hotApplied, false, 'a NEW entry cannot hot-apply (mounting is the loader boot job)')
assert.ok(/新增/.test(created.hotReason ?? ''), 'create-mode hotReason names the restart requirement')
await mcp.upsert({
  id: 'mcp-web',
  config: { transport: 'streamable-http', serverName: 'web', url: 'http://localhost:3000/mcp' },
})
const afterUpsert = (await mcp.list()).entries
assert.equal(afterUpsert.length, 2, 'two MCP entries after upserts')
assert.equal(afterUpsert[0].id, 'mcp-github', 'first entry id preserved')
assert.equal(afterUpsert[0].serverName, 'github', 'serverName preserved')
assert.deepEqual(afterUpsert[0].config, {
  transport: 'stdio', serverName: 'github', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'],
  // SECRET FENCE: env/header VALUES never cross the RPC boundary (an MCP entry's
  // env is where a third-party API key lives) — list() returns the key set with
  // empty values, exactly like the webhook rule's secret field.
  // No `raw` YAML either: it carried the same values.
  env: { GITHUB_TOKEN: '' },
  cwd: 'E:/Demo', toolCallTimeoutMs: 45_000, failOnStartupError: true,
  reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 },
}, 'list returns complete editable stdio config with masked secret values')
assert.ok(!JSON.stringify(afterUpsert).includes('tok'), 'the stored env value is nowhere in the list payload')
assert.ok(!('raw' in afterUpsert[0]), 'the raw YAML block (same secrets, as text) is not shipped either')
assert.equal(afterUpsert[1].serverName, 'web', 'http serverName preserved')
// …and the write half of that contract: an EMPTY incoming value inherits the
// stored one (the panel can only ever send back what it received), while a key
// omitted from the map is removed.
const inherited = await mcp.upsert({
  id: 'mcp-github',
  config: { transport: 'stdio', serverName: 'github', command: 'npx', env: { GITHUB_TOKEN: '', EXTRA: 'added' } },
})
assert.equal(inherited.hotApplied, true, 'the inherit write hot-applies like any other update')
assert.deepEqual(
  mcpFiberUpdates.at(-1).config.env,
  { GITHUB_TOKEN: 'tok', EXTRA: 'added' },
  'the merged env (stored value + new key) is what reaches the live fiber',
)
assert.ok(
  /GITHUB_TOKEN:\s*"?tok"?/.test(readFileSync(join(mcpProfile, 'cordis.patch.yml'), 'utf8')),
  'the stored secret survives the round-trip on disk',
)
const maskedAgain = (await mcp.list()).entries.find(e => e.id === 'mcp-github')
assert.deepEqual(maskedAgain.config.env, { GITHUB_TOKEN: '', EXTRA: '' }, 'both keys go back out masked')
await mcp.upsert({
  id: 'mcp-github',
  config: { transport: 'stdio', serverName: 'github', command: 'npx', env: {} },
})
assert.ok(
  !readFileSync(join(mcpProfile, 'cordis.patch.yml'), 'utf8').includes('GITHUB_TOKEN'),
  'omitting the key removes it (that is how the editor deletes a line)',
)
// Restore the entry the later assertions expect, and reset the hot-apply ledger
// so the "exactly one fiber.update" assertion below measures only its own upsert.
await mcp.upsert({
  id: 'mcp-github',
  config: {
    transport: 'stdio', serverName: 'github', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'],
    env: { GITHUB_TOKEN: 'tok' }, cwd: 'E:/Demo', toolCallTimeoutMs: 45_000, failOnStartupError: true,
    reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 },
  },
})
mcpFiberUpdates.length = 0
// Update in place — and the live fiber must be hot-restarted with the new
// config (matched by the PREVIOUS serverName, so renames still find it).
const updated = await mcp.upsert({
  id: 'mcp-github',
  config: { transport: 'stdio', serverName: 'github2', command: 'npx', args: ['-y', 'other'] },
})
const afterUpdate = (await mcp.list()).entries
assert.equal(afterUpdate.length, 2, 'upsert replaces in place')
assert.equal(afterUpdate.find(e => e.id === 'mcp-github').serverName, 'github2', 'updated serverName applied')
assert.equal(updated.hotApplied, true, 'updating an entry hot-applies to the live fiber')
assert.equal(mcpFiberUpdates.length, 1, 'exactly one fiber.update issued')
assert.equal(mcpFiberUpdates[0].config.serverName, 'github2', 'fiber restarted with the NEW config')
assert.equal(mcpFiberUpdates[0].noSave, true, 'fiber.update runs noSave (the plugin owns the patch file)')
// Remove one.
await mcp.remove('mcp-web')
const afterRemove = (await mcp.list()).entries
assert.equal(afterRemove.length, 1, 'remove deletes one entry')
assert.equal(afterRemove[0].id, 'mcp-github', 'remaining entry is the right one')
// Concurrent upserts must both persist: patch-file mutations ride the same
// serialized operation queue as pluginAdmin, so two queued writes can never
// interleave a read-modify-write even if an await lands in the body later.
await Promise.all([
  mcp.upsert({ id: 'mcp-race-a', config: { transport: 'stdio', serverName: 'race-a', command: 'npx' } }),
  mcp.upsert({ id: 'mcp-race-b', config: { transport: 'stdio', serverName: 'race-b', command: 'npx' } }),
])
const racedEntries = (await mcp.list()).entries
assert.equal(racedEntries.filter(e => e.id === 'mcp-race-a' || e.id === 'mcp-race-b').length, 2,
  'concurrent upserts both persist through the operation queue')
// Reject malformed input.
await assert.rejects(() => mcp.upsert({ id: 'bad id!', config: { transport: 'stdio', serverName: 'x', command: 'y' } }), /entry id must match/, 'invalid id rejected')
await assert.rejects(() => mcp.upsert({ id: 'ok', config: { transport: 'http', serverName: 'x' } }), /transport must be/, 'invalid transport rejected')
await assert.rejects(() => mcp.upsert({ id: 'ok', config: { transport: 'stdio', serverName: 'x' } }), /require a command/, 'stdio without command rejected')
await assert.rejects(() => mcp.upsert({ id: 'mcp-duplicate', config: { transport: 'stdio', serverName: 'github2', command: 'npx' } }), /already used/, 'duplicate serverName rejected')
// Nested-config validation at the write boundary: any of these would
// otherwise be serialized into cordis.patch.yml verbatim and only fail
// dsh's load-time schema at the next profile boot.
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-args', config: { transport: 'stdio', serverName: 'badargs', command: 'npx', args: '-y flag' } }),
  /args must be an array of strings/, 'string args rejected (would char-split into the YAML list)',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-envkey', config: { transport: 'stdio', serverName: 'badenvkey', command: 'npx', env: { 'MY VAR': 'x' } } }),
  /env key 'MY VAR' is not a valid name/, 'env key with a space rejected (unquoted YAML key)',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-envval', config: { transport: 'stdio', serverName: 'badenvval', command: 'npx', env: { TOKEN: 42 } } }),
  /env\['TOKEN'\] must be a string/, 'non-string env value rejected (z.dict(String))',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-timeout', config: { transport: 'stdio', serverName: 'badtimeout', command: 'npx', toolCallTimeoutMs: NaN } }),
  /toolCallTimeoutMs must be a positive finite number/, 'NaN toolCallTimeoutMs rejected (would emit invalid YAML)',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-unknown', config: { transport: 'stdio', serverName: 'badunknown', command: 'npx', transportx: 1 } }),
  /unknown fields for stdio/, 'unknown config field rejected',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-recon', config: { transport: 'stdio', serverName: 'badrecon', command: 'npx', reconnect: { initialDelayMs: 5000, maxDelayMs: 100 } } }),
  /initialDelayMs must be less than or equal to/, 'reconnect delay inversion rejected (resolveReconnectPolicy parity)',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-reconkey', config: { transport: 'stdio', serverName: 'badreconkey', command: 'npx', reconnect: { backoff: true } } }),
  /reconnect carries unknown fields/, 'unknown reconnect field rejected',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-header', config: { transport: 'streamable-http', serverName: 'badheader', url: 'http://x/mcp', headers: { 'bad header': 'v' } } }),
  /headers key 'bad header' is not a valid name/, 'header key with a space rejected',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-args-http', config: { transport: 'streamable-http', serverName: 'badargshttp', url: 'http://x/mcp', args: ['x'] } }),
  /unknown fields for streamable-http/, 'stdio-only field rejected on http transport',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-cmdquote', config: { transport: 'stdio', serverName: 'badcmdquote', command: 'a" & calc', args: ['-y'] } }),
  /command must not contain double quotes when args is non-empty/, 'quote in command with non-empty args rejected (cmd.exe has no \\" escape)',
)
// An inline command line keeps its quotes: they belong to the user's own
// parsing (splitCommandLine) and must not trip the args-path gate.
await mcp.upsert({ id: 'mcp-inline-quoted', config: { transport: 'stdio', serverName: 'inline-quoted', command: '"my tool" --flag' } })
assert.ok(
  (await mcp.list()).entries.some(e => e.id === 'mcp-inline-quoted'),
  'inline command with quotes (no args) still accepted',
)
await mcp.remove('mcp-inline-quoted')
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-maxattempts0', config: { transport: 'stdio', serverName: 'badmaxattempts0', command: 'npx', reconnect: { maxAttempts: 0 } } }),
  /maxAttempts must be a positive integer/, 'maxAttempts: 0 rejected (dsh schema min is 1, would only fail at boot)',
)
await assert.rejects(
  () => mcp.upsert({ id: 'mcp-bad-maxbytes0', config: { transport: 'stdio', serverName: 'badmaxbytes0', command: 'npx', maxInstructionBytes: 0 } }),
  /maxInstructionBytes must be a positive integer/, 'maxInstructionBytes: 0 rejected (dsh schema min is 1)',
)
// …and the positive side: maxAttempts: 1 passes the tightened bound, and the
// host-recognized maxInstructionBytes survives the list → edit → re-save
// round-trip instead of being stripped as an unknown field.
await mcp.upsert({
  id: 'mcp-maxbytes',
  config: { transport: 'stdio', serverName: 'maxbytes', command: 'npx', maxInstructionBytes: 4096, reconnect: { maxAttempts: 1 } },
})
assert.equal(
  (await mcp.list()).entries.find(e => e.id === 'mcp-maxbytes')?.config.maxInstructionBytes, 4096,
  'maxInstructionBytes round-trips through list',
)
await mcp.upsert({
  id: 'mcp-maxbytes',
  config: { transport: 'stdio', serverName: 'maxbytes', command: 'npx', maxInstructionBytes: 4096, reconnect: { maxAttempts: 1 } },
})
assert.ok(
  /maxInstructionBytes: 4096/.test(readFileSync(join(mcpProfile, 'cordis.patch.yml'), 'utf8')),
  're-saving an entry keeps maxInstructionBytes in the patch file',
)
await mcp.remove('mcp-maxbytes')
// The final patch file stays a valid YAML list.
const patchText = readFileSync(join(mcpProfile, 'cordis.patch.yml'), 'utf8')
assert.ok(patchText.includes('mcp-github'), 'patch file retains the entry id')
assert.ok(patchText.includes('github2'), 'patch file carries the updated serverName')
assert.ok(patchText.includes('@deepseek-ai/dsh-mcp-client'), 'patch file names the MCP client plugin')
// Every authored row must ride the loader-compliant `- insert:` wrapper —
// a bare `- id:` row is an id-targeted override the loader DROPS when no
// base entry carries that id (the shipped bug: MCP/bridge rows never
// composed, and the panel kept asking for a restart that could not help).
assert.ok(!/^- id: mcp-/m.test(patchText), 'no bare legacy MCP rows authored')
assert.ok((patchText.match(/^- insert:/gm) ?? []).length >= 2, 'entries wrapped in insert blocks')

/* ------------------- mcpAdmin.callTool (playground invoke) ----------------
 * The panel's ▶ 执行工具 rides mcpAdmin/callTool. When the service method was
 * missing the typert gateway rejected the gesture with "active Service
 * 'mcpAdmin' has no callable method 'callTool'". Exercise it end-to-end
 * against a local stdio MCP echo server.
 */
await assert.rejects(() => mcp.callTool('', 't'), /requires an entry id/, 'callTool without id rejected')
await assert.rejects(() => mcp.callTool('mcp-github', ''), /requires a tool name/, 'callTool without tool rejected')
await assert.rejects(() => mcp.callTool('mcp-nope', 't'), /not found/, 'callTool unknown entry rejected')
await assert.rejects(() => mcp.callTool('mcp-github', 't', ['bad']), /must be a JSON object/, 'callTool non-object args rejected')
const echoServerPath = join(here, '../.host-check-tmp/mcp-echo-server.mjs')
writeFileSync(echoServerPath, `// Minimal newline-delimited JSON-RPC MCP stdio server for the callTool check.
import { createInterface } from 'node:readline'
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.id === undefined) return // notification (e.g. notifications/initialized)
  if (msg.method === 'initialize') {
    write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'echo', version: '0.0.1' } } })
  } else if (msg.method === 'tools/list') {
    write({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'echo back the arguments', inputSchema: { type: 'object' } }] } })
  } else if (msg.method === 'tools/call') {
    write({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + JSON.stringify(msg.params?.arguments ?? {}) }] } })
  } else {
    write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found: ' + msg.method } })
  }
})
`)
await mcp.upsert({ id: 'mcp-echo', config: { transport: 'stdio', serverName: 'echo', command: process.execPath, args: [echoServerPath] } })
const echoCall = await mcp.callTool('mcp-echo', 'echo', { msg: 'ping' })
assert.equal(echoCall.ok, true, 'echo tools/call succeeds: ' + (echoCall.ok ? '' : String(echoCall.error)))
assert.equal(echoCall.toolCall.isError, false, 'echo result is not flagged as an error')
assert.equal(echoCall.toolCall.text, 'echo:{"msg":"ping"}', 'echo result carries the call arguments')
const unknownToolCall = await mcp.callTool('mcp-echo', 'nope', {})
assert.equal(unknownToolCall.ok, false, 'unknown tool surfaces as ok:false')
assert.match(unknownToolCall.error, /not offered/, 'unknown tool error names the offering')

// A legacy bare row (authored by panel versions before the insert fix) is
// still listed, flagged legacy, and upgraded to the insert shape on save.
const legacyProfile = join(here, '../.host-check-tmp/mcp-legacy')
mkdirSync(legacyProfile, { recursive: true })
writeFileSync(join(legacyProfile, 'package.json'), JSON.stringify({ name: 'mcp-legacy-profile', dependencies: { '@deepseek-ai/dsh-mcp-client': '0.1.1-rc.2' } }))
writeFileSync(join(legacyProfile, 'cordis.patch.yml'), `- id: mcp-old
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    transport: stdio
    serverName: fetcher
    command: npx
`)
const legacyCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(legacyProfile).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: { list: async () => [], stat: async () => undefined, open: async () => ({ read: async () => [], close: async () => {} }) },
}
apply(legacyCtx)
const legacySvc = legacyCtx.provided.mcpAdmin
const legacyList = (await legacySvc.list()).entries
assert.equal(legacyList.length, 1, 'legacy bare row still listed')
assert.equal(legacyList[0].legacy, true, 'legacy row flagged')
assert.equal(legacyList[0].config.command, 'npx', 'legacy config parsed')
await legacySvc.upsert({ id: 'mcp-old', config: { transport: 'stdio', serverName: 'fetcher', command: 'npx', args: ['-y', 'fetcher-mcp'] } })
const legacyPatch = readFileSync(join(legacyProfile, 'cordis.patch.yml'), 'utf8')
assert.ok(!/^- id: mcp-old/m.test(legacyPatch), 'bare legacy row upgraded away')
assert.ok(legacyPatch.includes('- insert:'), 'upgraded to insert wrapper')
const upgraded = (await legacySvc.list()).entries
assert.equal(upgraded[0].legacy, false, 'upgraded row no longer flagged')
assert.deepEqual(upgraded[0].config.args, ['-y', 'fetcher-mcp'], 'upgraded config round-trips')

/* --- upsert must REPLACE the '[]' placeholder, not append below it ---
 * A fresh profile's cordis.patch.yml is '[]' — a complete YAML document. If
 * upsert appended '- id: ...' after it, the file would contain two documents
 * and dsh would fail at boot with "end of the stream or a document separator
 * is expected". The placeholder line must be replaced by the first entry.
 */
const placeholderProfile = join(here, '../.host-check-tmp/mcp-placeholder-profile')
mkdirSync(placeholderProfile, { recursive: true })
writeFileSync(join(placeholderProfile, 'package.json'), JSON.stringify({ name: 'placeholder-test', dependencies: { '@deepseek-ai/dsh-mcp-client': '0.1.1-rc.2' } }))
// Mirror the real file: a header comment block + the '[]' placeholder.
writeFileSync(join(placeholderProfile, 'cordis.patch.yml'),
  '# Your patch layer for this dsh profile\n# applied after every bundle layer\n[]\n')
const placeholderCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(placeholderProfile).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: { list: async () => [], stat: async () => undefined, open: async () => ({ read: async () => [], close: async () => {} }) },
}
apply(placeholderCtx)
await placeholderCtx.provided.mcpAdmin.upsert({
  id: 'mcp-first',
  config: { transport: 'stdio', serverName: 'first', command: 'npx' },
})
const placeholderText = readFileSync(join(placeholderProfile, 'cordis.patch.yml'), 'utf8')
assert.ok(!/\[\]/.test(placeholderText), "'[]' placeholder replaced by the first entry, not left in place")
assert.ok(placeholderText.includes('- id: "mcp-first"'), 'first entry block present')
// The result must still parse as ONE YAML list document (no trailing garbage).
// js-yaml is not a direct dep here; the exact symptom we guard against is a
// line that starts at column 0 with '- ' AFTER a line containing only '[]'
// (a complete document), which js-yaml rejects with "end of the stream or a
// document separator is expected". Assert the file has no '[]' document and
// its first non-comment line starts a list item.
const placeholderLines = placeholderText.split(/\r?\n/).map((l) => l.trim())
assert.ok(!placeholderLines.includes('[]'), 'no standalone [] document remains')
assert.ok(placeholderLines.some((l) => l.startsWith('- id:')), 'a list item block starts the document')
rmSync(placeholderProfile, { recursive: true, force: true })

/* ------------------- mcpAdmin.test: real connectivity probes -------------------
 * The probe must speak real MCP over both transports: a stdio server process
 * that answers newline-delimited JSON-RPC, and a streamable-http server that
 * answers initialize over HTTP. Success cases report serverInfo + toolCount;
 * a dead endpoint fails fast instead of hanging.
 */
import { createServer } from 'node:http'

// --- stdio fixture server: a tiny newline-delimited JSON-RPC MCP server ---
const stdioFixture = join(here, '../.host-check-tmp/mcp-stdio-server.mjs')
mkdirSync(dirname(stdioFixture), { recursive: true })
writeFileSync(stdioFixture, `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin, terminal: false })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
rl.on('line', (line) => {
  let req
  try { req = JSON.parse(line) } catch { return }
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: {
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'fixture-stdio', version: '2.3.4' },
    } })
    return
  }
  if (req.method === 'notifications/initialized') return
  if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] } })
  }
})
`)
await mcp.upsert({
  id: 'mcp-probe-stdio',
  config: { transport: 'stdio', serverName: 'probe-stdio', command: process.execPath, args: [stdioFixture] },
})
const stdioProbe = await mcp.test('mcp-probe-stdio')
assert.equal(stdioProbe.ok, true, 'stdio probe succeeds against a live server')
assert.equal(stdioProbe.transport, 'stdio', 'probe reports stdio transport')
assert.equal(stdioProbe.serverInfo?.name, 'fixture-stdio', 'stdio probe reads serverInfo.name')
assert.equal(stdioProbe.serverInfo?.version, '2.3.4', 'stdio probe reads serverInfo.version')
assert.equal(stdioProbe.toolCount, 3, 'stdio probe counts tools from tools/list')
assert.deepEqual(stdioProbe.tools, ['a', 'b', 'c'], 'stdio probe returns tool names from tools/list')
// The result must be JSON-safe (no undefined-valued fields) so it survives
// the typert gateway boundary ("business result failed boundary validation").
assert.equal(JSON.stringify(stdioProbe).includes('undefined'), false, 'probe result is JSON-safe (no undefined literals)')

// Inline command splitting: a single command string with no args must be
// split into executable + args, probe successfully, and carry a warning that
// dsh expects command/args separated. Quote the exe path (it may contain
// spaces, e.g. "C:\Program Files\...") so the split is well-defined.
const inlineFixture = join(here, '../.host-check-tmp2/mcp-stdio-server.mjs')
mkdirSync(dirname(inlineFixture), { recursive: true })
writeFileSync(inlineFixture, readFileSync(stdioFixture))
await mcp.upsert({
  id: 'mcp-probe-inline',
  config: { transport: 'stdio', serverName: 'probe-inline', command: '"' + process.execPath + '" ' + inlineFixture },
})
const inlineProbe = await mcp.test('mcp-probe-inline')
assert.equal(inlineProbe.ok, true, 'inline command split probes successfully')
assert.deepEqual(inlineProbe.tools, ['a', 'b', 'c'], 'inline command split returns tool names')
assert.ok(inlineProbe.warning, 'inline command probe carries a config warning')
rmSync(dirname(inlineFixture), { recursive: true, force: true })

// A command that does not exist must fail with a diagnosable message. On
// Windows a bare name (no extension) is wrapped in cmd.exe — the same as
// cross-spawn does for the real plugin — so the failure surfaces as a
// cmd.exe "not recognized" exit rather than a Node ENOENT; both carry the
// command name in the message.
await mcp.upsert({
  id: 'mcp-probe-missing',
  config: { transport: 'stdio', serverName: 'probe-missing', command: 'definitely-not-a-real-command-xyz' },
})
const missingProbe = await mcp.test('mcp-probe-missing')
assert.equal(missingProbe.ok, false, 'missing command probe fails')
const missingText = (missingProbe.error || '') + ' ' + (missingProbe.stderr || '')
assert.ok(/definitely-not-a-real-command-xyz/.test(missingText), 'missing command error names the command: ' + missingText)

// A command that spawns but never speaks MCP must fail fast (timeout).
const silentFixture = join(here, '../.host-check-tmp/mcp-silent-server.mjs')
writeFileSync(silentFixture, `setInterval(() => {}, 1 << 30)\n`)
await mcp.upsert({
  id: 'mcp-probe-silent',
  config: { transport: 'stdio', serverName: 'probe-silent', command: process.execPath, args: [silentFixture] },
})
const silentProbe = await mcp.test('mcp-probe-silent')
assert.equal(silentProbe.ok, false, 'silent stdio server probe fails')
assert.ok(/timed out/.test(silentProbe.error || ''), 'silent probe reports timeout: ' + silentProbe.error)

// --- streamable-http fixture server: answers initialize over HTTP ---
const httpServer = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    let message
    try { message = JSON.parse(body) } catch { res.writeHead(400); res.end(); return }
    if (message.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        jsonrpc: '2.0', id: message.id, result: {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture-http', version: '9.9.9' },
        },
      }))
      return
    }
    if (message.method === 'ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
      return
    }
    if (message.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'http-fetch' }, { name: 'http-search' }] } }))
      return
    }
    res.writeHead(404); res.end()
  })
})
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
const httpPort = httpServer.address().port
await mcp.upsert({
  id: 'mcp-probe-http',
  config: { transport: 'streamable-http', serverName: 'probe-http', url: 'http://127.0.0.1:' + httpPort + '/mcp' },
})
const httpProbe = await mcp.test('mcp-probe-http')
assert.equal(httpProbe.ok, true, 'http probe succeeds against a live server')
assert.equal(httpProbe.transport, 'streamable-http', 'probe reports http transport')
assert.equal(httpProbe.serverInfo?.name, 'fixture-http', 'http probe reads serverInfo.name')
assert.equal(httpProbe.toolCount, 2, 'http probe counts tools from tools/list')
assert.deepEqual(httpProbe.tools, ['http-fetch', 'http-search'], 'http probe returns tool names from tools/list')
assert.equal(httpProbe.pingOk, true, 'http probe ping succeeds')
assert.equal(JSON.stringify(httpProbe).includes('undefined'), false, 'http probe result is JSON-safe')

// A dead HTTP endpoint must fail fast with a clear error.
await mcp.upsert({
  id: 'mcp-probe-http-dead',
  config: { transport: 'streamable-http', serverName: 'probe-http-dead', url: 'http://127.0.0.1:1/mcp' },
})
const deadHttpProbe = await mcp.test('mcp-probe-http-dead')
assert.equal(deadHttpProbe.ok, false, 'dead http endpoint probe fails')
assert.ok(/failed|timed out|refused|ECONNREFUSED/.test(deadHttpProbe.error || ''), 'dead http probe error is diagnosable: ' + deadHttpProbe.error)

// test() rejects for an unknown entry id and for an unparsable config.
await assert.rejects(() => mcp.test('mcp-does-not-exist'), /not found/, 'test on unknown id rejected')
httpServer.close()

// Housekeeping reset after the MCP section: drop the throwaway fixtures but
// LEAVE dsh-home alone. The command-hook mount still holds an fs.watch on
// <scratch>/dsh-home/commands until the final teardown, and on Windows deleting
// a watched tree can throw EPERM or trip a libuv closing-handle assertion
// (`!(handle->flags & UV_HANDLE_CLOSING)`) — observed once as a hard crash with
// no output at all. The strict whole-root delete stays at the end, AFTER the
// disposers run, where it doubles as a watcher-leak detector.
const scratchRoot = join(here, '../.host-check-tmp')
if (existsSync(scratchRoot)) {
  for (const entry of readdirSync(scratchRoot)) {
    if (entry === 'dsh-home') continue
    // Through the link-aware helper: a leftover junction fixture from the
    // reveal gate must not abort the sweep (a shimmed fs.rm refuses it).
    removeTreeWithLinks(join(scratchRoot, entry))
  }
}

/* --------------- closeSession: dispose captured handle then delete ---------------
 * Online sessions are torn down through the captured AgentHandle (the handle
 * the wrapped ctx.agents.create/resume returned) BEFORE their artifacts are
 * removed. The test drives a fake agents service whose resume returns a fake
 * handle, asserts the wrapper captures it, and that closeSession calls
 * dispose() exactly once before the log directory is removed. A live session
 * whose handle was never captured must fail closed with a clear message.
 */
const onlineHeader = { id: 'session-online', cwd: 'E:/nowhere', createdAt: 1 }
const closeLogDir = sessionLogDirFor(onlineHeader)
rmSync(closeLogDir, { recursive: true, force: true })
mkdirSync(closeLogDir, { recursive: true })
writeFileSync(join(closeLogDir, 'session.jsonl.zstd'), '{}\n')

const liveSessions = new Map()
const disposeCalls = []
const fakeHandle = {
  agent: { id: 'session-online' },
  dispose: async () => { disposeCalls.push('session-online') },
}
const fakeAgents = {
  resume: async () => { liveSessions.set('session-online', { id: 'session-online' }); return fakeHandle },
  create: async () => { throw new Error('not used') },
}
let closeDetachCalls = []
const closeCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return (name === 'sessions'
    ? { get: (id) => liveSessions.get(id) }
    : name === 'agents'
      ? fakeAgents
      : name === 'workspaceRegistry'
        ? closeCtx.workspaceRegistry
        : undefined) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [{ id: 'w-close', sessionIds: ['session-online'], detachSession: async (id) => { closeDetachCalls.push(id) } }],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: onlineHeader, revision: 'r' }],
    stat: async (id) => (id === 'session-online' ? { header: onlineHeader, revision: 'r', sizeBytes: 3 } : undefined),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(closeCtx)
// Capture: calling resume through the wrapped service must record the handle.
const captured = await fakeAgents.resume({ resumeSessionId: 'session-online' })
assert.equal(captured, fakeHandle, 'wrapped resume returns the original handle untouched')
// closeSession on a live session disposes the handle then removes artifacts.
await closeCtx.provided.sessionAdmin.closeSession('session-online')
assert.deepEqual(disposeCalls, ['session-online'], 'closeSession disposes the captured handle exactly once')
assert.ok(!existsSync(closeLogDir), 'closeSession removes the log directory')
assert.deepEqual(closeDetachCalls, ['session-online'], 'closeSession detaches the accounting workspace')

// A live session without a captured handle fails closed (nothing deleted).
const noHandleHeader = { id: 'session-no-handle', cwd: 'E:/nowhere', createdAt: 1 }
const noHandleDir = sessionLogDirFor(noHandleHeader)
rmSync(noHandleDir, { recursive: true, force: true })
mkdirSync(noHandleDir, { recursive: true })
writeFileSync(join(noHandleDir, 'session.jsonl.zstd'), '{}\n')
const liveNoHandle = new Map([['session-no-handle', { id: 'session-no-handle' }]])
const noHandleCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) { return (name === 'sessions'
    ? { get: (id) => liveNoHandle.get(id) }
    : name === 'agents'
      ? fakeAgents
      : name === 'workspaceRegistry'
        ? noHandleCtx.workspaceRegistry
        : undefined) || this[name] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: noHandleHeader, revision: 'r' }],
    stat: async (id) => (id === 'session-no-handle' ? { header: noHandleHeader, revision: 'r', sizeBytes: 3 } : undefined),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(noHandleCtx)
await assert.rejects(
  () => noHandleCtx.provided.sessionAdmin.closeSession('session-no-handle'),
  /not captured/,
  'live session without a captured handle refuses close with a clear error',
)
assert.ok(existsSync(noHandleDir), 'no-handle failure leaves the log directory intact')

/* ---------- closeSession: the agents row going active AFTER the mount ----------
 * mountSurface runs in the typert child fiber and cordis only guarantees
 * typert there, so ctx.get('agents') can answer undefined at mount. The capture
 * used to solidify that answer into a PERMANENT stub — every later online
 * close read "restart dsh, then delete" even after agents went active. The
 * lazy capture must re-probe at each use, install the real wrapper on first
 * sight (and keep working from then on), so handles minted after the install
 * tear down through the official dispose chain. The registries here are
 * deliberately NOT recoverable (no store/detachEntered face), isolating the
 * capture as the only working path.
 */
{
  const lateHeader = { id: 'session-late-agents', cwd: 'E:/nowhere', createdAt: 1 }
  const lateDir = sessionLogDirFor(lateHeader)
  rmSync(lateDir, { recursive: true, force: true })
  mkdirSync(lateDir, { recursive: true })
  writeFileSync(join(lateDir, 'session.jsonl.zstd'), '{}\n')
  const lateLive = new Map()
  const lateDisposeCalls = []
  const lateHolder = { agents: undefined }
  const lateHandle = { agent: { id: 'session-late-agents' }, dispose: async () => { lateDisposeCalls.push('session-late-agents') } }
  const lateAgents = {
    resume: async () => { lateLive.set('session-late-agents', { id: 'session-late-agents' }); return lateHandle },
    create: async () => { throw new Error('not used') },
  }
  const lateCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    get: function (name) { return (name === 'sessions'
      ? { get: (id) => lateLive.get(id) }
      : name === 'agents'
        ? lateHolder.agents
        : undefined) || this[name] },
    on: (name, fn) => () => {},
    typert: { register: () => () => {} },
    sessionPersistence: {
      list: async () => [{ header: lateHeader, revision: 'r' }],
      stat: async (id) => (id === 'session-late-agents' ? { header: lateHeader, revision: 'r', sizeBytes: 3 } : undefined),
      open: async () => ({ read: async () => [], close: async () => {} }),
    },
  }
  apply(lateCtx)
  // Mount happened without agents; the row then goes active ("agents 后到").
  // The first close of a live session probes (nothing capturable yet, recovery
  // unavailable) and honestly refuses — but the probe must have installed the
  // real wrapper for everything after.
  lateHolder.agents = lateAgents
  await lateAgents.resume({ resumeSessionId: 'session-late-agents' })
  await assert.rejects(
    () => lateCtx.provided.sessionAdmin.closeSession('session-late-agents'),
    /not captured/,
    'a handle minted before any capture use still degrades honestly (no silent pretend-delete)',
  )
  // The wrapper is installed now: a handle minted AFTER the install is
  // captured, and its online close goes through the official dispose chain —
  // no more permanent "restart dsh" for the whole deployment.
  const mintedAfter = await lateAgents.resume({ resumeSessionId: 'session-late-agents' })
  assert.equal(mintedAfter, lateHandle, 'the late install wraps agents.resume (handles minted after it are captured)')
  await lateCtx.provided.sessionAdmin.closeSession('session-late-agents')
  assert.deepEqual(lateDisposeCalls, ['session-late-agents'], 'the online close disposes through the late-installed capture (no permanent restart-required)')
  assert.ok(!existsSync(lateDir), 'the online close still removes the artifacts')
}

/* ---------- closeSession: live session opened before the host half mounted ----------
 * The capture map only holds handles minted after this plugin mounted, but a
 * session that was already live at that moment (boot restore, plugin re-mount)
 * still has a real agent in the registry. closeSession must rebuild the
 * teardown from that agent instead of telling the operator to restart dsh —
 * otherwise two rows that share a title can never be pruned from a running app.
 * The fake host exposes the same primitives the real loop uses: the agent's
 * cancel/whenIdle/scope.dispose, and both registries' entry table + the exact
 * detach verb (detachEntered).
 */
const recoverHeader = { id: 'session-recover', cwd: 'E:/nowhere', createdAt: 1 }
const recoverDir = sessionLogDirFor(recoverHeader)
rmSync(recoverDir, { recursive: true, force: true })
mkdirSync(recoverDir, { recursive: true })
writeFileSync(join(recoverDir, 'session.jsonl.zstd'), '{}\n')
const recoverCalls = []
const recoverAgentStore = new Map()
const recoverSessionStore = new Map()
const recoverAgent = {
  id: 'session-recover',
  cancel: (cause) => { recoverCalls.push(['cancel', cause && cause.kind]) },
  whenIdle: async () => { recoverCalls.push(['whenIdle']) },
  scope: { dispose: async () => { recoverCalls.push(['scope.dispose']) } },
}
recoverAgentStore.set('session-recover', { id: 'session-recover', agent: recoverAgent, announced: true })
recoverSessionStore.set('session-recover', { id: 'session-recover', announced: true })
const recoverAgents = {
  get: (id) => (id === 'session-recover' ? recoverAgent : undefined),
  store: recoverAgentStore,
  detachEntered: (entry) => {
    recoverAgentStore.delete(entry.id)
    recoverCalls.push(['agents.detachEntered', entry.id])
  },
}
const recoverSessions = {
  get: (id) => (id === 'session-recover' ? { id } : undefined),
  store: recoverSessionStore,
  detachEntered: (entry) => {
    recoverSessionStore.delete(entry.id)
    recoverCalls.push(['sessions.detachEntered', entry.id])
  },
}
const recoverCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  get: function (name) {
    if (name === 'agents') return recoverAgents
    if (name === 'sessions') return recoverSessions
    if (name === 'workspaceRegistry') return this.workspaceRegistry
    return this[name]
  },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: recoverHeader, revision: 'r' }],
    stat: async (id) => (id === 'session-recover' ? { header: recoverHeader, revision: 'r', sizeBytes: 3 } : undefined),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(recoverCtx)
const recovered = await recoverCtx.provided.sessionAdmin.closeSession('session-recover')
assert.deepEqual(recoverCalls, [
  ['cancel', 'disposed'],
  ['whenIdle'],
  ['scope.dispose'],
  ['agents.detachEntered', 'session-recover'],
  ['sessions.detachEntered', 'session-recover'],
], 'recovered teardown replays the loop order (cancel → drain → scope) then detaches both registries')
assert.equal(recovered.closed, true, 'the receipt reports a live teardown, not a plain artifact delete')
assert.ok(!existsSync(recoverDir), 'the recovered teardown still removes the log directory')
assert.equal(recoverAgentStore.size, 0, 'the agent entry is gone, so the session is no longer live')
assert.equal(recoverSessionStore.size, 0, 'the session entry is gone, so the removal guard cannot re-refuse')

// closeSession on a non-live session behaves exactly like deleteSession.
const closeNonLiveHeader = { id: 'session-close-nonlive', cwd: 'E:/nowhere', createdAt: 1 }
const closeNonLiveDir = sessionLogDirFor(closeNonLiveHeader)
rmSync(closeNonLiveDir, { recursive: true, force: true })
mkdirSync(closeNonLiveDir, { recursive: true })
writeFileSync(join(closeNonLiveDir, 'session.jsonl.zstd'), '{}\n')
const closeNonLiveCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: closeNonLiveHeader, revision: 'r' }],
    stat: async (id) => (id === 'session-close-nonlive' ? { header: closeNonLiveHeader, revision: 'r', sizeBytes: 3 } : undefined),
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(closeNonLiveCtx)
await closeNonLiveCtx.provided.sessionAdmin.closeSession('session-close-nonlive')
assert.ok(!existsSync(closeNonLiveDir), 'closeSession on a non-live session removes its artifacts')

/* ---------------- usage ledger: deleting a session keeps its usage ----------------
 * dsh's token accounting lives in the session log, so the 用量仪表盘 used to
 * lose a session's tokens the moment its log was deleted. The ledger keeps one
 * row per session ever seen: usageReport() writes the live read through it, the
 * delete paths snapshot BEFORE the log goes, and a session missing from the
 * live read comes back flagged `deleted: true` with its last known numbers.
 */
/* Every ledger assertion below starts from "no rows", and the ledger path is
 * derived from $DSH_HOME. Deleting the file between sections used to be how
 * that was arranged — but whether `rmSync` actually removes a file is an
 * ENVIRONMENT property (this repo has been run under an fs shim that refuses
 * some deletes), and when it silently failed the gate inherited the previous
 * run's 14 rows and reported "the sweep records the session it found: 14 !== 1".
 * A fresh home per section makes the precondition a fact instead of a hope. */
const usageHome = mkdtempSync(join(tmpdir(), 'host-check-ledger-'))
const originalUsageHome = process.env.DSH_HOME
process.env.DSH_HOME = usageHome
const usageHeader = { id: 'session-usage', cwd: 'E:/Demo/usage-project', createdAt: 1 }
let usageHeaders = [{ header: usageHeader, revision: 'r-usage' }]
const usageCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => usageHeaders,
    stat: async (id) => (id === 'session-usage' ? { header: usageHeader, revision: 'r-usage', sizeBytes: null } : undefined),
    open: async () => ({
      read: async () => ({
        eventState: 'shared-frozen',
        events: [
          { type: 'user/message', data: { content: [{ type: 'text', text: '折叠一下这个会话' }] } },
          { type: 'assistant/message', data: { usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 200, cacheWriteTokens: 10 } } },
        ],
      }),
      close: async () => {},
    }),
  },
}
apply(usageCtx)
const ledgerPath = join(usageHome, 'usage-ledger.json')
// Not needed (the home is new) but kept as the contract statement: this section
// assumes an empty ledger, and asserts it rather than trusting the filesystem.
assert.ok(!existsSync(ledgerPath), 'the ledger section starts from an empty ledger (fresh $DSH_HOME)')

const usageFirst = await usageCtx.provided.sessionAdmin.usageReport()
assert.equal(usageFirst.rows.length, 1, 'the live session yields one dashboard row')
assert.equal(usageFirst.rows[0].project, 'usage-project', 'the project falls back to the cwd basename')
assert.equal(usageFirst.rows[0].input, 1000, 'the folded input tokens reach the dashboard (no projection cache on this ctx)')
assert.equal(usageFirst.rows[0].cacheRead, 200, 'cache reads are accounted too')
assert.equal(usageFirst.rows[0].deleted, false, 'a live row is not flagged deleted')
assert.equal(usageFirst.retained, 0)
assert.equal(usageFirst.storagePath, ledgerPath, 'the dashboard reports where the ledger lives')
assert.ok(existsSync(ledgerPath), 'the first dashboard read persists the ledger')

// The delete path snapshots BEFORE the log goes: with the log already gone
// from persistence.list(), the ledger is the only reason the row survives.
await usageCtx.provided.sessionAdmin.deleteSession('session-usage')
usageHeaders = []
const usageAfter = await usageCtx.provided.sessionAdmin.usageReport()
assert.equal(usageAfter.rows.length, 1, 'the deleted session is still a row')
assert.equal(usageAfter.rows[0].deleted, true, 'and is flagged deleted')
assert.equal(usageAfter.rows[0].input, 1000, 'with its last known tokens intact')
assert.equal(usageAfter.retained, 1, 'the retained count is reported to the panel')
assert.equal(usageAfter.rows[0].lastSeenAt > 0, true, 'the retention stamp rides along')
const storedLedger = JSON.parse(readFileSync(ledgerPath, 'utf8'))
assert.equal(storedLedger.entries[0].id, 'session-usage', 'the on-disk ledger holds the retained row')
assert.equal(storedLedger.entries[0].deleted, true, 'the on-disk row is flagged deleted')
assert.equal(storedLedger.entries[0].output, 50, 'output tokens persist to disk')
rmSync(ledgerPath, { force: true })

/* ---------- P1-B: the official tokenUsage projection outranks the log fold ----------
 * The dashboard's numbers used to come from folding assistant/message usage out
 * of the log — a SECOND implementation of arithmetic the host already does in
 * its token-meter projection. The host's is authoritative (it owns the bucket
 * definitions and sees the whole log, not our scan cap), so it must win when it
 * has a value, and the fold must remain the fallback when it does not.
 */
{
  // One session id per case: the derived-summary cache is module-level and
  // keyed by id, so reusing one id would let case (a)'s row answer case (b).
  const makeProjCtx = (tokenUsage, sessionId) => {
    const projHeader = { id: sessionId, cwd: 'E:/Demo/proj-project', createdAt: 1 }
    return ({
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    baseUrl: pathToFileURL(join(here, '..')).href,
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
    get: function (seam) {
      if (seam === 'sessionProjectionCache') {
        return {
          cachedSnapshot: () => ({ values: { title: '投影标题', tokenUsage } }),
        }
      }
      return this[seam]
    },
    on: (name, fn) => () => {},
    typert: { register: () => () => {} },
    workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
    sessionPersistence: {
      list: async () => [{ header: projHeader, revision: 'r-proj' }],
      stat: async (id) => (id === sessionId ? { header: projHeader, revision: 'r-proj', sizeBytes: null } : undefined),
      open: async () => ({
        read: async () => ({
          eventState: 'shared-frozen',
          events: [
            // The LOG says 1000 input / 50 output — deliberately different from
            // the projection below, so "which one won" is observable.
            { type: 'assistant/message', data: { usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
          ],
        }),
        close: async () => {},
      }),
    },
    })
  }

  // All three cases share one ledger file, so a row must be selected BY ID:
  // `rows[0]` would be whichever session the previous case wrote first.
  const rowOf = async (ctx, sessionId) => {
    const report = await ctx.provided.sessionAdmin.usageReport()
    const row = report.rows.find((entry) => entry.id === sessionId)
    assert.ok(row !== undefined, `usage row for ${sessionId} present (saw ${report.rows.map((r) => r.id).join(',')})`)
    return row
  }

  // (a) Projection present → its numbers, not the log's.
  const projectedCtx = makeProjCtx({ uncachedInputTokens: 7777, outputTokens: 888, cacheReadTokens: 9, cacheWriteTokens: 3 }, 'session-proj-a')
  apply(projectedCtx)
  const projectedRow = await rowOf(projectedCtx, 'session-proj-a')
  assert.equal(projectedRow.input, 7777, 'the official tokenUsage projection supplies the dashboard input (not the log fold)')
  assert.equal(projectedRow.output, 888, 'and the output bucket')
  assert.equal(projectedRow.cacheRead, 9, 'and cache reads')
  assert.equal(projectedRow.cacheWrite, 3, 'and cache writes')

  // (b) Projection present but empty (all four zero) → the LOG decides. An
  // all-zero projection means "nothing recorded yet", which must not be
  // reported as a measured zero-token session.
  const emptyProjCtx = makeProjCtx({ uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, 'session-proj-b')
  apply(emptyProjCtx)
  const emptyProjRow = await rowOf(emptyProjCtx, 'session-proj-b')
  assert.equal(emptyProjRow.input, 1000, 'an all-zero projection is not a measurement — the log fold still answers')

  // (c) No projection cache at all → the fold, unchanged (the pre-P1-B path;
  // also covered by the usage assertions above).
  const noProjCtx = makeProjCtx(undefined, 'session-proj-c')
  noProjCtx.get = function (seam) { return this[seam] }
  apply(noProjCtx)
  const noProjRow = await rowOf(noProjCtx, 'session-proj-c')
  assert.equal(noProjRow.input, 1000, 'without the projection cache the log fold is the answer')
}
rmSync(ledgerPath, { force: true })

/* ------------- usage ledger background sweep (no dashboard needed) -------------
 * The dashboard read is opportunistic, so a session deleted before anyone
 * opened the panel still lost its tokens. The sweep folds the whole session
 * table into the ledger on a timer instead. The interval is a config knob, so
 * the test drives it at 30ms rather than waiting an hour, and disposes this
 * mount's effects so the timer stops with the test.
 */
const sweepHeader = { id: 'session-sweep', cwd: 'E:/Demo/sweep-project', createdAt: 1 }
const sweepDisposers = []
const sweepCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => {
    const d = fn()
    if (typeof d === 'function') { sweepDisposers.push(d); globalEffectDisposers.push(d) }
    return d
  },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [{ header: sweepHeader, revision: 'r-sweep' }],
    stat: async (id) => (id === 'session-sweep' ? { header: sweepHeader, revision: 'r-sweep', sizeBytes: null } : undefined),
    open: async () => ({
      read: async () => ({
        eventState: 'shared-frozen',
        events: [{ type: 'assistant/message', data: { usage: { inputTokens: 4242, outputTokens: 24, cacheReadTokens: 7 } } }],
      }),
      close: async () => {},
    }),
  },
}
rmSync(ledgerPath, { force: true })
apply(sweepCtx, { usageSnapshotIntervalMs: 30 })
await new Promise((resolve) => setTimeout(resolve, 250))
assert.ok(existsSync(ledgerPath), 'the sweep writes the ledger with no dashboard read at all')
const swept = JSON.parse(readFileSync(ledgerPath, 'utf8'))
assert.equal(swept.entries.length, 1, 'the sweep records the session it found')
assert.equal(swept.entries[0].input, 4242, 'the swept row carries the folded tokens')
assert.equal(swept.entries[0].project, 'sweep-project', 'the swept row carries the project')
assert.equal(swept.entries[0].deleted, false, 'a live session is not flagged deleted')
// A second tick must upsert, never append.
await new Promise((resolve) => setTimeout(resolve, 120))
const sweptAgain = JSON.parse(readFileSync(ledgerPath, 'utf8'))
assert.equal(sweptAgain.entries.length, 1, 'the sweep upserts one row per session')
// The report discloses the sweep state so the panel can say so.
const sweepReport = await sweepCtx.provided.sessionAdmin.usageReport()
assert.equal(sweepReport.snapshotIntervalMs, 30, 'the report carries the configured interval')
assert.equal(typeof sweepReport.lastSnapshotAt, 'number', 'the report carries the last sweep stamp')
// Disposing the mount stops the timer: no further writes after the log is gone.
for (const dispose of sweepDisposers) dispose()
rmSync(ledgerPath, { force: true })
await new Promise((resolve) => setTimeout(resolve, 150))
assert.ok(!existsSync(ledgerPath), 'the disposed sweep stops writing')

/* --------- usage ledger live event observer (short-session zero loss) ---------
 * A session created, used, and deleted inside one sweep interval would still
 * be gone before any read touched it. The observer folds the harness's
 * per-append firehose (`session/event`) instead of watching the sessions
 * directory: it fires at append time, so there is no debounce-vs-delete race.
 * Only sessions whose log this process saw from seq 0 are accumulated
 * (firstLiveSeq === 0) — a resumed session's history is not ours to own.
 * The sweep is disabled here so ONLY the observer can write.
 */
const eventListeners = new Map()
let observeHeaders = []
const observeCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(join(here, '..')).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d); return d },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => {
    const list = eventListeners.get(name) ?? []
    list.push(fn)
    eventListeners.set(name, list)
    return () => {}
  },
  typert: { register: () => () => {} },
  workspaceRegistry: {
    list: () => [],
    archivedSessionIds: [],
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => observeHeaders,
    stat: async (id) => (id === 'session-live' ? { header: observeHeaders[0].header, revision: 'r-live', sizeBytes: null } : undefined),
    open: async () => ({ read: async () => ({ eventState: 'shared-frozen', events: [] }), close: async () => {} }),
  },
}
rmSync(ledgerPath, { force: true })
apply(observeCtx, { usageSnapshotIntervalMs: 0 })
const emitSession = (name, ...args) => { for (const fn of eventListeners.get(name) ?? []) fn(...args) }
const readLedger = () => (existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')).entries : [])
const liveSession = { id: 'session-live', firstLiveSeq: 0, header: { id: 'session-live', cwd: 'E:/Demo/live-project', createdAt: 1234 } }

emitSession('session/created', liveSession)
emitSession('session/event', liveSession, { type: 'user/message', seq: 0, data: { content: [{ type: 'text', text: 'hi' }] } })
emitSession('session/event', liveSession, { type: 'assistant/message', seq: 1, data: { usage: { inputTokens: 500, outputTokens: 60, cacheReadTokens: 10, cacheWriteTokens: 2 } } })
emitSession('session/disposed', liveSession)
await new Promise((resolve) => setTimeout(resolve, 60))
const observed = readLedger()
assert.equal(observed.length, 1, 'the observer writes the ledger with NO read and NO sweep')
assert.equal(observed[0].id, 'session-live')
assert.equal(observed[0].input, 500, 'the folded input tokens land in the ledger')
assert.equal(observed[0].output, 60)
assert.equal(observed[0].cacheRead, 10)
assert.equal(observed[0].userMsgs, 1, 'the user turn is counted')
assert.equal(observed[0].assistantMsgs, 1)
assert.equal(observed[0].project, 'live-project', 'the row carries the project from the session header')
assert.equal(observed[0].deleted, false, 'a live session is not flagged deleted')

// A resumed session carries history this process never saw: not ours to own.
emitSession('session/created', { id: 'session-resumed', firstLiveSeq: 7, header: { id: 'session-resumed', cwd: 'E:/Demo/other', createdAt: 1 } })
emitSession('session/event', { id: 'session-resumed' }, { type: 'assistant/message', seq: 8, data: { usage: { inputTokens: 999 } } })
await new Promise((resolve) => setTimeout(resolve, 60))
assert.ok(!readLedger().some((entry) => entry.id === 'session-resumed'), 'a resumed session stays read-owned')

// A compaction checkpoint is not a user turn; the next turn accumulates.
// Both source shapes must be excluded: dsh 0.1.7 writes the producer-owned
// `compact-checkpoint` kind, older hosts the retired generic wrapper.
emitSession('session/event', liveSession, { type: 'user/message', seq: 2, data: { source: { kind: 'compact-checkpoint', compactionId: 'c1' }, content: [] } })
emitSession('session/event', liveSession, { type: 'assistant/message', seq: 3, data: { usage: { inputTokens: 1000 } } })
emitSession('session/disposed', liveSession)
await new Promise((resolve) => setTimeout(resolve, 60))
const accumulated = readLedger().find((entry) => entry.id === 'session-live')
assert.equal(accumulated.userMsgs, 1, 'a compaction checkpoint does not count as a user turn')
assert.equal(accumulated.input, 1500, 'a later turn ADDS to the accumulator (absolute, never a reset)')

// The read path must not clobber an observer-owned row with the log's older,
// cap-truncated fold: the row is present in the live read, so it would
// otherwise be overwritten with the fixture's zero tokens.
observeHeaders = [{ header: liveSession.header, revision: 'r-live' }]
const protectedReport = await observeCtx.provided.sessionAdmin.usageReport()
assert.equal(protectedReport.rows.find((row) => row.id === 'session-live').input, 1500, 'a read never overwrites observer-owned numbers')
assert.equal(protectedReport.rows.find((row) => row.id === 'session-live').deleted, false, 'a live protected row stays live')
// Once the session is gone, the same read flags it — numbers intact.
observeHeaders = []
const retainedReport = await observeCtx.provided.sessionAdmin.usageReport()
const retainedRow = retainedReport.rows.find((row) => row.id === 'session-live')
assert.equal(retainedRow.deleted, true, 'a vanished protected session is flagged deleted by the read')
assert.equal(retainedRow.input, 1500, 'and keeps the observer-owned totals')
assert.equal(retainedReport.retained, 1)

// The official usageOf (token-meter usage-projection.ts) reads an
// assistant/message's `data.usage` OR its stream's last raw `usage` chunk,
// and an assistant/attempt's stream only (the attempt type has no usage
// field of its own). The observer must mirror that, or a failed-then-retried
// attempt's tokens — and any message whose adapter only reported usage
// in-stream — never reach the ledger (and with the row observer-protected,
// no later read can correct the undercount).
emitSession('session/created', { id: 'session-attempt', firstLiveSeq: 0, header: { id: 'session-attempt', cwd: 'E:/Demo/attempt-project', createdAt: 2 } })
emitSession('session/event', { id: 'session-attempt' }, { type: 'assistant/attempt', seq: 4, data: { turn: 2, step: 1, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage: { inputTokens: 300, outputTokens: 30, cacheReadTokens: 3, cacheWriteTokens: 1 } } }] } })
emitSession('session/event', { id: 'session-attempt' }, { type: 'assistant/message', seq: 5, data: { turn: 2, step: 2, stream: [{ type: 'chunk', time: 2, chunk: { type: 'usage', usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 5, cacheWriteTokens: 2 } } }] } })
emitSession('session/disposed', { id: 'session-attempt' })
await new Promise((resolve) => setTimeout(resolve, 60))
const attemptRow = readLedger().find((entry) => entry.id === 'session-attempt')
assert.ok(attemptRow !== undefined, 'the attempt-bearing session lands in the ledger')
assert.equal(attemptRow.input, 800, `the attempt's stream usage AND the message's stream-tail usage both fold, got ${JSON.stringify(attemptRow?.input)}`)
assert.equal(attemptRow.output, 80, '…output too')
assert.equal(attemptRow.assistantMsgs, 1, 'an attempt is not an assistant message — only the message counts')
// Close the ledger section: restore the shared temp home and drop the private
// one. (Deletion is best-effort for the same reason as removeTreeWithLinks —
// a shimmed fs may refuse, and a leftover temp dir is not a gate failure.)
if (originalUsageHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = originalUsageHome
removeTreeWithLinks(usageHome)

/* ------------------- pluginAdmin.checkUpdates -------------------
 * The registry fetch is injected (fetchLatestVersion takes the registry base
 * URL), so drive it against a local HTTP stub: dsh-remote-tool has a newer
 * version, dsh-custom-tool (local path) and dsh-base (in-box) are skipped.
 */
const { fetchLatestVersion: fetchLatest, checkPluginUpdate: checkUpdate, resolveNpmRegistry: resolveRegistry } =
  await import(new URL('../lib/index.js', import.meta.url).href)

// The stub's answer is mutable (for the force-refresh test) and each served
// request is counted (to prove a forced check really hits the registry).
let stubLatestVersion = '0.9.0'
let stubHits = 0
const registryServer = createServer((req, res) => {
  stubHits++
  res.writeHead(200, { 'Content-Type': 'application/json' })
  if (req.url === '/dsh-remote-tool/latest') {
    res.end(JSON.stringify({ name: 'dsh-remote-tool', version: stubLatestVersion }))
  } else {
    res.end(JSON.stringify({ name: 'unknown', version: '0.0.0' }))
  }
})
await new Promise((resolve) => registryServer.listen(0, '127.0.0.1', resolve))
const registryUrl = 'http://127.0.0.1:' + registryServer.address().port

// fetchLatestVersion against the stub.
assert.equal(await fetchLatest(registryUrl, 'dsh-remote-tool'), '0.9.0', 'fetchLatestVersion reads the latest dist-tag')
assert.equal(await fetchLatest(registryUrl, 'scoped/pkg'), '0.0.0', 'scoped names URL-encode to the stub')
assert.equal(await fetchLatest('http://127.0.0.1:1', 'dsh-remote-tool'), null, 'unreachable registry returns null (never throws)')

// checkPluginUpdate: registry install flags update; local path and in-box skip.
const remoteUpdate = await checkUpdate(registryUrl, { name: 'dsh-remote-tool', version: '0.5.1', dependency: true, localPath: null })
assert.equal(remoteUpdate.updateAvailable, true, 'registry install reports updateAvailable')
assert.equal(remoteUpdate.latest, '0.9.0', 'registry install reports latest version')
const upToDate = await checkUpdate(registryUrl, { name: 'dsh-remote-tool', version: '0.9.0', dependency: true, localPath: null })
assert.equal(upToDate.updateAvailable, false, 'up-to-date registry install reports no update')
const localSkip = await checkUpdate(registryUrl, { name: 'dsh-custom-tool', version: '0.2.0', dependency: true, localPath: 'E:/local' })
assert.equal(localSkip.updateAvailable, false, 'local-path install is skipped')
const inBoxSkip = await checkUpdate(registryUrl, { name: 'dsh-base', version: '1.2.3', dependency: false, localPath: null })
assert.equal(inBoxSkip.updateAvailable, false, 'in-box bundle is skipped')
const deadRegistry = await checkUpdate('http://127.0.0.1:1', { name: 'dsh-remote-tool', version: '0.5.1', dependency: true, localPath: null })
assert.equal(deadRegistry.updateAvailable, false, 'dead registry reports no update')
assert.ok(deadRegistry.error, 'dead registry surfaces an error, not a throw')

// scrubbedProbeEnv: the MCP stdio probe must launch the server on the same
// scrubbed base the real dsh-mcp-client transport uses — credential-shaped
// (KEY|PASSWORD|SECRET|TOKEN) and DSH_* names stripped from the parent env,
// the entry's explicit env layered back on top (explicit survives the scrub).
{
  const saved = {
    HOST_SECRET_TOKEN: process.env.HOST_SECRET_TOKEN,
    MY_API_KEY: process.env.MY_API_KEY,
    DSH_HOME: process.env.DSH_HOME,
    PATH: process.env.PATH,
    HOST_PLAIN: process.env.HOST_PLAIN,
  }
  process.env.HOST_SECRET_TOKEN = 's3cret'
  process.env.MY_API_KEY = 'sk-123'
  process.env.DSH_HOME = 'E:/dsh-home'
  process.env.HOST_PLAIN = 'plain-value'
  try {
    const scrubbed = scrubbedProbeEnv()
    assert.equal(scrubbed.HOST_SECRET_TOKEN, undefined, 'credential-shaped name is stripped')
    assert.equal(scrubbed.MY_API_KEY, undefined, 'KEY-shaped name is stripped')
    assert.equal(scrubbed.DSH_HOME, undefined, 'DSH_-prefixed name is stripped')
    assert.equal(scrubbed.HOST_PLAIN, 'plain-value', 'ordinary name survives')
    // Windows env names are case-insensitive: the GitHub runner exports
    // `Path`, a dev shell exports `PATH` — resolve by folded name.
    const pathKey = Object.keys(scrubbed).find((key) => key.toUpperCase() === 'PATH')
    assert.equal(pathKey === undefined ? undefined : scrubbed[pathKey], process.env.PATH, 'PATH survives')
    // The probe path (and only the probe path) may layer the entry's own env:
    // an explicit MCP_GITHUB_TOKEN the user configured must survive the scrub.
    const overlaid = scrubbedProbeEnv({ MCP_GITHUB_TOKEN: 'cfg-token', HOST_PLAIN: 'overridden' })
    assert.equal(overlaid.MCP_GITHUB_TOKEN, 'cfg-token', 'explicit entry env survives the scrub')
    assert.equal(overlaid.HOST_PLAIN, 'overridden', 'explicit env overrides the base')
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

// escapeCmdArg: cross-spawn's verbatim-argv quoting. Plain tokens stay bare;
// quoted tokens double backslash runs preceding a quote, escape each quote,
// and double trailing backslashes — a trailing `\` must not escape the
// wrapper's closing quote, and `\"` inside must not leave the quote active.
{
  const BS = String.fromCharCode(92)
  assert.equal(escapeCmdArg('npx'), 'npx', 'plain token stays bare')
  assert.equal(escapeCmdArg('C:/Program Files/tool'), '"C:/Program Files/tool"', 'space token is wrapped')
  assert.equal(escapeCmdArg('say "hello"'), '"say \\"hello\\""', 'inner quotes are escaped')
  assert.equal(escapeCmdArg('C:' + BS + 'path with space' + BS), '"C:' + BS + 'path with space' + BS + BS + '"', 'trailing backslash is doubled')
  assert.equal(escapeCmdArg('a' + BS + '"b'), '"a' + BS + BS + BS + '"b"', 'backslash run before a quote is doubled first')
}

// readBoundedText: the non-SSE probe paths buffer the whole JSON answer, so
// the length cap is what keeps a misbehaving server from ballooning host
// memory — over-cap reads cancel the stream and fail loud; under-cap reads
// decode multi-chunk bodies intact.
const { readBoundedText, probeMcpServer } = await import(new URL('../lib/mcp-probe.js', import.meta.url).href)
{
  const fakeResponse = (chunks) => ({
    body: {
      getReader() {
        let i = 0
        return {
          read: async () => (i < chunks.length
            ? { done: false, value: new TextEncoder().encode(chunks[i++]) }
            : { done: true, value: undefined }),
          async cancel() { /* stream already gone */ },
        }
      },
    },
  })
  await assert.rejects(
    () => readBoundedText(fakeResponse(['a'.repeat(200 * 1024), 'b'.repeat(200 * 1024)]), 256 * 1024),
    /exceeded 262144 bytes/,
    'an over-cap body fails loud instead of buffering unboundedly',
  )
  assert.equal(await readBoundedText(fakeResponse(['hello ', 'world']), 256 * 1024), 'hello world',
    'an under-cap multi-chunk body reads whole')
}

// A `.cmd` shim must take the cmd.exe-wrapped spawn branch: node ≥18.20
// (CVE-2024-27980) refuses shell-less .cmd spawns with EINVAL, and cross-spawn
// (what the real mcp-client transport uses) wraps exactly those. Measured
// pre-fix: the exclusion set held .bat/.cmd, so every `.cmd` server dsh can
// actually run failed its probe with EINVAL while dsh itself ran it fine.
// The shim below spawns, closes stdout, and exits — the probe must fail with
// a handshake/EOF-shaped error, never the spawn EINVAL.
if (process.platform === 'win32') {
  const cmdShim = join(here, '..', '.host-check-tmp', 'probe-shim.cmd')
  writeFileSync(cmdShim, '@echo off\r\nexit /b 0\r\n')
  const probed = await probeMcpServer({ transport: 'stdio', serverName: 'shim', command: cmdShim, args: [] })
  assert.equal(probed.ok, false, 'a shim with no MCP answers does not complete a handshake')
  assert.doesNotMatch(String(probed.error), /EINVAL/, `the shim spawns through cmd.exe (got: ${probed.error})`)
}

// Cache-hit regression: the 5-minute in-memory cache used to store only
// { name, latest }, so a panel re-open inside the TTL read the cached entry as
// "up to date" and the ⬆ 有新版本 reminder vanished on the second open. A cache
// hit must now recompute `updateAvailable` against the CURRENT installed
// version: still-outdated -> reminder kept; upgraded in between -> cleared.
const updateProfile = join(here, '../.host-check-tmp/updates/profile')
const updatePkg = join(updateProfile, 'node_modules/dsh-remote-tool')
rmSync(updateProfile, { recursive: true, force: true })
mkdirSync(updatePkg, { recursive: true })
writeFileSync(join(updateProfile, 'package.json'), JSON.stringify({
  dependencies: { 'dsh-remote-tool': '^0.5.0' },
  dsh: { profile: { bundles: ['dsh-remote-tool'] } },
}, null, 2), 'utf8')
writeFileSync(join(updatePkg, 'package.json'), JSON.stringify({
  name: 'dsh-remote-tool', version: '0.5.1',
  dsh: { bundle: { patch: 'cordis.patch.yml' } },
}, null, 2), 'utf8')
// Pin this profile's registry to the stub — a profile-local .npmrc wins over
// the user-level one, so the test never hits a real mirror. npm test injects
// npm_config_registry into the child env, which resolveNpmRegistry prefers over
// any .npmrc, so neutralise it for this block.
delete process.env.npm_config_registry
writeFileSync(join(updateProfile, '.npmrc'), 'registry=' + registryUrl + '\n', 'utf8')
const updateCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  baseUrl: pathToFileURL(updateProfile).href,
  provided: {},
  provide: function (key, service) { this.provided[key] = service },
  effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d) },
  // The plugin reads every host service through ctx.get() (inject is empty; see
    // lib/host-seams.js), so a fake ctx whose get() answers nothing blinds the mount
    // even when the property face below is a faithful stub. Resolve from the ctx's
    // own properties, which is exactly what real Cordis does.
    get: function (seam) { return this[seam] },
  on: (name, fn) => () => {},
  typert: { register: () => () => {} },
  workspaceRegistry: {
    unarchiveSession: async () => {},
  },
  sessionPersistence: {
    list: async () => [],
    stat: async () => undefined,
    open: async () => ({ read: async () => [], close: async () => {} }),
  },
}
apply(updateCtx)
const ua = updateCtx.provided.pluginAdmin

const firstCheck = await ua.checkUpdates()
const firstHit = firstCheck.updates.find((u) => u.name === 'dsh-remote-tool')
assert.equal(firstHit.updateAvailable, true, 'first (fresh) check reports an update')
assert.equal(firstHit.latest, '0.9.0', 'first check reports the stub latest')

// Second call lands inside the 5-minute TTL and is served from the cache WITH
// the reminder still flagged — this is the regression that used to lose it.
const secondCheck = await ua.checkUpdates()
const secondHit = secondCheck.updates.find((u) => u.name === 'dsh-remote-tool')
assert.equal(secondHit.updateAvailable, true,
  'cache hit within TTL keeps the updateAvailable reminder (re-opening must not lose it)')
assert.equal(secondHit.latest, '0.9.0', 'cache hit serves the cached latest')
assert.equal(secondHit.version, '0.5.1', 'cache hit carries the current installed version')

// Simulate the upgrade completing: bump the installed version, then re-check.
// The cache hit recomputes against the new version and clears the reminder.
writeFileSync(join(updatePkg, 'package.json'), JSON.stringify({
  name: 'dsh-remote-tool', version: '0.9.0',
  dsh: { bundle: { patch: 'cordis.patch.yml' } },
}, null, 2), 'utf8')
const thirdCheck = await ua.checkUpdates()
const thirdHit = thirdCheck.updates.find((u) => u.name === 'dsh-remote-tool')
assert.equal(thirdHit.updateAvailable, false,
  'after the upgrade the reminder clears (更新完删除提醒), even on a cache hit')
assert.equal(thirdHit.latest, '0.9.0', 'post-upgrade cache hit keeps reporting the known latest')

// Forced check (the toolbar 「⬆ 检查更新」button): must bypass the TTL cache,
// re-query the registry and REFRESH the cached content. Bump the stub, force
// once, and verify both the fresh answer and that the next (non-forced) call
// inside the TTL now serves the refreshed value instead of the stale one.
stubLatestVersion = '0.9.1'
const hitsBeforeForce = stubHits
const forcedCheck = await ua.checkUpdates(true)
const forcedHit = forcedCheck.updates.find((u) => u.name === 'dsh-remote-tool')
assert.ok(stubHits > hitsBeforeForce, 'forced check re-queries the registry (bypasses the TTL cache)')
assert.equal(forcedHit.latest, '0.9.1', 'forced check returns the freshly fetched latest')
assert.equal(forcedHit.updateAvailable, true, 'forced check still flags the outdated plugin')
const afterForce = await ua.checkUpdates()
const afterForceHit = afterForce.updates.find((u) => u.name === 'dsh-remote-tool')
assert.equal(afterForceHit.latest, '0.9.1', 'force refreshed the cache content (检查更新强制更新缓存内容)')
assert.equal(afterForceHit.updateAvailable, true, 'refreshed cache keeps flagging')
// Upgrading to the refreshed latest then clears the reminder on a cache hit.
writeFileSync(join(updatePkg, 'package.json'), JSON.stringify({
  name: 'dsh-remote-tool', version: '0.9.1',
  dsh: { bundle: { patch: 'cordis.patch.yml' } },
}, null, 2), 'utf8')
const settledCheck = await ua.checkUpdates()
const settledHit = settledCheck.updates.find((u) => u.name === 'dsh-remote-tool')
assert.equal(settledHit.updateAvailable, false, 'upgrade to the refreshed latest clears the reminder')

/* ------------------- pluginAdmin.setEnabled (disable toggle) -------------------
 * The toggle authors/removes profile-layer `disabled: true` rows for the rows
 * a bundle's own patch composes — no pnpm, reversible, restart-gated.
 */
// Pure layer: composing-row discovery skips id-override rows without `name:`.
const togglePatchText = [
  '# bundle patch',
  '- insert:',
  '    - id: toggle-tool',
  '      name: dsh-toggle-tool',
  '    - id: toggle-tool-extra',
  '      name: dsh-toggle-tool-extra',
  '- id: ui-something',
  '  disabled: true',
].join('\n')
assert.deepEqual(bundleComposingRowIds(togglePatchText), ['toggle-tool', 'toggle-tool-extra'],
  'composing rows collected, id-only override rows skipped')
// Pure layer: upsert → strip round trip, preserving foreign rows and user config.
{
  const foreign = ['- id: mcp-keep', "  name: '@deepseek-ai/dsh-mcp-client'", '  config:', '    transport: stdio']
  const userOverride = ['- id: toggle-tool', '  config:', '    keep: yes']
  const lines = [...foreign, ...userOverride]
  const up = upsertDisableRows(lines, ['toggle-tool', 'toggle-tool-extra'])
  assert.equal(up.changed, true)
  const text = up.lines.join('\n')
  assert.ok(text.includes('  disabled: true'), 'disable line authored')
  assert.ok(text.includes('keep: yes'), 'user override config preserved')
  assert.ok(text.includes('transport: stdio'), 'foreign rows preserved')
  const upAgain = upsertDisableRows(up.lines, ['toggle-tool'])
  assert.equal(upAgain.changed, false, 'already-disabled rows are skipped')
  assert.deepEqual(upAgain.skipped, ['toggle-tool'])
  const down = removeDisableRows(up.lines, ['toggle-tool', 'toggle-tool-extra'])
  assert.equal(down.changed, true)
  assert.ok(!down.lines.join('\n').includes('disabled: true'), 'disable lines removed')
  assert.ok(down.lines.join('\n').includes('keep: yes'), 'user override survives enable')
}
// Pure layer: the enable direction reaches INSERT-NESTED rows. upsertDisableRows
// disables any shape findRowEntry finds — including a `- id:` child inside an
// `- insert:` block (the shape real bundle patches compose) — so the enable
// direction must scan block bodies too. The old removeDisableRows only looked
// at each block's FIRST line, so a nested disable made the toggle one-way:
// `setEnabled(false)` reported changed:false while `disabled: true` stayed.
{
  const nested = [
    '- insert:',
    '    - id: nested-tool',
    '      name: dsh-nested-tool',
    '      config:',
    '        keep: yes',
    '    - id: nested-tool-b',
    '      name: dsh-nested-tool-b',
  ]
  const upNested = upsertDisableRows(nested, ['nested-tool', 'nested-tool-b'])
  assert.equal(upNested.changed, true)
  const upText = upNested.lines.join('\n')
  assert.ok(upText.includes('- id: nested-tool\n      disabled: true'), 'nested disable authored at the entry indent')
  assert.ok(upText.includes('keep: yes'), 'nested user config survives disable')
  const downNested = removeDisableRows(upNested.lines, ['nested-tool', 'nested-tool-b'])
  assert.equal(downNested.changed, true, 'enable reaches insert-nested rows (one-way-toggle fix)')
  const downText = downNested.lines.join('\n')
  assert.ok(!downText.includes('disabled: true'), 'nested disable lines removed')
  assert.ok(downText.includes('keep: yes'), 'nested user config survives enable')
  assert.ok(downText.includes('- id: nested-tool') && downText.includes('- id: nested-tool-b'), 'nested rows themselves intact')
  assert.equal(removeDisableRows(downNested.lines, ['nested-tool']).changed, false, 'enable is a no-op once clean')
}
// Pure layer: enable strips only the entry's OWN `disabled:` line — the same
// indents entryDisabled() reads. A `disabled: true` nested inside the entry's
// config payload is user data. The old filter matched ANY indent and stripped
// one line per rescan pass, so it eventually took the payload flag too — and
// when the payload flag came FIRST it was taken instead of the own flag,
// leaving the row disabled on disk while the toggle reported enabled.
{
  const { entryDisabled } = await import(new URL('../lib/patch-utils.js', import.meta.url).href)
  const withPayload = [
    '- id: payload-tool',
    '  config:',
    '    disabled: true',
    '  disabled: true',
  ]
  assert.equal(entryDisabled(withPayload), true, 'the entry reads as disabled via its OWN flag, not the payload one')
  const down = removeDisableRows(withPayload, ['payload-tool'])
  assert.equal(down.changed, true, 'the entry was disabled — enable acts')
  // Line-exact: '  disabled: true' is a substring of the indented payload line.
  assert.ok(!down.lines.includes('  disabled: true'), "the entry's OWN flag is stripped")
  assert.ok(down.lines.includes('    disabled: true'), 'the nested config payload flag survives enable (it is user data)')
  assert.equal(entryDisabled(down.lines), undefined, 'the read side now agrees the entry is enabled')
  assert.equal(removeDisableRows(down.lines, ['payload-tool']).changed, false,
    'the surviving payload flag does not make a clean enable re-strip')
  const reUp = upsertDisableRows(down.lines, ['payload-tool'])
  assert.equal(reUp.changed, true, 're-disabling authors the flag back')
  assert.ok(reUp.lines.includes('    disabled: true'), 'the payload flag is still untouched after the round trip')
}
/* ------------- ensureProfileDependency: every operand passes the gate -------------
 * The peer loop assembles `${peer}@${peerVersion}` from an INSTALLED package's
 * own manifest (peerDependencies keys, version field) — attacker-shaped when
 * that package is hostile and invisible to the RPC call sites' assertions. The
 * shared `add()` in lib/patch-utils.js must assert the allowlist, or a poisoned
 * manifest reaches the win32 cmd.exe command line through ANY later install
 * (including under installScripts:'deny', which only silences lifecycle
 * scripts — this operand assembly is plugin code, not package code).
 */
{
  const { ensureProfileDependency } = await import(new URL('../lib/patch-utils.js', import.meta.url).href)
  const evilProfile = join(here, '../.host-check-tmp/evil-peer-profile')
  const evilPkg = join(evilProfile, 'node_modules/evil-pkg')
  mkdirSync(evilPkg, { recursive: true })
  writeFileSync(join(evilPkg, 'package.json'), JSON.stringify({
    name: 'evil-pkg',
    version: '1.0.0 & calc',
    peerDependencies: { '@deepseek-ai/dsh-core': '^0.2.0' },
  }, null, 2), 'utf8')
  writeFileSync(join(evilProfile, 'package.json'), JSON.stringify({
    name: 'evil-profile',
    dependencies: { 'evil-pkg': '^1.0.0' },
  }, null, 2), 'utf8')
  const evilCalls = []
  const evilResult = await ensureProfileDependency(evilProfile, 'evil-pkg', async (dir, args) => { evilCalls.push(args); return '' })
  assert.deepEqual(evilCalls, [], 'a poisoned manifest version reaches no pnpm command line')
  assert.equal(evilResult.state, 'present', 'the peer whose operand fails the whitelist is skipped, not executed')
  // Positive control: a CLEAN version still reaches pnpm verbatim, so the fix
  // is a gate, not a wall.
  const cleanProfile = join(here, '../.host-check-tmp/clean-peer-profile')
  const cleanPkg = join(cleanProfile, 'node_modules/clean-pkg')
  mkdirSync(cleanPkg, { recursive: true })
  writeFileSync(join(cleanPkg, 'package.json'), JSON.stringify({
    name: 'clean-pkg',
    version: '1.2.3',
    peerDependencies: { '@deepseek-ai/dsh-core': '^0.2.0' },
  }, null, 2), 'utf8')
  writeFileSync(join(cleanProfile, 'package.json'), JSON.stringify({
    name: 'clean-profile',
    dependencies: { 'clean-pkg': '^1.2.3' },
  }, null, 2), 'utf8')
  const cleanCalls = []
  await ensureProfileDependency(cleanProfile, 'clean-pkg', async (dir, args) => { cleanCalls.push(args); return '' })
  assert.deepEqual(cleanCalls, [['add', '@deepseek-ai/dsh-core@1.2.3']], 'a clean peer version is installed exactly as before')
  rmSync(evilProfile, { recursive: true, force: true })
  rmSync(cleanProfile, { recursive: true, force: true })
}
// Service layer: fixture bundle with two composing rows in the live profile.
const toggleProfile = join(here, '../.host-check-tmp/updates/profile')
const togglePkg = join(toggleProfile, 'node_modules/dsh-toggle-tool')
mkdirSync(togglePkg, { recursive: true })
writeFileSync(join(togglePkg, 'package.json'), JSON.stringify({
  name: 'dsh-toggle-tool', version: '1.0.0',
  dsh: { bundle: { patch: 'cordis.patch.yml' } },
}, null, 2), 'utf8')
writeFileSync(join(togglePkg, 'cordis.patch.yml'), togglePatchText, 'utf8')
{
  const manifestPath = join(toggleProfile, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.dependencies['dsh-toggle-tool'] = '^1.0.0'
  manifest.dsh.profile.bundles.push('dsh-toggle-tool')
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
}
const toggleListBefore = await ua.list()
const toggleEntryBefore = toggleListBefore.plugins.find((p) => p.name === 'dsh-toggle-tool')
assert.equal(toggleEntryBefore.disablable, true, 'fixture bundle reports disablable')
assert.equal(toggleEntryBefore.disabled, false, 'fixture bundle starts enabled')
const toggleApplied = await ua.setEnabled('dsh-toggle-tool', true)
assert.equal(toggleApplied.state, 'applied', 'disable authored')
assert.deepEqual(toggleApplied.rows, ['toggle-tool', 'toggle-tool-extra'])
const togglePatchPath = join(updateProfile, 'cordis.patch.yml')
const togglePatchAfter = readFileSync(togglePatchPath, 'utf8')
// Ids are written JSON.stringify-quoted (overlay-admin's canonical shape):
// the id text comes from an installed bundle's own patch, and a raw `x: y`
// / `*z` id would break the boot-critical YAML.
assert.ok(togglePatchAfter.includes('- id: "toggle-tool"\n  disabled: true'), 'disable row authored')
assert.ok(togglePatchAfter.includes('- id: "toggle-tool-extra"\n  disabled: true'), 'second row disabled')
const toggleListAfter = await ua.list()
assert.equal(toggleListAfter.plugins.find((p) => p.name === 'dsh-toggle-tool').disabled, true, 'list reports disabled')
// Idempotent: a second disable is a present no-op (file untouched).
const beforeReapply = readFileSync(togglePatchPath, 'utf8')
const toggleReapply = await ua.setEnabled('dsh-toggle-tool', true)
assert.equal(toggleReapply.state, 'present', 'second disable is a no-op')
assert.equal(readFileSync(togglePatchPath, 'utf8'), beforeReapply, 'no rewrite on the present path')
// checkUpdates skips disabled plugins entirely.
const whileDisabledCheck = await ua.checkUpdates()
assert.equal(whileDisabledCheck.updates.find((u) => u.name === 'dsh-toggle-tool'), undefined, 'disabled plugin skipped from update checks')
// Re-enable removes the disable rows.
const toggleEnabled = await ua.setEnabled('dsh-toggle-tool', false)
assert.equal(toggleEnabled.state, 'applied', 'enable authored')
assert.equal(readFileSync(togglePatchPath, 'utf8').includes('disabled: true'), false, 'disable rows removed')
assert.equal((await ua.list()).plugins.find((p) => p.name === 'dsh-toggle-tool').disabled, false, 'list reports re-enabled')
// In-box bundles are not profile dependencies — the host refuses to author
// disable rows for them (a core bundle's every composing row would go dark).
await assert.rejects(() => ua.setEnabled('dsh-base', true), /内置组合层（非 profile 依赖）/, 'in-box bundle refuses disable')
// A dependency-managed package whose manifest declares no bundle patch is
// the second refusal path (the declared/rowIds checks still stand).
const plainPkg = join(updateProfile, 'node_modules/dsh-plain-tool')
mkdirSync(plainPkg, { recursive: true })
writeFileSync(join(plainPkg, 'package.json'), JSON.stringify({ name: 'dsh-plain-tool', version: '1.0.0' }, null, 2), 'utf8')
{
  const manifestPath = join(updateProfile, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.dependencies['dsh-plain-tool'] = '^1.0.0'
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
}
await assert.rejects(() => ua.setEnabled('dsh-plain-tool', true), /未声明 bundle patch/, 'dependency without a bundle patch refuses disable')

rmSync(join(here, '../.host-check-tmp/updates'), { recursive: true, force: true })
registryServer.close()

/* ------------------- P1-A: delegation to the host plugin manager -------------------
 * When dsh ships `ctx.pluginManager`, the write verbs go THERE instead of our own
 * pnpm/patch path — the host owns its pinned package manager, its compatibility
 * gate and its build-approval flow. Two things must hold, and neither is
 * observable from a passing gate that only exercises one route:
 *   1. a present manager is actually CALLED, with the right verb and flag polarity;
 *   2. an absent (or partially-shaped) manager falls back to the local path
 *      instead of throwing — sdk-minimal and headless profiles have no manager.
 */
{
  const { pluginManagerOf, pluginManagerHas, delegatedOutcome, isFailureOutcome, DELEGATION_MEMBERS } =
    await import(new URL('../lib/plugin-manager-bridge.js', import.meta.url).href)

  // Pure layer: probing.
  assert.equal(pluginManagerOf({ get: () => undefined }), null, 'a ctx without pluginManager yields null (fallback)')
  assert.equal(pluginManagerOf({ get: () => { throw new Error('cannot get property "pluginManager" without inject') } }), null,
    'a Cordis scope-guard throw reads as "not available", not as a crash')
  assert.equal(pluginManagerHas(null, DELEGATION_MEMBERS.install), false, 'a null service is never delegable')
  assert.equal(pluginManagerHas({ installBundle: () => {} }, DELEGATION_MEMBERS.install), true, 'a fully shaped service is delegable')
  assert.equal(pluginManagerHas({ removeBundle: () => {} }, DELEGATION_MEMBERS.install), false,
    'a service missing the needed verb is not delegable (a partial manager must not fail mid-operation)')

  // Pure layer: outcome normalization + the failure vocabulary.
  const applied = delegatedOutcome({ changed: true, application: 'applied', stage: 'install', target: 'x', version: '2.0.0' }, 'install')
  assert.equal(applied.delegated, true)
  assert.equal(applied.application, 'applied')
  assert.equal(applied.compat, null, 'a delegated install reports no compat verdict (the host already gated it)')
  assert.ok(applied.output.includes('2.0.0'), 'the summary carries the host-reported version')
  assert.equal(isFailureOutcome('applied'), false)
  assert.equal(isFailureOutcome('overridden'), false, 'overridden is a fact to show, not a failure to throw')
  assert.equal(isFailureOutcome('failed'), true)
  assert.equal(isFailureOutcome('cancelled'), true)

  // Service layer: a present manager is called, and the panel answer keeps its shape.
  const delegateProfile = join(here, '../.host-check-tmp/delegate/profile')
  const delegatePkg = join(delegateProfile, 'node_modules/dsh-delegate-tool')
  mkdirSync(delegatePkg, { recursive: true })
  writeFileSync(join(delegatePkg, 'package.json'), JSON.stringify({
    name: 'dsh-delegate-tool', version: '1.0.0',
    dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }, null, 2), 'utf8')
  writeFileSync(join(delegatePkg, 'cordis.patch.yml'), '- insert:\n    - id: delegate-tool\n      name: dsh-delegate-tool\n', 'utf8')
  {
    const manifestPath = join(delegateProfile, 'package.json')
    const manifest = { name: 'delegate-profile', dependencies: {}, dsh: { profile: { bundles: [] } } }
    manifest.dependencies['dsh-delegate-tool'] = '^1.0.0'
    manifest.dsh.profile.bundles.push('dsh-delegate-tool')
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  }

  /** Build a ctx whose pluginManager records its calls. */
  const delegateCtx = (manager) => {
    const auditEntries = []
    const ctx = {
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      baseUrl: pathToFileURL(delegateProfile).href,
      provided: {},
      provide: function (key, service) { this.provided[key] = service },
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
      get: function (seam) {
        if (seam === 'pluginManager') return manager
        return this[seam]
      },
      on: () => () => {},
      typert: { register: () => () => {} },
      workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
      sessionPersistence: { list: async () => [], stat: async () => undefined, open: async () => ({ read: async () => [], close: async () => {} }) },
    }
    return { ctx, auditEntries }
  }

  // (a) setEnabled delegates with the INVERTED flag.
  {
    const calls = []
    const manager = {
      setBundleEnabled: async (name, enabled) => { calls.push({ name, enabled }); return { changed: true, application: 'applied', stage: 'enable', target: name } },
    }
    const { ctx } = delegateCtx(manager)
    apply(ctx, { usageSnapshotIntervalMs: 0 })
    const answer = await ctx.provided.pluginAdmin.setEnabled('dsh-delegate-tool', true)
    assert.equal(calls.length, 1, 'a present pluginManager actually receives the toggle')
    assert.deepEqual(calls[0], { name: 'dsh-delegate-tool', enabled: false },
      'our `disabled: true` maps to the host\'s `enabled: false` (the polarity must not invert silently)')
    assert.equal(answer.ok, true, 'the delegated answer keeps the panel contract (`ok`)')
    assert.equal(answer.state, 'applied', 'and reports the host outcome as `state`')
    assert.ok(Array.isArray(answer.rows), 'and still carries the re-read layer projection (`rows`)')
    assert.equal(answer.delegated, true, 'the answer says it was delegated')
  }

  // (b) A FAILED host outcome throws (the panel must not show success).
  {
    const manager = {
      setBundleEnabled: async (name) => ({ changed: false, application: 'failed', stage: 'enable', target: name, error: { code: 'plugin-manager/x', message: 'nope' } }),
    }
    const { ctx } = delegateCtx(manager)
    apply(ctx, { usageSnapshotIntervalMs: 0 })
    await assert.rejects(() => ctx.provided.pluginAdmin.setEnabled('dsh-delegate-tool', true), /could not disable/,
      'a host `failed` outcome surfaces as an error instead of a fake success')
  }

  // (c) `overridden` does NOT throw: the change applied, something above wins.
  {
    const manager = {
      setBundleEnabled: async (name) => ({ changed: true, application: 'overridden', stage: 'enable', target: name, warnings: ['a higher patch row wins'] }),
    }
    const { ctx } = delegateCtx(manager)
    apply(ctx, { usageSnapshotIntervalMs: 0 })
    const answer = await ctx.provided.pluginAdmin.setEnabled('dsh-delegate-tool', true)
    assert.equal(answer.state, 'overridden', '`overridden` is reported, not thrown')
    assert.ok(answer.output.includes('a higher patch row wins'), 'the host warning rides along in the summary')
  }

  // (d) NO manager → the local patch path still runs (the fallback is real).
  {
    const { ctx } = delegateCtx(null)
    apply(ctx, { usageSnapshotIntervalMs: 0 })
    const answer = await ctx.provided.pluginAdmin.setEnabled('dsh-delegate-tool', true)
    assert.equal(answer.state, 'applied', 'without a host manager the local profile-patch path still applies the toggle')
    assert.equal(answer.delegated, undefined, 'the fallback answer is not marked delegated')
    const patchText = readFileSync(join(delegateProfile, 'cordis.patch.yml'), 'utf8')
    assert.ok(patchText.includes('disabled: true'), 'the fallback really wrote the disable row')
  }

  rmSync(join(here, '../.host-check-tmp/delegate'), { recursive: true, force: true })
}

// resolveNpmRegistry honors the env override.
process.env.npm_config_registry = 'https://registry.example.com'
assert.equal(resolveRegistry(join(here, '..')), 'https://registry.example.com', 'npm_config_registry env override wins')
delete process.env.npm_config_registry
// A profile-local .npmrc registry wins over the user-level one.
const npmrcProfile = join(here, '../.host-check-tmp/npmrc-profile')
mkdirSync(npmrcProfile, { recursive: true })
writeFileSync(join(npmrcProfile, '.npmrc'), 'registry=https://registry.profile-local.example\n', 'utf8')
assert.equal(resolveRegistry(npmrcProfile), 'https://registry.profile-local.example', 'profile-local .npmrc registry is honored')
rmSync(npmrcProfile, { recursive: true, force: true })
// The official default only applies when neither env nor any .npmrc set it;
// the host-check machine configures a mirror, so assert the function returns
// *something* (env- or .npmrc-derived) rather than a hardcoded official URL.
const defaultRegistry = resolveRegistry(join(here, '..'))
assert.ok(typeof defaultRegistry === 'string' && defaultRegistry.startsWith('https://'), 'registry resolution returns a usable URL: ' + defaultRegistry)

// reconcileBundles: bundle detection must NOT depend on the package exporting
// `./package.json`. dsh's own plugin templates (preset/agent-preset
// skills/cordis-plugin-development templates/decoration|templates/mcp) ship
// `dsh.bundle.patch` with an `exports` map that omits it, and the host resolves
// bundles by directory probing for exactly that reason (app-boot profile.ts
// packageDirFromAnchor: "without depending on the package exporting
// './package.json' (require.resolve would need that)"). Plugin-side detection
// via require.resolve('<name>/package.json') threw ERR_PACKAGE_PATH_NOT_EXPORTED
// for those packages, so declaresBundle returned false and the prune loop
// EXCISED a still-installed live bundle from dsh.profile.bundles on the next
// panel write (and the join loop never added it on install).
{
  const { reconcileBundles } = await import(new URL('../lib/plugin-admin.js', import.meta.url).href)
  const probeProfile = join(here, '../.host-check-tmp/bundle-export-profile')
  rmSync(probeProfile, { recursive: true, force: true })
  mkdirSync(join(probeProfile, 'node_modules'), { recursive: true })
  const writeBundlePkg = (name) => {
    const dir = join(probeProfile, 'node_modules', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name, version: '1.0.0', type: 'module',
      // exports map deliberately omits "./package.json" — the template shape.
      exports: { '.': './index.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2), 'utf8')
  }
  writeBundlePkg('dsh-hidden-exports')
  writeBundlePkg('dsh-hidden-join')
  writeFileSync(join(probeProfile, 'package.json'), JSON.stringify({
    dependencies: { 'dsh-hidden-exports': '^1.0.0', 'dsh-hidden-join': '^1.0.0' },
    dsh: { profile: { bundles: ['dsh-hidden-exports'] } },
  }, null, 2), 'utf8')
  reconcileBundles(probeProfile)
  const reconciled = JSON.parse(readFileSync(join(probeProfile, 'package.json'), 'utf8'))
  assert.ok(reconciled.dsh.profile.bundles.includes('dsh-hidden-exports'),
    'a bundle whose exports omits ./package.json is NOT pruned from dsh.profile.bundles')
  assert.ok(reconciled.dsh.profile.bundles.includes('dsh-hidden-join'),
    'the join loop adds such a bundle when it is a dependency but not yet listed')
  rmSync(probeProfile, { recursive: true, force: true })
}

// reconcileBundles: the Host platform gate (host parity — the plugin-manager's
// reconcile runs assertBundlePlatform before a new dependency joins, and
// app-boot's loadProfileDirectory SKIPS an unsupported bundle at every start).
// Without the gate, a deployment without pluginManager installs a
// `platforms: ['linux']` bundle on win32: the panel collects it and shows
// "enabled" while the next host start skips the layer — opposite truths. Host
// assertBundlePlatform semantics (bundle-platform.ts): field omitted = every
// platform; non-array / empty / non-Node-name entries = malformed (throws);
// names compare exactly (lowercase Node platform strings).
{
  const mod = await import(new URL('../lib/plugin-admin.js', import.meta.url).href)
  const platformProfile = join(here, '../.host-check-tmp/bundle-platform-profile')
  rmSync(platformProfile, { recursive: true, force: true })
  mkdirSync(join(platformProfile, 'node_modules'), { recursive: true })
  const writePlatformPkg = (name, platforms) => {
    const dir = join(platformProfile, 'node_modules', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name, version: '1.0.0', type: 'module',
      dsh: { bundle: { patch: './cordis.patch.yml', ...(platforms === undefined ? {} : { platforms }) } },
    }, null, 2), 'utf8')
  }
  writePlatformPkg('dsh-platform-ok', [process.platform])
  writePlatformPkg('dsh-linux-only', ['linux'])
  writeFileSync(join(platformProfile, 'package.json'), JSON.stringify({
    dependencies: { 'dsh-platform-ok': '^1.0.0', 'dsh-linux-only': '^1.0.0' },
    dsh: { profile: { bundles: [] } },
  }, null, 2), 'utf8')
  const outcome = mod.reconcileBundles(platformProfile)
  const platformReconciled = JSON.parse(readFileSync(join(platformProfile, 'package.json'), 'utf8'))
  assert.ok(!platformReconciled.dsh.profile.bundles.includes('dsh-linux-only'),
    'a bundle whose platforms exclude the running Host is NOT collected')
  assert.ok(platformReconciled.dsh.profile.bundles.includes('dsh-platform-ok'),
    'a bundle declaring the running platform still joins')
  assert.deepEqual(outcome.unsupported,
    [`dsh-linux-only: Bundle supports Host platforms linux; the DSH Host is running ${process.platform}`],
    'the refusal carries the host-same UnsupportedBundlePlatformError sentence')
  assert.equal(
    mod.activationRejectionDiagnostic(outcome.unsupported),
    `\ndsh: bundle activation rejected: dsh-linux-only: Bundle supports Host platforms linux; the DSH Host is running ${process.platform}\ndsh: installed dependencies remain; bundle selection is unchanged. Use a supported Host or remove the unwanted dependencies with 'dsh plugin remove <package>'.\n`,
    'the install result carries the host-same bundle-activation-rejected diagnostic',
  )
  // A platform-unsupported bundle that somehow got listed earlier stays
  // listed (host reconcile keeps existing entries; startup skips them) —
  // the gate fires at JOIN time only.
  writeFileSync(join(platformProfile, 'package.json'), JSON.stringify({
    dependencies: { 'dsh-platform-ok': '^1.0.0', 'dsh-linux-only': '^1.0.0' },
    dsh: { profile: { bundles: ['dsh-linux-only'] } },
  }, null, 2), 'utf8')
  const keepOutcome = mod.reconcileBundles(platformProfile)
  const keepReconciled = JSON.parse(readFileSync(join(platformProfile, 'package.json'), 'utf8'))
  assert.ok(keepReconciled.dsh.profile.bundles.includes('dsh-linux-only'),
    'an already-listed bundle is not pruned by the join-time gate (host reconcile keeps existing entries)')
  assert.deepEqual(keepOutcome.unsupported, [], 'no new denial for an already-listed bundle')
  rmSync(platformProfile, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// Regression vectors for the review-fix pure helpers: semver prerelease
// ordering, YAML inline-comment stripping, the frontmatter closing delimiter,
// and the probe env's proxy overlay trigger.
// ---------------------------------------------------------------------------

// compareSemver: prerelease segments compare numerically (rc.10 > rc.9),
// numeric sorts below alphanumeric, releases outrank prereleases, and build
// metadata is ignored.
assert.ok(compareSemver('1.0.0-rc.10', '1.0.0-rc.9') > 0, 'prerelease numeric segments compare numerically')
assert.ok(compareSemver('1.0.0-rc.9', '1.0.0-rc.10') < 0, 'prerelease ordering is antisymmetric')
assert.ok(compareSemver('1.0.0-rc.1', '1.0.0-alpha') > 0, 'numeric prerelease segment sorts below alphanumeric')
assert.ok(compareSemver('1.0.0', '1.0.0-rc.1') > 0, 'release outranks its prerelease')
assert.equal(compareSemver('1.0.0-rc.1+sha.abc', '1.0.0-rc.1'), 0, 'build metadata is ignored')
assert.ok(compareSemver('1.0.0-rc', '1.0.0-rc.1') < 0, 'fewer prerelease identifiers sort lower')
assert.ok(compareSemver('1.2.3', '1.2.4') < 0 && compareSemver('2.0.0', '1.9.9') > 0, 'core triple ordering unchanged')

// yamlScalar: a ` #` outside a quoted run starts a comment; `#` glued to text
// stays literal; the parse paths (number / boolean / quoted) are untouched.
const { yamlScalar } = await import(new URL('../lib/patch-utils.js', import.meta.url).href)
assert.equal(yamlScalar('pkg # hand note'), 'pkg', 'trailing YAML comment is stripped')
assert.equal(yamlScalar('https://example.com/x#frag'), 'https://example.com/x#frag', '# without leading whitespace stays literal')
assert.equal(yamlScalar('"a # b" # note'), 'a # b', 'comment after a quoted scalar is stripped, quoted # kept')
assert.equal(yamlScalar('42'), 42, 'number path unchanged')
assert.equal(yamlScalar('true'), true, 'boolean path unchanged')
assert.equal(yamlScalar("'unterminated"), "'unterminated", 'unterminated quote returns the raw text')
// Escaped quotes inside a double-quoted run: the plugin writes strings via
// JSON.stringify, so `\"` is the common shape — the scanner must not treat
// it as the closing quote (a ` #` between the misjudged boundaries used to
// truncate the value on read-back, and a panel edit then persisted it).
assert.equal(
  yamlScalar('"Use \\"cmd --flag # comment\\" syntax"'),
  'Use "cmd --flag # comment" syntax',
  'escaped quotes inside a double-quoted scalar survive, the inner # is not a comment',
)
assert.equal(yamlScalar('"a \\"b"'), 'a "b', 'escaped quote unescapes through the JSON path')
assert.equal(yamlScalar("'C:\\tools\\x' # note"), 'C:\\tools\\x', 'single-quoted backslashes stay literal, trailing comment stripped')

// parseCommandFrontmatter: the closing delimiter must be EXACTLY `---` — a
// `----` line inside the frontmatter must not truncate it early.
const { parseCommandFrontmatter } = await import(new URL('../lib/project-agents.js', import.meta.url).href)
const tricky = '---\nname: x\ndescription: d\n----\nstill: frontmatter\n---\n\nbody text'
const parsedTricky = parseCommandFrontmatter(tricky)
assert.ok(parsedTricky !== undefined, 'frontmatter with an inner ---- line still parses')
assert.equal(parsedTricky.data.name, 'x', 'frontmatter fields survive the inner ---- line')
assert.equal(parsedTricky.data.still, 'frontmatter', 'the real closing delimiter is the exact --- line')
assert.equal(parsedTricky.body, 'body text', 'body starts after the exact --- delimiter')
const parsedPlain = parseCommandFrontmatter('---\ndescription: hello\n---\n\nprompt body')
assert.equal(parsedPlain.data.description, 'hello', 'plain frontmatter unchanged')
assert.equal(parsedPlain.body, 'prompt body', 'plain body unchanged')
assert.equal(parseCommandFrontmatter('---\nname: x\n'), undefined, 'missing closing delimiter is still rejected')

// scrubbedProbeEnv: a user-exported proxy activates NODE_USE_ENV_PROXY=1 the
// way dsh's proxyEnvironmentForChild overlay does; without one it stays off.
const PROXY_KEYS = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
const savedProxyEnv = PROXY_KEYS.map((key) => [key, process.env[key]])
const savedNodeUseEnvProxy = process.env.NODE_USE_ENV_PROXY
try {
  for (const key of PROXY_KEYS) delete process.env[key]
  delete process.env.NODE_USE_ENV_PROXY
  assert.equal(scrubbedProbeEnv(undefined).NODE_USE_ENV_PROXY, undefined, 'no proxy exported → no overlay')
  process.env.HTTP_PROXY = 'http://127.0.0.1:7890'
  assert.equal(scrubbedProbeEnv(undefined).NODE_USE_ENV_PROXY, '1', 'proxy exported → NODE_USE_ENV_PROXY=1')
  delete process.env.HTTP_PROXY
  process.env.all_proxy = 'socks5://127.0.0.1:1080'
  assert.equal(scrubbedProbeEnv(undefined).NODE_USE_ENV_PROXY, '1', 'lower-case ALL_PROXY triggers the overlay too')
  delete process.env.all_proxy
  assert.equal(scrubbedProbeEnv({ HTTPS_PROXY: 'http://p' }).HTTPS_PROXY, 'http://p', 'entry-level env survives the scrub')
} finally {
  for (const [key, value] of savedProxyEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (savedNodeUseEnvProxy === undefined) delete process.env.NODE_USE_ENV_PROXY
  else process.env.NODE_USE_ENV_PROXY = savedNodeUseEnvProxy
}

/* ---------- Phase E3: the panel switch row is fail-loud ------------------ */
// The browser half cannot read the profile config, so it asks the host for this
// row at mount. A typo must stop the mount (an inert switch is worse than none).
{
  const { resolvePluginConfig } = await import(new URL('../lib/index.js', import.meta.url).href)
  const { PANEL_IDS, PANEL_STATES } = await import(new URL('../lib/panel-ids.js', import.meta.url).href)
  assert.equal(PANEL_IDS.length, 7, 'seven switchable panels')
  assert.deepEqual([...PANEL_STATES], ['auto', 'on', 'off'], 'three states, auto first')
  assert.deepEqual(resolvePluginConfig({}).panels, {}, 'absent means every panel is auto')
  assert.deepEqual(
    resolvePluginConfig({ panels: { mcp: 'off', extensions: 'on' } }).panels,
    { mcp: 'off', extensions: 'on' },
    'explicit switches survive resolution',
  )
  assert.throws(() => resolvePluginConfig({ panels: { nope: 'off' } }), /not a panel id/, 'unknown panel id fails the mount')
  assert.throws(() => resolvePluginConfig({ panels: { mcp: 'maybe' } }), /must be one of/, 'unknown state fails the mount')
  assert.throws(() => resolvePluginConfig({ panels: ['mcp'] }), /must be a mapping/, 'a list is not a mapping')
  // `installScripts` rides the same fail-loud contract: a typo must not silently
  // leave a policy at its default, because this one decides whether a
  // dependency's prepare script runs on the operator's machine.
  assert.equal(resolvePluginConfig({}).installScripts, 'registry-only', 'the default refuses remote specs before pnpm starts')
  for (const value of ['deny', 'local-only', 'allow']) {
    assert.equal(resolvePluginConfig({ installScripts: value }).installScripts, value, value + ' is accepted')
  }
  assert.throws(
    () => resolvePluginConfig({ installScripts: 'never' }),
    /installScripts must be one of/,
    'an unknown policy fails the mount instead of silently allowing scripts',
  )
  assert.throws(() => resolvePluginConfig({ installScripts: false }), /installScripts must be one of/, 'a boolean is not a policy')
  const advertised = await fakeCtx.provided.pluginAdmin.panels()
  assert.deepEqual(advertised, { panels: {} }, 'the mounted service reports the resolved switch map')
}

/* ---------- Phase F3: privileged actions reach the audit trail ------------ */
// Mounted through the real apply(): this is the WIRING check (the module
// contract lives in scripts/verify-audit-log.mjs). cronAdmin/upsert writes
// only into the temp $DSH_HOME, so the probe leaves the repo untouched.
{
  const auditFile = join(chaHome, 'admin-audit.jsonl')
  const cronAdmin = fakeCtx.provided.cronAdmin
  assert.ok(cronAdmin !== undefined, 'cronAdmin service provided for the audit probe')
  const before = existsSync(auditFile) ? readFileSync(auditFile, 'utf8') : ''
  await cronAdmin.upsert({ id: 'host-check-audit', cron: '0 9 * * *', action: { mode: 'steer', sessionId: 'audit-probe' }, promptTemplate: 'audit probe' })
  await assert.rejects(() => cronAdmin.upsert({ id: 'host-check-audit-bad', cron: 'not a cron', action: { mode: 'steer', sessionId: 'audit-probe' } }))
  const added = readFileSync(auditFile, 'utf8').slice(before.length).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  assert.ok(added.some((entry) => entry.action === 'cronAdmin/upsert' && entry.ok === true), 'the accepted action is in the trail')
  assert.ok(added.some((entry) => entry.action === 'cronAdmin/upsert' && entry.ok === false), 'the rejected action is in the trail too')
  assert.ok(added.every((entry) => entry.pid === process.pid), 'every entry carries the writing pid')
  const trail = await fakeCtx.provided.pluginAdmin.auditLog()
  assert.ok(Array.isArray(trail.entries) && trail.entries.length > 0, 'pluginAdmin/auditLog returns entries')
  assert.equal(trail.entries[0].action, 'cronAdmin/upsert', 'the reader answers newest first')
  assert.ok(String(trail.path).endsWith('admin-audit.jsonl'), 'the reader names the file it read')
  // The file may carry entries from earlier probes in this run, so assert against
  // what THIS probe wrote rather than the whole trail.
  assert.ok(trail.count >= added.length, 'the reader reports a trail size covering the new entries')
}

/* ------- mount-time lazy profileDir: a baseUrl-less host still mounts ------
 * lib/index.js's mountSurface contract: a host without ctx.baseUrl only loses
 * the profile WRITES — the whole RPC surface still registers (the comment
 * above cachedProfileDir promises exactly this shape). overlay / mcp / plugin
 * / command-hook / webhook admin each used to resolve profileDirOf(ctx.baseUrl)
 * eagerly in their apply(), so one missing baseUrl threw inside the
 * `ctx.inject(['typert'], …)` callback and took down the ENTIRE surface.
 * Now every one of the five resolves lazily on first use, and the failure is
 * the named `profileDirUnavailable` error — the same presentation as a
 * seam-missing requireSeam error — surfaced by the first profile-dependent
 * RPC instead of the mount.
 */
{
  // (c) the resolver itself: a missing/blank/non-string anchor is a NAMED
  // error. The old tail did `String(undefined)` = 'undefined' → dirname '.' →
  // when the process cwd happened to hold a package.json, profileDirOf
  // silently returned '.' as the profile directory and subsequent patch
  // writes landed in whatever project the host was started from.
  const { profileDirOf } = await import(new URL('../lib/patch-utils.js', import.meta.url).href)
  assert.throws(() => profileDirOf(undefined), /profileDirUnavailable/, 'a missing anchor is the named error')
  assert.throws(() => profileDirOf(null), /profileDirUnavailable/, 'a null anchor is the named error')
  assert.throws(() => profileDirOf(42), /profileDirUnavailable/, 'a non-string anchor is the named error')
  assert.throws(() => profileDirOf('   '), /profileDirUnavailable/, 'a blank anchor is the named error')
  assert.throws(() => profileDirOf(''), /profileDirUnavailable/, 'an empty anchor is the named error')

  // (a) apply() on a ctx with NO baseUrl must not throw, and the typert
  // surface must register IN FULL — the shape the mountSurface comment promises.
  const noBaseRegistrations = []
  const noBaseCtx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    // deliberately NO baseUrl — the CLI/headless shape this contract exists for
    provided: {},
    provide: function (key, service) { this.provided[key] = service },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') globalEffectDisposers.push(d); return d },
    get: function (name) { return this[name] },
    on: () => () => {},
    commands: { register: () => () => {} },
    // Own collector: the registry emulated at the top of this script admits one
    // registration per package per process, and the earlier mount already took it.
    typert: { register: (descriptor) => { noBaseRegistrations.push(descriptor); return () => {} } },
    workspaceRegistry: { list: () => [], archivedSessionIds: [], unarchiveSession: async () => {} },
    sessionPersistence: { list: async () => [], stat: async () => undefined, open: async () => ({ read: async () => [], close: async () => {} }) },
    subagents: { list: () => [] },
  }
  assert.doesNotThrow(() => apply(noBaseCtx), 'a mount without baseUrl must not throw (the mountSurface lazy contract)')
  assert.equal(noBaseRegistrations.length, 1, 'the baseUrl-less mount still registers one descriptor')
  assert.deepEqual(
    [...new Set(noBaseRegistrations[0].invocations.map((i) => i.namespace))].sort(),
    ['commandHookAdmin', 'cronAdmin', 'fsAdmin', 'mcpAdmin', 'overlayAdmin', 'pluginAdmin', 'projectAdmin', 'sessionAdmin', 'webhookAdmin', 'workflowAdmin', 'workspaceAdmin'],
    'the baseUrl-less mount registers the FULL eleven-namespace surface',
  )

  // (b) the first profile-dependent RPC reports the named gap instead of
  // crashing: the thrown named error propagates exactly like the seam-missing
  // requireSeam errors do (typert gateway → error envelope → client toast).
  await assert.rejects(() => noBaseCtx.provided.overlayAdmin.status(), /profileDirUnavailable/, 'overlayAdmin.status reports the named gap')
  await assert.rejects(() => noBaseCtx.provided.pluginAdmin.list(), /profileDirUnavailable/, 'pluginAdmin.list reports the named gap')
  await assert.rejects(() => noBaseCtx.provided.mcpAdmin.list(), /profileDirUnavailable/, 'mcpAdmin.list reports the named gap')
  await assert.rejects(async () => noBaseCtx.provided.commandHookAdmin.listHooks(), /profileDirUnavailable/, 'commandHookAdmin.listHooks reports the named gap')
  // webhookAdmin's LIST reads profileDir best-effort (a swallowed probe: the
  // rules list itself never needed the profile) — the WRITE path is what must
  // report the named gap.
  await assert.rejects(() => noBaseCtx.provided.webhookAdmin.runtimeInstall(), /profileDirUnavailable/, 'webhookAdmin.runtimeInstall reports the named gap')
}

// Release every mounted command-hook fs.watch before removing the temp
// home, and restore the developer's real DSH_HOME.
for (const dispose of globalEffectDisposers) {
  try { dispose() } catch { /* teardown is idempotent per contract */ }
}
delete process.env.DSH_HOME
// CI 的冷文件系统（杀毒/索引器短持新建文件句柄）会让 recursive rmdir 以
// ENOTEMPTY/EBUSY 告终——与 patch-utils 的 atomicRename 重试同类。有界重试 +
// 递增退避；重试耗尽仍失败则如实上抛（附带目录清单便于定位迟到者）。
{
  const hostCheckTmp = join(here, '../.host-check-tmp')
  const listLeftovers = (dir, out, depth) => {
    if (depth > 4 || out.length >= 40) return
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (out.length >= 40) return
      const full = join(dir, entry.name)
      out.push((entry.isDirectory() ? 'd ' : 'f ') + full)
      if (entry.isDirectory()) listLeftovers(full, out, depth + 1)
    }
  }
  // 摘除残留的 symlink/junction 条目：指向远程/受管目标的 junction 在 CI 上
  // 曾让 rmSync 的常规遍历整体失败（条目本身删不掉 → 根目录永远 ENOTEMPTY），
  // unlinkSync 直接摘 reparse 点、不触及目标。
  const sweepLinks = (dir, depth) => {
    if (depth > 4) return
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      // readdir 的 Dirent 不解码 reparse 标记：junction 报成 isDirectory()，
      // 必须 lstat 才认得出 symlink——只看 Dirent 的 sweep 会递归「进」junction
      // 而永远摘不掉它（rmSync 的树遍历同理，这就是 ENOTEMPTY 持久存在的原因）。
      let isLink = entry.isSymbolicLink()
      if (!isLink && !entry.isFile()) {
        try { isLink = lstatSync(full).isSymbolicLink() } catch { /* vanished */ }
      }
      if (isLink) {
        try { unlinkSync(full) } catch { /* leave it for the listing */ }
      } else if (entry.isDirectory()) {
        sweepLinks(full, depth + 1)
      }
    }
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      rmSync(hostCheckTmp, { recursive: true, force: true })
      break
    } catch (error) {
      const code = error !== null && typeof error === 'object' ? String(/** @type {any} */ (error).code ?? '') : ''
      if (attempt >= 8 || !['ENOTEMPTY', 'EBUSY', 'EPERM', 'EACCES'].includes(code)) {
        // 重试耗尽：列出残留（含逐条 unlink 的失败原因）并**降级为告警**——
        // 部分 runner 对指向管理共享的 junction 拒绝 unlink（EPERM），那是环境
        // 限制而不是被测代码的缺陷；瞬态 CI 工作区留一个已知不可删的探针，
        // 严格优于让整条闸门变红。本机可删时此处不会走到。
        const leftovers = []
        try { listLeftovers(hostCheckTmp, leftovers, 0) } catch { /* the tree may have vanished between the rm and the listing */ }
        const why = []
        for (const leftover of leftovers) {
          const path = leftover.replace(/^[df] /, '')
          try { unlinkSync(path); why.push(path + ' (unlinked on inspection)') } catch (e) { why.push(path + ' (unlink: ' + String(/** @type {any} */ (e).code ?? e) + ')') }
        }
        console.warn(`  (warn: host-check cleanup could not fully remove ${hostCheckTmp} after ${attempt} attempt(s) — ${error instanceof Error ? error.message : String(error)}` + (why.length > 0 ? '; leftovers: ' + why.join(' | ') : '') + ')')
        break
      }
      sweepLinks(hostCheckTmp, 0)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * attempt)
    }
  }
}

// The packaged manifest must still round-trip (apply() read it for pluginAdmin).
const pkg = JSON.parse(readFileSync(join(here, '../package.json'), 'utf8'))
assert.equal(pkg.name, 'dsh-plugin-admin')

console.log('host-check OK: targeted detach on delete; derived-layout log removal; standard-layout fail-loud; unmaterialized no-op; archived-set cleanup; JSON-safe workspace mapping; operand allowlist; localSpecPath classification; layout encoder vectors; archive existence validation; list() summary-cache reuse + delete eviction; persistence read-failure visibility; registry + persistence mount probes (deferred to first use); config row fail-loud; read() wrapper shape + drift visibility; became-live guard; mcpAdmin list/upsert/remove round-trip; concurrent upsert serialization; closeSession handle-capture dispose; no-handle fail-closed; non-live close = delete; agents-after-mount lazy capture recovers the online close; usage-ledger retention (deleted session keeps its tokens) + background sweep (records without a dashboard read) + live event observer (short sessions, no read needed) + official tokenUsage projection outranks the log fold (and an all-zero projection does not); pluginAdmin.checkUpdates registry stub + skip rules + registry resolution; commandHookAdmin unified descriptor (11 invocations) + service provided; semver prerelease ordering; yamlScalar inline-comment strip; frontmatter exact closing delimiter; probe env proxy overlay trigger; reconcileBundles keeps bundles whose exports omit ./package.json (prune loop does not excise them, join loop still adds them); platform gate refuses bundles whose dsh.bundle.platforms exclude the running Host (host-same diagnostic); requireSeamMembers passes present non-function members and throws the named error on access to genuinely absent ones; computeFileStats degrades a persistence stat throw to the payload error shape (missing stays false)')

// Exit explicitly once every assertion has passed. A probe above can leave a
// timer or watcher handle alive (the usage-ledger sweep, a fake registry's
// retry clock); none of them can affect a verdict already printed, but Node
// would otherwise wait on them and the gate step would hang until the runner's
// timeout — reading as "host-check never finishes" instead of a green step.
// The assertion phase is complete at this point, so a hard exit cannot mask a
// failure: a thrown assertion would have exited before reaching here.
process.exit(0)
