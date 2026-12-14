/**
 * Ad-hoc verification for the durable usage ledger (lib/usage-ledger.js) and
 * the `sessionAdmin.usageReport` contract that feeds the 用量仪表盘.
 *
 * Pure half:
 * 1. `usageRowOf` projects one list() row: id required, project chain
 *    (workspace title → cwd basename → 未分组), numbers coerced, `未命名`
 *    never used as a project name.
 * 2. `mergeUsageLedger` upserts live rows, RETENTION: an entry missing from
 *    the live read keeps its numbers and flips to `deleted: true`.
 * 3. `changed` is false for a merge that learned nothing (a dashboard refresh
 *    must not rewrite the file), while the timestamps still advance.
 * 4. `markAbsent: false` is the PARTIAL upsert (the pre-delete snapshot):
 *    absence of the other sessions says nothing, so nothing is retained.
 * 5. Malformed stored entries are dropped; the entry cap prunes the oldest
 *    `lastSeenAt` first.
 * 6. `protect` keeps a read from overwriting observer-owned numbers (the live
 *    event observer's absolute), while a vanished protected id is still
 *    retained with its numbers intact.
 * 7. read/write round-trips through the atomic replace; a broken or missing
 *    file reads as an empty ledger.
 * 8. `createUsageLedger` loads lazily, writes through the caller's serial
 *    queue, skips the write when nothing changed, and returns the FULL row set
 *    (live + retained) from `record()`.
 * 9. two ledgers over ONE file merge instead of overwriting: the second
 *    writer's read-modify-write is a locked read-merge-replace over the union
 *    of the file and its own mirror, which is what a second dsh instance on
 *    the same home looks like (it loaded its mirror before the first wrote).
 * 10. a live row flagged `summaryError` (a log the persistence layer could not
 *    read, arriving with zeroed counts) counts as LIVE — it is not flagged
 *    deleted — but its zeros never overwrite the stored totals. A real
 *    zero-token session carries no flag and IS stored as zero.
 *
 * Run: node scripts/verify-usage-ledger.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const {
  USAGE_LEDGER_CAP,
  USAGE_LEDGER_VERSION,
  createUsageLedger,
  mergeUsageLedger,
  readUsageLedger,
  unionUsageEntries,
  usageRowOf,
  writeUsageLedger,
} = await import(new URL('../lib/usage-ledger.js', import.meta.url).href)

const results = []
const check = (name, fn) => {
  try {
    fn()
    results.push(`✅ ${name}`)
  } catch (error) {
    results.push(`❌ ${name}`)
    console.error(results.join('\n'))
    throw error
  }
}
const checkAsync = async (name, fn) => {
  try {
    await fn()
    results.push(`✅ ${name}`)
  } catch (error) {
    results.push(`❌ ${name}`)
    console.error(results.join('\n'))
    throw error
  }
}

const tmp = join(here, '../.usage-ledger-tmp')
rmSync(tmp, { recursive: true, force: true })
mkdirSync(tmp, { recursive: true })

/** One sessionAdmin.list() row. */
const session = (overrides = {}) => ({
  id: 's-1',
  title: '标题',
  createdAt: 1000,
  cwd: 'E:/Demo/alpha-project',
  workspaceTitle: null,
  messageCount: 3,
  assistantCount: 4,
  tokens: { input: 100, output: 20, cacheRead: 300, cacheWrite: 5 },
  ...overrides,
})

check('1. usageRowOf projects the dashboard row and refuses a row without an id', () => {
  assert.equal(usageRowOf(null), null)
  assert.equal(usageRowOf({ title: 'x' }), null, 'no id → no row')
  assert.equal(usageRowOf({ id: '' }), null, 'empty id → no row')
  const row = usageRowOf(session({ workspaceTitle: 'alpha-project' }))
  assert.deepEqual(row, {
    id: 's-1',
    title: '标题',
    createdAt: 1000,
    project: 'alpha-project',
    input: 100,
    output: 20,
    cacheRead: 300,
    cacheWrite: 5,
    userMsgs: 3,
    assistantMsgs: 4,
  })
  assert.equal(usageRowOf(session({ workspaceTitle: '未命名' })).project, 'alpha-project', 'a placeholder workspace title falls back to the cwd basename')
  assert.equal(usageRowOf(session({ workspaceTitle: null, cwd: null })).project, '未分组', 'no workspace and no cwd → ungrouped')
  assert.equal(usageRowOf(session({ cwd: 'E:\\Git\\Shipyard.Material' })).project, 'Shipyard.Material', 'windows cwd shortens to its last segment')
  const empty = usageRowOf({ id: 's-x' })
  assert.equal(empty.input, 0, 'a missing tokens bag reads as zero, never NaN')
  assert.equal(empty.userMsgs, 0)
  assert.equal(usageRowOf(session({ tokens: { input: '42' } })).input, 42, 'numeric strings coerce')
})

check('2. a session missing from the live read is RETAINED with its numbers', () => {
  const first = mergeUsageLedger([], [session()], 5000)
  assert.equal(first.changed, true)
  assert.equal(first.retained, 0)
  assert.equal(first.entries[0].deleted, false)
  assert.equal(first.entries[0].lastSeenAt, 5000)

  const second = mergeUsageLedger(first.entries, [], 9000)
  assert.equal(second.entries.length, 1, 'the deleted session stays in the ledger')
  assert.equal(second.entries[0].deleted, true, 'and is flagged deleted')
  assert.equal(second.entries[0].input, 100, 'its last known tokens survive')
  assert.equal(second.retained, 1)
  assert.equal(second.changed, true, 'the retention flip is a change worth writing')

  // A session that comes back (same id, new numbers) is live again.
  const third = mergeUsageLedger(second.entries, [session({ tokens: { input: 999 } })], 10_000)
  assert.equal(third.entries[0].deleted, false)
  assert.equal(third.entries[0].input, 999)
})

check('3. an unchanged refresh reports changed:false but still advances lastSeenAt', () => {
  const first = mergeUsageLedger([], [session()], 1000)
  const again = mergeUsageLedger(first.entries, [session()], 2000)
  assert.equal(again.changed, false, 'nothing new → no disk write')
  assert.equal(again.entries[0].lastSeenAt, 2000, 'the touch still lands in memory')

  const grown = mergeUsageLedger(first.entries, [session({ tokens: { input: 101 } })], 3000)
  assert.equal(grown.changed, true, 'a token delta is a change')
})

check('4. markAbsent:false keeps a PARTIAL upsert from retaining the others', () => {
  const base = mergeUsageLedger([], [session(), session({ id: 's-2', cwd: 'E:/Demo/beta' })], 1000).entries
  const partial = mergeUsageLedger(base, [session({ tokens: { input: 777 } })], 2000, { markAbsent: false })
  assert.equal(partial.entries.length, 2)
  assert.equal(partial.entries.find(e => e.id === 's-1').input, 777, 'the partial row is upserted')
  assert.equal(partial.entries.find(e => e.id === 's-2').deleted, false, 'the untouched session is NOT marked deleted')
})

check('5. malformed entries drop and the cap prunes the oldest lastSeenAt', () => {
  const dirty = mergeUsageLedger([null, 42, { noId: true }, { id: 's-keep', input: 5, lastSeenAt: 1 }], [], 100)
  assert.deepEqual(dirty.entries.map(e => e.id), ['s-keep'], 'unreadable stored entries vanish')

  // Cap: pre-fill with distinctly-aged entries, then add one live row. The
  // oldest retained entries lose; the live row must never be the casualty.
  const aged = Array.from({ length: USAGE_LEDGER_CAP }, (_, index) => ({
    id: 'old-' + String(index), project: 'p', input: index, lastSeenAt: index + 1,
  }))
  const merged = mergeUsageLedger(aged, [session({ id: 'live-1' })], 10_000_000)
  assert.equal(merged.entries.length, USAGE_LEDGER_CAP, 'the ledger is bounded')
  assert.ok(merged.entries.some(e => e.id === 'live-1'), 'a live row is never evicted by retained ones')
  assert.ok(!merged.entries.some(e => e.id === 'old-0'), 'the oldest retained entry is the one dropped')
})

check('6. protect keeps a read from overwriting observer-owned numbers', () => {
  // The live event observer owns a session's absolute totals; a read whose
  // log fold lags behind (or is cap-truncated) must not clobber them. The id
  // is still honoured for presence, so a vanished session is still retained.
  const owned = [{ id: 's-owned', project: 'p', title: '', createdAt: 1, input: 1500, output: 10, cacheRead: 0, cacheWrite: 0, userMsgs: 1, assistantMsgs: 1, lastSeenAt: 5, deleted: false }]
  const stale = [{ id: 's-owned', tokens: { input: 0, output: 0 }, cwd: 'E:/Demo/x' }, session({ id: 's-other' })]
  const protectedMerge = mergeUsageLedger(owned, stale, 200, { protect: new Set(['s-owned']) })
  const kept = protectedMerge.entries.find(e => e.id === 's-owned')
  assert.equal(kept.input, 1500, 'the observer-owned number survives the read')
  assert.equal(kept.deleted, false, 'a live protected session stays live')
  assert.equal(protectedMerge.entries.find(e => e.id === 's-other').input, 100, 'unprotected rows still merge')

  // Present in the ledger but ABSENT from the read → retained, numbers intact.
  const gone = mergeUsageLedger(owned, [], 300, { protect: new Set(['s-owned']) })
  assert.equal(gone.entries[0].deleted, true, 'a vanished protected session is still retained')
  assert.equal(gone.entries[0].input, 1500, 'and keeps its numbers')
  assert.equal(gone.retained, 1)
})

check('7. the file round-trips through the atomic replace, and a broken file reads empty', () => {
  const path = join(tmp, 'ledger.json')
  const entries = mergeUsageLedger([], [session()], 1000).entries
  writeUsageLedger(path, entries)
  assert.ok(!existsSync(path + '.ul-tmp'), 'the temp file is renamed away, never left behind')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).version, USAGE_LEDGER_VERSION, 'the schema version is stamped')
  assert.deepEqual(readUsageLedger(path), entries, 'read returns what write stored')
  writeFileSync(path, '{ not json')
  assert.deepEqual(readUsageLedger(path), [], 'a hand-broken file degrades to an empty ledger')
  // 存在但解析失败的文件先留证：下一次合并的原子覆写会抹掉损坏现场，坏块
  // 与手改就再也区分不出来。改名失败（权限/平台）不阻断读取。
  assert.ok(existsSync(path + '.corrupt'), 'the broken bytes are preserved beside the file')
  assert.equal(readFileSync(path + '.corrupt', 'utf8'), '{ not json', 'the corrupt copy carries the original bytes')
  assert.deepEqual(readUsageLedger(join(tmp, 'missing.json')), [], 'a missing file is an empty ledger')
})

await checkAsync('8. createUsageLedger loads lazily, writes through the queue, and skips no-op writes', async () => {
  const path = join(tmp, 'service.json')
  writeUsageLedger(path, mergeUsageLedger([], [session({ id: 's-old', cwd: 'E:/Demo/gone' })], 10).entries)
  const writes = []
  const ledger = createUsageLedger({
    path,
    enqueue: async (fn) => { writes.push(1); return await fn() },
    now: () => 5000,
  })
  assert.equal(ledger.storagePath, path)

  const rows = await ledger.record([session()])
  assert.equal(writes.length, 1, 'the first record writes through the serial queue')
  assert.deepEqual(rows.map(r => r.id).sort(), ['s-1', 's-old'], 'record returns live AND retained rows')
  assert.equal(rows.find(r => r.id === 's-old').deleted, true, 'the pre-existing session was not in the live read → retained')

  await ledger.record([session()])
  assert.equal(writes.length, 1, 'a refresh that learned nothing does not rewrite the file')

  await ledger.upsert([session({ id: 's-2', cwd: 'E:/Demo/beta' })])
  assert.equal(writes.length, 2, 'the partial upsert persists')
  const stored = readUsageLedger(path)
  assert.equal(stored.find(e => e.id === 's-old').deleted, true, 'the retained row survives on disk')
  assert.equal(stored.find(e => e.id === 's-2').deleted, false)
  assert.equal(ledger.entries().length, 3, 'entries() exposes the mirror')

  const memoryOnly = createUsageLedger({})
  assert.equal(memoryOnly.storagePath, null)
  const memoryRows = await memoryOnly.record([session()])
  assert.equal(memoryRows.length, 1, 'a ledger without a path still answers in memory')
})

await checkAsync('9. two ledgers over one file merge instead of overwriting (cross-process safety)', async () => {
  // Before the lock, both instances merged from their OWN mirror and then
  // replaced the whole file, so the second writer silently dropped the first
  // one's rows. The write is now a locked read-merge-replace over the union of
  // the file and the writer's mirror — which is exactly what two dsh instances
  // on one $DSH_HOME look like, simulated in-process: B mounts (and so loads
  // its mirror) first, then A writes, then B writes.
  const disk = [{ id: 's-disk', input: 7, lastSeenAt: 1, deleted: false }]
  const mirror = [{ id: 's-mirror', input: 9, lastSeenAt: 2, deleted: false }]
  const union = unionUsageEntries(disk, mirror)
  assert.deepEqual(union.map(e => e.id).sort(), ['s-disk', 's-mirror'], 'the union keeps rows only one side knows')
  // Same id on both sides → counters max-join (the larger measurement wins
  // regardless of which side wrote later); attribution/recency follow the
  // mirror when it is the fresher row (pinned in check 11).
  assert.equal(unionUsageEntries([{ id: 'x', input: 1 }], [{ id: 'x', input: 2 }])[0].input, 2, 'the larger counter wins the join')
  assert.deepEqual(unionUsageEntries([{ id: 'x', input: 5 }], [{ id: 'x', input: 2 }])[0].input, 5, 'a staler mirror cannot shrink a stored counter')
  assert.deepEqual(unionUsageEntries(undefined, undefined), [], 'an unreadable side contributes nothing')

  const path = join(tmp, 'shared.json')
  const a = createUsageLedger({ path, now: () => 1000 })
  const b = createUsageLedger({ path, now: () => 2000 })
  assert.deepEqual(b.entries(), [], 'B mounted before anything was written')
  await a.record([session({ id: 's-a' })])
  await b.record([session({ id: 's-b', cwd: 'E:/Demo/beta' })])
  const stored = readUsageLedger(path)
  assert.deepEqual(stored.map(e => e.id).sort(), ['s-a', 's-b'], 'the second writer kept the first writer rows')
  assert.equal(stored.find(e => e.id === 's-a').input, 100, 'and kept their numbers (retained, not dropped)')
  assert.deepEqual(b.entries().map(e => e.id).sort(), ['s-a', 's-b'], 'the second writer sees the union afterwards')
  // The lock is released: a leftover sibling lock would make every later writer
  // wait out the fail-open budget.
  assert.equal(existsSync(path + '.lock'), false, 'the cross-process lock is released')
})

await checkAsync('9b. a foreign write that only raises SAME-id counters (row count unchanged) still reaches the mirror', async () => {
  // 双实例共享 $DSH_HOME：另一实例把同 id 行的计数涨了但行数不变时，
  // adoptForeignRows 的「行数相等即跳过」捷径会让本次读仍回旧镜像——锁内
  // persist 的 max-merge 会自愈，但期间仪表盘显示的是旧数。
  const path = join(tmp, 'foreign-counters.json')
  const ledger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op), now: () => 5000 })
  await ledger.record([session({ id: 's-live' })])
  // The foreign instance: same single row (row count unchanged), higher
  // counters, newer stamp — exactly what its own persist would write.
  const foreign = mergeUsageLedger([], [session({
    id: 's-live', messageCount: 30, assistantCount: 12,
    tokens: { input: 150, output: 40, cacheRead: 320, cacheWrite: 6 },
  })], 6000).entries
  assert.equal(foreign.length, 1, 'scenario setup: the foreign write keeps the row count')
  writeUsageLedger(path, foreign)
  // A refresh that learned nothing for ME now walks adoptForeignRows:
  const rows = await ledger.record([session({ id: 's-live' })])
  assert.equal(rows.find(r => r.id === 's-live').input, 150, 'the raised foreign counter is adopted, not hidden behind the row-count shortcut')
  assert.equal(ledger.entries().find(r => r.id === 's-live').assistantMsgs, 12, 'the mirror adopts the merged result too')
})

check('10. a summaryError row counts as live but never zeroes the stored totals', () => {
  // sessionAdmin.list() flags a log it could not read (Windows write-lock
  // window, permissions, a newer session format) with `summaryError`, the row
  // itself carrying zeroed counts. Writing it would permanently zero the
  // session's accumulated totals — the delete path guards the same thing
  // (recordUsageBeforeRemoval skips summaryError rows); a read must not
  // clobber what it failed to measure. The session still counts as live, so
  // it is not flagged deleted.
  const stored = [{
    id: 's-err', project: 'p', title: '', createdAt: 1,
    input: 1500, output: 10, cacheRead: 0, cacheWrite: 0, userMsgs: 5, assistantMsgs: 2,
    lastSeenAt: 5, deleted: false,
  }]
  const unreadable = [session({
    id: 's-err', summaryError: 'windows lock',
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  })]
  const merged = mergeUsageLedger(stored, unreadable, 900)
  const entry = merged.entries.find(e => e.id === 's-err')
  assert.equal(entry.input, 1500, 'the unreadable read does not clobber the accumulated totals')
  assert.equal(entry.userMsgs, 5, 'message counts survive too')
  assert.equal(entry.deleted, false, 'the session still counts as live — not flagged deleted')
  assert.equal(entry.lastSeenAt, 5, 'lastSeenAt is not advanced by a read that failed to measure')
  assert.equal(merged.changed, false, 'nothing measurable changed → no disk write')

  // A real zero-token session carries NO flag: zero is a valid measurement and
  // is stored, not skipped.
  const realZero = mergeUsageLedger([], [session({
    id: 's-zero', tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  })], 100)
  assert.equal(realZero.entries[0].input, 0, 'a genuine zero is stored')
  assert.equal(realZero.changed, true, 'and is a change worth writing')
})

check('11. a stale live read cannot regress a stored row (monotonic counters)', () => {
  // The S1 race, in merge terms: the pre-delete snapshot F (the LARGER
  // numbers, an older write) lands; the background sweep's list() was taken
  // BEFORE the delete and merges AFTER it — smaller numbers, fresher stamp.
  // Overwriting by write recency used to regress a deleted session's final
  // numbers, with no log left to re-read them from. The six counters are
  // cumulative per session id (the log only grows; folds are prefix folds), so
  // the per-field max is the sound join: a smaller incoming row is a STALE
  // measurement, never a correction.
  const final = [{
    id: 's-gone', project: 'p', title: 't', createdAt: 1,
    input: 900, output: 50, cacheRead: 10, cacheWrite: 2, userMsgs: 12, assistantMsgs: 7,
    lastSeenAt: 500, deleted: false,
  }]
  const stale = [session({
    id: 's-gone',
    messageCount: 4, assistantCount: 2,
    tokens: { input: 300, output: 10, cacheRead: 4, cacheWrite: 1 },
  })]
  const merged = mergeUsageLedger(final, stale, 900, { markAbsent: true })
  const entry = merged.entries.find(e => e.id === 's-gone')
  assert.equal(entry.input, 900, 'the stale read does not shrink the stored totals')
  assert.equal(entry.assistantMsgs, 7, '…same for the message counts')
  assert.equal(entry.lastSeenAt, 900, 'recency still advances')
  assert.equal(entry.deleted, false, 'the stale list still saw the session live')
  assert.equal(merged.changed, true, 'an attribution/recency refresh is still a change worth writing')
  // The next full read no longer sees the session → retained as deleted with
  // the FINAL numbers — which is the whole point of the ledger.
  const afterGone = mergeUsageLedger(merged.entries, [], 1000, { markAbsent: true })
  const retained = afterGone.entries.find(e => e.id === 's-gone')
  assert.equal(retained.deleted, true, 'absence from the next full read retains it as deleted')
  assert.equal(retained.input, 900, 'retention keeps the largest measurement, not the stale one')

  // Growth still flows through: a genuinely larger later read updates in place.
  const grown = mergeUsageLedger(merged.entries, [session({
    id: 's-gone',
    messageCount: 20, assistantCount: 9,
    tokens: { input: 1200, output: 60, cacheRead: 30, cacheWrite: 8 },
  })], 1100, { markAbsent: false })
  const bigger = grown.entries.find(e => e.id === 's-gone')
  assert.equal(bigger.input, 1200, 'a larger measurement lands')
  assert.equal(bigger.assistantMsgs, 9, '…message counts too')
})

check('11b. attribution follows the NEWER lastSeenAt side, counters still max-join', () => {
  // The attribution half of the S1 race: the pre-delete snapshot (NEW title,
  // HIGH lastSeenAt) is stored; a stale live read (OLD title, LOW lastSeenAt —
  // a sweep snapshot from an instance whose clock trails the writer of the
  // snapshot) merges afterwards. Attribution used to follow incoming
  // unconditionally, permanently pulling a deleted session's title/project
  // back to the old values — the dashboard then buckets its tokens under the
  // old project. Now the attribution block follows the higher-stamped side,
  // the same join unionUsageEntries makes, while the counters stay per-field
  // max and the deleted rule is unchanged (a live read marks live).
  const final = [{
    id: 's-renamed', project: 'new-proj', title: '新标题', createdAt: 5,
    input: 900, output: 50, cacheRead: 10, cacheWrite: 2, userMsgs: 12, assistantMsgs: 7,
    lastSeenAt: 500, deleted: true,
  }]
  const staleLive = [session({
    id: 's-renamed', title: '旧标题', cwd: 'E:/Demo/old-proj',
    messageCount: 4, assistantCount: 2,
    tokens: { input: 300, output: 10, cacheRead: 4, cacheWrite: 1 },
  })]
  const merged = mergeUsageLedger(final, staleLive, 400, { markAbsent: true })
  const entry = merged.entries.find(e => e.id === 's-renamed')
  assert.equal(entry.title, '新标题', 'attribution follows the higher lastSeenAt side')
  assert.equal(entry.project, 'new-proj', '…same for the project bucket')
  assert.equal(entry.createdAt, 5, '…and the whole block moves together')
  assert.equal(entry.input, 900, 'counters still take the per-field max')
  assert.equal(entry.userMsgs, 12, '…message counts too')
  assert.equal(entry.lastSeenAt, 500, 'the stamp keeps the max (never regresses, aligned with union)')
  assert.equal(entry.deleted, false, 'the stale read saw the session live — the deleted rule is unchanged')
  assert.equal(merged.changed, true, 'an un-delete is a change worth writing')

  // Alignment sanity: an INCOMING row with the higher stamp still wins the
  // attribution (the common path, and what check 11 already pins for counters).
  const refreshed = mergeUsageLedger(merged.entries, [session({
    id: 's-renamed', title: '新标题', cwd: 'E:/Demo/new-proj',
    messageCount: 20, assistantCount: 9,
    tokens: { input: 1200, output: 60, cacheRead: 30, cacheWrite: 8 },
  })], 600, { markAbsent: false })
  const newer = refreshed.entries.find(e => e.id === 's-renamed')
  assert.equal(newer.title, '新标题', 'a fresher incoming row refreshes attribution in place')
  assert.equal(newer.project, 'new-proj')
  assert.equal(newer.input, 1200, 'counters still grow through')
  assert.equal(newer.lastSeenAt, 600)

  // unionUsageEntries already picked attribution by lastSeenAt; merge must
  // not disagree with it (the two paths share one merge base on disk).
  const unionRow = unionUsageEntries(final, [{
    id: 's-renamed', project: 'old-proj', title: '旧标题', createdAt: 1,
    input: 300, output: 10, cacheRead: 4, cacheWrite: 1, userMsgs: 4, assistantMsgs: 2,
    lastSeenAt: 400, deleted: false,
  }])[0]
  assert.equal(unionRow.title, '新标题', 'union keeps the newer side attribution (already its rule)')
  assert.equal(unionRow.project, 'new-proj')
  assert.equal(unionRow.input, 900, 'union counters still max-join')
})

// ─── 12. 删前快照读整条日志（分页折叠）─────────────────────────────────
//
// 面板的缓存折叠只读扫描帽前缀（展示面取舍，之后还有 sweep/读路径兜底）；删
// 前快照是日志的**最后一个读者**，日志删掉后这份快照就是台账的永久终值——前
// 缀截断在这里是不可恢复的欠数。夹具把扫描帽压到 4、日志放 10 条各 100 input
// tokens 的 assistant 事件：旧的前缀折叠记 400，分页折叠记全量 1000。
await checkAsync('12. the delete-time snapshot folds the WHOLE log (paged), not just the scan-cap prefix', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const events = []
  for (let i = 0; i < 10; i++) {
    events.push({ type: 'assistant/message', seq: i, time: 0, data: { usage: { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } } })
  }
  // read(offset, length)：官方 session-persistence handle 的分页读形状。
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-fold', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const path = join(tmp, 'whole-log-fold.json')
  const usageLedger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op) })
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: () => undefined,
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-fold')
  const stored = readUsageLedger(path)
  const row = stored.find((e) => e.id === 'sess-fold')
  assert.ok(row, 'the delete wrote a ledger row')
  assert.equal(row.input, 1000, `the snapshot folded ALL 10 events (the old scan-cap-prefix fold saw 400), got ${row.input}`)
  assert.equal(row.assistantMsgs, 10, 'the assistant count is whole-log too')
})

// ─── 12b. 分页折叠的 title 跨页取最后 ───────────────────────────────────
// deriveSessionSummary 内 title 是后到覆盖；跨页若先到先得，>5000 事件且其后
// 仍有改名事件的日志会把旧标题永久钉进台账（删后台账无校正来源）。「页内
// last-wins、跨页再取最后」才与整数组折叠一致。
await checkAsync('12b. the paged fold takes the LAST title across pages (a rename after page 1 lands in the ledger)', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const events = []
  events.push({ type: 'session/title', seq: 0, time: 0, data: { title: 'First Title' } })
  for (let i = 1; i < 6002; i++) {
    events.push({ type: 'assistant/message', seq: i, time: 0, data: { usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } })
  }
  events.push({ type: 'session/title', seq: 6002, time: 0, data: { title: 'Renamed Title' } })
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-title', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const path = join(tmp, 'whole-log-title.json')
  const usageLedger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op) })
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: () => undefined,
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-title')
  const row = readUsageLedger(path).find((e) => e.id === 'sess-title')
  assert.ok(row, 'the delete wrote a ledger row')
  assert.equal(row.title, 'Renamed Title', `the rename after page 1 wins, got ${JSON.stringify(row.title)}`)
  assert.equal(row.input, 6001, 'the counts still fold whole-log')
})

// ─── 12e. 空闲实例也能看见另一实例写入的行 ─────────────────────────────────
// 快路径「merge 没变就直接返回镜像」只对写路径成立：实例 B 做了删前快照后，
// 实例 A（自身数字无变化）永远看不到那行，仪表盘持续漏账。一次 stat 比较
// (mtime,size) 让变化的文件被并集读入，未变化时仍是零 I/O。
await checkAsync('12e. an idle instance adopts rows another instance wrote (no lost visibility)', async () => {
  const shared = join(tmp, 'shared-ledger.json')
  try { rmSync(shared, { force: true }) } catch { /* absent */ }
  const a = createUsageLedger({ path: shared, enqueue: (op) => Promise.resolve().then(op) })
  const b = createUsageLedger({ path: shared, enqueue: (op) => Promise.resolve().then(op) })
  await a.record([{ id: 'live', title: 'A live', tokens: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, messageCount: 1, assistantCount: 1 }])
  // B writes a retained (deleted) row through its own instance.
  await b.upsert([{ id: 'gone', title: 'deleted elsewhere', createdAt: 1, lastSeenAt: Date.now(), tokens: { input: 99, output: 9, cacheRead: 0, cacheWrite: 0 }, messageCount: 1, assistantCount: 1, deleted: true }])
  // A refreshes with the SAME live rows: nothing changed for A…
  const rows = await a.record([{ id: 'live', title: 'A live', tokens: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, messageCount: 1, assistantCount: 1 }])
  // …but the dashboard must see B's retained row.
  assert.ok(rows.some((row) => row.id === 'gone'), 'the other instance\'s retained row is visible after a refresh')
})

// ─── 12d. 页级 fallback 标题不得覆盖早页的真实 title ───────────────────────
// deriveSessionSummary 只在「整份日志没有 title 事件」时才用首条用户消息
// 兜底；分页折叠若逐页照抄 part.title，一个 title 在早页、末页有用户
// 消息的长会话会把真实标题换成末页摘要首行——删前快照是台账永久终值。
await checkAsync('12d. a page-level fallback title never overwrites an explicit title seen on an earlier page', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const events = []
  events.push({ type: 'session/title', seq: 0, time: 0, data: { title: 'Real Title' } })
  for (let i = 1; i < 5000; i++) {
    events.push({ type: 'assistant/message', seq: i, time: 0, data: { usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } })
  }
  events.push({ type: 'user/message', seq: 5000, time: 0, data: { content: [{ type: 'text', text: 'a user message on page two' }] } })
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-fallback', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const ledgerPath = join(tmp, 'whole-log-fallback-title.json')
  const usageLedger = createUsageLedger({ path: ledgerPath, enqueue: (op) => Promise.resolve().then(op) })
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: () => undefined,
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-fallback')
  const row = readUsageLedger(ledgerPath).find((e) => e.id === 'sess-fallback')
  assert.equal(row.title, 'Real Title', `the explicit title survives a later page's fallback, got ${JSON.stringify(row.title)}`)
})

// ─── 12f. 折叠镜像官方 usageOf：attempt 与流内 usage 不再漏计 ───────────────
// 官方口径（token-meter usage-projection.ts 的 usageOf）：assistant/message 取
// data.usage，缺失时取 stream 内最后一个 raw `usage` chunk；assistant/attempt
// 无 usage 字段（core/session types），只取 stream——已结算的失败/重试尝试计
// 入总数。折叠只认 data.usage 时，attempt 与流内样本全部漏计。
await checkAsync('12f. the fold mirrors official usageOf: attempt streams and in-stream usage samples count', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const events = [
    // assistant/attempt: no usage field of its own — the stream carries it.
    { type: 'assistant/attempt', seq: 0, time: 0, data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage: { inputTokens: 200, outputTokens: 20, cacheReadTokens: 2, cacheWriteTokens: 1 } } }] } },
    // assistant/message: data.usage absent — the stream tail chunk carries it.
    { type: 'assistant/message', seq: 1, time: 0, data: { turn: 1, step: 2, stream: [{ type: 'chunk', time: 2, chunk: { type: 'usage', usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 5, cacheWriteTokens: 2 } } }] } },
    // assistant/message: the classic data.usage shape still folds.
    { type: 'assistant/message', seq: 2, time: 0, data: { usage: { inputTokens: 300, outputTokens: 30, cacheReadTokens: 3, cacheWriteTokens: 1 } } },
  ]
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-attempt', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const path = join(tmp, 'whole-log-attempt.json')
  const usageLedger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op) })
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: () => undefined,
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-attempt')
  const row = readUsageLedger(path).find((e) => e.id === 'sess-attempt')
  assert.ok(row, 'the delete wrote a ledger row')
  assert.equal(row.input, 1000, `attempt stream (200) + message stream tail (500) + data.usage (300) all fold, got ${row.input}`)
  assert.equal(row.output, 100, '…output across all three samples too')
  assert.equal(row.assistantMsgs, 2, 'an attempt is not an assistant message — only real messages count')
})

// ─── 12g. 删前快照先取权威投影（与 list() 路径同规）────────────────────────
// list() 早已是「投影优先、折叠兜底」；删前快照却只写 wholeLogUsageFold——折
// 叠漏掉的 attempt/流内 usage 本可由权威投影修正，观察中会话又被台账 protect
// 挡住读路径，欠数就此成为台账终值。快照必须先读 projectionTokensOf，读不到
// 再落回折叠（读失败不清零既有真实数字的守卫不变）。
await checkAsync('12g. the pre-removal snapshot takes the authoritative projection over its own fold', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  // The log folds to 1000 input; the projection (which sees attempt/stream
  // samples the fold misses) says 5000 — deliberately distinguishable.
  const events = []
  for (let i = 0; i < 10; i++) {
    events.push({ type: 'assistant/message', seq: i, time: 0, data: { usage: { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } } })
  }
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-proj', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const path = join(tmp, 'whole-log-projection.json')
  const usageLedger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op) })
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: (key) => (key === 'sessionProjectionCache'
      ? { cachedSnapshot: () => ({ values: { tokenUsage: { uncachedInputTokens: 5000, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 } } }) }
      : undefined),
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-proj')
  const row = readUsageLedger(path).find((e) => e.id === 'sess-proj')
  assert.ok(row, 'the delete wrote a ledger row')
  assert.equal(row.input, 5000, `the snapshot carries the authoritative projection (5000), not its own fold (1000), got ${row.input}`)
  assert.equal(row.output, 40, '…same for the other buckets')
})

// ─── 12h. 0.3.0 的投影读取面（sessionProjections）同样喂快照 ────────────────
// dsh 0.3.0 删掉了 sessionProjectionCache.cachedSnapshot，改由
// sessionProjections.getProjectionsFromCache(header, keys, options) 供同一份
// checkpoint。只认旧面时 0.3.0 上投影静默缺席，快照跌回折叠（1000 而非 5000），
// 且没有任何报错。这里把新面单独挂上，断言同一组数字与键过滤。
await checkAsync('12h. the pre-removal snapshot also reads the 0.3.0 projection face', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const events = []
  for (let i = 0; i < 10; i++) {
    events.push({ type: 'assistant/message', seq: i, time: 0, data: { usage: { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } } })
  }
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-proj-new', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const path = join(tmp, 'whole-log-projection-new-face.json')
  const usageLedger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op) })
  const calls = []
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: (key) => (key === 'sessionProjections'
      ? {
          getProjectionsFromCache: (header, keys, options) => {
            calls.push({ header, keys, options })
            return { values: { tokenUsage: { uncachedInputTokens: 5000, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 } } }
          },
        }
      : undefined),
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-proj-new')
  const row = readUsageLedger(path).find((e) => e.id === 'sess-proj-new')
  assert.ok(row, 'the delete wrote a ledger row')
  assert.equal(row.input, 5000, `the 0.3.0 face carries the authoritative projection (5000), not the fold (1000), got ${row.input}`)
  assert.equal(row.output, 40, '…same for the other buckets')
  assert.deepEqual(calls[0]?.keys, ['tokenUsage'], 'the read asks for the tokenUsage key only')
  assert.equal(calls[0]?.options?.acceptLowerFormatVersion, true, 'and accepts a pre-upgrade checkpoint format')
})

// ─── 12i. 无 title 事件的跨页折叠保留整条日志的回退标题 ────────────────────
// deriveSessionSummary 只在整份日志无 title 事件时用首条摘要兜底出回退标题；
// 跨页折叠的页级守卫刻意不落回退标题（不得覆盖真实 title），却没人补整条兜
// 底——无 `session/title` 事件的会话删后台账行永久失去对话名（跌回 cwd
// basename）。跨页折叠的 title 必须与整数组折叠一致：首行摘要。
await checkAsync('12i. a title-less multi-page log keeps the whole-log fallback title across pages', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const events = [{ type: 'user/message', seq: 0, time: 0, data: { content: [{ type: 'text', text: '帮我排查删除会话后用量丢失的问题' }] } }]
  for (let i = 1; i < 6001; i++) {
    events.push({ type: 'assistant/message', seq: i, time: 0, data: {} })
  }
  const handle = {
    read: async (offset, length) => ({ eventState: {}, events: events.slice(offset, offset + length) }),
    close: async () => {},
  }
  const persistence = {
    stat: async () => ({ header: { id: 'sess-untitled', cwd: 'E:/proj/fold', createdAt: 1 } }),
    open: async () => handle,
  }
  const path = join(tmp, 'whole-log-untitled.json')
  const usageLedger = createUsageLedger({ path, enqueue: (op) => Promise.resolve().then(op) })
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: persistence,
    get: () => undefined,
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await ctx.provided.sessionAdmin.deleteSession('sess-untitled')
  const row = readUsageLedger(path).find((e) => e.id === 'sess-untitled')
  assert.ok(row, 'the delete wrote a ledger row')
  assert.equal(row.title, '帮我排查删除会话后用量丢失的问题', `the whole-log fallback title (first summary line, same as a whole-array fold) survives, got ${JSON.stringify(row.title)}`)
})

// ─── 12c. archive 对缺 archiveSession 的 registry 给具名拒绝 ───────────────
// 同 unarchive 的既有形状：旧 dsh 版本可能没有这个公开动词，直呼它会以裸
// TypeError 冲出 RPC；护栏把它折成可读的「dsh 版本过旧」拒绝。
await checkAsync('12c. archive refuses with a named error when the registry lacks archiveSession', async () => {
  const { applySessionAdmin } = await import(new URL('../lib/session-admin.js', import.meta.url).href)
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    sessionPersistence: { list: async () => [{ header: { id: 'sess-arch' } }] },
    // list() 在场（workspaceRegistryOf 的唯一形状检查）但缺 archiveSession——
    // 正是 registry 漂移的样子。
    get: (key) => (key === 'workspaceRegistry' ? { list: () => [] } : undefined),
    provide: (key, service) => { ctx.provided ??= {}; ctx.provided[key] = service },
    provided: {},
    effect: (fn) => fn(),
  }
  applySessionAdmin(ctx, {
    audit: null,
    handleCapture: { get: () => undefined, delete: () => {}, size: () => 0, wrapped: false },
    usageLedger: null,
    usage: { drainObservedUsage: async () => {}, observedIds: () => new Set(), snapshotIntervalMs: 0 },
    cfg: { sessionEventScanCap: 4 },
  })
  await assert.rejects(
    () => ctx.provided.sessionAdmin.archive('sess-arch'),
    /缺少 archiveSession/,
    'a registry without archiveSession reports the incompatible surface, not a bare TypeError',
  )
})

rmSync(tmp, { recursive: true, force: true })
console.log(results.join('\n'))
console.log(`verify-usage-ledger OK: ${results.length} checks`)
