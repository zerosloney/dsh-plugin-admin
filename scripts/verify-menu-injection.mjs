/**
 * verify-menu-injection.mjs — 侧边栏菜单注入的宿主文案契约自检
 *
 * 跑法：node scripts/verify-menu-injection.mjs
 *
 * 会话标题解析 sessionTitleFromLabel 是纯函数（DOM 半边只挑按钮、读属性，留
 * 在 impl.js 内部），直接在 Node 导入 src/client/impl.js 驱动。它曾只认两种
 * 带引号的宿主文案，而 dsh 现行英文 aria-label 是无引号的
 * `Session actions for {name}`——旧实现落到 strip 兜底，产出垃圾标题
 * "actions for <name>"，模糊匹配层可能把它解析到错误会话并复制其 ID。
 * 三种宿主形状与拒绝面在此钉死；归档行菜单分类器（Unarchive session）做源级
 * 钉住（那是 DOM 回调内部的记号匹配，无独立函数面）。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sessionTitleFromLabel } from '../src/client/session-title.js'

let failures = 0
const check = (name, fn) => {
  try { fn(); console.log(`  ok  ${name}`) }
  catch (err) { failures += 1; console.error(`  FAIL ${name}: ${err.message}`) }
}

check('zh quoted shape: 会话"<title>"的操作', () => {
  assert.equal(sessionTitleFromLabel('会话"重构登录"的操作'), '重构登录')
  assert.equal(sessionTitleFromLabel('会话“弯引号标题”的操作'), '弯引号标题')
})

check('en quoted shape (older hosts): Session "<title>" actions', () => {
  assert.equal(sessionTitleFromLabel('Session "refactor login" actions'), 'refactor login')
})

check('en unquoted shape (current hosts): Session actions for <title>', () => {
  // 这条曾产出垃圾标题 "actions for refactor login"——模糊层可能唯一命中一
  // 个标题恰含该子串的会话，把**别的**会话 ID 复制进剪贴板。
  assert.equal(sessionTitleFromLabel('Session actions for refactor login'), 'refactor login')
  assert.equal(sessionTitleFromLabel('session actions for my-session.01'), 'my-session.01')
})

check('unrecognized labels answer null (the strip fallback is gone on purpose)', () => {
  assert.equal(sessionTitleFromLabel('Something entirely unrelated'), null)
  assert.equal(sessionTitleFromLabel('会话没有引号的操作'), null)
  assert.equal(sessionTitleFromLabel(''), null)
  assert.equal(sessionTitleFromLabel(undefined), null)
})

check('the row menu comes from the slot, not from label classification', () => {
  // 旧实现靠菜单自身的 aria-label 认路、再靠菜单项文案（含「取消归档 / Unarchive
  // session」）区分归档行。现在条目注册进官方 slot，owner props 直接带 sessionId，
  // 因此不需要认识任何宿主文案——宿主改文案也不会让注入失效。
  const source = readFileSync(new URL('../src/client/impl.js', import.meta.url), 'utf8')
  assert.ok(source.includes('sidebar.workspaces.session.menu.item'),
    'the row menu item is registered into the documented upstream slot')
  assert.ok(source.includes('sessionId'), 'the item takes the session id from the slot owner')
  assert.ok(!source.includes("'取消归档'") && !source.includes("'Unarchive session'"),
    'no host menu label is matched any more')
})

check('the real-host smoke finds the settings row by CONTAINS, not by prefix', () => {
  // dsh 0.2.1-rc.4 gave menu rows a leading icon plus a shortcut chip, so a row's
  // visible text stopped reliably BEGINNING with its label (v1.33.3's host-smoke
  // failed exactly there: "account menu click=true, no 设置/Settings row
  // appeared"). The smoke must keep the relaxed matching, otherwise the next
  // menu restyle breaks the only check that exercises a REAL host.
  const source = readFileSync(new URL('./smoke-real-host.mjs', import.meta.url), 'utf8')
  assert.ok(!/wanted\.some\(\(w\) => \(el\.textContent \|\| ''\)\.trim\(\)\.startsWith\(w\)\)/.test(source),
    'the settings row is no longer matched by prefix only')
  const relaxed = source.match(/text\.includes\(w\)/g) ?? []
  assert.ok(relaxed.length >= 2,
    `both the first attempt and the retry match on CONTAINS (found ${relaxed.length})`)
  assert.ok(/\[role="menuitem"\], button, \[role="button"\]/.test(source),
    'the row is looked up across menuitem/button/role=button containers')
})

check('the account-menu trigger is matched by its exact aria-label only', () => {
  // v1.33.4's host-smoke still failed AFTER the contains fix, and the annotation
  // named why: the click opened the SIDEBAR menu (New session | Collapse sidebar
  // | Plugins | …) instead of the account menu, because `更多`/`More` was a
  // trigger fallback and rc.4 added a sidebar `More` button. The account trigger
  // carries aria-label on every release, so the ambiguous text fallback must not
  // come back — that is the difference between "opened settings" and "opened
  // some menu that happens to be nearby".
  const source = readFileSync(new URL('./smoke-real-host.mjs', import.meta.url), 'utf8')
  const trigger = source.match(/const accountLabels = \[([^\]]*)\]/)
  assert.ok(trigger !== null, 'the account-menu trigger list is a literal')
  const labels = trigger[1]
  assert.ok(labels.includes('账号菜单') && labels.includes('Account menu'),
    'the exact account-menu labels are present')
  assert.ok(!labels.includes('更多') && !labels.includes('More'),
    'the ambiguous 更多/More fallback is gone (it clicked the sidebar menu on rc.4)')
})

// ─── settings.section.icon injection contract (P2-8) ────────────────────────
// dsh 0.2.2-alpha.3 (PR #7624) added the first-class nav-icon slot
// `settings.section.icon` AND made the nav row's first span the icon
// CONTAINER (label is the second span) — so the old label-scraper DOM repaint
// stopped matching anything on that shell shape. The contract pinned here:
//   - a host that DECLARES the icon slot gets one entry per plugin-owned
//     section id (settings.section.icon, registration id = section id), and
//     the DOM repaint observer is NOT installed;
//   - a host that declares the section but not the icon slot (pre-0.2.2
//     settings dialog; both slots come from ONE children table) keeps the DOM
//     repaint — old rows still get their glyphs, no slot registration happens;
//   - while the settings feature has declared nothing, neither path installs;
//     the declaration event decides.
// Driven through the built bundle's apply() against a slots mock whose spec()
// probe can declare slots on demand.
const checkAsync = async (name, fn) => {
  try { await fn(); console.log(`  ok  ${name}`) }
  catch (err) { failures += 1; console.error(`  FAIL ${name}: ${err.message}`) }
}

{
  const { JSDOM } = await import('jsdom')
  const React = (await import('react')).default
  const { createRoot } = await import('react-dom/client')
  const { makeClientRequire } = await import('./lib/harness-client.mjs')

  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.MutationObserver = dom.window.MutationObserver
  dom.window.localStorage.setItem('dsh-admin-lang', 'zh')
  const registrations = []
  globalThis.window.__ModuleLoader__ = { load: (registration) => registrations.push(registration) }
  new Function('window', readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))(globalThis.window)
  const clientExports = registrations[0].factory(makeClientRequire({ react: React, reactDom: { createRoot } }))

  // Each scenario runs against its OWN document: the repaint and the observer
  // both read the global at call time, and a leftover painted row from one
  // scenario would be re-counted by the next one.
  async function withScenarioDom(fn) {
    const scenarioDom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
    const prev = { window: globalThis.window, document: globalThis.document, observer: globalThis.MutationObserver }
    globalThis.window = scenarioDom.window
    globalThis.document = scenarioDom.window.document
    globalThis.MutationObserver = scenarioDom.window.MutationObserver
    scenarioDom.window.localStorage.setItem('dsh-admin-lang', 'zh')
    try { await fn() } finally {
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.MutationObserver = prev.observer
      scenarioDom.window.close()
    }
  }

  /** A slots double with a declaration probe: `declare` adds a slot and fires
   * its subscribers, mimicking the registry's declaration event. */
  function makeSlots(initiallyDeclared) {
    const declared = new Set(initiallyDeclared)
    const api = {
      injectCalls: [],
      registerCalls: [],
      subscribers: [],
      spec: (name) => (declared.has(name) ? { name } : undefined),
      subscribe: (name, cb) => { api.subscribers.push({ name, cb }); return () => {} },
      inject: (name, cb) => { api.injectCalls.push({ name, cb }); return () => {} },
      register: (options, component) => { api.registerCalls.push({ options, component }); return () => {} },
      declare: (name) => {
        declared.add(name)
        for (const s of api.subscribers) { if (s.name === name) s.cb() }
      },
    }
    return api
  }

  function makeCtx(slots) {
    const disposers = []
    return {
      slots,
      disposers,
      effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
      connection: { rpc: { call: () => Promise.reject(new Error('no host in this harness')) } },
    }
  }

  /** One OLD-SHELL nav row: svg glyph first child, label span second — the
   * shape the label-keyed DOM repaint was built against. */
  function addOldFormRow(labelText) {
    const row = document.createElement('button')
    const gear = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    row.appendChild(gear)
    const span = document.createElement('span')
    span.textContent = labelText
    row.appendChild(span)
    const nav = document.createElement('nav')
    nav.appendChild(row)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.appendChild(nav)
    document.body.appendChild(dialog)
    return dialog
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
  const iconInjects = (slots) => slots.injectCalls.filter((i) => i.name === 'settings.section.icon')
  const EXPECTED_IDS = ['automation', 'ch-commands', 'ch-hooks', 'extensions', 'mcp-servers', 'usage-dashboard']

  await checkAsync('new host (icon slot declared): one settings.section.icon entry per plugin section id, DOM repaint NOT installed', async () => {
    await withScenarioDom(async () => {
      const slots = makeSlots(['settings.section', 'settings.plugins.tab', 'settings.section.icon'])
      const ctx = makeCtx(slots)
      clientExports.apply(ctx)
      try {
        assert.equal(iconInjects(slots).length, EXPECTED_IDS.length,
          `one inject per plugin-owned section id (got ${iconInjects(slots).length})`)
        for (const entry of iconInjects(slots)) entry.cb()
        const ids = slots.registerCalls
          .filter((r) => r.options.name === 'settings.section.icon')
          .map((r) => r.options.id).sort()
        assert.deepEqual(ids, EXPECTED_IDS, 'the registration ids are exactly the section ids (usage-dashboard + automation + the B-6 fallback ids)')
        for (const r of slots.registerCalls) {
          assert.equal(typeof r.component, 'function', 'each icon entry registers a component')
        }
        addOldFormRow('用量仪表盘')
        await settle()
        assert.equal(document.querySelectorAll('svg[data-dsh-admin-nav-icon]').length, 0,
          'the label-scraper DOM repaint is not installed when the slot path is live')
      } finally {
        for (const d of ctx.disposers.reverse()) { try { d() } catch { /* teardown */ } }
      }
    })
  })

  await checkAsync('old host (section declared, icon slot not): NO slot registration, DOM repaint still paints the rows', async () => {
    await withScenarioDom(async () => {
      const slots = makeSlots(['settings.section', 'settings.plugins.tab'])
      const ctx = makeCtx(slots)
      clientExports.apply(ctx)
      try {
        assert.equal(iconInjects(slots).length, 0,
          'nothing registers into settings.section.icon on a host that never declares it')
        addOldFormRow('自动化')
        await settle()
        const painted = document.querySelectorAll('svg[data-dsh-admin-nav-icon]')
        assert.equal(painted.length, 1, 'the old-form nav row got its glyph repainted')
        assert.equal(painted[0].getAttribute('data-dsh-admin-nav-icon'), '自动化', 'the mark carries the label key')
      } finally {
        for (const d of ctx.disposers.reverse()) { try { d() } catch { /* teardown */ } }
      }
    })
  })

  await checkAsync('undetermined at apply (nothing declared): neither path installs; the icon declaration arms the slot path', async () => {
    await withScenarioDom(async () => {
      const slots = makeSlots([])
      const ctx = makeCtx(slots)
      clientExports.apply(ctx)
      try {
        assert.equal(iconInjects(slots).length, 0, 'no slot entries while the settings feature has not declared')
        addOldFormRow('用量仪表盘')
        await settle()
        assert.equal(document.querySelectorAll('svg[data-dsh-admin-nav-icon]').length, 0,
          'and the DOM repaint observer is not installed either (it would idle forever)')
        slots.declare('settings.section.icon')
        assert.equal(iconInjects(slots).length, EXPECTED_IDS.length,
          'the declaration event arms the slot path')
      } finally {
        for (const d of ctx.disposers.reverse()) { try { d() } catch { /* teardown */ } }
      }
    })
  })
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`)
  process.exit(1)
}
console.log('\nall menu-injection checks passed')
