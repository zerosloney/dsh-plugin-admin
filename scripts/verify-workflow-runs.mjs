/**
 * verify-workflow-runs.mjs — P2 自检：状态机 / journal / step cache / amend / resume
 *
 * 跑法：node scripts/verify-workflow-runs.mjs
 *
 * 用最小 mock ctx（subagents + jobs + 可选 shell），真实写盘到临时目录。
 * 不依赖真实 dsh 宿主；宿主集成由 integration-check.mjs 覆盖。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunRegistry } from '../lib/workflow-runs.js'

let failures = 0
async function check(name, fn) {
  try { await fn(); console.log(`  ok  ${name}`) }
  catch (err) { failures += 1; console.error(`  FAIL ${name}: ${err.message}`) }
}

// ─── 测试夹具 ──────────────────────────────────────────────────────────────────

function makeCtx({ slow = false } = {}) {
  let agentCalls = 0
  const started = []
  const jobsHooks = []
  const jobSpecs = []
  return {
    ctx: {
      get: (key) => {
        if (key === 'subagents') return {
          start: async (name, request) => {
            agentCalls += 1
            const promptText = String(request.prompt[0]?.text || '')
            started.push(promptText)
            // 慢 agent 让 cancel 有窗口介入
            const work = slow
              ? new Promise((r) => setTimeout(r, 60))
              : Promise.resolve()
            return {
              result: work.then(() => ({
                stopReason: 'completed',
                output: [{ type: 'text', text: `result:${promptText}` }],
              })),
              dispose: async () => {},
            }
          },
        }
        if (key === 'jobs') return {
          start: (spec) => {
            const id = `job_${Math.random().toString(36).slice(2, 6)}`
            jobSpecs.push(spec)
            // 立即跑 run()，拿 hooks
            const hooks = spec.run()
            jobsHooks.push(hooks)
            // 异步等完成，不阻塞测试
            hooks.done.catch(() => {})
            return id
          },
        }
        return undefined
      },
    },
    agentCalls: () => agentCalls,
    started: () => started,
    jobsHooks: () => jobsHooks,
    jobSpecs: () => jobSpecs,
  }
}

function makeRegistry(ctx, dshHome, opts = {}) {
  let seq = 0
  const queue = []
  let tail = Promise.resolve()
  const enqueue = (op) => {
    const run = tail.then(op, op)
    tail = run.catch(() => {})
    return run
  }
  return createRunRegistry({ ctx, enqueue, dshHome, maxConcurrency: 4, ...opts })
}

// ─── 运行 ─────────────────────────────────────────────────────────────────────

const tmpBase = mkdtempSync(join(tmpdir(), 'wf-runs-'))
let reg
let ctxBundle

async function runToDone(startResult, registry) {
  // start() 返回后脚本在后台跑；轮询到终态。
  const id = startResult.id
  if (!id) throw new Error(`start rejected: ${JSON.stringify(startResult.diagnostics)}`)
  for (let i = 0; i < 200; i++) {
    const rec = registry.get(id)
    if (rec && (rec.status === 'completed' || rec.status === 'errored' || rec.status === 'stopped')) return rec
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`run ${id} did not settle`)
}

console.log('createRunRegistry:')

await check('simple run completes with results', async () => {
  ctxBundle = makeCtx()
  const home = join(tmpBase, 'a')
  reg = makeRegistry(ctxBundle.ctx, home)
  const { id, diagnostics } = await reg.start({
    script: `
      const a = await agent('task one')
      const b = await agent('task two')
      return a + '|' + b
    `,
    parent: { id: 'sess-parent' },
    args: {},
  })
  assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics))
  const rec = await runToDone({ id }, reg)
  assert.equal(rec.status, 'completed')
  assert.equal(rec.result, 'result:task one|result:task two')
  assert.equal(ctxBundle.agentCalls(), 2)
  // ctx.jobs 桥接的 done 必须是宿主 JobOutcome（status/detail?/result?）——
  // 完成文本走 `result`；旧实现写 `output`，宿主 settle 只读 detail/result，
  // 文本会被静默丢弃（该字段名错位已由本断言钉死在正确的一边）。
  const hooks = ctxBundle.jobsHooks()[0]
  assert.ok(hooks, 'job bridged to ctx.jobs')
  const outcome = await hooks.done
  assert.equal(outcome.status, 'completed')
  assert.match(outcome.result, /completed in 2 steps/)
  assert.equal(outcome.output, undefined, 'no stray legacy field: the host contract has no output key')
  // dsh 0.1.7 起 owner 是 SessionId（字符串），不再是 Agent 实例。
  const jobSpec = ctxBundle.jobSpecs()[0]
  assert.equal(jobSpec.owner, 'sess-parent', 'owner passes the session id, not the Agent object')
})

await check('record persists to disk', async () => {
  const home = join(tmpBase, 'b')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `return await agent('persisted')`,
    parent: { id: 'sess-p' },
  })
  const rec = await runToDone({ id }, r)
  const files = readdirSync(join(home, 'workflows', 'runs'))
  assert.ok(files.some((f) => f.startsWith('wf_') && f.endsWith('.json')), 'run file written')
  const rec2 = r.get(id)
  assert.equal(rec2.status, 'completed')
  assert.equal(rec2.result, 'result:persisted')
  assert.equal(rec2.parentSessionId, 'sess-p', 'records the parent session for resume/amend affinity')
})

await check('parallel fan-out spawns all agents', async () => {
  const home = join(tmpBase, 'c')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `
      const items = ['x', 'y', 'z']
      const results = await parallel(items.map((i) => () => agent('do ' + i)))
      return results.join(',')
    `,
    parent: { id: 'sess-par' },
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  assert.equal(rec.result, 'result:do x,result:do y,result:do z')
})

await check('TS script compiles and runs', async () => {
  const home = join(tmpBase, 'd')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id, diagnostics } = await r.start({
    script: `
      interface W { name: string }
      const w: W = { name: 'ts' }
      return await agent('hello ' + w.name)
    `,
    parent: { id: 'sess-ts' },
  })
  assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics))
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  assert.equal(rec.result, 'result:hello ts')
})

await check('broken script rejected at start with diagnostics', async () => {
  const home = join(tmpBase, 'e')
  const r = makeRegistry(ctxBundle.ctx, home)
  const res = await r.start({
    script: `const x: { = 1`,
    parent: { id: 'sess-bad' },
  })
  assert.equal(res.id, null)
  assert.ok(res.diagnostics.length > 0, 'diagnostics reported')
  assert.equal(res.status, 'errored')
})

await check('runtime error marks run errored', async () => {
  const home = join(tmpBase, 'f')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `throw new Error('boom')`,
    parent: { id: 'sess-err' },
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'errored')
  assert.match(rec.error, /boom/)
})

await check('stop cancels a running workflow', async () => {
  const slow = makeCtx({ slow: true })
  const home = join(tmpBase, 'g')
  const r = makeRegistry(slow.ctx, home)
  const { id } = await r.start({
    script: `
      await agent('slow one')
      await agent('slow two')
      return 'done'
    `,
    parent: { id: 'sess-stop' },
  })
  // 给它一点时间起跑
  await new Promise((res) => setTimeout(res, 10))
  const outcome = await r.stop(id, 'user cancelled')
  assert.equal(outcome.stopped, true)
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'stopped')
  assert.equal(rec.stopReason, 'cancelled')
  // 第二个 agent 不该被起
  const started = slow.started()
  assert.ok(started.length <= 1, `expected at most 1 agent started, got ${started.length}`)
})

await check('amend reuses finished steps from cache', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'h')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `
      const a = await agent('first')
      const b = await agent('second')
      return a + '|' + b
    `,
    parent: { id: 'sess-amend' },
    label: 'original',
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  const callsBefore = bundle.agentCalls()

  // amend：第一个步骤不变，第二个改了 prompt
  const res2 = await r.amend(id, `
    const a = await agent('first')
    const b = await agent('second CHANGED')
    return a + '|' + b
  `, { parent: { id: 'sess-amend' } })
  const rec2 = await runToDone(res2, r)
  assert.equal(rec2.status, 'completed')
  assert.equal(rec2.result, 'result:first|result:second CHANGED')
  const callsAfter = bundle.agentCalls()
  // 只重跑了变化的那个步骤（+1），命中的没重花
  assert.equal(callsAfter - callsBefore, 1, `expected 1 new agent call, got ${callsAfter - callsBefore}`)
  assert.ok(rec2.amendedFrom === id, 'amendedFrom set')
})

await check('amend stops the active run first and preserves its journal', async () => {
  const bundle = makeCtx({ slow: true })
  const home = join(tmpBase, 'amend-live')
  const r = makeRegistry(bundle.ctx, home)
  const script = `
    const a = await agent('slow one')
    const b = await agent('slow two')
    return a + '|' + b
  `
  const { id } = await r.start({ script, parent: { id: 'sess-amend-live' } })
  await new Promise((res) => setTimeout(res, 10))
  // 对正在跑的 run amend：必须先停旧、等 journal 写完，再以它为缓存起新 run。
  const res2 = await r.amend(id, script, { parent: { id: 'sess-amend-live' } })
  const oldRec = await runToDone({ id }, r)
  assert.equal(oldRec.status, 'stopped', 'old run settled before the new one started')
  const newRec = await runToDone(res2, r)
  assert.equal(newRec.status, 'completed')
  assert.equal(newRec.amendedFrom, id)
})

await check('list includes persisted runs after restart', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'restart')
  const r1 = makeRegistry(bundle.ctx, home)
  const { id } = await r1.start({
    script: `return await agent('once')`,
    parent: { id: 'sess-restart' },
  })
  await runToDone({ id }, r1)
  // 新 registry 实例 = 模拟进程重启：磁盘上的 run 仍要能列出。
  const r2 = makeRegistry(bundle.ctx, home)
  const found = r2.list().find((x) => x.id === id)
  assert.ok(found, 'persisted run listed after restart')
  assert.equal(found.status, 'completed')
})

/* ---- O-2：list() 的摘要侧车 ---- */
// list() 曾经把每个 journal 整份读进来再 JSON.parse，而 journal 装着每步的
// prompt 与完整 outcome——宿主线程上的同步读，面板轮询反复触发。侧车让 list()
// 只读 13 个标量字段。这组用例锁住三件事：侧车真的写了、它的内容与整读等价、
// 以及缺侧车的旧目录仍能正确列出（升级兼容）。
await check('persist() writes a summary sidecar beside the journal', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'sidecar-write')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `return await agent('x')`, parent: { id: 'sess-sidecar' } })
  await runToDone({ id }, r)
  const dir = join(home, 'workflows', 'runs')
  const files = readdirSync(dir)
  assert.ok(files.includes(id + '.json'), 'the journal exists')
  assert.ok(files.includes(id + '.summary.json'), 'the sidecar exists beside it')
  const sidecar = JSON.parse(readFileSync(join(dir, id + '.summary.json'), 'utf8'))
  // The sidecar must NOT carry the heavy fields — that is its entire point.
  assert.equal(sidecar.steps, undefined, 'the sidecar carries no steps array')
  assert.equal(sidecar.log, undefined, 'the sidecar carries no log array')
  assert.equal(sidecar.script, undefined, 'the sidecar carries no script body')
  assert.equal(sidecar.id, id, 'but it does identify the run')
})

await check('summarizeBounded caps an OBJECT result in the sidecar and list() (get() keeps the full body)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'sidecar-object-cap')
  const r = makeRegistry(bundle.ctx, home)
  // An aggregate object near the engine's terminal budget used to ride the
  // sidecar AND every list() row whole — the 240-char cap only bit strings.
  const { id } = await r.start({ script: `return { pad: 'x'.repeat(50000) }`, parent: { id: 'sess-objcap' } })
  await runToDone({ id }, r)
  const listed = r.list().find((x) => x.id === id)
  assert.ok(listed, 'the run is listed')
  assert.equal(typeof listed.result, 'string', 'an oversized object result degrades to a truncated preview string on list()')
  assert.ok(listed.result.length <= 260, `the preview is bounded (got ${String(listed.result).length} chars)`)
  assert.ok(String(listed.result).endsWith('…[截断]'), 'the truncation marker is present')
  const sidecar = JSON.parse(readFileSync(join(home, 'workflows', 'runs', id + '.summary.json'), 'utf8'))
  assert.equal(typeof sidecar.result, 'string', 'the sidecar carries the bounded preview, not the object')
  const detail = r.get(id)
  assert.deepEqual(detail.result, { pad: 'x'.repeat(50000) }, 'get() still serves the full body (50K is far under the detail budget)')
  // 小对象原样保留（不折字符串）。
  const { id: smallId } = await r.start({ script: `return { a: 1 }`, parent: { id: 'sess-objcap' } })
  await runToDone({ id: smallId }, r)
  const smallListed = r.list().find((x) => x.id === smallId)
  assert.deepEqual(smallListed.result, { a: 1 }, 'a small object result stays intact on list()')
})

await check('get() folds a pathological terminal value past its own detail budget (journal keeps the body)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'detail-cap')
  const r = makeRegistry(bundle.ctx, home)
  // 600K chars: far over the 512K detail budget, far under the engine's 4M
  // terminal budget — the shape that used to hand the whole 4M ceiling to the
  // detail RPC uncapped. The list() side is capped at 240 either way.
  const { id } = await r.start({ script: `return 'y'.repeat(600000)`, parent: { id: 'sess-detail-cap' } })
  await runToDone({ id }, r)
  const listed = r.list().find((x) => x.id === id)
  assert.ok(String(listed.result).length <= 260, 'list() stays at its tight cap')
  const detail = r.get(id)
  assert.equal(detail.resultTruncated, true, 'the fold is honestly marked')
  assert.ok(typeof detail.result === 'string' && detail.result.length <= 512_000 + 20, `the detail body is bounded (got ${String(detail.result).length})`)
  assert.ok(String(detail.result).endsWith('…[截断]'), 'the truncation marker rides the body')
  // Journal still holds the full body: resume/amend and the run record are untouched.
  const journal = JSON.parse(readFileSync(join(home, 'workflows', 'runs', id + '.json'), 'utf8'))
  assert.equal(journal.result, 'y'.repeat(600000), 'the journal keeps the full value')
})

await check('list() from sidecars equals list() from full journals (legacy fallback parity)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'sidecar-parity')
  const r = makeRegistry(bundle.ctx, home)
  const ids = []
  for (const prompt of ['a', 'b', 'c']) {
    const { id } = await r.start({ script: `return await agent(${JSON.stringify(prompt)})`, parent: { id: 'sess-parity' } })
    await runToDone({ id }, r)
    ids.push(id)
  }
  const dir = join(home, 'workflows', 'runs')
  const withSidecars = r.list().sort((x, y) => String(x.id).localeCompare(String(y.id)))
  // Remove every sidecar: this is exactly what a directory written by an older
  // build looks like, and it must still list correctly.
  for (const file of readdirSync(dir)) {
    if (file.endsWith('.summary.json')) rmSync(join(dir, file), { force: true })
  }
  const withoutSidecars = makeRegistry(bundle.ctx, home).list().sort((x, y) => String(x.id).localeCompare(String(y.id)))
  assert.equal(withoutSidecars.length, withSidecars.length, 'same number of runs either way')
  assert.deepEqual(withoutSidecars, withSidecars, 'the sidecar path and the fallback path agree field for field')
  assert.equal(withSidecars.length, ids.length, 'every seeded run is listed')
})

await check('a stale sidecar cannot outlive the status change it describes', async () => {
  // The sidecar is written in the SAME queue slot as the journal, so the two can
  // never describe different revisions. Lock that in: after a run is stopped, the
  // sidecar must report the stopped status, not the running one it was written
  // with while the run was live.
  const bundle = makeCtx({ slow: true })
  const home = join(tmpBase, 'sidecar-stale')
  const r = makeRegistry(bundle.ctx, home, { stopSettleTimeoutMs: 2000 })
  const { id } = await r.start({ script: `await agent('slow'); return 1`, parent: { id: 'sess-stale' } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await r.stop(id, 'test')
  const sidecar = JSON.parse(readFileSync(join(home, 'workflows', 'runs', id + '.summary.json'), 'utf8'))
  assert.notEqual(sidecar.status, 'running', 'the sidecar does not still claim the run is running')
  const listed = makeRegistry(bundle.ctx, home).list().find((x) => x.id === id)
  assert.ok(listed, 'the run is listed from its sidecar after a restart')
  assert.equal(listed.status, sidecar.status, 'the restart listing agrees with the sidecar on disk')
})

await check('a run whose sidecar is corrupt still lists (falls back to the journal)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'sidecar-corrupt')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `return await agent('c')`, parent: { id: 'sess-corrupt' } })
  await runToDone({ id }, r)
  const dir = join(home, 'workflows', 'runs')
  writeFileSync(join(dir, id + '.summary.json'), '{ this is not json')
  const listed = makeRegistry(bundle.ctx, home).list().find((x) => x.id === id)
  assert.ok(listed, 'a corrupt sidecar does not hide the run')
  assert.equal(listed.status, 'completed', 'the fallback read recovered the real status')
})

/* ---- O-2 写入侧：steps 走 append-only JSONL ---- */
// journal 的载荷 96.7% 是 steps 数组，而旧 persist() 每步把整个 record 重新
// 序列化并重写全文件——写入量是步骤数的平方（实测 200 步：697 MB 写入换来
// 1.7 MB 文件）。steps 挪到 <runId>.steps.jsonl 后按追加写，写入量降到 O(N)。
// 这组用例锁住格式契约与兼容性，因为改的是**磁盘格式**。
await check('steps live in an append-only JSONL, not in the journal', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'steps-jsonl')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `const a = await agent('one')\nconst b = await agent('two')\nreturn a + b`, parent: { id: 'sess-jsonl' } })
  await runToDone({ id }, r)
  const dir = join(home, 'workflows', 'runs')
  const journal = JSON.parse(readFileSync(join(dir, id + '.json'), 'utf8'))
  assert.equal(journal.steps, undefined, 'the journal no longer carries the steps array')
  const jsonl = readFileSync(join(dir, id + '.steps.jsonl'), 'utf8')
  const lines = jsonl.trim().split('\n').filter(Boolean)
  assert.ok(lines.length > 0, 'the steps JSONL has entries')
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line), 'every JSONL line parses')
  // The two agent() calls each produce a before + after entry.
  const steps = lines.map((l) => JSON.parse(l))
  assert.ok(steps.length >= 4, `expected at least 2 calls x 2 phases, got ${steps.length}`)
  assert.ok(steps.some((s) => s.phase === 'before') && steps.some((s) => s.phase === 'after'), 'both phases are recorded')
})

await check('loadRecord reassembles steps so get()/amend see the same shape as before', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'steps-assemble')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `const a = await agent('x')\nreturn a`, parent: { id: 'sess-asm' } })
  await runToDone({ id }, r)
  // A fresh registry = a restart; it must read the steps back from the JSONL.
  const r2 = makeRegistry(bundle.ctx, home)
  const viaGet = r2.get(id)
  // get() serves the detail view (panel / workflow_admin get: script / result /
  // log) and does NOT inline the reassembled steps — a settled multi-step run
  // would otherwise carry every prompt+outcome into one payload. The steps
  // reach the detail view as stepCount (after-phase count, same rule the panel
  // renders), so that count is the observable of the reassembly here.
  assert.equal(typeof viaGet.stepCount, 'number', 'get() carries stepCount')
  assert.ok(viaGet.stepCount >= 1, `get() sees the reassembled steps via stepCount (got ${viaGet.stepCount})`)
  assert.equal(viaGet.steps, undefined, 'get() does not inline the raw steps array')
  // And the count agrees with the journal's real step count: entries are
  // before+after pairs, and the displayed count is after-phase only (counting
  // raw entries showed the panel 2× the actual steps).
  const listed = r2.list().find((x) => x.id === id)
  assert.equal(listed.stepCount, viaGet.stepCount, 'list().stepCount and get().stepCount agree on real steps (after-phase entries)')
  // amend must be able to use those steps as a cache source.
  const amended = await r2.amend(id, `const a = await agent('x')\nreturn a`, { parent: { id: 'sess-asm' } })
  await r2.join(amended.id)
  assert.ok(amended.id, 'amend from a JSONL-backed journal succeeds')
})

await check('a truncated final JSONL line keeps every complete step before it', async () => {
  // Appending is not atomic, so a process killed mid-append leaves a partial last
  // line. That must cost AT MOST that one line — the old format lost the whole
  // file when a full rewrite was interrupted.
  const bundle = makeCtx()
  const home = join(tmpBase, 'steps-torn')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `await agent('a')\nawait agent('b')\nreturn 1`, parent: { id: 'sess-torn' } })
  await runToDone({ id }, r)
  const file = join(home, 'workflows', 'runs', id + '.steps.jsonl')
  const original = readFileSync(file, 'utf8')
  const lineCount = original.trim().split('\n').length
  // Chop the last line in half, simulating a kill during append.
  writeFileSync(file, original.slice(0, original.length - 12))
  const r2 = makeRegistry(bundle.ctx, home)
  const rec = r2.get(id)
  // get() no longer inlines the raw steps array (the detail view never rendered
  // them) — the surviving-lines observable parses the JSONL directly (the torn
  // tail is still physically in the file; the reader drops it), and the
  // get()-visible projection is stepCount (after-phase count).
  assert.equal(typeof rec.stepCount, 'number', 'the run still reads')
  const rawLines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '')
  const parsed = []
  for (const line of rawLines) {
    try { parsed.push(JSON.parse(line)) } catch { /* the torn tail: dropped by the reader */ }
  }
  assert.equal(parsed.length, lineCount - 1, `every complete line survives (expected ${lineCount - 1}, got ${parsed.length})`)
  assert.equal(rawLines.length, lineCount, 'the torn tail itself is still on disk (the reader, not the file, drops it)')
  assert.ok(parsed.length > 0, 'and the earlier steps are intact')
  const afterCount = parsed.filter((s) => s.phase === 'after').length
  assert.equal(rec.stepCount, afterCount, 'get().stepCount counts exactly the surviving after-phase entries')
})

await check('a torn append is repaired before the retry appends, not glued onto', async () => {
  // An append killed mid-line leaves a fragment with NO trailing newline. The
  // next persist retries the same tail: gluing it onto the fragment makes the
  // physical line `<fragment><complete JSON>` — unparseable forever, so the
  // reader drops it AND everything after it, while persistedSteps has already
  // advanced past them (the retry window closes permanently). The repair
  // truncates the fragment back to the last newline first, so the retried
  // steps land as clean lines.
  const bundle = makeCtx()
  const home = join(tmpBase, 'steps-torn-retry')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `await agent('before')\nawait ask('block here')\nawait agent('after')\nreturn 'done'`,
    parent: { id: 'sess-torn-retry' },
  })
  await waitForQuestion(id, r)
  const file = join(home, 'workflows', 'runs', id + '.steps.jsonl')
  const original = readFileSync(file, 'utf8')
  assert.ok(original.trim().length > 12, 'the run already has steps on disk')
  // Simulate the kill mid-append: a torn last line, no trailing newline.
  writeFileSync(file, original.slice(0, original.length - 12))
  assert.deepEqual(await r.answer(id, 'go'), { answered: true })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  // Every line of the final file must parse — nothing is glued onto the
  // fragment.
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '')
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line), `no glued line survives (first offender: ${line.slice(0, 60)})`)
  const parsed = lines.map((l) => JSON.parse(l))
  // The steps appended AFTER the corruption point are really there and
  // readable — without the repair they would sit on the glued line and be
  // dropped by the reader.
  const prompts = parsed.filter((s) => s.phase === 'before').map((s) => String(s.prompt ?? ''))
  assert.ok(prompts.some((p) => p.includes('after')), 'the step appended after the torn tail is readable as its own line')
  // And the real read path (a fresh registry = a restart) sees them too.
  const r2 = makeRegistry(bundle.ctx, home)
  const rec2 = r2.get(id)
  assert.equal(rec2.status, 'completed')
  assert.ok(rec2.stepCount >= 1, `a fresh registry reads the repaired file (stepCount ${rec2.stepCount})`)
})

await check('a journal write failure never becomes an unhandled rejection (the host fail-louds on those)', async () => {
  const bundle = makeCtx({ slow: true })
  const home = join(tmpBase, 'persist-fail')
  const r = makeRegistry(bundle.ctx, home, { stopSettleTimeoutMs: 2000 })
  const { id } = await r.start({ script: `return await agent('x')`, parent: { id: 'sess-persist-fail' } })
  // 活跃期抓内存记录（get() 返回的 log 数组与 record.log 同引用，落定后的
  // 日志追加仍可见），再把 runs 目录换成同名**文件**——此后 settle 的 journal
  // 写盘以 ENOENT 失败。修复前：persist 的火忘调用把队列拒绝漏成
  // unhandledRejection，而宿主对未处理拒绝是 fail-loud 退出（app-boot 的
  // installFailLoud exit(1)）——一次普通的磁盘写失败会杀掉整个 dsh 进程。
  // 修复后：persist 吞掉、记一次日志、磁盘状态停在最近一次成功写入（读路径
  // 与崩溃同语义），运行照常落定。
  const live = r.get(id)
  assert.ok(live, 'the live record is observable while the run is active')
  rmSync(join(home, 'workflows', 'runs'), { recursive: true, force: true })
  writeFileSync(join(home, 'workflows', 'runs'), 'not a directory')
  const rejections = []
  const onRejection = (/** @type {unknown} */ reason) => { rejections.push(reason) }
  process.on('unhandledRejection', onRejection)
  try {
    const outcome = await bundle.jobsHooks()[0].done
    assert.equal(outcome.status, 'completed', 'the run still settles completed')
    await r.join(id)
    await new Promise((resolve) => setImmediate(resolve))
    assert.ok(live.log.some((l) => l.kind === 'journal-persist-failed'), 'the failure is logged into the run log (once)')
    assert.equal(rejections.length, 0, `no unhandled rejection may escape (got ${rejections.length})`)
  } finally {
    process.off('unhandledRejection', onRejection)
  }
})

await check('a legacy journal with inline steps still loads (no migration on read)', async () => {
  // Runs written by an older build keep steps INLINE in the journal and have no
  // JSONL. They must keep working, and reading must not rewrite anything.
  const bundle = makeCtx()
  const home = join(tmpBase, 'steps-legacy')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `await agent('legacy')\nreturn 1`, parent: { id: 'sess-legacy' } })
  await runToDone({ id }, r)
  const dir = join(home, 'workflows', 'runs')
  // Reconstruct an old-style journal: inline the steps, drop the JSONL.
  const journal = JSON.parse(readFileSync(join(dir, id + '.json'), 'utf8'))
  const steps = readFileSync(join(dir, id + '.steps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  journal.steps = steps
  writeFileSync(join(dir, id + '.json'), JSON.stringify(journal))
  rmSync(join(dir, id + '.steps.jsonl'), { force: true })
  rmSync(join(dir, id + '.summary.json'), { force: true })

  const r2 = makeRegistry(bundle.ctx, home)
  const rec = r2.get(id)
  // get() serves the detail shape (stepCount, not the raw steps array) — the
  // inline steps being READ is observable through the after-phase count, which
  // loadRecord computes from the reassembled array.
  assert.equal(rec.stepCount, steps.filter((s) => s.phase === 'after').length, 'the inline steps are still read (get().stepCount matches the inline after-phase entries)')
  // The read path must NOT have created a JSONL (list()/get() are read paths).
  assert.equal(existsSync(join(dir, id + '.steps.jsonl')), false, 'reading a legacy run does not migrate it')
  const listed = r2.list().find((x) => x.id === id)
  assert.equal(listed.stepCount, steps.filter((s) => s.phase === 'after').length, 'list() counts the after-phase entries of a legacy run (real steps, not before+after pairs)')
})

await check('resume continues a stopped run from cache', async () => {
  const bundle = makeCtx({ slow: true })
  const home = join(tmpBase, 'i')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `
      const a = await agent('step-a')
      const b = await agent('step-b')
      return a + '|' + b
    `,
    parent: { id: 'sess-resume' },
  })
  await new Promise((res) => setTimeout(res, 10))
  await r.stop(id, 'halt')
  const stopped = await runToDone({ id }, r)
  assert.equal(stopped.status, 'stopped')
  const callsBefore = bundle.agentCalls()

  const res2 = await r.resume(id, { parent: { id: 'sess-resume' } })
  const rec2 = await runToDone(res2, r)
  assert.equal(rec2.status, 'completed')
  // 已完成的步骤命中缓存，只补跑剩下的
  const callsAfter = bundle.agentCalls()
  assert.ok(callsAfter - callsBefore <= 2, `expected at most 2 new calls, got ${callsAfter - callsBefore}`)
  assert.ok(res2.resumedFrom === id, 'resumedFrom set')
})

await check('list reports active runs', async () => {
  const bundle = makeCtx({ slow: true })
  const home = join(tmpBase, 'j')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `await agent('long one'); return 1`,
    parent: { id: 'sess-list' },
  })
  await new Promise((res) => setTimeout(res, 5))
  const active = r.list()
  assert.ok(active.length >= 1, 'should list at least one active run')
  assert.ok(active.some((a) => a.id === id), 'the run we started should be listed')
  await runToDone({ id }, r)
})

await check('get returns journal log for live run', async () => {
  const home = join(tmpBase, 'k')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `
      log('starting')
      const a = await agent('logged')
      log('done')
      return a
    `,
    parent: { id: 'sess-log' },
  })
  const rec = await runToDone({ id }, r)
  assert.ok(Array.isArray(rec.log), 'log present')
  assert.ok(rec.log.some((l) => l.message === 'starting'), 'log has start entry')
  assert.ok(rec.log.some((l) => l.message === 'done'), 'log has done entry')
})

await check('traversal-shaped runIds read as absent, not as arbitrary files', async () => {
  const home = join(tmpBase, 'trav')
  // 在 runs 目录外放一个诱饵：无守卫时 `../../secret` 恰好读到它。
  mkdirSync(join(home, 'workflows', 'runs'), { recursive: true })
  writeFileSync(join(home, 'workflows', 'secret.json'), JSON.stringify({ id: 'stolen', script: 'stolen' }), 'utf8')
  const r = makeRegistry(ctxBundle.ctx, home)
  assert.equal(r.get('../../secret'), null, 'relative traversal must read as absent')
  assert.equal(r.get('..\\..\\secret'), null, 'backslash traversal must read as absent')
  assert.equal(r.get('C:\\tmp\\secret'), null, 'absolute path reset must read as absent')
  assert.equal(r.get('wf_1_abc/../../secret'), null, 'suffixed escape must read as absent')
  assert.equal(r.get(['proto', 'array']), null, 'non-string runId must read as absent')
  await assert.rejects(() => r.amend('../../secret', 'return 1'), /not found/, 'amend refuses traversal id')
  await assert.rejects(() => r.resume('..\\..\\secret'), /not found/, 'resume refuses traversal id')
})

await check('amend judges run existence BEFORE a foreign owner claim (resume order)', async () => {
  // 次序钉死：记录已不存在而 claim 文件残留时，"run not found" 才是事实——
  // 先查 claim 会把不存在的 run 报成"正在别处执行"，id 拼错和真在跑就无法区分。
  const { spawn } = await import('node:child_process')
  const home = join(tmpBase, 'owner-order')
  const runsDir = join(home, 'workflows', 'runs')
  mkdirSync(runsDir, { recursive: true })
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    // 残留 claim（活 pid、非本进程）+ 无记录 → not found。
    writeFileSync(join(runsDir, 'wf_1_owner.owner'), JSON.stringify({ pid: sleeper.pid, at: Date.now() }), 'utf8')
    const r = makeRegistry(ctxBundle.ctx, home)
    await assert.rejects(
      () => r.amend('wf_1_owner', 'return 1', { parent: { id: 'sess-owner' } }),
      /run not found/,
      'a stale claim over a missing record reports the record, not a phantom executor',
    )
    // 对照：记录确实存在（终态）+ 活的他人 claim → 这时才是 owner 拒绝。
    writeFileSync(join(runsDir, 'wf_1_owner.json'), JSON.stringify({
      id: 'wf_1_owner', status: 'stopped', script: 'return 1', args: {}, steps: [], log: [], updatedAt: 1,
    }), 'utf8')
    await assert.rejects(
      () => r.amend('wf_1_owner', 'return 2', { parent: { id: 'sess-owner' } }),
      /another dsh process/,
      'a live foreign claim over an EXISTING run is still refused',
    )
  } finally {
    sleeper.kill()
  }
})

await check('stop reaps an abort-ignoring script at the budget (settles, not hung); amend proceeds on the first try', async () => {
  const home = join(tmpBase, 'stop-hang')
  const r = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 150 })
  const { id } = await r.start({
    // 永不观察取消信号：abort 传不进这个 await。
    script: `await new Promise(() => {})`,
    parent: { id: 'sess-hang' },
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  const started = Date.now()
  const result = await r.stop(id, 'test')
  const elapsed = Date.now() - started
  assert.equal(result.stopped, true)
  // terminate 之后的收尾竞速被 done 赢（settle 已把 journal 写完）——这**不是**
  // abandoned。旧实现无论谁赢都返回 abandoned:true，amend 对一个仍活跃的
  // run 的第一次请求误拒（重试才成功）。
  assert.equal(result.abandoned, undefined, 'a terminate-settled run is not misreported abandoned')
  assert.ok(elapsed < 5000, `stop should return at the budget, took ${elapsed}ms`)
  // worker 时代：预算到点 terminate() 把不可抢占的脚本连 isolate 一起回收，
  // 僵尸句柄不复存在——记录落定为 stopped、journal 落盘。旧契约"amend 拒绝
  // 从未落定的 run"防的是"脚本可能仍在执行"；线程回收消灭了这个前提，改建
  // 现在可以安全继续（双跑防线移交给 hasDerivedActiveRun，见下面两例）。
  await new Promise((resolve) => setTimeout(resolve, 100))
  const rec = r.get(id)
  assert.equal(rec.status, 'stopped', `the reaped run settles as stopped, got ${rec.status}`)
  const res2 = await r.amend(id, 'return 1', { parent: { id: 'sess-hang' } })
  assert.ok(res2.id, 'amend proceeds once the reaped run has settled')
  await r.join(res2.id)
})

await check('amend of an ACTIVE abort-ignoring run proceeds on the first attempt (no abandoned misreport)', async () => {
  const home = join(tmpBase, 'amend-active-hang')
  const r = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 120 })
  const { id } = await r.start({
    script: `await new Promise(() => {})`,
    parent: { id: 'sess-hang-amend' },
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  // run 仍活跃时 amend：stopInner 预算到点 terminate、收尾竞速 done 赢——
  // 修复前这里返回 abandoned:true，第一次 amend 被误拒（重试才成功）。
  const res = await r.amend(id, 'return 1', { parent: { id: 'sess-hang-amend' } })
  assert.ok(res && res.id, 'first amend of the active run starts the derived run')
  assert.ok(!res.error, `amend reports no refusal, got ${JSON.stringify(res.error ?? null)}`)
  await r.join(res.id)
})

await check('a second amend of the same journal is refused while the derived run is active', async () => {
  const home = join(tmpBase, 'amend-double-open')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `const a = await agent('one')\nconst b = await agent('two')\nreturn a + b`,
    parent: { id: 'sess-double' },
  })
  const res2 = await r.amend(id, `const a = await agent('one')\nconst b = await agent('changed')\nreturn a + b`, { parent: { id: 'sess-double' } })
  assert.ok(res2.id, 'first amend starts a derived run')
  await assert.rejects(
    () => r.amend(id, 'return 0', { parent: { id: 'sess-double' } }),
    /already has an active amended\/resumed run/,
    'the same journal cannot be amended again while a derived run is live',
  )
  await assert.rejects(
    () => r.resume(id),
    /already has an active amended\/resumed run/,
    'resume hits the same double-open guard',
  )
  await r.stop(res2.id, 'cleanup')
})

await check('two concurrent amends start exactly one derived run', async () => {
  const home = join(tmpBase, 'amend-race')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `const a = await agent('one')\nconst b = await agent('two')\nreturn a + b`,
    parent: { id: 'sess-race' },
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  // 并发改键（不 await 第一份就发第二份）：互斥锁串行化后，第二份必须被
  // hasDerivedActiveRun 拒绝，而不是各起一份新运行。
  const results = await Promise.allSettled([
    r.amend(id, `const a = await agent('one')\nreturn a`, { parent: { id: 'sess-race' } }),
    r.amend(id, `const b = await agent('two')\nreturn b`, { parent: { id: 'sess-race' } }),
  ])
  const fulfilled = results.filter((entry) => entry.status === 'fulfilled' && entry.value.id)
  const rejected = results.filter((entry) => entry.status === 'rejected')
  assert.equal(fulfilled.length, 1, `exactly one amend starts a run, got ${fulfilled.length}`)
  assert.equal(rejected.length, 1, `the other amend is refused, got ${rejected.length}`)
  const derived = fulfilled[0].value.id
  await r.stop(derived, 'cleanup')
})

// 跨实例缺口：源 run 一旦落定，它自己的 owner claim 在 settle 的 finally 里被
// 删，而派生它的 run 的声明只写在自己名下——共享 DSH_HOME 的第二个实例对源 id
// 做的三道检查（无活句柄、无本进程派生、无声明）全部放行，同一份 journal 被两
// 个实例各跑一份。修复：派生 run 把整条派生链一并声明。两个 registry 同进程
// 跑，声明里的 pid 恒等于本进程，所以用子进程 pid 覆写声明文件来模拟「第一个
// 实例是另一个 dsh 进程」——读侧只认文件内容。
await check('a derived run claims its terminal source, so a second instance cannot resume it', async () => {
  const { spawn } = await import('node:child_process')
  const home = join(tmpBase, 'chain-source')
  const runsDir = join(home, 'workflows', 'runs')
  const r1 = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 150 })
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    const source = await r1.start({ script: 'return 1', parent: { id: 'sess-chain' } })
    await r1.join(source.id)
    assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), false, 'a settled run leaves no claim of its own')

    // resume 沿用旧脚本会秒退，amend 才能把派生 run 换成挂着不结束的脚本。
    const derived = await r1.amend(source.id, 'await new Promise(() => {})', { parent: { id: 'sess-chain' } })
    assert.ok(derived.id, 'amend of the terminal source starts a derived run')
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(existsSync(join(runsDir, `${derived.id}.owner`)), true, 'the derived run claims itself')
    assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), true, 'the derived run ALSO claims its settled source')

    for (const id of [source.id, derived.id]) {
      writeFileSync(join(runsDir, `${id}.owner`), JSON.stringify({ pid: sleeper.pid, at: Date.now() }), 'utf8')
    }
    const r2 = makeRegistry(ctxBundle.ctx, home)
    await assert.rejects(
      () => r2.resume(source.id, { parent: { id: 'sess-chain-2' } }),
      /another dsh process/,
      'the second instance cannot resume the source the first is still deriving from',
    )
    await assert.rejects(
      () => r2.amend(source.id, 'return 0', { parent: { id: 'sess-chain-2' } }),
      /another dsh process/,
      'amend hits the same chain claim',
    )

    // 派生 run 落定，但链上声明已被"另一实例"（sleeper）名下的记录覆盖——
    // 撤销纪律不删别人的**活**声明（无条件 unlink 会删掉接管者的保护、把双跑
    // 放大成三跑）：文件留下，由接管者落定时自行清理，或操作者按拒绝信息
    // 点名的路径手删。
    await r1.stop(derived.id, 'cleanup')
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), true, 'a foreign LIVE claim survives another instance\'s settle (no third-run amplifier)')
    assert.equal(existsSync(join(runsDir, `${derived.id}.owner`)), true, '…the derived id too')
    assert.equal(existsSync(join(runsDir, `${source.id}.owner.lock`)), false, 'the claim lock is released after the settle')
    // 手工 override（拒绝信息点名的路径）：确认另一实例已不在后删除声明文件，
    // 源恢复可续跑。
    rmSync(join(runsDir, `${source.id}.owner`), { force: true })
    rmSync(join(runsDir, `${derived.id}.owner`), { force: true })
    const reopened = await r2.resume(source.id, { parent: { id: 'sess-chain-2' } })
    assert.ok(reopened.id, 'once the chain claim is gone the source is resumable again')
    await r2.join(reopened.id)
    assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), false, 'resuming cleaned up its own claim chain')
  } finally {
    sleeper.kill()
  }
})

await check('the chain claim covers grandparents: a second instance cannot resume any settled ancestor', async () => {
  const { spawn } = await import('node:child_process')
  const home = join(tmpBase, 'chain-grandparent')
  const runsDir = join(home, 'workflows', 'runs')
  const r1 = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 150 })
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    const a = await r1.start({ script: 'return 1', parent: { id: 'sess-gp' } })
    await r1.join(a.id)
    // a（终态）→ b（挂着）→ c（挂着）：c 的派生链回溯到 a。
    const b = await r1.amend(a.id, 'await new Promise(() => {})', { parent: { id: 'sess-gp' } })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const c = await r1.amend(b.id, 'await new Promise(() => {})', { parent: { id: 'sess-gp' } })
    assert.ok(c.id, 'amend of the active derived run starts a grandchild')
    await new Promise((resolve) => setTimeout(resolve, 60))
    for (const id of [a.id, b.id, c.id]) {
      assert.equal(existsSync(join(runsDir, `${id}.owner`)), true, `${id} is claimed by the running grandchild`)
      writeFileSync(join(runsDir, `${id}.owner`), JSON.stringify({ pid: sleeper.pid, at: Date.now() }), 'utf8')
    }
    const r2 = makeRegistry(ctxBundle.ctx, home)
    await assert.rejects(
      () => r2.resume(a.id, { parent: { id: 'sess-gp-2' } }),
      /another dsh process/,
      'the grandparent is protected',
    )
    await assert.rejects(
      () => r2.resume(b.id, { parent: { id: 'sess-gp-2' } }),
      /another dsh process/,
      'the parent is protected too',
    )

    await r1.stop(c.id, 'cleanup')
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const id of [a.id, b.id, c.id]) {
      // 覆写成 sleeper 名下的活声明后，落定**不删**别人的声明（三跑放大器
      // 缺口已闭合）；手删即恢复。
      assert.equal(existsSync(join(runsDir, `${id}.owner`)), true, `a foreign live claim survives the settle (${id})`)
    }
    for (const id of [a.id, b.id, c.id]) {
      rmSync(join(runsDir, `${id}.owner`), { force: true })
    }
  } finally {
    sleeper.kill()
  }
})

// 时序缺口：跨实例 owner claim 若照旧等到 settle 才写，而 amend/resume 的检查
// 与真正执行之间隔着 start 的编译（esbuild 冷启动可达秒级），第二个实例能在
// 编译窗口内通过同样的检查，同一份 journal 被两实例各跑一份。修复后声明在
// 通过检查之后、编译之前落盘。resumeInner 的同步前缀（检查→写声明）在互斥锁
// 的门后一个微任务内跑完，而 compileScript（动态 import + esbuild IPC）至少
// 还要再等一个微任务——下面的窗口断言因此是确定性的，不是竞态赌博。
// 祖先声明的**盲写覆盖**缺口（v1.27.19 形状）：链式声明只锁头 id、只检查头
// id，祖先在头锁内盲写。另一实例沿派生链上别的 head 走来时持有它自己的 head
// 锁，两边互不互斥——A 的祖先活声明会被 B 的链式写直接覆盖成自己的 pid，第
// 三实例三检查全放行，双跑防线被击穿。修复后链上每个 id 各自持锁（canonical
// 序），全部锁在手后对**每个** id 重读外来活声明，任一命中即在写入前整体拒
// 绝。下面 B 的头声明是本进程的（r1 写的，头检查干净），只有 A 携带外来活声
// 明——旧代码对这条操作放行并覆盖 A，新代码拒绝且不动盘上任何声明。
await check('a chain claim refuses on a foreign ANCESTOR claim even when the head claim is its own', async () => {
  const { spawn } = await import('node:child_process')
  const home = join(tmpBase, 'chain-ancestor-overwrite')
  const runsDir = join(home, 'workflows', 'runs')
  const r1 = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 150 })
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    const a = await r1.start({ script: 'return 1', parent: { id: 'sess-anc' } })
    await r1.join(a.id)
    const b = await r1.amend(a.id, 'await new Promise(() => {})', { parent: { id: 'sess-anc' } })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(existsSync(join(runsDir, `${a.id}.owner`)), true, 'setup: the running derived run claims its settled source')

    // 只把祖先 A 的声明换成外来活 pid；B 的头声明保持本进程（r1 写的）。
    writeFileSync(join(runsDir, `${a.id}.owner`), JSON.stringify({ pid: sleeper.pid, at: Date.now() }), 'utf8')

    const r2 = makeRegistry(ctxBundle.ctx, home)
    await assert.rejects(
      () => r2.amend(b.id, 'return 0', { parent: { id: 'sess-anc-2' } }),
      /another dsh process/,
      'the foreign ancestor claim refuses the whole operation (the head checking clean is not enough)',
    )
    const claimA = JSON.parse(readFileSync(join(runsDir, `${a.id}.owner`), 'utf8'))
    assert.equal(claimA.pid, sleeper.pid, 'the foreign ancestor claim was NOT overwritten (no blind write, no half-chain)')

    await r1.stop(b.id, 'cleanup')
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const id of [a.id, b.id]) {
      rmSync(join(runsDir, `${id}.owner`), { force: true })
    }
  } finally {
    sleeper.kill()
  }
})

await check('the owner claim is written BEFORE the compile window, not at settle', async () => {
  const home = join(tmpBase, 'claim-timing')
  const runsDir = join(home, 'workflows', 'runs')
  const r = makeRegistry(ctxBundle.ctx, home)
  const source = await r.start({ script: 'return 1', parent: { id: 'sess-timing' } })
  await r.join(source.id)
  assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), false, 'a settled run leaves no claim of its own')

  const pending = r.resume(source.id, { parent: { id: 'sess-timing' } })
  await Promise.resolve()
  assert.equal(
    existsSync(join(runsDir, `${source.id}.owner`)),
    true,
    'the claim is already on disk while compile is still in flight (no double-run window)',
  )
  const resumed = await pending
  await runToDone(resumed, r)
  assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), false, 'settling releases the claim again')
})

// 检查/写入/撤销三步共用的跨进程锁（TOCTOU 闭合）的可观察面：claim 文件是
// 原子写的完整 JSON（裸 writeFileSync 的撕裂残留会被读方按"无声明"放行，
// 静默失去保护）；拒绝路径上锁文件不残留（抛错即释放）；撕裂声明可被下一
// 次 resume 放行并被原子写覆写，落定时整链清理。
await check('the claim file is atomic JSON, no lock residue, and a torn claim heals', async () => {
  const { spawn } = await import('node:child_process')
  const home = join(tmpBase, 'claim-shape')
  const runsDir = join(home, 'workflows', 'runs')
  const r = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 120 })
  const source = await r.start({ script: 'return 1', parent: { id: 'sess-shape' } })
  await r.join(source.id)
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    // 拒绝路径：活的外来声明 + 终态记录 → owner 拒绝，且锁文件不残留。
    writeFileSync(join(runsDir, `${source.id}.owner`), JSON.stringify({ pid: sleeper.pid, at: Date.now() }), 'utf8')
    await assert.rejects(
      () => r.resume(source.id, { parent: { id: 'sess-shape' } }),
      /another dsh process/,
    )
    assert.equal(existsSync(join(runsDir, `${source.id}.owner.lock`)), false, 'a refused resume releases the claim lock')
    // 撕裂声明不是活声明：读不出来按"无声明"放行（fail-open，与旧版一致）。
    writeFileSync(join(runsDir, `${source.id}.owner`), '{"pid": 12', 'utf8')
    const hang = await r.amend(source.id, 'await new Promise(() => {})', { parent: { id: 'sess-shape' } })
    await new Promise((resolve) => setTimeout(resolve, 40))
    // 声明写入是 temp+rename 原子 JSON：撕裂残留已被覆写成完整对象。
    const claim = JSON.parse(readFileSync(join(runsDir, `${hang.id}.owner`), 'utf8'))
    assert.equal(claim.pid, process.pid, 'the claim names this process (crash residue is decidable)')
    assert.ok(typeof claim.at === 'number', 'the claim carries its write time')
    assert.equal(JSON.parse(readFileSync(join(runsDir, `${source.id}.owner`), 'utf8')).pid, process.pid, 'the torn source claim was replaced atomically too')
    // 再撕一次派生 id 的声明：落定按"非活声明"清掉，整链不留垃圾。
    writeFileSync(join(runsDir, `${hang.id}.owner`), '{"pid": 12', 'utf8')
    await r.stop(hang.id, 'cleanup')
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(existsSync(join(runsDir, `${hang.id}.owner`)), false, 'the settle cleans the whole claim chain')
    assert.equal(existsSync(join(runsDir, `${source.id}.owner`)), false, '…the source included')
    assert.equal(existsSync(join(runsDir, `${hang.id}.owner.lock`)), false, 'and no lock residue is left behind')
  } finally {
    sleeper.kill()
  }
})

// 撤销配对：预写声明之后 start 可能以诊断拒绝收场（返回 id:null，没有 handle、
// settle 的 finally 无从撤销）——此时调用口必须就地回滚，否则崩溃残留式的
// claim 会把这台实例自己后续的 resume/amend 也挡住。
await check('a compile-rejected resume/amend rolls back the claims it pre-wrote', async () => {
  const home = join(tmpBase, 'claim-compile-reject')
  const runsDir = join(home, 'workflows', 'runs')
  const r = makeRegistry(ctxBundle.ctx, home)
  // 手写一个终态 journal，脚本本身过不了编译（esbuild 语法诊断）。
  writeFileSync(join(runsDir, 'wf_1_broken.json'), JSON.stringify({
    id: 'wf_1_broken', status: 'stopped', script: 'return ((((', args: {}, steps: [], log: [], updatedAt: 1,
  }), 'utf8')
  const resumed = await r.resume('wf_1_broken', { parent: { id: 'sess-broken' } })
  assert.equal(resumed.id, null, 'the broken script is rejected by compile diagnostics')
  assert.equal(existsSync(join(runsDir, 'wf_1_broken.owner')), false, 'the pre-written claim is rolled back on the diagnostics path')

  const amended = await r.amend('wf_1_broken', 'return ((((', { parent: { id: 'sess-broken' } })
  assert.equal(amended.id, null, 'amend hits the same diagnostics path')
  assert.equal(existsSync(join(runsDir, 'wf_1_broken.owner')), false, 'amend rolls its claim back too')
})

// ─── P4b：ask / answer 提问链路 ───────────────────────────────────────────────

// The settle-budget timer must be CLEARED when `handle.done` wins the race.
// Pre-fix every stop()/amend() of an instantly-settling run left a live Timeout
// referenced by the event loop for the whole budget: measured 12 leaked handles
// after 12 stop() calls, and a bare process kept its loop alive accordingly.
await check('stop() does not leak its settle-budget timer when the run settles first', async () => {
  const home = join(tmpBase, 'stop-timer')
  // A budget long enough that a leaked timer is unmistakably still pending.
  const r = makeRegistry(ctxBundle.ctx, home, { stopSettleTimeoutMs: 30_000 })
  const countTimers = () => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length
  // Warm up so module-level timers are already accounted for.
  const warm = await r.start({ script: 'return 0', parent: { id: 'sess-timer' } })
  await r.stop(warm.id, 'warmup')
  const before = countTimers()
  for (let i = 0; i < 10; i += 1) {
    const { id } = await r.start({ script: 'return ' + i, parent: { id: 'sess-timer' } })
    await r.stop(id, 'test')
  }
  const after = countTimers()
  assert.ok(
    after - before <= 1,
    `stop() must not accumulate budget timers (was ${before}, now ${after} after 10 instant stops)`,
  )
})

// 挂起的问题不会自己出现：轮询到 pendingQuestion 落下来。
async function waitForQuestion(id, registry) {
  for (let i = 0; i < 200; i++) {
    const rec = registry.get(id)
    if (rec && rec.pendingQuestion) return rec
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error(`run ${id} never asked anything`)
}

await check('ask blocks until answered, answer is woven into the result', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'l')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `
      const ans = await ask('what is 2+2')
      log('got: ' + ans)
      return 'answer was ' + ans
    `,
    parent: { id: 'sess-ask' },
  })
  const asking = await waitForQuestion(id, r)
  assert.equal(asking.pendingQuestion.text, 'what is 2+2')
  assert.ok(asking.log.some((l) => l.kind === 'question'), 'log records the question')

  const out = await r.answer(id, '4')
  assert.deepEqual(out, { answered: true })

  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  assert.equal(rec.result, 'answer was 4')
  assert.ok(rec.log.some((l) => l.kind === 'question-answered' && l.message === '4'), 'log records the answer')
  assert.equal(rec.pendingQuestion, null, 'question cleared after answering')
})

await check('answer on a run that is not asking is a harmless no-op', async () => {
  const home = join(tmpBase, 'm')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `return 'no questions here'`,
    parent: { id: 'sess-noask' },
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  // 已落定的 run 没有活句柄
  assert.deepEqual(r.answer(id, 'late'), { answered: false, error: 'run is not active (already settled, or not started in this process)' })
  // 未知的 id 也不该炸
  assert.deepEqual(r.answer('wf_nope', 'x'), { answered: false, error: 'run is not active (already settled, or not started in this process)' })
})

await check('stop while asking rejects the question and settles as stopped', async () => {
  const home = join(tmpBase, 'n')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `
      await ask('hangs forever')
      return 'unreachable'
    `,
    parent: { id: 'sess-ask-stop' },
  })
  await waitForQuestion(id, r)
  const outcome = await r.stop(id, 'cancelled')
  assert.equal(outcome.stopped, true)
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'stopped')
  assert.equal(rec.stopReason, 'cancelled')
  assert.notEqual(rec.result, 'unreachable')
})

await check('concurrent asks queue FIFO: the first one answered first, then the next surfaces', async () => {
  const home = join(tmpBase, 'n2')
  const r = makeRegistry(ctxBundle.ctx, home)
  const { id } = await r.start({
    script: `
      const first = await ask('first question')
      const second = await ask('second question')
      return first + '|' + second
    `,
    parent: { id: 'sess-ask-fifo' },
  })
  // 两个挂起问题并存：摘要展示最老的那个，两个 ask 都必须可答——单槽句柄
  // 的旧实现会丢弃第一个 ask 的句柄，它永远无人可答直到 stop。
  await waitForQuestion(id, r)
  await new Promise((resolve) => setTimeout(resolve, 30))
  const rec = r.get(id)
  assert.match(rec.pendingQuestion.text, /first question/, 'the OLDER question is surfaced')
  assert.deepEqual(r.answer(id, 'A1'), { answered: true }, 'first answer lands')
  await waitForQuestion(id, r)
  assert.match(r.get(id).pendingQuestion.text, /second question/, 'the queued question surfaces after the first is answered')
  assert.deepEqual(r.answer(id, 'A2'), { answered: true }, 'second answer lands')
  const outcome = await runToDone({ id }, r)
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.result, 'A1|A2', 'answers are woven in FIFO order')
})

await check('a corrupt journal is quarantined as .corrupt; list and get converge on "gone"', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'corrupt-journal')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({ script: `return await agent('q')`, parent: { id: 'sess-corrupt' } })
  await runToDone({ id }, r)
  const runsDir = join(home, 'workflows', 'runs')
  const journalPath = join(runsDir, id + '.json')
  assert.ok(existsSync(journalPath), 'journal exists before the corruption')
  // Simulate a crash-torn / hand-broken journal (the sidecar stays healthy —
  // exactly the shape that used to list a run whose detail 404'd forever).
  writeFileSync(journalPath, '{"id": "' + id + '", "status": "compl')
  // The sidecar fast path lists before anyone opens the detail; the quarantine
  // happens on the journal read. One poll later the row converges away —
  // list-parses-every-journal just to catch corruption one poll earlier would
  // defeat the sidecar optimization.
  assert.equal(r.get(id), null, 'get() quarantines: the run reads as gone, not a silent failure')
  assert.ok(existsSync(journalPath + '.corrupt'), 'the broken file is quarantined as .corrupt evidence')
  assert.ok(!existsSync(journalPath), 'the broken journal is out of the way (no repeat warn/rename churn)')
  const listed = r.list().filter((item) => item.id === id)
  assert.equal(listed.length, 0, 'the next list() no longer shows the run')
})

await check('a shell step that TIMED OUT is not cached — amend re-runs it', async () => {
  let shellCalls = 0
  const shellStub = {
    // Non-confining executor shape (see lib/workflow-engine.js runShell seam).
    resolve: (request) => request,
    execute: async () => {
      shellCalls += 1
      return {
        result: async () => shellCalls === 1
          ? { exitCode: 124, stdout: { text: '' }, stderr: { text: '' }, timedOut: true, aborted: false }
          : { exitCode: 0, stdout: { text: 'recovered' }, stderr: { text: '' }, timedOut: false, aborted: false },
        status: 'completed',
        kill: () => false,
        done: Promise.resolve(),
        readOutput: () => ({ delta: '', lossy: false }),
      }
    },
  }
  const bundle = makeCtx()
  bundle.ctx.get = (key) => (key === 'shell' ? shellStub : undefined)
  const home = join(tmpBase, 'shell-timeout-cache')
  const r = makeRegistry(bundle.ctx, home)
  const script = `const out = await shell('flaky', { timeoutMs: 5 }); return out.timedOut ? 'timed-out' : out.stdout`
  const { id } = await r.start({ script, parent: { id: 'sess-shell-timeout' } })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  assert.equal(rec.result, 'timed-out', 'first run reports the timeout')
  assert.equal(shellCalls, 1)
  // amend 同脚本：超时步骤必须重跑（缓存了超时对象的话这里直接回放 timed-out）。
  await r.amend(id, script, { parent: { id: 'sess-shell-timeout' } })
  await new Promise((res) => setTimeout(res, 200))
  assert.equal(shellCalls, 2, 'the timed-out step re-ran instead of replaying the timeout from cache')
})

await check('an outcome over the step-field budget degrades on disk and is never replayed from cache — amend re-runs it', async () => {
  let agentCalls = 0
  const bundle = makeCtx()
  bundle.ctx.get = (key) => {
    if (key === 'subagents') {
      return {
        start: async (_name, request) => {
          agentCalls += 1
          // 第一次调用产出超预算报告（> 8192 字符），续跑产出短值——若降级
          // 预览被回放，脚本拿到的会是 8197 字符的残片而不是 fresh 短值。
          const text = agentCalls === 1 ? 'x'.repeat(9000) : 'fresh-short'
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text }] }),
            dispose: async () => {},
          }
        },
      }
    }
    return undefined
  }
  const home = join(tmpBase, 'oversized-outcome-cache')
  const r = makeRegistry(bundle.ctx, home)
  const script = `const a = await agent('big report')\nreturn a.length`
  const { id } = await r.start({ script, parent: { id: 'sess-oversize' } })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  assert.equal(agentCalls, 1)
  assert.equal(rec.result, 9000, 'the live value is the full report')

  // 落盘投影：该步骤的 after 条目降级为截断预览并带旗标。
  const dir = join(home, 'workflows', 'runs')
  const stepLines = readFileSync(join(dir, id + '.steps.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const after = stepLines.find((s) => s.phase === 'after' && s.kind === 'agent')
  assert.ok(after, 'the agent step has an after entry')
  assert.equal(after.outcomeTruncated, true, 'the degraded entry carries the flag')
  assert.equal(after.outcome.length, 8197, 'the persisted outcome is the exact truncated preview (budget + marker)')

  // amend 同脚本：降级条目必须被跳过——回放截断预览是给错值，重跑才是
  // 「多花调用」。
  const res2 = await r.amend(id, script, { parent: { id: 'sess-oversize' } })
  const rec2 = await runToDone(res2, r)
  assert.equal(rec2.status, 'completed')
  assert.equal(agentCalls, 2, 'the degraded step re-ran instead of replaying the truncated preview')
  assert.equal(rec2.result, 'fresh-short'.length, 'the amended run got the fresh value, not the preview')
})

await check('a small outcome still hits the cache (the budget guard does not over-trigger)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'small-outcome-cache')
  const r = makeRegistry(bundle.ctx, home)
  const script = `const a = await agent('small')\nreturn a`
  const { id } = await r.start({ script, parent: { id: 'sess-small' } })
  await runToDone({ id }, r)
  const callsBefore = bundle.agentCalls()
  const res2 = await r.amend(id, script, { parent: { id: 'sess-small' } })
  const rec2 = await runToDone(res2, r)
  assert.equal(rec2.status, 'completed')
  assert.equal(bundle.agentCalls() - callsBefore, 0, 'a small outcome still hits the cache')
  assert.equal(rec2.result, 'result:small')
})

await check('a LEGACY degraded preview (pre-flag journal shape) is still not cached', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'legacy-degraded-cache')
  const r = makeRegistry(bundle.ctx, home)
  const script = `const a = await agent('legacy')\nreturn a`
  const { id } = await r.start({ script, parent: { id: 'sess-legacy' } })
  await runToDone({ id }, r)
  // 手工把 after 条目改写成旧格式（截断预览形状、无 outcomeTruncated 旗标），
  // 模拟旗标引入之前落盘的 journal——精确长度 + 截断标记的启发式应识别它。
  const dir = join(home, 'workflows', 'runs')
  const stepsPath = join(dir, id + '.steps.jsonl')
  const lines = readFileSync(stepsPath, 'utf8').trim().split('\n').filter(Boolean)
  const rewritten = lines.map((l) => {
    const s = JSON.parse(l)
    if (s.phase !== 'after') return l
    s.outcome = 'y'.repeat(8192) + '…[截断]'
    return JSON.stringify(s)
  })
  writeFileSync(stepsPath, rewritten.join('\n') + '\n')
  const callsBefore = bundle.agentCalls()
  const res2 = await r.amend(id, script, { parent: { id: 'sess-legacy' } })
  const rec2 = await runToDone(res2, r)
  assert.equal(rec2.status, 'completed')
  assert.equal(bundle.agentCalls() - callsBefore, 1, 'the legacy degraded step re-ran instead of replaying the preview')
  assert.equal(rec2.result, 'result:legacy', 'the amended run got the fresh value')
})

// ─── P4c：步数总量帽 / 步骤字段帽 ─────────────────────────────────────────────

await check('steps cap recycles a runaway ACTIVE loop (the idle watchdog only covers idle runs)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'cap')
  const r = makeRegistry(bundle.ctx, home, { maxRunSteps: 3, stopSettleTimeoutMs: 2_000 })
  const { id } = await r.start({
    // done 永不翻转的编排死循环——每步都是看门狗的活动信号，空闲回收永远
    // 不触发；步数总量帽是这类失控的唯一兜底（resume 起新一代计数是泄压阀）。
    script: `
      while (true) { await agent('loop') }
      return 'never'
    `,
    parent: { id: 'sess-cap' },
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'stopped', `expected the steps cap to recycle the run, got ${rec.status}`)
  assert.ok(rec.log.some((l) => l.kind === 'steps-cap'), 'the journal carries the steps-cap line')
  assert.ok(bundle.agentCalls() <= 5, `agent calls stayed bounded, got ${bundle.agentCalls()}`)
})

// 帽按「本代净步数」判：上代继承的回放不占新代预算——否则一个 ≥maxRunSteps
// 的合法长编排 resume/amend 时，旧代的全量命中在回放阶段就把预算吃光，此后
// 所有新步骤被帽收走，「resume 可零成本续跑并进入新一代计数」永不成立。旧代
// 回放同时仍计入 facadeCalls 总量（帽 = maxRunSteps + stepsAtStart）：对同一
// 缓存步骤的死循环依旧有界，完全不计命中会重开这条失控面。
await check('a capped run resumes into a NEW generation: inherited replays do not consume the fresh budget', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'cap-resume')
  const r = makeRegistry(bundle.ctx, home, { maxRunSteps: 3, stopSettleTimeoutMs: 2_000 })
  const { id } = await r.start({
    script: `
      await agent('a'); await agent('b'); await agent('c')
      await agent('gen1-never')
      return 'gen1'
    `,
    parent: { id: 'sess-cap-resume' },
  })
  const capped = await runToDone({ id }, r)
  assert.equal(capped.status, 'stopped', 'gen 1 trips the cap on its 3rd step')
  const spawnsBeforeAmend = bundle.started().length
  const amend = await r.amend(id, `
    await agent('a'); await agent('b'); await agent('c')
    const fresh = await agent('d')
    return 'gen2:' + fresh
  `, { parent: { id: 'sess-cap-resume' } })
  const rec = await runToDone(amend, r)
  assert.equal(rec.status, 'completed', `inherited replays must not consume the new generation's budget, got ${rec.status}`)
  assert.equal(rec.result, 'gen2:result:d', 'the NEW step executed after the full replay (a/b/c served from cache, only d spawned)')
  assert.equal(bundle.started().length - spawnsBeforeAmend, 1,
    'only the new step spawned a subagent (the three replays hit the cache)')
})

await check('step opts field is capped (prompt/outcome were; opts rode through at bridge budget)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'opts')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `
      const a = await agent({ prompt: 'p', junk: 'x'.repeat(100_000) })
      const b = await agent('small', { note: 'tiny' })
      return 'ok'
    `,
    parent: { id: 'sess-opts' },
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  // get() 的投影不携带 steps（只回 journal 的 script/result/log）——步骤形状
  // 与既有用例同一读法：直读步骤 JSONL。
  const stepsPath = join(home, 'workflows', 'runs', id + '.steps.jsonl')
  const afters = readFileSync(stepsPath, 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((s) => s.phase === 'after')
  const big = afters.find((s) => s.site === 1)
  assert.ok(big, 'the object-form step is journaled')
  assert.equal(typeof big.opts, 'string', 'the oversized opts degraded to a truncated preview string')
  assert.ok(big.opts.endsWith('…[截断]'), 'the preview carries the honest truncation marker')
  assert.ok(big.opts.length <= 8_192 + '…[截断]'.length, `the preview respects the per-field budget, got ${big.opts.length}`)
  const small = afters.find((s) => s.site === 2)
  assert.ok(small, 'the second step is journaled')
  assert.deepEqual(small.opts, { note: 'tiny' }, 'a within-budget opts rides through unchanged')
})

// ─── P4d：空闲看门狗 / 落定收尾顺序 ───────────────────────────────────────────

// 看门狗必须真的能回收挂死 run。历史上它曾在 handle.done 赋值表达式**之后**
// 才武装，而那个表达式同步跑进 settle 的前缀（settled 置真）——看门狗每个
// tick 都在首个判断上返回，挂死回收整体失效且每 run 泄漏一个 interval。注入
// 短预算（idleBudgetMs/watchdogTickMs 与 stopSettleTimeoutMs 同一测试旁路）
// 让这条路径行为级可跑：35 分钟的真实预算等不起。
await check('idle watchdog recovers a hung run (armed before settle can mark it settled)', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'idle')
  const r = makeRegistry(bundle.ctx, home, { idleBudgetMs: 150, watchdogTickMs: 50, stopSettleTimeoutMs: 300 })
  const { id } = await r.start({
    // 永不 resolve 的 await：无在飞叶子（idle() 不 busy）、无挂起提问、
    // 无 facade 活动——看门狗判定的正是这个形状。abort 传不进去，回收走
    // stop 的落定预算 + terminate。
    script: `await new Promise(() => {})`,
    parent: { id: 'sess-idle' },
  })
  let rec = null
  for (let i = 0; i < 400; i++) {
    rec = r.get(id)
    if (rec && rec.status !== 'running') break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.ok(rec, 'the run record exists')
  assert.equal(rec.status, 'stopped', `the idle watchdog recycled the hung run, got ${rec?.status}`)
  assert.ok((rec.log ?? []).some((row) => row.kind === 'idle-timeout'), 'the journal carries the idle-timeout row')
  // 声明已撤、终态已落盘：get() 回读的是磁盘 journal（active 句柄已清）。
  const claimPath = join(home, 'workflows', 'runs', id + '.owner')
  assert.ok(!existsSync(claimPath), 'the owner claim was withdrawn after settle')
})

// 两处时序约束没有单进程可观测的外部窗口（跨实例窗口在共享队列的亚毫秒级），
// 以源码 pin 钉死形状；两处都曾是/可再次成为静默失效：
//  1. 看门狗武装必须先于 handle.done 赋值（settle 前缀同步置 settled），
//     且退役只在 settle 的 finally——进门清会在首个 tick 前杀死新武装的狗。
//  2. settle 的 finally 先 persist 终态、后撤 owner claim——反过来会在
//     「journal 仍 running 且无声明」的窗口里让另一实例把本 run 判成
//     orphaned 放行 resume（尾部步骤双跑）；终态先落盘则窗口内声明仍在，
//     resume 被声明检查拒绝（fail-closed）。
await check('source pin: watchdog armed before handle.done; settle persists terminal state before withdrawing owner claims', async () => {
  const src = readFileSync(new URL('../lib/workflow-runs.js', import.meta.url), 'utf8')
  const startAnchor = src.indexOf('const handle = { record, controller, runner, code, done: null, settled: false')
  assert.ok(startAnchor !== -1, 'start() handle literal found')
  const armIdx = src.indexOf('const watchdog = setInterval(', startAnchor)
  const doneIdx = src.indexOf('handle.done = (async () => {', startAnchor)
  assert.ok(armIdx !== -1 && doneIdx !== -1 && armIdx < doneIdx,
    'the idle watchdog must be armed BEFORE the handle.done assignment runs settle\'s synchronous prefix')
  // 退役判据必须是终态旗标：settled 在 settle 进入（= run 一开始）就置真——
  // settle 是 run 的驱动体，不是完成回调——拿它判「已落定」看门狗永远不动。
  const tickSrc = src.slice(armIdx, doneIdx)
  assert.ok(tickSrc.includes('handle.terminal'),
    'the idle tick disarms on the terminal flag, not on settle-entry\'s settled flag')
  assert.ok(!tickSrc.includes('handle.settled'),
    'the idle tick must never test settled: it is true for the whole run (settle is the run driver)')

  const settleStart = src.indexOf('async function settle(runId)')
  const sectionEnd = src.indexOf('─── 控制', settleStart)
  assert.ok(settleStart !== -1 && sectionEnd !== -1, 'settle() body located')
  const body = src.slice(settleStart, sectionEnd)
  const finallyIdx = body.indexOf('} finally {')
  const clearIdx = body.indexOf('clearInterval(handle.watchdog)')
  const persistIdx = body.indexOf('await persist(record)')
  const claimIdx = body.indexOf('clearOwnerClaim(claimed)')
  assert.ok(finallyIdx !== -1 && clearIdx !== -1 && persistIdx !== -1 && claimIdx !== -1, 'settle finally contains watchdog teardown + persist + claim withdrawal')
  assert.ok(clearIdx > finallyIdx, 'the watchdog is retired in the finally, not on settle entry (entry-clear kills it before its first tick)')
  assert.ok(body.indexOf('handle.terminal = true') > finallyIdx, 'the terminal flag flips inside settle\'s finally')
  assert.ok(persistIdx < claimIdx, 'the terminal journal lands before owner claims are withdrawn (resume stays fail-closed in the window)')
})

// ─── 跨进程 owner claim 的读面仲裁 / record 自由文本字段帽 ─────────────────────

// 读面（list/get/stop）必须消费 owner claim：另一活实例持有声明时它在真的跑，
// 呈现为 orphaned + stop 报「not running」会给「手删活声明」提供（错误的）面板
// 佐证——恰好是 assertNoForeignOwner 拒绝信息要防的双跑缺口。
await check('list/get/stop honor a live foreign owner claim: running, not orphaned', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'claim-live')
  const r = makeRegistry(bundle.ctx, home)
  const id = 'wf_1_claimalive'
  const runsDir = join(home, 'workflows', 'runs')
  mkdirSync(runsDir, { recursive: true })
  writeFileSync(join(runsDir, id + '.json'), JSON.stringify({ id, status: 'running', script: 'return 1', createdAt: Date.now() }), 'utf8')
  writeFileSync(join(runsDir, id + '.summary.json'), JSON.stringify({ id, status: 'running', label: null }), 'utf8')
  // 活的外来 pid：测试进程的父进程（npm / shell 链）必然存活。
  writeFileSync(join(runsDir, id + '.owner'), JSON.stringify({ pid: process.ppid, at: Date.now() }), 'utf8')
  const listed = r.list().find((/** @type {any} */ row) => row.id === id)
  assert.equal(listed?.status, 'running', `a live foreign claim must present running, got ${listed?.status}`)
  assert.equal(r.get(id)?.status, 'running', 'get() presents running under a live foreign claim')
  const stop = await r.stop(id, 'stopped')
  assert.equal(stop.stopped, false)
  assert.match(String(stop.reason), /another dsh process/, `stop names the foreign owner instead of "not running", got: ${stop.reason}`)
  // 声明撤除后回落孤儿呈现（无声明路径的既有语义不变）。
  rmSync(join(runsDir, id + '.owner'))
  assert.equal(r.list().find((/** @type {any} */ row) => row.id === id)?.status, 'orphaned', 'without the claim the run presents orphaned again')
  assert.equal((await r.stop(id, 'stopped')).reason, 'not running', 'stop falls back to the honest not-running once the claim is gone')
})

// 死 pid 的声明是崩溃残留：无侧车的 fallback 路径同样不把它读成活执行。
await check('a dead-pid claim is crash residue: the fallback path still presents orphaned', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'claim-dead')
  const r = makeRegistry(bundle.ctx, home)
  const id = 'wf_2_deadclaim'
  const runsDir = join(home, 'workflows', 'runs')
  mkdirSync(runsDir, { recursive: true })
  // 只有 journal、没有侧车 → list() 走 fallback 分支。
  writeFileSync(join(runsDir, id + '.json'), JSON.stringify({ id, status: 'running', script: 'return 1', createdAt: Date.now() }), 'utf8')
  // 形状合法但几乎必然无人占用的 pid：pidAlive 按 ESRCH 判死。
  writeFileSync(join(runsDir, id + '.owner'), JSON.stringify({ pid: 2147483630, at: Date.now() }), 'utf8')
  assert.equal(r.list().find((/** @type {any} */ row) => row.id === id)?.status, 'orphaned', 'a dead-pid claim reads as crash residue in list()')
  assert.equal(r.get(id)?.status, 'orphaned', 'a dead-pid claim reads as crash residue in get()')
  assert.equal((await r.stop(id, 'stopped')).reason, 'not running', 'stop treats a dead-pid claim as unowned')
})

await check('stop rejects an out-of-grammar run id instead of reading files outside the runs dir', async () => {
  const bundle = makeCtx()
  const r = makeRegistry(bundle.ctx, join(tmpBase, 'stop-shape'))
  for (const bad of ['../../etc/passwd', '..\\..\\x', 'wf_1_ok/../../x', '']) {
    const outcome = await r.stop(bad, 'stop')
    assert.deepEqual(outcome, { stopped: false, reason: 'not running' }, `id ${JSON.stringify(bad)} is refused before any disk probe`)
  }
})

await check('record.error is capped at the record-field budget', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'errcap')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `throw new Error('x'.repeat(100_000))`,
    parent: { id: 'sess-errcap' },
  })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'errored')
  assert.ok(rec.error.length <= 8_192 + '…[截断]'.length, `the summary error is bounded, got ${rec.error.length}`)
  assert.ok(rec.error.endsWith('…[截断]'), 'the truncation marker is honest')
  const journal = JSON.parse(readFileSync(join(home, 'workflows', 'runs', id + '.json'), 'utf8'))
  assert.ok(journal.error.length <= 8_192 + '…[截断]'.length, 'the journaled error is bounded too')
})

await check('record.label and record.args are capped at the record-field budget', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'labelcap')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: 'return 1',
    label: 'L'.repeat(100_000),
    args: { payload: 'A'.repeat(200_000) },
    parent: { id: 'sess-labelcap' },
  })
  const rec = await runToDone({ id }, r)
  assert.ok(rec.label.length <= 8_192 + '…[截断]'.length, `the label is bounded, got ${rec.label.length}`)
  assert.ok(rec.label.endsWith('…[截断]'), 'the label marker is honest')
  // An oversized args payload degrades to the truncation-preview shape and is
  // flagged in the journal — the surface every persist rewrites — exactly like
  // a stalled step outcome (the list/get projection never carried args).
  const journal = JSON.parse(readFileSync(join(home, 'workflows', 'runs', id + '.json'), 'utf8'))
  assert.equal(typeof journal.args, 'string', 'an oversized args payload is stored as a bounded preview')
  assert.ok(journal.args.length <= 8_192 + '…[截断]'.length, `the args preview is bounded, got ${journal.args.length}`)
  assert.equal(journal.argsTruncated, true, 'the preview is flagged so a resume can tell reality from a cut')
})

await check('oversized args: the script sees the LIVE object, the journal the flagged preview, restart inheritance fails loud', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'args-live')
  const r = makeRegistry(bundle.ctx, home)
  // 3 × 5000 字符 ⇒ 整体超 8K 预算，单键不超——盘上投影是整体截断预览。
  const script = `return { got: typeof args, n: Object.keys(args).length }`
  const bigArgs = { a: 'A'.repeat(5000), b: 'B'.repeat(5000), c: 'C'.repeat(5000) }
  const { id } = await r.start({ script, args: bigArgs, parent: { id: 'sess-args-live' } })
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed')
  // (a) 执行输入是活值：脚本收到完整 object，而不是截断预览字符串。
  assert.deepEqual(rec.result, { got: 'object', n: 3 },
    'the script received the full live args object, not the truncated preview string')
  // (b) 落盘的是预算投影：截断预览串 + argsTruncated 旗标。
  const journal = JSON.parse(readFileSync(join(home, 'workflows', 'runs', id + '.json'), 'utf8'))
  assert.equal(typeof journal.args, 'string', 'the journal carries the bounded preview, not the live object')
  assert.equal(journal.argsTruncated, true, 'the preview is flagged')
  // 同进程改建一个仍活跃的 run：内存记录持有活值，继承裁决优先取它，不被拒。
  const bundleSlow = makeCtx({ slow: true })
  const homeLive = join(tmpBase, 'args-live-active')
  const rLive = makeRegistry(bundleSlow.ctx, homeLive)
  const liveScript = `await agent('long one')\nreturn { got: typeof args, n: Object.keys(args).length }`
  const { id: liveId } = await rLive.start({ script: liveScript, args: bigArgs, parent: { id: 'sess-args-live' } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const amended = await rLive.amend(liveId, `return { got: typeof args, n: Object.keys(args).length }`, { parent: { id: 'sess-args-live' } })
  const amendedRec = await runToDone(amended, rLive)
  assert.equal(amendedRec.status, 'completed')
  assert.deepEqual(amendedRec.result, { got: 'object', n: 3 },
    'same-process amend of an active run inherits the live args object')
  // (c) 模拟重启：fresh registry 只读盘上带旗标的残片。不带显式 args 的
  // resume 拒绝静默继承（报错点名截断与显式重传）；带显式 args 正常跑。
  const r2 = makeRegistry(bundle.ctx, home)
  await assert.rejects(
    () => r2.resume(id, { parent: { id: 'sess-args-live' } }),
    /截断|显式|args/,
    'a restart resume refuses to silently inherit the flagged preview',
  )
  const resumed = await r2.resume(id, { parent: { id: 'sess-args-live' }, args: { fresh: 1 } })
  const resumedRec = await runToDone(resumed, r2)
  assert.equal(resumedRec.status, 'completed')
  assert.deepEqual(resumedRec.result, { got: 'object', n: 1 },
    'an explicitly retransmitted args runs normally after restart')
})

await check('pendingQuestion.text is capped at the record-field budget', async () => {
  const bundle = makeCtx()
  const home = join(tmpBase, 'askcap')
  const r = makeRegistry(bundle.ctx, home)
  const { id } = await r.start({
    script: `const a = await ask('q'.repeat(100_000))\nreturn a`,
    parent: { id: 'sess-askcap' },
  })
  let question = null
  for (let i = 0; i < 200; i++) {
    question = r.get(id)?.pendingQuestion ?? null
    if (question) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(question, 'the question reached the summary slot')
  assert.ok(question.text.length <= 8_192 + '…[截断]'.length, `the question text is bounded, got ${question.text.length}`)
  assert.ok(question.text.endsWith('…[截断]'), 'the truncation marker is honest')
  assert.equal(r.answer(id, 'ok').answered, true, 'the (capped) question is still answerable')
  const rec = await runToDone({ id }, r)
  assert.equal(rec.status, 'completed', 'the run settles after the answer')
})

// ─── 清理 ─────────────────────────────────────────────────────────────────────

rmSync(tmpBase, { recursive: true, force: true })

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`)
  process.exit(1)
}
console.log('\nall workflow-runs checks passed')
