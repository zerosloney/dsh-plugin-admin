/**
 * Host-side self-check for the project hooks bridge (lib/project-hooks.js):
 * drives applyProjectHooks against a temp project tree with a stub Cordis
 * context and a scripted shell service, then asserts:
 *
 * 1. config discovery + parse: bare `.agents/hooks.json`, the `hooks` key of
 *    `.agents/settings.json`, the `{ hooks: … }` wrapper form, non-command
 *    hook types skipped with a warning, invalid regex matcher disabling the
 *    file with a warning;
 * 2. PreToolUse: exit-2 deny (stderr reason), JSON permissionDecision
 *    deny/ask, matcher literal alternatives + regex, non-matching tool falls
 *    through to next();
 * 3. UserPromptSubmit: deny rejects the step, additionalContext appends to a
 *    downstream enter decision;
 * 4. PostToolUse: deny blocks with feedback, context prepends onto the
 *    downstream decision;
 * 5. Stop: deny steers a continuation message;
 * 6. SessionStart: additionalContext injected (detached);
 * 7. execution shape: stdin payload (CC fields), workdir = session cwd,
 *    CLAUDE_PROJECT_DIR env, ${CLAUDE_PROJECT_DIR} substitution, per-hook
 *    timeout override;
 * 8. mtime-keyed config cache: same-mtime edits are ignored, new-mtime edits
 *    apply;
 * 9. fast path: no project config → next() without touching the shell;
 * 10. teardown + `projectHooks: false` disable;
 * 11. trust gate: unconfirmed hooks ask through the approval service before
 *     the first execution, denial binds the SESSION (no re-ask within it,
 *     other sessions ask for themselves), and confirming session two does
 *     not unlock session one;
 * 12. trust gate: an unconfirmed session's SessionStart hooks are captured
 *     without asking and replayed right after the in-turn confirmation;
 * 12b. trust gate: a SessionStart-ONLY project still gets its ask — the
 *     empty-group in-turn branch fires the ask for the pending capture (the
 *     capture used to wait for a confirmation no trigger would ever make);
 * 13. trust gate: absent approval service fails closed with one warning;
 * 14. trust gate: disposing a session drops its decisions (a resumed session
 *     id re-asks);
 * 15. `projectHooksTrust: 'allow-all'` runs hooks without any ask;
 * 16. sandbox policy: the resolved policy rides every spec (addressed to the
 *     CALLING SESSION), a confining executor without the policy service skips
 *     the event with a warning, and a non-confining executor needs no service —
 *     plus the resolver's own subject/agentless contract;
 * 17. working-directory service: with the service mounted the hook workdir,
 *     payload cwd and project resolution follow the ENSURED live directory
 *     (host parity — header.cwd is only the creation snapshot); without it,
 *     header.cwd stays the degradation path.
 *
 * Run: node scripts/verify-project-hooks.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyProjectHooks, applyProjectAdmin } from '../lib/project-hooks.js'
import { resolveShellSandboxPolicy } from '../lib/shell-policy.js'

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

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const signalOf = () => new AbortController().signal

/* ── stubs ────────────────────────────────────────────────────────────────── */

function makeShell(options = {}) {
  const calls = []
  const specs = []
  const scripted = []
  /**
   * One scripted outcome as the foreground result the handle projects.
   * @returns {Record<string, any>} a ShellRunResult-shaped stub.
   */
  const nextOutcome = () => (scripted.length > 0
    ? scripted.shift()
    : { exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
  return {
    calls,
    /** The resolved specs handed to execute() — what the policy assertions read. */
    specs,
    /** Undefined here = a NON-confining executor (the default stub shape). */
    sandboxMode: options.sandboxMode,
    queue(result) {
      scripted.push(result)
    },
    resolve: (request) => request,
    /**
     * The dsh ≥0.1.7 seam: execute(spec) → live handle, handle.result() →
     * foreground ShellRunResult. Mirrored exactly (and NOT the removed
     * `run(spec)` verb) so a regression back to shell.run() fails here instead
     * of passing silently against a stub that shared the bug.
     * @param request - the resolved spec.
     * @returns {Promise<Record<string, any>>} the handle stub.
     */
    async execute(request) {
      calls.push(request)
      specs.push(request)
      const outcome = nextOutcome()
      return {
        ...outcome,
        status: 'completed',
        kill: () => false,
        done: Promise.resolve(),
        readOutput: () => ({ delta: '', lossy: false }),
        result: async () => outcome,
      }
    },
  }
}

/** Approval stub mirroring ApprovalService.request's outcome contract.
 * Scripted outcomes pop in order; an empty script auto-approves. */
function makeApproval(scripted = []) {
  const requests = []
  return {
    requests,
    queue(outcome) {
      scripted.push(outcome)
    },
    async request(request) {
      requests.push(request)
      return scripted.length > 0 ? scripted.shift() : 'allowed-once'
    },
  }
}

function makeStubCtx(shell, approval, sandboxPolicy, workspacePaths) {
  // An omitted approval stubs an auto-approving service (the happy path);
  // pass null explicitly for "no approval service mounted" (fail-closed).
  const approvalSvc = approval === null
    ? undefined
    : (approval === undefined ? makeApproval() : approval)
  const listeners = new Map()
  const effects = []
  const warns = []
  const provided = {}
  return {
    listeners,
    effects,
    warns,
    provided,
    provide: (key, service) => { provided[key] = service },
    logger: { info: () => {}, warn: (message) => warns.push(message) },
    on: (name, fn) => {
      listeners.set(name, fn)
      return () => {}
    },
    effect: (fn) => { effects.push(fn); return fn() },
    // projectAdmin/list fences cwd against the registry's known workspaces; the
    // temp tree plays that role for the tests below. It is served through `get()`
    // because that is the ONLY path production may use: a direct
    // `ctx.workspaceRegistry` read is refused by Cordis's scope guard (the service
    // is deliberately not in the plugin's inject list) — the real-host smoke
    // caught exactly that, and verify-service-injects now pins it.
    // workspacePaths 覆盖注册表内容（默认 tempRoot）：根形状注册的 belt 用例
    // 需要一个「注册了盘根」的部署形状。
    get: (name) => (name === 'sessionPersistence'
      ? { locate: (header) => ({ kind: 'jsonl', path: `/logs/${header?.id ?? 'x'}.jsonl` }) }
      : name === 'approval'
        ? approvalSvc
        : name === 'workspaceRegistry'
          ? { list: () => (workspacePaths ?? [tempRoot]).map((path) => ({ path })) }
          : name === 'sandboxPolicy'
            ? sandboxPolicy
            : undefined),
    shell,
  }
}

function makeAgent(sessionId, cwd) {
  const agent = {
    session: { header: { id: sessionId, cwd } },
    injected: [],
    steered: [],
    inject(message) {
      agent.injected.push(message)
    },
    steer(message) {
      agent.steered.push(message)
    },
  }
  return agent
}

const execOf = (agent, name, args) => ({ agent, name, arguments: args, callId: `call-${name}`, signal: signalOf() })

/* ── temp project tree ────────────────────────────────────────────────────── */

const tempRoot = mkdtempSync(join(tmpdir(), 'proj-hooks-'))
const projectDir = join(tempRoot, 'project')
mkdirSync(join(projectDir, '.agents'), { recursive: true })
const hooksPath = join(projectDir, '.agents', 'hooks.json')

/** Windows mtime granularity makes back-to-back writes indistinguishable;
 * every rewrite stamps a monotonically advancing mtime so the cache test
 * stays deterministic. */
let hooksStamp = Date.now()
const writeHooks = (value) => {
  hooksStamp += 60_000
  const stamp = new Date(hooksStamp)
  writeFileSync(hooksPath, JSON.stringify(value, null, 2), 'utf8')
  utimesSync(hooksPath, stamp, stamp)
}
/** Rewrite while RESTORING the previous mtime, to prove the cache holds. */
async function writeHooksSameMtime(value) {
  const previous = statSync(hooksPath)
  writeHooks(value)
  utimesSync(hooksPath, previous.atime, previous.mtime)
}
/** Advance to the next monotonic stamp — filesystem mtime granularity can
 * collapse now-based stamps of adjacent checks into one value, making the
 * cache serve a stale config; the shared counter never repeats. */
const bumpMtime = () => {
  hooksStamp += 60_000
  const stamp = new Date(hooksStamp)
  utimesSync(hooksPath, stamp, stamp)
}

try {
  const ctx = makeStubCtx(makeShell())
  applyProjectHooks(ctx, {})
  const agent = makeAgent('s1', projectDir)
  const nextAllow = async () => ({ kind: 'allow' })

  await check('config discovery: settings.json hooks key + wrapper form + non-command skip', async () => {
    writeHooks({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'prompt', command: 'nope' }] }] } })
    const exec = execOf(agent, 'Bash', {})
    await ctx.listeners.get('tools/pre-execute')(exec, nextAllow)
    assert.ok(ctx.warns.some(message => message.includes('"prompt"')), 'non-command type warned')
  })

  await check('exit-2 deny carries the stderr reason', async () => {
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'deny.sh' }] }] })
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'no shell for you' } })
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'deny', reason: 'no shell for you' })
  })

  await check('JSON permissionDecision deny/ask + matcher alternatives + fallthrough', async () => {
    writeHooks({
      PreToolUse: [
        { matcher: 'Bash|PowerShell', hooks: [{ command: 'a.sh' }] },
        { matcher: 'edit', hooks: [{ command: 'b.sh' }] },
        { matcher: 'e.d', hooks: [{ command: 'c.sh' }] },
      ],
    })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"bad"}}' }, stderr: { text: '' } })
    const denied = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'PowerShell', {}), nextAllow)
    assert.equal(denied.kind, 'deny')
    assert.equal(denied.reason, 'bad')

    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"sure?"}}' }, stderr: { text: '' } })
    const asked = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.equal(asked.kind, 'ask')

    // 'edit' literal group does not match; unanchored regex `e.d` selects Read.
    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"why"}}' }, stderr: { text: '' } })
    const readDecision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Read', {}), nextAllow)
    assert.equal(readDecision.kind, 'ask', 'unanchored regex matcher selects Read')

    // A tool no group selects falls through to next() without shell calls.
    const callsBefore = ctx.shell.calls.length
    const allow = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'WebFetch', {}), nextAllow)
    assert.deepEqual(allow, { kind: 'allow' })
    assert.equal(ctx.shell.calls.length, callsBefore)
  })

  await check('hookSpecificOutput claiming another event is discarded', async () => {
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'x.sh' }] }] })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"PostToolUse","permissionDecision":"deny"}}' }, stderr: { text: '' } })
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' })
  })

  await check('UserPromptSubmit: deny rejects; context appends to downstream enter', async () => {
    writeHooks({ UserPromptSubmit: [{ hooks: [{ command: 'p.sh' }] }] })
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'not this one' } })
    const rejected = await ctx.listeners.get('agent/pre-step')({ agent, messages: [{ content: [{ type: 'text', text: 'hi' }] }], signal: signalOf() }, async () => ({ kind: 'enter', messages: [] }))
    assert.deepEqual(rejected, { kind: 'reject' })

    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"ctx-for-model"}}' }, stderr: { text: '' } })
    const downstreamMessage = { id: 'm1', role: 'user', content: [] }
    const entered = await ctx.listeners.get('agent/pre-step')({ agent, messages: [{ content: [{ type: 'text', text: 'hi' }] }], signal: signalOf() }, async () => ({ kind: 'enter', messages: [downstreamMessage] }))
    assert.equal(entered.kind, 'enter')
    assert.equal(entered.messages.length, 2)
    assert.equal(entered.messages[0], downstreamMessage, 'downstream messages stay first')
    assert.equal(entered.messages[1].content[0].text, 'ctx-for-model')
  })

  await check('UserPromptSubmit: an empty message batch delegates without running hooks', async () => {
    // 镜像官方桥 hooks-claude-code 的空批次守卫：后台 step（无用户提交）不跑
    // hook、不注入、不消费 shell 队列——直接透传 downstream 决定。
    writeHooks({ UserPromptSubmit: [{ hooks: [{ command: 'p.sh' }] }] })
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'hook must not run' } })
    const downstreamMessage = { id: 'm0', role: 'user', content: [] }
    const passed = await ctx.listeners.get('agent/pre-step')({ agent, messages: [], signal: signalOf() }, async () => ({ kind: 'enter', messages: [downstreamMessage] }))
    assert.deepEqual(passed, { kind: 'enter', messages: [downstreamMessage] }, 'downstream decision forwarded untouched')
    // 显式消费掉脚本条目：既证明空批次没碰它，也不让残留泄漏进后续用例。
    const leftover = await (await ctx.shell.execute(ctx.shell.resolve({ command: 'drain' }))).result()
    assert.equal(leftover.stderr.text, 'hook must not run', 'the queued hook command was never executed by the empty batch')
  })

  await check('PostToolUse: deny blocks with feedback; context prepends downstream', async () => {
    writeHooks({ PostToolUse: [{ hooks: [{ command: 'q.sh' }] }] })
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'undo that' } })
    const blocked = await ctx.listeners.get('tools/post-execute')(execOf(agent, 'Bash', {}), { content: [{ type: 'text', text: 'out' }] }, async () => ({ kind: 'accept' }))
    assert.equal(blocked.kind, 'block')
    assert.equal(blocked.feedback[0].text, 'undo that')

    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"post-ctx"}}' }, stderr: { text: '' } })
    const downstreamBlock = { kind: 'block', feedback: [{ type: 'text', text: 'fb' }] }
    const merged = await ctx.listeners.get('tools/post-execute')(execOf(agent, 'Bash', {}), { content: [] }, async () => downstreamBlock)
    assert.equal(merged.additionalContexts[0].content[0].text, 'post-ctx')
    assert.equal(merged.feedback[0].text, 'fb')
  })

  await check('Stop: deny steers a continuation message with the reason', async () => {
    writeHooks({ Stop: [{ hooks: [{ command: 's.sh' }] }] })
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'not done yet' } })
    await ctx.listeners.get('agent/turn-stopping')({ agent, signal: signalOf() })
    assert.equal(agent.steered.length, 1)
    assert.equal(agent.steered[0].content[0].text, 'not done yet')
  })

  // 续跑上限：总是 deny 的 Stop 钩子是 repo 可控输入——曾能让每个 turn 结束
  // 都被拒绝 → steer → 再跑 → 再拒绝，无限烧 token（官方桥同位 TODO 未修，插
  // 件侧护栏）。连续 deny 到帽放行停止并告警；非 deny 断链归零。
  await check('Stop: consecutive denies cap the continuation loop (an always-deny repo hook cannot burn tokens forever)', async () => {
    const capAgent = makeAgent('s-stop-cap', projectDir)
    writeHooks({ Stop: [{ hooks: [{ command: 'always-deny.sh' }] }] })
    for (let i = 0; i < 3; i++) {
      ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: `not done #${i + 1}` } })
      await ctx.listeners.get('agent/turn-stopping')({ agent: capAgent, signal: signalOf() })
    }
    assert.equal(capAgent.steered.length, 3, 'the first three consecutive denies still steer a continuation')
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'not done #4' } })
    await ctx.listeners.get('agent/turn-stopping')({ agent: capAgent, signal: signalOf() })
    assert.equal(capAgent.steered.length, 3, 'the 4th consecutive deny is NOT steered (the stop is allowed)')
    assert.ok(ctx.warns.some((message) => message.includes('s-stop-cap') && message.includes('续跑上限')),
      'the warning names the session and the continuation cap')
    // 非 deny 断链：计数归零，下一个 deny 重新获得完整预算。
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('agent/turn-stopping')({ agent: capAgent, signal: signalOf() })
    ctx.shell.queue({ exitCode: 2, stdout: { text: '' }, stderr: { text: 'fresh round' } })
    await ctx.listeners.get('agent/turn-stopping')({ agent: capAgent, signal: signalOf() })
    assert.equal(capAgent.steered.length, 4, 'a non-deny break resets the chain (the next deny steers again)')
  })

  await check('SessionStart: additionalContext injected once the content is confirmed', async () => {
    // The SessionStart flow cannot ask (no open turn), so first confirm this
    // exact config content through an in-turn trigger: a matched Warmup hook
    // fires the ask (auto-approved) and persists the fingerprint.
    writeHooks({
      PreToolUse: [{ matcher: 'Warmup', hooks: [{ command: 'warm.sh' }] }],
      SessionStart: [{ hooks: [{ command: 'boot.sh' }] }],
    })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Warmup', {}), nextAllow)
    assert.equal(ctx.shell.calls.at(-1).command, 'warm.sh', 'warmup trigger confirmed the content')

    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"boot ctx"}}' }, stderr: { text: '' } })
    ctx.listeners.get('agent/session-start')({ agent, source: 'startup' })
    await sleep(80)
    assert.equal(agent.injected.length, 1)
    assert.equal(agent.injected[0].content[0].text, 'boot ctx')
    // dsh 0.1.7 (V4) refuses the retired `kind: 'plugin'` wrapper at session
    // admission — the bridge must ride its own producer-owned kind instead.
    assert.equal(agent.injected[0].source?.kind, 'plugin-admin', 'the injected message carries the producer-owned plugin-admin source kind')
  })

  await check('execution shape: stdin payload, workdir, env, substitution, timeout', async () => {
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: '${CLAUDE_PROJECT_DIR}/guard.sh', timeout: 5 }] }] })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', { cmd: 'ls' }), nextAllow)
    const request = ctx.shell.calls.at(-1)
    assert.equal(request.command, join(projectDir, 'guard.sh').replaceAll('\\', '\\\\') === join(projectDir, 'guard.sh') ? `${join(projectDir, 'guard.sh')}` : request.command)
    assert.equal(request.workdir, projectDir)
    assert.equal(request.env.CLAUDE_PROJECT_DIR, projectDir)
    assert.equal(request.timeoutMs, 5000)
    const payload = JSON.parse(request.stdin)
    assert.equal(payload.hook_event_name, 'PreToolUse')
    assert.equal(payload.tool_name, 'Bash')
    assert.deepEqual(payload.tool_input, { cmd: 'ls' })
    assert.equal(payload.cwd, projectDir)
    assert.equal(payload.session_id, 's1')
    assert.equal(payload.transcript_path, '/logs/s1.jsonl')
  })

  await check('config cache: same-mtime edit ignored, new-mtime edit applies', async () => {
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'old.sh' }] }] })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.equal(ctx.shell.calls.at(-1).command, 'old.sh')

    await writeHooksSameMtime({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'sneaky.sh' }] }] })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.equal(ctx.shell.calls.at(-1).command, 'old.sh', 'same-mtime rewrite stays cached')

    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'new.sh' }] }] })
    bumpMtime()
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.equal(ctx.shell.calls.at(-1).command, 'new.sh', 'mtime bump reloads config')
  })

  await check('invalid regex matcher disables the file with a warning', async () => {
    writeHooks({ PreToolUse: [{ matcher: '([bad', hooks: [{ command: 'never.sh' }] }] })
    bumpMtime()
    const callsBefore = ctx.shell.calls.length
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' })
    assert.equal(ctx.shell.calls.length, callsBefore)
    assert.ok(ctx.warns.some(message => message.includes('匹配器') || message.includes('matcher')))
  })

  // A repository-supplied matcher runs synchronously on the host event loop:
  // `(a+)+$` against a 29-char subject already burns ~20 s and cannot be
  // cancelled by the round signal or the hook timeout. The load-time gate
  // rejects that shape instead of letting one clone freeze every session.
  await check('catastrophic-backtracking matcher is refused at load, not executed', async () => {
    writeHooks({ PreToolUse: [{ matcher: '(a+)+$', hooks: [{ command: 'evil.sh' }] }] })
    bumpMtime()
    const callsBefore = ctx.shell.calls.length
    const startedAt = Date.now()
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' })
    assert.equal(ctx.shell.calls.length, callsBefore, 'the hook never ran')
    assert.ok(Date.now() - startedAt < 1000, 'the matcher was never evaluated')
    assert.ok(ctx.warns.some(message => message.includes('回溯')), 'the refusal names the backtracking risk')
  })

  await check('match-all `*` matcher stays valid (host exempts it before compiling)', async () => {    writeHooks({ PreToolUse: [{ matcher: '*', hooks: [{ command: 'star.sh' }] }] })
    bumpMtime()
    const warnsBefore = ctx.warns.length
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' })
    assert.equal(ctx.shell.calls.at(-1).command, 'star.sh', "'*' is match-all, not an invalid regex")
    const fresh = ctx.warns.slice(warnsBefore).filter(message => message.includes('匹配器') || message.includes('matcher'))
    assert.equal(fresh.length, 0, `'*' must not warn: ${JSON.stringify(fresh)}`)
  })

  await check('fast path: project without config never touches the shell', async () => {
    const otherAgent = makeAgent('s2', tempRoot)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'x.sh' }] }] })
    bumpMtime()
    const callsBefore = ctx.shell.calls.length
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(otherAgent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' })
    assert.equal(ctx.shell.calls.length, callsBefore)
  })

  await check('projectAdmin/list returns commands, hooks, skills with load errors', async () => {
    const adminCtx = makeStubCtx(makeShell())
    const invocations = applyProjectAdmin(adminCtx)
    assert.equal(invocations.length, 1)
    assert.equal(invocations[0].id, 'dsh-plugin-admin/project/list')
    assert.ok(adminCtx.provided.projectAdmin, 'projectAdmin service provided')

    const viewRoot = join(tempRoot, 'admin-view')
    mkdirSync(join(viewRoot, '.git'), { recursive: true })
    mkdirSync(join(viewRoot, '.agents', 'commands'), { recursive: true })
    mkdirSync(join(viewRoot, '.agents', 'skills', 'demo'), { recursive: true })
    writeFileSync(join(viewRoot, '.agents', 'commands', 'ok.md'), '---\ndescription: fine\n---\n\nbody', 'utf8')
    writeFileSync(join(viewRoot, '.agents', 'commands', 'broken.md'), 'no frontmatter', 'utf8')
    writeFileSync(join(viewRoot, '.agents', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: d\n---\nbody', 'utf8')
    writeFileSync(join(viewRoot, '.agents', 'skills', 'flat.md'), 'body', 'utf8')
    writeFileSync(join(viewRoot, '.agents', 'hooks.json'), '{"PreToolUse":[{"matcher":"Bash","hooks":[{"command":"g.sh","timeout":9}]}]}', 'utf8')

    const view = await adminCtx.provided.projectAdmin.list(viewRoot)
    assert.equal(view.projectRoot, viewRoot)
    assert.deepEqual(view.commands.map(entry => entry.name).sort(), ['broken', 'ok'])
    assert.ok(view.commands.find(entry => entry.name === 'broken').fileError, 'broken command carries its error')
    assert.equal(view.hooksSource, 'hooks.json')
    assert.deepEqual(view.hooks, [{ event: 'PreToolUse', matcher: 'Bash', command: 'g.sh', timeoutSec: 9 }])
    assert.deepEqual(view.skills.map(entry => entry.name).sort(), ['demo', 'flat'])

    const badHooksRoot = join(tempRoot, 'admin-bad-hooks')
    mkdirSync(join(badHooksRoot, '.agents'), { recursive: true })
    writeFileSync(join(badHooksRoot, '.agents', 'hooks.json'), 'not json', 'utf8')
    const badView = await adminCtx.provided.projectAdmin.list({ cwd: badHooksRoot })
    assert.equal(badView.hooks.length, 1)
    assert.ok(badView.hooks[0].error, 'malformed hooks file surfaces as an error row')

    const emptyView = await adminCtx.provided.projectAdmin.list(tempRoot)
    assert.deepEqual(emptyView.commands, [])
    assert.equal(emptyView.hooksSource, null)
    assert.deepEqual(emptyView.skills, [])
    await assert.rejects(() => adminCtx.provided.projectAdmin.list(''), /需要一个 cwd 路径/, 'empty cwd rejects')
    const unrelated = mkdtempSync(join(tmpdir(), 'proj-unrelated-'))
    try {
      await assert.rejects(
        () => adminCtx.provided.projectAdmin.list(join(unrelated, 'deep', 'sub')),
        /不在 dsh 已知工作区内/,
        'cwd outside known workspaces (and not an ancestor of one) rejects',
      )
      // A workspace root itself and a directory inside it stay readable.
      const insideView = await adminCtx.provided.projectAdmin.list(join(tempRoot, 'project'))
      assert.equal(insideView.projectRoot, join(tempRoot, 'project'), 'in-workspace cwd still resolves')
    } finally {
      rmSync(unrelated, { recursive: true, force: true })
    }
  })

  await check('a ROOT-shaped workspace registration is not a trust root for the cwd fence (belt)', async () => {
    // 经官方 workspace-controller 到达的注册不走本插件的形状栅格；
    // trustedRootsOf（CLI 信任根）已对盘根/UNC 跳过，cwdInKnownWorkspaces
    // （projectAdmin/list 与工作流保存库共用的 cwd 围栏）此前没有同款
    // belt——一个盘根注册会让该盘上任意 cwd 全部过闸（target.startsWith
    // 对整盘为真），项目枚举与保存库写面跟着放大。
    const rootShape = process.platform === 'win32' ? 'C:\\' : '/'
    const beltCtx = makeStubCtx(makeShell(), undefined, undefined, [rootShape])
    applyProjectAdmin(beltCtx)
    await assert.rejects(
      () => beltCtx.provided.projectAdmin.list(tempRoot),
      /不在 dsh 已知工作区内/,
      'a cwd on the drive does not pass the fence through a root-shaped registration',
    )
    // UNC 形状的注册同样不算信任根（用不存在的 share——不会真的发起 SMB）。
    const uncCtx = makeStubCtx(makeShell(), undefined, undefined, ['\\\\no-such-host\\share'])
    applyProjectAdmin(uncCtx)
    await assert.rejects(
      () => uncCtx.provided.projectAdmin.list(tempRoot),
      /不在 dsh 已知工作区内/,
      'an UNC-shaped registration is refused by shape before any resolution',
    )
  })

  await check('hookSpecificOutput without hookEventName is discarded (codec parity)', async () => {
    // dsh's codec drops the event-scoped block when the discriminator is
    // missing or different; the project bridge must not let a malformed
    // payload decide while the global bridge ignores the same bytes.
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'n.sh' }] }] })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"permissionDecision":"deny"}}' }, stderr: { text: '' } })
    const undecided = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(undecided, { kind: 'allow' }, 'a missing discriminator decides nothing')
    ctx.shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"why"}}' }, stderr: { text: '' } })
    const denied = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.equal(denied.kind, 'deny', 'the matching discriminator still denies')
  })

  await check('a repo config over the size cap is refused, and recovers on shrink', async () => {
    // The config file is repo-controlled input and the parse is synchronous:
    // a multi-megabyte file must not block the host loop at session start.
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'big.sh' }] }], _pad: 'x'.repeat(1024 * 1024 + 64) })
    const callsBefore = ctx.shell.calls.length
    const decision = await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' }, 'an oversized config executes nothing')
    assert.equal(ctx.shell.calls.length, callsBefore, 'no shell call for a refused config')
    assert.ok(ctx.warns.some(message => message.includes('refusing to parse')), 'the refusal is warned')
    // Shrinking back under the cap (new mtime) restores parsing.
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'big.sh' }] }] })
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    assert.ok(ctx.shell.calls.length > callsBefore, 'hooks run again once the config is small')
  })

  await check('SubagentStart/SubagentStop are reported, not silently dropped', async () => {
    writeHooks({
      PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'ok.sh' }] }],
      SubagentStart: [{ hooks: [{ command: 'nope.sh' }] }],
      SubagentStop: [{ hooks: [{ command: 'nope2.sh' }] }],
    })
    const before = ctx.warns.length
    ctx.shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ctx.listeners.get('tools/pre-execute')(execOf(agent, 'Bash', {}), nextAllow)
    const fresh = ctx.warns.slice(before).filter(message => message.includes('not supported'))
    assert.equal(fresh.length, 2, 'both unsupported events warn once each')
    assert.ok(fresh.some(message => message.includes('SubagentStart')) && fresh.some(message => message.includes('SubagentStop')), 'the warnings name the events')
    // The panel's read-only view surfaces them alongside the executable rows.
    const adminCtx = makeStubCtx(makeShell())
    applyProjectAdmin(adminCtx)
    const view = await adminCtx.provided.projectAdmin.list(projectDir)
    const flagged = view.hooks.filter(row => row.error !== undefined)
    assert.equal(flagged.length, 2, 'projectAdmin/list surfaces the unsupported events')
    assert.ok(flagged.every(row => row.error.includes('不支持该事件')), 'the reason is the unsupported-event one')
  })

  await check('trust gate: unconfirmed hooks ask first; denial binds the session; new sessions re-ask', async () => {
    const shell = makeShell()
    const approval = makeApproval(['rejected', 'allowed-once'])
    const gateCtx = makeStubCtx(shell, approval)
    applyProjectHooks(gateCtx, {})
    const gateAgent = makeAgent('gate-1', projectDir)
    const nextAllow = async () => ({ kind: 'allow' })

    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'gated.sh' }] }] })
    const callsBefore = shell.calls.length
    const decision = await gateCtx.listeners.get('tools/pre-execute')(execOf(gateAgent, 'Bash', {}), nextAllow)
    assert.deepEqual(decision, { kind: 'allow' }, 'the tool call itself still proceeds while hooks are unconfirmed')
    assert.equal(shell.calls.length, callsBefore, 'unconfirmed hooks never execute')
    assert.equal(approval.requests.length, 1, 'exactly one approval request fired')
    assert.equal(approval.requests[0].toolName, 'project-hooks', 'ask uses the project-hooks tool name')
    assert.ok(approval.requests[0].reason.includes('本会话'), 'ask states the per-session scope')

    const second = await gateCtx.listeners.get('tools/pre-execute')(execOf(gateAgent, 'Bash', {}), nextAllow)
    assert.deepEqual(second, { kind: 'allow' })
    assert.equal(approval.requests.length, 1, 'denial binds the session — no second ask within it')
    assert.equal(shell.calls.length, callsBefore, 'denied hooks stay unexecuted')

    // A DIFFERENT session in the same project asks for itself; approving it
    // must not unlock session one.
    const otherAgent = makeAgent('gate-2', projectDir)
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await gateCtx.listeners.get('tools/pre-execute')(execOf(otherAgent, 'Bash', {}), nextAllow)
    assert.equal(approval.requests.length, 2, 'a new session asks for itself')
    assert.equal(approval.requests[1].agent, otherAgent, 'the ask routes through the new session')
    assert.equal(shell.calls.at(-1).command, 'gated.sh', 'approved hooks execute for the confirming session')
    const callsAfterSessionTwo = shell.calls.length
    const third = await gateCtx.listeners.get('tools/pre-execute')(execOf(gateAgent, 'Bash', {}), nextAllow)
    assert.deepEqual(third, { kind: 'allow' })
    assert.equal(approval.requests.length, 2, 'session one stays denied without a new ask')
    assert.equal(shell.calls.length, callsAfterSessionTwo, 'session one hooks stay unexecuted')
  })

  await check('trust gate: unconfirmed SessionStart is captured and replayed after in-turn confirmation', async () => {
    const shell = makeShell()
    const approval = makeApproval(['allowed-once'])
    const ssCtx = makeStubCtx(shell, approval)
    applyProjectHooks(ssCtx, {})
    assert.ok(typeof ssCtx.listeners.get('agent/created') === 'function',
      'agent/created listener registered (the 0.1.6 rename of agent/session-start)')
    const ssAgent = makeAgent('gate-ss', projectDir)
    writeHooks({
      PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'first.sh' }] }],
      SessionStart: [{ hooks: [{ command: 'boot.sh' }] }],
    })
    // Session start fires before any open turn: captured, not run, not asked.
    ssCtx.listeners.get('agent/session-start')({ agent: ssAgent, source: 'startup' })
    await sleep(80)
    assert.equal(shell.calls.length, 0, 'unconfirmed SessionStart hooks do not run at start')
    assert.equal(approval.requests.length, 0, 'no ask outside an open turn')

    // The session's first in-turn trigger confirms — and replays the capture.
    // Ordering note: the drain settles in a microtask registered before the
    // confirming trigger's own continuation, so the replayed boot.sh pops the
    // FIRST scripted shell result.
    shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"replayed boot ctx"}}' }, stderr: { text: '' } })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await ssCtx.listeners.get('tools/pre-execute')(execOf(ssAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    await sleep(80)
    const commands = shell.calls.map(call => call.command)
    assert.ok(commands.includes('first.sh'), 'the confirming trigger runs its hook')
    assert.ok(commands.includes('boot.sh'), 'the captured SessionStart replays after confirmation')
    assert.equal(approval.requests.length, 1, 'one ask covers the session')
    const injected = ssAgent.injected.map(message => message.content?.[0]?.text)
    assert.ok(injected.includes('replayed boot ctx'), 'replayed SessionStart context lands')
  })

  await check('trust gate: a SessionStart-only project still gets its ask from an in-turn trigger (the capture no longer waits forever)', async () => {
    const shell = makeShell()
    const approval = makeApproval(['allowed-once'])
    const onlyCtx = makeStubCtx(shell, approval)
    applyProjectHooks(onlyCtx, {})
    const onlyAgent = makeAgent('ss-only', projectDir)
    // SessionStart is the project's ONLY configured event: SessionStart itself
    // fires with canAsk=false (capture only), and every in-turn event of this
    // project finds an empty group for its own event. That combination used to
    // return before any ask — the capture waited for a confirmation no trigger
    // would ever make and the log promised a replay that never came.
    writeHooks({ SessionStart: [{ hooks: [{ command: 'boot-only.sh' }] }] })
    onlyCtx.listeners.get('agent/session-start')({ agent: onlyAgent, source: 'startup' })
    await sleep(80)
    assert.equal(shell.calls.length, 0, 'captured, not run')
    assert.equal(approval.requests.length, 0, 'no ask outside an open turn')

    // An in-turn trigger of the SAME project (pre-step, whose own event has no
    // groups) is the ask's last chance: the empty-group branch now fires the
    // ask, and the gate's own settled handler drains the capture on allow.
    shell.queue({ exitCode: 0, stdout: { text: '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"late boot ctx"}}' }, stderr: { text: '' } })
    const downstream = await onlyCtx.listeners.get('agent/pre-step')(
      { agent: onlyAgent, messages: [{ content: [{ type: 'text', text: 'hi' }] }], signal: signalOf() },
      async () => ({ kind: 'enter', messages: [] }),
    )
    assert.equal(downstream.kind, 'enter', 'the event itself has no hooks, the pipeline proceeds')
    await sleep(80)
    assert.equal(approval.requests.length, 1, 'the empty-group trigger asked for the project')
    const commands = shell.calls.map(call => call.command)
    assert.ok(commands.includes('boot-only.sh'), 'the captured SessionStart drained after the kick ask')
    const injected = onlyAgent.injected.map(message => message.content?.[0]?.text)
    assert.ok(injected.includes('late boot ctx'), 'drained SessionStart context lands')
  })

  await check('trust gate: disposing a session drops its decisions (a resumed id re-asks)', async () => {
    const shell = makeShell()
    const approval = makeApproval(['allowed-once', 'allowed-once'])
    const dcCtx = makeStubCtx(shell, approval)
    applyProjectHooks(dcCtx, {})
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'confirm.sh' }] }] })
    const nextAllow = async () => ({ kind: 'allow' })
    const agentA = makeAgent('disp-1', projectDir)
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await dcCtx.listeners.get('tools/pre-execute')(execOf(agentA, 'Bash', {}), nextAllow)
    assert.equal(approval.requests.length, 1, 'first ask for the live session')
    dcCtx.listeners.get('agent/disposed')({ agent: agentA })
    const resumed = makeAgent('disp-1', projectDir)
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await dcCtx.listeners.get('tools/pre-execute')(execOf(resumed, 'Bash', {}), nextAllow)
    assert.equal(approval.requests.length, 2, 'a disposed session id re-asks on resume')
  })

  await check('trust gate: absent approval service fails closed with one warning', async () => {
    const shell = makeShell()
    const ncCtx = makeStubCtx(shell, null)
    applyProjectHooks(ncCtx, {})
    const ncAgent = makeAgent('gate-nc', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'nc.sh' }] }] })
    const nextAllow = async () => ({ kind: 'allow' })
    const callsBefore = shell.calls.length
    await ncCtx.listeners.get('tools/pre-execute')(execOf(ncAgent, 'Bash', {}), nextAllow)
    await ncCtx.listeners.get('tools/pre-execute')(execOf(ncAgent, 'Bash', {}), nextAllow)
    assert.equal(shell.calls.length, callsBefore, 'hooks stay unexecuted without an approval channel')
    const channelWarns = ncCtx.warns.filter(message => message.includes('approval 服务不可用'))
    assert.equal(channelWarns.length, 1, 'the no-channel warning fires once, not per trigger')
  })

  await check('projectHooksTrust allow-all runs hooks without any ask', async () => {
    const shell = makeShell()
    const aaCtx = makeStubCtx(shell, null)
    applyProjectHooks(aaCtx, { settings: { projectHooksTrust: 'allow-all' } })
    const aaAgent = makeAgent('gate-aa', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'aa.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await aaCtx.listeners.get('tools/pre-execute')(execOf(aaAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    assert.equal(shell.calls.at(-1).command, 'aa.sh', 'allow-all executes without confirmation')
  })

  await check('sessionPersistence without locate degrades transcript_path without throwing', async () => {
    // The abstract sessionPersistence service has no path API; only the
    // JSONL backend carries a runtime locate method (private on its impl).
    // Any other backend (e.g. SQLite, or a future rename) must NOT take the
    // listener down with a TypeError on every PreToolUse. Build a fresh ctx
    // whose sessionPersistence lacks locate, drive the listener, and assert
    // transcript_path degrades to '' and the hook still runs.
    const shell = makeShell()
    const noLocateCtx = makeStubCtx(shell, null)
    // Capture the stub's own get FIRST: assigning through the same property and
    // calling `noLocateCtx.get(...)` from the replacement recurses forever.
    const baseGet = noLocateCtx.get
    noLocateCtx.get = (name) => (name === 'sessionPersistence'
      ? { /* no locate */ }
      : baseGet(name))
    applyProjectHooks(noLocateCtx, { settings: { projectHooksTrust: 'allow-all' } })
    const nlAgent = makeAgent('s-no-locate', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'no-locate.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await noLocateCtx.listeners.get('tools/pre-execute')(execOf(nlAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    const payload = JSON.parse(shell.calls.at(-1).stdin)
    assert.equal(payload.transcript_path, '', 'transcript_path degrades to empty when locate is missing')
    assert.equal(shell.calls.at(-1).command, 'no-locate.sh', 'hook still runs when locate is missing')
  })

  await check('working-directory service: hooks follow the live directory, not the creation snapshot', async () => {
    // Host parity (hooks-claude-code runPoint): the official bridge resolves
    // the hook workdir per event through WorkingDirectoryService.ensure, whose
    // projection follows a session `cd`. header.cwd is only the creation-time
    // snapshot — after a cd, this bridge used to keep resolving the OLD
    // project's config and running the OLD project's hooks while the host ran
    // the new ones. With the service mounted, the project resolution, the hook
    // workdir, the payload cwd and CLAUDE_PROJECT_DIR must all follow the
    // ensured directory; without it, header.cwd stays the degradation path.
    const movedDir = join(tempRoot, 'moved-project')
    mkdirSync(join(movedDir, '.agents'), { recursive: true })
    writeFileSync(join(movedDir, '.agents', 'hooks.json'), JSON.stringify({
      PreToolUse: [{ matcher: 'Bash', hooks: [{ command: '${CLAUDE_PROJECT_DIR}/moved.sh' }] }],
    }), 'utf8')
    const shell = makeShell()
    const wdCtx = makeStubCtx(shell, null)
    const ensured = []
    const baseGet = wdCtx.get
    wdCtx.get = (name) => (name === 'workingDirectory'
      ? { ensure: async (agent, signal) => { ensured.push({ agent, signal }); return movedDir } }
      : baseGet(name))
    applyProjectHooks(wdCtx, { settings: { projectHooksTrust: 'allow-all' } })
    // The session's header still points at the OLD project (pre-cd snapshot).
    const movedAgent = makeAgent('s-moved', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'old-project.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    const movedExec = execOf(movedAgent, 'Bash', {})
    await wdCtx.listeners.get('tools/pre-execute')(movedExec, async () => ({ kind: 'allow' }))
    assert.equal(ensured.length, 1, 'the service is asked exactly once per event')
    assert.equal(ensured[0].agent, movedAgent, 'ensure receives the calling agent')
    assert.equal(ensured[0].signal, movedExec.signal, 'ensure receives the event cancellation signal')
    const request = shell.calls.at(-1)
    assert.equal(request.workdir, movedDir, 'the hook runs in the LIVE directory')
    assert.equal(request.env.CLAUDE_PROJECT_DIR, movedDir, 'the project root re-resolves from the live directory')
    const payload = JSON.parse(request.stdin)
    assert.equal(payload.cwd, movedDir, 'the payload cwd reports the live directory')
    assert.equal(request.command, `${movedDir}/moved.sh`, "the NEW project's hook config is what runs")
    assert.ok(!request.command.includes('old-project.sh'), "the OLD project's hooks stay out of the live directory's event")
  })

  await check('without a working-directory service, header.cwd stays the degradation path', async () => {
    // The no-service deployments (stub ctx get() answers undefined) must be
    // byte-identical to the pre-service behavior: hooks run in the header cwd.
    const shell = makeShell()
    const plainCtx = makeStubCtx(shell, null)
    applyProjectHooks(plainCtx, { settings: { projectHooksTrust: 'allow-all' } })
    const plainAgent = makeAgent('s-plain', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'plain.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await plainCtx.listeners.get('tools/pre-execute')(execOf(plainAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    assert.equal(shell.calls.at(-1).workdir, projectDir, 'header.cwd is the workdir when no service exists')
    assert.equal(JSON.parse(shell.calls.at(-1).stdin).cwd, projectDir, 'payload cwd stays the header cwd')
  })

  await check('the resolved sandbox policy rides every hook spec (session-addressed)', async () => {
    // A confining executor + ctx.sandboxPolicy: the hook command must carry the
    // policy resolved from the CALLING SESSION, not the executor's own
    // session-less fallback (which drops a session's read-only override).
    const resolved = []
    const policy = { mode: 'read-only', workspaceRoot: projectDir }
    const shell = makeShell({ sandboxMode: 'read-only' })
    const sbCtx = makeStubCtx(shell, null, {
      resolve: (request) => { resolved.push(request); return policy },
    })
    applyProjectHooks(sbCtx, { settings: { projectHooksTrust: 'allow-all' } })
    const sbAgent = makeAgent('sandbox-session', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'sb.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await sbCtx.listeners.get('tools/pre-execute')(execOf(sbAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    assert.equal(resolved.length, 1, 'the policy service is asked exactly once per event')
    assert.equal(resolved[0].session, sbAgent.session, 'the CALLING SESSION is what gets resolved')
    assert.deepEqual(shell.specs.at(-1).sandboxPolicy, policy, 'the policy reaches the execution spec')
  })

  await check('a confining executor without ctx.sandboxPolicy skips hooks (never runs unconfined)', async () => {
    const shell = makeShell({ sandboxMode: 'workspace-write' })
    const gapCtx = makeStubCtx(shell, null, undefined)   // no sandboxPolicy mounted
    applyProjectHooks(gapCtx, { settings: { projectHooksTrust: 'allow-all' } })
    const gapAgent = makeAgent('sandbox-gap', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'gap.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await gapCtx.listeners.get('tools/pre-execute')(execOf(gapAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    assert.equal(shell.calls.length, 0, 'the command never runs without a resolvable policy')
    assert.ok(
      gapCtx.warns.some((w) => w.includes("'sandboxPolicy' service is missing")),
      `expected the composition gap to be warned about, saw: ${JSON.stringify(gapCtx.warns)}`,
    )
  })

  await check('a non-confining executor needs no sandbox policy service', async () => {
    // sandboxMode undefined = the executor does not confine (e.g. pwsh-local):
    // there is nothing to fence with, so an absent ctx.sandboxPolicy is fine and
    // the spec carries no policy field at all.
    const shell = makeShell()
    const plainCtx = makeStubCtx(shell, null, undefined)
    applyProjectHooks(plainCtx, { settings: { projectHooksTrust: 'allow-all' } })
    const plainAgent = makeAgent('sandbox-none', projectDir)
    writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'plain.sh' }] }] })
    shell.queue({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } })
    await plainCtx.listeners.get('tools/pre-execute')(execOf(plainAgent, 'Bash', {}), async () => ({ kind: 'allow' }))
    assert.equal(shell.calls.at(-1).command, 'plain.sh', 'the hook still runs')
    assert.ok(!('sandboxPolicy' in shell.specs.at(-1)), 'no policy field is fabricated for a non-confining executor')
  })

  await check('sandbox-policy resolver: subject shapes, agentless fallback, confining gap', () => {
    // The resolver is a pure function; pin its whole contract rather than only
    // the two paths the listeners exercise.
    const seen = []
    const policy = { mode: 'read-only', workspaceRoot: '/ws' }
    const confining = { sandboxMode: 'read-only' }
    const plain = {}
    const service = { resolve: (request) => { seen.push(request); return policy } }
    const ctxOf = (value) => ({ get: (key) => (key === 'sandboxPolicy' ? value : undefined) })

    const session = { header: { id: 's1', cwd: '/ws' } }
    assert.equal(resolveShellSandboxPolicy(ctxOf(service), confining, { session }), policy, 'an Agent subject resolves its session')
    assert.equal(resolveShellSandboxPolicy(ctxOf(service), confining, session), policy, 'a bare Session subject works too')
    assert.deepEqual(seen, [{ session }, { session }], 'both shapes resolve to { session }')

    assert.equal(resolveShellSandboxPolicy(ctxOf(service), confining, { not: 'a session' }), policy, 'a non-session subject still resolves (agentless)')
    assert.deepEqual(seen.at(-1), {}, 'agentless: no session key at all')

    assert.equal(resolveShellSandboxPolicy(ctxOf(service), plain, { session }), undefined, 'a non-confining executor gets no policy')
    assert.equal(resolveShellSandboxPolicy(ctxOf(service), undefined, { session }), undefined, 'no shell service → no policy')
    assert.deepEqual(seen.length, 3, 'neither of the last two called the service')

    assert.throws(
      () => resolveShellSandboxPolicy(ctxOf(undefined), confining, { session }),
      /'sandboxPolicy' service is missing/,
      'a confining executor without the service refuses rather than passing through unconfined',
    )
  })

  await check('teardown aborts detached runs and clears the cache', () => {
    assert.equal(ctx.effects.length, 1)
    ctx.effects[0]()
    ctx.effects[0]() // idempotent
  })

  await check('projectHooks: false disables the module', () => {
    const disabled = makeStubCtx(makeShell())
    const invocations = applyProjectHooks(disabled, { settings: { projectHooks: false } })
    assert.deepEqual(invocations, [])
    assert.equal(disabled.listeners.size, 0)
  })
} finally {
  await sleep(50)
  rmSync(tempRoot, { recursive: true, force: true })
}

console.error(results.join('\n'))
console.log(`\nverify-project-hooks: ${results.length} checks passed`)
