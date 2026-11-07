/**
 * Host-level cron task scheduler. Standard 5-field cron expressions, evaluated
 * in the dsh process's local time zone, firing while the process is alive.
 * Actions reuse the webhook pipeline (steer a live session, or return a
 * SessionRequest for @deepseek-ai/dsh-webhook to create one).
 *
 * Deliberately NOT built on dsh-schedule — but the reason is narrower than this
 * comment used to claim, and it keeps narrowing: v1.30 corrected the old
 * "session-scoped" text, and v1.38 narrows what is left.
 *
 * The old text said "that package is session-scoped (reminders live and die
 * with one agent, minimum 300s, every-only)". That stopped being true of the
 * package long ago: `schedule/catalog` reads "all active and inactive Host
 * reminders", the store is `storageDomain`-backed, and `ui-schedule` ships a
 * host-level task page with a cron editor. The next claim to fall is "create()
 * requires a session": `create(request, actorSessionId?, signal?)` treats the
 * actor session as optional and resolves `request.target ??
 * { kind: 'new_once' }` (packages/schedule/schedule/src/index.ts:377-389)
 * against a ScheduleTarget union that covers session/new_once/new
 * (schedule/src/types.ts:356-377; resolveTarget at index.ts:626-641) — so a
 * session-LESS task has had an official path since 0.2.2, which this plugin's
 * scripts/integration-check.mjs (「schedule create() session semantics」probe)
 * already asserts. The REAL remaining differences are narrower operational
 * facts, and they still hold:
 *
 *   - **firing is per-task in-process**: each task is one timer living in
 *     THIS dsh process (the official scheduler is a durable Host service).
 *   - **no backfill**: occurrences due while the process is down are skipped
 *     (below), unlike the official store's persisted recovery.
 *   - **cron grammar subset**: official takes at/after/every/daily/weekly/cron;
 *     this panel accepts only the standard 5-field cron form.
 *
 * Consequence for the panel (see src/client/native-coverage.js): the official
 * task page DOES cover the session-bound common case, so our cron tab yields to
 * it (scope 'tabs'), while Webhook and 工作流 — which have no official page at
 * all — stay. What remains this panel's job is the narrowed differences above:
 * per-task process-local firing (one timer per task, no dark-time backfill)
 * over the cron-grammar subset.
 *
 * Missed fires are NOT backfilled: the process may have been down, the target
 * session may be gone, and the semantics of "run it 40 times now" are worse
 * than "run it next time". On boot every task re-arms to its next future
 * occurrence and the panel shows how long the process was dark.
 *
 * Known boundary (accepted): firing is per-process — two dsh instances sharing
 * one $DSH_HOME each run their own scheduler and every due task fires once per
 * instance (the webhook path's on-disk delivery dedup does not extend here).
 * Single-instance per home is the supported shape for cron.
 *
 * Storage:
 *   <dshHome>/cron-tasks.json — { version:1, tasks:[] }
 *   History ring: in-memory only (50 entries), lost on restart.
 *
 * Zero dsh imports on purpose: everything rides the live Cordis Context.
 *
 * @module dsh-plugin-admin/cron-admin
 */

import { existsSync, readFileSync, renameSync, watch } from 'node:fs'
import { readStore, assertStoreReadable, isStoreVersionRefusal } from './store-version.js'
import { dirname, join } from 'node:path'
import { canonicalWatchPath, dshHome, messageOf, withFileLock, writeJsonAtomic } from './patch-utils.js'
import { createHistoryRing, nowISO } from './webhook-triggers.js'
import { executeSteer, runRule, validateRuleEntry, WEBHOOK_RULE_ID } from './webhook-triggers.js'
import { invocationsFor } from './rpc-manifest.js'
import { auditService } from './audit-log.js'

/** Storage file shape version. */
const STORAGE_VERSION = 1
/** History ring capacity (same as webhook-triggers). */
const HISTORY_CAP = 50
/** fs.watch debounce window (same as webhook-triggers). */
const WATCH_DEBOUNCE_MS = 300
/** Largest delay Node timers represent without clamping. */
const MAX_TIMER_DELAY_MS = 2147483647
/** Upper bound on nextOccurrence's search (5 fields × leap cycles). */
const NEXT_OCCURRENCE_LIMIT = 366 * 8
/** Clock slack for the due-check: timers can wake a hair early under NTP
 * adjustments, and cron granularity is one minute — a wake within this
 * distance of the target is still the scheduled fire. */
const FIRE_SLACK_MS = 5_000

export const CRON_NAMESPACE = 'cronAdmin'
export const CRON_DISPATCH_KIND = 'dsh-plugin-admin-cron'

/* ========================================================================== */
/*                              Cron Parsing                                  */
/* ========================================================================== */

/** Field ranges: minute, hour, day-of-month, month, day-of-week. */
const FIELD_RANGES = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
]

const MONTH_ALIASES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const DOW_ALIASES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

/**
 * Parse one cron field into a value set.
 * @param {string} part - raw field text.
 * @param {{min:number,max:number}} range - inclusive bounds.
 * @param {Record<string, number>} aliases - name → value (lowercased input).
 * @returns {Set<number>}
 */
function parseField(part, range, aliases) {
  const values = new Set()
  for (const rawItem of part.split(',')) {
    const item = rawItem.trim().toLowerCase()
    if (item === '') throw new Error('cron 字段含空段')
    const slash = item.split('/')
    if (slash.length > 2) throw new Error(`cron 字段 "${item}" 步长格式非法`)
    const base = slash[0]
    // 只收十进制整数字面量：`Number('0x10')`/`Number('1e1')`/`Number('+5')`
    // 会把非 cron 形状静默折成数（域内值如 dow `0x1` 就成立了）。
    if (slash.length === 2 && !/^\d+$/.test(slash[1])) throw new Error(`cron 字段 "${item}" 步长必须为十进制正整数`)
    const step = slash.length === 2 ? Number(slash[1]) : 1
    if (!Number.isSafeInteger(step) || step <= 0) throw new Error(`cron 字段 "${item}" 步长必须为正整数`)

    /** Resolve one name or literal to its numeric value. */
    const resolve = (/** @type {string} */ token) => {
      const alias = aliases[token]
      if (alias !== undefined) return alias
      if (!/^\d+$/.test(token)) throw new Error(`cron 值 "${token}" 不是十进制整数`)
      const num = Number(token)
      if (!Number.isSafeInteger(num)) throw new Error(`cron 值 "${token}" 不是整数`)
      return num
    }

    if (base === '*') {
      for (let value = range.min; value <= range.max; value += step) values.add(value)
      continue
    }
    let low
    let high
    const dash = base.split('-')
    if (dash.length === 1) {
      low = resolve(dash[0])
      // A bare value with a step ("5/2") means "from 5 to the field max".
      high = slash.length === 2 ? range.max : low
    } else if (dash.length === 2) {
      if (dash[0] === '') throw new Error(`cron 范围 "${base}" 缺少起点`)
      if (dash[1] === '') throw new Error(`cron 范围 "${base}" 缺少终点`)
      low = resolve(dash[0])
      high = resolve(dash[1])
    } else {
      throw new Error(`cron 范围 "${base}" 格式非法`)
    }
    if (low > high) throw new Error(`cron 范围 "${base}" 起点大于终点`)
    if (low < range.min || high > range.max) throw new Error(`cron 值 "${base}" 超出字段范围 ${range.min}-${range.max}`)
    for (let value = low; value <= high; value += step) values.add(value)
  }
  if (values.size === 0) throw new Error('cron 字段未匹配任何值')
  return values
}

/**
 * Parse a standard 5-field cron expression. Day-of-week 0 and 7 both mean
 * Sunday; names (SUN-SAT, JAN-DEC) are accepted case-insensitively.
 * @param {string} expr
 * @returns {{minute:Set<number>,hour:Set<number>,dom:Set<number>,month:Set<number>,dow:Set<number>}}
 */
export function parseCron(expr) {
  if (typeof expr !== 'string') throw new Error('cron 表达式必须为字符串')
  const text = expr.trim().replace(/\s+/g, ' ')
  if (text === '') throw new Error('cron 表达式不能为空')
  const parts = text.split(' ')
  if (parts.length !== 5) throw new Error(`cron 表达式必须是 5 个字段（minute hour day month weekday），当前 ${parts.length} 个`)
  const [minute, hour, dom, month, dow] = parts.map((part, index) => parseField(part, FIELD_RANGES[index], index === 3 ? MONTH_ALIASES : index === 4 ? DOW_ALIASES : {}))
  if (dow.has(7)) {
    dow.delete(7)
    dow.add(0)
  }
  return { minute, hour, dom, month, dow }
}

/**
 * Compute the next time at or strictly after a moment that the cron fields
 * match, in the process's local time zone.
 *
 * Standard POSIX semantics for the day fields: when day-of-month and
 * day-of-week are BOTH restricted, a date matches when EITHER matches; when
 * only one is restricted, that one must match.
 *
 * The walk advances the LOCAL WALL CLOCK minute by minute — the property the
 * DST fall-back guarantee rests on (repeated wall-clock minutes fire once).
 * Verifying that property needs a zone that actually has a fall-back
 * transition, which the process's own zone may lack (Windows Node ignores TZ
 * and a fixed-offset zone has no transitions), so the Date the walk runs on is
 * injectable: tests pass a factory whose objects expose the same local-field
 * API over a synthetic zone. The scheduler's own call sites never pass it.
 * @param {Record<string, any>} fields - parsed cron fields.
 * @param {number} fromMs - epoch milliseconds of the reference moment.
 * @param {(ms: number) => Date} [open] - wall-clock factory for the walk;
 *   defaults to the process zone's real `Date`. An injected object must
 *   reproduce the V8 normalization the loop relies on: a set landing on a
 *   nonexistent wall time resolves forward past the gap, and an ambiguous wall
 *   time resolves to the instant before the transition.
 * @returns {number|null} epoch milliseconds, or null when no occurrence exists
 *   within the search horizon (e.g. "0 0 31 2 *" never matches).
 */
export function nextOccurrence(fields, fromMs, open = (/** @type {number} */ ms) => new Date(ms)) {
  const t = open(fromMs)
  t.setMilliseconds(0)
  t.setSeconds(0)
  // Start searching from the next minute boundary.
  t.setMinutes(t.getMinutes() + 1)

  // "Restricted" means the field does NOT cover its whole domain. dom's full
  // domain is 1..31 (31 values); dow's is 0..6 (7 values — 7 is normalized to
  // 0 at parse time, so a wildcard writes 8 raw values that collapse to 7).
  const domRestricted = fields.dom.size !== 31
  const dowRestricted = fields.dow.size !== 7

  for (let i = 0; i < NEXT_OCCURRENCE_LIMIT; i++) {
    if (!fields.month.has(t.getMonth() + 1)) {
      t.setDate(1)
      t.setHours(0, 0, 0, 0)
      t.setMonth(t.getMonth() + 1)
      continue
    }
    const domOk = fields.dom.has(t.getDate())
    const dowOk = fields.dow.has(t.getDay())
    const dayOk = domRestricted && dowRestricted ? domOk || dowOk : domOk && dowOk
    if (!dayOk) {
      t.setHours(0, 0, 0, 0)
      t.setDate(t.getDate() + 1)
      continue
    }
    if (!fields.hour.has(t.getHours())) {
      t.setMinutes(0, 0, 0)
      t.setHours(t.getHours() + 1)
      continue
    }
    if (!fields.minute.has(t.getMinutes())) {
      t.setSeconds(0, 0)
      t.setMinutes(t.getMinutes() + 1)
      continue
    }
    return t.getTime()
  }
  return null
}

/* ========================================================================== */
/*                              Task Validation                               */
/* ========================================================================== */

/**
 * Whether a woken timer may execute its task now. An absent `scheduledAt`
 * (the panel's 「立即触发」 path) always executes; a scheduled wake that
 * lands before `scheduledAt - FIRE_SLACK_MS` is a Node timer-cap clamp —
 * setTimeout cannot sleep past ~24.8 days, so a sparse schedule (monthly,
 * yearly) fires its timer EARLY, and executing then would mis-fire AND
 * double-fire (the re-arm below would still fire at the true time). A
 * premature wake only re-arms: the next computation is either within the
 * cap or clamps again — never executes.
 * @param {number|undefined} scheduledAt - epoch ms the timer was armed for.
 * @param {number} [nowMs] - the wake moment (defaults to Date.now()).
 * @returns {boolean}
 */
export function isDueForFire(scheduledAt, nowMs) {
  if (typeof scheduledAt !== 'number') return true
  const now = typeof nowMs === 'number' ? nowMs : Date.now()
  return now >= scheduledAt - FIRE_SLACK_MS
}

/**
 * Validate a cron task entry for save. Reuses the webhook rule validator for
 * the action/prompt parts so both panels enforce identical shapes.
 *
 * Task fields: id, enabled, cron, action (steer/create), promptTemplate.
 * @param {Record<string, any>} entry - raw client input.
 * @param {string[]} existingIds - ids of other persisted tasks.
 * @param {{ registry?: Record<string, any> }} [trust] - trust sources for a
 * create-mode action's `workspacePath`; see `validateRuleEntry`.
 * @returns {Record<string, any>} normalized task.
 */
export function validateTaskEntry(entry, existingIds, trust = {}) {
  if (!entry || typeof entry !== 'object') throw new Error('cron-admin: 任务条目必须为对象')
  const id = (typeof entry.id === 'string' ? entry.id : '').trim()
  if (!WEBHOOK_RULE_ID.test(id)) throw new Error(`cron-admin: 任务 id "${id}" 无效，需匹配 /[a-z][a-z0-9_-]{0,63}/`)
  if (existingIds.includes(id)) throw new Error(`cron-admin: 任务 id "${id}" 已被其他任务占用`)

  const enabled = entry.enabled !== false
  const cron = typeof entry.cron === 'string' ? entry.cron.trim() : ''
  if (cron === '') throw new Error('cron-admin: cron 表达式为必填项')
  // 与 promptTemplate 的 32000 帽同一思路：合法表达式只有 5-7 个字段，上界
  // 挡住逗号炸弹——多 MB 的表达式会让每次 arm/rearm/触发都在事件循环上做
  // MB 级解析，而它永远不可能通过下面的 parseCron 校验。
  if (cron.length > 1024) throw new Error('cron-admin: cron 表达式长度不能超过 1024')
  let fields
  try {
    fields = parseCron(cron)
  } catch (error) {
    throw new Error(`cron-admin: cron 表达式无效 — ${error instanceof Error ? error.message : messageOf(error)}`)
  }
  if (nextOccurrence(fields, Date.now()) === null) {
    throw new Error('cron-admin: cron 表达式在可搜索范围内没有可行触发时刻（如 2 月 31 日）')
  }

  // validateRuleEntry enforces action + promptTemplate; we borrow its result
  // and drop the webhook-only fields (secret/event) from what we persist.
  // The workspace registry rides along so a create-mode action is gated on the
  // same trusted roots the webhook path uses — cron tasks are equally durable
  // and equally caller-supplied.
  const validated = validateRuleEntry({
    id,
    enabled,
    action: entry.action,
    promptTemplate: entry.promptTemplate,
    // Pass a placeholder secret: webhook validation allows '' (unset), and
    // we never persist or use it for cron.
    secret: '',
    event: '',
  }, existingIds, { registry: trust.registry })

  return {
    id: validated.id,
    enabled: validated.enabled,
    cron,
    action: validated.action,
    promptTemplate: validated.promptTemplate,
  }
}

/* ========================================================================== */
/*                              Storage Helpers                               */
/* ========================================================================== */

/**
 * Safe JSON parse for the tasks file.
 * @param {string} path
 * @returns {{version:number, tasks:any[]}|null}
 */
function readTasksFile(path) {
  if (!existsSync(path)) return null
  let raw = null
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // 存在但解析失败：先改名留证再按空表继续。任务是权威数据，下一次
    // mutateTasksStore 的原子覆写会抹掉损坏现场——坏块与手改就再也区分
    // 不出来（与 usage-ledger 的 `.corrupt` 同一策略）。改名失败（权限/
    // 平台）不阻断读取。
    try { renameSync(path, path + '.corrupt') } catch { /* keep reading empty */ }
    return null
  }
  // Phase F2, deliberately OUTSIDE the parse guard: a newer file must fail
  // loudly, and swallowing the refusal as "no tasks" would let the next save
  // overwrite a file this build cannot read.
  const classified = readStore(raw, { current: STORAGE_VERSION, label: '定时任务 (cron-tasks.json)' })
  assertStoreReadable(classified, '定时任务 (cron-tasks.json)')
  if (classified.data === undefined || !Array.isArray(classified.data.tasks)) return null
  return classified.data
}

/**
 * Atomically write the tasks file (temp + rename, same recipe as webhook).
 * The temp name is unique per write (see tempPathFor): a fixed sibling name
 * let a second dsh instance on this profile steal the payload this write was
 * about to rename into place.
 * @param {string} path
 * @param {{version:number, tasks:any[]}} data
 */
function writeTasksFile(path, data) {
  writeJsonAtomic(path, data)
}

/** Whether this process already reported a schema-broken task row (see
 * {@link reportMalformedTask}). @type {boolean} */
let malformedTaskReported = false

/**
 * Report the first schema-invalid task row this process loads, ONCE (the same
 * once-shape as the version-refusal warn in loadTasksSafe). Legal JSON with a
 * schema-broken row used to vanish from mirror/panel/scheduler with no trace —
 * only fully corrupt JSON left evidence (the `.corrupt` rename). The data
 * behavior is unchanged (the row is still dropped); this adds observability.
 * @param {Record<string, any>|null|undefined} logger - the host logger (ctx.logger).
 * @param {any} raw - the rejected entry, for naming its id.
 * @param {string} reason - why the entry was rejected.
 */
function reportMalformedTask(logger, raw, reason) {
  if (malformedTaskReported || !logger || typeof logger.warn !== 'function') return
  malformedTaskReported = true
  const id = raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.id.trim() !== ''
    ? raw.id.trim()
    : '(无 id)'
  logger.warn(`plugin-admin: cron-tasks.json 条目 schema 损坏，已从镜像/调度器丢弃（id: ${id} — ${reason}）；本进程内同类告警只记一次`)
}

/**
 * Normalize one stored task; returns null for entries that no longer parse.
 * @param {any} raw
 * @param {Record<string, any>|null} [logger] - the host logger; the first
 *   schema-invalid row this process sees is reported through it (see
 *   {@link reportMalformedTask}).
 * @returns {Record<string, any>|null}
 */
function normalizeTask(raw, logger) {
  if (!raw || typeof raw !== 'object') { reportMalformedTask(logger, raw, '条目不是对象'); return null }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!WEBHOOK_RULE_ID.test(id)) { reportMalformedTask(logger, raw, 'id 不匹配规则语法'); return null }
  const cron = typeof raw.cron === 'string' ? raw.cron.trim() : ''
  if (cron === '') { reportMalformedTask(logger, raw, 'cron 表达式缺失'); return null }
  try {
    parseCron(cron)
  } catch { reportMalformedTask(logger, raw, 'cron 表达式非法'); return null }
  if (!raw.action || typeof raw.action !== 'object') { reportMalformedTask(logger, raw, 'action 缺失'); return null }
  if (raw.action.mode !== 'steer' && raw.action.mode !== 'create') {
    reportMalformedTask(logger, raw, `action.mode 非法（${String(raw.action.mode)}）`)
    return null
  }
  return {
    id,
    enabled: raw.enabled !== false,
    cron,
    action: raw.action,
    promptTemplate: typeof raw.promptTemplate === 'string' ? raw.promptTemplate : '',
  }
}

/**
 * @param {string} path
 * @param {Record<string, any>|null} [logger] - the host logger (see
 *   {@link reportMalformedTask}).
 */
function loadTasks(path, logger) {
  const data = readTasksFile(path)
  if (data === null) return []
  return (data.tasks || []).map((task) => normalizeTask(task, logger)).filter(Boolean)
}


/**
 * Create an in-memory history ring.
 * @returns {{push(entry:Record<string, any>):void, all():Record<string, any>[]}}
 */
/* ========================================================================== */
/*                              Apply (service)                               */
/* ========================================================================== */

/**
 * Mount the cronAdmin remote on the host context.
 * @param {Record<string, any>} ctx - host context.
 * @param {Record<string, any>} [options] - `{ enqueue, audit, settings }`.
 * @returns {Array<Record<string, any>>} cronInvocations() — the invocation descriptor array.
 */
export function applyCronAdmin(ctx, options = {}) {
  const settings = options.settings !== null && typeof options.settings === 'object' ? options.settings : {}
  const storagePath = typeof settings.cronTasksPath === 'string' && settings.cronTasksPath.trim() !== ''
    ? settings.cronTasksPath
    : join(dshHome(), 'cron-tasks.json')
  const enqueue = typeof options.enqueue === 'function' ? options.enqueue : (async (/** @type {() => unknown} */ fn) => fn())

  const history = createHistoryRing(HISTORY_CAP)
  /** @type {any[]} current normalized task list (mirror of storage). */
  let tasks = []
  /** @type {Map<string, {timer:Record<string, any>, at:number}>} armed timers by task id. */
  /** @type {Map<string, { timer: NodeJS.Timeout, at: number }>} */
  const armed = new Map()
  /** @type {AbortController|null} */
  /** @type {{ abort: () => void }|null} */
  let watchController = null

  /** Record one execution attempt in the history ring.
   * @param {string} taskId
   * @param {boolean} ok
   * @param {Record<string, any>} extra */
  function record(taskId, ok, extra) {
    history.push({ at: nowISO(), taskId, ok, ...extra })
  }

  /* ---------------------------- fs.watch mirror --------------------------- */

  // watcher 防抖定时器提升到挂载作用域，teardown 才清得到它。留在 startWatch
  // 局部时，卸载前 300ms 内落进来的 watch 事件会在 dispose 之后触发回调——
  // rearmAll() 为全部 enabled 任务重新 setTimeout，插件已卸载而旧闭包的 cron
  // 动作继续执行；HMR 下新旧实例各挂一套调度器，同一任务双触发。
  /** @type {ReturnType<typeof setTimeout>|null} */
  let watchDebounceTimer = /** @type {any} */ (null)
  // watcher error 后的重武装定时器，同样提升到挂载作用域，teardown 才清得掉
  // （与 webhook-triggers 的 watchRearmTimer 同款契约）。
  /** @type {ReturnType<typeof setTimeout>|null} */
  let watchRearmTimer = /** @type {any} */ (null)
  let cronDisposed = false
  const clearWatchDebounce = () => {
    if (watchDebounceTimer !== null) clearTimeout(watchDebounceTimer)
    watchDebounceTimer = null
  }

  function startWatch() {
    // 卸载后不再建表：upsert/toggle 的 RPC 体跑在共享串行队列上，队列前
    // 面排着一个慢操作（pnpm 安装）时，卸销会先于 RPC 体执行。此时重建的
    // fs.watch 句柄没人再关（disposer 已跑完），HMR 下新实例又挂一个，同
    // 一目录两个监听器。
    if (cronDisposed) return
    watchController?.abort()
    watchController = null
    clearWatchDebounce()
    // 监听目录而不是"文件存在才挂 watch"：存储文件的**首次外部创建**也是一次
    // 外部编辑（此前 watch 直接不建，手动新建 cron-tasks.json 要等下一次 RPC
    // 写或重启才进镜像）。处理器按 basename 过滤，目录里其他文件的事件被丢
    // 弃；目录不存在时 watch() 抛错，走下方 catch 的 RPC 写刷新兜底。
    const dir = dirname(storagePath)
    const basename = storagePath.split('\\').pop().split('/').pop()
    try {
      // persistent:false + unref: this watcher must never keep the dsh host
      // process alive on its own (same contract as webhook-triggers).
      const watcher = watch(canonicalWatchPath(dir), { persistent: false }, (eventType, fname) => {
        // fname can be a basename, a full path, or null/'' (unknown file).
        // Only skip when the name is present AND clearly another file.
        if (typeof fname === 'string' && fname !== '') {
          const stem = fname.split(/[\\/]/).pop()
          if (stem !== basename) return
        }
        clearWatchDebounce()
        watchDebounceTimer = setTimeout(() => {
          watchDebounceTimer = null
          if (cronDisposed) return
          try {
            tasks = loadTasksSafe()
            rearmAll()
          } catch { /* corrupt edit: keep the previous mirror */ }
        }, WATCH_DEBOUNCE_MS)
        watchDebounceTimer.unref?.()
      })
      watcher.unref?.()
      // 无监听器的 'error' 是未捕获异常（EventEmitter 语义）：被监视目录在运行
      // 中被删除/改名（移动盘断连、同步盘、清理目录）时曾把整个 dsh 进程带崩
      // ——unref 只让 watcher 不**钉住**进程，对 error 事件毫无作用。与
      // webhook-triggers / command-hook-admin 已修的同款缺陷同款方案：丢弃病态
      // 目标，稍后重武装一次——目录重建则恢复监视，真没了则由 watch() 自己的
      // throw 结束循环（RPC 写路径照旧刷新镜像兜底）。
      watcher.on('error', () => {
        watchController?.abort()
        watchController = null
        if (cronDisposed) return
        watchRearmTimer = setTimeout(() => { watchRearmTimer = null; startWatch() }, 2_000)
        watchRearmTimer.unref?.()
      })
      watchController = { abort: () => watcher.close() }
    } catch { /* watch unavailable: RPC writes still refresh the mirror */ }
  }

  /* Phase F2 read policy. A store written by a NEWER plugin is refused LOUDLY
     at the mutation sites (the `readTasksFile` guards below), which is what
     stops this build from overwriting data it cannot read. The mount and
     watcher reads must NOT inherit that failure: throwing here aborts the
     plugin's apply() before its typert registration, so one store's version
     would take every panel and RPC namespace down. The mirror degrades to
     empty exactly like an unreadable file, and the refusal is reported once. */
  let versionRefusalReported = false
  const loadTasksSafe = () => {
    try {
      return loadTasks(storagePath, ctx.logger)
    } catch (error) {
      if (!isStoreVersionRefusal(error)) throw error
      if (!versionRefusalReported) {
        versionRefusalReported = true
        ctx.logger?.warn?.('plugin-admin: ' + messageOf(error) + '（已按空任务列表挂载；该文件不会被改写）')
      }
      return []
    }
  }

  tasks = loadTasksSafe()
  startWatch()

  /* ------------------------------ Scheduler ------------------------------- */

  /** @type {Map<string, number>} taskId -> the occurrence (epoch ms) last served,
   * so a duplicate timer aimed at the same occurrence cannot run the action twice. */
  const lastFiredAt = new Map()

  /** @param {string} taskId */
  function clearArmed(taskId) {
    const entry = armed.get(taskId)
    if (entry === undefined) return
    clearTimeout(entry.timer)
    armed.delete(taskId)
  }

  function clearAllArmed() {
    for (const taskId of [...armed.keys()]) clearArmed(taskId)
  }

  /**
   * Arm (or re-arm) one task's timer to its next occurrence.
   * @param {Record<string, any>} task - normalized task.
   * @param {number} [firedAt] - the occurrence that just ran, when re-arming after
   *   a fire. `nextOccurrence` is strictly-after only AT OR PAST a moment: fed
   *   `at - 1` it returns `at` again. So re-arming from `Date.now()` re-selects the
   *   occurrence that just ran whenever a timer wakes a millisecond early — which
   *   is exactly what FIRE_SLACK_MS exists to tolerate — producing a ~1ms timer
   *   and a SECOND execution of the user's action. Measured: `* * * * *` at
   *   `at - 1` → `at`, at `at` → `at + 60_000`. Observed on a Windows CI runner as
   *   "3 !== 2" in verify-cron-admin's no-orphan check.
   */
  function arm(task, firedAt) {
    clearArmed(task.id)
    let fields
    try {
      fields = parseCron(task.cron)
    } catch { return }          // unreadable expression: leave disarmed
    const now = Date.now()
    const at = nextOccurrence(fields, typeof firedAt === 'number' ? Math.max(now, firedAt + 1) : now)
    if (at === null) return     // unsatisfiable: leave disarmed
    const delay = Math.min(at - now, MAX_TIMER_DELAY_MS)
    const timer = setTimeout(() => { fire(task.id, at) }, delay)
    timer.unref?.()
    armed.set(task.id, { timer, at })
  }

  function rearmAll() {
    // 与 startWatch 同款栅门：队列里的 RPC 体可能在卸销之后才跑到这里，
    // rearmAll 会为每个 enabled 任务重新 setTimeout，旧闭包的 cron 动作
    // 就在插件已卸载后继续执行（94ff880 修的是 watch 回调这条路，这是
    // RPC 续延这条路）。
    if (cronDisposed) return
    clearAllArmed()
    for (const task of tasks) if (task.enabled) arm(task)
  }

  /**
   * Fire one task: re-read the mirror (the task may have been edited while
   * armed), check the scheduled moment has actually arrived (a timer-cap
   * clamp can wake sparse schedules early — see {@link isDueForFire}),
   * synthesize a delivery, run the action, and re-arm.
   * @param {string} taskId
   * @param {number} [scheduledAt] - epoch ms the timer was armed for; absent
   *   on the 「立即触发」 path, which always executes.
   */
  async function fire(taskId, scheduledAt) {
    // For timer-driven fires, we must clear the armed entry to prevent orphans
    // if runNow is called while a timer is in flight.
    if (scheduledAt !== undefined) {
      clearArmed(taskId)
    }
    const task = tasks.find(item => item.id === taskId)
    if (task === undefined) return { ok: false, error: `任务 "${taskId}" 不存在` }
    if (!task.enabled) return { ok: false, error: `任务 "${taskId}" 已停用` }
    if (!isDueForFire(scheduledAt)) {
      // Premature clamp wake: re-arm without executing (the action would
      // otherwise run early AND again at the true time).
      rearmAll()
      return { ok: false, error: '未到触发时刻（timer 提前唤醒，已重新挂表）' }
    }
    // One execution per scheduled occurrence. Belt to the re-arm fix in arm():
    // ANY path that leaves a second timer pointed at an occurrence already served
    // (a stale timer, a new re-arm site, the early-wake case above) would run the
    // user's action twice — the same double-execution class as the orphan-timer
    // bug, one layer up. runNow carries no occurrence and is never suppressed.
    if (scheduledAt !== undefined) {
      if (lastFiredAt.get(taskId) === scheduledAt) return { ok: false, error: '该次计划触发已执行过（幂等去重）' }
      lastFiredAt.set(taskId, scheduledAt)
    }

    const occurrenceAt = nowISO()
    const deliveryId = `cron-${taskId}-${Date.now()}`
    const delivery = {
      kind: CRON_DISPATCH_KIND,
      source: taskId,
      deliveryId,
      event: { name: 'cron', payload: { occurrenceAt, cron: task.cron } },
      receivedAt: Date.now(),
    }

    // The outcome rides back to the caller: runNow's ▶ button must not answer
    // ok:true for a fire that only ever surfaced as a history row.
    //
    // The two modes are NOT symmetric, and that is the seam's shape, not an
    // oversight: `webhookRuntime.dispatch` returns void BEFORE its callbacks
    // settle, so create mode has no outcome to observe here — `ok:true` means
    // "dispatch accepted", the real outcome (workspacePath/preset re-check,
    // session creation) lands in the history rows from the runtime rule's
    // run() below. steer mode is the synchronous truth the comment promises.
    let outcome
    try {
      if (task.action.mode === 'steer') {
        executeSteer(ctx, task, delivery)
        record(taskId, true, { mode: 'steer', sessionId: task.action.sessionId, occurrenceAt })
        outcome = { ok: true }
      } else {
        // create mode needs the webhook runtime (it owns session creation).
        // dispatch routes to the cron rule registered below, whose run()
        // returns the SessionRequest the runtime turns into a session with
        // its own rollback safety.
        const runtime = ctx.get('webhookRuntime')
        if (runtime === undefined) {
          const error = '新建会话动作需要挂载 @deepseek-ai/dsh-webhook（webhook 运行时）'
          record(taskId, false, { mode: 'create', occurrenceAt, error })
          outcome = { ok: false, error }
        } else {
          runtime.dispatch(delivery)
          record(taskId, true, { mode: 'create', occurrenceAt })
          outcome = { ok: true }
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : messageOf(error)
      record(taskId, false, { occurrenceAt, error: msg })
      outcome = { ok: false, error: msg }
    }
    // Only the scheduled fire triggers a re-arm to the next boundary.
    // runNow (scheduledAt === undefined) should leave the current timer intact.
    if (scheduledAt !== undefined) {
      arm(task, scheduledAt)
    }
    return outcome
  }

  /* -------- webhook runtime rule (create-mode session creation) -------- */

  // One registered rule under our own dispatch kind: the runtime's dispatch
  // routes deliveries by kind, and run() returning a SessionRequest makes the
  // runtime create the session exactly as webhook rules do. The closure reads
  // the live tasks mirror at dispatch time so a task edited after registration
  // still resolves correctly.
  //
  // The register() disposer is RETURNED from the inject callback, so cordis
  // owns it on the inject child fiber: parent unload, webhookRuntime removal,
  // and the callback re-run after the service returns all unregister the rule
  // through it. The former wiring dropped the disposer and wrapped the inject
  // fiber in `ctx.effect(() => runtimeInj)` — which collected nothing (a fiber
  // is a thenable; cordis's safeCollect throws TypeError('Invalid effect') on
  // the non-function resolution and the effect task swallows it), so a plugin
  // reload left the rule registered forever: the re-register threw "already
  // registered", dispatch kept hitting the frozen pre-reload closure (its
  // `tasks` mirror stopped updating), and create-mode fires silently did
  // nothing — or ran stale actions — while fire()/runNow() still answered ok.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webhookRuntime'], (/** @type {Record<string, any>} */ rtCtx) => {
      const runtime = rtCtx.webhookRuntime
      if (!runtime || typeof runtime.register !== 'function') return
      const disp = runtime.register({
        id: 'dsh-plugin-admin-cron',
        kind: CRON_DISPATCH_KIND,
        run: async (/** @type {any} */ delivery, /** @type {any} */ signal) => {
          if (signal && signal.aborted) return null
          const task = tasks.find(item => item.id === delivery.source)
          if (task === undefined || !task.enabled) return null
          // Same pipeline the webhook HTTP path runs (runRule): per-delivery
          // workspacePath trust re-check against the CURRENT registry — the
          // save-time gate does not cover a workspace the operator later
          // unregistered — plus the preset pre-resolution, so a typo'd preset
          // fails HERE instead of dying in the runtime's async logs after
          // fire() already answered ok for the dispatch. A failure is recorded
          // into the cron history (fire's own row only means "dispatched").
          try {
            return await runRule(ctx, task, delivery, signal)
          } catch (error) {
            record(task.id, false, {
              mode: task.action.mode,
              occurrenceAt: delivery.event?.payload?.occurrenceAt ?? null,
              error: error instanceof Error ? error.message : messageOf(error),
            })
            throw error
          }
        },
      })
      return () => { try { const r = disp(); if (r && typeof r.catch === 'function') r.catch(() => {}) } catch { /* already gone */ } }
    })
  }
  // The inject child fiber is disposed by cordis recursively with the parent —
  // no manual effect wrapper is needed (and wrapping the fiber itself would be
  // the Invalid-effect no-op this replaces).

  // Arm on mount. nextOccurrence always searches strictly forward from the
  // next minute, so nothing fires at boot — tasks missed while the process
  // was down are skipped by design (see the module header), never backfilled
  // and never caught up with a burst.
  rearmAll()

  /* -------------------------------- RPC ----------------------------------- */

  async function list() {
    const agents = ctx.get('agents')
    const live = new Set(agents && typeof agents.list === 'function' ? agents.list().map((/** @type {any} */ a) => a.id) : [])
    return {
      ok: true,
      storagePath,
      // 恒真，wire 兼容保留：本服务挂载即调度器在（timer 全由它武装）；客户端
      // 不再渲染「调度器未运行」横幅（服务缺席时 RPC 整体失败，该分支不可达）。
      schedulerActive: true,
      tasks: tasks.map(task => {
        let fields
        /** @type {number|null} */
        let nextRun = /** @type {any} */ (null)
        try {
          fields = parseCron(task.cron)
          nextRun = nextOccurrence(fields, Date.now())
        } catch { /* unreadable: report null */ }
        return {
          ...task,
          nextRun,
          nextRunISO: nextRun === null ? null : new Date(nextRun).toISOString(),
          targetOnline: task.action.mode === 'steer' ? live.has(task.action.sessionId) : null,
        }
      }),
      history: history.all().slice(-HISTORY_CAP),
    }
  }

  /**
   * Locked read-modify-write over the tasks store (Phase F1/F2, extended).
   *
   * The guarded read used to run OUTSIDE the lock — the write was atomic, but two
   * dsh instances on one profile could both read revision N, both merge their own
   * change and the second write silently discarded the first. The patch file got
   * this treatment in F1; the JSON stores stayed on the in-process queue alone.
   * Here the read, the mutation and the atomic write all hold one cross-process
   * lock, and the ids validation sees are the same revision the write replaces.
   *
   * `mutate` is synchronous by contract (the critical section holds a lock that
   * sleeps with Atomics.wait while waiting). It receives the tasks as they are ON
   * DISK (normalized, [] when the file is absent) and returns `{ next, value }`:
   * `next: null/undefined` writes nothing. A thrown error — the version guard,
   * "task not found" — aborts the write and propagates.
   * @param {(onDisk: any[]) => { next?: any[]|null, value?: any }} mutate
   * @returns {{ changed: boolean, value: any, tasks: any[] }}
   */
  const mutateTasksStore = (mutate) => withFileLock(storagePath, () => {
    // readTasksFile is the GUARDED read: a file written by a newer plugin throws
    // (inside the lock; withFileLock releases it in a finally).
    const onDisk = (readTasksFile(storagePath)?.tasks ?? []).map((task) => normalizeTask(task, ctx.logger)).filter(Boolean)
    const outcome = mutate(onDisk)
    const next = outcome === null || outcome === undefined ? undefined : outcome.next
    const value = outcome === null || outcome === undefined ? undefined : outcome.value
    if (next === null || next === undefined) return { changed: false, value, tasks: onDisk }
    writeTasksFile(storagePath, { version: STORAGE_VERSION, tasks: next })
    return { changed: true, value, tasks: next }
  })

  /** @param {any} entry */
  async function upsert(entry) {
    return enqueue(async () => {
      // One critical section (see mutateTasksStore): a second instance's edit can
      // no longer be discarded by ours, and the id set the validation sees is the
      // revision this write replaces.
      const result = mutateTasksStore((onDisk) => {
        const others = onDisk.filter(t => t.id !== entry?.id).map(t => t.id)
        const normalized = validateTaskEntry(entry, others, { registry: ctx.get('workspaceRegistry') })
        // Same absent-means-keep contract as webhookAdmin.saveRule: the cron
        // editor has no model input, so its full-replacement payload sends no
        // `action.model`; clearing there would drop an API-set override.
        const previous = onDisk.find(t => t.id === normalized.id)
        if (normalized.action.mode === 'create' && entry.action?.model === undefined
          && previous?.action?.mode === 'create') {
          normalized.action.model = previous.action.model ?? null
        }
        const next = onDisk.filter(t => t.id !== normalized.id)
        next.push(normalized)
        return { next, value: normalized }
      })
      // The written list is the mirror (normalization may drop invalid siblings);
      // no watch round-trip or extra read is needed.
      tasks = result.tasks
      startWatch()
      rearmAll()
      // Ride the refreshed list state (webhookAdmin's write-returns-list
      // precedent): the panel patches {tasks, history} straight off the
      // return, so a bare {ok, task} read as "the table just went empty".
      return { ...await list(), ok: true, task: result.value }
    })
  }

  /** @param {any} id */
  async function remove(id) {
    return enqueue(async () => {
      const taskId = typeof id === 'string' ? id.trim() : ''
      const result = mutateTasksStore((onDisk) => {
        if (!onDisk.some(t => t.id === taskId)) throw new Error(`cron-admin: 任务 "${taskId}" 不存在`)
        return { next: onDisk.filter(t => t.id !== taskId), value: taskId }
      })
      tasks = result.tasks
      clearArmed(taskId)
      lastFiredAt.delete(taskId)
      return { ...await list(), ok: true, id: taskId }
    })
  }

  /** @param {any} id
   * @param {any} enabled */
  async function toggle(id, enabled) {
    return enqueue(async () => {
      const taskId = typeof id === 'string' ? id.trim() : ''
      const nextEnabled = enabled !== false
      const result = mutateTasksStore((onDisk) => {
        if (!onDisk.some(t => t.id === taskId)) throw new Error(`cron-admin: 任务 "${taskId}" 不存在`)
        // A new object, never an in-place edit of the shared mirror entry.
        return { next: onDisk.map(t => (t.id === taskId ? { ...t, enabled: nextEnabled } : t)), value: nextEnabled }
      })
      tasks = result.tasks
      startWatch()
      rearmAll()
      return { ...await list(), ok: true, id: taskId, enabled: result.value }
    })
  }

  /**
   * Fire one task immediately (panel 「立即触发」), bypassing the schedule.
   * Shares fire() so the action path and history shape stay identical.
   */
  /** @param {any} id */
  async function runNow(id) {
    const taskId = typeof id === 'string' ? id.trim() : ''
    const task = tasks.find(t => t.id === taskId)
    if (task === undefined) throw new Error(`cron-admin: 任务 "${taskId}" 不存在`)
    const outcome = await fire(taskId)
    // A failed fire (offline steer target, missing webhook runtime, disabled
    // task) must reach the panel as ok:false — before this, the only trace
    // was a history row while the RPC answered ok:true.
    if (!outcome.ok) return { ok: false, id: taskId, error: outcome.error, history: history.all().slice(-HISTORY_CAP) }
    return { ok: true, id: taskId, history: history.all().slice(-HISTORY_CAP) }
  }

  const service = { list, upsert, remove, toggle, runNow }
  const binding = Object.freeze({ service, serviceKey: CRON_NAMESPACE, namespace: CRON_NAMESPACE })
  Object.defineProperty(service, 'typertRemote', { value: binding, enumerable: false })
  auditService(service, CRON_NAMESPACE, options.audit)
  ctx.effect(() => { ctx.provide(CRON_NAMESPACE, service) }, 'plugin-admin/cronAdmin: provide')

  // Teardown: stop every timer and the watcher. ctx.effect's returned
  // disposer is run by cordis at unload. The watcher's debounce timer is
  // cleared here too — a watch event that landed inside its 300ms window
  // would otherwise fire after this disposer and rearmAll() from a dead
  // plugin instance.
  ctx.effect(() => () => {
    cronDisposed = true
    clearWatchDebounce()
    if (watchRearmTimer !== null) clearTimeout(watchRearmTimer)
    watchRearmTimer = null
    clearAllArmed()
    if (watchController) try { watchController.abort() } catch {}
  }, 'plugin-admin/cronAdmin: teardown')

  return cronInvocations()
}

/* ========================================================================== */
/*                            Invocation Descriptors                            */
/* ========================================================================== */


/** @returns {Array<Record<string, any>>} cronInvocations() — the invocation descriptor array. */
export function cronInvocations() {
  return invocationsFor(CRON_NAMESPACE)
}

