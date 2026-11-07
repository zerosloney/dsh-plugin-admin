/**
 * Host-side self-check for the merged command & hook administration remote
 * (lib/command-hook-admin.js): drives applyCommandHookAdmin against a temp
 * DSH_HOME and temp profile directory with a stub Cordis context, then
 * asserts the mounted remote contract end-to-end:
 *
 * 1. invocation descriptors (ids / namespace / service) for the unified
 *    typert registration;
 * 2. slash commands: file CRUD, live registration into ctx.commands, rename,
 *    per-file failure capture, teardown disposers, $ARGUMENTS handler steer;
 * 3. hooks: hooks.json CRUD in both the bare event map and the { hooks: … }
 *    wrapper form (foreign keys preserved), the disabled sidecar moves,
 *    matcher/timeout validation, bridge hot-restart through Fiber.update;
 * 4. bridge package lifecycle: bridgeInstall pnpm-adds the stock bridge and
 *    authors the cordis.patch.yml mount row (configPath → this panel's
 *    hooks.json, '[]' placeholder replaced), is idempotent, and bridgeRemove
 *    drops the row and the dependency — all on the shared serial queue.
 *
 * Run: node scripts/verify-command-hooks.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyCommandHookAdmin, BRIDGE_PACKAGE, ensureProfileDependency, harnessLockstepVersion, profileDependencyInstalled } from '../lib/command-hook-admin.js'
import { pruneStalePnpmOverride } from '../lib/patch-utils.js'

const results = []
const check = async (name, fn) => {
  try {
    await fn()
    results.push(`✅ ${name}`)
  } catch (error) {
    results.push(`❌ ${name}`)
    console.error(results.join('\n'))
    throw error
  }
}

/* ── stub Cordis context ─────────────────────────────────────────────────── */

/** Every mounted stub, so the final teardown check can dispose them all —
 * a mount left alive keeps its fs.watch on a deleted temp dir, which wedges
 * the drain on Windows. */
const allStubs = []

function makeStubCtx(profileDir) {
  const provided = new Map()
  const effects = []
  const registered = []
  const registryRuntimes = []
  const ctx = {
    baseUrl: profileDir,
    commands: {
      register(definition) {
        const entry = { ...definition, __disposed: false }
        registered.push(entry)
        return () => { entry.__disposed = true }
      },
    },
    // The plugin registry is how the bridge detection enumerates live
    // plugins (runtime.name carries each plugin's declared name).
    registry: {
      entries: () => registryRuntimes.map(({ name, fibers }) => [{ name }, { name, fibers }]),
    },
    get(key) {
      return provided.get(key)
    },
    provide(key, service) { provided.set(key, service) },
    effect(fn, label) { effects.push({ fn, label }); const d = fn(); return d },
  }
  const stub = { ctx, provided, effects, registered, registryRuntimes }
  allStubs.push(stub)
  return stub
}

/** Run every registered effect's dispose cascade (idempotent). */
function disposeAllStubs() {
  for (const stub of allStubs) {
    for (const effect of stub.effects) {
      const dispose = effect.fn()
      if (typeof dispose === 'function') dispose()
    }
  }
}

/** Stub pnpm runner that mutates the profile manifest like pnpm would. */
function makeStubPnpm(profileDir, calls) {
  return async (dir, args) => {
    calls.push([dir, ...args])
    const manifestPath = join(profileDir, 'package.json')
    const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
    pkg.dependencies = pkg.dependencies ?? {}
    if (args[0] === 'add') pkg.dependencies[args[1]] = args[1].startsWith('link:') ? args[1] : '^1.0.0'
    if (args[0] === 'remove') delete pkg.dependencies[args[1]]
    writeFileSync(manifestPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    return `stub-pnpm ${args.join(' ')}`
  }
}

/* ── isolated DSH_HOME + profile ─────────────────────────────────────────── */

const dshHome = mkdtempSync(join(tmpdir(), 'cha-home-'))
const previousDshHome = process.env.DSH_HOME
process.env.DSH_HOME = dshHome

const tempRoot = mkdtempSync(join(tmpdir(), 'cha-profile-'))
const profileDir = join(tempRoot, 'profile')
mkdirSync(profileDir, { recursive: true })
const patchPath = join(profileDir, 'cordis.patch.yml')
const hooksPath = join(dshHome, 'hooks.json')
const disabledPath = join(dshHome, 'hooks.disabled.json')

try {
  /* 1 ── mount + invocation descriptors */
  let mounted
  await check('mount: provides commandHookAdmin and returns unified descriptors', () => {
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'profile', dependencies: {} }, null, 2) + '\n', 'utf8')
    writeFileSync(patchPath, '# header comment\n\n[]\n', 'utf8')
    const stub = makeStubCtx(profileDir)
    const invocations = applyCommandHookAdmin(stub.ctx, {})
    mounted = stub
    assert.ok(stub.provided.has('commandHookAdmin'), 'service provided under commandHookAdmin')
    assert.ok(Array.isArray(invocations) && invocations.length === 11, 'eleven invocation descriptors')
    for (const descriptor of invocations) {
      assert.equal(descriptor.service, 'commandHookAdmin')
      assert.equal(descriptor.namespace, 'commandHookAdmin')
      assert.ok(descriptor.id.startsWith('dsh-plugin-admin/'), `id is package-scoped: ${descriptor.id}`)
      assert.equal(descriptor.result.mode, 'src-json')
    }
    const ids = invocations.map(d => d.id)
    for (const method of ['commands/listCommands', 'commands/saveCommand', 'commands/deleteCommand', 'hooks/listHooks', 'hooks/saveHook', 'hooks/deleteHook', 'hooks/setHookEnabled', 'hooks/bridgeInstall', 'hooks/bridgeRemove', 'hooks/codexBridgeInstall', 'hooks/codexBridgeRemove']) {
      assert.ok(ids.includes(`dsh-plugin-admin/${method}`), `descriptor present: ${method}`)
    }
    assert.equal(mounted.effects.length >= 1, true, 'teardown effect registered')
  })

  const service = mounted.provided.get('commandHookAdmin')

  /* 2 ── commands */
  await check('commands: save → file + live registration', async () => {
    const result = await service.saveCommand({
      name: 'review',
      description: '按团队规范审查改动',
      prompt: '# 审查\n\n请审查 $ARGUMENTS',
      inputHint: '[<file-path>]',
      images: true,
      enabled: true,
    })
    const entry = result.commands.find(c => c.name === 'review')
    assert.ok(entry, 'saved command listed')
    assert.equal(entry.active, true, 'command is live')
    assert.equal(existsSync(join(dshHome, 'commands', 'review.json')), true, 'command file written')
    const registration = mounted.registered.find(r => r.name === 'review')
    assert.ok(registration, 'registered into ctx.commands')
    assert.equal(registration.input.hint, '[<file-path>]')
    // Core CommandInputDescriptor field is `attachments` — an `images` key
    // would be silently ignored and the command would refuse attachments.
    assert.equal(registration.input.attachments, true, 'images toggle maps to the core attachments field')
    assert.equal(registration.description, '按团队规范审查改动')
  })

  await check('commands: handler steers prompt with $ARGUMENTS substituted', () => {
    const registration = mounted.registered.find(r => r.name === 'review')
    const steered = []
    const outcome = registration.handler({
      agent: { steer: (message) => steered.push(message) },
      rawInput: '  src/index.ts  ',
      attachments: [],
    })
    assert.equal(outcome.kind, 'success')
    assert.equal(steered.length, 1)
    assert.equal(steered[0].role, 'user')
    const textBlock = steered[0].content.find(b => b.type === 'text')
    assert.ok(textBlock.text.includes('请审查 src/index.ts'), 'substitution applied')
  })

  await check('commands: input validation fails loud', async () => {
    await assert.rejects(() => service.saveCommand({ name: 'Bad Name', description: 'x', prompt: 'y' }), /命令名称/)
    await assert.rejects(() => service.saveCommand({ name: 'ok', description: '', prompt: 'y' }), /描述不能为空/)
    await assert.rejects(() => service.saveCommand({ name: 'ok', description: 'x', prompt: '   ' }), /提示词不能为空/)
    await assert.rejects(() => service.deleteCommand('../escape'), /命令名称不合法/)
    // Trust-boundary guard on the rename path: originalName travels into a
    // filesystem rm, so a value outside the command-name grammar must fail
    // loud — the same grammar check deleteCommand applies.
    await assert.rejects(() => service.saveCommand({ name: 'review', originalName: '../escape', description: 'x', prompt: 'y' }), /原命令名称不合法/)
  })

  await check('commands: rename moves the file and re-registers', async () => {
    await service.saveCommand({ name: 'review2', originalName: 'review', description: '审查', prompt: '审查 $ARGUMENTS' })
    assert.equal(existsSync(join(dshHome, 'commands', 'review.json')), false, 'old file gone')
    assert.ok(existsSync(join(dshHome, 'commands', 'review2.json')), 'new file written')
    const result = await service.listCommands()
    assert.equal(result.commands.find(c => c.name === 'review'), undefined)
    assert.ok(result.commands.find(c => c.name === 'review2'))
  })

  await check('commands: disabled file is stored but not registered', async () => {
    const activeCount = () => mounted.registered.filter(r => !r.__disposed).length
    const before = activeCount()
    await service.saveCommand({ name: 'draft', description: '草稿', prompt: 'x', enabled: false })
    const result = await service.listCommands()
    const entry = result.commands.find(c => c.name === 'draft')
    assert.equal(entry.enabled, false)
    assert.equal(entry.active, false)
    assert.equal(activeCount(), before, 'no new registration')
  })

  await check('commands: delete removes the file', async () => {
    await service.deleteCommand('review2')
    assert.equal(existsSync(join(dshHome, 'commands', 'review2.json')), false)
    const result = await service.listCommands()
    assert.equal(result.commands.find(c => c.name === 'review2'), undefined)
  })

  /* 3 ── hooks */
  await check('hooks: saveHook authors the bare event map', async () => {
    const result = await service.saveHook({ event: 'PreToolUse', matcher: 'write|edit', command: 'node guard.js', timeoutSec: 30, enabled: true })
    const root = JSON.parse(readFileSync(hooksPath, 'utf8'))
    assert.deepEqual(root.PreToolUse, [{ matcher: 'write|edit', hooks: [{ type: 'command', command: 'node guard.js', timeout: 30 }] }])
    assert.equal(result.hooks.length, 1)
    assert.equal(result.reload.mounted, false, 'no bridge mounted in the stub loader')
  })

  await check('hooks: matcher/timeout validation', async () => {
    await assert.rejects(() => service.saveHook({ event: 'Nope', matcher: '', command: 'x' }), /事件必须是/)
    await assert.rejects(() => service.saveHook({ event: 'PreToolUse', matcher: '(bad', command: 'x' }), /匹配器/)
    await assert.rejects(() => service.saveHook({ event: 'PreToolUse', matcher: '', command: '' }), /命令不能为空/)
    await assert.rejects(() => service.saveHook({ event: 'PreToolUse', matcher: '', command: 'x', timeoutSec: 0 }), /超时/)
    await assert.rejects(() => service.saveHook({ event: 'PreToolUse', matcher: '', command: 'x', timeoutSec: 1.5 }), /超时/)
  })

  await check('hooks: { hooks: … } wrapper and foreign keys are preserved', async () => {
    rmSync(hooksPath)
    writeFileSync(hooksPath, JSON.stringify({
      foreignTop: 'keep-me',
      hooks: {
        PreToolUse: [{ matcher: 'bash', hooks: [{ type: 'command', command: 'legacy.sh' }] }],
        foreignEvent: [{ hooks: [{ type: 'command', command: 'other.sh' }] }],
      },
    }, null, 2) + '\n', 'utf8')
    const result = await service.saveHook({ event: 'PostToolUse', matcher: '', command: 'notify.sh' })
    const root = JSON.parse(readFileSync(hooksPath, 'utf8'))
    assert.equal(root.foreignTop, 'keep-me', 'foreign top-level key survives')
    assert.ok(root.hooks !== null && typeof root.hooks === 'object' && !Array.isArray(root.hooks), 'wrapper form kept')
    assert.ok(root.hooks.foreignEvent, 'foreign event inside wrapper survives')
    assert.ok(root.hooks.PreToolUse, 'managed event untouched')
    assert.ok(root.hooks.PostToolUse, 'new event appended into wrapper')
    assert.equal(result.hooks.filter(h => h.enabled).length, 2)
  })

  await check('hooks: saveHook with a stale id refuses instead of appending a duplicate', async () => {
    const listed = await service.listHooks()
    const hook = listed.hooks.find(h => h.command === 'notify.sh')
    // An id naming no live entry means the panel's list is stale: another
    // window edited the entry away (ids are content hashes, so the id moves
    // with the content) or deleted it. Appending would leave a second copy of
    // the same hook — deleteHook and setHookEnabled both refuse an unknown
    // id, so the edit path matches them and the panel reports it.
    await assert.rejects(
      () => service.saveHook({ ...hook, id: 'PreToolUse/00000000', command: 'edited.sh' }),
      /钩子不存在/,
    )
    const after = await service.listHooks()
    assert.equal(after.hooks.filter(h => h.command === 'notify.sh').length, 1,
      'the original entry is untouched — no duplicate, no edit')
    assert.equal(after.hooks.some(h => h.command === 'edited.sh'), false, 'nothing was appended')
  })

  await check('hooks: setHookEnabled(false) moves the entry to the sidecar', async () => {
    const listed = await service.listHooks()
    const hook = listed.hooks.find(h => h.enabled && h.command === 'notify.sh')
    const result = await service.setHookEnabled(hook.id, false)
    assert.equal(existsSync(disabledPath), true, 'sidecar written')
    const active = JSON.parse(readFileSync(hooksPath, 'utf8'))
    assert.equal(active.hooks.PostToolUse, undefined, 'removed from the active file')
    assert.equal(result.hooks.find(h => h.command === 'notify.sh').enabled, false)
    // The entry moved stores, so its id moved with it (ids are content
    // hashes: active `event/<hash>`, sidecar `disabled/<hash>`) — re-list
    // before re-enabling, exactly like the panel does.
    const relisted = await service.listHooks()
    const disabledHook = relisted.hooks.find(h => h.command === 'notify.sh')
    assert.equal(disabledHook.id.startsWith('disabled/'), true, 'sidecar id shape')
    const back = await service.setHookEnabled(disabledHook.id, true)
    assert.equal(JSON.parse(readFileSync(hooksPath, 'utf8')).hooks.PostToolUse.length, 1, 'restored to the active file')
    assert.equal(back.hooks.find(h => h.command === 'notify.sh').enabled, true)
  })

  await check('hooks: deleteHook removes from the right store', async () => {
    const listed = await service.listHooks()
    const hook = listed.hooks.find(h => h.command === 'notify.sh')
    const result = await service.deleteHook(hook.id)
    assert.equal(result.hooks.find(h => h.command === 'notify.sh'), undefined)
    await assert.rejects(() => service.deleteHook('PreToolUse/00000000'), /钩子不存在/)
  })

  await check('hooks: a torn enable/disable migration self-heals on the next mutation', async () => {
    // 崩溃卡在两次原子写之间（或两阶段保存出现前的旧库）会把同一条钩子留在
    // 两侧：bridge 只跑 hooks.json，保留 disabled 孪本会面板显示两次、并让
    // 用户以为它已停用。下一次锁内变更先摘掉 disabled 孪本。
    writeFileSync(hooksPath, JSON.stringify({
      PostToolUse: [{ matcher: '', hooks: [{ command: 'twin.sh' }] }],
    }), 'utf8')
    writeFileSync(disabledPath, JSON.stringify({
      entries: [{ event: 'PostToolUse', matcher: '', command: 'twin.sh' }],
    }), 'utf8')
    const torn = await service.listHooks()
    assert.equal(torn.hooks.filter(h => h.command === 'twin.sh').length, 2, 'the torn state really shows twice')
    const listed = await service.listHooks()
    const activeTwin = listed.hooks.find(h => h.command === 'twin.sh' && h.enabled)
    await service.deleteHook(activeTwin.id)
    const healed = await service.listHooks()
    assert.equal(healed.hooks.filter(h => h.command === 'twin.sh').length, 0,
      'the disabled twin did not survive the mutation — both copies gone')
    assert.equal(existsSync(disabledPath), false, 'the emptied sidecar is removed, not left as an empty twin holder')
  })

  await check('hooks: bridge detection rides the registry; hot-restart through Fiber.update', async () => {
    const fiberUpdates = []
    // Installed + patch row present but not composed in this process → the
    // panel must NOT claim the bridge is mounted (the reported bug: it did).
    assert.equal((await service.listHooks()).bridgeMounted, false)
    mounted.registryRuntimes.push({
      name: 'hooks-claude-code',
      fibers: [{
        update: async (config, noSave) => fiberUpdates.push([config, noSave]),
        entry: { options: { config: { configPath: hooksPath } } },
      }],
    })
    assert.equal((await service.listHooks()).bridgeMounted, true, 'registry runtime name flips the mounted flag')
    await service.saveHook({ event: 'Stop', matcher: '', command: 'stop.sh' })
    assert.equal(fiberUpdates.length, 1, 'bridge restarted after save')
    assert.deepEqual(fiberUpdates[0], [{ configPath: hooksPath }, true], 'entry config passed with noSave=true')
    mounted.registryRuntimes.length = 0
    assert.equal((await service.listHooks()).bridgeMounted, false, 'teardown of the bridge runtime unmounts the flag')
  })

  await check('hooks: foreign (non-command) entries survive reads and every full-file rewrite', async () => {
    // P2-1：受管重写曾把非 command 钩子（宿主桥合法解析、但只跳过不改写的
    // `{"type":"prompt",…}` 等）在任意一次整文件重建里改写成空 command——内容
    // 静默销毁，且空 command 会被桥当可运行钩子每次匹配都执行失败。判据与宿主
    // 桥同款（hooks-claude-code/src/config.ts:97：`typeof hook.type === 'string'
    // ? hook.type : 'command'`）——无 type 字段的旧式条目按 command 受管。
    const isolated = {
      commandsDir: join(tempRoot, 'foreign-commands'),
      hooksPath: join(tempRoot, 'foreign-hooks.json'),
      disabledPath: join(tempRoot, 'foreign-disabled.json'),
    }
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { settings: isolated })
    const svc = stub.provided.get('commandHookAdmin')
    const promptHook = { type: 'prompt', prompt: 'x' }
    writeFileSync(isolated.hooksPath, JSON.stringify({
      PreToolUse: [{ matcher: 'bash', hooks: [{ type: 'command', command: 'legacy.sh' }, promptHook] }],
      UserPromptSubmit: [{ hooks: [{ command: 'old-style.sh' }] }],
    }), 'utf8')
    const listed = await svc.listHooks()
    // (a) list 携带 foreign 标记（含原因文案键 foreignType = 原始 type 值），
    //     面板据此渲染为不可编辑行。
    const foreign = listed.hooks.find(h => h.foreign === true)
    assert.ok(foreign, 'the prompt hook is listed as a foreign entry')
    assert.equal(foreign.event, 'PreToolUse')
    assert.equal(foreign.matcher, 'bash', 'the group matcher rides the foreign entry')
    assert.equal(foreign.foreignType, 'prompt', 'the raw type value rides the entry')
    // (c) 旧式无 type 条目：桥缺省即 command（config.ts:97），插件同款受管，
    //     不是 foreign。
    const oldStyle = listed.hooks.find(h => h.command === 'old-style.sh')
    assert.ok(oldStyle, 'a type-less old-style entry stays a managed command entry')
    assert.equal(oldStyle.foreign, undefined, 'type-less entries are NOT foreign')
    // (b) 任意一次受管动词（保存 / 停用 / 删除）之后，外来条目按 JSON 语义
    //     原样保留：type、prompt 不得变型，内容不得丢。
    const cmd = listed.hooks.find(h => h.command === 'legacy.sh')
    await svc.saveHook({ id: cmd.id, event: 'PreToolUse', matcher: 'bash', command: 'edited.sh', timeoutSec: null, enabled: true })
    let root = JSON.parse(readFileSync(isolated.hooksPath, 'utf8'))
    assert.deepEqual(root.PreToolUse, [
      { matcher: 'bash', hooks: [{ type: 'command', command: 'edited.sh' }] },
      { matcher: 'bash', hooks: [promptHook] },
    ], 'save: the prompt hook survives verbatim beside the edited command hook')
    const relisted = await svc.listHooks()
    await svc.setHookEnabled(relisted.hooks.find(h => h.command === 'edited.sh').id, false)
    root = JSON.parse(readFileSync(isolated.hooksPath, 'utf8'))
    assert.deepEqual(root.PreToolUse, [
      { matcher: 'bash', hooks: [promptHook] },
    ], 'disable (cross-store move): the prompt hook survives verbatim')
    const back = await svc.listHooks()
    await svc.setHookEnabled(back.hooks.find(h => h.command === 'edited.sh').id, true)
    const enabled = await svc.listHooks()
    await svc.deleteHook(enabled.hooks.find(h => h.command === 'edited.sh').id)
    root = JSON.parse(readFileSync(isolated.hooksPath, 'utf8'))
    assert.deepEqual(root.PreToolUse, [
      { matcher: 'bash', hooks: [promptHook] },
    ], 'delete: the prompt hook survives verbatim')
    // 受管动词不作用于 foreign 条目：locate 不认识它们 → 拒绝，而不是改写。
    await assert.rejects(() => svc.saveHook({ id: foreign.id, event: 'PreToolUse', matcher: 'bash', command: 'hijack.sh', enabled: true }), /钩子不存在/,
      'saving under a foreign id refuses instead of overwriting it')
    await assert.rejects(() => svc.deleteHook(foreign.id), /钩子不存在/,
      'deleting a foreign id refuses')
    root = JSON.parse(readFileSync(isolated.hooksPath, 'utf8'))
    assert.deepEqual(root.PreToolUse, [
      { matcher: 'bash', hooks: [promptHook] },
    ], 'the refused verbs left the prompt hook untouched')
  })

  /* 4 ── bridge package lifecycle */
  await check('ensureProfileDependency: present path skips pnpm, missing path installs', async () => {
    const calls = []
    const reconciles = []
    const runner = makeStubPnpm(profileDir, calls)
    const manifestPath = join(profileDir, 'package.json')
    const writeManifest = (dependencies) => {
      writeFileSync(manifestPath, JSON.stringify({ name: 'cha-fixture', dependencies }, null, 2) + '\n', 'utf8')
    }
    writeManifest({ [BRIDGE_PACKAGE]: '^1.0.0' })
    let dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, runner, () => reconciles.push(1))
    assert.equal(dep.state, 'present')
    assert.deepEqual(calls, [], 'no pnpm on the present path')
    assert.deepEqual(reconciles, [])
    writeManifest({})
    assert.equal(profileDependencyInstalled(profileDir, BRIDGE_PACKAGE), false)
    dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, runner, () => reconciles.push(1))
    assert.equal(dep.state, 'installed')
    assert.deepEqual(calls, [[profileDir, 'add', BRIDGE_PACKAGE]], 'missing dep pnpm-added')
    assert.equal(reconciles.length, 1, 'bundle list reconciled after install')
    assert.equal(dep.output, `stub-pnpm add ${BRIDGE_PACKAGE}`, 'pnpm output tail returned')
    assert.equal(profileDependencyInstalled(profileDir, BRIDGE_PACKAGE), true, 'manifest now carries the dep')
    // Lockstep pinning: an exact @deepseek-ai/dsh-* dependency in the
    // manifest pins the add; range/link specs and foreign scopes do not.
    writeManifest({ '@deepseek-ai/dsh-base': '0.1.1-rc.2', 'dsh-plugin-admin': 'link:E:/x' })
    assert.equal(harnessLockstepVersion(profileDir), '0.1.1-rc.2')
    writeManifest({})
    dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, runner, () => reconciles.push(1), '0.1.1-rc.2')
    assert.deepEqual(calls.at(-1), [profileDir, 'add', `${BRIDGE_PACKAGE}@0.1.1-rc.2`], 'version pinned onto the add spec')
    assert.equal(harnessLockstepVersion(profileDir), undefined, 'no exact dsh dep → no pin (range/link ignored)')

    // Host-copy preference: a peer whose package exists in the RUNNING
    // HOST's node_modules is linked there (with a pnpm.overrides pin) —
    // never re-materialized from the registry, whose same-version tarball
    // can be an older build (the dsh-llm /api/llm 404 incident).
    const hostPeer = '@deepseek-ai/dsh-llm'
    const hostNodeModules = dirname(profileDir) // fixture: pretend the host root sits beside the profile dir
    writeFileSync(join(hostNodeModules, 'node_modules_placeholder'), '')
    mkdirSync(join(hostNodeModules, 'node_modules', hostPeer, 'lib'), { recursive: true })
    writeFileSync(join(hostNodeModules, 'node_modules', hostPeer, 'package.json'), JSON.stringify({ name: hostPeer, version: '0.0.0-host' }))
    // Point hostPeerLinkSpec's host root at the fixture: argv[1] would be
    // <hostRoot>/lib/bin.js, so place a bin there.
    const realArgv1 = process.argv[1]
    // argv[1] three dirnames up must land on hostNodeModules: place the bin
    // at <hostNodeModules>/<dsh-pkg>/lib/bin.js like the real launcher.
    mkdirSync(join(hostNodeModules, 'dsh', 'lib'), { recursive: true })
    writeFileSync(join(hostNodeModules, 'dsh', 'lib', 'bin.js'), '')
    process.argv[1] = join(hostNodeModules, 'dsh', 'lib', 'bin.js')
    // Local runner: this test's adds only ever target the bridge or the host
    // link, and pnpm records a link: spec verbatim in the manifest.
    const linkRunner = async (dir, args) => {
      calls.push([dir, ...args])
      const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
      pkg.dependencies = pkg.dependencies ?? {}
      if (args[0] === 'add') {
        const spec = args[1]
        const name = spec.startsWith('link:') ? hostPeer : BRIDGE_PACKAGE
        pkg.dependencies[name] = spec
      }
      writeFileSync(manifestPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
      return `stub-pnpm ${args.join(' ')}`
    }
    // The bridge "installed" in the profile declares dsh-llm as a peer, so
    // the completion loop has a peer to resolve.
    mkdirSync(join(profileDir, 'node_modules', BRIDGE_PACKAGE), { recursive: true })
    writeFileSync(join(profileDir, 'node_modules', BRIDGE_PACKAGE, 'package.json'),
      JSON.stringify({ name: BRIDGE_PACKAGE, version: '1.0.0', peerDependencies: { [hostPeer]: '^0.1.1-rc.2' } }))
    try {
      const hostSpec = 'link:' + join(hostNodeModules, 'node_modules', hostPeer).split('\\').join('/')
      writeManifest({})
      dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, linkRunner, () => reconciles.push(1), '0.1.1-rc.2')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      assert.equal(manifest.dependencies[hostPeer], hostSpec, 'peer linked to the host copy, not registry')
      assert.equal(manifest.pnpm.overrides[hostPeer], hostSpec, 'pnpm.overrides pins the host link against later re-resolutions')
      assert.deepEqual(calls.at(-1), [profileDir, 'add', hostSpec], 'add runs with the host link spec')
      // Idempotent: spec already correct → no further pnpm.
      const before = calls.length
      dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, linkRunner, () => reconciles.push(1), '0.1.1-rc.2')
      assert.equal(calls.length, before, 'correct host link skips re-add')
    } finally {
      process.argv[1] = realArgv1
      rmSync(join(hostNodeModules, 'dsh'), { recursive: true, force: true })
      rmSync(join(hostNodeModules, 'node_modules'), { recursive: true, force: true })
      rmSync(join(profileDir, 'node_modules'), { recursive: true, force: true })
      rmSync(join(hostNodeModules, 'node_modules_placeholder'), { force: true })
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      delete manifest.dependencies[hostPeer]
      delete manifest.pnpm
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    }
    // pnpm v11's ignored-builds warning exits non-zero after a SUCCESSFUL
    // add: tolerated only when the manifest actually gained the dependency.
    writeManifest({})
    const tolerantRunner = async (dir, args) => {
      calls.push([dir, ...args])
      const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
      pkg.dependencies = { ...(pkg.dependencies ?? {}), [args[1]]: '^1.0.0' }
      writeFileSync(manifestPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
      throw new Error(`pnpm ${args.join(' ')} exited with code 1:\n[ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: koffi`)
    }
    dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, tolerantRunner)
    assert.equal(dep.state, 'installed', 'ignored-builds failure tolerated when the dep landed')
    writeManifest({})
    const failingRunner = async (dir, args) => {
      calls.push([dir, ...args])
      throw new Error(`pnpm ${args.join(' ')} exited with code 1:\n[ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: koffi`)
    }
    await assert.rejects(() => ensureProfileDependency(profileDir, BRIDGE_PACKAGE, failingRunner), /IGNORED_BUILDS/,
      'tolerated-looking failure without the dep still throws')
    // Peer completion: dsh profiles pin autoInstallPeers:false, so the
    // package's @deepseek-ai/dsh-* peers must become direct deps too —
    // pinned in lockstep with the installed main package; cordis is skipped
    // (provided by the harness runtime); present-path healing included.
    const fakePkgDir = join(profileDir, 'node_modules', BRIDGE_PACKAGE)
    mkdirSync(fakePkgDir, { recursive: true })
    writeFileSync(join(fakePkgDir, 'package.json'), JSON.stringify({
      name: BRIDGE_PACKAGE,
      version: '0.1.1-rc.2',
      peerDependencies: {
        '@deepseek-ai/dsh-hook-protocol': '^0.1.1-rc.2',
        '@deepseek-ai/cordis': '^4.0.1',
      },
    }), 'utf8')
    writeManifest({ [BRIDGE_PACKAGE]: '^1.0.0' })
    dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, runner, () => reconciles.push(1))
    assert.equal(dep.state, 'installed', 'main present but a dsh peer missing → heal installs')
    assert.deepEqual(calls.at(-1), [profileDir, 'add', '@deepseek-ai/dsh-hook-protocol@0.1.1-rc.2'],
      'missing dsh peer added at the installed version; cordis skipped')
    writeManifest({ [BRIDGE_PACKAGE]: '^1.0.0', '@deepseek-ai/dsh-hook-protocol': '0.1.1-rc.2' })
    const callsBeforePeers = calls.length
    dep = await ensureProfileDependency(profileDir, BRIDGE_PACKAGE, runner, () => reconciles.push(1))
    assert.equal(dep.state, 'present', 'main + peers present → nothing installed')
    assert.equal(calls.length, callsBeforePeers, 'no pnpm when the peer set is complete')
    rmSync(join(profileDir, 'node_modules'), { recursive: true, force: true })
    // Leave the dep ABSENT so the bridge-install test below still exercises
    // its install path (it expects one pnpm add).
    writeManifest({})
  })

  await check('stale link overrides are pruned before the registry add', async () => {
    const manifestPath = join(profileDir, 'package.json')
    const writeWithOverride = (spec) => writeFileSync(manifestPath, JSON.stringify({
      name: 'cha-fixture',
      dependencies: {},
      ...(spec === null ? {} : { pnpm: { overrides: { '@deepseek-ai/dsh-llm': spec } } }),
    }, null, 2) + '\n', 'utf8')
    // A link override whose target no longer exists (host checkout moved or
    // deleted) is removed — an emptied overrides map cleans up after itself.
    writeWithOverride('link:' + join(tempRoot, 'gone-host', 'node_modules', '@deepseek-ai', 'dsh-llm').split('\\').join('/'))
    assert.equal(pruneStalePnpmOverride(profileDir, '@deepseek-ai/dsh-llm'), true, 'dead link override removed')
    const pruned = JSON.parse(readFileSync(manifestPath, 'utf8'))
    assert.equal(pruned.pnpm, undefined, 'empty overrides map does not linger')
    assert.deepEqual(pruned.dependencies, {})
    // A live link target is kept.
    const liveTarget = join(tempRoot, 'live-host-peer')
    mkdirSync(liveTarget, { recursive: true })
    writeWithOverride('link:' + liveTarget.split('\\').join('/'))
    assert.equal(pruneStalePnpmOverride(profileDir, '@deepseek-ai/dsh-llm'), false, 'live link override kept')
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).pnpm.overrides['@deepseek-ai/dsh-llm'], 'link:' + liveTarget.split('\\').join('/'))
    // A non-link override is never this function's business.
    writeWithOverride('^0.2.0')
    assert.equal(pruneStalePnpmOverride(profileDir, '@deepseek-ai/dsh-llm'), false, 'range override untouched')
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).pnpm.overrides['@deepseek-ai/dsh-llm'], '^0.2.0')
    // Leave the dep ABSENT for the bridge-install test below (one pnpm add).
    writeFileSync(manifestPath, JSON.stringify({ name: 'cha-fixture', dependencies: {} }, null, 2) + '\n', 'utf8')
  })

  await check('bridge: install pnpm-adds and authors the mount row', async () => {
    const pnpmCalls = []
    const reconciles = []
    // Re-mount a dedicated instance with visible plumbing.
    const stub = makeStubCtx(profileDir)
    const invocations = applyCommandHookAdmin(stub.ctx, {
      runPnpm: makeStubPnpm(profileDir, pnpmCalls),
      reconcileBundles: () => reconciles.push('synced'),
    })
    const svc = stub.provided.get('commandHookAdmin')
    const result = await svc.bridgeInstall()
    assert.deepEqual(pnpmCalls, [[profileDir, 'add', BRIDGE_PACKAGE]], 'pnpm add the bridge package')
    assert.equal(reconciles.length, 1, 'bundle list reconciled after the dependency change')
    assert.equal(result.action, 'installed')
    assert.equal(result.row, 'inserted')
    assert.equal(result.bridgeInstalled, true)
    assert.equal(result.bridgeRowPresent, true)
    assert.equal(result.bridgeMounted, false, 'fresh mount composes at next boot, not live')
    const patch = readFileSync(patchPath, 'utf8')
    assert.ok(!patch.includes('[]'), 'empty-list placeholder replaced')
    assert.ok(patch.includes("name: '@deepseek-ai/dsh-hooks-claude-code'"), 'bridge row present')
    assert.ok(patch.includes(JSON.stringify(hooksPath)), 'configPath points at this panel hooks.json')
    assert.ok(patch.includes('- insert:'), 'loader-compliant insert wrapper')
    assert.ok(patch.includes('    - id: hooks-claude-code'), 'stable row id nested under the wrapper')
    // Placeholder replacement must keep the pre-existing MCP row intact.
    assert.ok(patch.includes('# header comment'), 'header comment preserved')
  })

  await check('bridge: install is idempotent (no duplicate pnpm/rows)', async () => {
    const pnpmCalls = []
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, pnpmCalls) })
    const svc = stub.provided.get('commandHookAdmin')
    const result = await svc.bridgeInstall()
    assert.deepEqual(pnpmCalls, [], 'package already a dependency — no pnpm add')
    assert.equal(result.action, 'already-installed')
    assert.equal(result.row, 'present')
    const patch = readFileSync(patchPath, 'utf8')
    assert.equal(patch.split("name: '@deepseek-ai/dsh-hooks-claude-code'").length - 1, 1, 'exactly one bridge row')
  })

  await check('bridge: existing MCP rows survive the insert', async () => {
    writeFileSync(patchPath, `- id: "mcp-existing"
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    transport: stdio
    serverName: fetcher
    command: npx
`, 'utf8')
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) })
    const svc = stub.provided.get('commandHookAdmin')
    // Dependency already present (previous stub run), row absent → insert.
    const result = await svc.bridgeInstall()
    assert.equal(result.row, 'inserted')
    const patch = readFileSync(patchPath, 'utf8')
    assert.ok(patch.includes('dsh-mcp-client'), 'MCP row preserved')
    assert.ok(patch.includes('hooks-claude-code'), 'bridge row appended after it')
  })

  await check('bridge: legacy bare row is upgraded, and only counts when insert-shaped', async () => {
    // The reported production bug: a bare `- id:` bridge row is an id-targeted
    // override the loader DROPS (no base entry carries that id), so the bridge
    // never composed and the banner kept asking for a restart.
    writeFileSync(patchPath, `- id: hooks-claude-code
  name: '@deepseek-ai/dsh-hooks-claude-code'
  config:
    configPath: "${hooksPath.replaceAll('\\', '\\\\')}"
`, 'utf8')
    let stub = makeStubCtx(profileDir)
    let svc = stub.provided.get === undefined ? undefined : (applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) }), stub.provided.get('commandHookAdmin'))
    assert.equal((await svc.listHooks()).bridgeRowPresent, false, 'bare legacy row is NOT present for the banner')
    const result = await svc.bridgeInstall()
    assert.equal(result.row, 'upgraded', 'legacy bare row upgraded in place')
    assert.equal(result.bridgeRowPresent, true)
    const patch = readFileSync(patchPath, 'utf8')
    assert.ok(patch.includes('- insert:'), 'compliant wrapper authored')
    assert.equal(patch.split("name: '@deepseek-ai/dsh-hooks-claude-code'").length - 1, 1, 'exactly one bridge row after upgrade')
    assert.ok(!/^- id: hooks-claude-code/m.test(patch), 'legacy bare row gone')
    // A second install over the compliant row is a no-op.
    stub = makeStubCtx(profileDir)
    svc = (applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) }), stub.provided.get('commandHookAdmin'))
    assert.equal((await svc.bridgeInstall()).row, 'present')
  })

  await check('bridge: remove drops the row and the dependency', async () => {
    // Self-contained precondition (earlier tests rewrite the patch file).
    writeFileSync(patchPath, `- insert:
    - id: hooks-claude-code
      name: '@deepseek-ai/dsh-hooks-claude-code'
      config:
        configPath: "${hooksPath.replaceAll('\\', '\\\\')}"
- id: "mcp-existing"
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    transport: stdio
    serverName: fetcher
    command: npx
`, 'utf8')
    const pnpmCalls = []
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, pnpmCalls) })
    const svc = stub.provided.get('commandHookAdmin')
    const result = await svc.bridgeRemove()
    assert.deepEqual(pnpmCalls, [[profileDir, 'remove', BRIDGE_PACKAGE]], 'pnpm remove the bridge package')
    assert.equal(result.action, 'uninstalled')
    assert.equal(result.rowsRemoved, 1)
    assert.equal(result.bridgeInstalled, false)
    assert.equal(result.bridgeRowPresent, false)
    const patch = readFileSync(patchPath, 'utf8')
    assert.ok(!patch.includes('hooks-claude-code'), 'bridge row gone')
    assert.ok(patch.includes('dsh-mcp-client'), 'MCP row preserved')
  })

  await check('bridge: remove with nothing installed is a no-op', async () => {
    const pnpmCalls = []
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, pnpmCalls) })
    const svc = stub.provided.get('commandHookAdmin')
    const result = await svc.bridgeRemove()
    assert.deepEqual(pnpmCalls, [], 'no pnpm when not installed')
    assert.equal(result.rowsRemoved, 0)
    assert.equal(result.action, 'row-removed')
  })

  await check('bridge: remove of the only row keeps the patch bootable (empty sequence, comments kept)', async () => {
    // The bridge row is the ordinary sole content of a fresh profile's
    // cordis.patch.yml (dsh's own bundle selection writes the profile
    // manifest, not this file). Dropping it must leave a document the host
    // still boots: yaml.load answers undefined for "\n" or comment-only text,
    // and dsh's parsePatchList then refuses the whole profile. The mutate
    // callback must return LINES so patchLinesToText normalizes the empty
    // remainder to `[]` (same contract verify-mcp-admin pins for the sibling
    // mcpAdmin/remove fix in v1.27.15).
    const cases = [
      ['bare bridge row', `- insert:\n    - id: hooks-claude-code\n      name: '@deepseek-ai/dsh-hooks-claude-code'\n`, '[]\n'],
      ['bridge row under a header comment', `# my hooks\n- insert:\n    - id: hooks-claude-code\n      name: '@deepseek-ai/dsh-hooks-claude-code'\n`, '# my hooks\n[]\n'],
    ]
    for (const [label, before, expected] of cases) {
      writeFileSync(patchPath, before, 'utf8')
      const stub = makeStubCtx(profileDir)
      applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) })
      const svc = stub.provided.get('commandHookAdmin')
      const result = await svc.bridgeRemove()
      assert.equal(result.rowsRemoved, 1, `${label}: one row removed`)
      const after = readFileSync(patchPath, 'utf8')
      assert.equal(after, expected, `${label}: patch stays a bootable YAML sequence`)
    }
  })

  await check('codex bridge: remove of the only row keeps the patch bootable', async () => {
    // Mirror of the Claude-Code bridge case for the Codex sibling bridge, whose
    // removal drops its own `- insert:` row shape (codexBridgeRemove). The
    // block matcher keys on the package name, so the config line is incidental.
    writeFileSync(patchPath, `- insert:\n    - id: hooks-codex\n      name: '@deepseek-ai/dsh-hooks-codex'\n`, 'utf8')
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) })
    const svc = stub.provided.get('commandHookAdmin')
    const result = await svc.codexBridgeRemove()
    assert.equal(result.rowsRemoved, 1, 'one row removed')
    assert.equal(readFileSync(patchPath, 'utf8'), '[]\n', 'patch stays a bootable YAML sequence')
  })

  await check('hooks: malformed stores degrade the list and block writes until healed', async () => {
    const originalHooks = readFileSync(hooksPath, 'utf8')
    const originalDisabled = existsSync(disabledPath) ? readFileSync(disabledPath, 'utf8') : null
    try {
      writeFileSync(hooksPath, '{ not json', 'utf8')
      const stub = makeStubCtx(profileDir)
      applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) })
      const svc = stub.provided.get('commandHookAdmin')
      const listed = svc.listHooks()
      assert.ok(typeof listed.fileError === 'string' && listed.fileError.includes('hooks.json'),
        'parse error surfaces in the list payload instead of bricking the panel')
      await assert.rejects(() => svc.saveHook({ event: 'PreToolUse', command: 'heal.sh' }),
        /已拒绝修改以保护文件内容/, 'save refuses while the store is unreadable')
      await assert.rejects(() => svc.deleteHook('PreToolUse/0/0'),
        /已拒绝修改以保护文件内容/, 'delete refuses while the store is unreadable')
      writeFileSync(hooksPath, originalHooks, 'utf8')
      assert.equal(svc.listHooks().fileError, undefined, 'fileError clears once the file parses again')
    } finally {
      writeFileSync(hooksPath, originalHooks, 'utf8')
      if (originalDisabled === null) rmSync(disabledPath, { force: true })
      else writeFileSync(disabledPath, originalDisabled, 'utf8')
    }
  })

  await check('bridge: a row pointing at another file reports a mismatch, install repairs it', async () => {
    // The reported production hazard: a hand-mounted row whose configPath is
    // some OTHER hooks.json makes every panel save a no-op while the UI stays
    // green — the bridge reloads with the old path and reads the old file.
    const foreignHooks = join(tempRoot, 'foreign-hooks.json')
    writeFileSync(patchPath, [
      '- insert:',
      '    - id: hooks-claude-code',
      "      name: '@deepseek-ai/dsh-hooks-claude-code'",
      '      config:',
      `        configPath: ${JSON.stringify(foreignHooks)}`,
      '',
    ].join('\n'), 'utf8')
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) })
    const svc = stub.provided.get('commandHookAdmin')
    const before = svc.listHooks()
    assert.equal(before.bridgeRowPresent, true, 'compliant row present')
    assert.equal(before.bridgeConfigPath, foreignHooks, 'the declared path is reported')
    assert.equal(before.configPathMatches, false, 'the declared path differs from the panel hooks file')
    const repaired = await svc.bridgeInstall()
    assert.equal(repaired.row, 'config-path-repaired', 'install repairs the path instead of reporting present')
    assert.equal(repaired.configPathMatches, true, 'the repair flips the mismatch')
    const patch = readFileSync(patchPath, 'utf8')
    assert.ok(patch.includes(JSON.stringify(hooksPath)), 'configPath rewritten to the panel hooks file')
    assert.ok(!patch.includes(JSON.stringify(foreignHooks)), 'the foreign path is gone')
    assert.ok(patch.includes('    - id: hooks-claude-code'), 'the row keeps its shape')
    const again = await svc.bridgeInstall()
    assert.equal(again.row, 'present', 'a matching row is a plain present no-op')
  })

  await check('bridge: a row without configPath is reported as a mismatch (the key is required)', async () => {
    writeFileSync(patchPath, [
      '- insert:',
      '    - id: hooks-claude-code',
      "      name: '@deepseek-ai/dsh-hooks-claude-code'",
      '',
    ].join('\n'), 'utf8')
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { runPnpm: makeStubPnpm(profileDir, []) })
    const svc = stub.provided.get('commandHookAdmin')
    const listed = svc.listHooks()
    assert.equal(listed.bridgeRowPresent, true, 'row present')
    assert.equal(listed.bridgeConfigPath, null, 'no declared path')
    assert.equal(listed.configPathMatches, false, 'a configPath-less row is a mismatch, never a green lie')
    const repaired = await svc.bridgeInstall()
    assert.equal(repaired.row, 'config-path-repaired', 'install authors the missing key')
    assert.ok(readFileSync(patchPath, 'utf8').includes(JSON.stringify(hooksPath)), 'configPath authored')
  })

  await check('hooks: matcher set matches the bridge runtime (`*`, dash goes down the regex path)', async () => {
    // dsh's runtime literal set is CLAUDE_LITERAL = [A-Za-z0-9_|]; `*` is the
    // match-all sentinel. A matcher carrying `-` is a NON-anchored regex at
    // runtime, so the panel must validate it as one (not as a literal list).
    const isolated = {
      commandsDir: join(tempRoot, 'matcher-commands'),
      hooksPath: join(tempRoot, 'matcher-hooks.json'),
      disabledPath: join(tempRoot, 'matcher-disabled.json'),
    }
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, { settings: isolated })
    const svc = stub.provided.get('commandHookAdmin')
    await svc.saveHook({ event: 'PreToolUse', matcher: '*', command: 'node guard.js', enabled: true })
    await svc.saveHook({ event: 'PreToolUse', matcher: 'read-file', command: 'node guard.js', enabled: true })
    await assert.rejects(() => svc.saveHook({ event: 'PreToolUse', matcher: '(bad', command: 'x' }), /匹配器/)
  })

  await check('commands: a hand-written empty prompt is not registered and shows a fileError', async () => {
    const commandsDir = join(tempRoot, 'empty-prompt-commands')
    mkdirSync(commandsDir, { recursive: true })
    writeFileSync(join(commandsDir, 'blank.json'), JSON.stringify({ name: 'blank', prompt: '', enabled: true, description: '' }), 'utf8')
    const stub = makeStubCtx(profileDir)
    applyCommandHookAdmin(stub.ctx, {
      settings: {
        commandsDir,
        hooksPath: join(tempRoot, 'ep-hooks.json'),
        disabledPath: join(tempRoot, 'ep-disabled.json'),
      },
    })
    const svc = stub.provided.get('commandHookAdmin')
    const blank = svc.listCommands().commands.find(c => c.name === 'blank')
    assert.ok(blank !== undefined, 'file listed')
    assert.equal(blank.fileError, '提示词为空', 'empty prompt surfaces as a fileError')
    assert.equal(blank.active, false, 'not registered live')
    assert.ok(!stub.registered.some(r => r.name === 'blank'), 'no live registration for the blank command')
  })

  await check('teardown: disposers release the live registrations', () => {
    assert.ok(mounted.registered.length >= 1, 'registrations captured')
    // Every stub mount (the bridge checks mount extra instances) must release
    // its fs.watch — a live watcher on a since-deleted temp dir wedges the
    // drain on Windows.
    disposeAllStubs()
    // Running the cascade twice must not throw (idempotent teardown).
    disposeAllStubs()
  })
} finally {
  disposeAllStubs()
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  rmSync(dshHome, { recursive: true, force: true })
  rmSync(tempRoot, { recursive: true, force: true })
}

// Seam probe for the cross-process lock on the hooks stores: every other
// persistent writer in this plugin wraps its read-modify-write in
// withFileLock, and the hooks pair was the one mutation family that rode the
// serial queue alone — so two dsh instances sharing one profile ran
// last-writer-wins on hooks.json / hooks.disabled.json. The exclusion itself
// is cross-process (untestable in-process without a 3s stall), so the gate
// pins the wiring: BOTH mutation entry points must enter the lock keyed on
// the active hooks store.
{
  const source = readFileSync(new URL('../lib/command-hook-admin.js', import.meta.url), 'utf8')
  const wrapped = source.match(/enqueue\(\(\) => withFileLock\(hooksPath/g) ?? []
  assert.equal(wrapped.length, 2, 'saveHook AND deleteHook enter withFileLock(hooksPath) (found ' + wrapped.length + ')')
  assert.match(source, /import \{[^}]*withFileLock[^}]*\} from '\.\/patch-utils\.js'/, 'withFileLock is imported from patch-utils')
}

// Seam probe for the saveCommand rename retry: the loop sleeps delays[attempt]
// after each failed rmSync, and its bound must be `< delays.length` — with
// `<=` a 4th consecutive failure (a held old file is exactly what the retry
// exists for) indexed delays[3] === undefined and Atomics.wait's undefined
// timeout means +∞: the main thread froze forever and the honest-error throw
// was dead code. Simulating a persistently held file in-process is not
// feasible (Windows AV locks can't be reproduced reliably; the module's
// rmSync import can't be monkey-patched through ESM), so the gate pins the
// bound itself.
{
  const source = readFileSync(new URL('../lib/command-hook-admin.js', import.meta.url), 'utf8')
  assert.match(source, /for \(let attempt = 0; attempt < delays\.length; attempt\+\+\)/,
    'the rename retry loop is bounded by `< delays.length` (never reads delays[attempt] === undefined)')
}

console.error(results.join('\n'))
console.log(`\nverify-command-hooks: ${results.length} checks passed`)
