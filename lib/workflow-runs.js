/**
 * workflow-runs.js — 运行注册表与生命周期
 *
 * P1 的引擎只会「把一段脚本跑完」。本层在它之上加 ZCode 的运行时治理：
 *
 *   - 状态机  pending → running → completed | errored | stopped
 *   - journal 每个步骤的 before/after 事件落盘（原子写 + 串行队列）
 *   - step cache  amend 时未变步骤直接命中缓存，不重花 agent 调用
 *   - amend       停旧 run → 用旧 journal 作缓存源 → 起新 run
 *   - resume      stopped 的 run 从 journal 断点续跑
 *   - ctx.jobs    桥接宿主后台任务（模型可在会话内看到完成通知）
 *
 * 持久化：$DSH_HOME/workflows/runs/<runId>.json，进程存活即有效；
 * 重启后 stopped 的 run 仍可被列出（读 journal），running 的标记为 orphaned。
 *
 * 零 dsh 导入，全部骑运行时 Cordis Context。
 */

import { join as joinPath } from 'node:path'
import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readSync, readdirSync, readFileSync, renameSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRunner, compileScript, createSemaphore } from './workflow-engine.js'
import { runsDir, readJsonIfExists, atomicWriteJson } from './workflow-engine.js'
import { atomicRename, tempPathFor, messageOf, withFileLock, writeJsonAtomic, LOCK_WAIT_MS } from './patch-utils.js'

const STATUS = {
  pending: 'pending',
  running: 'running',
  completed: 'completed',
  errored: 'errored',
  stopped: 'stopped',
}

const MAX_LOG_ENTRIES = 500

/**
 * 摘要侧车（summary sidecar）的文件后缀。
 *
 * `list()` 只需要 13 个标量字段，但旧实现把**每个 journal 整份读进来再
 * JSON.parse**——而 journal 装着每步的 prompt 与完整 outcome。实测 200 个
 * ~180KB 的运行：整读+解析 **69 ms**，只读每个文件的前 2KB 只要 **8 ms**。
 * 面板每次轮询与 `/workflow runs` 都会走 list()，且是**宿主线程上的同步读**。
 *
 * 侧车在 persist() 的**同一个串行队列槽位**里随 journal 一起原子写，因此两者
 * 不会分叉；list() 优先读侧车，缺失/损坏时回落到整读该 journal（升级兼容：
 * 旧版本留下的运行没有侧车，第一次 list() 会慢一次，之后仍无侧车——因为不再
 * 被 persist 触碰；这是可接受的，见 list() 的回落分支）。
 */
const SUMMARY_SUFFIX = '.summary.json'

/**
 * 步骤日志（append-only JSONL）的后缀。
 *
 * journal 的**载荷 96.7% 是 `steps` 数组**（实测 120 步运行：531 KB 里 513 KB），
 * 而旧 persist() 每步都把它连同整个 record 重新序列化一遍并重写全文件——写入量
 * 因此是**步骤数的平方**：500 步 / 8KB 回复的运行最终文件 4.36 MB，但为写出它
 * 一共写了 **4.36 GB**。
 *
 * 修法刻意**不改 journal 本身的格式**（那会牵连 get/amend/resume 的读取路径与
 * 版本迁移）：把只增不改的 `steps` 挪到 `<runId>.steps.jsonl`，每次 persist 只
 * **追加**新增的那几行；journal 仍是一个小 JSON 快照（含 status / result / log
 * 等就地改写的字段），因此 `loadRecord()` 的契约完全不变——它读 journal，再把
 * JSONL 拼回 `steps` 数组，调用方看不出差别。
 *
 * 代价与取舍：读一次仍要把 JSONL 全读（amend/resume 需要全量 steps），所以
 * **读没有变便宜**（那由摘要侧车解决）；这里消掉的是**写**的平方项。
 */
const STEPS_SUFFIX = '.steps.jsonl'

/** Trailing byte an intact steps JSONL line ends with (see repairTornTail). */
const NEWLINE = 0x0A
/** Chunk size for the backward scan that finds the last newline in a torn file. */
const TAIL_SCAN_CHUNK = 0x10000

/**
 * One live run's control handle, as registered in the `active` map. `done`
 * starts as null and is assigned immediately after registration (see the
 * ordering note at the creation site); it is null BEFORE the assignment and a
 * settled Promise AFTER, so the field is typed as nullable even though every
 * read after creation happens after the assignment.
 * @typedef {{
 *   record: any,
 *   controller: AbortController,
 *   runner: any,
 *   code: string|null,
 *   done: Promise<any>|null,
 *   settled: boolean,
 *   terminal: boolean,
 *   answerQuestion: (text: string) => any,
 *   jobId?: string|null,
 *   watchdog: ReturnType<typeof setInterval>|null,
 *   ownerClaimIds: string[],
 * }} RunHandle
 */

/**
 * 创建运行注册表。
 *
 * @param {object} deps
 * @param {DshContext} deps.ctx     Cordis Context
 * @param {function} deps.enqueue    共享串行队列（写盘用，与插件其余模块同一个）
 * @param {string} deps.dshHome      $DSH_HOME
 * @param {number} [deps.maxConcurrency] 并发上限基数：注册表只建一个**跨全部 run
 *   共享**的信号量 `maxConcurrency * 2`（ZCode 的 max_concurrency 语义），不是
 *   每个 run 各一份配额
 * @param {number} [deps.stopSettleTimeoutMs] stop() 等待运行落定的预算（默认 10s；
 *   测试注入短预算用，不是对外配置面）
 * @param {number} [deps.maxRunSteps] 单个 run 的 facade 调用总量帽（默认 1000；
 *   测试注入小帽用，不是对外配置面——到达即按挂死回收，resume 起新一代计数）
 * @param {number} [deps.idleBudgetMs] 空闲看门狗预算（默认 30min；测试注入短预算用，
 *   不是对外配置面——行为级验证看门狗本身时，等不起 30 分钟）
 * @param {number} [deps.watchdogTickMs] 空闲看门狗的巡检间隔（默认 60s；测试注入用，同上）
 */
export function createRunRegistry(deps) {
  const { ctx, enqueue, dshHome } = deps
  const maxConcurrency = deps.maxConcurrency || 8
  // stop() 等运行落定的预算：协作脚本毫秒级落定；abort 传不进的脚本（纯 JS
  // 死循环 / 永不 resolve 的 await）在预算到点后放弃等待，stop/amend 不再被
  // 卡死脚本挂住。intentional-simple: 固定预算 + 测试注入，不做逐 run 配置。
  const stopSettleTimeoutMs = Number(deps.stopSettleTimeoutMs) > 0
    ? Number(deps.stopSettleTimeoutMs)
    : 10_000
  // 空闲看门狗预算（下方 watchdog）：run 的兜底回收。stop()/terminate 齐全但
  // 都要有人发起——`while(true){ await 0 }` 或永不 resolve 的 await 会把 run、
  // worker 线程和 jobs 条目永久钉在 running，多个这样的 run 还会占满全局叶子
  // 信号量。判定（全部满足才动手）：无挂起的 ask()（等人回答是合法等待）、
  // 无在飞叶子（子代理/命令仍在跑或仍在等全局票）、连续一个预算没有任何
  // facade 活动。预算到点走与手动 stop 同一条回收路径（abort → 落定预算 →
  // terminate），journal 留 idle-timeout 行。纯计算脚本在两个 facade 调用之间
  // 静默超预算会被误杀——编排 DSL 的本职就是调 facade，这条形状正是看门狗
  // 要回收的对象，误杀成本是 resume 一次。intentional-simple：固定预算，不做
  // 对外配置面（与 stopSettleTimeoutMs 同一取舍）；测试注入短预算是唯一旁路。
  const idleBudgetMs = Number(deps.idleBudgetMs) > 0
    ? Number(deps.idleBudgetMs)
    : 30 * 60_000
  const watchdogTickMs = Number(deps.watchdogTickMs) > 0
    ? Number(deps.watchdogTickMs)
    : 60_000
  // 步数总量帽（onStep 处消费）：空闲看门狗只回收「无 facade 活动」的 run，
  // 而 `while (!done) { await agent(...) }` 且 done 永不翻转的脚本每步都是活动
  // 信号——新 run 无限烧子代理调用（全局信号量只限并发、不限总量），amend/
  // resume 的 cache-hit 变体则以零成本无限刷 journal（steps 无环）。到达帽的
  // run 走与 idle-timeout 同一条回收路径（abort → 落定预算 → terminate），
  // journal 留 steps-cap 行。误杀不是终局：resume 以旧 journal 为缓存源起新
  // 一代 run（计数器随代重置），已完成步骤零成本回放——「多花一次 resume，
  // 不给失控循环开总量豁免」。intentional-simple：固定帽 + 测试注入，不做
  // 对外配置面（与 idleBudgetMs 同一取舍）。
  const maxRunSteps = Number(deps.maxRunSteps) > 0
    ? Math.floor(Number(deps.maxRunSteps))
    : 1_000
  const dir = runsDir(dshHome)

  // 运行中（进程内）的 run 句柄。持久态在磁盘，这里只放活的。
  const active = new Map()
  // 侧车 running 仲裁已确认过「journal 确在 running」的 runId（真孤儿）。
  // 仲裁要整读一次 journal；真孤儿每轮轮询都读会把侧车优化的成本翻回来——
  // 每进程只裁一次，此后直接按 orphaned 呈现。FIFO 上界防长期宿主累积。
  const arbitratedRunning = new Set()
  // 全局并发：多个 run 同时跑时的总上限（ZCode 的 max_concurrency 语义）。
  const globalSem = createSemaphore(maxConcurrency * 2)

  // ─── 跨进程运行声明（owner claim）─────────────────────────────────────────
  // 防双跑的"派生唯一性"检查（hasDerivedActiveRun）是进程内的：共享 DSH_HOME
  // 的第二个实例把磁盘 running 的 journal 呈现为 orphaned，而 orphaned 正是
  // resume/amend 的放行路径——两个实例各起一份 worker + 子代理，同一逻辑工作
  // 流双跑、子代理花费翻倍、两份 journal 互相覆盖。withFileLock 只保单次写
  // 完整、且它的 3 秒预算本就是为毫秒级临界区设计的（等不到就拒绝），不适合
  // 被小时级的运行长期持有，救不了这里。
  // 轻量替代：run 进入执行时写 <runsDir>/<id>.owner（{pid, at}），落定即删；
  // resume/amend 放行前读它——pid 存活且非本进程 → 拒绝；pid 已死（崩溃残
  // 留）→ 静默抢占。检查/写入/撤销三步都在 <id>.owner.lock 这把跨进程锁内
  // 完成（TOCTOU 与误删接管者声明两个缺口，见 ownerClaimLockPath 与
  // claimRunExclusive 的注释）。声明写失败降级为无声明（退化到进程内检查，
  // 方向与旧版一致），每进程告警一次。崩溃残留 + pid 复用会让死声明读成
  // 活声明——拒绝错误信息点名 claim 文件路径，确认另一实例已不在后手删即
  // 恢复（不做基于 at 的时间仲裁：工作流可以合法运行数小时，按年龄抢声明
  // 会偷走长任务的防双跑保护）。
  const ownerClaimWarned = { value: false }
  /**
   * @param {string} runId
   * @returns {string} the claim file path.
   */
  const ownerClaimPath = (runId) => joinPath(dir, `${runId}.owner`)
  /**
   * 检查 / 写入 / 撤销共用的跨进程互斥锁路径：与 journal / patch 写同款纪律
   * （`<file>.lock` + `<pid>\n`，接管只认 ESRCH，抛错即释放）。claim 的三步
   * 最初都是无锁裸读写，留下两个缺口：「读到无声明」与「写声明」之间的同步
   * 间隙能让共享 DSH_HOME 的两个实例同时通过检查、各自起跑（TOCTOU 双跑）；
   * 撤销不验身份则会删掉执行期间接管者的活声明，把双跑放大成三跑。锁等待
   * 3 秒后默认拒绝（fail-closed）的取舍与全部 patch/JSON 写一致（ARCHITECTURE
   * §2）；这里不 opt-in —— 宁可本次声明失败（降级为进程内检查并告警），也
   * 不在无锁状态下写一份可能覆盖别人活声明的 claim。
   * @param {string} runId
   * @returns {string}
   */
  const ownerClaimLockPath = (runId) => `${ownerClaimPath(runId)}.lock`
  /**
   * @param {number} pid
   * @returns {boolean} whether the pid is alive. EPERM means alive-but-
   * unprivileged (Windows system processes answer this way) and reads ALIVE —
   * the same fail-closed death standard as patch-utils' ownerProbeProvesDeath.
   */
  const pidAlive = (/** @type {number} */ pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
      process.kill(pid, 0)
      return true
    } catch (/** @type {any} */ error) {
      return error?.code !== 'ESRCH'
    }
  }
  /**
   * Refuse resume/amend when another LIVE process owns this run's execution.
   * A dead owner's claim is crash residue and is silently stolen by the next
   * claim write. A same-pid claim is this process's own (its active-map check
   * upstream already governs it). Always called inside the claim lock (see
   * claimRunExclusive) — the check alone is racy without the write beside it.
   * @param {string} runId - the source run id.
   * @param {string} verb - the refusing operation, named in the error.
   */
  const assertNoForeignOwner = (/** @type {string} */ runId, /** @type {string} */ verb) => {
    /** @type {any} */
    let claim = null
    try {
      claim = JSON.parse(readFileSync(ownerClaimPath(runId), 'utf8'))
    } catch {
      return // no claim (the common case) or unreadable: nothing to obey
    }
    if (claim === null || typeof claim !== 'object' || claim.pid === process.pid) return
    if (!pidAlive(claim.pid)) return
    throw new Error(`workflow run ${runId} is executing in another dsh process (pid ${claim.pid}) — ${verb} refused to avoid double-running it; stop that run in its own instance first. Only if that instance is truly gone (a recycled pid can masquerade as live after a crash) remove ${ownerClaimPath(runId)} to reclaim the run`)
  }
  /**
   * 读路径的跨进程占用仲裁：另一**活**进程持有该 run 的 owner claim 时返回其
   * pid，否则 null（无声明 / 撕裂不可读 / 同 pid 的本进程残留 / 死 pid 的崩溃
   * 残留）。刻意无锁纯读——它只服务呈现与 stop 的诚实报错（本进程无句柄但
   * 他实例在跑）；真正的放行裁决仍在 claimRunExclusive 的锁内三步（检查与
   * 写入原子）。这里读到的瞬间过期最多让一轮轮询呈现旧真相，下一轮自愈。
   * @param {string} runId
   * @returns {number|null}
   */
  const foreignOwnerPidOf = (/** @type {string} */ runId) => {
    /** @type {any} */
    let claim = null
    try {
      claim = JSON.parse(readFileSync(ownerClaimPath(runId), 'utf8'))
    } catch {
      return null // no claim (the common case) or torn: read as unclaimed
    }
    if (claim === null || typeof claim !== 'object') return null
    const pid = claim.pid
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return null
    return pidAlive(pid) ? pid : null
  }
  /**
   * @param {string} runId
   * @returns {boolean} whether the claim was written (false = degraded).
   */
  const writeOwnerClaim = (/** @type {string} */ runId) => {
    try {
      // temp+rename 原子写（与全部 JSON 存储同配方）：裸 writeFileSync 的撕裂
      // 残留会被读方 JSON.parse 判失败，而读方对解析失败按"无声明"放行——
      // 撕裂即静默失去防双跑保护。
      writeJsonAtomic(ownerClaimPath(runId), { pid: process.pid, at: Date.now() })
      return true
    } catch (error) {
      if (!ownerClaimWarned.value) {
        ownerClaimWarned.value = true
        ctx.logger?.warn?.(`workflow-runs: owner claim 不可写（${messageOf(error)}）——共享 DSH_HOME 的多实例部署失去跨进程防双跑保护`)
      }
      return false
    }
  }
  /**
   * Settle 侧的撤销：验身份后才 unlink，且与检查/写入同锁。声明可能在执行
   * 期间被另一实例的 resume/amend 覆写（它在锁内通过了检查、写下了自己的
   * pid）——无条件 unlink 会删掉那个**活声明**，第三个实例随之放行，双跑
   * 放大成三跑。只删仍属于自己的、属已死进程的残留、或已撕裂不可读的声明；
   * 别人的活声明留下并告警，由它的持有者落定时自行撤销。
   * @param {string} runId
   */
  const clearOwnerClaim = (/** @type {string} */ runId) => {
    withFileLock(ownerClaimLockPath(runId), () => {
      /** @type {string|null} */
      let text = null
      try {
        text = readFileSync(ownerClaimPath(runId), 'utf8')
      } catch {
        return // absent: nothing to clear
      }
      /** @type {any} */
      let claim = null
      try {
        claim = JSON.parse(text)
      } catch {
        /* torn or hand-broken: not a live claim; dropping it is safe */
      }
      if (claim !== null && typeof claim === 'object' && claim.pid !== process.pid && pidAlive(claim.pid)) {
        ctx.logger?.warn?.(`workflow-runs: run ${runId} 的 owner claim 已被另一实例接管（pid ${claim.pid}），跳过撤销——由接管者落定时自行清理`)
        return
      }
      try { unlinkSync(ownerClaimPath(runId)) } catch { /* raced: nothing to clear */ }
    })
  }

  /**
   * A run's amend/resume ancestors: its source, that run's source, and so on
   * back to the original. `hasDerivedActiveRun` (进程内) 与 `assertNoForeignOwner`
   * （只读源 id 的声明）合起来仍有一个缺口：源 run 一旦落定，它自己的声明在
   * settle 的 finally 里被删，而派生它的 run 的声明写在自己名下——共享
   * DSH_HOME 的第三个实例对源 id 做的三道检查（无活句柄、无本进程派生、无声明）
   * 全部放行，于是同一份 journal 被两个实例各跑一份。派生链的存在在磁盘上
   * 不可见，只有把链查出来才能堵上它（见 amend/resume 入口的链式声明）。
   * @param {Record<string, any>} record - the run's own record (already loaded).
   * @returns {string[]} ancestor run ids, nearest-first, never including the
   * run itself. A cycle (impossible from amend/resume — both mint fresh ids,
   * but a hand-edited journal could form one) stops the walk instead of looping.
   */
  function derivationChain(record) {
    const ids = []
    const seen = new Set()
    /** @type {Record<string, any> | null} */
    let cursor = record
    while (cursor !== null && typeof cursor === 'object') {
      const next = cursor.amendedFrom || cursor.resumedFrom || null
      if (typeof next !== 'string' || next === '' || seen.has(next)) break
      seen.add(next)
      ids.push(next)
      cursor = loadRecord(next)
    }
    return ids
  }

  /**
   * Claim this run's execution AND every run it derives from (see
   * derivationChain): while a derived run executes, it owns its source's
   * journal too, so a second instance cannot resume the settled source and
   * double-run it. Returns the ids actually claimed so settle's finally clears
   * exactly those (an unwritten id leaves nothing to clear; a written one is
   * unlinked even if a later write in the same call degraded).
   * @param {string} runId
   * @param {string[]} ancestorIds
   * @returns {string[]}
   */
  const writeOwnerClaims = (/** @type {string} */ runId, /** @type {string[]} */ ancestorIds) => {
    const written = []
    if (writeOwnerClaim(runId)) written.push(runId)
    for (const id of ancestorIds) {
      if (writeOwnerClaim(id)) written.push(id)
    }
    return written
  }

  /**
   * 原子化的「检查 → 声明」：把 assertNoForeignOwner 与 writeOwnerClaims 放进
   * **链上每个 id 自己的**跨进程锁。只锁头 id 有一个盲区（v1.27.19 的形状）：
   * 祖先声明在头锁内**盲写覆盖**，另一实例沿派生链上别的 head 走来时持有的是
   * 它自己的 head 锁——两边互不互斥，A 的祖先活声明会被 B 的链式写直接覆盖，
   * 第三实例三检查全放行，双跑防线被击穿。现在按字典序 canonical 排序逐个取
   * 锁（交错链取锁次序一致，无死锁面；**整条链共享**一份 3 秒等待预算、
   * 逐把默认拒绝，不是逐把 fail-open 兜底），**全部锁**
   * 在手**后对每个 id 重读外来活声明——先拿到的检查会被后续锁等待窗口作废，
   * 必须重读——再统一写声明；任一 id 有活外来声明即在**任何写入之前**整体拒
   * 绝，不会留下半条链的声明。
   * @param {string} runId - the source run id.
   * @param {string[]} ancestorIds - ancestors to chain-claim.
   * @param {string} verb - the refusing operation, named in the error.
   * @returns {string[]} the ids actually claimed (see writeOwnerClaims).
   */
  const claimRunExclusive = (/** @type {string} */ runId, /** @type {string[]} */ ancestorIds, /** @type {string} */ verb) => {
    // 形状校验先行：祖先 id 来自 journal（derivationChain），手改 journal 可以
    // 拼出 runs 目录之外的声明/锁路径——非法形状拒绝整个操作，而不是照着写。
    const ids = [runId, ...ancestorIds]
    for (const id of ids) {
      if (!RUN_ID_PATTERN.test(id)) {
        throw new Error(`workflow ${verb} refused: derived-chain id ${JSON.stringify(id)} is not a run id (hand-edited journal?)`)
      }
    }
    const ordered = [...new Set(ids)].sort()
    // 整条链共享一份等待预算：每把 `<id>.owner.lock` 各自拿满 LOCK_WAIT_MS 时
    // （Atomics.wait 同步阻塞主线程），长派生链 × 争用的上界是 3s×N。取锁序列
    // 开始时记一个 deadline，每把锁只拿「剩余预算，下限 50ms」——下限让
    // steal/重试机制仍有运转空间。任何一把超预算即抛 lockWaitTimeout：整条链
    // 在**任何写入之前**失败、调用方看到可读的等待超时并重试，而不是两个实例
    // 各自无锁写完半条链（那正是 v1.27.19 的静默丢失更新）。
    const lockDeadline = Date.now() + LOCK_WAIT_MS
    const MIN_LOCK_WAIT_MS = 50
    /** @param {number} i - lock every id from `ordered[i]` on, then run `body`. */
    const withAllLocks = (/** @type {number} */ i, /** @type {() => any} */ body) =>
      i >= ordered.length ? body() : withFileLock(
        ownerClaimLockPath(ordered[i]),
        () => withAllLocks(i + 1, body),
        { waitMs: Math.max(lockDeadline - Date.now(), MIN_LOCK_WAIT_MS) },
      )
    return withAllLocks(0, () => {
      for (const id of ordered) assertNoForeignOwner(id, verb)
      return writeOwnerClaims(runId, ancestorIds)
    })
  }

  // ─── journal ──────────────────────────────────────────────────────────────

  // start() 铸造的 runId 形状（下方 runId 模板：wf_<毫秒>_<base36>，随机后缀
  // 可为空串）。get/amend/resume 的 runId 来自面板 RPC 与模型工具，是 runPath
  // 唯一的调用方可控输入——先在这里白名单化，`..`、路径分隔符、盘符都拼不出
  // runs 目录之外的读取路径；非法形状读作"不存在"，与缺失记录同一条路径。
  const RUN_ID_PATTERN = /^wf_\d+_[0-9a-z]*$/

  /**
   * 合法 runId 的落盘路径；形状不合法返回 null（调用方按不存在处理）。
   * @param {string} runId - the run id.
   * @returns {string|null} */
  function runPath(runId) {
    return typeof runId === 'string' && RUN_ID_PATTERN.test(runId)
      ? joinPath(dir, `${runId}.json`)
      : null
  }

  /** journal 解析失败已告警过的文件（每进程一次，HMR 安全：只是去重键）。 */
  const warnedCorruptJournals = new Set()

  /**
   * 损坏 journal 的隔离读。`readJsonIfExists` 对「不存在」与「存在但解析失败」
   * 返回同一个 null，两种情形在这里分开：文件**存在**却解析不出来（进程崩溃
   * 撕裂 / 手工编辑坏掉）时，把坏文件改名 `.corrupt` 留证（对齐 cron 存储的
   * 损坏处置），读方按"不存在"继续。
   *
   * 不隔离的后果是不一致静默：list() 的侧车多半还活着并照常列出这个 run，
   * 而 get/amend/resume 全部"run not found"——面板列出一个永远打不开的运行，
   * 步骤 JSONL 还在也救不回（resume 需要 journal 里的 script），排障无线索。
   * 隔离后两侧一致消失，`.corrupt` 文件就是线索。
   *
   * 改名失败（占用/权限）不阻塞读方：文件留在原地，行为退回修复前的
   * "not found"，告警照发。
   * @param {string} path - the journal path.
   * @returns {Record<string, any>|null}
   */
  function readJournalQuarantined(path) {
    if (!existsSync(path)) return null
    const record = readJsonIfExists(path)
    if (record !== null) return record
    const quarantined = path + '.corrupt'
    if (!warnedCorruptJournals.has(path)) {
      warnedCorruptJournals.add(path)
      ctx.logger?.warn?.(`workflow-runs: journal ${path} 解析失败，已隔离为 ${quarantined}——该 run 从 list/get/amend/resume 消失，修复或删除 .corrupt 文件前不会回来`)
    }
    try { renameSync(path, quarantined) } catch { /* 留证尽力而为；读方继续按不存在处理 */ }
    return null
  }

  /** @param {string} runId - the run id.
   * @returns {Record<string, any>|null} */
  function loadRecord(runId) {
    const path = runPath(runId)
    if (path === null) return null
    const record = readJournalQuarantined(path)
    if (record === null) return null
    // Reassemble `steps` from the append-only JSONL. The journal no longer carries
    // them, so this is where they come back — callers (amend/resume cache, the
    // panel's get()) see the same shape as before.
    const fromJournal = Array.isArray(record.steps) ? record.steps : null
    const fromFile = readStepsFile(runId)
    if (fromFile !== null) {
      record.steps = fromFile
    } else if (fromJournal !== null) {
      // LEGACY: a run written by an older build kept steps inline in the journal.
      // Keep them working — and do not migrate here: loadRecord is a read path.
      record.steps = fromJournal
    } else {
      record.steps = []
    }
    return record
  }

  /**
   * 一个 run 的摘要侧车路径；runId 形状非法时返回 null。
   * 复用 runPath 的白名单——`..`、分隔符、盘符在这里同样拼不出去。
   * @param {string} runId - the run id.
   * @returns {string|null}
   */
  function summaryPath(runId) {
    const base = runPath(runId)
    return base === null ? null : base.slice(0, -'.json'.length) + SUMMARY_SUFFIX
  }

  /** 步骤日志路径；runId 形状非法时返回 null（与 summaryPath 同一白名单）。
   * @param {string} runId - the run id.
   * @returns {string|null}
   */
  function stepsPath(runId) {
    const base = runPath(runId)
    return base === null ? null : base.slice(0, -'.json'.length) + STEPS_SUFFIX
  }

  /**
   * 把一个 run 的步骤追加到 JSONL 尾部。
   *
   * **为什么是追加而不是重写**：`steps` 占 record 载荷的 96.7%，而它只增不改，
   * 因此每步重写整份是纯粹的平方浪费。追加后每次 persist 的写入量与该步自身
   * 大小成正比，整轮写入量从 O(N²) 降到 O(N)。
   *
   * 追加不是原子的，但**尾部半行是可容忍的**：读到解析失败的行就停止（见
   * readStepsFile），丢掉的最多是被中断的那一行，而这一行对应的步骤在它的
   * `after` 事件落盘前本就还没算完成——与旧实现"整份重写被中断"相比，损坏面
   * 反而更小（旧实现中断会丢掉整个文件）。
   *
   * 这条不变量只在**重试不拼接到残片上**时成立：一次在半行处中断的追加留下
   * 没有结尾换行的残片，下一次 persist 直接把同一批步骤粘上去，物理行就变成
   * `<残片><完整 JSON>`——这一行永远解析不过去，`readStepsFile` 从它起整段
   * 丢弃，而 `persistedSteps` 已推进到全长，重试窗口永久关闭。所以追加前先
   * `repairTornTail`：尾部没有换行就截断回最后一个换行，被中断的那一步由本次
   * 重试整步重写（残片所属的步骤本来就还没落盘完成）。
   *
   * 返回追加是否**落盘**：失败不抛（不能让一次 I/O 错误打断运行），但调用方
   * 也不得推进 `persistedSteps`——journal 快照已不再携带 steps（JSONL 拆分后
   * 它们只存在于这个文件），推进计数等于把没写出去的步骤永久标成已写（缓存
   * 断代、stepCount 少计、全程无声）。返回 false 让下一次 persist 重试整段
   * 未落盘的尾部。
   * @param {string} runId
   * @param {Array<object>} steps - 需要追加的步骤条目（调用方保证只传新增的）。
   * @returns {boolean}
   */
  function appendSteps(runId, steps) {
    const file = stepsPath(runId)
    if (file === null || steps.length === 0) return true
    try {
      repairTornTail(file)
      appendFileSync(file, steps.map((step) => JSON.stringify(step)).join('\n') + '\n', { encoding: 'utf8', mode: 0o600 })
      return true
    } catch { return false }
  }

  /**
   * 把一个没以换行结尾的步骤文件截断回它的最后一个换行——一次在半行处被中
   * 断的追加留下的正是这个形状（写入的物理行没有结尾 `\n`）。残片留在盘上会
   * 让重试粘上去、读路径从残片起整段丢失（见 appendSteps 的说明），而残片所
   * 属的步骤尚未标记落盘，截断掉它由重试整步重写，不丢任何已完成的步骤。常
   * 见路径（干净结尾 / 空文件 / 首次创建）一次尾部读即返回，只有真的撕裂时
   * 才回扫找换行。任何读/截断失败都放行：追加本身仍按原样尝试，最坏退回"丢
   * 一行"的既有边界。
   * @param {string} file - the steps JSONL path.
   */
  function repairTornTail(file) {
    /** @type {number} */
    let fd = 0
    try {
      try {
        fd = openSync(file, 'r+')
      } catch {
        // ENOENT = 还没有文件（首次追加）；其余打不开的原因交给 appendFileSync 报。
        return
      }
      const { size } = fstatSync(fd)
      if (size === 0) return
      const tail = Buffer.alloc(1)
      if (readSync(fd, tail, 0, 1, size - 1) !== 1) return
      if (tail[0] === NEWLINE) return
      // 回扫找倒数第一个换行：残片最多一行，但单步 JSON 可以很长。
      const buf = Buffer.alloc(Math.min(TAIL_SCAN_CHUNK, size))
      /** @type {number} */
      let pos = size
      /** @type {number} */
      let lastNewline = -1
      while (pos > 0 && lastNewline < 0) {
        const read = Math.min(pos, buf.length)
        pos -= read
        if (readSync(fd, buf, 0, read, pos) !== read) return
        const at = buf.subarray(0, read).lastIndexOf(NEWLINE)
        if (at >= 0) lastNewline = pos + at
      }
      truncateSync(file, lastNewline < 0 ? 0 : lastNewline + 1)
    } catch {
      /* 修复失败不阻塞追加：最坏退回 appendSteps 既有的一次失败重试语义 */
    } finally {
      if (fd !== 0) { try { closeSync(fd) } catch {} }
    }
  }

  /**
   * 读回一个 run 的全部步骤。尾部损坏（进程被杀在追加中途）时**停在坏行**，
   * 保留之前所有完好的步骤——与旧实现整份 JSON.parse 失败即全丢相比更稳。
   * @param {string} runId - the run id.
   * @returns {any[]|null}
   */
  function readStepsFile(runId) {
    const file = stepsPath(runId)
    if (file === null || !existsSync(file)) return null
    let text = ''
    try { text = readFileSync(file, 'utf8') } catch { return null }
    const out = []
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try { out.push(JSON.parse(trimmed)) } catch { break }
    }
    return out
  }

  /**
   * 落盘一个 run 的当前状态。刻意**不向调用方抛错**：四个调用点里三个是
   * 火忘调用，一个拒绝漏接就是 unhandledRejection——而宿主对未处理拒绝是
   * fail-loud 退出（app-boot 的 installFailLoud exit(1)），一次普通的磁盘
   * 写失败会杀掉整个 dsh 进程。镜像 steps 追加失败的既有姿态：吞掉、每个
   * 失败回合只记一条日志（下次写成功时随 journal 落盘）、计数不推进，下次
   * persist 重试。
   * @param {Record<string, any>} record - the run record to persist.
   */
  function persist(record) {
    // 写盘走串行队列：读-改-写不交错，与 patch-utils 的写入策略一致。
    return enqueue(() => {
      const allSteps = record.steps || []
      // 只追加**尚未落盘**的那些步骤。`persistedSteps` 是每个 record 上的计数
      // （不落盘，见下面 delete），因此重复 persist（onAsk、stop 等）不会把同一
      // 步骤写第二遍。
      const already = typeof record.persistedSteps === 'number' ? record.persistedSteps : 0
      if (allSteps.length > already) {
        if (appendSteps(record.id, allSteps.slice(already))) {
          record.persistedSteps = allSteps.length
          record.stepsAppendFailed = false
        } else if (record.stepsAppendFailed !== true) {
          // 每个失败回合只记一条：持续失败（ENOSPC）时每步 persist 都会重入
          // 这里，逐条记日志会刷爆运行日志。计数未推进，下次 persist 重试。
          record.stepsAppendFailed = true
          appendLog(record, { kind: 'steps-append-failed', message: '步骤日志（.steps.jsonl）追加失败——未落盘的步骤会在下次写入成功时一并补上' })
        }
      } else if (allSteps.length < already) {
        // steps 被截断过（本实现不会发生，但防御）：重写整个 JSONL 以保持一致。
        rewriteSteps(record.id, allSteps)
        record.persistedSteps = allSteps.length
      }
      // args 的落盘投影在序列化边界做：内存记录持有 caller 原值（执行与同进程
      // 继承的活值，见 start），盘上才是预算形态——超预算降级为截断预览串并带
      // argsTruncated 旗标，与 outcome 同族语义（journalOutcome）。跨进程继承
      // 读旗标 fail-loud（见 amend/resume 的 argsForDerivation），不回灌残片。
      const boundedArgs = journalOutcome(record.args)
      const snapshot = {
        ...record,
        args: boundedArgs.outcome,
        ...(boundedArgs.outcomeTruncated ? { argsTruncated: true } : {}),
        activeSteps: undefined,
        journal: undefined,
        // steps 现在住在 JSONL 里，journal 不再携带它——这正是写入量从 O(N²)
        // 降到 O(N) 的原因。读回时由 loadRecord 重新拼上。
        steps: undefined,
        persistedSteps: undefined,
        stepsAppendFailed: undefined,
        journalPersistFailed: undefined,
        log: (record.log || []).slice(-MAX_LOG_ENTRIES),
      }
      // runPath returns null for a non-matching id; records created here
      // always carry a valid wf_ id, so this guard is defensive.
      const journalPath = runPath(record.id)
      try {
        if (journalPath !== null) atomicWriteJson(journalPath, snapshot)
        record.journalPersistFailed = false
      } catch (error) {
        if (record.journalPersistFailed !== true) {
          // 每个失败回合只记一条：持续失败（ENOSPC）时每步 persist 都会重入
          // 这里，逐条记日志会刷爆运行日志。下次 persist 成功时，这条日志会
          // 随 journal 一并落盘；落定（settle）前的最后一次写入失败则让磁盘
          // 上的状态停在 running（读路径按 orphaned 呈现），与崩溃同语义。
          record.journalPersistFailed = true
          appendLog(record, { kind: 'journal-persist-failed', message: '运行记录（journal）落盘失败：' + messageOf(error) + '——未落盘的更新会在下次写入成功时一并补上' })
        }
      }
      // The sidecar rides the SAME queue slot, so a reader can never see a
      // summary describing a different revision than the journal beside it. It
      // carries only what summarize() needs — never the steps, and the result
      // body only bounded (see summarizeBounded).
      const sidecar = summaryPath(record.id)
      if (sidecar !== null) {
        try { atomicWriteJson(sidecar, summarizeBounded(record)) } catch { /* a missing sidecar only costs list() one full read */ }
      }
    })
  }

  /** 重写整个步骤 JSONL（仅在 steps 被截断的防御分支里使用）。
   * @param {string} runId - the run id.
   * @param {any[]} steps - full step entries to rewrite.
   */
  function rewriteSteps(runId, steps) {
    const file = stepsPath(runId)
    if (file === null) return
    try {
      const temp = tempPathFor(file)
      writeFileSync(temp, steps.map((step) => JSON.stringify(step)).join('\n') + (steps.length > 0 ? '\n' : ''), { encoding: 'utf8', mode: 0o600 })
      atomicRename(temp, file)
    } catch { /* best effort, same posture as appendSteps */ }
  }

  /** 单条日志条目的字符预算。500 条的环约束的是「条数」不是「大小」——
   * 无上限的条目让脚本的 log('x'.repeat(1e8)) 在宿主侧钉住内存，并且每一步
   * persist 都把整环重写进 journal。8K 字符远超任何人类可读的进度行；
   * 超限条目带诚实截断标记留在 journal 里。 */
  const MAX_LOG_ENTRY_CHARS = 8_192

  /** record 自由文本字段（error / pendingQuestion.text）的同一族字符预算：
   * 两者都由脚本单向可控（`throw new Error('x'.repeat(1e8))` / `ask('q'.repeat(
   * 4_000_000))`），无帽会让整份字符串进 journal，并随摘要侧车被每次 list()
   * 轮询在宿主线程整读。8K 对齐日志条目；超限带诚实截断标记落盘。 */
  const MAX_RECORD_FIELD_CHARS = 8_192

  /**
   * Cap one script-controlled record field to {@link MAX_RECORD_FIELD_CHARS}.
   * @param {string} text
   */
  const capRecordText = (/** @type {string} */ text) =>
    text.length > MAX_RECORD_FIELD_CHARS ? text.slice(0, MAX_RECORD_FIELD_CHARS) + '…[截断]' : text

  /** @param {Record<string, any>} record - the run record.
   * @param {any} entry - the log entry to append. */
  function appendLog(record, entry) {
    record.log = record.log || []
    const bounded = { ...entry, ts: Date.now() }
    for (const key of Object.keys(bounded)) {
      const value = bounded[key]
      if (typeof value === 'string') {
        if (value.length > MAX_LOG_ENTRY_CHARS) {
          bounded[key] = value.slice(0, MAX_LOG_ENTRY_CHARS) + '…[截断]'
        }
      } else if (value !== null && typeof value === 'object') {
        // report() 的 value 走这里：无界的对象会让单条日志吃掉终值预算同量级
        // 的内存。超限降级为截断 JSON 预览（面板对 value 只做 safeStringify
        // 渲染，字符串形态渲染等价）。
        let text = null
        try { text = JSON.stringify(value) ?? null } catch { text = null }
        if (text !== null && text.length > MAX_LOG_ENTRY_CHARS) {
          bounded[key] = text.slice(0, MAX_LOG_ENTRY_CHARS) + '…[截断]'
        }
      }
    }
    record.log.push(bounded)
    if (record.log.length > MAX_LOG_ENTRIES) record.log = record.log.slice(-MAX_LOG_ENTRIES)
  }

  /** 步骤条目的单字段字符预算：与 log 条目同一取舍。steps 没有 500 条环——
   * prompt/outcome 原样进 JSONL，一个吃进数 MB 输入输出的 agent() 步骤乘以
   * 百步就是数百 MB 磁盘，而 get/amend/resume 每次都把整个文件读回内存。
   * 截断对 fingerprint 是纯投影：它在 engine 侧先于本帽算好并存为独立字段。
   * 但截断对**缓存值**不是纯投影：超帽 outcome 落盘的是截断 JSON 预览（与
   * appendLog 的 report 值同款）——类型与内容都已失真，回放它等于给脚本喂
   * 错值。所以降级条目带 `outcomeTruncated` 旗标落盘，缓存加载把它与
   * null/超时同列（瞬时失败语义），amend/resume 让该步重跑——「多花调用，
   * 不给错结果」。live 返回给脚本的值不经过这里，不受影响。 */
  const MAX_STEP_FIELD_CHARS = 8_192

  /**
   * Cap one step entry's string field (prompt) to {@link MAX_STEP_FIELD_CHARS}.
   * @param {unknown} value
   * @returns {unknown}
   */
  function capStepText(value) {
    if (typeof value === 'string' && value.length > MAX_STEP_FIELD_CHARS) {
      return value.slice(0, MAX_STEP_FIELD_CHARS) + '…[截断]'
    }
    return value
  }

  /** The degradation marker {@link journalOutcome} appends; the loader-side
   * heuristic ({@link outcomeIsDegraded}) also matches it in journals written
   * before the flag existed. */
  const STEP_TRUNCATION_MARKER = '…[截断]'

  /**
   * Cap one step entry's `opts` field to {@link MAX_STEP_FIELD_CHARS}. opts is
   * script-controlled JSON — the single-object `agent({...})` form absorbs
   * every non-prompt key — so it is the third field the per-field budget must
   * cover: prompt and outcome are capped above, but a bare `{ ...e }` spread
   * let opts ride through at up to the bridge budget (4M chars) per step, and
   * `readStepsFile` reads the whole JSONL back into memory on every
   * get/amend/resume. Truncation is display-only: the step fingerprint hashes
   * the whitelisted semantic fields engine-side before this cap, and cache
   * replay consumes the cached OUTCOME, never opts.
   * @param {unknown} value
   * @returns {unknown}
   */
  function capStepOpts(value) {
    if (value === undefined || value === null) return undefined
    let text = null
    try { text = JSON.stringify(value) ?? null } catch { text = null }
    // opts crosses the JSON bridge (always JSON-safe); the placeholder covers
    // only the direct in-process invocation path a test harness may drive.
    if (text === null) return '<unserializable opts>'
    if (text.length <= MAX_STEP_FIELD_CHARS) return value
    return text.slice(0, MAX_STEP_FIELD_CHARS) + STEP_TRUNCATION_MARKER
  }

  /**
   * Journal one step outcome under the per-field budget. Returns the value to
   * persist plus whether the budget actually degraded it: a degraded value is
   * a lossy preview string, and the cache loader must exclude it (same
   * semantics as a failed or timed-out step) instead of replaying it.
   * @param {unknown} value
   * @returns {{ outcome: unknown, outcomeTruncated: boolean }}
   */
  function journalOutcome(value) {
    if (value !== null && typeof value === 'object') {
      let text = null
      try { text = JSON.stringify(value) ?? null } catch { text = null }
      if (text !== null && text.length > MAX_STEP_FIELD_CHARS) {
        return { outcome: text.slice(0, MAX_STEP_FIELD_CHARS) + STEP_TRUNCATION_MARKER, outcomeTruncated: true }
      }
    } else if (typeof value === 'string' && value.length > MAX_STEP_FIELD_CHARS) {
      return { outcome: value.slice(0, MAX_STEP_FIELD_CHARS) + STEP_TRUNCATION_MARKER, outcomeTruncated: true }
    }
    return { outcome: value, outcomeTruncated: false }
  }

  /**
   * Whether a persisted step outcome is (or looks like) a lossy truncation
   * preview. Flagged entries are authoritative; the exact-length + marker
   * shape covers journals written before the flag existed — a genuine report
   * of exactly this shape is implausible, and mistaking one for degraded only
   * costs a re-run, never a wrong value.
   * @param {unknown} value
   * @param {unknown} entry
   * @returns {boolean}
   */
  function outcomeIsDegraded(value, entry) {
    if (entry !== null && typeof entry === 'object' && /** @type {Record<string, unknown>} */ (entry).outcomeTruncated === true) return true
    return typeof value === 'string'
      && value.length === MAX_STEP_FIELD_CHARS + STEP_TRUNCATION_MARKER.length
      && value.endsWith(STEP_TRUNCATION_MARKER)
  }

  // ─── 启动一次运行 ──────────────────────────────────────────────────────────

  /**
   * @param {object} spec
   * @param {string} spec.script       脚本体（TS/JS 源码）
   * @param {Record<string, any>} spec.parent  Agent — 子代理的 parent（cwd/血缘/深度来源）
   * @param {Record<string, any>} [spec.args]       传给脚本的 args
   * @param {string} [spec.provider]   subagent provider
   * @param {Record<string, any>|null} [spec.cacheFrom]  amend 来源：旧 run 的 journal
   *   （{steps:[...]}）；弃用缓存时为 null（血缘由 amendedFrom 补上）。
   * @param {string|null} [spec.cacheNote]  弃用缓存的原因（进新 run 的 journal）；
   *   保留缓存时为 null。
   * @param {string} [spec.amendedFrom] 显式改建来源（cacheFrom 为空时补血缘用）
   * @param {string} [spec.resumedFrom] resume 来源 runId
   * @param {string[]} [spec.ownerClaimIds]  amend/resume 调用方在编译前预写的跨实例
   *   owner claim（源链，见各调用口）；start 接管其撤销（诊断拒绝就地撤，成功则
   *   归入 handle 由 settle 的 finally 撤）
   * @param {string} [spec.label]      显示名
   * @returns {Promise<{ id: string|null, status: string, diagnostics: any[], jobId?: string|null, resumedFrom?: string|null, amendedFrom?: string|null }>}  创建即返回，脚本在后台跑
   */
  async function start(spec) {
    const { script, parent } = spec
    if (!script) throw new Error('workflow start requires a script')
    if (!parent) throw new Error('workflow start requires a parent Agent')

    // 0. 活跃 run 数上限：每个 run 一个 worker 线程（1GiB 是 V8 堆帽不是预占
    // 内存），而全局信号量只收叶子并发、不收 run/线程数——模型侧一次会话可以
    // 无界叠线程。上限与跨 run 信号量同基数（maxConcurrency * 2）；fail-loud
    // 让调用方先收尾既有 run 再开新的，而不是在宿主里静默叠满线程。
    if (active.size >= maxConcurrency * 2) {
      throw new Error(`workflow: too many active runs (${active.size}, cap ${maxConcurrency * 2}) — stop one or wait for one to settle before starting another`)
    }

    // 1. 编译先行：诊断直接拒绝，不创建任何记录。拒绝路径没有 handle、settle
    // 的 finally 无从撤销，调用方预写的 owner claim 在这里就地撤回。
    const { code, diagnostics } = await compileScript(script)
    if (diagnostics.length > 0) {
      for (const claimed of spec.ownerClaimIds ?? []) clearOwnerClaim(claimed)
      return { id: null, status: STATUS.errored, diagnostics }
    }

    // 2. 建记录。
    const runId = `wf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    // `label` and `args` are caller/model-supplied and have no natural bound;
    // both are re-serialized into the journal on EVERY step persist, so an
    // unbounded value turns one create into permanent per-poll write traffic
    // (the same failure class as the already capped error/question fields).
    // `label` is capped here; `args` keeps the caller's LIVE value in memory —
    // it is the execution input (settle 的 runner.run) 与同进程继承的来源——and
    // meets the per-field budget only at persist's serialization boundary
    // (超预算降级为截断预览 + argsTruncated 旗标落盘；见 persist)。
    const label = typeof spec.label === 'string' && spec.label.trim() !== ''
      ? capRecordText(spec.label.trim())
      : 'workflow'
    const record = {
      id: runId,
      label,
      status: STATUS.pending,
      script,
      args: spec.args || {},
      provider: spec.provider || null,
      // Agent.id 即共享的 agent/session id：amend/resume 据此把 parent 重新
      // 解析回原会话（面板重启后不需要再指定血缘）。
      parentSessionId: parent.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      resumedFrom: spec.resumedFrom || null,
      // amend 换绑 parent 弃缓存时 cacheFrom 为空，但改建血缘仍要记在案。
      amendedFrom: spec.amendedFrom || (spec.cacheFrom ? spec.cacheFrom.id : null),
      steps: /** @type {any[]} */ ([]),
      log: /** @type {any[]} */ ([]),
      result: null,
      error: null,
      stopReason: null,
      // Set only while the run is asking the caller a question (answerQuestion).
      pendingQuestion: /** @type {Record<string, any>|null} */ (null),
    }

    // amend / resume 的缓存表：fingerprint → 缓存结果。
    const stepCache = new Map()
    // 本代步数帽按「真实调用数」判：facadeCalls - replayedHits。上代落账的
    // 步骤回放不占新代预算——否则一个 ≥maxRunSteps 的合法长编排续跑时，旧代
    // 的全量命中在回放阶段就把预算吃光，此后所有新步骤拿 null，与帽消息承诺
    // 的「resume 可零成本续跑并进入新一代计数」直接矛盾。抵扣基数必须是**本代
    // 实际命中的次数**而不是继承缓存表的条数：amend 大改脚本后大量旧指纹不再
    // 命中，按表大小抵扣会让本代多跑出继承条数次真实调用才触帽。
    if (spec.cacheFrom && Array.isArray(spec.cacheFrom.steps)) {
      for (const step of spec.cacheFrom.steps) {
        // `outcome: null` 是 agent() 的失败语义（facade 契约），失败步骤不进
        // 缓存——resume/amend 的意义就是重试它们；缓存了 null，同一指纹会
        // 永远回放失败值，瞬时子代理失败再也无法通过续跑重跑。shell 的 after
        // 结果恒为对象、抛错不落 after，但**超时**的结果是个普通对象
        // (`timedOut: true`)——同样按瞬时失败对待：超时缓存住，续跑就会永远
        // 回放那个超时，而不是给命令一次重跑的机会。第三类同理：落盘时被
        // 字段预算降级成截断预览的 outcome（见 journalOutcome），类型与内容
        // 都已失真——回放它不是「多花调用」而是「给错值」，同样重跑。
        const timedOut = step !== null && typeof step === 'object'
          && step.outcome !== null && typeof step.outcome === 'object' && !Array.isArray(step.outcome)
          && /** @type {Record<string, unknown>} */ (step.outcome).timedOut === true
        if (step && step.fingerprint && step.phase === 'after' && step.outcome !== undefined && step.outcome !== null
          && !timedOut && !outcomeIsDegraded(step.outcome, step)) {
          stepCache.set(step.fingerprint, step.outcome)
        }
      }
      appendLog(record, { kind: 'cache-loaded', count: stepCache.size, from: spec.cacheFrom.id })
    }
    if (spec.cacheNote) appendLog(record, { kind: 'cache-skipped', message: spec.cacheNote })

    // 3. 引擎：onStep 挂 journal + cache，onLog 挂日志。
    const controller = new AbortController()
    // ask() 的回答通道：问题挂起时 answer() resolve 它；abort 时全部 reject，
    // 免得停止运行还卡在一个永远没人回答的 Promise 上。
    // 挂起问题按 id 收进 Map——单槽句柄会让并发 ask() 互相覆盖，第一个 ask
    // 的句柄被丢弃后就永远无人可答。answer 按 FIFO 应答最老的问题，摘要
    // （record.pendingQuestion）也总是展示最老的那个。
    /** @type {Map<number, { text: string, at: number, resolve: (value: any) => void, reject: (reason?: any) => void }>} */
    const pendingQuestions = new Map()
    let askSeq = 0
    const rejectAllQuestions = (/** @type {unknown} */ reason) => {
      for (const entry of pendingQuestions.values()) entry.reject(reason)
      pendingQuestions.clear()
      record.pendingQuestion = null
    }
    controller.signal.addEventListener('abort', () => {
      rejectAllQuestions(controller.signal.reason instanceof Error
        ? controller.signal.reason
        : new Error('workflow aborted while asking'))
    }, { once: true })
    /** @type {(text: string) => Promise<any>} */
    const onAsk = (/** @type {string} */ rawText) => {
      if (controller.signal.aborted) return Promise.reject(new Error('workflow aborted while asking'))
      // 入口处统一截断：摘要槽位、排队队列、日志消息三处共享同一份有界文本
      // （排队问题晋升到摘要槽位的路径在这里一并被盖住）。
      const text = capRecordText(rawText)
      const id = ++askSeq
      if (pendingQuestions.size === 0) {
        record.pendingQuestion = { id, text, at: Date.now() }
        appendLog(record, { kind: 'question', message: text })
        persist(record)
      } else {
        // 已有更早的问题在等：这条排进队列，只记日志、不抢占摘要槽位。
        appendLog(record, { kind: 'question', message: `(queued #${id}) ${text}` })
      }
      return new Promise((resolve, reject) => {
        // 注册与上面的检查在同一同步段内完成：abort 监听器要么已经跑过
        // （上面第一行就拒了），要么稍后会从这里把句柄拒掉——不存在两头
        // 都不管的挂起问题。
        pendingQuestions.set(id, { text, at: Date.now(), resolve, reject })
      })
    }
    // 回答最老的挂起问题；没有挂起问题时返回 false（answer 是幂等无害的）。
    // 剩余问题里最老的那个顶上 record.pendingQuestion，面板随即看到下一条。
    /** @param {string} text - the answer text. */
    function answerQuestion(text) {
      const oldest = pendingQuestions.entries().next()
      if (oldest.done) return false
      const entry = oldest.value[1]
      pendingQuestions.delete(oldest.value[0])
      appendLog(record, { kind: 'question-answered', message: String(text) })
      const next = pendingQuestions.entries().next()
      record.pendingQuestion = next.done ? null : { id: next.value[0], text: next.value[1].text, at: next.value[1].at }
      persist(record)
      entry.resolve(String(text))
      return true
    }
        let facadeCalls = 0
        // Cache hits REPLAYED in this generation, which is the only part of the
        // inherited cache that is entitled to a free step. Deducting the whole
        // inherited entry COUNT let an amend that invalidates most fingerprints
        // run far past the cap before it fired.
        let replayedHits = 0
        let stepsCapFired = false
        /** @param {string} runIdLocal */
        const tripStepsCap = (runIdLocal) => {
          if (stepsCapFired) return
          stepsCapFired = true
          appendLog(record, {
    kind: 'steps-cap',
    message: `已达单 run 步数上限 ${maxRunSteps}（每次 facade 调用计一步，含缓存命中；本代 ${replayedHits} 次继承回放不占新代预算）——按失控回收（与 idle-timeout 同一条 stop 路径）；已完成的步骤留在 journal，resume 可零成本续跑并进入新一代计数`,
          })
          void stop(runIdLocal, 'steps cap exceeded')
        }
        const runner = createRunner({
      ctx,
      parent,
      signal: controller.signal,
      semaphore: globalSem,
      provider: spec.provider || undefined,
      onAsk,
      onStep: (e) => {
        // 步数总量帽（maxRunSteps）：按 after 计数（含 cache-hit），但按「本代
        // 真实调用数」（facadeCalls - replayedHits）判帽——本代实际回放的继承
        // 步骤不占新代预算（见上方缓存表注释）。计数器与防重入旗标住在 start
        // 闭包（onStep 每次调用都会进来，帽状态必须跨调用累积）。
        if (e.phase === 'before') {
          const cached = stepCache.get(e.fingerprint)
          if (cached !== undefined) {
            appendLog(record, { kind: 'cache-hit', fingerprint: e.fingerprint })
            // 命中也要作为本 run 自己的一个 after 步骤进 journal：链式
            // amend/resume 只从**上一代** journal 取缓存，不落盘的命中会让
            // 缓存传递性断代（隔代重花已付费的步骤）、stepCount 少计。
            // 旗标跟值走（正常按构造 ≤ 预算不会降级，真降级了也让旗标保住
            // 链式续跑的诚实性）。
            const journaled = journalOutcome(cached)
            record.steps.push({
              kind: e.kind, site: e.site, fingerprint: e.fingerprint,
              prompt: capStepText(e.prompt),
              ...(e.opts !== undefined ? { opts: capStepOpts(e.opts) } : {}),
              phase: 'after', outcome: journaled.outcome,
              ...(journaled.outcomeTruncated ? { outcomeTruncated: true } : {}),
              cached: true,
              ts: Date.now(),
            })
            // 立即落盘，与真实 after 步骤同预算（每次 persist 本就整份重写
            // journal，成本对称）：只留内存的话，命中链中途崩溃会把这些条目
            // 从 JSONL 里丢掉，下一次 resume 从盘上 journal 重付这些步骤——
            // 值不会错，但「缓存零成本」的承诺断了。
            persist(record)
            facadeCalls += 1
            replayedHits += 1
            if (facadeCalls - replayedHits >= maxRunSteps) tripStepsCap(record.id)
            return { cached: true, value: cached }
          }
          record.steps.push({ ...e, prompt: capStepText(e.prompt), ...(e.opts !== undefined ? { opts: capStepOpts(e.opts) } : {}), ts: Date.now() })
          return undefined
        }
        // after：记录结果，落盘。降级时旗标随行——这条步骤在续跑时按瞬时
        // 失败对待（重跑），而不是把截断预览当真值回放。
        const journaled = journalOutcome(e.outcome)
        const entry = { ...e, prompt: capStepText(e.prompt), ...(e.opts !== undefined ? { opts: capStepOpts(e.opts) } : {}), outcome: journaled.outcome, ...(journaled.outcomeTruncated ? { outcomeTruncated: true } : {}), ts: Date.now() }
        record.steps.push(entry)
        appendLog(record, { kind: 'step-done', fingerprint: e.fingerprint, durationMs: e.durationMs })
    persist(record)
    facadeCalls += 1
    if (facadeCalls - replayedHits >= maxRunSteps) tripStepsCap(record.id)
        return undefined
      },
      onLog: (e) => {
        appendLog(record, e)
      },
    })

    record.status = STATUS.running
    // settle 只跑一次：jobs 桥接和 start() 的调用方共用同一个 promise。双重 settle
    // 会让同一份脚本跑两遍、agent 调用翻倍。
    //
    // 顺序是承重的：`settle(runId)` 一进来就 `active.get(runId)`，所以必须先把
    // handle 注册进 active，再启动这个异步 IIFE——否则 settle 看不到句柄、直接
    // 返回，done 立即 resolve 而脚本从未跑过。`done` 属性因此从 null 起步，用
    // typedef 声明成 `Promise<any>|null`，赋值后 TS 才允许在闭包里 `.then()`。
    // owner claim 在创建 handle 时写齐：amend/resume 预写的源链（封编译窗口的
    // 跨实例双跑缺口，见各调用口）+ 本 run 自己的 id（堵另一实例对本 run 的
    // resume/amend）。此后 settle 的 finally 是唯一撤销点（settle 不再写）；
    // 写失败的 id 不进数组，finally 撤的恰好是写成功的那些。
    const ownerClaimIds = [...(spec.ownerClaimIds ?? [])]
    if (writeOwnerClaim(runId)) ownerClaimIds.push(runId)
    /** @type {RunHandle} */
    const handle = { record, controller, runner, code, done: null, settled: false, terminal: false, answerQuestion, watchdog: null, ownerClaimIds }
    active.set(runId, handle)

    // 空闲看门狗（预算与判定见 idleBudgetMs 处的注释）：start 是唯一的 run
    // 创建口（amend/resume 都汇入这里），一处武装即覆盖全部路径。两个时序约束
    // 曾让这道兜底整体失效，都钉在这里：
    //  1. 武装必须先于 handle.done 赋值——那个赋值表达式同步跑进 settle 的
    //     前缀，看门狗若在其后才创建，首次 tick 前就已经错过全部判据；
    //  2. 退役判据是 **terminal**（终态旗标），不是 settled——settle 是 run
    //     的驱动体（IIFE 一进来就同步置 settled 并在 settle 内 await
    //     runner.run），settled 在整个运行期为真，拿它当「已落定」看门狗永远
    //     不动。terminal 在 settle 的 finally 置真并退役定时器。
    /** 已触发过回收（一发即停，见 tick 内注释）。 */
    let watchdogFired = false
    const watchdog = setInterval(() => {
      if (handle.terminal || watchdogFired) return
      if (record.pendingQuestion !== null) return
      const snap = runner.idle()
      if (snap.busy) return
      if (Date.now() - snap.lastActivityAt < idleBudgetMs) return
      // 一发即停：回收已交给 stop（abort → 落定预算 → terminate，worker exit
      // 必然落定）。不置旗标的话，stop 落定窗口内的每个 tick 都会再记一行
      // idle-timeout、再叠一次 stop。
      watchdogFired = true
      appendLog(record, {
        kind: 'idle-timeout',
        message: `连续 ${Math.max(1, Math.round(idleBudgetMs / 60_000))} 分钟没有任何 facade 活动且无在飞叶子/挂起提问——按挂死回收（stop 兜底路径），可从 journal resume 续跑`,
      })
      void stop(runId, 'idle timeout')
    }, watchdogTickMs)
    watchdog.unref?.()
    handle.watchdog = watchdog

    handle.done = (async () => {
      await settle(runId)
      return formatCompletion(record)
    })().catch(() => {})

    // 4. 桥接宿主 jobs：缺服务时降级为纯 promise（不挂死，与插件其余面板一致）。
    // owner 自 dsh 0.1.7 起是 SessionId（宿主按 id 校验当前注册的活跃 Agent），
    // 不再收 Agent 实例——Agent.id 即共享的 agent/session id。
    let jobId = null
    const jobs = ctx.get('jobs')
    if (jobs) {
      try {
        jobId = jobs.start({
          kind: 'workflow',
          label: record.label,
          owner: parent.id,
          run: () => ({
            // 与面板/工具的 stop 同一条路径（abort → 落定预算 → terminate 兜底）。
            // 只 abort 的话，忽略取消信号的脚本永远不落定，handle.done 不 resolve，
            // 这个 job 会恒显 running——预算到点 terminate 把 isolate 一起回收。
            // stop 走 runId 互斥锁，与 stop/amend/resume 天然串行。
            cancel: (/** @type {string} */ reason) => { void stop(runId, reason || 'workflow cancelled') },
            // JobHooks.done 的契约值是宿主 JobOutcome{status, detail?, result?}。
            // 完成文本走 `result`（"a workflow's rendered result"）；写错字段名
            // 宿主 settle 只读 detail/result，文本会被静默丢弃。
            done: (handle.done ?? Promise.resolve()).then(() => ({
              status: record.status === STATUS.completed ? 'completed'
                : record.status === STATUS.stopped ? 'killed'
                : 'failed',
              result: formatCompletion(record),
            })),
          }),
        })
      } catch (error) {
        // jobs 注册失败不阻塞运行本身——但 journal 里要留真实原因：owner 的
        // live Agent 校验失败、spec 校验失败等都会从这里抛，笼统的
        // jobs-unavailable 会把竞态误诊成"服务缺失"。
        appendLog(record, { kind: 'jobs-unavailable', message: messageOf(error) })
      }
    }
    handle.jobId = jobId

    persist(record)
    return {
      id: runId,
      status: record.status,
      diagnostics: [],
      jobId,
      resumedFrom: record.resumedFrom,
      amendedFrom: record.amendedFrom,
    }
  }

  /** @param {string} runId - the run id to settle. */
  async function settle(runId) {
    const handle = active.get(runId)
    if (!handle || handle.settled) return
    handle.settled = true
    const { record, runner, controller, code } = handle
    const startedAt = Date.now()
    // owner claim 不在这里写：跨实例声明已提前到 amend/resume 入口（编译之前，
    // 否则第二个实例能在编译窗口内通过同样的检查、把同一份 journal 各跑一份），
    // 本 run 自己的 id 在创建 handle 时声明——都挂在 handle.ownerClaimIds 上，
    // 下方 finally 统一撤销。崩溃残留的声明仍由下一次 resume/amend 按 pid 死活
    // 抢占；派生链声明的理由见 derivationChain 的注释。
    // 看门狗不在这里退役：本函数的同步前缀在 start 的 handle.done 赋值表达式
    // 里执行，那时看门狗刚武装完——进门清会把它在首个 tick 之前杀掉（挂死
    // 回收死代码）。退役挪到下方 finally（terminal 旗标随之置真）；settle 的
    // await 窗口内若有 tick，落在 tick 的 terminal 判断上不会误回收，stop 的
    // terminate 路径也经由这里收尾。

    try {
      record.status = STATUS.running
      record.updatedAt = Date.now()
      const value = await runner.run(code, record.args)
      if (controller.signal.aborted) {
        record.status = STATUS.stopped
        record.stopReason = 'cancelled'
      } else {
        record.status = STATUS.completed
        record.result = value
        record.stopReason = 'completed'
      }
    } catch (err) {
      if (controller.signal.aborted) {
        record.status = STATUS.stopped
        record.stopReason = 'cancelled'
      } else {
        record.status = STATUS.errored
        record.error = capRecordText(String(err && err.message || err))
        record.stopReason = 'error'
        appendLog(record, { kind: 'run-error', message: record.error })
      }
    } finally {
      // 终态旗标先立（空闲看门狗的退役判据，见 start 的注释）：try/catch 末尾
      // 到这里是同步的，status 离开 running 与 terminal 置真之间没有 await 窗口。
      handle.terminal = true
      record.updatedAt = Date.now()
      record.durationMs = Date.now() - startedAt
      active.delete(runId)
      // 看门狗退役：run 已终态，下一次 tick 本就会在 terminal 判断上返回，
      // 这里只是把定时器立即收掉。
      if (handle.watchdog !== null) {
        clearInterval(handle.watchdog)
        handle.watchdog = null
      }
      // 撤销顺序：终态先落盘、owner claim 后撤。反过来（先撤声明）会在 journal
      // 仍写 running 且无声明的窗口里，让共享 DSH_HOME 的另一实例把本 run 判成
      // orphaned 放行 resume——尾部未落账步骤双跑；终态先落盘则窗口内声明仍在，
      // resume 走声明检查被拒（fail-closed）。persist 吞错不抛（见其注释），
      // 撤销声明不会被写盘失败跳过。
      // A run that settles with a fire-and-forget ask() (the script returned
      // without awaiting it) must not carry the question into its terminal
      // journal: the panel would show "等待回答" for a run that can never
      // receive one. The abort path already cleared it via the listener.
      record.pendingQuestion = null
      await persist(record)
      for (const claimed of handle.ownerClaimIds) clearOwnerClaim(claimed)
    }
  }

  // ─── 控制 ──────────────────────────────────────────────────────────────────

  // 同一 runId 的生命周期操作（stop / amend / resume）过一把进程内互斥锁：
  // 两个并发 amend、或 amend 与 stop/resume 赛跑时，双方都会通过"handle 还在 /
  // journal 已落定"的检查然后各自 start 一份新运行——双跑、子代理花费翻倍。
  // 锁只做串行化；「这个 run 已经被改建/续跑过」由 hasDerivedActiveRun 拒绝。
  /** @type {Map<string, Promise<unknown>>} */
  const runLocks = new Map()
  /**
   * @template T
   * @param {string} runId
   * @param {() => Promise<T> | T} operation
   * @returns {Promise<T>}
   */
  async function withRunLock(runId, operation) {
    const previous = runLocks.get(runId) ?? Promise.resolve()
    const gate = previous.then(() => operation(), () => operation())
    runLocks.set(runId, gate)
    try {
      return await gate
    } finally {
      // 只在自己还是队尾时清表：后续操作已把 Map 指向新的 gate。
      if (runLocks.get(runId) === gate) runLocks.delete(runId)
    }
  }

  /** 是否已有以 runId 为改建/续跑来源的**活跃**运行（防同一 journal 被双开）。
   * @param {string} runId - the source run id.
   * @returns {boolean} */
  function hasDerivedActiveRun(runId) {
    for (const handle of active.values()) {
      const derived = handle.record
      if (derived.amendedFrom === runId || derived.resumedFrom === runId) return true
    }
    return false
  }

  /** 停止运行（amend / 用户取消）。部分输出保留在 journal 里。
   * @param {string} runId - the run id to stop.
   * @param {string} reason - the stop reason. */
  function stop(runId, reason) {
    return withRunLock(runId, () => stopInner(runId, reason))
  }

  /** stop 的实现体；amendInner 在已持有锁的路径上调用，避免自锁。
   * @param {string} runId - the run id to stop.
   * @param {string} reason - the stop reason. */
  async function stopInner(runId, reason) {
    // Every other entry point funnels its id through runPath's allowlist
    // before touching disk; stop used the raw string to build
    // `<runsDir>/<id>.owner` for the foreign-claim probe — `..\..\x` would
    // read outside the runs directory. Same syntax gate here.
    if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) return { stopped: false, reason: 'not running' }
    const handle = active.get(runId)
    if (!handle) {
      // 本进程无句柄不等于没在跑：另一实例的活 claim 下这是真的在执行——
      // 报「not running」会把用户推向 resume/amend（被 claim 拒绝）或照着
      // 「孤儿」标签手删声明（拆掉防双跑）。reason 沿用 claim 拒绝的同一
      // 事实陈述。
      const foreignPid = foreignOwnerPidOf(runId)
      if (foreignPid !== null) {
        return { stopped: false, reason: `run is executing in another dsh process (pid ${foreignPid}) — stop it in its own instance` }
      }
      return { stopped: false, reason: 'not running' }
    }
    handle.controller.abort(reason || 'stopped')
    if (!handle.done) return { stopped: true, reason: reason || 'stopped' }
    // 等运行落定、journal 写完——但只等一个预算。abort 只能打断信号感知的
    // 操作，纯 JS 死循环等不到落定：预算到点就放弃等待（句柄留给 settle 的
    // finally 在脚本自行结束时清理），把「已请求停止」和「已确认落定」分开
    // 上报，调用方不再被卡死脚本无限挂住。
    //
    // 定时器必须在 done 抢先时清掉：不清的话每次 stop/amend 都在事件循环里
    // 留下一个仍被引用的 Timeout（最长 stopSettleTimeoutMs），裸进程里还会把
    // 事件循环多撑满一个预算。竞速赢了就没有理由继续持有它。
    /** @type {ReturnType<typeof setTimeout>|null} */
    let budgetTimer = /** @type {any} */ (null)
    const settled = await Promise.race([
      (handle.done ?? Promise.resolve()).then(() => true),
      // 不 unref：调用方正阻塞在本预算上，裸进程（测试）里 unref 会让定时器
      // 永远不触发；预算到点必须真的醒来。
      new Promise((resolve) => { budgetTimer = setTimeout(() => resolve(false), stopSettleTimeoutMs) }),
    ]).finally(() => { if (budgetTimer !== null) clearTimeout(budgetTimer) })
    // done 只在 settle() 跑完后 resolve；handle.settled 在 settle 进入时就置位，
    // 不能当「已落定」用——用终态 status 兜住竞速窗口（落定即离开 running）。
    if (settled || handle.record.status !== STATUS.running) return { stopped: true, reason: reason || 'stopped' }
    appendLog(handle.record, {
      kind: 'stop-abandoned',
      message: `abort 已送达，但运行在 ${stopSettleTimeoutMs}ms 内未落定（脚本忽略取消信号？）——已终止脚本执行线程并落定记录`,
    })
    // 脚本在 worker 线程里跑：预算到点直接 terminate，把微任务自旋这类不可
    // 抢占的脚本连 isolate 一起回收——run() 以错误落定 → settle 的 catch 把
    // 记录判 stopped 落盘。绝不会再留下"永远在跑"的僵尸句柄。
    handle.runner?.terminate?.()
    /** @type {ReturnType<typeof setTimeout>|null} */
    let reapTimer = /** @type {any} */ (null)
    // terminate 之后的收尾竞速要按真实结果上报：done 赢 = 脚本在 terminate
    // 生效前恰好自行落定，settle 已把 journal 写完——这**不是** abandoned
    // （amend 可以安全继续读盘）；竞速输了才是真放弃。此前无论谁赢都返回
    // abandoned:true，amend 对第一次请求误拒（重试才成功）。
    const reaped = await Promise.race([
      (handle.done ?? Promise.resolve()).then(() => true, () => true),
      new Promise((resolve) => { reapTimer = setTimeout(() => resolve(false), 2_000) }),
    ]).finally(() => { if (reapTimer !== null) clearTimeout(reapTimer) })
    return reaped
      ? { stopped: true, reason: reason || 'stopped' }
      : { stopped: true, reason: reason || 'stopped', abandoned: true }
  }

  /**
   * amend：停旧 run → 以旧 journal 为缓存源起新 run。
   * 已完成且指纹未变的步骤直接命中缓存，不重花 agent 调用。
   * @param {string} runId - the source run id.
   * @param {string} newScript - the replacement script.
   * @param {object} [opts] - amend options.
   * @param {Record<string, any>} [opts.parent] - the parent Agent (callers always pass it).
   * @param {Record<string, any>} [opts.args]
   * @param {string} [opts.provider]
   * @param {string} [opts.label]
   */
  function amend(runId, newScript, opts = {}) {
    return withRunLock(runId, () => amendInner(runId, newScript, opts))
  }

  /** @param {string} runId - the source run id.
   * @param {string} newScript - the replacement script.
   * @param {object} [opts] - amend options.
   * @param {Record<string, any>} [opts.parent] - the parent Agent (callers always pass it).
   * @param {Record<string, any>} [opts.args]
   * @param {string} [opts.provider]
   * @param {string} [opts.label] */
  async function amendInner(runId, newScript, opts = {}) {
    // 先停旧 run 并等它落定（journal 写完），再读盘取完整 journal 作缓存源。
    // 只让一个 tick 的话 abort 传播未完成，会拿到残缺 journal、新旧双跑；
    // 旧 run 在预算内等不到落定（脚本忽略取消信号）时直接拒绝——否则残缺
    // journal + 新旧双跑正是这里要防的事态。
    const handle = active.get(runId)
    // 本进程的内存记录持有 caller 原值 args（盘上是预算投影，见 persist）——
    // 停旧 run 之前捕获，供 argsForDerivation 的继承裁决优先取活值。
    const liveRecord = handle ? handle.record : null
    if (handle) {
      const stopResult = await stopInner(runId, 'amended')
      if (stopResult.abandoned) {
        throw new Error(`workflow run ${runId} did not settle within ${stopSettleTimeoutMs}ms after abort (the script ignores cancellation?) — amend refused to avoid double-running; stop the run and resume from its journal once it ends`)
      }
    }
    // 缓存双开防线：上一个以 runId 为来源的 amend/resume 还在跑时，同一份
    // journal 不允许再开一份（互斥锁挡住的是赛跑，这里挡住的是重放）。
    if (hasDerivedActiveRun(runId)) {
      throw new Error(`workflow run ${runId} already has an active amended/resumed run — stop that run first`)
    }
    const old = loadRecord(runId)
    if (!old) throw new Error(`workflow run not found: ${runId}`)
    // stopInner 对另一实例的 run 是诚实的 no-op（本进程无活句柄），但随后的
    // 改建会把**正在另一实例里执行**的 journal 当缓存源开新 run——跨进程
    // owner claim 活着就拒绝（同 resume）。次序与 resumeInner 一致：先裁决
    // run 是否存在，再裁决他实例占用——记录已不存在而 claim 残留时，"run
    // not found" 才是事实；先查 claim 会把一个不存在的 run 报成"正在别处
    // 执行"，id 拼错和真在跑就在面板上无法区分了。
    // The new run's parent is mandatory (start enforces it too); fail here with
    // a message naming the operation instead of the generic start error. The
    // owner check itself lives INSIDE claimRunExclusive below (check and write
    // must share the lock to be atomic), so the parent-missing error precedes
    // the foreign-owner refusal — a caller bug is named before environmental
    // contention.
    const parent = opts.parent
    if (!parent) throw new Error(`workflow amend requires a parent Agent`)
    const { cacheFrom, cacheNote } = cacheSourceFor(old, opts)
    const runArgs = argsForDerivation(old, opts, liveRecord)
    // owner claim 在这里（编译之前）写，不等 settle：通过检查与真正执行之间
    // 隔着 start 的编译（esbuild 冷启动可达秒级），声明落盘太晚的话第二个实例
    // 能在窗口内通过同样的检查，同一份 journal 被两实例各跑一份。检查与写入
    // 在同一把跨进程锁内完成（TOCTOU 闭合，见 claimRunExclusive）。链式声明
    // 的集合与原先 settle 写的一致（源 + 全部祖先；新 run 自己的 id 由 start
    // 在创建 handle 时补）。start 抛错而未到 handle 创建时无人接管撤销，就地
    // 回滚——clearOwnerClaim 对不存在的 id 幂等，与 settle finally 的重复撤销
    // 无害。
    const ownerClaimIds = claimRunExclusive(runId, derivationChain(old), 'amend')
    try {
      return await start({
        script: newScript,
        parent,
        args: runArgs,
        provider: opts.provider || old.provider,
        label: opts.label || old.label,
        cacheFrom,
        cacheNote,
        ownerClaimIds,
        // 弃缓存时血缘仍要落在新记录上（cacheFrom 为空会让 start 推不出来源）。
        ...(cacheFrom === null ? { amendedFrom: runId } : {}),
      })
    } catch (error) {
      for (const claimed of ownerClaimIds) clearOwnerClaim(claimed)
      throw error
    }
  }

  /**
   * resume：stopped/errored 的 run 用自己的 journal 作缓存源重跑。
   * 与 amend 的区别是脚本不变，只是从断点继续。
   * @param {string} runId - the source run id.
   * @param {object} [opts] - resume options.
   * @param {Record<string, any>} [opts.parent] - the parent Agent (callers always pass it).
   * @param {Record<string, any>} [opts.args]
   * @param {string} [opts.provider]
   * @param {string} [opts.label]
   */
  function resume(runId, opts = {}) {
    return withRunLock(runId, () => resumeInner(runId, opts))
  }

  /** @param {string} runId - the source run id.
   * @param {object} [opts] - resume options.
   * @param {Record<string, any>} [opts.parent] - the parent Agent (callers always pass it).
   * @param {Record<string, any>} [opts.args]
   * @param {string} [opts.provider]
   * @param {string} [opts.label] */
  async function resumeInner(runId, opts = {}) {
    if (hasDerivedActiveRun(runId)) {
      throw new Error(`workflow run ${runId} already has an active amended/resumed run — stop that run first`)
    }
    const old = loadRecord(runId)
    if (!old) throw new Error(`workflow run not found: ${runId}`)
    // 磁盘 running 有两种含义：本进程真在跑（拒绝——先 stop 而不是 resume），
    // 或宿主重启前的残留（get() 已按 orphaned 呈现，resume 正是它的出路，
    // amend 也早已放行）。只以活句柄判"真在跑"，孤儿残留放行，展示与操作
    // 不再互相矛盾。
    if (old.status === STATUS.running && active.has(runId)) {
      throw new Error('cannot resume a running workflow')
    }
    // 进程内检查看不到另一实例的执行（共享 DSH_HOME）：磁盘 running 在别处被
    // 呈现为 orphaned、而 orphaned 正是这里的放行路径——owner claim 活着就
    // 拒绝，防同一逻辑工作流跨实例双跑（见上方 owner claim 块的注释）。检查
    // 在 claimRunExclusive 的锁内进行（与写入原子），parent 校验先于他实例
    // 占用裁决，与 amendInner 的次序理由一致。
    const parent = opts.parent
    if (!parent) throw new Error(`workflow resume requires a parent Agent`)
    const { cacheFrom, cacheNote } = cacheSourceFor(old, opts)
    const runArgs = argsForDerivation(old, opts)
    // owner claim 在这里（编译之前）写，理由与撤销配对同 amendInner 的注释；
    // 链式声明的集合与原先 settle 写的一致（源 + 全部祖先；新 run 自己的 id
    // 由 start 在创建 handle 时补）。
    const ownerClaimIds = claimRunExclusive(runId, derivationChain(old), 'resume')
    try {
      return await start({
        script: old.script,
        parent,
        args: runArgs,
        provider: opts.provider || old.provider,
        label: old.label,
        cacheFrom,
        cacheNote,
        ownerClaimIds,
        resumedFrom: runId,
      })
    } catch (error) {
      for (const claimed of ownerClaimIds) clearOwnerClaim(claimed)
      throw error
    }
  }

  /**
   * amend/resume 的缓存源裁决：换绑到不同 parent 会话时**整体弃用**缓存——
   * 指纹不绑定会话，shell 的隐式 workdir、agent 的工作区血缘都来自 parent，
   * 跨会话复用会把上一个会话语境下的结果当作命中。同 parent（含 restart 后
   * 按 parentSessionId 重新解析回同一会话）照常命中。
   * @param {Record<string, any>} old - the old run record.
   * @param {{ parent?: Record<string, any> }} opts - the amend/resume options (`parent`).
   * @returns {{ cacheFrom: { id: string, steps: any[] } | null, cacheNote: string | null }}
   */
  function cacheSourceFor(old, opts) {
    const nextParent = opts.parent
    if (nextParent && old.parentSessionId && nextParent.id !== old.parentSessionId) {
      return {
        cacheFrom: null,
        cacheNote: `parent session changed (${old.parentSessionId} → ${nextParent.id}) — step cache dropped so no result from the old session's context is served`,
      }
    }
    return { cacheFrom: { id: old.id, steps: old.steps }, cacheNote: null }
  }

  /**
   * amend/resume 传给 start 的执行 args 裁决：显式重传 > 本进程活值 > 盘上旧值。
   * 盘上旧值可能是 journal 单字段预算的降级形态（截断预览字符串 + argsTruncated
   * 旗标，见 persist 的落盘投影）——静默继承残片等于给新一代脚本喂错值（类型
   * 都变了），与 outcomeTruncated 步骤「一律重跑」同一态度：fail-loud，点名
   * 要求显式重传。本进程活值只在 amend 一个仍活跃的 run 时存在（settle 的
   * finally 已把落定 run 挪出 active；resume 本就只受理非活跃 run）。
   * @param {Record<string, any>} old - the old run record (from disk).
   * @param {{ args?: Record<string, any> }} opts - the amend/resume options.
   * @param {Record<string, any>|null} [liveRecord] - this process's in-memory
   *   record, captured before amend stops the old run; null elsewhere.
   * @returns {Record<string, any>}
   */
  function argsForDerivation(old, opts, liveRecord = null) {
    if (opts.args) return opts.args
    if (liveRecord !== null) return liveRecord.args
    if (old.argsTruncated === true) {
      throw new Error(`workflow run ${old.id}: 原 args 超出 journal 单字段预算（${MAX_RECORD_FIELD_CHARS} 字符），盘上只有截断预览、原值未完整落盘——拒绝静默继承残片给脚本喂错值；请显式重传完整 args（amend/resume 的 opts.args）再续跑`)
    }
    return old.args
  }

  // ─── 查询 ──────────────────────────────────────────────────────────────────

  /**
   * 等待一个活跃 run 落定（完成 / 失败 / 停止）。已落定或未知 id 立刻 resolve：
   * 调用方（agent 工具的 wait 选项）只想在 run 真的还在跑时多等一会。
   * @param {string} runId
   * @returns {Promise<void>}
   */
  function join(runId) {
    const handle = active.get(runId)
    return handle && handle.done ? handle.done.then(() => {}, () => {}) : Promise.resolve()
  }

  /**
   * 回答一个挂起的问题（facade.ask）。非活跃 run / 没有挂起问题时返回
   * { answered: false, error }，调用方据此判断是「回答晚了」还是「根本没问」。
   * @param {string} runId
   * @param {string} text
   */
  function answer(runId, text) {
    const handle = active.get(runId)
    if (!handle) return { answered: false, error: 'run is not active (already settled, or not started in this process)' }
    if (!handle.answerQuestion) return { answered: false, error: 'run has no question channel' }
    return handle.answerQuestion(text)
      ? { answered: true }
      : { answered: false, error: 'run is not asking anything right now' }
  }

  function list() {
    // 磁盘全量（重启后 stopped/errored 的 run 仍可列出）+ 内存活跃态覆盖
    // （更新更频繁）。落盘时还是 running 的记录已无活句柄，标记 orphaned。
    //
    // 优先读**摘要侧车**：journal 装着每步的 prompt 与完整 outcome，整读+解析
    // 200 个 ~180KB 的运行要 69 ms（实测），而侧车只有 13 个标量字段。这是宿主
    // 线程上的同步读，面板轮询会反复触发。
    const items = new Map()
    /** @type {string[]} */
    let files = []
    try { files = readdirSync(dir) } catch { /* 目录不可读时至少返回活跃态 */ }
    for (const file of files) {
      if (!file.endsWith('.json') || file.endsWith(SUMMARY_SUFFIX)) continue
      const runId = file.slice(0, -'.json'.length)
      // 与 get()/runPath 的白名单同一把尺子：一条手放进 runs/ 的杂散 foo.json
      // 不再「list 列得出、get 永远 404」——列出的 id 集必须与可打开的 id 集
      // 一致（这正是 journal 隔离策略要收敛的那类不一致）。
      if (!RUN_ID_PATTERN.test(runId)) continue
      // 1. the sidecar, when this run has one (everything written by this build).
      const sidecar = summaryPath(runId)
      const summarized = sidecar === null ? null : readJsonIfExists(sidecar)
      if (summarized !== null && typeof summarized.id === 'string') {
        // The sidecar alone must not resurrect a run whose JOURNAL is gone:
        // get/amend/resume open the journal, so a row listed here without one
        // is a permanent 404 behind a listing — the inconsistency the journal
        // quarantine exists to close. One existsSync per row per poll (cheap)
        // converges the state: the first get() of a corrupt journal renames it
        // to .corrupt, and the NEXT list drops the row. Re-parsing every
        // journal here to catch corruption one poll earlier would defeat the
        // sidecar optimization this listing exists for.
        if (!existsSync(joinPath(dir, file))) continue
        if (summarized.status === STATUS.running) {
          // 另一活实例的 owner claim 先于孤儿仲裁：它就是真的在跑（不是宿主
          // 重启残留），保持 running 呈现、不进真孤儿备忘、不整读 journal——
          // 把它标成 orphaned 会给「手删活声明」提供（错误的）面板佐证，恰是
          // assertNoForeignOwner 拒绝信息要防的双跑缺口。claim 是一行小读，
          // 与本路径既有的 existsSync 同价；声明缺失/撕裂/死 pid 回落下方
          // 既有仲裁。
          if (foreignOwnerPidOf(runId) !== null) {
            items.set(summarized.id, summarized)
            continue
          }
          // 谎报的 running 需要一次仲裁：settle 的最后一步是 journal 后写侧车，
          // 侧车写失败会把一个已终态的运行永久钉在 orphaned 上（终态运行不再
          // persist，无从自愈）。以 journal 为准读一次——这是罕见的失败形状，
          // 正常轮询不会为任何行付这次整读——journal 是终态就把真相写回侧车
          //（读路径写盘的第二个例外，与 journal 隔离同款：读者修正的是自己
          // 刚刚证伪的行）。真孤儿（journal 确在 running）记入备忘集：每进程
          // 只裁一次，此后直接按 orphaned 呈现，侧车优化的稳态成本不变。
          if (!arbitratedRunning.has(runId)) {
            const rec = readJournalQuarantined(joinPath(dir, file))
            if (rec !== null && typeof rec.id === 'string' && rec.status !== STATUS.running) {
              // summarize 的 stepCount 从 steps 数——journal 不带 steps（住在
              // JSONL），与 fallback 分支同款重组后再摘要。
              if (!Array.isArray(rec.steps)) {
                const counted = readStepsFile(runId)
                rec.steps = counted === null ? [] : counted
              }
              const healed = summarizeBounded(rec)
              // sidecar 在本分支已证非空（summarized 就是它读出来的）。
              if (sidecar !== null) {
                try { atomicWriteJson(sidecar, healed) } catch { /* next poll re-derives the same truth */ }
              }
              items.set(healed.id, healed)
              continue
            }
            // 真孤儿备忘的 FIFO 上界（每进程备忘，不落盘；Set 按插入序逐出、
            // 命中不刷新——是 FIFO 不是 LRU）：超界逐出最旧的 id——代价只是
            // 那个孤儿下次轮询再付一次整读，方向是安全的。
            while (arbitratedRunning.size >= 200) {
              const oldest = arbitratedRunning.keys().next()
              if (oldest.done === true) break
              arbitratedRunning.delete(oldest.value)
            }
            arbitratedRunning.add(runId)
          }
          summarized.status = 'orphaned'
        }
        items.set(summarized.id, summarized)
        continue
      }
      // 2. FALLBACK: a run from an older build has no sidecar. Read it whole, and
      //    do NOT write a sidecar here — list() is a read path (the panel and
      //    /workflow runs call it), and a reader must not mutate the store. The
      //    cost is one full read per legacy run per list() call, which the next
      //    persist() of that run would end; stopped runs never persist again, so
      //    accept it rather than turning a read into a write. (Quarantining a
      //    CORRUPT journal is the one deliberate exception to "no mutation" —
      //    see readJournalQuarantined: leaving the bad file in place would keep
      //    listing a run that get/amend/resume can never open.)
      const rec = readJournalQuarantined(joinPath(dir, file))
      if (!rec || typeof rec.id !== 'string') continue
      // 与侧车路径同一款 claim 仲裁（该分支无备忘集，逐行小读即可）。
      if (rec.status === STATUS.running && foreignOwnerPidOf(runId) === null) rec.status = 'orphaned'
      // `summarize()` counts steps, and steps now live in the JSONL rather than
      // in the journal — so a journal read on its own would report stepCount 0.
      // (The parity test caught exactly this: the sidecar path said 2, the
      // fallback said 0.) Only the count is needed here, not the entries.
      if (!Array.isArray(rec.steps)) {
        const counted = readStepsFile(runId)
        rec.steps = counted === null ? [] : counted
      }
      items.set(rec.id, summarizeBounded(rec))
    }
    for (const [id, handle] of active) items.set(id, summarizeBounded(handle.record))
    return [...items.values()]
  }

/** @param {string} runId - the run id. */
function get(runId) {
  const handle = active.get(runId)
  if (handle) {
    const r = summarize(handle.record)
    boundDetailResult(r)
    // 活跃态补 script：面板对运行中的 run 点「改建」要回填脚本编辑器
    // （summarize 保持精简，list() 不该拖整个脚本体）。
    r.script = handle.record.script
    r.log = handle.record.log || []
    return r
  }
  const onDisk = loadRecord(runId)
  if (onDisk) {
    if (onDisk.status === STATUS.running && foreignOwnerPidOf(runId) === null) {
      // 进程重启后 running 记录已经没有活句柄了。另一实例的活 claim 除外——
      // 它在真的跑，按 running 呈现（与 list() 同一款仲裁），否则详情页的
      // 「孤儿」标签会为手删活声明背书。
      onDisk.status = 'orphaned'
    }
    // 与活跃路径同形（summarize + script/log）。磁盘路径此前返回 journal 重组
    // 的完整 steps——落定的多步运行会把每步 prompt 与 outcome 整包塞进一次
    // RPC/工具载荷（500 步 × 8KB 即数 MB）；详情视图（面板、workflow_admin
    // get 的文档口径「script / result / log」）从不逐条渲染 steps，步数由
    // stepCount 承担（summarize 按 after 计数），journal 本身仍留全量。
    const r = summarize(onDisk)
    boundDetailResult(r)
    // 活跃态补 script：面板对运行中的 run 点「改建」要回填脚本编辑器
    // （summarize 保持精简，list() 不该拖整个脚本体）。
    r.script = onDisk.script
    r.log = onDisk.log || []
    return r
  }
  return null
}

/** Detail-view (get()) budget for the `result` body, in characters. */
const GET_RESULT_CAP_CHARS = 512_000

/**
 * Bound the detail view's `result`. 1.27.4 pinned get() to "the FULL body" —
 * the fix there was about legitimate detail renders being folded by the LIST
 * side's 240-char cap, and a 50K result (its regression case) is exactly the
 * shape that must keep passing. The engine's 4M terminal budget means a
 * pathological aggregate can still fill a whole RPC payload, and no detail
 * view needs 4M chars rendered: 512K keeps every realistic detail whole (the
 * journal keeps the full body either way), and an over-cap body is folded with
 * an honest `resultTruncated` marker.
 * @param {Record<string, any>} payload - the get() payload, mutated in place.
 */
function boundDetailResult(payload) {
  const result = payload.result
  if (result === null || result === undefined) return
  if (typeof result === 'string') {
    if (result.length > GET_RESULT_CAP_CHARS) {
      payload.result = result.slice(0, GET_RESULT_CAP_CHARS) + '…[截断]'
      payload.resultTruncated = true
    }
    return
  }
  if (typeof result === 'object') {
    let text = null
    try { text = JSON.stringify(result) ?? null } catch { text = null }
    if (text !== null && text.length > GET_RESULT_CAP_CHARS) {
      payload.result = text.slice(0, GET_RESULT_CAP_CHARS) + '…[截断]'
      payload.resultTruncated = true
    }
  }
}

  /**
   * 卸载/停用本模块时把所有活跃 run 一并拆掉：先 abort（协作脚本走正常落定
   * 路径、journal 照常落盘），再 terminate 执行线程（忽略取消信号的脚本不能
   * 在模块生命周期之外继续烧子代理调用——registry 已随模块卸载，之后的
   * stop() 再也够不到这些句柄，不停就是僵尸直到进程重启）。
   */
  function disposeAll() {
    for (const handle of active.values()) {
      try { handle.controller.abort('plugin-admin: workflow module unloaded') } catch { /* already aborted */ }
      try { handle.runner?.terminate?.() } catch { /* already gone */ }
    }
  }

  return { start, stop, amend, resume, join, answer, list, get, disposeAll, STATUS }
}

/** @param {Record<string, any>} record - a run record (disk or live).
   * @returns {{
   *   id: any, label: any, status: any, createdAt: any, updatedAt: any,
   *   durationMs: any, stepCount: number, resumedFrom: any, amendedFrom: any,
   *   parentSessionId: any, result: any, error: any, stopReason: any,
   *   pendingQuestion: any, script?: any, log?: any[],
   * }} */
function summarize(record) {
  return {
    id: record.id,
    label: record.label,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    durationMs: record.durationMs || null,
    // 每个真实步骤在 journal 里占 before+after 两条；口径与 formatCompletion
    // 一致，按 after 计数——否则面板显示的步数是实际的 2 倍。
    stepCount: (/** @type {any[]} */ (record.steps || [])).filter((/** @type {any} */ s) => s.phase === 'after').length,
    resumedFrom: record.resumedFrom || null,
    amendedFrom: record.amendedFrom || null,
    parentSessionId: record.parentSessionId || null,
    result: record.result !== undefined ? record.result : null,
    error: record.error || null,
    stopReason: record.stopReason || null,
    pendingQuestion: record.pendingQuestion || null,
  }
}

/** Cap for the result body on LIST/sidecar surfaces. The detail view (get())
 * keeps the full body; the sidecar comment promises "never the result bodies"
 * because a big result would ride every list() read on the host thread. */
const LIST_RESULT_CAP_CHARS = 240

/**
 * summarize() bounded for list()/sidecar consumption: identical shape, with a
 * huge `result` truncated so a big run body cannot dominate every listing.
 * Both list() sources (sidecar and full journal) go through the same bound,
 * which keeps their outputs comparable. Objects used to ride through
 * untouched — a script returning an aggregate object pushed its full size
 * into the sidecar AND every list() payload, up to the engine's 4M-char
 * terminal budget. They now meet the same cap: small objects stay intact,
 * oversized ones degrade to a truncated JSON preview; get() serves the body
 * whole up to its own far larger detail budget (see boundDetailResult).
 * @param {Record<string, any>} record - a run record.
 */
function summarizeBounded(record) {
  const summary = summarize(record)
  const result = summary.result
  if (result !== null && typeof result === 'object') {
    let text = null
    try { text = JSON.stringify(result) ?? null } catch { text = null }
    if (text === null || text.length > LIST_RESULT_CAP_CHARS) {
      // An unserializable object stringifies to '[object Object]' — honest
      // enough for a preview slot; get() still serves the real body.
      summary.result = (text ?? String(result)).slice(0, LIST_RESULT_CAP_CHARS) + '…[截断]'
    }
  } else if (typeof result === 'string' && result.length > LIST_RESULT_CAP_CHARS) {
    summary.result = result.slice(0, LIST_RESULT_CAP_CHARS) + '…[截断]'
  }
  return summary
}

/** @param {Record<string, any>} record - a run record. */
function formatCompletion(record) {
  const steps = (/** @type {any[]} */ (record.steps || [])).filter((s) => s.phase === 'after').length
  if (record.status === STATUS.completed) {
    return `workflow "${record.label}" completed in ${steps} steps`
  }
  return `workflow "${record.label}" ${record.status}${record.error ? `: ${record.error}` : ''}`
}
