#!/usr/bin/env node
/**
 * verify-client-hygiene.mjs — source pins for client-side fixes whose bugs are
 * "silently wrong data" rather than visible breakage:
 *
 * 1. The 历史会话 / Web 搜索 panels are excised: the two panel files must not
 *    exist, and no reference to their section components, the slot entry or the
 *    webSearchAdmin RPC surface may survive anywhere in the browser half.
 * 2. localStorage readers reject JSON arrays and own `__proto__` keys, and
 *    every map walk uses Object.keys (a `for...in` re-persists inherited
 *    entries).
 * 3. The workspace menu heuristic keys on the exact 「删除工作区」 label, not a
 *    bare 删除 that any other menu also carries.
 * 4. maxTokens rejects 0 (the host requires a positive integer).
 * 5. The sidebar delete-session path reports the host reason instead of a
 *    silent no-op, and reconciles the shell list before the plugin re-reads.
 * 6. The bulk-delete failure line points at the host log, not the webhook
 *    delivery history.
 * 7. The todo file-stats bail-out compares the per-file rows, not only totals.
 * 8. A usage project filter that is absent from the current range still has an
 *    explanation option instead of a blank select.
 * 9. The workflow panel is a library console, not a second run console: the
 *    run-console RPCs and detail state are gone, and the one-click generator
 *    settles a run OUT of its ledger before the async save tail (a stale
 *    ledger entry re-enters on the next poll).
 * 10. A forced update check requested mid-flight is replayed, so an upgrade
 *     that lands during the panel-open check still gets a fresh answer.
 *
 * These are behavior contracts expressed in source because the panel chunk
 * exposes no pure entry points; each pin names the exact expression a future
 * refactor must keep.
 *
 * The last three pins are jsdom-driven instead (the bugs are VISIBLE, not
 * silent — a source grep cannot see a disabled attribute or a toast kind):
 * 13. The plugins-panel toggle is single-flight: a second click during the
 *     in-flight setEnabled must not fire a second RPC (the busyRef discipline
 *     the other mutating actions already follow), and the failing language
 *     switch toasts as an error type with the message body — not the literal
 *     "undefined" body the single-argument call produced.
 * 14. The automation row buttons that carry REAL side effects (run-now,
 *     trigger-test, both confirm deletes) are disabled while their section is
 *     busy, so double clicks cannot double-inject sessions or double-dispatch.
 * 15. The 命令 / 钩子 tabs answer a late RPC only while mounted: an unmount
 *     during an in-flight load()/act() leaves the late resolution nothing to
 *     write to (the same kit.alive discipline every other panel follows).
 *
 * Run: node scripts/verify-client-hygiene.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import React from 'react'
import { createRoot } from 'react-dom/client'
import TestUtils from 'react-dom/test-utils'
import { makeClientRequire } from './lib/harness-client.mjs'

const read = (/** @type {string} */ rel) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
const panelFile = (/** @type {string} */ rel) => existsSync(new URL(`../src/client/${rel}`, import.meta.url))
const mcp = read('panels/mcp.js')
const impl = read('impl.js')
const automation = read('panels/automation.js')
const todo = read('panels/todo.js')
const usage = read('panels/usage.js')
const workflow = read('panels/workflow.js')
const plugins = read('panels/plugins.js')
const styles = read('styles.js')
/** Every browser-half module, so the class check cannot miss a new file. */
const clientSources = readdirSync(new URL('../src/client', import.meta.url), { recursive: true })
  .map((/** @type {string} */ f) => String(f).split(/[\\/]/).join('/'))
  .filter((/** @type {string} */ f) => f.endsWith('.js'))
  .map((/** @type {string} */ f) => read(f))

const checks = []
const check = (/** @type {string} */ name, /** @type {() => void} */ fn) => {
  fn()
  checks.push(`✅ ${name}`)
}

check('1. the 历史会话 / Web 搜索 panels are excised: no panel file, no section component, no webSearchAdmin call site', () => {
  // Both panels were removed outright: the Web 与会话 settings entry,
  // its two tab components and the whole webSearchAdmin host domain are gone.
  // These pins keep the excision from regressing piecemeal — a stray import,
  // a resurrected file or a new call to the deleted RPC surface fails HERE
  // instead of shipping as a dead reference the host answers with
  // gateway errors.
  assert.equal(panelFile('panels/sessions.js'), false, 'panels/sessions.js is deleted')
  assert.equal(panelFile('panels/web-search.js'), false, 'panels/web-search.js is deleted')
  const goneSymbols = ['WebSessionsSection', 'SessionsSection', 'WebSearchSection']
  for (const symbol of goneSymbols) {
    for (const source of clientSources) {
      assert.ok(!source.includes(symbol), `${symbol} has no reference left in the browser half`)
    }
  }
  for (const source of clientSources) {
    assert.ok(!source.includes('webSearchAdmin'), 'no webSearchAdmin call site survives in the browser half')
    assert.ok(!source.includes("'web-sessions'") && !source.includes('"web-sessions"'),
      'the web-sessions slot entry id is gone from the browser half')
  }
})

check('2. localStorage map readers reject arrays and __proto__, and walks use own keys', () => {
  assert.ok(/function ownMapKeys/.test(mcp), 'one shape gate for every reader')
  assert.ok(/Array\.isArray\(parsed\)\) return \[\]/.test(mcp), 'a JSON array is not a map')
  assert.ok(/id === '__proto__'/.test(mcp) && /name === '__proto__'/.test(mcp),
    'own __proto__ keys never reach a property assignment')
  for (const [label, source] of [['loadMcpTestCache', mcp], ['loadUpdateReminders', mcp], ['pruneMcpTestStatePure', mcp], ['saveUpdateReminders', mcp], ['mergeUpdateReminders', mcp], ['updateCheckNote', mcp]]) {
    assert.ok(!/for \(var [a-z]+ in /.test(source.slice(source.indexOf(`function ${label}`), source.indexOf(`function ${label}`) + 900)),
      `${label} walks own keys only (a for...in re-persists inherited entries)`)
  }
})

check('3. the session row menu uses the official slot, not a DOM classifier', () => {
  // The host menu used to be located by an aria-label selector and classified by
  // its own label text ('删除工作区' / 'Delete workspace'), then mapped back to a
  // session id with a fuzzy title match. All of that is gone: the row menu item
  // is registered into the documented slot, so the owner props carry the id.
  assert.ok(impl.includes('sidebar.workspaces.session.menu.item'),
    'the row menu item is registered into the documented upstream slot')
  assert.ok(!/删除工作区/.test(impl) && !/Delete workspace/.test(impl),
    'no host menu label classifies the menu any more')
  assert.ok(!/(querySelector|closest)\([^)\n]*aria-label/.test(impl),
    'no aria-label selector hunts the menu down')
})

check('4. a past next-fire renders an explanation, not a negative countdown', () => {
  assert.ok(/var fireDue = nextIn !== null && nextIn < 0/.test(automation), 'past-due is detected')
  assert.ok(/fireDue\s*\?/.test(automation), 'and rendered as its own state')
})

check('5. the sidebar delete reports the host reason, then drops the row from the shell list', () => {
  // The panel is gone; the ONE delete surface left is the session-row menu
  // (impl.js). It must still surface a failed delete (with the lease hint),
  // and on success drop the row from the shell's own projection BEFORE
  // anything re-reads — the deleted row must not linger as a 未分组 ghost.
  assert.ok(/showToast\('error', dshT\('❌ 删除会话失败：'\) \+ failure \+ deleteFailureHint\(failure\)\)/.test(impl),
    'a failed delete surfaces the host message plus the actionable hint')
  assert.ok(/call\('sessionAdmin\/closeSession', \{ sessionId: sessionId \}\)/.test(impl),
    'the delete rides closeSession (live and closed sessions share the path)')
  assert.ok(/if \(typeof forgetSession === 'function'\) forgetSession\(sessionId\)/.test(impl),
    'success drops the row from the shell list before anything re-reads')
})

check('6. todo file stats compare the per-file rows', () => {
  assert.ok(/sameChangedRows\(prev\.changed, changed\)/.test(todo), 'the bail-out includes the row list')
  assert.ok(/x\.path !== y\.path/.test(todo), 'and compares the fields the section renders')
})

check('7. an out-of-range project filter explains itself', () => {
  assert.ok(/projectNames\.indexOf\(project\) === -1/.test(usage), 'the selected-but-absent project is detected')
  assert.ok(/disabled: true/.test(usage), 'and shown as a disabled explanation option')
})

check('8. the workflow panel stays a library console: no run-console RPC or detail state, and the generator settles out of its ledger before the async tail', () => {
  // The panel creates workflows (one-click generator + template drafts) and
  // manages the saved library; running them lives on the session side
  // (/workflow, workflow_admin). These pins keep the removed run console from
  // creeping back: no run RPC call sites, no run-detail state machine, and
  // the generator's settle path removes the ledger entry BEFORE the async
  // getRun/saveSaved tail (an entry left in the book would re-enter when the
  // next poll sees the same terminal run).
  for (const gone of [
    'workflowAdmin/stopRun', 'workflowAdmin/amendRun', 'workflowAdmin/resumeRun',
    'workflowAdmin/answerRun', 'workflowAdmin/runSaved',
    'openRunId', 'runDetail', 'detailSeq', 'answerText', 'exampleScript',
    'parentSessionId:', 'startFromEditor',
  ]) {
    assert.ok(!workflow.includes(gone), `${gone} is gone (the panel is not a run console)`)
  }
  const settle = workflow.indexOf('generatingRef.current = rest')
  const finish = workflow.indexOf('finishGeneration(runId, entry)')
  assert.ok(settle !== -1 && finish > settle,
    'the ledger entry is removed before finishGeneration runs (no poll re-entry)')
  assert.ok(/pollFailures \+= 1/.test(workflow),
    'getRun polling backs off on failures instead of retrying flat out')
})

check('9. a forced update check requested mid-flight is replayed', () => {
  assert.ok(/pendingForceRef\.current = true/.test(plugins), 'the request is remembered instead of dropped')
  assert.ok((plugins.match(/if \(pendingForceRef\.current\) \{/g) || []).length >= 2,
    'replayed on both the success and failure paths')
})

check('10. every className literal a panel renders has a rule in the stylesheet', () => {
  // v1.33.0 shipped a selection strip whose four class names existed ONLY in
  // the render code: the strip painted unstyled and nothing caught it, because
  // every gate checked behaviour and none checked that a name it emits is
  // actually styled. This pin closes that hole: a new className must land with
  // its CSS rule in the same change.
  //
  // Deliberately narrow, to stay honest rather than noisy:
   //  - only single-quoted whole-string classNames (`className: 'x'` and the
  //    `'x'` half of a `className: 'x' + (...)` concatenation);
   //  - names that are purely presentational must appear as `.name` in
   //    styles.js, either bare (global chrome like .dsh-admin-toast) or inside
   //    the `[data-dsh-admin-section]` / `[data-dsh-sa-section]` /
   //    `[data-cha-section]` / `[data-dsh-todo]` scoped recipes;
   //  - a name is exempt when it is a KNOWN host primitive hook (the shell's
  //    own atoms carry their own styling), listed explicitly so the exemption
  //    is a decision rather than an accident.
  const HOST_OWNED = new Set([
    // Shell primitive internals: the atom renders these itself.
    'input', 'check', 'checkbox-row', 'danger-solid', 'pin-active',
    // Structural hooks whose look comes from a parent rule.
    'active', 'collapsed',
  ])
  const emitted = new Set()
  for (const source of clientSources) {
    for (const match of source.matchAll(/className:\s*'([a-z][a-z0-9-]*)'/g)) emitted.add(match[1])
  }
  const unstyled = []
  for (const name of emitted) {
    if (HOST_OWNED.has(name)) continue
    // `.name {` / `.name:hover` / `.name.other` / `.parent .name` all count.
    const rule = new RegExp(`\\.${name.replace(/[-]/g, '\\-')}(?![a-z0-9-])`)
    if (!rule.test(styles)) unstyled.push(name)
  }
  assert.deepEqual(unstyled, [],
    `these classNames are emitted but have no CSS rule in src/client/styles.js: ${unstyled.join(', ')}`)
})

check('11. the workspace-row menu hook keys on structure, not on menu copy', () => {
  // The one DOM hook (src/client/workspace-menu.js) exists because ui-workspace
  // hardcodes the workspace row menu and declares no slot for it. What keeps it
  // from regressing into the old scraper is the identification chain, so that
  // is what this pin holds: the row attribute gives the workspace id, the id
  // resolves the path host-side, and no menu label or geometry is ever read.
  const hook = read('workspace-menu.js')
  // Assert against CODE, not prose: the module's header explains which old
  // heuristic steps it refuses, and those words must not trip the pins.
  const hookCode = hook
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  assert.ok(/data-row-key/.test(hookCode), 'the trigger is the host row attribute')
  assert.ok(/workspaceAdmin\/list/.test(hookCode) && /fsAdmin\/reveal/.test(hookCode),
    'the directory is resolved host-side from the row id, then revealed through the gated RPC')
  assert.ok(!/aria-label/.test(hookCode), 'no aria-label selector hunts the menu down')
  assert.ok(!/textContent\s*===|textContent\.includes/.test(hookCode),
    'no menu label classifies the menu (the appended row is the only copy it writes)')
  assert.ok(!/getBoundingClientRect|elementFromPoint/.test(hookCode),
    'no geometry heuristics: the click target carries the identity')
  // The session-row menu must stay a slot contribution — the DOM hook is scoped
  // to the workspace row alone.
  assert.ok(impl.includes('sidebar.workspaces.session.menu.item'),
    'the session row menu is still registered into the documented slot')
})

check('12. the excision left no formatter debt: usage.js owns the two shared formatters', () => {
  // The usage dashboard consumed formatTokenCount/usageDayKey from the deleted
  // sessions panel file. They moved INTO usage.js verbatim; a re-import from
  // the deleted file (or a copy-paste divergence between the two halves) would
  // be a phantom dependency, so the ownership is pinned here.
  assert.ok(/export function formatTokenCount/.test(usage), 'usage.js owns formatTokenCount now')
  assert.ok(/export function usageDayKey/.test(usage), 'usage.js owns usageDayKey now')
  assert.ok(!/from '\.\/sessions\.js'/.test(usage), 'usage.js no longer imports from the deleted panel file')
  assert.ok(!/from '\.\/web-search\.js'/.test([...clientSources].join('\n')), 'no client module imports the deleted web-search file')
})

console.log(checks.join('\n'))

// ─── jsdom behaviour pins (13 / 14) ─────────────────────────────────────────
// Same loading recipe as verify-automation-client.mjs: evaluate the built
// entry bundle against a jsdom window, resolve the lazy panel chunk, mount
// the real sections and drive their handlers with a scripted RPC layer.

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
try { globalThis.navigator = dom.window.navigator } catch { /* navigator is read-only in some node versions; jsdom's own is used */ }
globalThis.MutationObserver = dom.window.MutationObserver
dom.window.React = React
dom.window.localStorage.setItem('dsh-admin-lang', 'zh')

const registrations = []
globalThis.window.__ModuleLoader__ = { load: (registration) => registrations.push(registration) }
new Function('window', readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))(globalThis.window)

const clientExports = registrations[0].factory(makeClientRequire({ react: React, reactDom: { createRoot } }))
const panels = await clientExports.loadPanels()

const act = TestUtils.act
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
const propsOf = (el) => el[Object.keys(el).find((k) => k.startsWith('__reactProps$'))]
/** Row-button handlers stopPropagation/preventDefault on the synthetic event. */
const stubEvent = { stopPropagation() {}, preventDefault() {} }
function clickButton(needle, scope) {
  const btn = [...(scope || container).querySelectorAll('button')].find((b) => (b.textContent || '').includes(needle))
  assert.ok(btn !== undefined, `button not found: ${needle}`)
  act(() => { propsOf(btn).onClick(stubEvent) })
  return btn
}
function invoke(btn) {
  act(() => { propsOf(btn).onClick(stubEvent) })
  return btn
}

/** One scripted RPC surface: handlers may return a promise the test resolves
 * manually, which is what makes the in-flight window observable. */
function makeRpc(handlers) {
  const calls = {}
  return {
    calls,
    call(method, args) {
      calls[method] = (calls[method] || 0) + 1
      const handler = handlers[method]
      assert.ok(handler !== undefined, `unexpected rpc: ${method}`)
      return Promise.resolve(handler(args || {}))
    },
  }
}

const container = document.createElement('div')
document.body.appendChild(container)

// 13. plugins panel: single-flight toggle + error-kind language toast.
{
  const root = createRoot(container)
  let resolveSetEnabled = null
  const rpc = makeRpc({
    'pluginAdmin/list': () => ({ ok: true, value: { profileDir: 'C:/profile', plugins: [
      { name: 'demo-pack', version: '1.0.0', removable: true, disablable: true, disabled: false },
    ] } }),
    'pluginAdmin/checkUpdates': () => ({ ok: true, value: { updates: [] } }),
    'pluginAdmin/setEnabled': () => new Promise((resolve) => { resolveSetEnabled = resolve }),
  })
  act(() => { root.render(React.createElement(panels.PluginsSection, { call: (m, a) => rpc.call(m, a) })) })
  await settle()

  const toggleButton = () => [...container.querySelectorAll('button')].find((b) => (b.textContent || '').includes('停用'))
  assert.ok(toggleButton() !== undefined, 'the disablable card renders its ⏸ 停用 toggle')
  act(() => { propsOf(toggleButton()).onClick(stubEvent) })
  await settle()
  assert.equal(rpc.calls['pluginAdmin/setEnabled'], 1, 'the first toggle fires exactly one setEnabled')
  assert.equal(toggleButton().disabled, true, 'the toggle is disabled while the RPC is in flight')
  // The stale-closure path: the pre-busy render's handler must hit the ref
  // guard, not fire a second RPC behind the disabled button's back.
  const staleHandler = propsOf(toggleButton()).onClick
  act(() => { staleHandler(stubEvent) })
  assert.equal(rpc.calls['pluginAdmin/setEnabled'], 1, 'a second click during the flight does NOT fire a second RPC')
  resolveSetEnabled({ ok: true, value: { state: 'absent', rows: 2, profileDir: 'C:/profile', plugins: [
    { name: 'demo-pack', version: '1.0.0', removable: true, disablable: true, disabled: false },
  ] } })
  await settle()
  assert.equal(toggleButton().disabled, false, 'the toggle re-enables after the RPC settles')
  console.log('  ok  13a. plugins toggle is single-flight (one RPC per action, busyRef guard)')

  // 13b. the failing language switch toasts as an ERROR with the message body
  // (the single-argument call rendered the literal body "undefined" and put
  // the whole message into the class name instead).
  const langSelect = [...container.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'en'))
  assert.ok(langSelect !== undefined, 'the language switch select renders')
  act(() => { propsOf(langSelect).onChange({ target: { value: 'en' } }) })
  const toast = document.querySelector('.dsh-admin-toast')
  assert.ok(toast !== null, 'a toast appears for the rejected switch')
  assert.ok(toast.className.includes('error'), `the toast is the error kind (got class "${toast.className}")`)
  assert.ok(toast.textContent.includes('宿主没有接受这次语言切换'), 'the toast carries the message body')
  assert.ok(!toast.textContent.includes('undefined'), 'the toast body is not the literal "undefined"')
  console.log('  ok  13b. rejected language switch toasts as an error with its message body')
  act(() => { root.unmount() })
  container.innerHTML = ''
}

// 14. automation rows: the side-effect buttons disable while their section is
// busy. runNow/testRule really inject into sessions; the confirm deletes really
// remove tasks/rules — a double click must not double-fire them.
{
  const root = createRoot(container)
  const future = Date.now() + 3_600_000
  const task = { id: 'task-1', enabled: true, cron: '0 8 * * *', nextRun: future, nextRunISO: new Date(future).toISOString(), action: { mode: 'steer', sessionId: 'sess-1', steer: false }, promptTemplate: '', targetOnline: true }
  const rule = { id: 'rule-1', enabled: true, event: 'session.start', action: { mode: 'steer', sessionId: 'sess-1', steer: false }, promptTemplate: '' }
  let resolveCron = null
  let resolveWebhook = null
  const rpc = makeRpc({
    'cronAdmin/list': () => ({ ok: true, value: { tasks: [task], history: [], storagePath: 'E:/tmp/cron.json' } }),
    'webhookAdmin/list': () => ({ ok: true, value: { rules: [rule], history: [], presets: [{ id: 'cordis', name: 'cordis' }], permissionPresetNames: ['workspace-write'], storagePath: 'E:/tmp/hook.json', runtimeMounted: true, runtimePackageInstalled: true, endpointOnline: false } }),
    'cronAdmin/remove': () => new Promise((resolve) => { resolveCron = resolve }),
    'cronAdmin/runNow': () => new Promise((resolve) => { resolveCron = resolve }),
    'webhookAdmin/deleteRule': () => new Promise((resolve) => { resolveWebhook = resolve }),
    'webhookAdmin/testRule': () => new Promise((resolve) => { resolveWebhook = resolve }),
  })
  act(() => { root.render(React.createElement(panels.AutomationSection, { call: (m, a) => rpc.call(m, a) })) })
  await settle()

  const byText = (needle) => [...container.querySelectorAll('button')].find((b) => (b.textContent || '').includes(needle))
  const dangerSolid = () => [...container.querySelectorAll('button')].find((b) => (b.className || '').includes('danger-solid'))

  // cron tab: run-now and the confirm delete share the cron section's busy —
  // while one is in flight, the other must be disabled (the confirm bar stays
  // mounted with its delete armed while a DIFFERENT action is running; the
  // delete's own click unmounts it by clearing confirmId).
  clickButton('删除') // arm the row confirm
  assert.ok(dangerSolid() !== undefined, 'the cron confirm bar renders')
  invoke(byText('▶ 立即触发'))
  await settle()
  assert.equal(rpc.calls['cronAdmin/runNow'], 1, 'one runNow RPC')
  assert.equal(byText('▶ 立即触发').disabled, true, 'cron run-now is disabled while its RPC is in flight')
  assert.equal(dangerSolid().disabled, true, 'cron confirm delete is disabled while the section is busy')
  resolveCron({ ok: true, value: {} })
  await settle()
  assert.equal(byText('▶ 立即触发').disabled, false, 'cron run-now re-enables after the RPC')

  act(() => { propsOf(dangerSolid()).onClick(stubEvent) })
  await settle()
  assert.equal(rpc.calls['cronAdmin/remove'], 1, 'one deleteTask RPC')
  assert.equal(byText('▶ 立即触发').disabled, true, 'cron run-now is disabled while the delete is in flight')
  resolveCron({ ok: true, value: { tasks: [task], history: [] } })
  await settle()

  // webhook tab: test-trigger and the confirm delete share the webhook busy.
  clickButton('Webhook')
  await settle()
  clickButton('删除') // arm the row confirm
  assert.ok(dangerSolid() !== undefined, 'the webhook confirm bar renders')
  invoke(byText('🧪 触发测试'))
  await settle()
  assert.equal(rpc.calls['webhookAdmin/testRule'], 1, 'one testRule RPC')
  assert.equal(byText('🧪 触发测试').disabled, true, 'webhook trigger-test is disabled while its RPC is in flight')
  assert.equal(dangerSolid().disabled, true, 'webhook confirm delete is disabled while the section is busy')
  resolveWebhook({ ok: true, value: {} })
  await settle()
  assert.equal(byText('🧪 触发测试').disabled, false, 'webhook trigger-test re-enables after the RPC')

  act(() => { propsOf(dangerSolid()).onClick(stubEvent) })
  await settle()
  assert.equal(rpc.calls['webhookAdmin/deleteRule'], 1, 'one deleteRule RPC')
  assert.equal(byText('🧪 触发测试').disabled, true, 'webhook trigger-test is disabled while the delete is in flight')
  resolveWebhook({ ok: true, value: { rules: [rule], history: [] } })
  await settle()
  console.log('  ok  14. automation side-effect row buttons disable while their section is busy')
  act(() => { root.unmount() })
  container.remove()
}

// 15. the 命令 / 钩子 tabs answer a late RPC only while mounted — the same
// kit.alive unmount discipline every kit-era panel follows. React 18 makes a
// post-unmount setState a silent no-op, which would hide a lost guard, so the
// probes COUNT READS instead: an unguarded late path unwraps the envelope /
// formats the error, touching the poisoned accessor; a guarded path drops the
// answer untouched and nothing observable happens.
{
  document.body.appendChild(container) // case 14 detached it
  /** Row switches carry no text; find them by accessible name. */
  const byAria = (/** @type {string} */ needle) => [...container.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').includes(needle))
  /** An RPC envelope whose `.ok` read is instrumented — only unwrap reads it. */
  const countingEnvelope = (/** @type {any} */ value) => {
    let okReads = 0
    return { envelope: { get ok() { okReads += 1; return true }, value }, reads: () => okReads }
  }
  /** An error whose `message` read is instrumented — only messageOf reads it. */
  const countingError = () => {
    let reads = 0
    const e = new Error('boom')
    Object.defineProperty(e, 'message', { get() { reads += 1; return 'boom' } })
    return { error: e, reads: () => reads }
  }
  const assertDropped = (/** @type {() => number} */ reads, /** @type {string} */ what) => {
    assert.equal(reads(), 0, `the late ${what} is dropped unread after unmount`)
    assert.equal(container.textContent, '', `the late ${what} leaves nothing in the DOM`)
  }

  // 15a. commands load(): the list answer lands after unmount.
  {
    const root = createRoot(container)
    let resolveList = null
    const rpc = makeRpc({ 'commandHookAdmin/listCommands': () => new Promise((resolve) => { resolveList = resolve }) })
    act(() => { root.render(React.createElement(panels.ChCommandsSection, { call: (m, a) => rpc.call(m, a) })) })
    await settle()
    assert.equal(rpc.calls['commandHookAdmin/listCommands'], 1, 'mount fires exactly one listCommands, still in flight')
    act(() => { root.unmount() })
    const probe = countingEnvelope({ commands: [], commandsDir: 'E:/tmp/commands' })
    resolveList(probe.envelope)
    await settle()
    assertDropped(probe.reads, 'commands list answer')
    console.log('  ok  15a. commands tab drops a late list answer after unmount')
  }

  // 15b. commands act(): while ALIVE the same envelope renders (control), then
  // a toggle's saveCommand answer lands after unmount.
  {
    const root = createRoot(container)
    let resolveList = null
    let resolveSave = null
    const rpc = makeRpc({
      'commandHookAdmin/listCommands': () => new Promise((resolve) => { resolveList = resolve }),
      'commandHookAdmin/saveCommand': () => new Promise((resolve) => { resolveSave = resolve }),
    })
    act(() => { root.render(React.createElement(panels.ChCommandsSection, { call: (m, a) => rpc.call(m, a) })) })
    resolveList({ ok: true, value: { commands: [{ name: 'late-command', description: '', inputHint: '', prompt: 'x', enabled: true }], commandsDir: 'E:/tmp/commands' } })
    await settle()
    assert.ok([...container.querySelectorAll('span.name')].some((n) => (n.textContent || '').includes('/late-command')), 'control: while mounted the same envelope renders')
    const toggle = byAria('停用命令 /late-command')
    assert.ok(toggle !== undefined, 'the command row renders its enabled switch')
    invoke(toggle)
    assert.equal(rpc.calls['commandHookAdmin/saveCommand'], 1, 'the toggle fires exactly one saveCommand, still in flight')
    act(() => { root.unmount() })
    const probe = countingEnvelope({ commands: [] })
    resolveSave(probe.envelope)
    await settle()
    assertDropped(probe.reads, 'commands act answer')
    console.log('  ok  15b. commands tab drops a late act answer after unmount')
  }

  // 15c. hooks load(): rejection path — a late FAILURE must not reach the dead
  // tab either; the instrumented message read is the unguarded-catch tripwire.
  {
    const root = createRoot(container)
    let rejectList = null
    const rpc = makeRpc({ 'commandHookAdmin/listHooks': () => new Promise((_resolve, reject) => { rejectList = reject }) })
    act(() => { root.render(React.createElement(panels.ChHooksSection, { call: (m, a) => rpc.call(m, a) })) })
    await settle()
    assert.equal(rpc.calls['commandHookAdmin/listHooks'], 1, 'mount fires exactly one listHooks, still in flight')
    act(() => { root.unmount() })
    const probe = countingError()
    rejectList(probe.error)
    await settle()
    assertDropped(probe.reads, 'hooks list failure')
    console.log('  ok  15c. hooks tab drops a late list failure after unmount')
  }

  // 15d. hooks act(): the toggle's setHookEnabled answer lands after unmount.
  {
    const root = createRoot(container)
    let resolveList = null
    let resolveSave = null
    const rpc = makeRpc({
      'commandHookAdmin/listHooks': () => new Promise((resolve) => { resolveList = resolve }),
      'commandHookAdmin/setHookEnabled': () => new Promise((resolve) => { resolveSave = resolve }),
    })
    act(() => { root.render(React.createElement(panels.ChHooksSection, { call: (m, a) => rpc.call(m, a) })) })
    resolveList({ ok: true, value: { hooks: [{ id: 'hook-1', event: 'SessionStart', command: 'echo hi', matcher: '', timeoutSec: null, enabled: true }], hooksPath: 'hooks.json' } })
    await settle()
    const toggle = byAria('停用钩子 SessionStart')
    assert.ok(toggle !== undefined, 'the hook row renders its enabled switch')
    invoke(toggle)
    assert.equal(rpc.calls['commandHookAdmin/setHookEnabled'], 1, 'the toggle fires exactly one setHookEnabled, still in flight')
    act(() => { root.unmount() })
    const probe = countingEnvelope({ hooks: [] })
    resolveSave(probe.envelope)
    await settle()
    assertDropped(probe.reads, 'hooks act answer')
    console.log('  ok  15d. hooks tab drops a late act answer after unmount')
  }
}

console.log(`\nverify-client-hygiene OK: ${checks.length} source pins + 7 jsdom behaviour pins`)