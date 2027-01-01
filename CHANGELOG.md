# Changelog

结构参考 Keep a Changelog，版本号遵循 SemVer。v1.20.0 之前的条目见 git tag（本文件自 v1.20.0 起补记）。

> 各节里的数量（探针条数 / 脚本个数 / RPC 方法数 / warning 数）是**该轮的快照**，不会随之后的工作回溯修改；要当前值请跑对应命令（`npm test` 的输出逐条列出）。唯一例外是最新一轮（`[Unreleased]` 与最新版本节）的数字，它们应与 HEAD 一致。

## [1.40.0] - 2026-12-27

dsh 0.4.0-rc.1 兼容版：验证基线抬到 0.4.0-rc.1，`engines.dsh` 上界从 `<0.4.0-0` 抬到 `<0.5.0-0`，并适配子代理结构化输出的移除。

### Fixed

- **0.4.0 的安装闸门直接拒装**（`package.json`）：宿主按 `engines.dsh` 裁决，旧上界 `<0.4.0-0` 把 0.4.0-rc.1 判为不兼容（真宿主复现：`FAIL plugin install — … incompatible with dsh 0.4.0-rc.1 … dsh plugin allow-version`，连装载都进不去）。上界改为 `<0.5.0-0`；`smoke-real-host` 对桌面端同款 0.4.0-rc.1 全绿（组合、装载、客户端产物、15 个只读 RPC、写路径、真实浏览器渲染）。**不**用版本豁免绕过。
- **子代理结构化输出在 0.4.0 被移除**（`lib/workflow-engine.js`）：`SubagentStartRequest.outputSchema` / `SubagentCapabilities.outputSchema` / `SubagentResult.structured` / `structured_output` 工具都已删除，`agent(prompt, { schema })` 在 0.4.0 上原本只会返回纯文本。`runAgent()` 现在在 0.4.0+ 上把 JSON Schema 作为文本契约追加到提示词，并从最终文本里取回 JSON（裸 JSON、围栏代码块、正文包裹的对象/数组）；解析失败退回纯文本（与旧宿主缺少 `structured` 时一致）。0.4.0 之前继续发送原生 `outputSchema`，运行时版本未知时也保留旧形态。`verify-workflow-engine` 73 → 76 checks（新增 0.4 模拟/0.3 原生/退回纯文本三条用例）。
- **接缝探针随 0.4.0 形状更新**（`scripts/integration-check.mjs`）：webhook 的 `MessageSourceMap` 模块扩充改到 `@deepseek-ai/dsh-llm/types`（成员形状不变，探针新旧模块名都接受）；`tool-bash` 的 `sandboxPolicy.resolve` 调用新增父代理 token（探针按空白归一后接受新旧两种调用形态）；子代理探针核验 `agentOptions` 仍在，且 `outputSchema` 在旧宿主存在、新宿主与 `SubagentResult.structured` 的移除成对。

### Changed

- 验证基线、CI/release 的 dsh pin、`docs/COMPAT.md` 与两份 README 同步到 0.4.0-rc.1；`verify-peer-compat` 的 floor/ceiling 不变量改为接受 0.4.0-rc.1、拒绝 0.5.0-rc.1 与 0.5.0。

## [1.39.0] - 2026-12-14

dsh 0.3.0-rc.2 兼容版：四处上游变化落在本插件自己的接缝上，逐条适配且旧宿主保持原分支（范围内双形状兼容）。验证基线抬到 0.3.0-rc.2，`engines.dsh` 上界随之从 `<0.3.0-0` 抬到 `<0.4.0-0`。

### Fixed

- **0.3.0 的安装闸门直接拒装**（`package.json`）：0.3.0 的 `dsh plugin add` 与启动期装载都按 `engines.dsh` 裁决，旧上界 `<0.3.0-0` 把 0.3.0-rc.2 判为不兼容，插件连安装都过不去（真宿主复现：`FAIL plugin install — … on dsh 0.3.0-rc.2 … to accept the risk, run: dsh plugin allow-version`）。上界改为 `<0.4.0-0`；`verify-peer-compat` 的 floor/ceiling 不变量与 `verify-doc-claims` 的基线一致性同步更新。**不**用版本豁免绕过：豁免是给无法修复的旧包用的，声明修正才是根因修法。
- **投影缓存读取面在 0.3.0 被移除**（`lib/session-admin.js`）：`sessionProjectionCache.cachedSnapshot(header)` 已由 `sessionProjections.getProjectionsFromCache(header, keys?, options?)` 取代（缓存包只留 `checkpointRowsForHeader`）。新增 `projectionSnapshotOf(header, keys)` 先读新面（带 `acceptLowerFormatVersion: true`，与 dsh 自己的列表视图同款，兼容升级前的旧格式 checkpoint），服务缺失时才回退旧面；`projectionTitleOf` 与官方累计 token 的 `projectionTokensOf` 都改走该 helper。修之前 0.3.0 上标题与 token 会静默降级为「日志折叠」，不报错也没有告警。
- **入站 webhook 在 0.3.0 默认被认证闸门挡在 401**（`lib/webhook-triggers.js`）：`webServer.register` 的 `auth` 默认从公开变成 `required`，而外部调用方没有浏览器 Cookie。prefix route 显式声明 `auth: 'anonymous'`——凭据仍是每条规则自己的 secret（端点内部时序安全比对 + 失败锁定），0.3.0 之前的宿主忽略该字段。
- **`settings.plugins.tab` slot 在 0.3.0 整块移除**（`src/client/**` 无改动，判定走既有 B-6 规划器）：0.3.0 删掉 Settings → 内置插件页与该 slot，插件页改到侧边栏（slot 为 `plugins.tab` / `plugins.item` / `plugins.bundle.config`）。规划器按「声明了才用、否则落到 `settings.section`」工作，真宿主实测自动降级为设置页；`扩展插件` 面板继续按 `sidebar.panellist` 的 `plugins` 信号让位给官方插件页（不重复造第二套装/卸）。
- **接缝探针按 0.3.0 布局与签名校准**（`scripts/integration-check.mjs`）：`ui-slots` / `ui-primitives` 迁到 `/client` 子路径（包根变成空 Host 入口）、`Session` 接口迁到 `core/session/src/session.ts`、`ctx.sessions` 实现迁到 `core/session-store`、投影缓存读取面改名、`SessionHeader.origin` 改成 `SessionOrigin` 别名、`PostToolDecision` 的 block 分支插入 `info?: ToolErrorInfo`、`WebRoute.handler` 追加可选 `peer` 参数、沙箱策略改为先问 working-directory 服务。探针按「迁到哪就读哪 + 两种拼写都接受」改写，旧基线 checkout 与 0.3.0-rc.2 checkout 同一份探针都通过。

### Verified

- `integration-check` 对 dsh 0.3.0-rc.2 源码 checkout 逐契约通过（同一份探针仍对 0.2.2-rc.1 checkout 通过）。
- `smoke-real-host`（真宿主 + 真浏览器）对 `@deepseek-ai/dsh@0.3.0-rc.2` 全绿：profile 组合、Host 装载、客户端产物按字节下发、15 个只读 RPC 端点全部 `ok:true`、写入路径（JSON store / profile patch / audit）落地、设置面板在真实浏览器渲染。

## [1.38.1] - 2026-11-07

集中修复版，无新功能：以 deepseek-harness 源码（0.2.2-rc.1 + master 漂移点）为参照系的逐契约交叉审查产出，每条先失败测试后修复，全部由「宿主导出常量 / 类型拓扑」级探针或行为用例钉死。

### Fixed

**P1 级（真宿主上静默失效的主路径）**

- **MCP「已挂载条目编辑热应用」从未生效**（`lib/mcp-admin.js`）：hotApplyMcpEntry 的 fiber 匹配集按包名找（`dsh-mcp-client` / `@deepseek-ai/dsh-mcp-client`），而宿主 registry 的运行时注册名是 mcp-client 包**导出的** `name = 'mcp-client'`（mcp-client/src/index.ts:40，宿主自测钉死）——真宿主上 fibers 恒空，保存已挂载条目永远回落「需重启 dsh」。匹配集补入真名（旧拼写保留兼容按包名注册的老构建），verify 夹具从假名改真名并补双旧拼写兼容用例；`integration-check` 新增「mcp-client `export const name` 必须仍在匹配集内」源码探针，防宿主改名再漂移。
- **工作流 `agent()` 对上游激活面的形状漂移**（`lib/workflow-engine.js`）：`SubagentActivationSpec` 在 dsh master 已把任务字段从嵌套 `request:` 打平为顶层直铺（`extends Omit<SubagentStartRequest,…>`）；打平运行时读 `spec.parent.id` 收到嵌套 spec 即同步 TypeError，被 `makeAgentCall` 吞成 null——run「正常完成」但全部子代理步骤失败。runAgent 先递嵌套形（所有已发布宿主零行为变化），仅 `TypeError` 时按打平形重试一次（两侧失败点都在任何子代理创建之前，重试不双建）；双败抛合并两侧摘要的错误、非 TypeError 原样上抛。`integration-check` 补「spec 拓扑必须是两种已知形状之一」探针，第三种拓扑 fail-loud 点名 workflow-engine.js；verify-workflow-engine 新增打平宿主 fake（只消费顶层字段、复刻 index.ts:275 的同步 TypeError）。

**数据完整性**

- **hooks 保存不再销毁非 command 条目**（`lib/command-hook-admin.js`）：读取侧原先不过滤 type，宿主桥合法支持的 `{"type":"prompt",…}` 被收编为空 command 条目，此后**任意一次**整文件重建（保存/删除/启停，哪怕针对别的条目）都把它改写成 `{"type":"command","command":""}`——内容销毁，宿主桥还会把空命令当可运行钩子反复执行。外来条目（`type` 为字符串且非 `command`，判据与宿主桥 config.ts:97 同款；无 type 的旧式条目仍按 command 受管）按解析原样随每次重建回写、受管动词对其按不存在拒绝、面板呈只读行（i18n +2）；`HookEntry` 拆 `ManagedHookEntry | ForeignHookEntry` 判别并集，两侧形状都不放松。
- **用量计量镜像官方 usageOf 口径**（`lib/index.js`、`lib/session-admin.js`）：三处折叠原先只认 `assistant/message` 的 `data.usage`，漏计 `assistant/attempt` 与流内 usage chunk（失败重试的已结算 token，官方口径计入）；新增共享 `usageSampleOf`/`addUsageSample` 逐分支镜像 token-meter `usageOf`。**删除前快照改取权威投影**：`recordUsageBeforeRemoval` 先读 `projectionTokensOf`（此刻 projcache 记录尚未删除，与 list() 同规），折叠值退居回退——观察者保护不再让欠数固化成台账终值。跨页折叠补回退标题（无 title 事件会话删后台账行不再丢失对话名）。`adoptForeignRows` 删行数捷径：双实例共享 `$DSH_HOME` 时他实例只涨计数不增行的更新即时可见。
- **工作流超预算 args 不再以截断残片回灌执行**（`lib/workflow-runs.js`）：8K 字段预算原先在 start 时就把 args 换成截断 JSON 预览**字符串**，脚本实际执行输入与 amend/resume 继承拿到的都是类型已变的残片（与「回放残片是喂错值」的自述原则矛盾）。现在内存记录持有 caller 活值（执行与同进程继承），预算只施加在落盘序列化边界（截断预览 + `argsTruncated` 旗标）；跨进程 resume/amend 读到旗标且未显式重传时 fail-loud 拒绝静默继承——与对 `outcomeTruncated` 步骤「一律重跑」的态度同款。
- **`agent()` 的 `opts.provider` 双语义拆分**（`lib/workflow-engine.js`）：同一值原先既当子代理后端名又进 `agentOptions.provider`（模型路由）——上游是两个命名空间，外置后端（claude-code/codex/acp）被 capability 拒绝、有 capability 的内置后端路由被灌入后端名导致首次模型调用失败，显式传值必然失败（改语义零回归）。现在 `opts.provider` 只选后端，`agentOptions` 仅在显式给 `opts.model` 时构造；ARCHITECTURE 工作流节补「provider=子代理后端名、model=模型路由」语义澄清。

**兼容与装载**

- **`engines.dsh` 按宿主同款平面求值**（`lib/peer-compat.js`、`lib/plugin-admin.js`）：新增 `satisfiesPlainDshRange`（无 workspace 替换的共享内核 `evaluateDshRange`），engines 分支改走平面路径——宿主对 engines 不做协议替换（plugin-compatibility.ts:57-61），`engines.dsh: workspace:*`（pnpm publish 只重写依赖不重写 engines）会被启动跳过，插件预检原先却放行，恰在最该拦的方向失灵。peers 求值行为不变。
- **豁免记录读取对齐宿主三规则**（`lib/peer-compat.js`）：新增 `isCanonicalExactVersion`（逐字镜像宿主 isExactPluginVersion），键名过 `PACKAGE_NAME` 正则、版本列表全 canonical、任一不过**整条丢弃**——原先比宿主宽松（认 `v` 前缀、不校验键），宿主已整体作废的豁免插件仍认有效、面板不再警示，方向违背「保守」承诺。
- **无 baseUrl 宿主的挂载不再被击穿**（`lib/patch-utils.js` + overlay/mcp/plugin/command-hook/webhook 五模块）：`profileDirOf` 拒绝非路径 anchor 并抛具名 `profileDirUnavailable`（消除「cwd 恰含 package.json 时被静默当 profile 目录、补丁写进用户项目」的象化路径）；五模块的 profileDir 从挂载期急切解析改为首次使用时解析（成功 memoize 一次）——mountSurface 注释承诺的「逐面板降级、绝不整插件不加载」兑现到这条边，任一 profile 依赖型 RPC 以具名错误降级而非整 surface 不注册。
- **本地路径安装补宿主同款平台门**（`lib/plugin-admin.js`）：`reconcileBundles` 收编前对 `dsh.bundle.platforms` 做 `assertBundlePlatform` 同款判定（语义逐行对照 app-boot bundle-platform.ts），不支持当前平台的不收编并给宿主同文 `bundle activation rejected` 诊断——无 pluginManager 部署（sdk-minimal/headless）经面板装错平台包不再出现「面板已启用、启动期被跳过」的状态劈叉。
- **项目 hooks 跟随活工作目录**（`lib/project-hooks.js`）：优先 `workingDirectory.ensure(agent, signal)`（宿主官方桥同款，projectRoot 解析、hook workdir、payload `cwd`、`CLAUDE_PROJECT_DIR` 全随新目录），回退 `header.cwd`——会话内 cd 后不再对同一会话执行与官方桥不同的 hook 集。
- **agents 晚激活不再永久降级**（`lib/index.js`）：agent handle 捕获从挂载期一次性改为 get/delete/size 使用点重探、探到即真装并 memoize——cordis 对 `ctx.inject(['typert'])` 只保证 typert 就绪，agents 先后无保证，原先「typert 先活」的挂载序会让在线会话删除永久要求重启；mount 期两条 seam 探针 warn 延迟到对应命名空间首次 RPC 评估，挂载期误报消除。
- **seam 栅栏只拦真缺失成员**（`lib/host-seams.js`）：`missing` 判定从「非函数」改为「不存在」（`in`），存在但非函数的成员原样透传（原先被换成抛错函数，与模块自述文档矛盾）、缺失成员不再在 `typeof` 下伪装成函数（防未来 duck-typing 误判齐全）。
- **streamable-http 探测补 `notifications/initialized`**（`lib/mcp-probe.js`）：HTTP 分支 initialize 应答后补发该通知（无 id POST、202/空体即成功、失败非致命落 `initializedNoticeError` 诊断），与 stdio 分支及真实 SDK 客户端对齐——严格校验会话状态的服务端不再「真实挂载能过、测试连接失败」误导删除。verify-mcp-admin 新增真实 `node:http` fake server 的请求序列断言（initialize → notifications/initialized → ping → tools/list）。
- **`entryOpenAt` 只认自身键缩进**（`lib/overlay-admin.js`）：改按 `config:` 块「首个自身键缩进定型、更深一律嵌套」规则读取——嵌套更深的同名 `openAt:` 不再被 `startsWith` 宽匹配误读成自身值（状态卡谎报「已启用」、重启后全文检索仍是关的）；verify-overlays 补「嵌套键在前」反例与服务级误报复现。

**客户端**

- **设置导航图标改走宿主一等 slot**（`src/client/impl.js`）：dsh 0.2.2-alpha.3（PR #7624，含于 rc.1）起导航行首 span 变图标容器，原 DOM 衮画的 label 文本反查恒 undefined——四个页面的导航图标静默失效、MutationObserver 全文档空转。新宿主注册 `settings.section.icon` 条目（usage-dashboard / automation + B-6 回退的 4 个 section id，每 id 一个闭包组件，与上游 spec 同构）；老宿主按 slot 声明探测保留 DOM 衮画路径（注册抛错 setTimeout 延迟回退，不在自己的 inject 回调里拆自己的订阅）；图标表删死键 `工作流`、补 B-6 回退行三个图标。verify-menu-injection 新增三类宿主形态的 jsdom 契约钉（新宿主 6 条目精确 + 观察器不装 / 老宿主零 slot 注册 + 老路径仍补画 / 未决定态等声明事件）。
- **自动化页四个有真实副作用的行按钮 busy 期禁用**（`src/client/panels/automation.js`：🧪 触发测试 / ▶ 立即触发 / webhook 与 cron 的删除确认）——连点不再对目标会话重复注入消息或重复派发任务（create 的 `ok:true` 只是「派发受理」）。**语言切换失败提示**改 `showToast('error', …)`（`src/client/panels/plugins.js`，原先形参错位致浮层显示字面量 "undefined" 且中文文案混进 className）。**`toggleEnabled` 补齐 busyRef single-flight**（对齐同文件其余四个 mutator 的入口卫兵 + 三出口复位，快速连点不再双发 `setEnabled`）。verify-client-hygiene 新增 jsdom 行为钉：连点只发一次 RPC、toast 形状、飞行期行按钮禁用。
- **命令/钩子页签补 aliveRef 卸载守卫**（`src/client/panels/commands-hooks.js`）：两个页签的 load/act 迟到达应答不再在面板卸载后写状态（对齐 impl.js sectionState kit 的 alive 纪律，React 18 下无害但破坏面板级统一契约）；verify-client-hygiene 以读计数探针钉死（纯 DOM 断言对 React 静默 no-op 无牙）。

**健壮性**

- **run-command 超时 kill 改三级阶梯**（`lib/run-command.js`）：SIGTERM → 1s → SIGKILL → 1s → 兜底以超时结果落定——忽略终止信号的子进程不再让 `fileStats`/`gitDiff` 悬挂超出预算；`settle()` 单漏斗保证 resolve 与三个定时器清理只跑一次，真 close 提前取消阶梯（不向已死可能复用的 pid 衮刀）。两个 fake-child 用例钉死信号序列恰为 `[SIGTERM, SIGKILL]` 与「连 SIGKILL 都忽略的 wedged child」的兜底落定形状。
- **`computeFileStats` 对 `stat()` 抛错返回载荷级错误形状**（`lib/session-admin.js`）：dock 轮询不再因后端瞬时 I/O 故障崩成 RPC 异常（零计数 + 非空 `error`，`missing` 保持 false——「无法确认」≠「不存在」，与删除路径的诚实契约对齐）。
- **cron/webhook 的 schema 非法条目每进程告警一次**（`lib/cron-admin.js`、`lib/webhook-triggers.js`）：JSON 损坏有 `.corrupt` 留证而 schema 损坏全静默（cron 任务无声消失、webhook 规则无声改写 steer）的不对称补上可观测——数据行为不变，告警点名条目 id 与原因、重复加载不刷屏。
- **`nextOccurrence` 加 wall-clock 注入缝并补 DST 回拨用例**（`lib/cron-admin.js`、verify-cron-admin）：可选 `open` factory（调度器调用点零改动）；合成时区（EU 式回拨 03:00→02:00）走完整天，断言回拨小时每个墙钟分钟恰触发一次、零 epoch 重复（1440 次而非 POSIX 的 1500）——「秋令时只投一次」的接受偏差首获机器复核。

**文档纠偏**（均以 harness 源码核实为准）：`opts.cwd` 实已真实生效（宿主自 0.2.x 起 `SubagentStartRequest.cwd` 存在并被 `resolveDirectory` 采纳），workflow-engine 注释与 ARCHITECTURE 改口并注明信任级（agent cwd 不过沙箱围栏，与官方 tool-subagent 暴露面一致）；「官方 create 必须绑定会话、无会话绑定任务无官方路径」过期说法收窄（宿主 target 已支持 `new_once`/`new`，仍成立的差异只剩每任务进程内 timer、停机不补投、cron 语法子集）；会话管理节补删除路径双倍全量 I/O 成本标注（`open(id,'write')` 借锁通道无条件整读解码整份日志，锁通道固有成本）；session-title.js 注释改为测试夹具定位（运行时无调用方，退役留给发布清理）。

计数（以命令输出为准）：`npm test` 仍 41 步；`integration-check` 133 → 135 contracts（两枚源码漂移探针）；i18n 565 → 567；入口包 113.2 KB（150 KB 预算内）。全量 gate 41 步 + `smoke:real-host` 28/28（dsh 0.2.2-rc.1）+ `smoke:degraded-host` 11/11 + `test:matrix` 0 漂移全绿。

## [1.38.0] - 2026-11-07

### Changed

- **工作流页收敛为「工作库控制台」**（`src/client/panels/workflow.js`、`src/client/panels/automation.js`，v1.37.0 发布后的第二轮收口）：运行台与整页详情撤除——运行 / 工作库列表统一为树状行（名称 + mono 行 id 居左，步数 / 时长与软色状态标签靠右），详情、编辑器、工作库保存与一键生成全部整页替换列表；生成卡不再依赖运行台，直接轮询 `getRun` 落定后自动存库；五个 host-only 动词退出 UI 调用面（CLI `/workflow runs` 与会话侧恢复路径保留）；运行详情条数上限 250 → 720。自动化页工具栏同步收口（整行不换行 + 输入最小宽）。`verify-workflow-client` 按新现实重写，hygiene / self-check / run-gate 钉同步。

### Removed

- **「历史会话」与「Web 搜索」两个面板整体切除**：「Web 与会话」设置入口（settings.section，order 27）连同其两个页签组件、面板源文件、以及宿主侧整套 Web 搜索 provider 管理域（selector / install / uninstall / config / saveConfig 七个 RPC 方法组成的命名空间及其 typert 注册、审计行、验收脚本）一并删除。设置界面现在注册**七个面板**：四个插件页页签（扩展插件 / MCP服务器 / 命令 / 钩子）、两个独立设置页（用量仪表盘 / 自动化）与待办浮层；`config.panels` 接受的面板 id 从 9 个收敛到 7 个（`sessions` / `webSearch` 不再是合法键，携带旧键的 config 行挂载期报错，与既有 fail-loud 契约一致）。
  保留不动：`sessionAdmin` 命名空间的全部 11 个方法（归档 / 取消归档 / 导出 / 全文搜索 / 体检 / 用量报表 / git diff / 文件统计等继续供 CLI 与 SDK 调用），侧边栏会话行菜单的「删除会话」（走 `closeSession` + 删除即刷新侧栏投影），用量台账的删除前快照与后台 sweep，以及 `sessionExportEventCap` 等配置键。归档会话的清理自此没有插件内 UI——这是有意的：dsh 自己的侧边栏本就管着在线与最近的会话，第二张列表只是让人看两次。
  随切除同步的计数（以各命令当前输出为准）：RPC 面 12 → 11 个命名空间、79 → 72 个方法、77 → 69 个 strict wire（可选 wire 6 → 5；`scalar` / `textList` 两个仅剩该域使用的 schema 随之移除，schema 表剩 4 个）；`npm test` 42 → 41 步（verify 链少一个脚本）；真实宿主冒烟的只读 sweep 17 → 15 次调用、扫过 11 → 10 个命名空间（11 减 fsAdmin 豁免）；接缝契约探针 137 → 133 条断言；i18n 英文表 658 → 565 条（双向闭合保持；其中 45 条为两面板专属文案，其余属同批工作流运行台撤除的文案增删）；入口/面板 chunk 重建后入口包仍在 150 KB 预算内。服务注入扫描的接缝读取数 43 → 42 处 / 38 → 37 个文件。客户端卫生闸门改钉切除后的新现实（两份面板文件必须不存在、全浏览器半零残留引用、零 webSearchAdmin 调用点、两个共享格式化函数原样迁入 usage 页并钉死归属）：11 → 12 checks；self-check 的注入/注册对账、session 行菜单全流程用例全部保持或收紧。文档（README 中英、架构、兼容矩阵、贡献指南）与官方覆盖表（9 → 7 行，`webSearch` 探测行消失）同步改写。

### Fixed

- **生成轮询加放弃上限**：`pollGeneration` 此前对 `getRun` 失败只退避不放弃（`pollFailures` 只增不读），记录消失还会清零续轮——宿主重启窗口里生成卡会永久「生成中」且禁用提交、无错误出口。现在三类失败（调用失败 / rejection / 记录不存在）统一计数，连续 8 次（`POLL_MAX_FAILURES`）即放弃：复位 busy、错误 toast 带 runId；健康运行路径不变。
- **自动保存同名去重 fail-closed**：`listSaved` 失败时原实现把已存清单当空表，`saveSaved` 会同名覆盖旧工作库条目还弹成功 toast。现在失败改走 `name + '-' + 时间戳` 保底名，「自动保存绝不覆盖旧条目」的不变量恢复。
- 生成表单「名称（可选）」输入此前被丢弃（面板发 `nameHint`、生成器脚本读 `args.name`），契约已接通；`argsText` 死字段删除；errored 用例 fake 信封补 `value` 层；两处失真注释纠正。
- **接缝契约探针对齐 dsh 0.2.2-rc.1**：schedule `create(request, actorSessionId?, signal?)` 新签名与 `timing` cron 选择器、cordis `fiber.update` 的 noSave 持久化迁移至 `internal/commit`——共 7 项漂移重钉（web-search 两项随后随域整体删除）。
- **真实宿主冒烟的设置探针修复**：失败根因是宿主首启「预览版说明」公告把 `#root` 置 `inert`，账号菜单点开即自关（并非菜单改版）；改为有界轮询点掉公告（15s 上限，无公告宿主不误判）。文档探针计数纠偏 18 → 实数（SWEEP 现为 15）；`lib/patch-utils.js` 过期 JSDoc 对齐 `internal/commit` 实况。

## [1.37.0] - 2026-11-06

### Added

- **工作流面板「✨ 一键生成」：一句话需求，dsh 自己写工作流脚本并自动存入工作库**（`src/client/panels/workflow.js`）。工具栏新增主按钮，整页表单只收两样东西：需求描述（textarea，带示例 placeholder）与可选名称。提交走既有 `workflowAdmin/startRun`，跑一段固定的生成器脚本（realm 内执行）：把描述交给 `agent()`，要求子代理按脚本 facade（`agent` / `parallel` / `pipeline` / `phase`/`log`/`report` / `ask` / `shell` / 全局 `args`）写纯 JS 工作流脚本，第一行注释 `// name: <kebab-case-英文短名>`；脚本剥掉 markdown 围栏后把 `{ name, script }` 作为顶层 `return` 带回。生成 run 以 `'✨ ' + 需求描述` 为 label 出现在运行列表里，进度随既有轮询可见；落定后由面板结算（`settleGenerating`，先出账再异步处理防重入）：`getRun` 取 `result` → 名称清洗（空则 `wf-`+时间戳）→ 对工作库 global 同名去重追加 `-2/-3…`（`saveSaved` 是同名覆盖写，自动保存绝不覆盖旧条目）→ `saveSaved({ scope: 'global', description: 那句话 })` → 成功 toast；errored/stopped 只报失败不落库。幂等边界写在源码注释：面板重开丢账本后，生成 run 退化为普通 run（详情里能看到返回值中的脚本），不自动补存。
  `scripts/verify-workflow-client.mjs` 追加 4 条用例（17 → 17 原有断言逐字保留）：表单打开、startRun spec 含生成器脚本与 `'✨ '` label 及 description 透传、completed 自动 saveSaved 且同名去重为 `-2`、errored 失败 toast 且零次 saveSaved。生成器脚本本体另做行为仿真验证（name 头提取 / 围栏剥离 / nameHint 清洗 / 空回复抛错）。

### Changed

- **工作流面板布局重写为编辑器 / CLI 风格**（`src/client/panels/workflow.js`，`src/client/styles.js`）。这一页是最后一个停留在 v1.35 之前「卡片 + 胶囊」观感的面板：蓝色新手引导大卡、10px 圆角模板卡、彩色实心胶囊状态；窄面板里运行卡的 flex 行被挤成竖排居中（名称 / 状态 / 步数 / 时长 / 按钮各占一行）。现在对齐钩子页（v1.36）的约定：内层「运行 / 工作库」改共享 `.tabs`/`.tab`（发丝底线 + 活动页签 2px 强调线，ARIA tabs 契约不变）；两页签各一条扁平 `.toolbar`（左命令右静默提示）；运行与工作库列表改 `.row` 树状行——名称 + 行 id（mono）居左，步数/时长（mono + tabular-nums）与状态 `.tag` 软色变体（completed 绿 / running 蓝 / errored 红 / stopped·orphaned 琥珀）靠右，动作按钮组按状态显隐；详情、新建/改建编辑器、工作库保存与一键生成全部改**整页替换列表**；引导大卡收成工具栏右侧一行 12px 静默提示，三个模板收成列表与编辑器内的静默快捷条。`.row` 家族在 `styles.js` 的 CH 规则上扩挂 `[data-dsh-admin-section]`（单一定义，非面板私有副本，钉 `flex-direction: row` 防 `.card` 的 column 叠加）；新增 `.tag.ok/.run/.err/.warn` 软色变体、`textarea.input` mono、全局 `.btn.primary`（blue-600 实心，白字对比达标）；`.btn` 基类补 `white-space: nowrap`（被挤压的命令条按钮不再把「一键生成」折成两行）。随之 i18n 表补 17 条新文案的英文条目并删 2 条孤儿条目（verify-i18n 双向精确）；`self-check` 15y2 的引导文案与模板可见性钉保持绿（提示与快捷条仍在列表视图可见、可点击）。

## [1.36.0] - 2026-11-01

### Changed

- **钩子页换成参考稿的静默编辑器观感**（`src/client/panels/commands-hooks.js`，`src/client/styles.js` 的 `CH_CSS_TEXT` 追加 `.chk-*` 配方）。此前这一页是「功能条堆叠」：工具栏卡片 + 两条琥珀色桥横幅（安装/修复/卸载按钮各自散落）+ 卡片列表 + 浮在列表上方的表单。现在**表单独占一页**：标题/副标题 + 右对齐的「作用域 · 用户 · 本机」胶囊（monitor 图标，纯展示不装下拉）、发丝边框卡片（14px 圆角、22px 内边距、无投影）、静默字段标签 + 白底输入、单列多行 `命令` 文本域、底部折叠「高级」（超时（秒）+ 启用开关，摘要行回显 `超时 Ns · 已启用/已停用`）、右下角「保存 / 取消」。列表页把桥状态收成一张「运行环境」卡片：每个桥一行（状态点 + 名称 + 三态 + 安装 / 修复 / 两步确认卸载），configPath 不一致时才展开完整告警；空态换成图标 + 标题 + 说明 + 主按钮。
  范围纪律：所有类名（`.chk`、`.chk-*`）只由 `ChHooksSection` 渲染，命令页签与其余面板的共享配方（`.form`/`.field`/`.input`/`.row`/`.notice`/`.toggle`）不受影响；蓝色聚焦环与蓝色 hover 边框不在钩子页出现，深色主题靠 `--dsw-*` 令牌 + `body[data-ds-dark-theme]` 覆盖保持对比。
  随之：i18n 表删掉只属于旧横幅的孤儿文案并补齐新文案的英文条目；`scripts/self-check.mjs` 的钩子用例（15b–15e）从「查找横幅文案与按钮」改成按 `.chk-status-row` 定位每座桥，行为断言（安装 / 卸载 RPC、sparse payload 重读、两步确认、笔记渲染）一条不减。

### Fixed

- **钩子页排版收口**（同一轮，`src/client/styles.js` 与 `commands-hooks.js` 的新建表单）。列表行原来是 flex 排的：事件标签按内容宽度伸缩，`UserPromptSubmit` 比 `Stop` 宽 31px，于是命令 / 匹配信息 / 操作 / 开关四列的左沿逐行错位，整列读起来是阶梯。现在 `.chk-row` 是网格（`116px minmax(0,1fr) auto auto`），标签列定宽居中、内部省略号兜底，四列每行都对齐；「编辑 / 删除」间距 2px → 6px，两个文字按钮不再连成一串。
  新建 / 编辑表单去掉「事件 | 匹配器」两栏：匹配器说明在 251px 列里折成三行，左侧事件下拉下面空出 61px，一眼就是没排完。改成单列——事件下拉限宽 240px（`.chk-select-narrow`）、匹配器与命令各占满整行，说明一行读得完；表单头部不再复用列表页副标题（新建页顶着「管理任务生命周期钩子…」是拷贝残留）。
  窄宽适配从视口断点改成**容器查询**（`.chk` 设 `container-type: inline-size`）：设置弹窗自身宽度固定，640px 窗口下面板只剩 356px，而原来的 `@media (max-width: 520px)` 按视口判定根本不触发，命令列被压到约 60px 只剩几个字符。现在按**面板宽度** ≤520px 折成三行（事件＋开关 / 命令 / 操作），1440px 下仍是单行表格。

## [1.35.0] - 2026-10-30

### Fixed

- **「打开工作目录」不再串进「选模型」菜单**（`src/client/workspace-menu.js`）。注入窗口过去是**挂钟时间**：点中 `[data-row-key="workspace:<id>"]` 后等 1.5 秒内第一个新出现的 `[role="menu"]`。可工作区行里只有 `…` 会开菜单——行体（展开/收起）与 `＋新会话` 都在同一行内、却什么都不开——于是那 1.5 秒成了泄漏窗口：之后出现的**别的** `[role="menu"]` 会被当成目标，而输入框的「选模型」下拉正好是 `[role="menu"]`（首个 `button[role="menuitem"]` 还是 provider/effort 的 drill 单元格），克隆行就此落进选模型。
  现在窗口与「**本次点击自己的任务**」同寿：React 对离散 click 同步 flush，菜单 portal 在该任务结束前就已存在，观察者微任务能看到它；`setTimeout(disarm, 0)` 与「下一个 pointerdown / keydown」都会收窗，所以更晚的手势拥有它自己打开的菜单。结构锚点（`data-row-key="workspace:<id>"`、不读任何宿主文案）不变。
  新增 `scripts/verify-workspace-menu.mjs`（jsdom 驱动真实模块），**0 → 5 checks**：无菜单的手臂点击**永远不会**认领下一个菜单（模型菜单那一例被显式复现）、新手势提前收窗、本次点击自己打开的菜单照常拿到那一行、已开菜单不是目标、源码里不再留挂钟窗口。

### Changed

- **历史会话收敛成「归档清单 + 逐条删除」**（`src/client/panels/sessions.js`，1387 行 → 约 200 行）。这一页过去是一个小号侧边栏：筛选胶囊、置顶白名单、目录折叠、勾选批量删除、Markdown 导出、单会话体检、跨会话全文搜索、token 用量条。现在它只做三件事——**列归档会话**、**按工作区分组**、**删掉**：工具栏只有「历史会话 + 计数 + 刷新」，每行是标题 + 等宽 session id + 时间 + 两段式删除（删除 → 确认删除 / 取消），仍在线的那条先走 `closeSession` 再删。删除成功后先让侧边栏投影忘掉该行（`forgetSession`）再重读本页，删掉的会话不会以残影留下。
  随之：导出 / 全文搜索 / 体检三个端点与 `overlayAdmin/searchEnable` 失去浏览器入口，改挂在 `RPC_HOST_ONLY_TARGETS`（CLI / SDK 仍可用）；i18n 表再删 98 条孤儿文案；`self-check` 里 204 行的批删/选择条/折叠/导出/体检/全文用例换成 63 行的归档清单用例（只列归档、按工作区分组、未分组兜底、两段式删除、在线走 closeSession）。

- **面板观感换成编辑器 / CLI 语言**（`src/client/styles.js` 的共享配方）。此前每个面板看起来像一叠圆角卡片：`border-radius: 8–12px`、投影、hover 抬升、分段胶囊页签。现在统一成一套「像编辑器」的配方——工具栏是扁平命令条（发丝边框、无投影）；列表行贴合（间距 10px → 3px）、hover 只换边框与淡底、不位移；卡片收到 4px 圆角无投影；页签改成编辑器式（发丝底线 + 活动页签 2px 底部强调线，取消浮起白底）；圆角全部收到 2–4px；`group-count` / `group-path` / `footer` / `tag` 以及命令与钩子表的 `count` / `path-chip` 改用 `var(--dsw-font-mono, …)` + `tabular-nums`，让 id、计数、路径与状态行对齐成列。共重写 40 条配方（28 条整条重写 + 12 条半径收敛 + 1 条共享 `.mono`，并删掉一条已无意义的深色投影覆盖）。
  共享配方的单一来源不变：面板只写结构类名，`verify-client-hygiene`（渲染出的 className 必须有样式规则）与 `self-check`（同一组件只在一个样式表里定义）继续守着它不走样；设计语言记在 `docs/ARCHITECTURE.md` §3。仓库里提交的 `.screenshots/*.png` 仍是重构前拍的（`npm run screenshots` 需要真起一个 dsh profile + Chromium，本轮未重拍）。

### Removed

- **「技能」页签整体移除**（客户端面板模块、宿主侧 skillsAdmin 服务，以及 `src/client/native-coverage.js` 的对应行、`lib/panel-ids.js` 的 `skills`、`lib/rpc-manifest.js` 的 `skillsAdmin` 命名空间、`lib/index.js` 的挂载与描述符）。官方 `ui-skill` 已经在会话侧给出 `/` 触发与调用卡片，而插件这份只读清单的增量只剩「把三层作用域合并成一张表」——为它维持一个 33 KB 宿主服务、一套三作用域 lease 读取和 47 条文案不划算。设置里从此只有九个面板，`panels` 开关的面板 id 从 10 个减到 9 个（旧配置里的 `skills: 'on' | 'off'` 会在挂载期报错）；RPC 面随之收到 79 方法 / 12 命名空间，strict wire 78 → 77。`ctx.skills` 与 `agentPresets.acquireScope` 的宿主能力本身不受影响，只是本插件不再消费。


- **「子智能体」页签整体移除**（客户端面板模块、宿主侧 subagentAdmin 服务与工具名种子模块，以及 `src/client/native-coverage.js` 的对应行、`lib/panel-ids.js` 的 `subagents`、`lib/rpc-manifest.js` 的 `subagentAdmin` 命名空间、`lib/audit-log.js` 的审计行、`lib/index.js` 的挂载与描述符）。官方 `ui-settings-subagent` 已覆盖这条邻域（深度 / 容量 / 模型），插件再维护一份具名委派实例 + persona + 工具约束 + CLI 后端的**编写侧**面板不划算：它带来 13 个 RPC 面、一个 150 KB 级的宿主模块和一套只有它用的表单控件。设置里从此只有十个面板。
  随之收敛：`panels` 三态开关的面板 id 从 11 个减到 10 个（**旧配置里的 `subagents: 'on' | 'off'` 会在挂载期报错**，这正是"写错必须响亮失败"的既有约定）；`ctx.subagents` 宿主服务本身不受影响（工作流引擎仍以它为硬依赖，缺了才降级）；只被该面板使用的 Picker 组件、`.sa-picker*` / 段式页签样式与 140 条 i18n 文案一并删除，其中 `.tabs` / `.tab` / `.form` / `.form-actions` / `.field` 这些**其它面板也在渲染**的共享配方迁到 `src/client/styles.js` 的统一表并重新挂根。子智能体相关的三个 verify 脚本与它们在 `run-gate` 里的步骤删除。

[1.38.0]: https://github.com/deepseek-ai/dsh-plugin-admin/compare/v1.37.0...v1.38.0
[1.37.0]: https://github.com/deepseek-ai/dsh-plugin-admin/compare/v1.36.0...v1.37.0
[1.36.0]: https://github.com/deepseek-ai/dsh-plugin-admin/compare/v1.35.0...v1.36.0
[1.35.0]: https://github.com/deepseek-ai/dsh-plugin-admin/compare/v1.34.1...v1.35.0
[1.34.1]: https://github.com/deepseek-ai/dsh-plugin-admin/compare/v1.34.0...v1.34.1

## [1.34.1] - 2026-10-30

同名会话删不掉、删完还赖在「未分组」：宿主半挂载前就已经在线的会话不再只能靠重启 dsh 才能删除，删掉的会话也不会以「未分组」残影留在侧栏。

### Fixed

- **在线但未捕获 `AgentHandle` 的会话：从存活 agent 重建 teardown 后直接删除**（`lib/session-admin.js`）。捕获表只拿得到宿主半挂载**之后** `agents.create()/resume()` 返回的 handle；挂载前已存在的会话在注册表里有一个真 agent 却没有 handle，旧实现只报 `is live but its agent handle was not captured … restart dsh, then delete` 并拒绝——在运行中的桌面应用里这是死路，两条标题相同的会话因此永远清不掉（宿主审计日志里能看到同一 id 被反复拒绝）。
  现在 `recoverLiveAgentHandle` 用 dsh 自己的 teardown 顺序重建 handle：`agent.cancel({kind:'disposed'})` → `await agent.whenIdle()` → `await agent.scope.dispose()` → 对 `agents`/`sessions` 两个注册表各做一次 `detachEntered(store.get(id))`。最后一步才让会话不再「在线」，其 `agent/disposed` / `session/disposed` 边同时让 JSONL 后端关掉 writer（`session/disposed` → `writer.close()`），把跨进程写租约交给随后的删除——正是 `acquireDeleteWriteLease` 已有的 fire-and-forget 重试路径。所有原语（`agents.get/store/detachEntered`、`sessions.store/detachEntered`、`agent.cancel/whenIdle/scope.dispose`）都做特性探测，且只有排空与 scope 释放都成功后才 detach：老宿主或不肯 quiesce 的 agent 仍退回原来的重启提示，绝不会在 agent 还在跑时把条目从注册表抹掉。

- **删除成功后会话不再以「未分组」残影留在侧栏**（`src/client/impl.js`、`src/client/panels/sessions.js`）。宿主删除时会把该会话从所属工作区的记账里 detach 掉，而浏览器半的会话列表若还留着这一行，`groupByWorkspace` 就只能把它渲染成「未分组」——正是「删掉的会话被移到未分组」的成因。旧实现只在 `apply()` 时**一次性捕获** `ctx.get('sessions')` 再调 `refresh()`：本插件客户端 `inject` 是 `['slots','connection']`，`apply` 可能早于宿主把 `sessions` 提供出来，捕获为 `null` 之后整个页面生命周期都不会再刷新；即便捕获成功，也只等一次往返拉取。
  现在改为**在删除那一刻**重新解析服务（晚到的服务、或重挂后的新实例都能拿到），并先调用宿主自己的客户端移除动词 `handleSessionRemoved(sessionId)`（`dsh-api-session-controller` 的 `client/sessions/manager.ts`：`api-session/removed` 帧走的就是它），把该行从 `summaries` 里移除并标脏，侧栏立刻重渲染、不再往「未分组」掉；`refresh()` 仍随后发起作为权威对账，宿主客户端没有该动词时它也是唯一兜底。单删、批量删除、面板删除三条路径都走这一个函数。

**验证**：`check:types` / `check:lint` 干净，入口包仍在 150 KB 预算内；`host-check` 新增「未捕获 handle + 宿主暴露 teardown 原语 → 重建后删除成功」块（断言 teardown 顺序为 cancel → whenIdle → scope.dispose → agents.detachEntered → sessions.detachEntered、日志目录被删、两个注册表条目清空），原有「无原语 → fail closed」用例不变；`self-check` 新增两条断言（菜单注入面携带 `forgetSession`；确认删除后 `handleSessionRemoved` 恰好收到该 id 且列表被对账），并让 `ctx.get('sessions')` 在删除时而非挂载时解析；`repro-delete-session` 增至 7 个场景（新增可重建路径，并补上缺失的 `ctx.inject` 桩让该诊断脚本重新可跑）；`docs/COMPAT.md` 与 `docs/ARCHITECTURE.md` 记录新路径，顺带修正两处早已漂移的行锚（`closeSession` 与全文检索 `error.code`）。

## [1.34.0] - 2026-10-30

侧边栏两个「…」菜单各补一项：会话行菜单的删除项有了图标，工作区行菜单在「删除工作区」下方多了「打开工作目录」。

### Added

- **侧边栏工作区行「…」菜单：`打开工作目录`**（`src/client/workspace-menu.js`）。上游 `ui-workspace` 的
  工作区行菜单是第一方硬编码（`ProjectRowItem` 里只有 rename + delete），**没有 slot 可注册**，所以这是本插件
  唯一一处 DOM 注入。它只认结构、不认文案：点中 `[data-row-key="workspace:<id>"]` 即取 `<id>`
  （`groupByWorkspace` 传的就是 `workspace.workspaceId`）→ 等 1 秒内**新出现**的 `[role="menu"]` 把
  「打开工作目录」追加到末行（即「删除工作区」下方）→ 目录由宿主侧 `workspaceAdmin/list` 按 id 解析、
  再走带 `assertRevealablePath` 闸门的 `fsAdmin/reveal`。全程不读菜单文案、不做几何反推、不做标题模糊匹配
  （这三样正是旧 `setupMenuInjection` 会认错对象的成因）；会话行是兄弟节点，`closest` 拿到的是
  `session:` 键，因此永远不会误触发。

### Changed

- **侧边栏会话行「…」菜单的 `删除会话` 补上图标**：走 `MenuItemButton` 的 `icon` 槽（宿主自己的
  `IconTrashOutlineRegular`，与 置顶/重命名/分支/归档 同一套 16px 线框图标），不再是一条纯文字行。
  图标按名导入且 `typeof` 特性探测：图标集是按宿主版本演进的命名导出，老宿主没有该导出时降级为「无图标」，
  而不是把 `undefined` 当组件类型交给 React。

**验证**：`check:types` / `check:lint` 干净；`build:client` 通过且入口包 149.4 KB（150 KB 预算内）；
`self-check` 新增「工作区行菜单：按行 id 注入、路径由宿主解析、会话行不会触发」与反向用例（会话行不注入）；
`verify-client-hygiene` 12 pins（新增第 12 条钉住本 DOM 钩子的识别链：只认 `data-row-key`、只经
`workspaceAdmin/list` + `fsAdmin/reveal`、代码里不得出现 `aria-label` / 菜单文案比较 / 几何反推）；
`verify-i18n` 909 call sites / 909 entries（新增键 `打开工作目录`）；`verify-doc-claims` 与
`verify-line-anchors` 通过。

## [1.33.5] - 2026-10-29

`v1.33.4` 的 tag 指向只含第一半修复的提交，其 Release 红在 `host-smoke`；本轮把第二半（真正让设置入口
点得开的那一步）作为新版本发出。旧 tag 不移动（已推送的 tag 不可改写）。

### Fixed

- **账号菜单触发器被 rc.4 新增的侧边栏 `More` 抢走**（v1.33.4 的 Release 就红在这里）：
  `更多`/`More` 原先是账号菜单的「登出态兜底」标签，rc.4 给侧边栏加了同名 `More` 按钮，兜底便命中了它，
  点开的是侧边栏菜单（`New session | Collapse sidebar | Plugins | …`），其中没有「设置」行，
  于是报「account menu click=true, no 设置/Settings row appeared」。账号菜单触发器在各版本都带
  aria-label，因此删掉这个模糊兜底，只认 `账号菜单`/`Account menu`。
- **首启声明在账号菜单点击之前没关**：`继续`/`Continue` 覆盖窗口并吃掉点击。原先只在重试循环里关，
  rc.4 上声明还盖着时点击就被它吃掉；现提到账号菜单点击**之前**。

**验证**：CI 全绿（`ubuntu` / `windows` / `seam-matrix` / **`host-smoke`** 四 job 全 success，
后者在真实 dsh 0.2.1-rc.4 上打开了设置对话框并渲染出本插件的 `用量仪表盘` / `自动化` 面板）；
`verify-menu-injection` 5 → 7 checks（新增「设置行按包含匹配 + 多容器」「账号菜单只认精确 aria-label」两条钉住）；
`npm test` 全 45 步通过（`DSH_CHECKOUT` 指向 `dsh-v0.2.1-rc.4`）。

## [1.33.4] - 2026-10-29

验证基线 dsh **0.2.1-rc.4** 上的真实宿主冒烟修复（1.33.3 只改了 pin 与文档，这一步才暴露真问题）。

### Fixed

- **`smoke:real-host` 在 rc.4 上打不开设置对话框**（CI `host-smoke` 唯一失败项）：脚本原先按
  「`role="menuitem"` 且 textContent **以** 设置/Settings **开头**」定位那一行。dsh 0.2.1-rc.4 给菜单行加了
  前置图标与快捷键徽标（`MenuItemButton` 现在渲染 icon + label + `ShortcutKeys`），行内文本不再保证以标签开头；
  同时菜单可能 portal 到侧边栏子树之外。改为**包含匹配**并接受 `menuitem`/`button`/`role=button` 三种容器；
  失败时把当前可见的前 24 行文本打进 CI annotation，让上游再改菜单样式时能从日志直接定位，
  不必再开本地浏览器复现。另加一条源级守护钉住这个形态（`verify-menu-injection` 5 → 6 checks），
  防止后续把匹配改回前缀式。
- **同一处第二个原因：点错了菜单**（v1.33.4 首版仍红）：上面的诊断输出证明点击打开的是**侧边栏菜单**
  （`New session | Collapse sidebar | Plugins | …`）而不是账号菜单——`更多`/`More` 曾是账号菜单的
  「登出态兜底」标签，而 rc.4 给侧边栏加了同名 `More` 按钮，于是兜底命中了它，那个菜单里自然没有「设置」行。
  账号菜单触发器在各版本都带 aria-label，因此**删掉 `更多`/`More` 这个模糊兜底**，只认
  `账号菜单`/`Account menu`；并把首启声明（`继续`/`Continue`）的关闭提到账号菜单点击**之前**
  （原先只在重试循环里关，rc.4 上声明还盖着窗口时点击就被它吃掉）。这条也加了源级守护（6 → 7 checks）。

**验证**：`npm test` 全 45 步通过（`DSH_CHECKOUT` 指向新基线 `dsh-v0.2.1-rc.4`）；
`verify-menu-injection` 5 → 7 checks（新增「设置行按包含匹配 + 多容器」「账号菜单只认精确 aria-label」两条钉住）；
`verify-doc-claims` 45 steps / 5 static gates 全过（含「CI 的 dsh pin 与 COMPAT 基线一致」）；
`integration-check` 在新基线与支持下限 `dsh-v0.1.7-rc.2` 上各 **153 contracts** 通过；
`verify-client-hygiene` 11 source pins 不变。`smoke:real-host` 需全局 dsh CLI（本机无该命令），
本轮的菜单选择器修复由 CI 的 `host-smoke` 验证。

## [1.33.3] - 2026-10-29

验证基线由 dsh **0.2.1-rc.2** 上调为 **0.2.1-rc.4**。这一轮是**零代码适配**——探针与插件都不需要改，
只把 pin、文档与 CI 的安装目标对齐到新基线。

### Changed

- **验证基线 dsh 0.2.1-rc.2 → 0.2.1-rc.4**：`docs/COMPAT.md` 头部、两份 README 的徽章、
  `ci.yml` / `release.yml` / `seam-early-warning.yml` 里的 checkout pin 与 `npm install -g @deepseek-ai/dsh@…`
  一并提到 rc.4（`verify-doc-claims` 第 14 项把 workflow pin 与 COMPAT 基线绑定，四处漏一处就红）。
  选 rc.4 而非更新的 `0.2.1-rc.5` / `0.2.2-alpha.2`：rc.5 在 npm 上只是 `next` 且**没有 git tag**，
  alpha 不宜作基线；`latest` 仍指向 rc.2，rc.4 是「有正式 tag + 已发布」的最新一档。

### 为什么这一轮不需要改代码

rc.2 → rc.4 共 15 个提交，主要是 UI 提示框、ACP/MCP stdout 诊断与侧边栏导航定制，**没有触碰插件依赖的接缝**：

- 会话行菜单 slot（`sidebar.workspaces.session.menu.item`）与 `menuOpenState` hook 契约未变
  （`ui-workspace/src/client/contract/slots.ts` 逐字比对一致），导航改动只落在 `navigation.ts`；
- 153 条接缝契约在 rc.4 上**全绿**，说明前两轮把探针改成「按语义匹配」而非字面拼写之后，
  rc 档之间的小版本滑动不再制造假红——这也正是那次修复的收益。

**验证**：`npm test` 全 45 步通过（3m56s，`DSH_CHECKOUT` 指向新基线 `dsh-v0.2.1-rc.4`）；
`verify-doc-claims` 与 `integration-check`（新基线 + 支持下限各 153 契约）全过。

## [1.33.2] - 2026-10-29

发版管线的两处「红点其实是假红」收口，外加一条能提前抓住 v1.33.0 那类缺陷的守护。

### Added

- **类名必须有样式的守护**（`scripts/verify-client-hygiene.mjs` 第 11 条）：扫出所有
  `className: 'x'` 字面量，要求每个名字在 `src/client/styles.js` 里真有 `.x` 规则（宿主原子自带的
  `input` / `check` 等按显式白名单豁免）。v1.33.0 的勾选条四个类名只存在于渲染代码、样式表里没有，
  而当时**没有任何一道门检查这件事**——这条守护就是补那个洞。加上它当场就抓到一个漏网类名 `btn`
  （懒加载占位符的「重试」按钮，见下）。

### Fixed

- **懒加载占位符的「重试」按钮没有任何样式**：`impl.js` 的 `className: 'btn'` 在样式表里查无此规则，
  按钮只有内联 `marginLeft`，裸渲染成默认按钮。它位于**面板挂载失败之后**，此时 `[data-dsh-admin-section]`
  祖先根本不存在，所以规则不能带作用域前缀——与 `.dsh-admin-toast` 同理改为全局规则，自带边框/内边距/悬停态。
- **Release 的 registry 等待会因 CDN 传播慢而假红**：v1.33.1 的 `smoke-published` 卡在
  「Wait for the registry to serve the published version」，而包本身**已经发布成功**
  （`npm view dsh-plugin-admin version` → `1.33.1`）。原实现是 5 分钟硬上限（30×10s），
  把「CDN 慢」判成了「发版失败」。改为 15 分钟预算（90×10s），并在超时时明确写出
  「publish 这一步已成功，这是 CDN 传播问题而非坏包」+ 可重跑指引。

**验证**：`npm test` 全 45 步通过（4m15s，`DSH_CHECKOUT` 指向 pinned 基线 `dsh-v0.2.1-rc.2`）；
`verify-client-hygiene` 10 → 11 source pins（新增类名覆盖检查，并修掉它抓出的 `btn`）；
`verify-i18n` 908 调用点 / 908 词条；构建产物已重建、`build-client --check` 一致。

## [1.33.1] - 2026-10-29

v1.33.0 的发版收口轮。v1.33.0 的 tag 已推送，但 **Release 与 CI 都红了**（`publish` 在
`Run self-check + host-check` 失败、`Publish to npm` 被跳过），npm 上并没有 v1.33.0。
本轮修掉阻塞发版的原因，并补上 v1.33.0 引入的三处缺陷。旧 tag 不移动（已推送的 tag 不可改写），
发新版本号重新走一遍发布。

### Fixed

- **`integration-check` 两条探针写死了比基线更新的上游拼写**，导致 CI 与 Release 自 v1.32.0 起持续红：
  `cachedSnapshot` 的投影键过滤器在 `dsh-v0.2.1-rc.2`（CI 基线）里是内联
  `readonly Extract<keyof SessionProjectionMap, string>[]`，探针只认别名 `ProjectionKeySelection`；
  `webServer.register` 在基线上收 `WebRoute`，探针只认更新版才有的 `WebRoute | WebResourceRoute`。
  两处**功能上都兼容**（`keys` 仍可选、插件只传 `WebRoute`），改为按语义匹配而非字面串匹配；
  对更新版 checkout 仍能报出真实漂移（探针未被放空）。
- **`host-check` 断言全过后不退出**：usage-ledger sweep 等探针留下的定时器/handle 让进程一直等，
  gate 该步挂到 runner 超时，读起来像「host-check 跑不完」。断言阶段结束后显式 `process.exit(0)`，
  本机 15.3s 正常结束。
- **`seam-matrix` 的支持下限行必红**：该 job 除基线外还探 `dsh-v0.1.7-rc.2`（docs/COMPAT.md 声明的下限，
  是硬门而非预警），而三组探针只认 0.2.x 形态——下限里 `persona`/`toolFilter` 仍是合法字段、
  `engines.dsh` 分支尚未引入、`tool-session-query` 还住在 `packages/session-query/`。改为按「该版本正确的形态」
  判定：两组合约各自接受新/旧两种拼写，包路径走 `files` 多候选。基线 153 条与下限 153 条同时通过；
  用篡改签名的副本验证探针仍会立刻报错（未被放空）。
- **历史会话勾选条无样式**：`selection-bar` / `selection-text` / `selection-actions` / `card-select`
  四个类名没有 CSS，新加的「已选 N / 总数 + 全选」条裸奔；按 `.bulk-bar` 同族配方补齐（选中时文字转为
  主色），并给卡片复选框加 `flex: none` 对齐。
- **勾选状态不随筛选收缩（误删风险）**：切到「在线」等筛选后，看不见的会话仍留在选中集，点「删除已选」
  会删掉当前不可见的会话。改在 `patchSession` 这个唯一状态漏斗里按「当前投影」裁剪选中集，
  筛选/搜索/刷新任一路径都会自动丢弃不可见项。
- **「删除已选」确认条说的是「当前筛选」**：`scope: 'selected'` 复用了通用分支，文案描述的集合比实际
  计划更大。改为独立文案「确认删除已勾选的 N 个会话？此操作不可撤销」。

**验证**：`npm test` 全 45 步通过（3m44s，`DSH_CHECKOUT` 指向 pinned 基线 `dsh-v0.2.1-rc.2`）；
`self-check` 断言 430 → 435 checks（新增「全选 → 切筛选 → 勾选自动收缩 → 删除已选消失」用例及配套断言）；
`verify-i18n` 908 调用点 / 908 词条。

## [1.33.0] - 2026-10-28

会话管理两处收口：历史会话获得精确批量删除，会话标题右键的「删除会话」换成不会骗人的确认层。

### Added

- **历史会话逐个勾选 + 精确批量删除**（`src/client/panels/sessions.js`）：每张会话卡新增复选框，筛选区出现
  「🗑 删除已选 (N)」与「取消全选」，列表顶部新增「已选 N / 总数」状态条与「全选」。删除计划按会话真实状态分流
  （在线走 `closeSession` 先关停 agent，已结束/已归档走 `deleteSession`），与既有「删除当前筛选」「整个目录」
  共用同一串行批量通道和二次确认条；批量完成后自动清空勾选，不留幽灵 id。

### Changed

- **右键「删除会话」改为单击弹确认层**（`src/client/impl.js`）：旧的「首点武装 → 4 秒内再点」被替换为挂在
  `document.body` 的模态确认层。确认层显示会话标题、明示不可撤销、注明在线会话会先关停 agent；`Enter` 确认，
  `Esc` / 背景 / 「取消」关闭，焦点默认落在「取消」并在关闭后归位。弹层自带样式（面板 CSS 未必已注入——右键删除
  可能是全新会话里的第一个操作）、单实例、不依赖壳层 `Modal` 原子的 props 契约。

### Fixed

- **4 秒静默超时让「第二下只是重新武装」**：用户读完警告再点，旧实现把这一下当成新的武装，表现为「点了没反应」。
  确认层没有定时器，不存在该状态机。
- **菜单选中即关闭时永远删不掉**：武装状态原本存在菜单项组件的 React state 里，壳层若在选中后关闭菜单，
  组件重挂载会清零，第二下永远只重新武装。确认层在 `document.body`，不受菜单生命周期影响。
- **单个删除后健康报告缓存残留**：`deleteSession` / `closeSession` 成功后从 `healthBySession` 移除该会话条目。
- **被另一实例占用时的报错不可操作**：宿主以写租约拒绝删除时，toast 追加「请先在那边关闭它，或关掉那个实例后再删」。

**验证**：静态门（types / lint / 构建漂移 / 文档声明 / 行锚点）与 `verify-i18n`、`verify-menu-injection`、
`verify-client-hygiene`、`verify-overlays`、`self-check` 全过——`self-check` 的会话行菜单用例重写为断言
「弹层挂载、带出会话标题、确认后才发 RPC、取消不发 RPC」；`verify-i18n` 907 调用点 / 907 词条持平
（删掉旧武装文案的孤儿键、补齐新键）。`host-check` 与 `integration-check` 本轮未跑（前者当时会挂到超时、
后者对基线报漂移），这两步的修复见 [1.33.1]。

## [1.32.0] - 2026-10-26

N-14/N-15 收口。结论是**不批量 token 化**，但这次是**量化后**的决定，不是「本轮没能力」。
v1.29.0 跳过这件事的理由（「状态色换 token 会改浅色色相，而本轮没有截图回归能力」）方向对但不可复核；
本轮补上截图能力并把那条判断算了出来。

### Added

- **截图基线**（`scripts/screenshot-panels.mjs`，`npm run screenshots`，中等）：
  起真实 web profile + headless Chromium（原生 CDP，零依赖），逐面板 × 亮/暗两套主题截图到 `.screenshots/`。
  这是**采集器不是闸门**：没有入库基准图，字体/渲染差异会让像素闸门 flaky；升级成闸门需要先定基准图放哪。
  实现上踩了三个 shell 的坑，都按 `smoke-real-host` 已记录的做法修：`dsh <profile> --port 0 --no-open`
  （`dsh --profile X web` 会被拒：`too many arguments`）、必须打开**带 launch token 的 URL**、
  设置对话框要「账号菜单 → 设置行」两次点击且先关掉首启声明。另外 CDP 的 `sessionId` 必须是顶层字段，
  塞进 `params` 会让浏览器回 `'Page.enable' wasn't found`。

### 实测后决定不做（附完整数据）

- **裸色值批量 token 化（N-14）**：普查口径先校正——322 处十六进制字面量里 **168 处位于 `var(--token, <fallback>)` 的兜底位**，
  那是正确写法不是债；真正无 token 的裸值 **161 处**。三条各自独立的理由否掉批量替换：
  1. **没有语义正确的 token**：裸值绝大多数是「实心徽章」的固定底色 + 固定白字（`.danger-solid` `#b91c1c`+`#fff`、
     `.tag.plugin` `#15803d`+`#fff`、toast `rgba(16,185,129,.95)`+`#fff`）。上游只有 `state-*-primary/secondary/tertiary`
     这类**文字色**与 `*-tertiary` 浅填充，**没有**「状态容器底色」别名。
  2. **只换字色会让深色主题崩掉**：唯一字面值精确相等的候选是 `--dsw-alias-label-primary-foreground`
     （浅 `rgb(255,255,255)` / 深 `rgb(15,17,21)`）。WCAG 实测：28 处 `#fff` 换成它后，深色主题下
     「字/底」对比度 **7/7 全部下降**，5 处跌破 4.5（`#b91c1c` 6.47→2.92、`#991b1b` 8.31→2.27、
     `#1d4ed8` 6.70→2.82、`#6d28d9` 7.10→2.66）——**从可读变不可读**。
  3. **`#ef4444` 与 `state-error-primary` 不等值**：浅色下后者是 `rgb(236,19,19)`，替换即改色相。
- **深色主题（N-15）不是缺陷**：实心徽章的「字/底」对比度在两套主题下**相同**（6.47/8.31/5.02/6.70/7.10，全部 ≥4.5），
  因为字与底都不随主题移动——这是自洽，不是 bug。徽章与页面底色的对比度在深色下确实下降（1.89–3.13），
  但那是图形边界而非文字可读性，色块本身仍清晰可见。`--dsw-alias-*` 已自适应，插件只补 token 表达不了的两处
  （原生控件 `color-scheme`、工具栏投影），维持现状。

**将来重做的前提写在 `docs/COMPAT.md`**：上游若提供「状态容器」别名（如 `state-error-container`），
才能把徽章底色 + 字色**成对**迁移；只改一半就是本轮算出来的那次对比度崩塌。

### 说明

- 本轮新增两个脚本（`screenshot-panels` / 上一轮的 `smoke-degraded-host`）都不进 `npm test`：它们要真实 dsh + 浏览器，
  属于「重量级但承重」的独立闸门。`smoke:degraded-host` 已接进 CI，`screenshots` 按需手动跑。

## [1.31.0] - 2026-10-26

第三轮：把上一轮清单里剩下的五项收口。两项做完，两项**实测后决定不做**（理由在下面，不是搁置）。

### Changed

- **插件安装/卸载/启停委托给宿主的 `ctx.pluginManager`**（新增 `lib/plugin-manager-bridge.js`，`lib/plugin-admin.js`，重要）：
  三个写动词（`install` / `remove` / `setEnabled`）在 `pluginManager` 在场时改由宿主执行——它有自己的 pinned package manager、
  自己的兼容闸门、自己的 build-script 审批流，以及比我们更细的结果模型（`ChangeResult.application`：
  applied / restart-required / overridden / failed / cancelled）。**没有** manager 的部署（`sdk-minimal`、headless）继续走原有
  pnpm + profile-patch 路径，所以 C-2/C-3/C-8/C-9 那四类风险在**委托路径上**不再承重，而在回落路径上原样保留。
  **极性**是这里最容易错的地方：我方 RPC 说 `disabled: boolean`，宿主说 `setBundleEnabled(name, enabled)`——写反会让
  每一次开关静默取反，因此单独加注释并单独测试。委托前**我方拒绝规则仍然先跑**（operand 白名单、install-script 策略、
  「内置组合层不可卸」），宿主不会替我们执行这些面板规则。
  `host-check` 的委托断言 0 → 12 checks：manager 在场时真的被调用、极性正确、`failed` 抛错、`overridden` **不**抛错（那是要展示的事实）、
  无 manager 时回落且真的写了 disable 行；并用**极性负控**（把 `disabled !== true` 改成 `=== true`）确认测试会红。

### Fixed

- **委托 `setEnabled` 后 `pluginAdmin/list` 读不到禁用状态**（`lib/plugin-admin.js`，重要；**由 `smoke:real-host` 抓到，自建闸门全绿**）：
  两套机制读的是两个不同的地方——本插件一直靠 profile patch 的 `disabled: true` 行表达禁用，
  而宿主的 `setBundleEnabled` **不碰 patch**，它把 bundle 从 `package.json` → `dsh.profile.bundles` 里加/删
  （`plugin-manager/src/index.ts:1122-1141` `selectBundle`）。于是委托后 `setEnabled` 回 `applied`，
  而 `list()` 仍报 `disabled: false`——面板会显示一个刚被禁用的插件「仍然启用」。
  `listLayers()` 现在**同时**读两个真相源（patch 的 disable 行 + profile 的 selection 列表），
  `disabled` 取两者之或，并新增 `disabledBy: 'patch' | 'host-selection' | null` 让面板能说明是哪种机制生效；
  候选行也改为「依赖 ∪ 选择列表」，这样宿主禁用的 bundle 仍留在列表里而不是消失。
  `smoke:real-host` 那条断言同时被修正：它原本硬性要求「patch 里出现 `disabled: true`」，把**实现细节**当成了契约，
  而委托路径根本不写 patch。现在断言的是**结果**（产品自身读路径报告 disabled）再点名实际机制——
  真机输出直接显示 `bundle removed from dsh.profile.bundles (host pluginManager path)`，既证明委托生效，也不放过回落路径的回归。
- **`check-matrix` 的预警档不再失败**（`scripts/check-matrix.mjs`、`.github/workflows/ci.yml`、`seam-early-warning.yml`，重要）：
  `docs/COMPAT.md` 一直把 `master` 档称为「预警行：例行重构应当通过，契约变化必须先在这里响」，但实现里**任何漂移都 hard fail**。
  这正是 v1.29.0 审计自己批评过的「恒红的闸门等于没有闸门」：例行上游改动会让每日预警长期变红，真正的契约破坏就淹在噪声里。
  新增 `DSH_EARLY_WARNING`（默认匹配 `.dsh-main`）：命中的 checkout 漂移**报告并计数，但不让整次运行失败**，基线与支持下限仍然决定成败。
  默认标记**只取目录名、绝不取仓库名**——匹配 `deepseek-harness` 会把本地基线 checkout 也降级成预警，真实漂移就不再失败。
  实测：`.dsh-main` 漂移 → exit 0 且打印预警；同一漂移放在非预警路径 → exit 1。
- **CI 的 dsh pin 与文档基线对齐，并加闸门防复发**（`.github/workflows/*.yml`、`scripts/verify-doc-claims.mjs`，重要）：
  审计 `ci.yml`（此前从未被读过）发现三处真实不一致：`host-smoke`、`release.yml` 的 `smoke-published`、
  `seam-early-warning.yml` 都还装着 `@deepseek-ai/dsh@0.2.0-rc.1`，而声明的验证基线早已是 `0.2.1-rc.2`。
  这是最糟的漂移形态：流水线在验证一个**文档已不再声称**的版本，而支持下限那一档根本没人跑。
  三处 pin 全部对齐，并新增 `verify-doc-claims` 第 13 → 14 项检查——**扫描 workflow 里的 `@deepseek-ai/dsh@X` 与 `ref: dsh-vX`，
  要求等于 COMPAT 的验证基线（或支持下限）**。负控已验证：把 pin 改回 rc.1 立刻红。

### Added

- **降级宿主的真机验证**（`scripts/smoke-degraded-host.mjs` + CI 步骤，重要）：README 承诺「缺服务逐面板降级，绝不整插件不加载」，
  而在此之前**所有**闸门都在服务齐全的 ctx 上验证它（host-check 塞桩、self-check 用 jsdom、smoke 跑完整 web profile）。
  v1.29.0 的教训正是这一层缺失：`inject=[]` 让整条 RPC 面静默消失，45 步自建闸门全绿，只有真宿主能看见。
  新脚本在 **sdk-minimal**（其 patch 自述「this insert is the complete Cordis tree」，确实不含 typert / subagents / commands / shell）
  上装本插件并启动，断言：插件挂载、缺服务集合被报告、无裸 `TypeError`。
  **关键是正控**：脚本会另建一个只含坏行的 profile，先证明「宿主**会**报告无法激活的行」——否则 sdk-minimal 安静启动这件事
  根本不能证明我们的行挂上了。实测 11/11 通过。
  顺带：本机 `npm run smoke:real-host` 实测 **32/32 通过**（dsh `0.2.1-rc.2`），该路径此前被记为「从未跑通」，现已证实可用。

### 实测后决定不做（附数据，不是搁置）

- **面板 chunk 拆分（N-4）**：用 esbuild 实测，单 chunk 现为 **499.6 KB**；按 12 个面板拆开后每个都要内联
  `context.js` + `shared.js`，合计 **1201 KB**，重复 **701.5 KB**；即便把共享代码抽成独立 chunk，12 个合计仍 **367.8 KB**。
  首次打开成本确实从 499.6 KB 降到 75.7 KB + 单面板（80–165 KB），但**总下载量上升**，且要改 loader 契约
  （chunk 之间**不能**同步 `require` 兄弟 chunk：`system.ts:47` 的 chunk id 是 owner 限定的，`:328-338` 的同步 `require`
  只认种子表与已 materialize 的模块）、构建脚本与全部测试夹具。**这是权衡而非纯收益**，应作为独立决策。
- **i18n 字典分片（N-6）**：字典确实是入口包体积的主因——137 KB 里 **89.1 KB（65%）** 是 `I18N_EN`。
  但它**必须**在 `apply()` 时就注册进 `ctx.locale`（`installLocaleRuntime` 调 `locale.register(ns, { zh, en })`），
  否则英文环境下**面板标题在启动那一刻就会回退成中文源串**——正是 v1.29.0 修掉的 B-2 竞态。
  所以它不能延迟加载；上一轮「字典随 chunk 分片」的建议**在架构上不成立**，本轮撤销。

## [1.30.1] - 2026-10-26

自查轮：v1.30.0 的让位粒度改动只做了一半，本版补齐并加闸门防复发。详见下方 v1.30.0 节末尾的「v1.30.1 自查轮」。

## [1.30.0] - 2026-10-26

第二轮对照上游的收口（`analysis/00-SUMMARY.md` 之后的复核：`deepseek-harness` HEAD `22ddee3792`，rc.3 之后 1533 个提交）。
主题是**「覆盖」不等于「等价」**：v1.29.0 的让位表把任何探测命中都当成整页被官方取代，于是三处官方只覆盖了一半的地方，
插件把上游**根本没有**的功能一起交了出去；其中 `automation` 那一处是功能消失，不是重复。

### Changed

- **让位粒度从「面板」改为三档（`scope`）**（`src/client/native-coverage.js`、`src/client/impl.js`、`src/client/panels/context.js`、`src/client/panels/automation.js`，重要）：
  每一行现在声明命中之后让出什么——`panel`（官方页就是等价管理页，整页不注册）、`tabs`（官方只覆盖列出的页签，面板照常注册）、
  `none`（官方有相近面但不等价，全部保留并在挂载日志里记一条）。导入期对未知 `scope` 与空的 `tabs` 失败大声报错，
  `self-check` 用「官方 schedule 在场 → automation 仍注册」等 6 条断言钉住粒度。
- **三行的结论随之修正**：
  - `automation` → `tabs: ['cron']`。`ui-schedule` 是宿主级任务页（`schedule/catalog` 读全量 Host reminders + cron 编辑 UI），
    只覆盖「定时任务」这一页；**Webhook 入站与工作流上游没有任何页面**（`packages/hooks`、`packages/mcp` 连 `src/client` 半都没有），
    旧行为会让装了官方任务页的用户永久失去这两项，且无任何提示。
  - `subagents` → `none`。官方 `plugins.item/subagent` 卡只配深度/容量/模型；插件做的是编写侧（具名委派实例 / persona / 工具约束 / CLI 后端）。
  - `webSearch` → `none`。官方 `plugins.item/web-search` 卡只配官方 provider；插件做的是 provider 装卸与切换。
- **`engines.dsh` 补上界：`>=0.1.7-rc.2 <0.3.0-0`**（`package.json`，重要）：v1.29.0 只补了下界，而上界缺席同样危险——
  宿主闸门一旦看到 `engines.dsh` 就「it decides alone」（忽略 peerDependencies），没有上界等于对未来每个 minor 无条件放行。
  **上界必须带 `-0` 围栏**：实测 semver 7.7.4 在宿主的 `includePrerelease: true` 下，裸 `<0.3.0` 仍放行 `0.3.0-rc.1`，
  即第一个未验证 minor 的候选版正好从这道闸门里走过去。`verify-peer-compat` 新增第 8 项，把「下界 + 上界 + `-0` 围栏」三件事
  连同负向对照（`0.3.0-rc.1` / `0.3.0` / `1.0.0` / `0.1.7-rc.1` 必须被拒）一起钉住。
- **`settings.plugins.tab` 的回退去掉 1200ms 盲等**（`src/client/impl.js`，中等）：旧实现在 tab slot 上注册后等 1.2 秒，
  超时才把页面搬到 `settings.section`——一次可见的位置跳动，且时机是猜的。现在改为「按当前已声明的 slot 决定」+
  `ctx.slots.subscribe` 双向修订（tab 迟到就升级、消失就降级），无定时器、无盲等；`fallbackTimers` 及其清理代码一并删除。
- **首屏体积从「文档目标」变成「构建期断言」**（`scripts/build-client.mjs`，中等）：`ENTRY_BUDGET_BYTES = 150 KB`，
  超限即构建失败并指明「把代码移进面板 chunk」。此前这个目标只活在 CHANGELOG 的一句话里，没人重测（实测 129.7 KB → 现在 134.0 KB）。
  同时 `docs/ARCHITECTURE.md` 里指向面板实现的旧文件路径修正为现在的目录 `src/client/panels/`（闸门要求最新一节点名的路径真实存在）。

### Fixed

- **`host-check` 第二次运行必红**（`scripts/host-check.mjs`，重要）：三处环境相关的脆弱点，都在闸门自己身上，与被测代码无关。
  ① junction 是 reparse point 不是目录，非递归 `rmSync` 摘不掉它，下一次 `symlinkSync` 报 EEXIST —— 首次通过、每次重跑失败；
  改为 `clearJunction()` 用 `unlinkSync` 摘 reparse 点，并把「本机建不出该夹具」按 skip 处理（它本来就有 skip 分支）。
  ② 整树清理会扫到刚创建、删不掉的 junction，改用 link-aware 的 `removeTreeWithLinks()`。
  ③ **账本段依赖「上一轮把 `usage-ledger.json` 删掉了」**：该文件在共享的 `$DSH_HOME` 里，`rmSync` 是否真删取决于环境
  （本仓库曾在拒绝部分删除的 fs shim 下运行），失败时闸门会继承上一轮残留的 14 行并报
  「the sweep records the session it found: 14 !== 1」——一条与插件行为无关的红灯。改为每段一个 `mkdtempSync` 的新 home，
  「空账本」从希望变成断言。
- **`SESSION_QUERY_SEARCH_DISABLED` 的存在性首次被闸门钉住**（`scripts/integration-check.mjs`，中等）：
  会话面板的「一键启用全文检索」横幅只在宿主以这个 code 报错时出现（`lib/session-admin.js:2258` 读 `error.code`）；
  上游改名即横幅永久失效，而那是**死 UI 不是报错**。新增两条探针（声明处 `service-boundary.ts` + 抛出点 `session-query-sqlite`），
  接缝契约 148 → **150**。

### Changed（续）

- **用量数字改用官方 `tokenUsage` 投影，日志折叠降为兜底**（`lib/session-admin.js`，中等）：仪表盘此前靠 `deriveSessionSummary`
  折叠 `assistant/message` 的 usage 算总量——那是宿主 token-meter 已经在做的事的**第二份实现**，两侧任一方改了桶定义或
  扫描帽截断了长会话，数字就会分叉。现在优先读 `sessionProjectionCache.cachedSnapshot(header).values.tokenUsage`
  （`packages/llm/token-meter/src/projection.ts:13`，四个桶与日志 usage 语义相同：`inputTokens` 就是 uncached input），
  投影缺席或尚未记录时仍走原来的折叠。**全零投影不算测量**（= 还没记录），此时回退折叠，避免把会话报成零 token。
  `host-check` 新增三条断言：投影在场时以投影为准、全零投影回退折叠、无投影缓存时走折叠。

- **修正「官方 schedule 是会话级」这个已过时的判断**（`lib/cron-admin.js`、`docs/COMPAT.md`，中等）：
  `cron-admin` 的模块注释用「that package is session-scoped (reminders live and die with one agent, minimum 300s, every-only)」
  解释为什么不用 `ctx.schedule`——这句话现在**已经不成立**：`schedule/catalog` 读的是
  「all active and inactive Host reminders」（`schedule/src/index.ts:307-319`），存储在 `storageDomain`，
  `ui-schedule` 提供宿主级任务页 + cron 编辑，选择器也有 cron。继续照抄会让下一位维护者基于错误前提做决定。
  **真正还成立的差异只有一条**：`create(sessionId, request)` 必须绑定会话（`:256`，`list()` 也按 sessionId 过滤 `:298-304`），
  所以「无会话绑定的任务」确实没有官方路径——这正是本插件 cron 的剩余价值。注释与 COMPAT 矩阵改成这个口径，
  并新增 3 条探针（create 的签名、catalog 的宿主级语义、cron 选择器）：哪天上游把 sessionId 变成可选，
  cron 面板的理由就消失了，探针会立刻指出该重新评估而不是默默保留。接缝契约 150 → **153**。

### Fixed（v1.30.1 自查轮：v1.30.0 自己引入的三处）

发布前对 v1.30.0 的逐项复核发现，让位粒度的改动只做了一半。

- **覆盖结论被冻结在 `apply()` 时点，`scope: 'tabs'` 因此在真实宿主上基本不生效**（`src/client/impl.js`、`src/client/native-coverage.js`，重要）：
  `coverage` 算一次就再没重算过。对 `scope: 'panel'` 的代价是「面板多注册一轮，重载自愈」——可接受；
  但 v1.30.0 把 `automation` 改成 `tabs` 之后，代价变成了**「定时任务页签永远不消失」**，
  因为 `hiddenTabs` 从不更新，而 `impl.js` 里那段「页签翻转就重挂载」的补救逻辑读的也是同一个已冻结的值，
  于是它只会得出「没变」。等于用「整页消失」换来了「页签不消失」。
  **改法**：每行新增 `signals` 字段（探测读了哪些 slot 键），`native-coverage.js` 导出 `COVERAGE_SLOT_KEYS`
  （由表派生、去重排序），`impl.js` 订阅这些键并在变动时 `recomputeCoverage()` + 对账；
  `sameCoverageVerdict()` 保证只有真正翻转才重规划（同 key 上第三方注册不该触发）。
  导入期新增一道闸门：**有真探测却没有 `signals`、或 `signals` 里的键没被 `detect()` 真的读到，直接抛错**——
  「结论被冻结」正是这个 bug 的成因，不允许静默复发。
  验证：`self-check` 的夹具改成可变 slot 表 + 可触发的 `subscribe`，新增两条用例
  （`panel` 行晚到声明必须退场、`tabs` 行晚到声明必须保面板），并做了负控——把订阅改回 no-op 后该用例确实变红。
- **`notes` 生成了但从未被消费**（`src/client/impl.js`，中等）：`resolveNativeCoverage` 自 v1.30 就返回 `notes`，
  注释写「for the mount log」，但全仓没有任何读取。于是一个同时看到我们的 子智能体 页和官方卡片的运维，
  无从得知这种重复是**刻意的**。改为 `reportCoverage()` 统一输出三类结论（让位面板 / 让出页签 / 相近但不等价而保留），
  并让 `self-check` 断言这三条日志都真的写出来（`logger.info` 改为可捕获）。
- **两处文档仍在说「官方 schedule 是会话级」**（`docs/ARCHITECTURE.md:76`、`docs/COMPAT.md`，中等）：
  v1.30.0 只改了 `lib/cron-admin.js` 与 COMPAT 矩阵，漏了 ARCHITECTURE 同一句话；
  且 COMPAT 的「五个真探测里只有两个应当让位」在 `scope` 落地后已变成**只有扩展插件一个**（`todo` 也是 `panel`，
  但原文把 `automation` 算进了让位）。两处都改到与新表一致，并把 `COMPAT` 的「装配时点」风险行更新为「v1.30.1 起已收敛」。

### 说明

- `analysis/` 下的审计与修复记录保持原样（它们记录的是当时的事实）；本版新增的结论写在这里与 `docs/COMPAT.md`。
- 本轮**没有**改动任何 RPC 面（仍 91 方法 / 14 命名空间），所以 `host-check` 的 D1/D2 断言、`rpc-manifest` 与 `rpc-schema` 一字未动。

## [1.29.0] - 2026-10-25

独立审查（4 路并行：宿主接缝 / 客户端接缝 / 打包与安全 / 自检闸门，逐条到 dsh `0.2.1-rc.3` 源码复核）后的修复轮：3 严重 + 6 重要 + 19 中等。

这一轮的主题是**让失明变成可见**。插件的架构选择是"零 `@deepseek-ai/dsh-*` 导入 + duck-type 的 Cordis Context"，代价是任何上游改名都不会编译失败、不会测试失败，只会静默降级；本轮把这条通道逐处接上观测，并让会红的地方真的红。

### Changed

- **`inject` 从 6 个服务的硬依赖改为空数组**（`lib/index.js` + 新增 `lib/host-seams.js`，严重）：Cordis 的数组形式 `inject` 是"全部必需"（`vendor/cordis/src/registry.ts` 的 `Inject.resolve` 把它展开成 name→undefined 的依赖表），六项里少一项 `apply()` 就永不运行。于是 `@deepseek-ai/dsh-sdk-minimal` 这类不含 typert/subagents/commands/shell 的 bundle 上，插件是**整插件静默消失**，而 README 承诺的是"缺服务逐面板降级"。改后所有服务经 `ctx.get()` 可选读，缺一个只让对应面板退场，挂载时用一条 warn 报出缺失集合；只有 typert 缺失时提前返回（没有它就没有任何 RPC 面），并说明原因。
- `assertPersistenceShape()` → `persistenceShapeProblems()`（`lib/index.js`）：不再从 `apply()` 抛出打断挂载，改为返回缺失成员数组，由会话面板在调用点报错。`ctx.baseUrl` 同样改成惰性求值，缺它只影响 profile patch 写操作。
- **文件锁默认从 fail-open 改为 fail-closed**（`lib/patch-utils.js`，重要）：等不到跨进程锁就拒绝这次写并抛 `lockWaitTimeout`（含锁路径、持有者 pid、目标文件与重试建议），显式 `{ onTimeout: 'proceed' }` 才放宽且每锁路径只告警一次。审计链（`lib/audit-log.js`）是唯一显式 opt-in 的调用方：丢一条审计行比丢一次修剪更糟。
- **pnpm 走 profile 的 `packageManager` pin**（`lib/plugin-admin.js`，重要）：不再直接用 PATH 上的 pnpm；缺 pin 时用内置默认 `11.28.5`（对齐 dsh 根 `packageManager`）并告警一次，非 pnpm / 非精确版本仍然报错。
- **`/api` 的参数边界从"只查类型"收紧到有体积上限**（`lib/rpc-schema.js`，中等）：`text` 此前是裸 `typeof value === 'string'`，`json` 只限深度（512）不限宽，于是多百兆的 prompt 正文 / 工作流脚本 / 安装 spec 能穿过 schema 再被写进 JSON store 或交给 pnpm。现在 `text` 上限 1M 字符、`json` 的字符串总量上限 8M 字符，超限时的拒绝信息点明是哪个上限（不是笼统的"类型不符"）。路径 / URL / 安装 spec 的语义校验仍留在各 handler（`lib/workspace-path.js`、`assertPnpmOperand`）——把 `assertRevealablePath` 搬进 codec 会复制一份规则、让 gateway 承担领域知识并改变 91 个方法的失败面，本轮故意不做，作为残余债务写进修复记录。
- `engines` 对齐宿主（`package.json`）：`node >= 24.9.0`（dsh 自身地板），新增 `dsh >= 0.1.7-rc.2`——宿主 `packages/boot/app-boot/src/plugin-compatibility.ts` 只认 `engines.dsh`，且它一旦存在就独自决定、忽略 peerDependencies。CI 去掉 Node 22 lane，checkout pin 从 `dsh-v0.2.0-rc.1` 提到 `dsh-v0.2.1-rc.2`。

### Fixed

- **自检闸门自己没有跟着上游走**（`scripts/integration-check.mjs`，严重）：`npm test` 在这份 baseline+1 的 checkout 上是红的，而 5 条红里有 3 条是探针过时（`packages/core/tools/src/index.ts` 早已变成 barrel 再导出、`cachedSnapshot` 多了可选第二参、webServer 路由表改成了私有前缀表），不是真实漂移。探针改为跟随 barrel 再导出、按参数表断言不变量、只断言公开注册面；148 条契约一条没删，并用 5 个负控变异证明还能变红。
- **会话行菜单不再抓 DOM**（`src/client/impl.js`，严重）：旧实现靠 `aria-label` 找菜单、按菜单矩形几何反推被点的行、用「归档会话」/「Delete workspace」字面量分类、再拿标题模糊匹配反查会话 id——宿主改文案就失效，模糊匹配还可能命中**别的**会话。改为注册官方 slot `sidebar.workspaces.session.menu.item`，owner props 直接带 `sessionId`；上游已有"复制会话 ID"条目，插件同款条目删除以免重复。
- **界面语言不再依赖启动顺序**（`src/client/i18n.js` + `src/client/impl.js`，重要）：改用 `ctx.inject(['locale'], …)` 等语言服务到达再安装，`register()` 失败不再被吞掉；语言开关只调宿主 `locale.setLocale()`，不再私存 `localStorage` 语言键、不再整页 reload，宿主拒绝时给可见提示而不是假装成功。
- **让位探测器从 2 行真 9 行假，补到 5 行真**（`src/client/native-coverage.js` + `docs/COMPAT.md`）：subagents / webSearch / automation 现在按上游真实注册的 slot 探测；其余 6 行上游确实没有等价管理页，保持 false 并在代码与文档两处写明理由。
- 宿主侧散文再也不能引用不存在的老 API：`agentPresets.standingKeyFor`（从未存在，作用域只走 `acquireScope`，`lib/skills-admin.js`）、`settings.installSection`（实际是 `settings.configure`/`describe`，`lib/web-search-admin.js`）、`subagents.start(name, request)`（`dsh 0.2.1-alpha.4` 之后由 `startActivation` 取代，`lib/workflow-engine.js` 的分支据此标注为"旧宿主活路径"而非死代码）、`SubagentCapabilities` 的自造成员（`lib/subagent-admin.js` 的内建 provider 现在只声明上游那四个成员）。
- `cordis.patch.yml` 的插入行 id 从裸 `plugin-admin` 改为带命名空间的 `dsh-plugin-admin`，不再与可能的同名包抢占。
- **win32 的 pnpm 命令行注入面下沉到运行器**（`lib/patch-utils.js` 新增 `assertPnpmArgv`，`lib/plugin-admin.js` 的 `runPnpm` 调用它）：此前安全性等于"每个调用点都记得先 `assertPnpmOperand`"，运行器本身不校验。现在每个非旗标 argv 元素必须在 `PNPM_OPERAND_ALLOWED` 字符集内（`--`/`-` 开头的 pnpm 自己的旗标放行），新调用点绕不过去。今天没有找到注入路径（`%`/`!`/`"`/空白/`& | < > ( )` 本来都被排除），这是纵深防御而非补洞。
- **webhook 入站的信任模型写进文档并定为"不签名"**（`docs/COMPAT.md` 新增「Webhook 入站的信任模型（C-5）」）：静态共享密钥 + 默认仅本机 + 每调用方预算 + 认证失败刹车 + 1 MiB JSON body + 调用方自报 delivery id 去重。不加 HMAC / 时间戳的理由写清（能读 secret 的本地进程本就能直接走 `/api`；远程面默认关闭且应由 TLS 承担；重放被去重集与动作幂等性限制），并留下前置条件：**一旦要开 `webhookAllowRemote`，先补 body 签名与时间戳**。

### Verification

- 自检闸门自身纳入英文 README（`scripts/verify-doc-claims.mjs`）：版本/基线一致性从此覆盖 `README.en.md`，检查项 12 → 13 checks。
- `scripts/verify-service-injects.mjs` 的规则随架构反转：旧的"每个 `ctx.<service>` 直读都必须在 inject 里"变成"inject 必须为空 + 宿主模块不得有直读 + 六个可选接缝都必须真的被读到"，静态扫描覆盖 40 个宿主文件、45 处可选读。
- `scripts/host-check.mjs` 的替身 ctx 现在像 Cordis 一样从**被挂载的那个 ctx** 解析服务（此前从闭包里的那个 ctx 解析，复制 ctx 的用例会看错对象）。
- **`inject` 清空之后必须显式等待 `typert`，否则整条 RPC 面静默消失**（`lib/index.js`，严重——本轮自己引入又自己抓到的回归）：`inject=[]` 让 Cordis 不再因为缺服务而拒绝挂载，但也**不再替我们急切解析**这六个服务，于是 `typert` 在网关里从未被实例化，21 个命名空间的方法描述符一个都没注册，真宿主上每个 `/api` 调用都回 `not found`（而全部 45 步自建闸门依然是绿的——它们用替身 ctx 直接塞服务，看不到这个差别）。修法：在 `apply()` 里用子 fiber `ctx.inject(['typert'], …)` 等它到达，**不是**退回硬 inject；`workflow-admin` 同一病灶（挂载时早退）一并修掉。
- **`smoke:real-host` 从 17/50 恢复到 32/32，并第一次真正测出渲染成本**（`scripts/smoke-real-host.mjs`）：真 dsh 进程 + 真网关 + 真 Chromium（Edge）上，21 个只读端点全部 `ok:true`、13 个命名空间全覆盖、写路径（cron 落盘 + 审计链 + 插件禁用/启用往返）全部往返成功、本插件的两个 settings 分组在真 shell 里画出（`用量仪表盘` / `自动化`）、页面零未捕获异常；步骤 8 的会话过滤重渲染实测 **400 行 / 6 次按键 / 中位 33 ms / 最差 61 ms / 9324 DOM 节点**（此前长期 SKIP）。
- 同一条探针里两处**导航写法**是它长期红的真因，与插件无关：shell 没有独立"设置"按钮，`设置` 是账号菜单（触发按钮 aria-label 为 `账号菜单`，`packages/client/ui-settings-account/src/client/AccountMenu.tsx`）里的**一行**，旧探针等一个文案为"设置"的按钮，永远等不到；而这个错点还**重挂载**了面板、冲掉了步骤 8 注入的语料——所以步骤 8 的"对话框会重挂载分组"旧假设是错的，真因是我们自己乱点。

## [1.28.0] - 2026-10-19

独立审查（9 路并行深审 + 逐条到 dsh 源码复核）后的修复轮：3 严重 + 6 安全/数据 + 12 中等 + 11 轻微。

### Fixed

- **不可信仓库的 git 执行面还剩 `core.fsmonitor` / clean filter / 环境注入三条通道**（`lib/session-admin.js` + `lib/run-command.js`，严重）：`--no-ext-diff --no-textconv` 只关了 diff 驱动的两个口子；`git status`/`git diff` 刷新索引时会执行仓库 `.git/config` 里的 `core.fsmonitor = <命令>`，启动环境里的 `GIT_CONFIG_KEY_n` 也能注入同一批配置，而待办 dock 会自动轮询这两个调用。修复：所有 git 调用统一经 `withGitSafety` / `gitChildEnv`——前置 `-c core.fsmonitor=false -c core.untrackedCache=false`，环境注入 `GIT_CONFIG_COUNT=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`，剔除 ambient `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` 与 `GIT_EXTERNAL_DIFF`（与宿主 GitRunner 同款纪律）。`verify-todo-panel`：35 → 36 checks（真实仓库先证明裸 `git status` 会执行 fsmonitor，再断言插件的 fileStats/gitDiff 不会）。
- **手编混装 `- insert:` 块里编辑/删除一个 MCP 条目会静默吞掉同块的其他插件条目（含密钥）**（`lib/mcp-admin.js`，严重）：`mcpEntryViews` 只收编 MCP 条目，而 upsert/remove 用整块 span 重建——同块里的 `web-search-exa` 行与注释随 `ok:true` 回执一起消失。修复：视图记录条目在原始块内的精确行区间，新增 `rebuildBlockLines` 按行重建并保留所有未被 MCP 视图认领的行（外来条目、注释、空行原位保留）；空块归一为 `[]`，legacy 裸行保存仍升级为 insert 形状。`verify-mcp-admin`：11 → 13 checks（remove/upsert 两种动作下外来行、密钥、注释、兄弟条目全部存活）。
- **受管子代理行字段集停在 dsh 0.2.0，persona/toolFilter 在 0.2.1+ 会让该行启动直接炸**（`lib/subagent-admin.js`，严重）：0.2.1 的 tool-subagent `apply()` 对这两个键硬拒绝（已迁入 Agent Preset），`backgroundMode` 已成死键。修复：按运行版本判定（`DSH_RUNTIME_VERSION`/app-boot manifest），0.2.1+ 拒绝写入并指明改用 `agentPreset`；能力门改为「provider 声明了 且 宿主不拒绝」。新增 `verify-subagent-host-version`（0.2.0 与 0.2.1 两个宿主各跑一遍）。
- **`project-hooks` 的仓库可控 matcher 可冻死整个 dsh 进程**（`lib/project-hooks.js`，安全）：`.agents/hooks.json` 是不可信仓库输入，`(a+)+$` 一类形状在 29 字符上即可烧掉约 20 秒且 `RegExp.test` 不可取消、轮次取消信号无效。修复：`unsafeMatcherReason` 保守预检（量词嵌套分组 / 含量词分支的交替分组），加载期拒绝并指因，运行期兜底不执行；正常 matcher（`Bash|Edit`、`mcp__.*`、`^Write$`）不受影响。`verify-project-hooks`：33 → 34 checks。
- **MCP 行源的 stale-write 指纹锚在 `web` 行，而 saveConfig 写的是 provider 行**（`lib/web-search-admin.js`，中等）：守卫对它要保护的字节恒不敏感，双开面板后写仍覆盖前写。修复：指纹改锚 `writeRowConfig` 真正重写的 provider 行块（无自有行时回退 `web` 行）。`verify-web-search-admin`：新增 scenario 23b（手改 provider 行被拒、web 行未动也拒绝；刷新后新指纹照常落盘）。
- **`restoreManifestState` 在文件锁外还原**（`lib/plugin-admin.js`，轻微）：pnpm 的异步锁一释放，第二实例即可抢锁开跑，随后的锁外整文件覆写会丢它的更新。修复：两个文件各自持 `withFileLock` 还原。
- **peer-compat 没跟上宿主准入门，且豁免记录不逐项校验**（`lib/peer-compat.js` + `lib/plugin-admin.js`，中等）：宿主改为 `engines.dsh` **优先且独断**（此时忽略 peerDependencies），镜像只读 peers——带不满足 `engines.dsh` 的包预检零警告而宿主启动静默跳过；豁免记录只要命中一项就放行，而宿主要求**每一项**都是精确 semver、任一非法整条作废。修复：两者都对齐宿主。`verify-peer-compat`：7 checks 内新增两条断言。
- **脚本/模型可控的 `label` 与 `args` 无字段帽**（`lib/workflow-runs.js`，中等）：每次步骤 persist 整份重写 journal、每次 `list()` 轮询整读，一个 4M label 会变成永久轮询流量。修复：label 走 `capRecordText`、args 走 `journalOutcome`（降级为有界预览并带 `argsTruncated` 旗标）。`verify-workflow-runs`：新增断言。
- **步数帽的抵扣基数是继承缓存表的大小而非本代实际回放次数**（`lib/workflow-runs.js`，中等）：amend 大改脚本后旧缓存大量不命中时，本代可多跑出继承条数次真实调用才触帽。修复：改为 `facadeCalls - replayedHits`，帽消息同步改口径。
- **`runAgent` 在 finally 里裸 `await dispose()`，teardown 失败会顶替已成功捕获的步骤结果**（`lib/workflow-engine.js`，中等）：dsh 契约明文要求 dispose 的拒绝不得替换 result。修复：独立 catch 并记一条 `agent-teardown` 诊断。
- **webhook 无 deliveryId 的拒绝历史行每次 flush 翻倍**（`lib/webhook-triggers.js`，中等）：封锁/认证失败行以 `deliveryId: null` 进环，而 merge 对无 id 行双向透传，重启后从盘上回种再翻倍，最终把真实交付历史挤出 200 条环。修复：无 id 行按内容去重。
- **编辑 webhook 规则 / 定时任务会静默清除 create 动作的 `model`**（`lib/webhook-triggers.js` + `lib/cron-admin.js` + `src/client/panels/automation.js`，中等）：面板全量替换 action 且没有 model 输入位。修复：两端都按「缺省即保持」处理（显式 `model: null` 仍可清除）。
- **CLI 后端的 `cwd` 在面板保存时被静默丢弃**（`lib/subagent-admin.js`，中等）：只有 env 有缺省继承规则。修复：cwd 同款缺失即保持。
- **MCP 三把尺子不一：name 行带行尾注释的条目对面板隐身、serverName 行带注释的条目永远无法保存**（`lib/mcp-admin.js`，中等）：修复 `MCP_NAME_ROW` 与 `serverName` 身份正则容忍行尾注释，并把 `blockIdentity` 接受规范化后的单空格缩进。`verify-mcp-admin`：新增断言（含注释的行可列出、可保存）。
- **web-search 解析失败的响亮拒绝把问题内联体（含 apiKey）原样回显**（`lib/web-search-admin.js`，中等）：违反「密钥只写不回显」。修复：错误消息改为形状摘要（长度 + 键名，密钥类键名标注「已隐藏」）。
- **numstat 失败被折成 `error: null` 的 ±0**（`lib/session-admin.js`，中等）：与本模块自己立的「读不出 ≠ 干净」规则相悖。修复：失败/超时返回明确的 `error`。
- **分页折叠的页级 fallback 标题会覆盖早页真实标题**（`lib/session-admin.js`，中等）：删前快照是台账永久终值。修复：抽出 `fallbackTitleOf` 供两处共用，跨页只接受与兜底不同的真实 title。`verify-usage-ledger`：15 → 17 checks（含跨实例可见性）。
- **台账 `persist()` 的 unchanged 快路径让空闲实例永远看不见另一实例写入的行**（`lib/usage-ledger.js`，中等）：修复：快路径用一次 `stat`（mtime,size）探测，变化时才在锁内并集读入；未变化仍零 I/O。
- **CLI env 黑名单按自身判据漏了 `PYTHONHOME` / `SHELL` / `PS4`**（`lib/subagent-admin.js`，中等）：与已禁的 PYTHONPATH / COMSPEC 同判据。修复：补入并更新错误措辞。
- **`stop()` 是唯一不过 runId 白名单就拼盘上路径的入口**（`lib/workflow-runs.js`，轻微）：`..\..\x` 可让 owner 探测落在 runs 目录之外（只读 oracle）。修复：同款语法闸。
- **终态不清 `pendingQuestion`**（`lib/workflow-runs.js`，轻微）：fire-and-forget `ask()` 后完成的运行永久显示「等待回答」。修复：settle 时清空。
- **仓库可控 matcher 之外的通配与集合判定、`[]` 占位识别、`maskSecretMap` 数组放行**（`lib/patch-utils.js` + `lib/secret-fields.js`，轻微）：分别补尾注释容忍、数组按空映射处理。
- **`peer-compat` 的运行版本缓存与集成探针**（`scripts/integration-check.mjs`）：新增 3 组探针（准入门 `engines.dsh` 优先分支、tool-subagent 硬拒绝、GitRunner 环境纪律），142 → 148 条，让这类镜像漂移下次自动变红。

### Changed

- 验证基线由 dsh **0.2.0-rc.1** 上调为 **0.2.1-rc.2**（148 条契约探针在此检出上全绿）。
- `npm test`：43 → **45 步**（新增 `verify-subagent-host-version` 与 `verify-client-hygiene`），脚本 38 → 40 个。

### 客户端

- **删除的会话会从置顶白名单里剪掉**（`sessions.js`）：原先只增不减，「已置顶(N)」计数虚高；剪枝只在列表**非空**时执行，避免一次瞬时空答复抹掉全部置顶。
- **localStorage 读取器拒绝 JSON 数组与自有 `__proto__` 键**，所有 map 遍历改用 `Object.keys`（`mcp.js`）：`for...in` 会把继承条目回写进存储；`pruneMcpTestState` 新增纯函数孪生，持久化交给镜像 effect。
- **工作区菜单判据收紧为精确的「删除工作区」**（`impl.js`）：原先任意含「删除」的弹窗都会被当成工作区菜单并注入假菜单项。
- **`maxTokens: 0` 与空 `permissionMode` 的预检对齐宿主**（`subagents.js`）：前者被当作合法、后者显示回退却不写回草稿，都只会把拒绝推迟到最后一次点击。
- **cron 行在触发时刻过去后不再渲染负倒计时**（`automation.js`）：改为「已到触发时刻（点击刷新重算）」。
- **workflow 打开新 run 时清空详情卡并作废在途请求**（`workflow.js`）：原先旧卡片继续渲染，新 run 的「详情」首击变成关闭。
- **升级完成后的强制刷新不再被单飞守卫吞掉**（`plugins.js`）：被丢弃的那次刷新会让在途的旧答案把刚升级的插件重新标成「有新版本」并持久化。
- todo 文件区去重比较补上 `changed` 行列表；usage 项目筛选在目标项目本时段无数据时给出可见的禁用说明项；批量删除失败文案改指宿主日志；MCP 重连数字输入保留原始字符串并在保存时本地校验。
- `verify-client-hygiene`（新）：10 条客户端源级钉，覆盖上述契约。

## [1.27.23] - 2026-10-18

### Fixed

- **MCP 条目的手编异形键能解析成垃圾再被改写成非法 YAML，boot-critical 的 patch 让整个 profile 拒启**（`lib/mcp-admin.js`，中等）：`configFromBlock` 的 6 空格属性正则 `([^:]+)` 对映射集合里的三类形状「能解析但会改坏」——带引号冒号的键（`"a:b": v` 读成键 `"a` 值 `b": v`）、列表项（`- x: v` 读成键 `- x`）、更深嵌套（8 空格子映射被压平），`mcpEntryLines` 重发时产出非法/变形 YAML 而保存回执 ok。修复：解析器只认序列化器能忠实重发的形状——8 空格起头的行（更深嵌套）与过不了裸键形状的键（引号/冒号/列表记号/空白）响亮降级为 null，走进 upsert 既有「手编形状，拒绝改写」闸（文件字节保持），不再替手工编辑者改坏。`verify-mcp-admin`：10 → 11 checks（三类形状各自拒绝改写且字节保持）。
- **web-search 行源保存完全没有 stale-write 守卫，`config:` 键不认缩进**（`lib/web-search-admin.js`，中等）：settings 源有宿主 revision 检查，行源双开面板（或面板 + 手编）后写直接覆盖前写——跨进程锁只防撕裂不防丢更新；同根缺陷是 `parseWebRow`/`mutateWebRow` 用 `^\s*config:` 认块内第一个任意缩进的同名键，合法 YAML 里更深的子映射先携带 `config:`（与块内更深的 `searchProvider:`）时读写都会认错行并改坏结构。修复：行源 `config()` 回 web 行块的 sha256 16-hex 短指纹，保存时在 `mutateProfilePatch` 的锁内对账（检查与写入原子），对不上以 settings 源同款措辞拒绝而不是覆盖；不带 revision 的手写 RPC 刻意跳过（与 settings 源同语义）；两处解析锚定本行 2 空格的 `config:` 与块内 4 空格键。`verify-web-search-admin`：新增 scenario 23（陈旧指纹拒绝且外部编辑保持字节、新鲜指纹照常落盘、无指纹跳过）与 scenario 24（嵌套同名键不再劫持读写）。
- **CLI 版本探测沿用 `exec`/`execFile` 自带 timeout，Windows 上 npm→node 孙进程在超时后仍存活**（`lib/subagent-admin.js`，轻微）：这正是同文件安装器注释里写明并修掉的那个陷阱——自带 timeout 只杀直接子进程。修复：`execVersionProbe` 与 `execWindowsBatchProbe` 改走与 `probeNpmGlobalRoot`/npm 安装器同款纪律（spawn + 自有预算 + 超时 `killProcessTree` + settled 守卫清计时器），返回形状/超时预算/结果语义不变（超时仍算「CLI 存在」、batch 超时仍返回已写出的部分 stdout、ENOENT 语义不变），新增输出字符帽保住原 maxBuffer 的内存边界。
- **派生链 owner claim 的嵌套锁按祖先数放大主线程同步阻塞**（`lib/workflow-runs.js` + `lib/patch-utils.js`，轻微）：链上每把 `<id>.owner.lock` 各拿满 3 秒 fail-open 预算（Atomics.wait 同步阻塞），长派生链 × 争用时上界 3s×N。修复：`withFileLock` 增加可选 `options.waitMs`（缺省不变，全仓既有调用零改动），`claimRunExclusive` 在取锁序列开始记共享 deadline、每把锁传剩余预算（下限 50ms 保 steal/重试运转）——整条链的等待上界从 3s×N 收敛回 ~3s，仍逐把 fail-open。`verify-file-lock`：22 → 23 checks（真实双进程下短预算在预算内放弃、锁未被偷未被删；缺省预算路径由既有用例继续覆盖）。
- **webhook 限速按地址字面量分桶，同一本机调用方可拆出 2-3 个独立预算**（`lib/webhook-triggers.js`，轻微）：`127.x`/`::1`/`::ffff:127.x` 是同一物理调用方的三种拼写，按字面量分桶把请求预算与认证失败刹车各拆成多份，本机穷举预算同比放大。修复：回环字面量统一折叠进一个桶键——「本机 = 一个调用方、一份预算」的诚实语义（多个本地集成共享预算，超预算者拿 retry-after 重试）；`webhookAllowRemote` 下远程地址仍按字面量各算各的，address-less 调用方的连接分桶与共享刹车不变。`verify-webhook-hardening`：19 → 20 checks（两种拼写合起来耗尽预算、第三种拼写同样 429——按字面量分桶的旧形状会答 202）。
- **MCP stdio 探针按块拼接字节流，跨块边界的多字节字符被切碎成 U+FFFD**（`lib/mcp-probe.js`，轻微）：`buffer += chunk` 的隐式按块 toString 在 CJK/emoji 工具名上产生乱码，`callTool` 的名字比对随之误报 not offered；HTTP 路径同文件早已用对 `TextDecoder({stream:true})`。修复：stdio 的 stdout/stderr 同款流式解码（字节帽仍按原始 chunk 计），stderr 在 close 时冲尾——退出诊断的最后一行不再以残缺字符收尾。
- **peer-compat 预检不读宿主 `allow-version` 豁免，被豁免的包在面板仍标「重启将被跳过」**（`lib/peer-compat.js` + `lib/plugin-admin.js`，轻微）：宿主对显式豁免的包照常引导，预检的豁免指引对已豁免者重复展示正是它要消的噪声。修复：新增 `versionExemptionFor`——读 `<profile>/compatibility.json`（与 `dsh plugin allow-version` 同一份记录：精确 `name@version` 键 → runtime 版本列表），`assessInstalledCompat` 对被豁免的包不再出警告行；文件缺失/损坏/形状不对一律读作无豁免（方向保守：宁可多一次警示也不替宿主放行）。`verify-peer-compat`：5 → 7 checks（精确键与 runtime 匹配、异 runtime/异版本/坏形状/缺失/损坏全读作无豁免）。
- **用量台账归因字段对已删行被陈旧读永久回退**（`lib/usage-ledger.js`，轻微）：v1.27.19 的单调合并只护住了六计数器，`title`/`project`/`createdAt` 归因块仍无条件跟随 incoming——后台 sweep 的陈旧 `list()` 快照（旧 title/旧 project）落在删前快照之后合并时，已删会话的归因被永久拉回旧值，`project` 直接让仪表盘按项目聚合错桶。修复：归因块整体跟随 `lastSeenAt` 较大一方（计数器仍逐字段取大、`lastSeenAt` 取大、`deleted` 语义不变），与 `unionUsageEntries` 既有声明对齐；同一时钟下常规路径行为不变，改变的是陈旧快照覆盖归因的场景。`verify-usage-ledger`：13 → 15 checks（已删新行胜过陈旧 live 读、incoming 较新时归因随 incoming）。
- **audit-log 压缩不重放脱敏、read() 原样吐出，形态通道后补之前写入的明文密钥行被永久保留且 RPC 可读**（`lib/audit-log.js`，轻微）：subagent journal 已有「坏行只给形状不给字节」的读侧纪律，audit 轨没有对应防线。修复：把双通道脱敏 walk 提为模块级入口，压缩重写与 read() 每行都过同一脱敏（遗留明文行在下一次压缩时被治愈、在读取时被防御性掩码）；能 parse 但无法重新脱敏/非对象形状的行替换为 `{ unparsable: true, at }` 占位（本就整体丢弃的撕裂行维持既有语义）。`verify-audit-log`：18 → 19 checks（手工明文行在磁盘字节、read() 返回、纯读路径三处均被掩码且行形状保留）。
- **workflow 的 `shell()` `timeoutMs` 原样透传，无形状/上界钳制**（`lib/workflow-engine.js`，轻微）：非数/负数/NaN 全靠宿主自省，`1e12` 这类值在 Node 定时器上是立即触发或永不生效，一条 shell 步骤可挂到空闲看门狗 30 分钟兜底才回收。修复：facade 入口校验——提供了就必须是正有限数且 ≤ 2147483647（超上限 = Node 定时器立即触发，不是更长等待；同文件其他字段都防着的同款陷阱），形状不对向脚本硬失败，未提供时行为不变。`verify-workflow-engine`：66 → 69 checks（六种坏形状拒绝且执行器零调用、合法值透传、省略时不变）。
- **worker 对脚本可控 `__dshWorkflowResult` 的 await 采纳无 realm pin**（`scripts/verify-workflow-engine.mjs`，测试防线）：脚本可种 getter 让 worker 采纳自制 thenable——按 ES 规范 resolving functions 属 awaiter realm，若宿主 realm 即一线逃逸。V8 的实测行为是把 vm realm 的能力交给脚本（逃逸不成立），但这是非规范行为、无跨版本契约。修复：真实 run 路径的行为用例钉住「resolve 函数的 `constructor` 在无 `process` 的 realm 内求值」——某天运行时翻转即红，防静默逃逸回归（并入上一条的 66 → 69 计数）。
- **workspaceAdmin 写路径对 registry 成员裸取 `.id`，漂移成员抛裸 TypeError**（`lib/workspace-admin.js`，轻微）：同族缺陷 v1.27.17 已在 session-admin 修过一轮，create/rename 的三处写路径漏网。修复：新增形状过滤（null/原始值/缺 string id 的成员跳过），坏成员不再炸写路径。`verify-workspace-admin`：新增 scenario 9（list() 混入 null 与 42 成员时 create/rename 正常工作）。
- **`sessionAdmin.archive` 直呼 `registry.archiveSession` 无 duck-type 护栏**（`lib/session-admin.js`，轻微）：registry 漂移缺成员时裸 TypeError，而非同文件 unarchive/removeFromArchivedSet 的具名拒绝。修复：同款具名拒绝（点名缺的成员与 dsh 版本）。`verify-usage-ledger`：13 → 15 checks 之一（只有 `list()` 的 registry 下 archive 以可读错误拒绝）。
- **`resolveProjectHooks` 的 `lstatSync` 不在 try 内，stat→lstat 间文件被删的 ENOENT 冲出无 catch 的事件监听器**（`lib/project-hooks.js`，轻微）：把一次工具调用打成内部错误，违背模块自述的 degrade-to-empty。修复：与上方 stat 同款 try/catch 降级（空 groups + 指纹 null + warn 一次 + 按既有 mtime 缓存）。无竞态注入接缝，未强加用例。
- **skills-admin 两处在 acquire 返回后、进入调用方 finally 之前先读 `lease.key`，getter 抛错则租约泄漏**（`lib/skills-admin.js`，轻微）：读侧所有其他路径都恪守「异常也释放」，唯独这段窗口没有。修复：acquire 返回后立即构造 release 并进入持有它的 try/finally，`lease.key` 求值挪进 try 体内（两处逐字重复的释放体收拢为共享实现）。
- **客户端：工作区右键菜单「在资源管理器打开」包含式匹配首个命中即开，前缀同名工作区会开错目录**（`src/client/impl.js`，轻微）：会话侧同源问题已用「精确优先 + 歧义即拒答」加固，工作区分支漏了。修复：对齐同款——精确匹配唯一才打开，精确不唯一或包含匹配不唯一都响亮失败（新增工作区歧义文案，中英两表）；`fsAdmin/reveal` 只读，但开错窗口本身就是错误的反馈。
- **客户端三处面板 UX/形状缺陷**（`src/client/panels/commands-hooks.js` + `src/client/panels/skills.js` + `src/client/panels/workflow.js`，轻微）：命令/钩子页签的 `load()` 成功分支不清 `error`，首次失败的红色横幅滞留且压住钩子页后续成功 note（对齐同文件 `act()` 的清理纪律）；技能页「✓ 已复制」的 1500ms 复位定时器未跟踪，连续复制时后一个标记被前一个旧定时器提前吹灭（对齐 todo.js 的 ref + clear 既有模式）；工作流详情页 `d.error` early-return 后残留一个永不可达的同条件渲染分支（死代码删除）。客户端产物经 `build:client` 重建（`--check` 一致），`verify-i18n` 898 调用点 = 898 词条。

## [1.27.22] - 2026-10-18

### Fixed

- **workflow 读面呈现与 owner claim 脱节，跨实例活运行被标 orphaned，诱导用户手删活声明**（`lib/workflow-runs.js`，中等）：list/get 按「盘上 running 且本进程无活句柄」呈现 `orphaned`（面板文案「孤儿（宿主重启残留）」），stop 报 `not running`，而 resume/amend 却被 owner claim 拒绝且拒绝信息指示「确认另一实例已不在后手删 `<id>.owner`」——三个界面互相矛盾，面板标签恰为手删**活声明**提供了（错误的）佐证，拆掉的正是防双跑保护本身。修复：新增 `foreignOwnerPidOf`（无锁纯读 claim 文件；同 pid 的本进程残留、死 pid 的崩溃残留、撕裂不可读都按无外来声明处理），list 侧车/无侧车两路、get、stop 四面对齐——活外来声明下保持 `running` 呈现（不进真孤儿备忘、不整读 journal，claim 是一行小读与本路径既有 `existsSync` 同价）、stop 报 `run is executing in another dsh process (pid N)`；无声明路径的既有仲裁与孤儿语义不变。`verify-workflow-runs`：52 → 56 checks（本条 2 用例 + 下一条 2 用例：活声明下 list/get 呈现 running 且 stop 点名他实例、声明撤除后回落 orphaned 且 stop 回落 not running；死 pid 声明在无侧车 fallback 路径读作崩溃残留；测试以 `process.ppid` 作活外来 pid）。
- **workflow 的 `record.error` 与 `pendingQuestion.text` 无字段帽，脚本可控大字符串进 journal/摘要侧车/每轮轮询**（`lib/workflow-runs.js`，中等）：同族字段全都有帽（log 条目 8K、step 字段 8K、result 列表 240/详情 512K），唯独这两个脚本单向可控的自由文本无界——`throw new Error('x'.repeat(1e8))` 让 100MB+ 字符串落 journal，且随摘要侧车被每次 `list()` 轮询在宿主线程整读（侧车「只有标量字段」的前提被击穿）。修复：`MAX_RECORD_FIELD_CHARS = 8_192` + `capRecordText`（诚实截断标记），收口在 `ask` 的入口（摘要槽位、排队队列、日志消息三处共享同一份有界文本——排队问题晋升到摘要槽位的路径一并盖住）与 errored 落定处。`verify-workflow-runs`：新增 2 用例（10 万字符的 error 与 ask 文本落盘有界、截断标记诚实、问题仍可作答、run 照常落定）。
- **pnpm 超时的清单还原与未死进程树竞争，还原可被垂死 pnpm 作废**（`lib/mcp-probe.js` + `lib/plugin-admin.js`，中等）：`killProcessTree` 刻意 fire-and-forget（win32 的 taskkill 异步走树），超时路径裸 reject——锁立刻释放、调用方 catch 紧跟着 `restoreManifestState`，垂死 pnpm 的网络解析若落在还原之后即把半变更状态整体作废，且锁已放、另一实例可再开一个 pnpm 共写同一 manifest。修复：新增 `killTreeAndAwaitDeath`（杀树 + 按 ESRCH 唯一死亡证据轮询确认，预算 2s 封顶——预算是上限而非正确性依赖，还原方向不因超时改变），超时路径等树死透再 reject（POSIX 只信号直接子进程，直接子进程正是 manifest 写入者 pnpm 本体，确认其死亡即闭住还原竞争）；`close`/`error` 处理器加 `timedOut` 旗标——等死窗口内子进程的 close 事件必然到达（kill 正是其原因），放行会让「exited with code」顶掉「timed out」的诚实报错。`verify-run-command`：8 → 12 checks（ESRCH 立即返回、EPERM 活读到预算封顶放行、真实短命子进程确认死亡、非法 pid 快速 no-op）。
- **web-search `saveConfig` 的 settings 降级路径静默丢弃 unset 却回报 changed 含未生效键**（`lib/web-search-admin.js`，中等）：宿主 settings 只有 `update` 没有 `mutate` 时 unset 无对应表达被丢弃，回执却无差别列出全部提交键——面板按「已清除」渲染，刷新后键还在，对 `apiKey` 这类 secret 字段尤其误导。修复：写入之前 fail-loud（一个键都不动，错误给可行动出路：直接填新值代替清除）；守卫在通用 catch 包装之外，报错原文直达面板；set-only 保存照常走 `update`，`changed` 只含真实生效键。`verify-web-search-admin`：新增 scenario 22（拒绝发生在 update 调用之前、set-only 合并形状与 revision 照传）。
- **`resolvePackageAsync` 把失败的全局根探测永久固化，击穿 probe 层「负结果不缓存」契约**（`lib/subagent-admin.js`，中等）：包装层 `resolverPromise ??=` 把构建在**失败**探测上的 resolver（缺 `-g` 锚）缓存到进程终——进程早期一次 `npm root -g` 慢于 15s 即锁死：此后 `cliInstall` 实际装成功仍复检报「未解析到」、`cliUpsert` 用陈旧锚拒绝挂载，而 `cliList` 的新鲜解析器显示可挂载，列表与变更路径自相矛盾，仅重启可愈。修复：按 `npmGlobalRootCache` 三态判定（`undefined` = 探测失败 → 丢弃包装缓存、下次调用重建并真探测；`null` = 探测成功确无全局根、`string` = 有根 → 照常暖存，无 npm 的机器不为此每次挂载付一次探测）。`verify-subagents-host`：source pin（钉住失败三态收口与「不收窄成按有根才缓存」两侧）。
- **删前快照分页折叠的 title 跨页先到先得，与整数组折叠相反，删后台账标题永久回退为旧名**（`lib/session-admin.js`，中等）：`deriveSessionSummary` 内 title 是后到覆盖，跨页组合却以 `acc.title === ''` 锁首值——超过 5000 事件且其后仍有改名事件的日志，把改名前的旧标题永久写进台账（删前快照是日志最后一个读者，删后无校正来源），注释自述的「与整数组折叠在任意日志上一致」对 title 维度不成立。修复：页内 last-wins、跨页取最后（`part.title !== ''` 即覆盖）；summary 在 derive 内本就是首条胜出，跨页先到先得保持不变，注释按字段分别写明。`verify-usage-ledger`：12 → 13 checks（6003 事件、两处 title 的行为用例：第 2 页的改名获胜、计数照常全量折叠）。
- **CLI env 危险键黑名单按自身判据漏同族键，`__proto__` 过键名白名单**（`lib/subagent-admin.js`，中等）：黑名单的自述判据是「选哪个二进制 / 注入什么代码」，但 `BASH_ENV`/`ENV`（bash/POSIX shell 子进程启动即 source 攻击者脚本——NODE_OPTIONS 的晚一跳版本，codex/claude-code 都派生 bash 工具）、`COMSPEC`（Windows 上一切 shell 语义子进程的落点）、`ZDOTDIR`/`PERL5OPT`/`RUBYOPT`（zsh/perl/ruby 系同名启动注入）同族缺席；`__proto__` 过 `CLI_ENV_KEY_PATTERN` 写进序列化行，装载时静默丢键，落盘与运行态从此分叉。修复：黑名单补 6 键，`assertCliEnvKeyAllowed` 拒 `__proto__`（「不是可落盘的配置」同一判据），错误信息清单同步。`verify-subagents-host`：用例扩到 16 种键形状（含小写拼写）；`__proto__` 按 RPC 边界的真实到达形状（`JSON.parse` 产自有键）构造——字面量里它是原型设置，测不到守卫。
- **MCP `toolCallTimeoutMs` 无定时器上界，超上限值让每次试调用瞬间以假超时失败**（`lib/mcp-probe.js`，中等）：写边界只查「正有限数」，同文件 reconnect 的两个 delay 有 `MCP_MAX_TIMER_DELAY_MS` 帽（注释写明「超出会过 positivity 检查但 fail dsh 的 boot-time resolve」）——`toolCallTimeoutMs: 5e9` 过校验落盘后，`AbortSignal.timeout` 对超过 setTimeout 上限的 delay 立即触发，每次 tools/call 瞬间以与服务器真实死活无关的超时失败。修复：同帽（恰好上限合法），写边界按宿主将读取的形状校验整行而非按单个传输今天恰好用到哪个字段。`verify-mcp-admin`：9 → 10 checks。
- **`cwdInKnownWorkspaces` 缺 `trustedRootsOf` 同款盘根/UNC belt，两道工作区栅语义分叉**（`lib/project-hooks.js`，中等）：经官方 workspace-controller 到达的注册不走本插件的形状栅格（`canonicalWorkspacePath` 只守 `workspaceAdmin/create` 自己的口），盘根形状的注册让 `startsWith` 把整个盘一次放进信任面——`projectAdmin/list` 可全盘枚举 `.agents`，工作流保存库的路径闸（共享同一谓词）随之放行全盘写。修复：根形状（`parse().root === root`、`\\` 与 `//` 前缀）的**工作区**不作为信任根；只跳过根形状的注册本身，合法注册与其祖先目录的包含/`.git` 祖先判定不变。`verify-project-hooks`：32 → 33 checks（盘根与 UNC 形状注册下 cwd 拒绝的用例）。
- **受管行 id 匹配正则三套并存且不容行尾注释，手编行对解析不可见、对唯一性闸可见**（`lib/subagent-admin.js` + `lib/mcp-admin.js`，轻微）：mcp `blockIdentity` 与 subagent 受管/CLI 行共 8 处私有正则要求值顶到行尾，手编 `- id: foo # 注释` 的行对解析不可见（mcp 条目从面板消失；subagent 受管行列表不显示、编辑判不存在），对走共享 `matchRowIdLine` 的唯一性闸却可见——同 id 重建被「已被占用」的误导性错误挡下。修复：8 处统一走共享 matcher（成对引号 + 行尾注释容忍 + 缩进闸），读写同一把尺子，私有副本清零。`verify-subagents-host`：新增 1 用例（受管内层与 legacy 顶层两形状的注释容忍）。

## [1.27.21] - 2026-10-17

### Fixed

- **saveCommand 改名重试循环 off-by-one，第 4 次删除失败即 Atomics.wait(undefined) 无限阻塞主线程**（`lib/command-hook-admin.js`，严重）：`attempt <= delays.length` 让第 4 轮读到 `delays[3] === undefined`，而 Atomics.wait 的 undefined timeout 语义是 +∞，同步阻塞整个 dsh 主线程（该循环跑在共享串行队列里，携带全部会话），只能杀进程恢复；紧随其后的「诚实报错」分支成为死代码。修复为 `attempt < delays.length`。`verify-command-hooks`：新增 1 用例（source pin 钉住循环上界——进程内无法可靠模拟 AV 持锁，行为级不可行）。
- **sessionAdmin 的两处 porcelain `git diff` 会执行仓库自配的 diff 驱动/textconv 过滤器**（`lib/session-admin.js`，严重）：会话工作区可以是不可信仓库内容，`[diff "x"] textconv = <cmd>` + `.gitattributes`（及 `diff.external`/GIT_EXTERNAL_DIFF）在面板渲染 diff 的瞬间即以宿主进程权限执行任意命令；宿主对同一威胁是刻意设防的（GitRunner `GIT_CONFIG_COUNT: '0'` + 仅 plumbing 的 diff-tree，GIT_EXTERNAL_DIFF 启动黑名单），插件的 porcelain 调用是唯一重开这个面的组件。修复：gitDiff（整 diff）与 fileStats（`--numstat`）两处追加 `--no-ext-diff --no-textconv`（数值语义与宿主 plumbing 同为原始内容）。`verify-todo-panel`：新增真实仓库行为用例（双通道各自布防并落 marker 文件；实测 git **容忍**失败的过滤器——非零退出静默降级为空 diff 不报错，退出码陷阱是假阴性，marker 是唯一可靠探测器；负样本确认摘掉 flag 即 FAIL）+ source pin（两处调用都带双 flag）。
- **workflow 空闲看门狗双重死，挂死 run 永不自动回收**（`lib/workflow-runs.js`，中等）：① 武装在 `handle.done` 赋值之后，而该赋值表达式同步跑进 settle 的前缀——看门狗创建时判据已恒真；② 退役判据用 `settled`，但 settle 是 run 的驱动体而非完成回调（IIFE 一进来就同步置 settled 并在 settle 内 `await runner.run`），settled 在整个运行期为真。两个缺陷各自足以让挂死回收整体失效，且每 run 泄漏一个 60s interval（settle 进门清理时它还是 null，此后无人再清）。修复：武装提前到 `handle.done` 赋值之前、退役挪到 settle 的 finally、判据换独立 `terminal` 旗标（finally 置真；try/catch 末尾到 finally 无 await，status 离开 running 与 terminal 之间无窗口）+ 一发即停（stop 落定窗口内不重复记行/叠 stop）。`createRunRegistry` 新增 `idleBudgetMs`/`watchdogTickMs` 测试注入口（与 `stopSettleTimeoutMs` 同一测试旁路，非对外配置面）。`verify-workflow-runs`：新增行为用例（注入短预算实测挂死 run 被回收、journal 留 idle-timeout 行、claim 已撤）与 source pin。
- **settle 的 finally 先撤 owner claim 后落终态 journal，跨实例 resume 窗口**（`lib/workflow-runs.js`，中等）：撤销与终态落盘之间磁盘 journal 仍写 running 且无声明——共享 DSH_HOME 的另一实例把本 run 判成 orphaned 放行 resume，尾部未落账步骤双跑。修复：先 `persist(record)` 后撤声明——窗口内声明仍在，resume 走声明检查被拒（fail-closed）；persist 吞错不抛（见其注释），撤销不会被写盘失败跳过。`verify-workflow-runs`：source pin 钉住 persist 先于 clearOwnerClaim（跨实例窗口在单进程不可观测，形状钉死）。
- **web-search 的 provider 行按裸 id 全文件匹配，可与用户自选的 MCP/子代理条目 id 撞车**（`lib/web-search-admin.js`，中等）：row id 命名空间全 patch 全局共享，一个恰好叫 `web-search-exa` 的 MCP 条目（命名完全合法）会让 install 谎报成功而不落真实挂载行、config/saveConfig 读写错对象、uninstall 删掉用户条目再 pnpm remove。修复：身份改双形状判定——insert 条目必须携带 provider 自己的 `name:` 行（`buildProviderBlock` 的落盘形状；`entryCarriesName` 限定条目 span 与缩进，`entryEndAt` 防跨条目），裸 override 行只认块头（`buildProviderOverrideBlock` 的形状，块体深处的同 id 行属于别的嵌套结构）；`findProviderEntry`/`hasInsertShapedRow`/`findNonInsertRowBlock`/`removeMountRow` 四个匹配函数统一收紧。`verify-web-search-admin`：新增 scenario 21（config 不把外键条目读成 provider 字段、saveConfig 响亮拒绝、install 照常落真实行、uninstall 不删外键条目与父行）。

## [1.27.20] - 2026-10-16

### Fixed

- **workflow 脚本 vm realm 一行逃逸到宿主 Function，绕开 shell() 刻意遵守的整套会话沙箱围栏**（`lib/workflow-realm-worker.js`，严重）：沙箱 `{}` 是宿主 realm 的对象字面量，contextify 后全局代理的原型链随之落在宿主 `Object.prototype` 上——`globalThis.constructor.constructor('return process')()` 一行拿到 worker 的真 process，`process.getBuiltinModule`（Node ≥22.3）再交出 `node:fs`，任意读写与环境变量；脚本体来源包括随仓库走的项目级保存库（`.dsh/workflows` 自述随仓库走）与被提示注入的模型产出，而 `workflow_tools` 面向模型的描述断言 "the script cannot reach host globals directly"，该断言为假。原有加固（facade 成员 realm 闭包、`args` JSON 重建、宿主数组不跨界）全部建立在「全局本身是 realm 根」这个不成立的假设上。修复：沙箱改 `Object.create(null)`——内建（JSON/Promise/…）由 context 装在全局**自有属性**、facade 成员是 realm 闭包、`args` 在本 realm 重建，全部不依赖全局原型链，置空后 `constructor`/`__proto__`/`getPrototypeOf` 三条走链都落到 undefined 或 TypeError；V8 不接受从 realm 内改全局代理原型（`setPrototypeOf` 静默返回 false，负样本实测，初稿方案因此作废）。`verify-workflow-engine`：新增 global 重根探针（direct / getPrototypeOf / `__proto__` 三路径，负样本确认修复前 FAIL）。
- **cron 的 fs.watch 缺 error 监听，被监视目录失联即整个 dsh 进程退出**（`lib/cron-admin.js`，严重）：无监听器的 'error' 按 EventEmitter 语义成为未捕获异常，dsh 的 fail-loud 处理打印诊断后 `exit(1)`——携带全部在跑会话的宿主进程死亡。webhook-triggers 与 command-hook-admin 已修过两次同款缺陷（前者注释原文 "took the whole dsh process down"），唯独 cron 漏了，其 teardown 也没有 webhook 那样的 rearm 定时器可清——漏修痕迹而非取舍。修复照抄 webhook 同款：error 时丢弃病态目标 + 2 秒重武装（`cronDisposed` 栅门）+ teardown 清 rearm 定时器。实测注记：当前 Windows/libuv 对被监视目录的删除/改名**不发** error（句柄静默死亡），会发的是权限拒绝、卷断开等 EPERM 面，行为级触发不可行。`verify-cron-admin`：34 → 35 checks（结构性钉住监听器 + 重武装 + 栅门三要素，删掉监听器即失败）。
- **通用 CLI 后端的 `env` 可注入 PATH/NODE_OPTIONS/LD_PRELOAD，架空 assertTrustedCliPaths**（`lib/subagent-admin.js`，严重）：栅门的安全论证建立在「裸命令名从 PATH 解析无害：调用者无法用它选择任意二进制」上，而宿主 `resolveExecutable` 恰恰用**合并后 env** 的 PATH 解析裸名（subprocess-local 的 childEnv），整个 env 原样并进子进程——同源脚本 POST `cliUpsert` 带 `env: { PATH: … }` 即可选定任意二进制，NODE_OPTIONS/LD_PRELOAD 随子 env 生效；这正是栅门注释点名的对手，与本插件其他路径栅门（workspacePath）同级。修复：env 危险键黑名单（`PATH`/`PATHEXT`/`NODE_OPTIONS`/`NODE_PATH`/`PYTHONPATH`/`PYTHONSTARTUP` 精确 + `LD_*`/`DYLD_*` 前缀，大小写不敏感）在 `validateCliConfig` 与 `validateGenericCliBackend` 两个校验点保存时拒绝。`verify-subagents-host`：新增 1 用例（11 种键形状含小写拼写）。
- **BOM 剥离修复不完整，全部 patch 写路径仍对首个顶级块失明**（`lib/patch-utils.js` + `lib/subagent-admin.js`，中等）：1.27.19 只给 `readPatchLines` 与 `parseCommandFrontmatter` 剥了 UTF-8 BOM，`mutatePatch`（全部 patch 编辑的锁内读）与 subagent-admin 自持的第三份 `/^- /` 裸读副本仍中招——BOM'd `cordis.patch.yml`（Windows PowerShell 手编即可产生）的首个顶级块对写路径不可见，upsert 落重复行，最坏经 mcp serverName 查重同样漏检 → dsh 拒启整个 profile（1.27.15 事故复发面），且 BOM 随写回持久化。修复：`mutatePatch` 锁内读剥离（下一次写回治愈文件）；`readPatch` 改委托 `readPatchLines` + `topLevelBlocks`（消灭重复的块扫描副本，根因单点化）。`verify-file-lock`：新增 BOM 用例（回调可见首块、写后无 BOM、三块读回）。
- **web-search 保存对不可解析内联形状静默丢兄弟键**（`lib/web-search-admin.js`，中等）：`rebuildEntryConfig` 只认单行 flow map，手写多行 flow（`config: {` 换行键）时 `kept=[]` 照写——行内既有 `apiKey`/`model` 无声消失而面板回执 ok:true，违反同模块 `web` 行对同型形状响亮拒绝（注释连多行 flow 都点名了）的自身纪律。修复：同款响亮拒绝（错误信息点名 provider 行与内联值），文件保持原样让手工编辑者先修形状。`verify-web-search-admin`：新增 scenario 14b（拒绝 + 字节保持）。
- **workflow owner claim 派生链的祖先盲写覆盖，跨实例防双跑可被击穿**（`lib/workflow-runs.js`，中等）：链式声明只锁头 id、只检查头 id，祖先在头锁内**盲写覆盖**——共享 DSH_HOME 的另一实例沿派生链上别的 head 走来时各持不同 head 锁互不互斥，A 的祖先活声明被 B 的链式写直接覆盖成自己的 pid，第三实例三检查全放行，恰是文档宣称已堵上的同一缺口。修复：链上每个 id 各自持锁（字典序 canonical 排序取锁防死锁，锁自身 3 秒 fail-open 兜底），全部锁在手后对每个 id 重读外来活声明（先拿到的检查会被后续锁等待窗口作废），任一命中在**任何写入之前**整体拒绝（不留半条链的声明）；祖先 id 施加 `RUN_ID_PATTERN`（手改 journal 拼不出 runs 目录之外的声明/锁路径）。`verify-workflow-runs`：48 → 50 checks（head 是本进程声明、只有祖先携带外来活声明时整体拒绝且不覆盖——负样本确认修复前放行）。
- **MCP 热应用匹配器读陈旧 `entry.options.config`，改名后热应用静默失效**（`lib/mcp-admin.js`，中等）：`fiber.update(config, noSave=true)` 走 loader 的 noSave 分支**不回写** `entry.options.config`，匹配器的 `entry.options.config ?? f.config` 右支是死代码——改名 A→B 热应用成功后，同一次启动内的下一次保存按盘上的 B 找 fiber、匹配到的却是 entry 里陈旧的 A，返回 `hotApplied:false` 且理由失实（「可能本次启动前尚未装载」），模块核心卖点静默退化为每次重启。修复：活配置（`f.config`）优先、老宿主无该成员时退回 boot 形状。`verify-mcp-admin`：8 → 9 checks（首个热应用用例：夹具 fiber 处于改名后形状，此前零覆盖）。
- **删前用量快照三个系统性欠数面，删后永久化**（`lib/session-admin.js`，中等）：①快照读 `read(0, 20000)` **前缀**（>扫描帽的会话只记前 20000 事件的用量，且存活期间永不增长）；②close 路径在 dispose **之前**快照，最终 turn 的用量随 teardown flush 落盘、快照拿不到；③三条删除路径共享这份受截断的折叠——日志删掉后快照即台账永久终值，再无校正来源，「删会话不丢用量」对大会话有静默缺口。修复：新增 `wholeLogUsageFold`——经官方 `read(offset, length)` 分页折叠**整条**日志（一次一页内存有界、400 页硬帽、逐页套 `deriveSessionSummary` 并把展示帽提到页长，否则每页被再截一次）；close 快照移到 dispose **之后**（dispose 异常先快照再抛错，错误面不变）。`verify-usage-ledger`：11 → 12 checks（扫描帽压到 4、10 事件全量 1000 vs 旧 400）；host-check 的缓存读计数断言按新契约更新（删前快照刻意自读整条日志，读数 2 → 3）。
- **步数帽把缓存回放计入，≥maxRunSteps 的运行 resume 永远无法取得新步骤**（`lib/workflow-runs.js`，中等）：帽消息承诺「resume 可零成本续跑并进入新一代计数」，但上代全量命中在回放阶段就把新代预算吃光，此后所有新步骤拿 null——合法长编排与失控运行同罪。修复：帽按**本代净步数**判（`facadeCalls - stepsAtStart`，起点 = 缓存预热载入的继承步数）；缓存步骤仍计入总量（`maxRunSteps + stepsAtStart` 处收走），对同一缓存步骤的死循环依旧有界——完全不计命中会重开失控面（每次命中都落 journal，无帽即无界增长）。`verify-workflow-runs`：新增 capped-run resume 用例（三步回放免费、新步执行、仅 1 次 spawn；负样本确认修复前 stopped）。
- **面板 pnpm 编排无跨进程写锁与失败回滚**（`lib/patch-utils.js` + `lib/plugin-admin.js`，中等）：官方 installBundle 把整个操作（含 pnpm 与失败恢复 package.json + lockfile）包进 `withFileLock(waitMs: 120000)`，面板 `runPnpm` 裸跑——面板安装与官方 `dsh plugin add` 并发时两个 pnpm 同改一份 manifest/node_modules，官方的启动快照回滚可丢弃面板刚写入的依赖行，被杀的 pnpm 也留下半套状态无恢复。修复：新增 `withFileLockAsync`（同步锁的异步孪生——spawn 进不了同步锁的 Atomics.wait 段，async fn 交给同步变体等于拿锁返回 promise 的瞬间就放锁；同文件协议、ESRCH 接管、不可读记录只等不删、fail-open、进程内按路径 promise 链串行；两变体不得同路径嵌套，现状无此类调用），`runPnpm` 全部 spawn 入锁与官方真实互斥；install/remove 快照 `package.json` + `pnpm-lock.yaml`（与官方 RESTORED_FILES 同面，node_modules 不动留给下次成功 add 对账）失败恢复；`runPnpm` 改为可注入（与 webhook/web-search admins 的注入形状一致）。`verify-file-lock`：18 → 22 checks（同路径串行、跨 await 持锁、抛错释放且链条存活、活外来锁等待不偷 + 回滚恢复用例）。
- **项目保存库读侧不拒逐文件符号链接**（`lib/workflow-library.js`，中等）：目录级栅门只拒 `.dsh` 与 `.dsh/workflows` 两个**目录**链，`listSaved`/`getSaved` 对目录内单个 `<name>.json` 直接跟随——clone 一个携带 `.dsh/workflows/leak.json → 项目外 JSON` 的仓库，项目内任一会话（模型工具与面板皆可达）即可读穿到项目外任意 JSON 可解析文件；写/删路径安全（temp+rename 替换链接本身、delete 摘链接），缺口仅在读。修复：读侧逐条目 `isFile` 门（拒 symlink 与目录冒充）+ 项目条目 realpath 包含性复验（抗检查与读之间的换链窗口），拒绝条目按不存在处理。`verify-workflow-tools`：新增真实库用例（负样本确认旧代码把链接目标列进清单；无符号链接特权的平台由目录冒充用例覆盖同一拒绝分支）。
- **项目 Stop 钩子无续跑上限，repo 可控配置可无限烧 token**（`lib/project-hooks.js`，中等）：总是 deny 的 Stop 钩子（`.agents/hooks.json` 随仓库走）曾能让每个 turn 结束都被拒绝 → steer → 再跑 → 再拒绝，直到手动取消；官方桥同位代码有 `TODO(stop-loop-guard)` 未修，插件如实镜像了该宿主级缺口。修复：插件侧先加护栏——按会话计连续 deny 次数，帽 3 次即放行停止（不再 steer）并告警（点名会话与修复指引），非 deny 断链归零，LRU 有界（1000）。`verify-project-hooks`：31 → 32 checks（前三连 steer、第 4 次放行、告警点名、断链重置）。
- **侧边栏菜单注入的会话标题解析缺第三种宿主文案，可致复制错会话 ID**（`src/client/session-title.js` + `src/client/impl.js`，中等）：解析曾只认两种带引号的 aria-label（zh `会话"<title>"的操作` / en `Session "<title>" actions`），而 dsh 现行英文是无引号的 `Session actions for {name}`（ui-workspace locales）——落到 strip 兜底产出垃圾标题 "actions for …"，模糊匹配层可能唯一命中标题恰含该子串的**别的**会话并把其 ID 复制进剪贴板。修复：解析抽为零依赖纯函数 `sessionTitleFromLabel`（impl.js 顶层引用 loader 的 `require`，无法在 Node 直测；新模块随构建内联进入口 chunk），补无引号形状，并**删除 strip 兜底**——未知文案形状宁可拒绝注入（fail-closed），不再产出自信的垃圾标题给匹配器动手。
- **归档会话的行菜单不被注入**（`src/client/impl.js`，中等）：菜单分类器只认「归档会话 / Archive session」，而归档行的官方菜单项是「取消归档 / Unarchive session」——两个分支都不命中，归档会话一行菜单拿不到注入项（复制会话 ID 只剩面板页入口）。修复：补两个记号；i18n 裸 CJK 豁免单同步补词条（宿主 DOM 文本探针，与「归档会话」同类）。

### Changed

- run-gate 42 → 43 步：新增 `verify-menu-injection`（宿主文案契约：三形状解析 + 拒绝面 + 归档分类源级钉）；run-gate 注释与 ARCHITECTURE/COMPAT 的步数口径同步（`verify-doc-claims` 现钉 43 步 / 5 静态 / 17+14 配置键 / 91 方法 14 命名空间）。客户端 bundle 重建（session-title 内联进入口 chunk）。

## [1.27.19] - 2026-10-15

### Fixed

- **usage 台账合并按「写入时间」而非「测量时间」取胜，被删会话的最终用量可被并发读路径的陈旧行静默回退**（`lib/usage-ledger.js`，严重）：删前快照 F（数字更大、测量更新）落盘后，后台扫描在 `list()` 与合并的 await 间隙里拿到删除前的陈旧快照 P，`lastSeenAt=now` 更新而无条件覆盖——数字回退成旧值且日志已删、再无恢复来源；跨实例变体同型（`unionUsageEntries` 同样按 lastSeenAt 整行取胜）。修复：六个累计计数器（input/output/cacheRead/cacheWrite/userMsgs/assistantMsgs）在 `mergeUsageLedger` 与 `unionUsageEntries` 两处改为**逐字段取最大**的单调合并——同一会话 id 的计数是累计量（日志只增、折叠是前缀折叠），后到的测量只会更大，更小的 incoming 是陈旧测量而非更正；归因字段（title/project/createdAt）与 lastSeenAt 仍按新行刷新，`changed` 判定随之精确保留（无增量的刷新依旧不落盘）。`verify-usage-ledger`：10 → 11 checks（陈旧读不回退已存行、缺席后按最终数字留档、真实增量照常落账、跨进程 union 取大）。
- **workflow owner claim 的「检查 → 写声明」不是原子的，共享 DSH_HOME 的多实例并发 amend/resume 可全部通过检查双跑**（`lib/workflow-runs.js`，严重）：`assertNoForeignOwner` 与 `writeOwnerClaims` 之间隔着同步代码且无跨进程互斥——两个实例同时 resume 同一 run，双方都读到"无声明"再各自写声明、各自编译起跑（1.27.18 把声明提前到编译前只堵住了时序缺口，交错缺口仍在）。同根缺口：claim 是裸 `writeFileSync`（撕裂 JSON 被读方按"无声明"放行，静默失去保护）；`clearOwnerClaim` 无条件 unlink（执行期间声明被接管者覆写时，落定会删掉**别人的活声明**，第三个实例随之放行，双跑放大成三跑）。修复：检查/写入/撤销三步全部纳入 `<id>.owner.lock` 这把跨进程锁（与 patch/JSON 写同款纪律，抛错即释放，等待 3 秒 fail-open 取舍不变）；claim 改 temp+rename 原子 JSON 写；撤销先重读验身份——只删自己的、已死进程的或已撕裂的声明，接管者的活声明留下并告警。崩溃残留 + pid 复用的死声明读成活声明时，拒绝错误信息点名 claim 文件路径，确认另一实例已不在后手删即恢复（不做基于 `at` 的年龄仲裁：工作流可合法运行数小时，按年龄抢声明会偷走长任务的防双跑保护）。`verify-workflow-runs`：47 → 48 checks（外来活声明在他人落定后存活、手工 override 恢复可续跑、claim 是完整原子 JSON、拒绝路径锁不残留、撕裂声明被原子写覆写并在落定时整链清理）。
- **MCP reconnect 校验在单侧缺省时失效，可写出让整个 profile 无法启动的行**（`lib/mcp-probe.js`，严重）：`initialDelayMs > maxDelayMs` 拿**原始值**比较，手写行只带 `reconnect: { initialDelayMs: 60000 }` 时 `60000 > undefined` 为 false 放行——而宿主 `resolveReconnectPolicy` 先补两侧默认（500/30000）再判即抛，dsh-mcp-client 载入失败拒启整个 profile，恰是 validateMcpConfig 声明要杜绝的事态。修复：对齐宿主次序——先按 `RECONNECT_DEFAULTS`（500/30000）补齐再判倒置，并为两侧补上与宿主一致的 `MAX_TIMER_DELAY_MS`（2147483647）上界（超界值原本能过正数检查、照样在 boot 处失败）。保存路径与探测路径共用该校验（`lib/mcp-admin.js` 两处调用点同源）。`verify-mcp-admin`：7 → 8 checks。
- **git 基准把「有提交仓库的 rev-parse 瞬时失败」与「未生 HEAD」混为一谈，空树基准让整仓库按"新增"统计且无 error 旗标**（`lib/session-admin.js`，严重）：refs 损坏、半完成的 gc/rebase 使 `rev-parse HEAD` 失败而仓库实际有提交时，无条件回落空树——`git diff <空树>` 把每个被改文件的全部行算成 `+N`，fileStats 呈现天文数字、gitDiff 呈现整树 diff，两者都带 `error: null`。修复：新增纯函数 `gitBaselineDecision`（`lib/index.js` 同步再导出）按两次探测分类——HEAD 解析成功用 HEAD；失败且 `rev-list --all --count` 为 0（真未生）保留空树基准；有提交或无法分类一律**拒绝**并返回错误，`computeFileStats`/`gitDiff` 消费点按 git 故障形状上报（拒绝理由按"有提交的 refs 故障"与"非仓库/无法分类"两种情形分开措辞）。额外成本只落在 rev-parse 失败的罕见路径上。`verify-todo-panel`：31 → 33 checks（决策函数四分支钉死 + 真实未生 HEAD 仓库经空树基准仍出全量统计的端到端）。
- **`installScripts` 默认值从 `allow` 收紧为 `registry-only`**（`lib/index.js` + `lib/plugin-admin.js`，安全）：默认配置下浏览器一次 `pluginAdmin/install` RPC 就能以操作者全量凭据环境（只剔 `DSH_*`，含 API key 等凭据——§5 声明的刻意取舍）执行任意远程仓库的 prepare 脚本，是本插件最宽的信任面。新默认下 registry 包与本机路径照常装且可跑脚本（原生模块的 prepare 不受影响），任意远程仓库/协议规格在 pnpm 启动**之前**直接拒绝（拒绝成本为零）；需要远程规格的部署显式配 `installScripts: 'allow'` 恢复与 `dsh plugin add` 的完全平价。模块级兜底默认（`applyPluginAdmin` 对直连调用方）同步翻转，`docs/ARCHITECTURE.md` 配置表与 §5 三处口径同步更新，`host-check` 三处默认值断言翻转并如实改写其理由注释。
- **patch 文件带 UTF-8 BOM 时首个顶级块对所有管理面不可见**（`lib/patch-utils.js` + `lib/project-agents.js`，中等）：块扫描锚定第 0 列的 `^- `，`\uFEFF- id: …` 匹配不到——首个顶级块（若是 MCP 行）从面板消失，下一次 upsert 会在它旁边再写一行（宿主启动报 serverName 重复），而 js-yaml 容忍 BOM、宿主照常启动，病灶被掩盖。修复：BOM 在唯一读取入口 `readPatchLines` 剥离（全部 admin 模块同享）；`parseCommandFrontmatter` 同款剥离（BOM'd 命令文件原本被读成"无 frontmatter"）。`verify-overlays`：15 → 16 checks；`verify-project-commands` 在原 frontmatter 检查内补 BOM 断言。
- **verify-doc-claims 钉住「91 方法 / 14 命名空间」**（`scripts/verify-doc-claims.mjs`，轻微）：RPC 表面计数是文档里最承重也最易漂的数字，此前只有 `host-check` 的间接覆盖。新增第 7 项断言：直接导入 `lib/rpc-manifest.js`（纯冻结表数据），把 ARCHITECTURE.md 的 "N 方法 / M 命名空间" 与真实命名空间/方法计数逐值比对，摘要行同步携带该计数。

## [1.27.18] - 2026-10-14

### Fixed

- **跨进程锁与宿主 `@deepseek-ai/dsh-atomic-write` 同名不同义：核心读不懂插件的锁、插件的年龄窗口会删核心的活锁**（`lib/patch-utils.js`，严重）：插件锁是 `<file>.dsh-admin.lock` 里的 JSON `{pid, at}`，宿主锁是 `<file>.lock` 里的纯文本 `<pid>\n`。两者在**同一个名字空间**里相遇（`runPluginCommand` 就是用 `withFileLock(join(dir,'package.json'))` 包 pnpm 的）：宿主的 `holderExited` 对 JSON 记录判定不可解析 → **永久等待**（宿主注释明说「记录不完整时等待而非接管」）；而插件的 30 秒 `LOCK_STALE_MS` 年龄窗口会在宿主进程明明活着时（mtime 只是老了）把宿主的锁删掉，把「防丢失更新」变成「丢失更新源」。修复：锁名/内容/接管判据全部对齐宿主——`<file>.lock` + `process.pid + '\n`；接管只认 `process.kill(pid,0)` 的 **ESRCH**（删掉年龄窗口与 `LOCK_GRACE_MS`：mtime 永远不能作为夺走活锁的理由）；记录不可读（旧 JSON 形状、越界 pid、create 与 write 之间的半写）**一律等待不删除**，与宿主对不完整记录同款；每次 `unlink` 前重读记录验身份（`releaseOwnLock` / `takeoverLock`），临界区中途易主的锁不被误删。唯一比宿主更严的一处：本进程 pid 名下但 `heldLockPaths` 未登记的锁直接接管（崩溃残留 / pid 复用——宿主没有进程内持有者集合，做不到）。插件的 fail-open（3 秒后照写）取舍不变（ARCHITECTURE §2 声明在案），原子 temp+rename 仍保证文件完整。`verify-file-lock`：16 → 17 checks（本进程残留锁被接管而不空等预算；不可读记录被等待、锁文件存活，旧的「年龄过期即回收」用例随之替换）。
- **workflow realm 的 facade 成员返回宿主 realm 的 Promise，脚本一步拿到宿主 `Function`**（`lib/workflow-realm-shared.js`，安全/严重）：`invoke(...)` 的返回值是宿主 realm 派生的 promise，而 `Promise.prototype.then` 用**接收者所在 realm 的构造**——把这样的 promise 直接交到脚本手上，`p.constructor.constructor('return process')()` 一步就是宿主的 `Function`，vm realm 的全部隔离（`agent`/`shell` 返回值、错误对象原型链全在 realm 内）在「脚本拿到 facade 的那一刻」就漏了。`phase`/`log`/`report`/`ask` 四个成员是最后一处：它们返回 `invoke(...)` 的裸 promise。修复：四个成员改为 realm 侧 `async` 函数——外层 promise 由本 realm 的 `Promise` 构造，宿主 promise 只在体内被 adopt（`agent`/`shell`/`parallel`/`pipeline` 走的 `gatedInvoke` 本就是 async，已合规）。realm 内联探针钉死六个成员全部返回 realm Promise，且 `p.constructor.constructor('return process')()` 取不到宿主 process。
- **workflow owner claim 写在 settle 里，编译窗口内跨实例双跑仍成立**（`lib/workflow-runs.js`，严重）：1.27.17 把派生链声明补到了 settle，但「通过三道检查」与「真正执行」之间隔着 `start` 的**编译**（esbuild 冷启动可达秒级）——声明落盘太晚，共享 DSH_HOME 的第二个实例能在这几秒内通过同样的检查，同一份 journal 被两个实例各跑一份。修复：声明提前到 `amendInner`/`resumeInner` 入口（编译之前）写，经新增的 `spec.ownerClaimIds` 交给 `start`：成功时并入 `handle.ownerClaimIds`（加本 run 自己的 id，堵另一实例对本 run 的 amend/resume）由 settle 的 finally 统一撤销；编译诊断拒绝路径无 handle 可接管，就地 `clearOwnerClaim` 回滚；`start` 抛在 handle 创建之前时调用方就地回滚（`clearOwnerClaim` 对不存在的 id 幂等）。`verify-workflow-runs`：45 → 47 checks。
- **删除会话的降级收据只留在宿主日志里，面板显示「已删除」**（`lib/session-admin.js` + `src/client/`，中等）：写租约拿不到（日志已消失、或竞争重试耗尽）时删除照常进行，但这是**没有跨进程护栏**的删除——宿主另一个实例可能正在写同一份日志。原实现 `ctx.logger.warn` 之后就返回 `{ deleted }`，操作者面板上看到的是与正常删除完全相同的成功提示。修复：降级原因从 `acquireDeleteWriteLease` 的返回值一路带到 `deleteSession`/`closeSession` 的 RPC 回执（`{ deleted, degraded }`，正常删除为 `null`），面板（会话列表与侧栏菜单两处）在 `degraded` 非空时改投 info toast 并附原因，i18n 补中英条目。`host-check`：日志消失路径钉住回执带 `degraded` 且点名 `cross-process guard`；幂等重删的回执形状同步更新。
- **`computeFileStats` 把「快照在但无 cwd」误判成会话已删除**（`lib/session-admin.js`，中等）：`snapshot` 缺失与 `cwd === ''` 合并进同一个 `missing: true` 分支，而后者是另一回事——持久层还认得这个会话，只是它的工作区没有可检视的目录（方法自己的 JSDoc 写明 `missing: false` 才是正确答案）。dock 轮询一个活会话却拿到 `missing`，会把它当已删除处理。修复：两个条件拆开，无快照 → `missing: true`；有快照无 cwd → 合法的空答案。
- **stdout 上限恰好切在没有分隔符的位置时，撕裂记录被当成真路径吃下去**（`lib/session-admin.js`，中等）：`status -z` 截断时 `lastIndexOf('\0')` 可能返回 −1（整段是一个被切半的记录），`slice(0, −1)` 反而**保留**了那条撕裂记录并吞掉最后一个字符；`diff --numstat` 的 `lastIndexOf('\n')` 同型。修复：无分隔符时整段丢弃（返回的 `truncated` 旗标才是告诉 dock 数据不完整的正路）。
- **插件 disable / HMR 后旧项目命令 fiber 不 dispose**（`lib/project-agents.js`，中等）：teardown 只清 watcher，fiber 挂在 agent 作用域、生命周期长于本插件上下文——插件禁用或热重载后，旧模块闭包注册的项目命令仍留在活会话上，而 `mounts` 一旦清空，`agent/disposed` 与 remount 的 dispose 路径永远够不着旧 fiber。修复：teardown 在清 watcher 后遍历 `mounts` 逐个 dispose fiber，并对 thenable fiber（`ctx.plugin` 可能返回 Promise）走 `Promise.resolve().then(dispose)` + catch（teardown 是同步 disposer，不能 await，fire-and-forget 且不产生未捕获 rejection）。
- **webhook 的 history / seen 损坏文件被下一次 flush 静默抹掉**（`lib/webhook-triggers.js`，中等）：`readHistoryFile`/`readSeenFile` 的 catch 分支返回空表继续——而 history 的 flush 是全量覆写，损坏现场不动则下一次 flush 就把它抹掉，事后与「手改/坏块」再也无法区分（seen 尤其要紧：它是投递幂等声明，被静默清空后重放的历史投递会**再次执行**）。修复：与 `readRulesFile` 同款，先改名 `.corrupt` 留证再按空表继续（改名失败不阻断读取）。同文件：`startWatch` 补 `webhookDisposed` 守卫——卸销先于已排队的 `startWatch` 执行时新建的 watcher 没人再关，HMR 下同目录残留两个监听器（与 cron-admin 的同款守卫一致）。
- **MCP 保存的 serverName 冲突检查扫全文件，其他插件的同名键把无关保存锁死**（`lib/mcp-admin.js`，中等）：全文件逐行匹配 `serverName:` 键，任何其他插件携带同名键的行都会让一次正常的 MCP 保存抛「出现在面板无法解析的手改块里」。修复：只扫 MCP 顶级块（`topLevelBlocks` + `isMcpBlock`，与 `mcpEntryViews` 同源），手改的坏形状行仍在这段区间里，检查初衷不变。同文件：`remove` 返回 `hotApplied: false` + `hotReason`——删除没有热卸载通道（`fiber.update` 只能换配置），删行后运行中的 server 仍挂载到重启，回执字段与 upsert 对齐说明这一点，面板才不会把「删了」误读成「立即下线」。
- **项目钩子配置若是符号链接，仓库借此把钩子执行伸到项目树之外**（`lib/project-hooks.js`，安全）：`statSync` 跟随链接，仓库受控配置因此能指向项目外的目标（project-agents 对命令文件早已拒绝链接）。修复：`lstatSync` 判符号链接即拒绝并 warn 一次（缓存与 size 拒绝同款：改文件前一直禁用）。
- **generic CLI 后端的 providerName 只查了 builtin 行，撞名的 generic 行各自保存成功**（`lib/subagent-admin.js`，中等）：唯一性检查的 `taken` 集合来自 builtin 行，而 generic 与 builtin（CLI backend）共享一个 providerName 命名空间——撞名的两行各自保存通过，下次启动的 reconcile 在 `DUPLICATE_PROVIDER` 上拒绝载入并**静默跳过后续后端**。修复：`taken` 追加 `parseCliBackends` 解析出的 providerName（builtin 路径已反向查过 generic，两侧现在对称）。
- **审计脱敏对数组元素关掉了键名通道，`apiKeys: [...]` 明文落盘**（`lib/audit-log.js`，安全）：数组元素以 `redact(item, undefined)` 递归，整个数组的键名判定被关掉，`apiKeys: ['…','…']` 原样进审计文件。同处 MCP headers/env 列表以 `{name:'X-Api-Key', value:'…'}`（GitLab CI 变量拼作 `key`/`value`）存储——键名是 `value`（不敏感），键名通道单独扫不到，密钥跟着进审计。修复：数组元素继承**父键**递归；识别 `{name|key, value}` 对，`value` 侧跟随 `name`/`key` 的判定。顺带补 `Authorization: Basic <base64>` 形状（与 Bearer 同级：载荷本身就是凭据，整值脱敏、scheme 保留可见）。`verify-audit-log`：17 → 18 checks。
- **`maskSecretMap` / `inheritSecretMap` 的 `__proto__` 键被赋值吞掉**（`lib/secret-fields.js`，安全）：`__proto__` 是 `Object.prototype` 上的访问器，普通赋值不创建属性而是**改原型**——键从脱敏键集里静默消失（编辑器无法往返），incoming 的对象值还会把原型换成脚本写的东西。修复：`Object.defineProperty` 落为普通自有数据属性（与 workflow-realm-shared 的同款守卫）。
- **cron 表达式无长度上限，逗号炸弹让每次 arm/rearm/触发都在事件循环上做 MB 级解析**（`lib/cron-admin.js`）：合法表达式只有 5–7 个字段，1024 字符上界挡住多 MB 表达式（它反正永远过不了 `parseCron` 校验）。
- **项目命令的 prompt / 描述无长度上限，一次误粘贴变成天文数字的会话输入**（`lib/command-hook-admin.js`）：prompt 与 hook command 的 32K 预算同级（32_000），描述与 matcher 的预算同级（1_000）——写边界即拒绝并点明上限。
- **`runCommandCaptured` 的超时杀子不可归因，「未完成」被读成成功**（`lib/run-command.js`）：改用宿主 spawn 的 `timeout` 选项后，超时杀子的 close 事件（code null）与其它异常关闭**无法区分**，`timedOut` 语义消失。修复：自有 kill 计时器（`timeoutMs > 0` 才武装，`0` 仍是「无超时」）置 `timedOut` 旗标并随结果返回，close/error 收尾清计时器；返回类型补 `timedOut` 字段。`verify-run-command`：8 → 9 checks。
- **todo dock 的清理门控让上一会话的时间戳滞留整个隐藏期**（`src/client/panels/todo.js`）：purge 以 `show` 为门，面板隐藏期间「in_progress」步骤的时间戳一直留在模块 Map 里。修复：purge 改为只要 `sessionId` 有效就跑；隐藏时空列表不构成「本会话步骤已结束」的证据，同会话遍历跳过，只清**其它会话**的条目。
- **客户端两个 body 级 MutationObserver 无防堆叠，HMR 下每次 apply 叠一个**（`src/client/impl.js`）：它们的 disposer 只经 `ctx.effect` teardown 跑；宿主热重载若在旧实例未卸销时重跑 `apply()`，每次 apply 叠一个 observer，每个 DOM 变动触发 N 次重绘/注入。修复：模块级 `activeNavIconObserver` / `activeMenuObserver`，各 setup 先 disconnect 自己上一次装的再观察（保持数量为 1），disposer 只在引用仍指向自己的 observer 时清模块引用。

## [1.27.17] - 2026-10-13

### Fixed

- **bridge/codex bridge 移除桥上最后一行后，cordis.patch.yml 落盘 `"\n"` 使 dsh 拒绝引导**（`lib/command-hook-admin.js`，严重）：`bridgeRemove`/`codexBridgeRemove` 把保留行 `filter(...).join('\n')` 后返回**字符串**，而 `writePatchHoldingLock` 的归一契约是「数组才走 `patchLinesToText`（空表落 `[]`，注释保留其上），字符串原样落盘」——当桥行是文件唯一内容（新 profile 上的常见形态：dsh 的 bundle 选择只写 profile manifest，不写这个文件）时，移除后落盘的就是 `"\n"`，`yaml.load` 读出 undefined，dsh 的 `parsePatchList` 抛「must be a top-level YAML array」、**插件整个 profile 无法引导**。用户面板上看到的是「移除一个钩子后插件面板全消失」。修复：两个移除函数返回行**数组**而非拼接文本，空余量经既有归一落 `[]`（与 v1.27.15 的 mcpAdmin/remove 同一陷阱；CHANGELOG 当时写的「全仓唯一绕过该兜底的写路径」据此证伪，该处已改述）。`verify-command-hooks`：29 → 31 checks（裸桥行移除后 patch 为 `[]\n`；带头部注释时注释保留在空表之上；codex 桥行同款）。
- **workflow 跨实例终态源双跑：派生链上的祖先未随派生 run 一并声明 owner claim**（`lib/workflow-runs.js`）：`hasDerivedActiveRun` 是进程内的、`assertNoForeignOwner` 只读**源 id 自己的**声明，而源 run 落定时自己的声明已在 settle 的 finally 里删掉——共享 DSH_HOME 的第二个实例 resume 出派生 run 后，第三个实例对源 id 的三道检查（无活句柄、无本进程派生、无声明）全部放行，同一份 journal 被两个实例各跑一份（worker + 子代理花费翻倍、两份 journal 互相覆盖）。派生关系只存在于内存，磁盘上看不见。修复：新增 `derivationChain`（沿 amendedFrom/resumedFrom 回溯到原始 run，visited 集合防手编 journal 的循环引用），settle 时 `writeOwnerClaims` 把链上每个 id 都写上本进程声明，落定时按「实际写成功过的 id 列表」精确撤销；resume/amend 的三道检查无需改动即堵上缺口（claim 活着就拒绝）。`verify-workflow-runs`：43 → 45 checks（第二个实例对派生中源 run 的 resume/amend 被拒；祖孙链上祖父与父同时受保护；派生 run 落定后全链释放、源重新可 resume——两例均在无修复时失败）。
- **`sessionAdmin` 对 registry 坏成员的防御只落地了 searchSessions 一处，list 的三处同型裸读与载荷投影仍会抛 TypeError**（`lib/session-admin.js`）：registry 成员跨 dsh 版本漂移（本文件自己记录过 `unarchiveSession` 在 0.1.5-rc.2 缺失），一个 `null` 成员让两处 `find(... => ws.sessionIds.includes(...))` 抛、list 的分组循环抛、返回载荷的 `workspaces.map` 抛——会话面板的核心读路径整体打挂。1.27.16 的 changelog 声称三处已归一，实际只落地 searchSessions 一处（该节已改述）。修复：共享 `registryMemberSessionIds`（形状合法返回数组、否则 null），分组循环与两处 `find()` 统一改用（坏成员降级为 ungrouped 而非抛错）；载荷投影过滤 null/原始值成员。`verify-todo-panel`：30 → 31 checks（null / 原始值 / 非数组 sessionIds 三种坏成员下 list 不抛、合法成员的分组仍生效、载荷投影无空洞）。

## [1.27.16] - 2026-10-12

### Fixed

- **MCP stdio 配置的参数/命令携带换行符可构成命令注入**（`lib/mcp-probe.js`，安全）：`validateMcpConfig` 与探测层闸门完整封堵了 `"`（args 及带 args 的 command）与 `%`（win32 非 `.exe` 路径），但 `\n`/`\r` 三层全放行——而 cmd.exe 是**行式**解析器，`spawnMcpCommand` 对非 `.exe` 命令按 cross-spawn 同款拼 `cmd.exe /d /s /c "<command + args>"`，嵌在 `/c` 串里的换行等效**命令分隔符**（业界熟知的 `.cmd` shim 注入向量，Node CVE-2024-27980 同源）。链路：一条 `args: ["a\n<任意命令>"]` 的恶意条目（无引号、无 `%`，两层校验均过；来源常是「从教程/issue 粘贴配置」）→ 面板「测试连接」即执行第二行，且该行会被真实 dsh-mcp-client（同款包装）在每次 profile 启动时执行——**持久化即执行**。inline `command`（args 为空）同样可注入：`splitCommandLine` 把换行当 token 内容、经 `escapeCmdArg` 的引号原样进包装串。修复：写边界对 args 逐项与 `command`（无论 args 是否为空）拒绝全部 C0 控制字符（`/[\u0000-\u001f]/`——真实 argv token 与可执行名不含它们，无误伤；`env` 是环境块不是命令行材料，刻意不设门）；探测层加镜像闸门，修复前落盘的遗留行在 spawn 前得到指明原因的拒绝。`mcpEntryLines` 的 `JSON.stringify` 序列化本就把换行转义成 `\n`（YAML 行安全），注入面只在命令行。`verify-mcp-admin`：6 → 7 checks（args 换行/回车、inline command 换行拒绝；env 不设门；干净配置放行）。
- **`cwdInKnownWorkspaces` 与 `assertInsideTrustedRoot` 对调用方原始拼写先 `realpathSync` 后拒绝，UNC 形状先完成一次出站 SMB 认证**（`lib/project-hooks.js` / `lib/subagent-admin.js`，安全）：716002e 给 `canonicalWorkspacePath` 与 `assertRevealablePath` 加了「先判形状、再碰文件系统」，但同族第三入口漏了——浏览器经 `projectAdmin/list` 传入的原始 cwd 在 `cwdInKnownWorkspaces.canonical` 里直接 `realpathSync`，`\\attacker\share\x` 形状的拒绝发生在 NTLM 凭据已上线之后（本仓库自评为「唯一泄漏凭据而非仅报错」的形状）；`assertInsideTrustedRoot` 的 `realpathIfExists(value) ?? realpathIfExists(dirname(value))` 对浏览器供给的 CLI 后端 `command`/`cwd` 同型（dirname 兜底连父目录也解析一次）。修复：两个入口在触碰文件系统**之前**对原始拼写做 `\\`/`//` 前缀短路（远程拼写永远不可能落在本地可信根内，短路落到同一个拒绝，错误消息不变）。
- **仅配置 SessionStart 钩子的项目永远无法通过确认门**（`lib/project-hooks.js`）：SessionStart 以 `canAsk=false` 触发只做捕获，唯一的提问入口在该事件自身有 groups 的在途触发里——SessionStart-only 配置下，会话的每个在途事件都因本事件无 groups 提前返回，捕获的钩子在等一个永远不会到来的确认，日志却承诺「将在确认后补跑」。修复：`runEvent` 的空组分支在 `canAsk` 且该会话有挂起捕获时点燃确认（`hooksTrustAllows` 自带 inflight 去重、决定记忆与 allow 后的 drain，fire-and-forget 不阻塞本事件管线）——同项目的任一在途触发都成为确认机会，捕获语义闭环。`verify-project-hooks`：30 → 31 checks（SessionStart-only 项目的确认从同项目的在途触发点燃、捕获的钩子补跑且上下文落地）。
- **workflow 的步数总量帽与 steps `opts` 字段帽补齐治理层的第三、四个漏网方向**（`lib/workflow-runs.js`）：空闲看门狗只回收「无 facade 活动」的 run，`while (!done) { await agent(...) }` 且 `done` 永不翻转的脚本每步都是活动信号——新 run 无限烧子代理调用（全局信号量只限并发、不限总量），amend/resume 的 cache-hit 变体则以零成本无限刷 journal。修复：单 run facade 调用总量帽（`deps.maxRunSteps`，默认 1000，测试注入面；按 after 计数含 cache-hit，与面板 stepCount 同口径），到达即走 idle-timeout 同一条回收路径（abort → 落定预算 → terminate），journal 留 `steps-cap` 行；误杀不是终局——resume 以旧 journal 为缓存源起新一代 run（计数随代重置），已完成步骤零成本回放。同文件：步骤条目的 `opts` 是脚本可控 JSON（单对象 `agent({...})` 形态把 prompt 之外的所有键吸进去），`{ ...e }` 展开让它绕过单字段预算原样落盘、单步可达桥帽 4M 字符，`readStepsFile` 整读回内存——新增 `capStepOpts`（超帽折为截断预览串）接入三处 push 点（fingerprint 只取白名单字段、缓存只回放 outcome，截断是纯展示投影）。`verify-workflow-runs`：40 → 42 checks（死循环 run 在帽内回收且 journal 留痕、子代理调用有界；超帽 opts 降级、预算内 opts 原样）。
- **超桥帽的 `log`/`phase`/`report` 把整个运行报废成误导性的 "worker crashed"**（`lib/workflow-realm-worker.js`）：realm 侧对这三个 fire-and-forget 进度成员承诺「降级为占位符，运行继续」，但只兜了「序列化抛错」半边——「建串成功但超桥帽」在 worker `invoke` 里 `Promise.reject`，而调用点几乎不会 await，rejection 成 worker unhandledRejection → 运行以 `workflow worker crashed` 落定。修复：worker 对这三个成员的超帽参数降级为占位文本（恒小于帽，report 的键按 256 字符裁剪）照常过桥投递；`agent`/`shell`/`ask` 是契约调用，超帽照旧 per-call reject。`verify-workflow-engine`：63 → 64 checks（三个成员超帽降级且运行落定为完成；契约成员超帽仍干净拒绝）。
- **`sessionAdmin.list()` 对 registry 成员与 `createdAt` 的防御标准未贯彻，单个坏 header 可拖垮整个会话面板**（`lib/session-admin.js`）：同一函数在注释里明确「undefined 会 trip typert 的 assertJsonValue」并对 cwd/parentSession/workspaceId/title 全部 `?? null`，唯独 `createdAt` 裸传——缺该字段的旧格式 header 轻则让排序产出 NaN、重则整条 list RPC 在 typert 边界报错（search 路径的同一字段反而归一了，同模块双标）；`registry.archivedSessionIds` 与 searchSessions 路径的 `ws.sessionIds` 裸读，而 workspace-admin.js 对同一宿主成员做了 `Array.isArray` 归一。修复：这几处按既有先例归一（`createdAt ?? null` + 排序 `Number() || 0` 容忍非数值；`sessionIds`/`archivedSessionIds` 非数组按空集），registry 成员跨版本漂移时降级为空集而不是打挂核心读路径。（list 分组循环、两处 `find()` 与载荷投影的同型裸读本轮遗漏，1.27.17 补齐——见该节。）
- **子进程输出按 chunk 逐段 `toString`，多字节 UTF-8 序列跨 chunk 即损坏**（`lib/run-command.js`）：`stdout += chunk` / `stderrTail += chunk` 对 Buffer 隐式逐块解码，CJK/emoji 的多字节序列恰好跨 chunk 边界（活跃管道 ~64 KiB 一片）时解码出 U+FFFD 乱码——git 的中文路径/提交说明、工具的本地化 stderr 是稳定复现面。修复：两路换 `StringDecoder`（持有残缺序列等待续到），close/error 收尾 `end()` 冲刷尾序列。`verify-run-command`：4 → 5 checks（首两字节与尾字节分两次写入的 `测` 解码为单字符）。
- **`sessionAdmin.unarchive` 在未挂载 workspaceRegistry 时伪造成功**（`lib/session-admin.js`）：archive 对 `registry === null` 抛「未挂载 dsh-workspace」，unarchive 却落进 `removeFromArchivedSet` 的静默跳过分支后返回 `{ unarchived }`——显式手势对着从未被修改的归档集报告成功。修复：与 archive 同型 fail-loud；顺带把动词检查改为直接调 registry（预检已保证形状，不再经静默跳过helper）。`host-check`：CLI 挂载场景同步钉住拒绝。
- **git 基准未归一：未生 HEAD 的新仓库把真实改动误报成 git 故障**（`lib/session-admin.js`）：`fileStats` 的 `diff --numstat HEAD` 与 `gitDiff` 的 `git diff HEAD` 在 fresh repo（`git init` 后无提交）上 exit 128「unknown revision」——复制差异按钮拿到「git diff 失败……无法确认工作区状态」，统计折行的 ±计数静默缺失。修复：共享 `gitBaselineRef`（`rev-parse --verify --quiet HEAD` 探测，未生则落 git 文档化的空树常量）——空树基准给出已暂存内容的真实 diff，首个提交落地后语义与 HEAD 逐字节一致；sha256 对象格式的仓库维持旧行为（同一失败面，无回归）。`host-check` 新场景：真实 `git init` + 暂存不提交 → `fileStats`/`gitDiff` 均无 error 且内容在（git 缺失环境跳过）。
- **导出/健康报告把「恰好等于上限」误标为已截断**（`lib/session-admin.js`）：读取取 `read(0, cap)` 而判定用 `events.length >= cap`——恰好 cap 条的会话被盖上「内容已截断」横幅、文件名与「已截断」健康摘要，实际一字未少。修复：`sessionEventsWithTruncationFlag` 多读一条（cap+1），仅真溢出才置旗标；exportSession 与 healthReport 两个判定点换用。`host-check` 新场景：`sessionExportEventCap: 3` 注入下，3 条 → 无旗标无横幅、4 条 → 旗标 + 横幅 + 摘要齐备。
- **`isSessionLogGone` 的 message 回退过宽，任何含 "not found" 的打开失败都会跳过跨进程删除租约**（`lib/session-admin.js`）：类名主信号之外的正则兜底不校验归属，锁路径/profile 目录的无关 ENOENT 也会被当「日志已消失」而免租约直删；且该分支静默返回、无可观测性。修复：回退要求报错消息包含 sessionId（老宿主消息恒点名 id）；分支补 warn（与相邻「其他失败也免租约」分支同一诚实标准）。
- **store 迁移链对返回空的 migrate 步骤静默沿用旧数据却标记迁移成功**（`lib/store-version.js`）：`next === undefined || next === null` 时旧实现跳过赋值但照常记账 `applied` 并推进 `version`——结果把 `version: current` 盖在旧形状上、下次保存把误读数据写回，恰是该模块存在要防的静默损坏。修复：空返回判 `unmigratable`（reason 点名死步骤），走 `assertStoreReadable` 既有响亮拒绝路径。`verify-store-version`：10 → 11 checks（null/undefined 同判、raw 原样上报、拒绝路径可达）。
- **`cliInstall` 无视 npm 步骤的 `ok:false`，安装失败照常返回 `ok:true`**（`lib/subagent-admin.js`）：`npmInstall` 以 `{ ok, output }` 报告结果从不抛错，循环只收集 output——失败的 `npm install -g` 落得与成功同一 `{ ok: true }` 裁决，失败原因埋在 output 文本里（与 uninstall 侧 pnpm remove 的诚实规则相悖）。修复：`step.ok !== true` 即抛（带步骤完整 output），中止后续步骤——runner 先装的顺序本就为 provider 失败时保住 runner 的成功，复核（stillMissing）只在每步都跑过时才有意义。
- **generic CLI 后端的 env 基线在文件锁外读取**（`lib/subagent-admin.js`）：`storedEnv`（凭据所在）在 `withFileLock` 之前读出，`effective` 全部在锁内消费——共享 profile 的第二实例在读取与拿锁之间的行写入（含 env 改动）会被本实例按陈旧基线覆盖。修复：基线读取与 `effective` 构造移入锁内（复用锁内已读的 `previous`），env 继承契约（缺省保整表、空值保单值）随注释一并落位。
- **`runtimeInterrupt` 不守动词存在性**（`lib/subagent-admin.js`）：`runtimePrompt` 对 `prompt` 有版本守卫，`interrupt` 裸调——无该动词的老宿主上呈现为裸 `is not a function` TypeError。修复：同型守卫（`不支持 interrupt（需 dsh ≥ 0.1.5-rc.2）`）。`verify-subagents-host`：26 → 27 checks（损坏 journal 行不泄原始字节 + interrupt/prompt 守卫对称；见下条）。
- **journal 损坏行把原始字节前 80 字符直接外发**（`lib/subagent-admin.js`）：写侧 mask 只保护解析成功的记录，解析失败的半写入行恰是最可能携带 env 明文的形状，`history()` 却把它原文放进 `id` 字段跨 RPC 边界。修复：损坏行只报形状（`无法解析的行，N 字节`），永不外发内容。
- **generic CLI 提供者的 boot reconcile 逐行裸跑，一行失败连坐全部后行**（`lib/subagent-admin.js`）：`ensureGenericProvider` 在 `registerProvider` 抛错（历史上就是重复 providerName 的形状）时中止循环，其后所有行整个进程生命周期不挂载。修复：逐行 try/catch + 点名告警，邻居照常挂载。
- **hooks 启停双写的撕裂状态无自愈**（`lib/command-hook-admin.js`）：两次独立原子写之间崩溃（或两阶段保存出现前的旧库）把同一条钩子留在两侧——bridge 只跑 hooks.json，disabled 孪本让面板显示两次、且让用户以为它已停用，删除单侧后另一侧仍阴魂不散。修复：锁内变更路径先摘除 disabled 侧与 enabled 侧完全同形（event/matcher/command）的孪本再读改写。`verify-command-hooks`：28 → 29 checks（撕裂态列表见两条、变更后两侧皆清、空 sidecar 摘除）。
- **saveCommand 改名的 `rmSync` 无重试且失败时隐瞒真实状态**（`lib/command-hook-admin.js`）：Windows 上新写文件立刻删除旧文件常遇瞬时 EBUSY/EPERM（AV/索引器/并发读），旧实现裸抛——而此刻新文件已落盘，裸 EPERM 让「保存失败」与「新旧并存」两种状态无法区分。修复：50/150/400ms 同步重试（与 withFileLock 同款 Atomics.wait 纪律）；仍失败则抛点名真相的消息（新命令已保存、旧文件路径、请手动删除）。
- **workspaceAdmin 十个动词只有 `unarchiveSession` 有存在性守卫**（`lib/workspace-admin.js`）：create/setTitle/delete/insertBefore/attachSession/detachSession/insertSessionBefore/archiveSession/status 九处裸调——宿主改名或移除任一动词时面板看到的是裸 `TypeError: ... is not a function`。修复：共享 `callVerb`（缺动词报「缺少 X() — dsh 版本变了？」，与 unarchiveSession 同型）收口全部裸调。`verify-workspace-admin`：7 → 8 scenarios（registry 缺 create、workspace 缺 setTitle 两侧代表）。
- **workspace-path 的命名空间拒绝文案只列举 Win32 形状**（`lib/workspace-path.js`）：`isNamespacePath` 同时匹配 `/./`、`/?/` 斜杠拼写，但四处报错文案只说「Win32 namespace prefix (\\\\?\\ or \\\\.\\)」——被拒形状与所述不符。修复：文案如实列举「namespace prefix（含斜杠拼写）」。
- **webSearch 的 `mutateWebRow` 块内替换循环不限定 config 块边界**（`lib/web-search-admin.js`）：扫描直达整个 web 行末尾——行内更深嵌套的同名 `searchProvider:` 键（别的 mapping 的键）会被误当 provider 指针改写。修复：扫描止于首个缩进 ≤ config 行的行（块边界），指针缺席时按插入路径落位，嵌套键原样存活。`verify-web-search-admin`：19 → 20 scenarios（config 无指针 + 嵌套键在场的行：指针按子缩进插入、嵌套键不被动）。
- **workflow amend 的 owner claim 校验先于 run 存在性裁决**（`lib/workflow-runs.js`）：记录已不存在而 claim 文件残留时，amend 把一个不存在的 run 报成「正在另一实例执行」——id 拼错与真在跑在面板上无法区分；resume 的次序（先存在后 claim）才是对的。修复：`assertNoForeignOwner` 移到 `loadRecord` 之后，两动词次序一致。`verify-workflow-runs`：42 → 43 checks（残留 claim + 无记录 → not found；对照：记录在 + 活他实例 claim → owner 拒绝）。
- **saveSaved 的 scope 改道无白名单，垃圾拼写静默落全局**（`lib/workflow-library.js`）：`非 'project' 一律走全局` 的分支对 'gloabl'/'Global' 等拼写错误照常改道——条目静默写到**全局同名位置**（可覆盖旧记录），而调用方以为写进了项目库；deleteSaved 早已给自己装了同款栅门。修复：镜像 deleteSaved 的白名单（非 global/project fail-loud，undefined 沿用全局默认）。`verify-workflow-admin`：21 → 22 checks（拼写错误拒绝、全局旧记录存活、undefined 仍默认全局）。
- **workflow 保存库读取的三处 fallback 吞掉第一现场错误**（`lib/workflow-tools.js` + `lib/workflow-command.js`）：`run_saved`/`list_saved` 与斜杠命令的 `readSavedTolerant` 在项目级读取失败时静默降级全局——降级本身是刻意设计（cwd 会话中途被删不该炸工具），但吞错让一次项目级故障呈现为笼统的 "not found"/缺条目，且双侧都失败时第二个异常裸抛出 execute()。修复：降级保留、原因如实携带（run_saved 的 not-found 消息缀项目级失败原因、双侧失败按 errorBody 结构化回报第一现场；list_saved 载荷带 `projectReadError`；readSavedTolerant 双炸改抛第一个错误，fallback 回声不再盖主因）。`verify-workflow-command`：11 → 12 checks（降级保住、双炸抛第一现场）。
- **esbuild 缺失时的降级诊断不指认 TS 特征位置**（`lib/workflow-engine.js`）：no-esbuild 回退只说「looks like TS」，作者得把同一组启发式在脑内重跑一遍才找得到该改的行。修复：导出 `firstTsFeature`（与 `looksLikeTs` 同四模式、同全脚本语义，报首个命中的 1 基行号与原文行），降级诊断带 `location` 与命中行文本；`looksLikeTs` 改为其布尔包装（行为不变）。`verify-workflow-engine`：64 → 65 checks（行号对应用户脚本、多模式取最早、纯 JS 报 null）。

## [1.27.15] - 2026-10-11

### Fixed

- **`mcpAdmin/remove` 删光最后一个 MCP 条目把 cordis.patch.yml 写成裸换行，宿主下次启动即拒**（`lib/mcp-admin.js`）：remove 的 mutate 回调把残行 `.join('\n').trimEnd() + '\n'` 成**字符串**返回，而 `writePatchHoldingLock` 只对**数组**走 `patchLinesToText` 的空表归一——（当时评估为「全仓唯一绕过该兜底的写路径」，实则是第一处被发现的：bridge/codex bridge 的同款陷阱见 1.27.17，该节亦已改述。）新 profile 上「面板添加一个 server → 删除 → 重启」即可复现：盘上 patch 变 `"\n"`，`yaml.load` 得 undefined，宿主按 boot-critical 契约抛「must be a top-level YAML array」拒绝启动，RPC 本身却返回 `ok:true`。修复：返回 lines 数组交给 `patchLinesToText`（与 setEnabled/overlay/web-search 全部写路径对齐）——空表归一为 `[]`（注释保留其上），正常内容逐字节不变。新 `verify-mcp-admin.mjs` 盯落盘字节：0 → 6 checks（删光→`[]`、带头注释→`# x\n[]`、同块/异块兄弟存活、拒绝写不留字节、审计留痕）；此前 mcp-admin 宿主半没有任何 verify 脚本覆盖。
- **workflow 的 amend/resume 把「截断降级后的产物」当真值回放给脚本**（`lib/workflow-runs.js`）：步骤落盘对超 8192 字符的 outcome 做降级投影（对象折成截断 JSON 预览字符串），而降级发生在入列时、内存与 JSONL 同源——amend/resume 的缓存表恰从这些降级条目构建，命中后原样回放。三类后果：agent 步骤的长报告回放残片；shell 结果对象降级成字符串后 `result.exitCode` 变 `undefined`，控制流静默走偏；`timedOut` 嗅探要求对象形状，超帽的超时 shell 步骤被当成功值缓存（与「缓存住超时会让续跑永远回放那个超时」的既有意图相反）。违反缓存的方向承诺（「多花调用，不给错值」）。修复：`journalOutcome` 把降级判定改为「值 + 旗标」双返回，降级条目带 `outcomeTruncated` 落盘，缓存加载把它与 null/超时同列（瞬时失败语义，重跑）；旗标引入前的旧 journal 按「精确长度（8197）+ 截断标记」启发式识别（误判代价只是一次重跑，绝不是错值）。`verify-workflow-runs`：37 → 40 checks（超帽 outcome 落盘带旗标且 amend 重跑拿新值、小产物仍命中缓存、旧格式残片不回放）。
- **workflow `shell()` 缺省 workdir 落在 dsh 进程目录而非会话工作区**（`lib/workflow-engine.js`）：缺省时 spec 不带 workdir，执行器默认链 `config cwd ?? process.cwd()` 兜底——脚本写 `shell('git status')` 会在部署启动目录拿到「真实的」错误数据，相对 `workdir` 也按进程 cwd 解析；官方 bash 工具（`tool-bash` 的 `resolveWorkdir`）总是显式落会话工作区。修复：与官方工具同款解析——围栏根（`sandboxPolicy.workspaceRoot`）优先、其次会话 `header.cwd`，缺省落之；相对 `workdir` 相对它原样展开（`sep` 拼接不归一，执行器与围栏看到同一份字面路径）；两者皆缺（无围栏 + 无会话 cwd）维持旧行为不造假字段。步骤缓存键不受影响（键材料仍是显式 opts）。`verify-workflow-engine`：58 → 63 checks（缺省落会话 cwd、相对展开、绝对透传、围栏根优先、无据可依不造假字段）。

### Changed

- **适配 dsh master 的两处 seam 迁移**（早预警落地，支持基线 0.2.0-rc.1 / 下限 0.1.7-rc.2 行为零变化）：
  - **webhook 包迁址 `packages/webhook/webhook` → `packages/experimental/webhook`**：`register()/dispatch()` 泛型方法与 `MessageSourceMap.webhook`（kind/provider/source/deliveryId/ruleId/form）逐成员未变，插件运行时零改动；`integration-check` 的探针运行器支持跨 checkout 布局的候选文件列表（新路径优先、旧路径回退），两个 webhook 探针改挂双路径。
  - **`subagents` 服务表面重构**：master 的 `SubagentRuntime` 移除公开的位置签名 `start(name, request)`，改为激活管理器 `startActivation(spec)`（provider/label/信号/delivery 提升进 spec）。`lib/workflow-engine.js` 的 `runAgent` 改为按成员存在性 duck-type 双形态——旧宿主照走 `start(name, request)`；新宿主走 `startActivation({ provider, label: 'workflow agent step', request, signal, delivery: 'caller' })`（`delivery: 'caller'` 让结果只返回给工作流、不进父会话模型流；Activation 的 `{ result, dispose }` 与旧 SubagentRun 在消费成员上同构，下游零改动）。两个表面都不存在时 fail-loud。`subagent-admin` 依赖的 `registerProvider/getProvider/list/interrupt/prompt` 在 master 上形状未变，实测无需适配。`subagents.start` seam 探针改为双形态取一（`startActivation` 文本或旧位置签名文本）。

## [1.27.14] - 2026-10-11

### Fixed

- **面板启停/卸载可把 cordis.patch.yml 清成单个换行，宿主下次启动即失败**（`lib/patch-utils.js`）：启用最后一个被停用的 bundle、或卸载最后一批 bundle 后，`removeDisableRows` 返回空行列表，`writePatchHoldingLock` 的 `join('\n')` 把 `[]` 渲染成 `'\n'`——宿主 `loadOptionalPatches` 只容忍 ENOENT，`yaml.load('\n')` 得 undefined 后抛「must be a top-level YAML array」，dsh 无法启动且报错不指向本插件。修复：新增 `patchLinesToText`——无实际条目的行列表（全空/纯注释）落盘为合法空序列 `[]`，注释行保留在其上；正常内容逐字节不变。用宿主仓 js-yaml 实测三形态（空→`[]`、注释→`# x\n[]`、正常→逐字节）。
- **停用开关把 bundle 声明的 rowId 裸内插进 boot 关键 YAML**（`lib/plugin-admin.js`）：rowId 来自**已安装 bundle 自己的** patch（本模块自己的威胁模型声明安装包 manifest 为 attacker-shaped），`- id: ${rowId}` 对 `x: y` / `*z` / `[a` 这类 id 直接写坏文件（宿主 js-yaml 抛错或静默变形）。修复：写入统一 `JSON.stringify` 引号化（overlay-admin 的既有规范形，`matchRowIdLine` 读侧本来就兼容引号）。回归进 `host-check`：断言更新为带引号规范形。
- **手改的显式 `disabled: false` 行再停用会写入重复 `disabled:` 键**（`lib/plugin-admin.js`）：`upsertDisableRows` 只在 `entryDisabled === true` 时跳过，插入第二行即 duplicated mapping key，宿主启动失败。修复：条目自身（`entryOwnKeyIndents` 同一把尺）的 `disabled:` 行**原位改写**而非再插；深层负载里的 `disabled:` 键（用户数据）原样存活；启用方向剥除行为不变。node 实测：改写不重复、config 保留、启停往返稳定。
- **`mcpAdmin/callTool` 返回双层信封，试调用成功恒显「❌ 没有返回结果」**（`lib/mcp-admin.js`）：/api 网关已把返回包进 `{ ok, value }`，服务方法又自包一层 `{ ok, value: toolCall }`——浏览器读 `result.toolCall` 落在错误层（失败分支反而碰巧可用）。客户端与 self-check mock 期望的都是扁平形状，双层是模块拆分时引入的回归。修复：恢复扁平 `{ ok: true, toolCall }`；`host-check` 的 `callTool` 断言同步。
- **cronAdmin 的 upsert/remove/toggle 返回缺 `tasks`/`history`，每次写操作后面板整表清空**（`lib/cron-admin.js`）：三个写路径返回 `{ ok, task|id|enabled }`，客户端 `v.tasks || []` 把列表置空到手动刷新——`list()` 形状本来就对，唯独写路径漏了。修复：按 webhookAdmin「写后带全量列表」的同一先例，返回展开 `...await list()`；`runNow` 客户端走 `reload()` 不受影响。`verify-cron-admin` 对成功形状无断言，行为变更无连带。
- **workflowAdmin saved 库保存/删除的业务层失败被当成功庆祝**（`src/client/panels/workflow.js`）：客户端只看网关传输层 `res.ok`（恒 true），服务端 `{ ok: false, error }` 被丢弃——弹「已保存」toast、列表里却没有条目（输入中文/空格名称稳定复现）。修复：对齐同文件 startRun/amend 的既有惯例——先解网关信封再读业务层 `ok`/`error`，消息提取避免 `messageOf(undefined)` 的 "undefined"。
- **健康报告的工具错误归因读错层，每工具错误计数恒为 0**（`lib/health-report.js`）：读 `message.content[0].toolCallId`，而宿主 `ToolResultMessage.toolCallId` 在消息**顶层**（llm/llm message.ts，content 块的调用侧字段名是 `id`）；已到宿主 agent-loop 核对 `toolCallId = block.id = tool/call 的 callId` 同一 id 空间。修复：改读顶层。node 实测：错误正确归因到工具（`errors` 0 → 1）。
- **webhook 规则存储目录被删即未捕获异常（进程崩溃向量）+ 外部编辑同步永久失效**（`lib/webhook-triggers.js`）：`startWatch` 的 FSWatcher 没有 `'error'` 监听——EventEmitter 语义下 error 即 uncaught exception；即便不崩，watcher 死后镜像永久陈旧，而 runtime 派发读镜像、HTTP 路径读盘，两路规则视图分叉。修复：照 command-hook-admin 的成熟模式——error 即关 watcher、disposed 栅门后 2s 重臂（重臂定时器提升到挂载作用域，teardown 清理）；`unref` 只防驻留不防 error，注释如实化。
- **JSON 桥三个方向无载荷上限**（`lib/workflow-realm-shared.js` + `workflow-engine.js` + `workflow-realm-worker.js`）：终值方向有 4M 帽，invoke 的 argsText 与 reply 的 payloadText 无界——脚本把数百 MB prompt 塞进 `agent()` 时宿主侧 `JSON.parse` + 结构化克隆瞬时双份驻留。修复：共享常量 `WORKFLOW_BRIDGE_MAX_CHARS`（4M），宿主收/发两侧与 worker 建串侧三处执行，超帽按单次调用失败折回脚本（fail-loud 同终值取舍），run 不终止。
- **运行中的 workflow 没有任何自动回收：挂死脚本把 run/worker/jobs 条目永久钉在 running**（`lib/workflow-runs.js` + `workflow-engine.js`）：`while(true){ await 0 }` 或永不 resolve 的 await 无人发起 stop 就永远挂着，多个还占满全局叶子信号量。修复：空闲看门狗——engine 记录活动信号（`gated` 叶子在飞含等票、`invokeFacade`/`makeAgentCall` 触碰），runs 侧在 `start()` 一处武装（amend/resume 都汇入 start）、60s 巡检；**ask 挂起豁免**（等人回答是合法等待）、30 分钟无活动且无在飞叶子才动手，走与手动 stop 同一条回收路径（abort → 落定预算 → terminate），journal 留 `idle-timeout` 行；settle 进门即清。误杀成本是 resume 一次（编排 DSL 的本职就是调 facade，纯计算静默 30 分钟正是要回收的形状）。
- **steps journal 无单条大小上限**（`lib/workflow-runs.js`）：prompt/outcome 原样进 `.steps.jsonl`（log 8K、终值 4M 都有帽，唯独 steps 没有），一个数 MB 的步骤乘百步就是数百 MB 磁盘，而 get/amend/resume 每次全量读回。修复：与 appendLog 同款截断（8192 字符 + `…[截断]`，超帽对象降级为截断 JSON 预览）——fingerprint 在 engine 侧先于截断算好存独立字段，amend 缓存比对不受影响；live 返回给脚本的值不经过截断。
- **防双跑的派生唯一性检查是进程内的：共享 DSH_HOME 的第二实例可把磁盘 running 的 journal 当 orphaned 双跑**（`lib/workflow-runs.js`）：resume/amend 各起一份 worker + 子代理、花费翻倍、两份 journal 互相覆盖；`withFileLock` 的 fail-open 等待语义不适合被小时级运行长期持有。修复：轻量跨进程 owner claim——run 执行即写 `<runsDir>/<id>.owner`（`{pid, at}`，0600），落定即撤；resume/amend 放行前查 pid 死活（EPERM=活，与 patch-utils 死亡判定同一标准）：活 pid 拒绝、死 pid（崩溃残留）静默抢占、同 pid 交回进程内检查；声明写失败降级为无声明并告警一次。另：活跃 run 数上限（`maxConcurrency * 2`，fail-loud——全局信号量只收叶子并发不收线程数）；jobs 桥抛错的 journal 行带真实原因（不再笼统 `jobs-unavailable`）；`arbitratedRunning` 注释从 LRU 如实改为 FIFO。
- **`saveCommand`/`deleteCommand` 不走共享串行队列也不加跨进程锁**（`lib/command-hook-admin.js`）：同模块 hooks 侧全是 `enqueue + withFileLock`，命令侧裸写——双实例整文件覆盖丢更新、改名与删除竞态。修复：同一锁契约（`withFileLock(commandsDir)` 一把目录锁覆盖保存/改名/删除；rename 守卫移入锁内，检查与 rm 不再可能跨越另一实例的写）。
- **hooks.json 条目的 `command`/`matcher` 无长度上限**（`lib/command-hook-admin.js`）：持久配置收任意长字符串并原样交桥执行。修复：command 32K（与 webhook prompt 同级）、matcher 1K，超限 fail-loud。
- **手改的不可解析 MCP 块对 serverName 重名检查完全隐形**（`lib/mcp-admin.js`）：`mcpEntryViews` 只认规范缩进形状，2 空格变体不进视图——重名检查看不到它，保存落盘第二行同名 serverName，宿主启动即拒（`serverName ... is already in use`）。修复：upsert 临界区内对**原始行**扫描 `serverName:` 出现处，凡未被已解析视图记账且等于本次 serverName 的即拒绝保存（点名手改块，原文不动；面板零改动）。
- **MCP 探测与工具调用无并发上限 + HTTP 读路径上限按 UTF-16 code unit 计**（`lib/mcp-probe.js`）：陈旧页签轮询/连点可并发拉起任意个子进程（各活到 60s，Windows 收尾再起一个 taskkill）；HTTP 五处读循环的 `acc.length` 与 stdio 的字节口径不一致（CJK/emoji 实际可达标签值 3 倍），`httpToolCall` 还忽略条目自己的 `toolCallTimeoutMs`。修复：进程级 FIFO 信号量上限 4（票据在唤醒 resolver 内自增，防唤醒间隙超卖）；五处改 `value.byteLength` 增量累计的字节计量（无流回退用 `Buffer.byteLength`）；`callTool` 预算透传条目配置（默认仍 60s）。
- **overlay 一键启用无视行上自己的 `disabled: true`**（`lib/overlay-admin.js`）：宿主整体跳过被禁用的行，只改 `openAt` 的"已启用"是假的——重启后搜索依旧关着而面板显示 enabled。修复：`searchEnable` 剥条目自身的 `disabled:` 行（`entryOwnKeyIndents` 同尺，深层用户数据存活），返回 `clearedDisabled: true`；`status()` 增加 `disabledRow` 诊断位。
- **cron 派发把 realpath 后的 `workspacePath` 就地写回共享 mirror**（`lib/webhook-triggers.js`）：`runRule` 直接改写入参 `rule.action`——面板列表的路径形态漂移、重启又变回去。修复：canonicalize 落在副本上（`{ ...rule, action: {...} }`），存储原文与 mirror 不动。
- **webhook 速率限制的直接调用方绕过上界 + `testRule` 对停用规则照常执行**（`lib/webhook-triggers.js`）：`createRateLimiter` 内部不钳 max（注释声称 direct callers 再钳、代码没有），future 直接调用复活无界内存增长——钳制下沉进 limiter 本体（挂载路径的 fail-loud 校验不变）；`testRule` 对 `enabled: false` 的规则 fail-loud 拒绝（runtime 在位时 create 规则的"测试"会真实创建会话，操作者对一个灰着的开关不期望这个副作用）。
- **`isLocalInstallSpec` 拒绝 npm 别名形态的本地 spec，与自身错误文案矛盾**（`lib/plugin-admin.js`）：`pkg@file:./x` 落进 "remote" 被 registry-only 拒绝，而报错文案承诺本地路径可用、裸写 `./x` 一直放行、操作数白名单本来收这种拼写。修复：别名在**最后一个** `@` 处拆 range 复判（scoped 名字的前导 `@` 不拆）——`pkg@file:./x` / `@scope/pkg@file:./x` 判本地，`pkg@github:`/`https:`/`file://nas` 仍判远程；node 实测十形态。
- **win32 下 "pnpm not found" 友好分支不可达**（`lib/plugin-admin.js`）：Windows 经 cmd.exe 转发 spawn，缺失的 pnpm 不触发 'error'/ENOENT，操作者看到的是本地化的「不是内部或外部命令」。修复：win32 且输出命中常见 not-a-command 文案时给出与 POSIX 相同的可操作信息。
- **`compareSemver` 对 `v` 前缀回退字典序**（`lib/plugin-admin.js`）：`v1.2.3` 对 `1.2.4` 误判"无更新"；sibling `parseVersion`（peer-compat）本就收 `v` 前缀。修复：正则加可选 `v`。
- **usage-ledger 跨进程合并无条件 mirror 胜出，可回退另一实例刚落盘的最终用量**（`lib/usage-ledger.js`）：A 落盘删前快照（lastSeenAt 更晚）后，B 下一轮 merge 的 base 里 B 的陈旧镜像行胜出——已删会话再无来源能刷新数字，回退可能永久。修复：id 冲突按 `lastSeenAt` 新者胜（时间戳由 `mergeUsageLedger` 在入镜/入盘时统一盖戳，恒可判定；平局保持 mirror，同进程行为不变）。
- **closeSession 的 dispose 已不可逆完成后，stat 失败的报错隐瞒了半完成状态**（`lib/session-admin.js`）：在线会话已正式关闭，报错文案却说"什么都没删"——操作者无从知道关闭已发生、只需重试清理。修复：dispose 成功后的清理失败改抛「会话已关闭（不可逆）但日志清理失败：…重试即完成删除」（重试安全：会话不再 live 时 dispose 路径自动跳过）。
- **审计形状表漏 `x-api-key:` 头形态的自由文本密钥**（`lib/audit-log.js`）：`SENSITIVE_KEY` 只盖结构化键，`curl -H "x-api-key: …"` 粘进命令/prompt 后原样落盘，而同风险的 `Authorization: Bearer` 早被形状层拦下。修复：形状层补 `\b(?:x-)?api-key\s*[:=]\s*\S+`（整段消费无捕获，不误加后缀）；node 实测落盘变 `[redacted]`。另：`mcpAdmin.test/callTool` 不入审计动词表改为注释明示的策略决定（只审变更动词，执行类结果面板可见）。
- **fileStats 超预算静默产出部分统计、会话已删读作全零干净树**（`lib/run-command.js` + `lib/session-admin.js`）：status/numstat 超 512KiB 即被静默截断（与 gitDiff 的 truncated 标记、模块自身"读不到不得伪装成没有"的哲学矛盾），撕裂的 `-z` 尾记录还会被 `parseGitStatusZ` 当真实路径收进清单；会话被删的轮询返回全零 `error: null`。修复：`runCommandCaptured` 新增 `truncated` 输出（命中即置位）——fileStats 截断时丢弃最后一条可能撕裂的记录并带 `truncated` 载荷；`fileStats`/`gitDiff` 对持久层已不认识的会话返回 `missing: true`（轮询语义不变，"看不见"不再读作"干净"）。`verify-todo-panel` 形状断言同步。
- **健康报告折叠两个宿主词汇表里不存在的死事件分支；摘要把 attempt 计数文案化成"重试"**（`lib/health-report.js`）：`session/compaction`/`context/compacted` 从未在宿主 known-event-types 出现（实际压缩计数由 `compaction/summary` 承担，结果碰巧正确）；`assistant/attempt` 计失败/重试/取消/流错误而非纯重试。修复：死分支删除（注释说明词汇表依据），文案改「N 次尝试」与 fold 注释同口径。`verify-todo-panel` 断言同步。
- **用量观察表的 500 帽逐出可丢未落账脏行**（`lib/index.js`）：2s 防抖 flush 只遍历仍在 map 里的行——被逐出的脏行等不到任何 flush，用量随句柄消失。修复：逐出前脏行立即 `upsert`（fire-and-forget 走共享串行队列，失败告警，恢复语义与 flush 一致）。
- **「复制会话 ID」式的菜单注入把 CSS 选择器包进 dshT() 走翻译层**（`src/client/impl.js`）：选择器不是文案——字典一旦收录同串，注入静默失效且无测试可拦。修复：改 `currentLanguage()` 显式分支（zh/en 两个选择器字面量就地）；`verify-i18n` 的选择器探针豁免**钉死为 0**（再出现 dshT 化的选择器直接红），两个 aria-label 选择器字面量以"宿主 DOM 探针"类目入裸 CJK 白名单（45 → 47 条）。
- **sessions 面板的列表加载无乱序守卫；workspaces 批量取消归档逐项失败静默吞掉**（`src/client/panels/sessions.js` + `workspaces.js`）：慢的旧 `sessionAdmin/list` 后到会覆盖新列表（把刚删的会话又画回来）；批量失败与成功同样推进、无汇总。修复：`listSeq` 序号守卫（同文件 searchSeq 模式）；批量收集失败、结束汇总报错（照 sessions 批删的 failures 惯例，双语词条补齐，verify-i18n 奇偶 896↔896 保持）。
- **web-search 横幅内嵌 markdown 星号以字面渲染；MCP playground 的迟到应答无 alive 守卫**（`src/client/panels/web-search.js` + `i18n.js` + `panels/mcp.js`）：面板无 markdown 渲染层，`**` 原样出现（中英词条同步去星号）；playground 执行工具的 `.then` 缺 `alive.current` 守卫（与同文件 reloadMcp/testMcpEntry 纪律不一），`renderMcpSection` → `renderMcpPlayground` 参数链穿透。
- **web-search `saveConfig` 省略 `expectedRevision` 即绕过乐观锁**（`lib/web-search-admin.js`）：与宿主 settings API 语义一致（宿主同样可省）、面板恒带值——注释如实化该缺口而非改契约。
- **workspacePath 闸门的 UNC/namespace 前置检查在 POSIX 上是死代码，发布管道（Release 工作流）自 v1.27.9 起一直红、npm 停在 1.27.8**（`lib/workspace-path.js`）：`canonicalWorkspacePath` 在 `resolve()` **之后**判 UNC——POSIX 的 `path.resolve('//host/share')` 把双前导斜杠折叠成 `/host/share`，`isUncPath(absolute)` 在 Linux 上永远扑空，`verify-workflow-tools` 的 outbound-SMB 守卫用例在 ubuntu CI 上自该闸门落地起就失败（`Release` 的 publish job 先跑全量门禁，失败即不发布——1.27.9–1.27.13 只有 git tag、从未到达 npm；Windows 上 resolve 保留 `\\`，本地全绿掩盖了它）。修复：形状判定按**调用方原始拼写**先行（纯字符串操作，跨平台确定；`/?/`、`//` 与 `\\` 拼写都在触碰文件系统之前拒绝），resolved 形态仍保留复检——win32 上 `//host/share` 会 resolve 成裸拼写不显示的 `\\` UNC。测试的第三条断言同步修正其错误前提（`/?/...` 以斜杠开头在 POSIX 本就是绝对路径，正确拒绝是 namespace 而非"非绝对"）。
- 仓库卫生：根目录 14 个 `tmp-*` 调试残留清除（gitignore 早有规则，防 `git add -A` 误提交的教训文件）。

## [1.27.13] - 2026-10-09

### Fixed

- **peer 兼容预检在预发布运行时上与宿主 boot 判定双向分歧**（`lib/peer-compat.js`）：面板预检自实现的 semver 子集在天花板/带边上漏掉宿主 `semver.satisfies(…, { includePrerelease: true })` 的 `-0` 栅——`0.2.0-rc.1` 对 `^0.1.6` 预检放行、宿主 boot 静默跳过（装了「消失」无解释），`1.3.0-rc.1` 对 `>1.2` 反向误报不兼容（宿主实际装载）。修复：按宿主 desugar 逐分支镜像——`^`/`~`/`>=`/`<=`/`>`/`<` 的 partial 带边统一 `-0` 栅化（full 下限保持逐字）、连字符端点脱糖成同一语法求值、通配 major 的全有全无语义（含其上预发布按宿主抛错 fail-closed）、`>= 1.2` 空格分词粘合、partial 带预发布拒绝。对真 semver 7.8.5 的 1653 格真值表修前 259 格分歧、修后 0。`verify-peer-compat` 钉值翻转并补边界钉（5 checks 不变）。
- **installScripts 策略可经 `file:`/`link:` 协议拼写的 UNC 绕过**（`lib/plugin-admin.js`）：`isLocalInstallSpec` 的协议前缀分支先于裸 UNC 检查返回，`file://nas/share/evil` 被判本地——`registry-only` 不再拒绝、`local-only` 照跑 prepare 脚本，而同一形状的裸拼写 `//nas/share` 早已按远程拒绝（注释与 ARCHITECTURE 的承诺与代码矛盾）。修复：`file:` 走 WHATWG URL 分类（非空 hostname 或 `//` 前导 pathname 即远程；盘符/localhost authority 折叠后仍本地）、`link:` 按字符启发（`//host/` 非 loopback、≥4 前导斜杠即远程，恰好 `///` 的空 authority 本地），模糊形态一律 fail-safe 判远程；provenance 不再依赖拼写。回归进 `host-check`：协议拼写 UNC 双策略拒绝、盘符 URL 形态保持本地。
- **MCP 配置 `command` 内嵌双引号在 args 非空路径逃出 cmd.exe 包装**（`lib/mcp-probe.js`）：引号闸门只覆盖 `args`，`args` 非空时 `command` 原样作首个 token——cmd.exe 不认 `\"` 转义，`a" & calc` 让引号提前闭合、尾部 `&` 成活命令分隔符（探测启动非预期命令）。修复：写边界与探测 pre-flight 对称拒绝该形态（args 为空的 inline command 走 `splitCommandLine` 消费引号，不受影响）。回归进 `host-check`。
- **`reconnect.maxAttempts: 0` 在写边界放行，行落盘后下次启动才被宿主拒**（`lib/mcp-probe.js`）：本插件只拒负数，宿主 schema 是 `min(1)`——保存 0 违反本模块「写边界挡住启动期失败」契约。修复：下限对齐宿主（正整数）。回归进 `host-check`。
- **手写 `maxInstructionBytes` 行在面板重存时被静默剥除**（`lib/mcp-probe.js` + `lib/mcp-admin.js`）：宿主两个 transport 的 Config 都有该字段（`z.number().step(1).min(1)`），插件三处（块解析、行输出、allowed 表）都不认——解析不出导致 upsert 重建块时无声丢弃，主动发送又被 unknown field 拒。修复：三处补齐 + 正整数校验，list→读→存往返携带。回归进 `host-check`（含重存保留断言）。
- **审计 trail 写失败零诊断 + `passphrase`/`pwd` 键名漏脱敏**（`lib/audit-log.js` + `lib/index.js`）：写拒绝被吞且无任何告警——磁盘满后所有特权操作照常成功而 trail 永久为空无人知晓；`SENSITIVE_KEY` 缺这两个拼法，其值不匹配已知 provider 形状时以明文落盘。修复：`createAuditLog` 新增可选 `logger`，写失败经 warn 通道**每次失败连击只告警一次、成功写入复位**（操作结果优先的契约不变，throwing logger 也不影响返回值）；脱敏正则补 `pass[-_]?phrase` 与 `pwd(?![a-z0-9])`。回归进 `verify-audit-log`：14 → 17 checks。
- **项目钩子的 `matcher: '*'` 被当非法正则拒掉，整份项目钩子配置随之失效**（`lib/project-hooks.js`）：`parseHooksConfig` 的正则合法性闸门先编译、后判哨兵——宿主 `matcherDiagnostic` 对 `undefined`/`''`/`'*'` 直接判 match-all、根本不编译（hook-protocol matcher.ts），本模块自己的 `matchesMatcher` 也把 `'*'` 当 match-all，唯独这道闸门把 `'*'` 喂进正则合法性检查判为非法；而「非法 matcher 拒整份配置」是照搬宿主的 fail-loud 语义——结果用户写一个宿主完全认的 match-all 钩子，本插件把该项目全部钩子禁用。修复：哨兵先豁免再编译（`''`/`'*'` 与 `undefined` 同列）。回归进 `verify-project-hooks`：29 → 30 checks（`matcher: '*'` 放行、shell 调用仍落到该钩子、且本轮零新增 matcher 告警，用 `warns.slice(before)` 只看本轮）。
- **插件卸销后，共享串行队列里排着的 RPC 体仍会重建 watcher 与重武装定时器**（`lib/cron-admin.js`）：`upsert`/`toggle` 的体跑在 `index.js` 的共享 `enqueue` 上（同队列还排 pnpm 安装这种慢操作），卸销可以先于体执行——`startWatch()` 重建一个没人再关的 `fs.watch`（disposer 已跑完，HMR 新实例再挂一个，同目录双监听），`rearmAll()` 为每个 enabled 任务重 `setTimeout`，旧闭包的 cron 动作在插件已卸载后继续执行。94ff880 修的是 watch 回调那条续延路，这条 RPC 续延路没有栅门。修复：两处头部 `if (cronDisposed) return`——store 写入本身仍完成，栅门只管副作用复活、不管数据落盘。回归进 `verify-cron-admin`：33 → 34 checks（队列停在一个 release promise 上，先跑全部 disposer 再放行，全局 `setTimeout` 计数为 0 而行已落盘）。
- **`stepFingerprint` 对 BigInt / 循环引用的 payload 直接抛，违反 agent 失败返 null 的 facade 契约**（`lib/workflow-engine.js`）：`JSON.stringify` 对这两种形状抛 `TypeError`，而本函数在 `makeAgentCall` 里于 try **之外**被调用（try 从更后才开始）——抛出逃出 `agent()`，整个脚本跟着挂，而非按契约降级为 null。修复：落进同文件 `canonicalJson` 的降级槽（它本就是为这两种形状写的），键仍唯一、只是进降级槽。realm 桥今天会先把不可序列化的 facade 参数在过桥前 `JSON.stringify` 拒掉，这条是不变量兜底而非已触发的崩溃路径。回归进 `verify-workflow-engine`：57 → 58 checks（BigInt 与循环引用 payload 指纹不抛、互不相同、跨调用稳定）。
- **保存库的第三扇启动门（面板 runSaved RPC）跳过了 argsSchema 合约**（`lib/workflow-library.js`）：`describeArgsProblem` 的 docblock 声称「两个启动入口都执行它」（`run_saved` 工具 + `/workflow run` 斜杠命令），面板的 🚀 按钮这第三扇没有——而面板恒发空 args（`src/client/panels/workflow.js`），一份声明了 `required` 的保存库从这里启动时，唯一的现象是脚本内部一个含义不明的失败。修复：同一道闸门、同一句错误（点名工作流），docblock 改为三扇。回归进 `verify-workflow-admin`：20 → 21 checks（空 args 与错型 args 都被拒，满足形的 args 启动照常）。
- **web 搜索行的两条改写路径各自丢键**（`lib/web-search-admin.js`）：`mutateWebRow` 无 `config:` 分支硬编码 `fetchProvider: http` 且只发这两个键——补丁替换目标行的整个 `config`（override 行必须重述每个键，append 路径的 `buildWebOverrideBlock` 早就守这条），往一个没写过 config 的裸行落盘的瞬间，基础层的其余设置全被剥掉；内联 `config: {…}` 分支在解析失败时（多行 flow、或 `}` 后带了非注释尾巴）静默按「只有两个键」重写，fetchProvider 与其余设置无声消失。修复：无 config 分支重述活动条目配置（`liveWebConfigOf`——fetchProvider 从活动值取、缺省回落 `'http'`，键名与 `buildWebOverrideBlock` 同套发射）；内联分支解析失败即抛带行内容的诊断，原文不动。回归进 `verify-web-search-admin`：新增场景 8c（裸 `- id: web` 行重述活动条目配置）与 8d（多行内联 config 被拒且原文不变）。
- **bundle 探测依赖包导出 `./package.json`，模板形 bundle 被 prune 循环从 bundles 里删掉**（`lib/plugin-admin.js`）：`readManifest` 用 `require.resolve('<name>/package.json')`，而 dsh 自带的插件模板（preset/agent-preset 的 `templates/decoration` / `templates/mcp`）发布的 `exports` 映射不含 `./package.json`——该调用永久抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`，`declaresBundle` 随之返回 false，`reconcileBundles` 的 prune 循环在下一次面板写入时把一个仍装着的活 bundle 从 `dsh.profile.bundles` 里删掉（join 循环也永不加它）。宿主恰恰因此按目录探测解析 bundle（app-boot profile.ts 的 `packageDirFromAnchor` 明写「without depending on the package exporting './package.json'」）。修复：按 `require.resolve.paths(name)` 逐个目录探 `package.json`，命中即读；探不到再回落原解析（registry 包仍走原路）。回归进 `host-check`：两个 `exports: { '.': … }` 的 fixture 包——已列进 bundles 的不被删、只有依赖关系的被加入。
- **「复制会话 ID」的首个子串匹配遮蔽精确匹配，复制出别的会话的 id**（`src/client/impl.js`）：`resolveSessionFuzzy` 遍历到第一个命中就 break，而 `list()` 按创建时间倒序——一个更新的、标题只是**包含**目标名的会话（「重构方案 v2」对「重构方案」）排在精确匹配之前被选中，复制出去的 id 属于别的会话；复制结果正是删除/导出这些操作的输入，消费端全是精确匹配，错了不报错、只操作到别的会话上。修复：两层匹配且精确层优先——归一化标题精确层唯一即取（多个即拒并点名「同名会话」），容错层（容忍被 `…` 截断的 aria-label）收齐全部候选、唯一才动手，零个或多个都响亮失败，与删除会话的 `resolveSessionExact` 同一姿态。`lib/client.js` 随 `src/client/impl.js` 重建（`build:client --check` 干净）。回归进 `self-check`：侧栏菜单复制会话 ID 用例（更新的子串标题会话在场时仍复制精确匹配那一条；歧义时不复制并提示「匹配会话」）。

## [1.27.12] - 2026-10-08

### Fixed

- **钩子编辑路径遇到陈旧 id 静默追加重复条目**（`lib/command-hook-admin.js`）：面板持有的列表可能已过期——另一窗口改掉了该条目（id 是内容 hash，内容一改 id 就跟着走）或删了它——`saveHook` 的 id 命不中既有条目时仍走追加分支，同一钩子落第二份（或把已删的钩子复活，`reloadBridge()` 随即让它生效），而删除/启停两个入口早已对未知 id 拒绝。修复：命不中即拒（`钩子不存在（可能已被其他窗口删除或修改）`），编辑路径与 `deleteHook` / `setHookEnabled` 对齐，面板据实上报而不是写第二份。回归进 `verify-command-hooks`：27 → 28 checks。
- **插件启用会剥掉条目 config 负载里用户自己的 `disabled: true`**（`lib/plugin-admin.js` + `lib/patch-utils.js`）：`removeDisableRows` 按任意缩进匹配 `disabled: true`、每趟 rescan 削一行——条目 config 块里的 `disabled` 键（用户数据）会被一并删掉；手改文件里负载键排在前面时，被削的甚至是它而不是开关自己的标志行，面板报已启用、盘上仍禁用。读侧 `entryDisabled` 早已有缩进栅门，写侧没有。修复：抽出共享的 `entryOwnKeyIndents`（id 行缩进 +2，手改文件的 +4 形照认；更深一层即嵌套负载），读写两侧同一把尺子——只剥条目自身的标志行，深一层原样存活。回归进 `host-check`：payload 标志存活、读侧随后同意「已启用」、禁用→启用→再禁用往返稳定。
- **读不了的会话日志以全零形状写进用量台账，永久清零既有真实数字**（`lib/usage-ledger.js`）：`sessionAdmin.list()` 对打不开的日志（Windows 写锁窗口 / 权限 / 更新的会话格式）返回带 `summaryError` 的全零行，`mergeUsageLedger` 照常 upsert——累积 token 归零，而删除路径的 `recordUsageBeforeRemoval` 早就有同款守卫（读失败即跳过整条快照，快照之后日志即删、再无恢复来源）。修复：带 `summaryError` 的行仍计为 live（不标删除），但其数字不覆盖既有条目、`lastSeenAt` 也不推进（没量到就不盖时间戳）；真正的零 token 会话不带标志、照常存零。回归进 `verify-usage-ledger`：9 → 10 checks。
- **步骤 JSONL 的撕裂尾部让重试粘成永不可解析的物理行，重试窗口一次性永久关闭**（`lib/workflow-runs.js`）：一次在半行处被中断的追加留下**没有结尾换行**的残片，下一次 persist 把同一批步骤直接粘上去 → `<残片><完整 JSON>` 一行永远解析不过去，`readStepsFile` 从该行起整段丢弃，而 `persistedSteps` 已推进到全长——被中断的那一步连同之后所有步骤永久丢失，且再也无重试可救。修复：追加前先 `repairTornTail`——尾部没换行就截断回最后一个换行，被中断的那一步由本次重试整步重写（它本就还没标落盘，截掉不丢任何已完成步骤）。回归进 `verify-workflow-runs`：36 → 37 checks。

## [1.27.11] - 2026-10-07

### Fixed

- **缓存命中步骤只进内存 journal，崩溃窗口让「缓存零成本」断代**（`lib/workflow-runs.js`）：cache-hit 的 after 条目此前不落盘——命中链中途崩溃后，下一次 resume 从盘上 journal 重付这些已付费步骤（值不会错，成本翻倍）。修复：与真实 after 步骤同预算立即 persist（每次 persist 本就整份重写 journal，成本对称）。
- **`runs/` 里手放的杂散 `foo.json` 可列出却永远打不开**（`lib/workflow-runs.js`）：list 只按 `.json` 后缀枚举，get 走 `RUN_ID_PATTERN` 白名单——列出的 id 集与可打开的 id 集不一致，正是 journal 隔离策略要收敛的那类症状。修复：list 用同一把白名单尺子过滤。
- **侧车写失败把已终态的运行永久钉在 orphaned**（`lib/workflow-runs.js`）：settle 的 journal 写成功而侧车写失败时，终态运行不再 persist、无从自愈——list 按 orphaned 呈现而 get 报真实终态。修复：list 对 running 侧车以 journal 仲裁一次，终态就把真相写回侧车（读路径写盘的第二个例外，与 journal 隔离同款）；真孤儿（journal 确在 running）记入每进程备忘集只裁一次，侧车优化的稳态成本不变。
- **`subagent-admin.cli.json` 的读-改-写没有跨进程文件锁，双实例 last-writer-wins 丢后端行**（`lib/subagent-admin.js`）：本插件其余每个持久化店（patch / cron / webhook / usage / hooks）都持 `withFileLock`，通用 CLI 后端店只靠进程内队列——共享 profile 的第二实例保存的行被本实例的整文件覆写。修复：`cliUpsertGeneric` / `cliRemoveGeneric` 的受保护读、校验与写纳入同一临界区（全同步，临界区微秒级）；`docs/COMPAT.md` 的并发写边界表随动（该文件从 ⚠️ 行移入锁内清单）。
- **符号链接的 `.md` 命令文件静默消失**（`lib/project-agents.js`）：`isFile()` 对 symlink 为 false，克隆仓库里的链接命令既不注册也无任何痕迹。修复：链接条目以可见的错误行呈现（"符号链接命令不注册"）；刻意不追随链接——目标可能在项目外，仓库内容不得借链接获得命令注册。

- **`workflowAdmin/getRun` 落定路径返回 journal 重组的完整 `steps`，多步运行把整包步骤塞进一次载荷**（`lib/workflow-runs.js` + `lib/workflow-tools.js`）：活跃路径走 `summarize()`（只有 `stepCount`），run 落定一秒后同一次 `get()` 却带每步完整 prompt 与 outcome——500 步 × 8KB 即数 MB，`workflow_admin get` 整包进模型上下文，而详情视图（面板与工具的文档口径「script / result / log」）从不逐条渲染 steps。修复：磁盘路径与活跃路径同形（`summarize` + `script` + `log`），步数由 `stepCount` 承担，journal 本身仍留全量；`runSummary` 的 wait:true 摘要优先读 `stepCount`（旧 raw-steps 数组只作兼容回退）。`verify-workflow-runs` 的重组断言改钉新契约（用例数不变）。
- **宿主 jobs 的 `cancel` 只发 abort，无视取消信号的脚本让 job 恒显 running**（`lib/workflow-runs.js`）：落定预算 + `terminate()` 收尸链只挂在 `stop()`（面板/工具/斜杠命令）这一扇门上，经 jobs UI 的取消没有兜底。修复：`cancel` 与 `stop` 汇入同一条链（同一把 runId 互斥锁），`docs/ARCHITECTURE.md` 的生命周期描述随动。
- **工作流 `log()` / `report()` 条目无大小预算**（`lib/workflow-runs.js`）：500 条的环只限「条数」——`log('x'.repeat(1e8))` 循环可在宿主侧钉住数百 MB，且每步 persist 把整环重写进 journal。修复：单条 8K 字符预算（字符串截断带标记；`report` 的对象值超限降级为截断 JSON 预览，面板渲染等价）。
- **`/workflow create` 的 `$TASK` 用字符串替换，任务文本里的 `$'`/`$&` 会拼接模板片段**（`lib/workflow-command.js`）：`String.replace` 的 `$` 模式语义把占位符吞掉、模板尾段被拼进任务。修复：替换函数（与本插件 `renderPromptTemplate` 的既有修法一致）。
- **通用 CLI 后端的信任栅门可经「注册一个盘根形状的工作区」一跳放宽**（`lib/workspace-admin.js` + `lib/subagent-admin.js`）：`trustedRootsOf` 把每个已注册工作区都算作 CLI 可执行路径的信任根，而 `workspaceAdmin/create` 曾把任意已存在目录原样递给注册表——先 `create('C:\')` 再 `cliUpsertGeneric` 绝对路径即可重建 confused-deputy 链。修复：`create` 过形状栅门（`canonicalWorkspacePath`：拒绝盘根 / POSIX 根 / UNC / Win32 命名空间前缀，realpath 前后双重判定），`trustedRootsOf` 跳过 parse 根与 UNC 形状的 realpath 作信任根。残余信任面已在 `docs/ARCHITECTURE.md` §5 如实标注：官方 `workspace-controller` 同样向浏览器暴露 `create`，本栅门是收窄而非气密闭栏。
- **内置 CLI 后端 `cliUpsert` 省略标量字段会静默重置为默认**（`lib/subagent-admin.js`）：直接调用方省略 `providerName`/`permissionMode`/`model`/`disposeGraceMs` 时被 `defaultConfig` 覆盖（env 早已是"缺席=保留"语义，标量没有）——被重置的 `providerName` 随后要么撞实例引用守卫、要么悄悄改名。修复：四个标量补齐同一 absent-means-keep 契约（面板总发全键集，浏览器行为不变）；providerName 唯一性/保留名/改名引用守卫改判合并后的最终值。
- **通用 CLI upsert 先落盘后挂载，挂载抛错留下「RPC 失败但行已落盘」的半状态**（`lib/subagent-admin.js`）：`subprocess` 缺席时行与 journal 已写入、下次 boot 会悄悄挂上，只能靠重新 list 发现。修复：先挂载后落盘（与 `ensureProfileDependency` 的"装好再写行"同款），落盘失败把挂载回滚到与盘上一致（旧行重挂旧配置、全新行摘除）。
- **手改补丁里重复的 legacy 子代理行要操作 N 次才清干净**（`lib/subagent-admin.js`）：`removeLegacyRow` 每次只删首个匹配顶层块。修复：循环移除全部匹配块（每轮至少消费一行，必然终止）。
- **`npm root -g` 探测超时只杀直接子进程，Windows 上 npm→node 孙进程存活**（`lib/subagent-admin.js`）：与安装器已修的同一陷阱。修复：改 spawn + 自有 15s 预算 + `killProcessTree`，"只缓存阳性结果"的契约不变。
- **`assertRevealablePath` 的拒绝消息把 `\\?\` 前缀写成 `\\.\?`**（`lib/workspace-path.js`）：拦截判定两种前缀都对，纯文案错。

## [1.27.10] - 2026-10-06

### Fixed

- **工作区栅门在 `realpath` 之前不拒绝 UNC，`\\server\share` 触发出站 SMB 认证**（`lib/workspace-path.js` + `lib/project-hooks.js`）：`canonicalWorkspacePath`（`workflow_admin` 的 `workspacePath` 参数与浏览器 RPC 共用的写入口栅门）先 `realpathSync` 再做包含性校验——解析 UNC 这一步本身就把 NTLM 认证发给调用方选定的主机，拒绝发生在认证之后等于没防住；同文件 `assertRevealablePath` 早已在 realpath 前拒绝同一形状并注明"这是唯一会泄露凭据而非仅仅开窗的形状"，防线却没铺到写入口，prompt 注入即可触发。修复：UNC 与 Win32 命名空间前缀在 `realpath` **之前**拒绝，解析出的 realpath 再复查一次（junction 把盘符路径解析成 UNC 的形状盖住）；`cwdInKnownWorkspaces` 顺带把 registry 的 null 形（`workspaceRegistryOf` 的规范返回）与 undefined 同样按"无注册表"降级——此前 null 会让栅门的干净拒绝变成 TypeError。回归进 `verify-workflow-tools`：29 → 30 checks（断言拒绝消息出自预检而非"不存在"，本地目录照常规范化）。
- **会话删除没有跨进程守卫，双实例共享 `$DSH_HOME` 时可删掉另一实例正在写的会话日志**（`lib/session-admin.js`）：`sessionIsLive` 查的是本进程的 `agents`/`sessions` 注册表，第二实例里的活跃写入者不可见——`rm` 会毁掉对方的日志目录（连带租约文件，POSIX flock 按 inode 绑定 → 排他性失效，正是复活损坏的起点）。修复：`rm` 前经 `sessionPersistence.open(id, 'write')` 拿 **dsh 自己的跨进程写租约**（`resume()` 用的是同一把内核锁；POSIX 锁文件从不删除、Windows 无锁文件，所以"锁文件存在"证明不了任何事，争用它才是唯一可靠探针）——拿到再删（期间任何写入者拿不到锁），争用则拒绝并指向共享实例；closeSession 路径的租约释放是 fire-and-forget（`session/disposed` → `writer.close()`），带约 1 秒重试预算再拒绝；日志在 stat 与租约之间消失（另一实例的删除赢了竞速）按无守卫放行，`rm` 对已不在的目录幂等。回归进 `host-check`：争用拒绝与 log-gone 放行两个场景。
- **hooks.json / hooks.disabled.json 写入不吃跨进程文件锁，双实例 last-writer-wins 丢钩子**（`lib/command-hook-admin.js`）：本插件其余每个持久化读-改-写（patch、package.json、cron/webhook/usage 各 JSON 店）都持 `withFileLock`，唯独钩子对只靠进程内串行队列——第二实例保存的钩子被本实例的保存静默覆盖。修复：`saveHook` / `deleteHook` 的整个读-改-写纳入 `withFileLock(hooksPath)`（停用 sidecar 共用这一把锁：两文件只被本模块的变更写，单键即完整互斥域，不存在第二种加锁顺序）；`verify-command-hooks` 补接缝探针钉住两个入口的包裹（计数不变：27 checks）。
- **工作流 amend/resume 换 provider 时命中旧 provider 的缓存**（`lib/workflow-engine.js`）：步骤指纹只吃调用点 opts，而 run 级默认 provider（`opts.provider || provider || 'spawn'` 的第二段）真实参与选路却不进键——带 provider 覆盖的 amend/resume 会把上一个模型的产出当本次结果上报（成本与结果归属双错）。修复：`stepFingerprint` 增加 `defaultProvider` 材料，掩蔽规则（调用点自带 provider 时不进键；无 run 级 provider 的普通 run 键形不变、旧缓存不作废）在函数内裁决。
- **并行饱和时站点序号按"完成顺序"分配，amend/resume 缓存整体失配**（`lib/workflow-realm-shared.js` + `lib/workflow-realm-worker.js` + `lib/workflow-engine.js`）：序号原在宿主收到 invoke 时计数，per-run 信号量饱和时抵达顺序是票释放顺序——同一脚本两次运行的序号漂移，指纹全错（不命中错值，但已付费的子代理调用重花一遍）。修复：序号在 **realm 入口**按出现顺序分配、随 invoke 过桥（`{type:'invoke', site}`），宿主按形状校验后采用、同进程直调回落按抵达计数。`docs/ARCHITECTURE.md` 的缓存键描述随动。
- **`log()` / `phase()` 收到不可序列化参数时整个运行以 "workflow worker crashed" 报废**（`lib/workflow-realm-shared.js`）：两者是脚本几乎不会 await 的 fire-and-forget 调用，不可序列化参数从 invoke 冒出 unhandled rejection 崩掉 worker——一条 BigInt 进度日志就能杀死已耗费大量子代理调用的长运行；同文件 `report()` 早已降级，`log`/`phase` 没跟上。修复：同款占位符降级，运行继续。回归进 `verify-workflow-engine`：54 → 57 checks（BigInt 日志存活、饱和并行的站点序号、provider 指纹）。
- **CLI 后端的全局 `npm install -g` 绕过 `installScripts` 策略并继承全套宿主环境**（`lib/subagent-admin.js`）：`runPnpm` 走 `scrubbedPnpmEnv`（剔 `DSH_*`）与策略旗标，这条 npm 路径却把含 `DSH_*` 的完整环境喂给被装包的 postinstall，且无论 `deny` / `local-only` 都强制 `--allow-scripts`。修复：`createNpmInstaller` 复用同一对决策（`scrubbedPnpmEnv` + `shouldIgnoreScripts`，策略缺省回落到 applyPluginAdmin 重调的同一模块态——一份 config 行管两个安装器；`deny`/`local-only` 改发 `--ignore-scripts` 并撤下 `--allow-scripts`，claude-code 的原生二进制不再落位是这两档的既有取舍）；决策抽成 `npmScriptFlags` 供闸门直驱，`verify-subagents-host`（输出标签 host-check）25 → 26 checks。
- **webhook 规则存储的首次外部创建不进镜像，卸载前防抖窗口的 watch 事件在 dispose 后触发**（`lib/webhook-triggers.js`）：watch 以"文件存在才挂"为前提（cron 侧已修的同款问题），手动新建 `webhook-triggers.json` 要等下一次 RPC 写或重启才进镜像，期间投递一律 401；防抖定时器留在 `startWatch` 局部，teardown 清不到。修复：与 cron-admin 同款——目录级监听（basename 过滤）+ 防抖定时器提升到挂载作用域 + `webhookDisposed` 旗标 + teardown 清理。
- **profile 的 package.json 损坏/缺失时 RPC 抛裸 `SyntaxError`/`ENOENT`**（`lib/plugin-admin.js`）：`updateManifest` / `listLayers` / `remove` / `setEnabled` 各自 `JSON.parse(readFileSync(...))`，面板看到无前缀的解析错误，违反全插件 `plugin-admin:` 前缀约定。修复：收敛到共享 `readProfileManifest`（缺失与解析失败分别给出带路径与处置建议的诊断）；容错读取方 `profileDependencyNames` 的降级保持原样。
- **journal 损坏的运行被 list 列出却在 get/amend/resume 永久 404**（`lib/workflow-runs.js`）：`readJsonIfExists` 对「不存在」与「存在但解析失败」返回同一个 null——侧车健康的坏 journal 侧照常列出运行，详情/改建/续跑全部 "run not found"（步骤 JSONL 还在也救不回：resume 需要 journal 里的 script），排障无线索。修复：journal 解析失败即**隔离为 `<id>.json.corrupt` 留证**（cron 存储的 `.corrupt` 处置同款，告警每文件一次），list 的侧车行在 journal 不在场时不再复活该 run——一次打开动作后 list/get 收敛一致；为守住侧车的读优化（不整读大 journal），一致性按「打开时隔离、下轮轮询收敛」达成。回归进 `verify-workflow-runs`：33 → 35 checks。
- **`webhookAllowRemote` 下换址洪水的上报无全局预算**（`lib/webhook-triggers.js`）：认证失败/封锁的日志与去重集合按桶去重——但换址扫描让每个请求都是**新桶**，「每桶每窗口一条」退化成每请求一条；历史行早有全局预算，warn 日志与去重集合没有。修复：上报（warn + 桶记账）共享一道全局每窗口预算（10 条），预算耗尽后端点应答照常（限速器独立）、只有可观测性静默到下个窗口；`webhookAllowRemote` 的每请求规则文件读是统一 401 语义的固有成本，已在 `docs/ARCHITECTURE.md` 如实标注。`verify-webhook-hardening` 的换址用例从「30 来源 30 条日志」改钉新契约（应答不变、可观测性有界）：19 checks。
- **`rpc-schema` 的 json 校验递归无深度上限，深嵌套 payload 触发 `RangeError` 被网关归为 internal**（`lib/rpc-schema.js`）：递归校验器对深嵌套数组抛 `Maximum call stack size exceeded`——不是 `RpcSchemaError`，边界层输入错误被错误分类，校验器自己成了错误源。修复：改显式栈的迭代走查（深度轴不再有栈溢出），另设 512 层深度帽（远在合法形状之外）；越界与环、非有限数一样按普通参数契约拒绝。回归进 `verify-rpc-schema`：6 → 7 checks（10 万层嵌套干净拒绝、浅载荷照常通过）。
- **`cwdInKnownWorkspaces` 用词法 `resolve()` 比较围栏，工作区内的符号链接可穿透**（`lib/project-hooks.js`）：工作区内一个指向任意目录的链接让 `projectAdmin/list` 的 cwd 过闸，读到围栏外目录的 `.agents` 内容——同一道闸的 CLI 路径（`assertTrustedCliPaths`）早已 realpath 化，此处滞后。修复：两侧路径都经 `realpath` 规范化后再比较（解析失败回落词法拼写，陈旧注册项行为不变）；本地 helper 而非反向导入 `workspace-path.js`（那边已经导入本函数，环只买三行）。
- **`projectAdmin` 工作区围栏对 registry 的 null 形崩溃**（`lib/project-hooks.js`，随上条）：`cwdInKnownWorkspaces` 只防了 undefined，`workspaceRegistryOf` 规范出的 null 会让栅门的干净拒绝变成 TypeError。`!= null` 同盖两形。
- **命令目录的 watcher 出错后永不重挂**（`lib/command-hook-admin.js`）：watch 目标消失（目录删除/移动）触发的 error 处理只关闭 watcher——此后该目录被重建，外部编辑与 registry 的同步对整个进程生命周期失效（面板保存仍会同步注册，手改不会）。修复：error 后关闭 + 2 秒后自愈重挂一次（目录真不在则 `watch()` 抛错自然终结循环）；teardown 以 disposed 旗标 + 定时器清理关掉卸载前一刻排上的自愈。
- **git/tarball 安装的插件每次刷新都报「无法查询远程版本」**（`lib/plugin-admin.js`）：更新检查只排除了本地路径安装，git 规格的 `localPath` 为 null → 拿包名查公共 registry → 404 每次刷新重现噪音；同名公共包存在时还会把别人的 `latest` 显示成更新。修复：`listLayers` 条目带上原始 `installSpec`，`checkPluginUpdate` 对非 registry 规格安静跳过（可选参数，旧调用方行为不变）。
- **会话删除的「有字节无目录」响亮失败整个活在 `header !== null` 分支里**（`lib/session-admin.js`）：快照无 header 但有持久化字节（自定义后端）时静默成功——字节留在盘上、响应却说删掉了。修复：该分支提到外面，无 header 的漂移快照同样 fail-loud。
- **会话删除在 rm 成功之后，`detachSession`/`removeFromArchivedSet` 抛错会把已完成的删除报成 RPC 失败**（`lib/session-admin.js`）：日志目录已经不在，注册表抖动让首次响应与事实相反。修复：两步降级为 warn + 继续（响应如实；面板刷新通常自愈，告警写明重试路径）。
- **工作流对象形态 prompt 静默变成 `"[object Object]"` 烧掉一次子代理调用**（`lib/workflow-engine.js`）：`agent({ prompt: {...} })` 经 `String(prompt)` 归一化，子代理收到一句没有信息量的文本。修复：`promptTextOf` 对非字符串 prompt 做 JSON 编码（形状保留、与指纹的哈希口径一致），循环引用回落 String。
- **shell 超时的步骤结果被缓存，resume 永远回放那个超时**（`lib/workflow-runs.js`）：步骤缓存只排除 `null`/`undefined`（agent 失败语义），而 shell 超时的返回是带 `timedOut: true` 的普通对象——瞬时失败被当数据缓存，续跑不再给命令重跑机会。修复：`timedOut` 结果与 agent `null` 同语义排除。回归进 `verify-workflow-runs`（corrupt journal + 超时重跑两条）。
- **审计日志的键名脱敏漏 `cookie`**（`lib/audit-log.js`）：`SENSITIVE_KEY` 覆盖 `x-api-key` 却不含会话 cookie——cookie 形态大多不匹配任何密钥形状，只剩形态替换兜不住。补键。
- **npm 全局根探测失败被永久缓存**（`lib/subagent-admin.js`）：`npmGlobalRootCache = null` 后 `!== undefined` 恒真，一次瞬时 npm 故障把 `-g` 识别对整个进程生命周期打掉。修复：只缓存正面结果（peer-compat 同款纪律），in-flight promise 在失败时复位以便真正重探。
- **cron create 模式的 `ok:true` 语义在注释里被 overstated**（`lib/cron-admin.js`）：`runtime.dispatch` 在回调落定前即返回 void，create 模式无可观测结果——注释宣称的「▶ 按钮不得只为落历史行的触发答 ok」对 steer 成立、对 create 是 seam 形状本身。注释与 `docs/ARCHITECTURE.md` 改为如实陈述（ok = 派发已受理，结果随 runtime 规则落历史行）。
- **webhook 的 `::ffff:` 前缀判定一处大小写敏感**（`lib/webhook-triggers.js`）：`isLoopbackAddress` 的 `startsWith('::ffff:')` 与上文 `familyMatches` 的 `/^::ffff:/i` 两处判定不一致（内核地址恒小写，只可能假阴性拒绝本机，属 fail-closed 不一致）。统一为不区分大小写；十六进制映射形（`::ffff:7f00:1`）刻意不解析——漏判对 loopback 谓词是 fail-closed 方向。
- **get() 详情对 4M 级终值不再整份过 wire**（`lib/workflow-runs.js`）：1.27.4 的「详情保持全量」针对的是面板正当展示被 list 的 240 字符帽折损，但引擎的 4M 终值预算意味着病态聚合能把整条 RPC 拖满。详情视图新增 512K 预算：真实详情场景（含 1.27.4 的 50K 回归用例）整份保留，超帽折断并带 `resultTruncated` 标记，journal 全量不动（resume/amend 不受影响）。回归进 `verify-workflow-runs`：35 → 36 checks。
- **崩溃残留的 `.dsh-admin.tmp` 有了收尸路径**（`lib/patch-utils.js`）：写与 rename 之间被杀会留下永久无人认领的 temp；且 rename 重试预算耗尽时刚写好的 temp 也被原地遗弃（AV 持续占用时每次失败写漏一个）。修复：`atomicRename` 的抛错路径清自己的 temp；新增 `sweepStaleTempFiles` 按文件名里的创建者 pid 收尸——只清能证明已死（ESRCH，与锁回收同一证据标准）的残留，本进程与活 pid 的跳过、pid 复用是 fail-closed 方向，语法不匹配的文件永不触碰；每目录每进程至多扫一次（首次写入时）。
- **文件锁的重入判定键规范化**（`lib/patch-utils.js`）：守卫是字符串相等，同一文件的两种拼写（大小写、冗余段）会让嵌套调用走正常路径——对自家外层锁白等 3 秒后 fail-open 与其并发。重入键改为 canonical（绝对路径 + Windows 小写折叠），文件系统操作保持调用方拼写。回归进 `verify-file-lock`：13 → 16 checks（死 pid 收尸 / 跨拼写重入 / rename 失败收尸）。
- **不声明 `sandboxMode` 成员的围栏型执行器从静默放行变为可观测**（`lib/shell-policy.js`）：成员缺失时只能按非围栏放行（老宿主靠这条路工作），但静默等于无判断。现在对该形状（有 resolve/execute、无 `sandboxMode` 成员）一次性告警，写明后果与升级路径；显式声明非围栏（成员存在但为空）保持静默。
- **MCP 探测对经 cmd.exe 路由的含 `%` 参数 fail-loud**（`lib/mcp-probe.js`）：cmd 在双引号内仍展开 `%VAR%` 且命令行上下文无转义写法——含 `%` 的参数经 .cmd shim 路由会被静默损坏，探测测的就不是真实挂载会收到的调用。与双引号拒绝同款：spawn 前给出明确诊断；`.exe/.com` 直启路径不受影响。
- **MCP 探测缓存 / 会话置顶与折叠两处 localStorage 写移出 setState updater**（`src/client/panels/mcp.js` + `src/client/panels/sessions.js`）：updater 必须纯（StrictMode 双调、可中断渲染都会重复执行副作用）——写入收敛到提交边界的 useEffect（plugins.js 既有纪律），幂等性不变。

### Docs

- **`docs/ARCHITECTURE.md` 三处与代码漂移的表述修正**：§2 的"双进程并发写同一 profile 无丢失更新"补上 fail-open 边界（临界区拖过 3 秒预算或双竞争者同时超时即 last-writer-wins，temp+rename 仍保证文件不撕）；工作流小节的 `orphaned` 派生条件改为实况（盘上 running 且本进程无活句柄，与父会话是否在线无关）；§4 审计行补齐"按键名 **+ 密钥形态** 双通道脱敏"。同节随本轮新行为更新：工作区栅门的 UNC 预检、会话删除的写租约守卫、钩子对锁、`installScripts` 对全局 npm 安装的覆盖与 `deny`/`local-only` 对 CLI 后端安装的实义、`.git` 祖先信任面的如实标注（存在性可伪造，实际信任面是"已知工作区与其合格祖先"）、webhook 换址洪水下的上报预算与固有 IO 面、cron create 模式的派发语义、工作流 journal 隔离与 shell 超时缓存语义。

## [1.27.9] - 2026-10-05

### Changed

- **待办清单浮层默认让位官方 TodoPanel**（`src/client/native-coverage.js`）：官方 `ui-conversation` 自 0.1.7 起在 `conversation.input.dock` 挂了自己的 TodoPanel（id `todo`，order 0），覆盖表 todo 行的 `detect` 从恒 `false`（旧理由「叠加增强，有数据时替换原生条」）改为真实探测该 slot 的官方条目——默认 `auto` 下官方在场即不注册本插件浮层；探测不到（老宿主、装配时序落空）仍保留，`config.panels.todo: 'on'` 或 localStorage `dsh-admin-panels` 可强制找回。`docs/COMPAT.md` 两处策略行（覆盖 → 让位）与 `docs/ARCHITECTURE.md` 待办节随动；self-check 官方覆盖组的 slots 替身补 `conversation.input.dock` 喂条，todo 探针 0 → 2 checks（官方条目在场 → 不注册；localStorage 强制 → 找回）。

## [1.27.8] - 2026-10-05

### Added

- **定时任务 / Webhook 编辑器的工作区路径支持目录选择**（`src/client/panels/automation.js`）：create 模式的工作区路径输入框右侧新增「📁 选择目录」按钮，复用工作区新建表单的宿主原生选择器（`workspaceAdmin/pickDirectory`，零新增 RPC），选中即填入 `workspacePath`。宿主无可用选择器时按钮禁用并提示手动输入（能力快照 `pickerAvailable` 首次调用后以宿主返回的 `available` 为准，与 workspaces 面板同一手势）；选择失败走面板错误条。`verify-automation-client` 的两个 create 模式检查补按钮存在性断言（计数不变：10 checks）。

## [1.27.7] - 2026-10-05

### Added

- **自动化页签的常驻浏览器侧回归 `verify-automation-client`**（`scripts/verify-automation-client.mjs` + `scripts/run-gate.mjs`；闸门 40 → 41 步）：定时任务 / Webhook 两个编辑器此前没有客户端布局契约——本轮重排的验证靠一次性冒烟脚本，跑完即删，之后回归全靠手。新增 verify-automation-client 0 → 10 checks：cron 页签装载、编辑器 card-header 标题行（新建标题 + 启用开关）、字段组标签、调度内嵌面板（频率/分钟选择器）、自定义模式换原始 cron 输入、create 模式的带标签工作区/预设字段，webhook 侧同构覆盖加 16 位密钥预填。装载方式与 `verify-workflow-client` 同型（jsdom + 真实 React 18 + mock RPC）。`docs/ARCHITECTURE.md` 与 `docs/COMPAT.md` 的脚本/步数计数随动（36 个脚本 / 共 41 步，`verify-doc-claims` 机械比对）。

### Changed

- **定时任务 / Webhook 编辑器布局按 MCP 编辑器范式重排**（`src/client/panels/automation.js` + `src/client/i18n.js`）：此前表单第一行是裸 ID 输入框、字段组间距靠零散 margin、模式相关字段只有占位符没有标签。统一为「card-header 标题行（新建/编辑 · id，启用开关右置）→ 小标签字段组」：任务/规则 ID、共享密钥、事件过滤、目标会话、工作区路径全部补齐标签与 aria-label；cron 的调度控件（频率/星期/时间）收进一块浅底圆角内嵌面板；新建会话模式的 Agent/权限预设改为并排带标签下拉。字段绑定、保存流程、密钥生成/显隐零改动；新增 10 条 i18n 词条（新建定时任务 / 编辑定时任务 / 新建规则 / 编辑规则 / 目标会话 / 工作区路径 / Agent 预设 / 权限预设 / 共享密钥 / 事件过滤）。

### Removed

- **扩展插件面板的「操作审计」卡**（`src/client/panels/plugins.js` + `src/client/styles.js` + `src/client/i18n.js`）：删除卡片渲染、按需加载函数、审计状态字段与专属样式/文案（`加载中…` 等跨面板共用文案保留）。宿主侧审计写入与 `pluginAdmin/auditLog` RPC 保持挂载（CLI/SDK 读取面不变）；因客户端不再调用，按 `host-check` 的 RPC 面一致性机制将其转入 `RPC_HOST_ONLY_TARGETS`（`lib/rpc-manifest.js`）——移除客户端调用点后正是这道闸门当轮报出孤儿挂载。

## [1.27.6] - 2026-10-05

### Added

- **`config.workspaceAdmin` 挂载开关（`legacy` 默认 / `off`）**（`lib/index.js` + `docs/ARCHITECTURE.md` + `docs/COMPAT.md`）：workspaceAdmin 命名空间已随官方面板退役（客户端无入口），但 12 个 RPC（其中 9 个变更动词）仍照常挂载——同源脚本可触达的管理面比「已退役」宣称的大一圈。`off` 不挂载服务：RPC 描述符保留在 wire 上（兼容调用方仍能看到表面），调用在网关处得到 typed 错误（`gateway/lookup-not-found`），不再能变更一个部署方已关闭的面。写错值挂载期报错；受校验配置键面 16 → 17（`host-check` 键集断言与 `verify-doc-claims` 计数断言随动，无需改脚本）。

### Docs

- **README / docs/COMPAT.md 的插件版本串钉进 `verify-doc-claims`**：修正两处滞后（README 写 v1.27.0、COMPAT 头部写「插件 v1.26.2」，package.json 已是 1.27.5），并新增断言——版本串 ≠ package.json version 即闸门失败，发版必须两处同改。`lib/patch-utils.js` 的 pnpm 操作数白名单注释同步实现现状（`^` 的处理是「加引号」不是早已废弃的「双写」；`=` 实际在白名单内而非被排除）；IMPROVEMENT-PLAN 的「89 方法」快照补注当前实测口径。

## [1.27.5] - 2026-10-04

### Miscellaneous

- **发布管线校验，无代码变更**：内容与 1.27.4 相同（1.27.4 的 tag 曾指向未过 CI 的提交，已在测试基建修复后重指向绿提交并发布）。本次以干净 tag 走完整 Release 链（npm test 全量闸门 → publish → smoke-published），验证 CI 修复后的发布管线端到端可用。
- 回归套件计数基线随本轮发布补记：`verify-webhook-triggers` 38 → 39 checks（新增的损坏文件 `.corrupt` 留证隔离用例——该用例随 1.27.4 轮落地，计数当时未及登记）。

## [1.27.4] - 2026-10-04

### Fixed

- **cron / webhook 的 webhookRuntime 规则注册永不注销，插件重载后投递落到冻结闭包且静默假成功**（`lib/cron-admin.js` + `lib/webhook-triggers.js`）：两处都把 `runtime.register(...)` 返回的 disposer 丢掉（webhook 侧存进 `runtimeDisposer` 但从未调用），再用 `ctx.effect(() => runtimeInj)` 包 `ctx.inject` 的返回值——而 inject fiber 是 thenable，cordis 的 `safeCollect` 对非函数 resolution 抛 `TypeError('Invalid effect')` 且被 effect task 的 catch 吞掉，effect 实际什么都没收集；规则的真实注销 effect 挂在 runtime 自己的 fiber 上，父插件卸载不触及它。于是插件 HMR / 停用再启用（面板自带的 setEnabled 就是热重载）后：重挂载的 `runtime.register` 抛 `already registered`（仅宿主日志）、新闭包未注册、`dispatch` 继续命中**旧闭包**——其 `tasks`/`rules` 镜像冻结在卸载前，新任务查不到（create 永不建会话）、改过的任务按旧配置执行，而 `fire()`/`runNow` 照常记 `ok:true`。修复：把 `register()` 的 disposer **作为 inject 回调的返回值交给 cordis**（inject 子 fiber 的生命周期 disposer——父卸载、服务移除、服务回归后的重跑都经它注销规则），删除无效的 effect 包装；`runtimeDisposer` 保留为 `list()` 的 `runtimeMounted` 旗标并在注销时清空；webhook 侧宣称「cordis 会在卸载时释放 inject disposer」的错误注释一并更正。
- **cron create 投递跳过 workspacePath 信任复核，且注释宣称的 preset 预解析并不存在**（`lib/cron-admin.js`；`lib/webhook-triggers.js` 导出 `runRule`）：webhook HTTP 路径每次投递都复核持久化的 workspacePath（操作者注销工作区后必须停止生根会话）并预解析 presets，cron 的 runtime 规则却直接 `buildSessionRequest`——该函数只做模板渲染，不做任何解析，`fire()`/`runNow` 已答 `ok:true` 后拼错的 preset 只死在宿主异步日志里。修复：cron 规则改走 webhook 同款 `runRule` 管线（导出共享），失败回灌 cron 历史（`fire()` 的行只代表「已派发」）。
- **realm 内嵌套 parallel/pipeline 自等死锁——恰是引擎注释声称已避免的模式**（`lib/workflow-realm-shared.js`，`lib/workflow-engine.js` 注释同步）：realm 侧的 per-run 信号量把票套在 **thunk 整体**上（acquire → 整个函数体 → release），外层 thunk 持满票后其内层 parallel 的叶子再等票即永久挂死（4 个外层各嵌套一层 parallel、上限 2 即复现；引擎侧 `gated()` 收在叶子只对全局信号量成立，realm 侧把同一缺陷重新引入）。修复：与引擎侧对齐——票收在 `agent()`/`shell()` 的**叶子 invoke** 上，parallel/pipeline 是纯编排不持票；ask/phase/log/report 不过票（ask 会阻塞到人应答，持票等于烧掉一个并发槽）。回归进 `verify-workflow-engine`：realm 嵌套扇出 15s 预算内完成、叶子并发实测不超上限（旧实现该用例挂死）。
- **工作流列表/侧车的 240 字符封顶只对字符串生效，对象结果整份进 sidecar 与每次 list()**（`lib/workflow-runs.js`）：`summarize` 原样透传对象/数组，`summarizeBounded` 只截 `typeof === 'string'`——脚本返回聚合对象（正是引擎 4M 终值预算注释点名的滥用形态）把全量推进 sidecar 与每次面板轮询。修复：对象结果同受上限——小对象原样保留，超限折成截断 JSON 预览（`get()` 详情保持全量）。回归进 `verify-workflow-runs`：50K 字符对象在 list/sidecar 侧有界、get() 全量、小对象不折损。
- **UNC 网络路径被判为「本机路径」，`registry-only`/`local-only` 策略被绕过**（`lib/plugin-admin.js`）：`isLocalInstallSpec` 的 `/^[\\/]/ → true` 把 `\\server\share\pkg`（及 `//` 写法）归为本机——操作数白名单允许 `\` 与 `/`，`assertInstallSpecAllowed` 对本地规格无视策略放行，其 prepare 脚本照跑且继承完整环境；同仓 `fsAdmin/reveal` 因「外发 SMB 认证」拒绝的正是这一形状。修复：UNC 归为非本地——`registry-only` 在 pnpm 启动前拒绝、`local-only` 加 `--ignore-scripts`、`allow` 保持 CLI 同义放行、`deny` 不受影响。回归进 `host-check`：两种拼写的拒绝/禁脚本断言（原用例曾把 `//nas/share/pkg` 钉在本地白名单里——那正是被推翻的旧分类）。
- **插件更新路径完全绕过 dsh peer 兼容预检，与 ARCHITECTURE §3「安装/更新完成后自动做预检」矛盾**（`lib/plugin-admin.js`）：`assessInstalledCompat` 以安装前的依赖**名字集合**为基线跳过 `before.has(name)`——更新是 `pnpm add pkg@2.0` 落在既有依赖上，名字集合不动，新版 peer 排除当前运行时也无人警示，重启后被宿主静默跳过。修复：基线改记 name → **安装前版本**快照，同名不同版（更新）与新增一样过预检，同版本原地重装才跳过（旧调用方传 Set 的形态兼容保留）。
- **Codex 桥安装/卸载失败让整个钩子页签永久卡死**（`src/client/panels/commands-hooks.js`）：`call(...).then(成功, 失败)` 的双参 then **接不住兑现分支里的 throw**——网关把宿主异常包成已兑现的 `{ok:false}` 信封，`unwrap` 在其上 throw 后 `setBusy(false)` 永不执行，整页 busy 无提示卡死到重挂面板（断网时点安装即可复现；同文件 Claude 桥走 `act()` 链式 catch 无此洞）。修复：改为链式 `.then().catch()`。
- **cron/webhook 规则存储「存在但解析失败」被静默当空表，下一次写入整体覆写**（`lib/cron-admin.js` + `lib/webhook-triggers.js`）：手改文件的一个多余逗号 + 一次开关操作 = 全部任务/规则蒸发，坏块与手改再不可分辨（usage-ledger 已有 `.corrupt` 留证策略，这两个权威存储没有）。修复：同一策略——先改名 `<path>.corrupt` 留证再按空表继续（改名失败不阻断读取）。回归进 `verify-cron-admin` / `verify-webhook-triggers`（后者为隔离挂载用例）。
- **`pluginAdmin.setEnabled` 的依赖校验与 rowIds 解析在共享串行队列外**（`lib/plugin-admin.js`）：与队列内的 `remove()` 并发时，基于陈旧 rowIds 的 `upsertDisableRows` 会为已卸载的 bundle 追加裸 `- id:` + `disabled: true` 孤儿覆盖行（日后重装同名插件被静默保持禁用）。修复：两段检查移入入队回调（与 remove 同型），判定与写入共享同一修订。
- **`webSearchAdmin.setActive` 对未挂载 provider 静默写下悬空 `searchProvider`**（`lib/web-search-admin.js`）：只校验 provider 在静态名录里，不查 patch 挂载行——陈旧页签/手工 RPC 激活未装的 exa/perplexity 后，重启后所有搜索报 `WEB_PROVIDER_CONFIGURED_MISSING` 且单选已禁用、无从看出原因（`uninstall` 的注释把这种状态定义为必须避免的坏态）。修复：写路径按套件契约保持宽松（激活只是 web 行的指针写入，scenario 3 明确允许对未安装 provider 激活），但**结果如实携带后果**——未挂载时返回 `mounted: false` + 指路「先安装」的 hint，调用方/日志可见，面板仍禁用未装 provider 的单选。
- **`fetchLatestVersion` 的超时预算只护响应头**（`lib/plugin-admin.js`）：`clearTimeout` 在 `fetch` 落地后立即执行，`response.json()` 无信号覆盖——慢镜像/大 body 下单条检查只剩 undici 默认 bodyTimeout 兜底，`updateCheckTimeoutMs` 的「单次 registry 检查预算」文档语义落空。修复：预算罩住整次检查（body 读取同受 abort 信号控制）。
- **`subagent-admin.cli.json` 无版本守卫**（`lib/subagent-admin.js`）：仓库自己的 Phase F2 不变量（新版本文件不得被读成当前形状再写回）覆盖了其余每个存储，唯独通用 CLI 后端配置没有 version 字段。修复：读写两端接入 `store-version`（写 `{version:1}`；读遇 newer 抛 `StoreVersionError`——写路径让拒绝传播，挂载 reconcile 与 `cliList` 按 webhook 镜像的同款「告警一次、按空读、不改写」降级）。
- **workflow saved 库读路径跳过写/删路径都有的相邻 realpath 复验**（`lib/workflow-library.js`）：`projectWorkflowsDir` 只拒绝检查时刻已存在的链，「检查与 readdir 之间换入的 junction」在 list/get 上无人拦——项目级读取可变成项目外的目录列举与 `<name>.json` 读取。修复：`listSaved`/`getSaved` 在目录存在时套用同一个 `assertDirInsideRoot`。
- **`wait:true` 摘要的 stepCount 是实际步数的 2 倍**（`lib/workflow-tools.js`）：`run.steps.length` 数的是 journal 的 before+after 双条目（summarize/formatCompletion 都是按 after 计数，后者注释还专门写明这一点）。修复：同口径按 after 计数；`verify-workflow-tools` 的夹具 step 补上真实的 `phase` 字段。
- **amend/resume 的 `provider` 覆盖在模型侧不可达**（`lib/workflow-tools.js`）：代码读取 `args.provider`、注释声称 schema 已文档化，工具 schema 却没有这个参数。修复：schema 补 `provider` 行（amend/resume 专用、留空沿用原 provider）。
- **eval 的 `timeoutMs` 无上界**（`lib/workflow-engine.js`）：模型传 `1e12` 即得到千年硬超时，该值同时是 vm 同步前缀预算——工具调用被占死。修复：入口钳到 60s 上界（schema 文档同步），需要长等待走 run 的 wait 通道。
- **客户端清理**（`src/client/panels/*.js` + `src/client/i18n.js` + `src/client/styles.js`，bundle 已重建）：① 工作库编辑器的「项目」作用域选项对面板是死路（面板调用无法携带 workspacePath，宿主对 project scope 缺路径必抛）——禁用并指路「经模型的 workflow_admin 工具保存」，顺手补 select 的 aria-label；② 插件面板批量更新总结在 `bulkNoteRef` 滞留——紧随的检查更新失败时该总结丢失、之后任意一次成功检查把它当自己的 note 盖出来，失败分支改为就地消费；③ 操作审计卡的 `audit-*` CSS 类此前不存在（裸排无行距、失败行无红色标识），补一组最小规则；④ EN 界面残留的三处硬编码（工作流模板 label「主题总结」、MCP 传输下拉「（HTTP）」、插件更新 tooltip 的全角括号）入表；⑤ Picker 补 combobox 语义（`role/aria-expanded/aria-controls/aria-activedescendant` + option id，读屏能播报高亮项）；⑥ MCP 编辑器全部输入框/下拉/文本域补 `aria-label`（其余面板早有，唯独它没有）。
- **文档漂移**（`lib/webhook-triggers.js` 注释 + `docs/COMPAT.md` + `docs/ARCHITECTURE.md`）：`seenPathFor` 与 COMPAT 各自残留的「25 键配置面」改为 30（16 校验 + 14 直通，host-check 键集断言不变）；ARCHITECTURE 补 cron 双实例双触发的已知边界、installScripts 的 UNC 分类、facade 并发上限「收在叶子」的口径。
- **CI 平台暴露的测试基建修复**（`scripts/host-check.mjs` + `scripts/verify-webhook-triggers.mjs`；v1.27.1-27.3 未触发 CI，这批断言首次在 Linux/CI runner 上执行）：① reveal 的 win32 专有拼写（反斜杠 UNC、`\\?\` / `\\.\` 命名空间）在 POSIX 上先被「必须绝对路径」拒绝——按平台断言各自的拒绝理由，`//` 拼写双平台都保留真实 UNC 拒绝断言；② 指向管理共享的 junction 在 runner 上拒绝 unlink（EPERM），junction 场景 finally 改 unlinkSync + 容错、清理重试间按 lstat 主动摘 symlink（readdir 的 Dirent 把 junction 报成目录）、清理重试耗尽降级为带残留清单的告警而非推翻闸门；③ webhook 信任闸门断言不再钉路径拼写——runneradmin 的 8.3 短名（TEMP=`RUNNER~1`）下 host canonical 保留短名、native 才展开长名，改为「规范化到同一真实目录」（native + 大小写折叠）。

## [1.27.3] - 2026-10-03

### Fixed

- **`ensureProfileDependency` 的 peer 循环绕过 pnpm 操作数白名单**（`lib/patch-utils.js`）：`add()` 内部用已安装包 manifest 的 peerDependencies 键与 `version` 字段拼 `${peer}@${peerVersion}` 送 `runPnpm`（win32 走 `shell:true`）——这两处字符串在包被投毒时是攻击者形状，而白名单断言只存在于 RPC 调用点，本内部路径完全不经闸；`installScripts:'deny'` 只挡生命周期脚本，挡不住插件自己拼的这条命令行，构成对最严策略档的二阶绕过。修复：白名单与其断言**下沉到 patch-utils.js**（`plugin-admin.js` 原地再导出，`lib/index.js` 的导出面不变），`ensureProfileDependency` 的 `add()` 作为统一闸口断言每个操作数；peer 名或 host-link 规格不满足白名单时整支跳过（不写 override、不执行 add），正常 registry 版本路径行为不变。回归进 `host-check`：投毒 manifest（`version: "1.0.0 & calc"`）到达不了任何 pnpm 命令行；干净版本对照用例证明是闸不是墙。
- **mcpAdmin.upsert 对不可解析的存量条目照常重写，掩码空值抹掉已存密钥**（`lib/mcp-admin.js`）：`configFromBlock` 只认去缩进后 4 空格的规范形状，手写深嵌套/折叠标量条目返回 null → `inheritStoredSecretValues(cfg, null)` 原样放行 → 浏览器掩码发出的空 `env`/`headers` 被写成空串，存储凭据被静默清除且保存报成功。修复：目标条目存在但配置不可解析时**拒绝本次保存**（指明需手工规范化该行），宁拒写不毁密钥。
- **MCP 编辑器删不掉最后一个 env/header 键**（`src/client/panels/mcp.js` + `src/client/i18n.js`）：清空编辑框与「整框非法行」走同一条 unchanged 回退，空框实际语义是"全部保留"，与代码注释声称的"清空即全删"相反；宿主掩码契约（键缺席 = 删除）下面板没有任何路径能移除最后一个键。修复：改动后的**空框 = 显式删除全部键**（config 省略该字段，宿主按契约删除），非空但全非法仍回退"未变更"；保存注释新增"已清空全部 env/header 键——存储的旧值已删除"提示（i18n 表同步登记）。
- **subagentAdmin 与宿主 tool-subagent 键集的三处错位**（`lib/subagent-admin.js`）：① `collectProviders` 归一化 capabilities 时丢了 `agentOptions`，两道"该后端不支持 agentOptions"的校验门在生产路径永不触发（CLI/进程外后端声明 `false`、校验放行、运行时才失败；测试直接注入原生 capabilities 所以全绿）——修复为仅显式 `false` 落为 `false`（未声明的旧宿主保持宽松），回归新增挂载级用例钉住声明后端被拒、未声明后端放行（verify-subagents-host 24 → 25 checks）；② `agentOptions` 白名单补宿主合法键 `reasoningEffort`（此前手写行被面板拒绝、序列化器丢字段），校验与序列化同步；③ 内置 CLI 后端 `CLI_CONFIG_KEYS` 补 `model`（codex / claude-code 包 Config 的可选成员），此前手写 `model:` 的行经面板保存一次即被整行重建无声丢弃。
- **插件启停对 insert 形状的行不对称：可禁用、永不启用**（`lib/plugin-admin.js`）：`upsertDisableRows` 经 `findRowEntry` 能禁用 `- insert:` 块内嵌套的 `- id:` 条目，`removeDisableRows` 却只检查每个 top-level 块首行——嵌套行被停用后 `setEnabled(false)` 恒 `changed:false`，面板显示已启用而 `disabled: true` 留在盘上（单向开关）。修复：启用方向按 `matchRowIdLine` + `entryEndAt` 扫描块体到达嵌套条目，bare 顶级行整块删除、共享块内只摘 disabled 行（span 按 id 行缩进定界，嵌套 config 里的 `disabled:` 仍绝不触碰）。回归进 `host-check`：嵌套 upsert → remove 往返。
- **pluginAdmin.install 不容忍 pnpm v11 的 ERR_PNPM_IGNORED_BUILDS**（`lib/plugin-admin.js`）：该错误下 pnpm 已改写 package.json 但以非零退出，install 直连 `runPnpm` 非零即 reject——面板报"安装失败"、reconcileBundles 与 peer 兼容预检被跳过，profile 停在"依赖已入、bundle 列表未同步"的中间态。修复：与 `ensureProfileDependency` 同型容错——错误文本命中且依赖集确实增长才算成功（输出附注哪些依赖落了地、构建脚本未获批），依赖集未变仍如实抛错。

### 审查轻微项清理（24 项，按域归并）

- **工作流引擎**（`lib/workflow-engine.js` / `lib/workflow-runs.js` / `lib/workflow-command.js` / `lib/workflow-library.js`）：① 脚本终值补宿主侧 4M 字符预算——worker 堆帽只护 isolate，无帽的聚合型返回全文进 journal/get()/完成通知可致宿主 OOM，超帽按脚本错误落定（fail-loud，提示返回摘要）；② `stopInner` 的收尾竞速改为按真实结果上报——terminate 后 `done` 赢（journal 已写完）不再误报 `abandoned:true`，**活跃 run 的第一次 amend 不再被误拒**（回归进 verify-workflow-runs，原断言钉的是旧上报）；③ `/workflow run` 斜杠命令补 `argsSchema` 合约（`describeArgsProblem` 上移 workflow-library 导出，与 `run_saved` 工具同源）；④ shell 步骤结果补 `truncated` 旗标——此前执行器截断流时脚本把尾段当全量；⑤ `canonicalJson` 的 seen 集改祖先栈纪律，共享（非循环）引用不再被误判成 `[circular]` 损坏指纹材料。
- **patch 行编辑**（`lib/plugin-admin.js` / `lib/web-search-admin.js` / `lib/overlay-admin.js`）：⑥ `bundleComposingRowIds` 的 `hasName` 只认条目自身键缩进（id 行 +2/+4），深层 config 的 `name:` 不再把纯 id-override 行误判成可停用的组合行；⑦ `web` 覆盖行经 registry 读**运行中 web 条目的完整 config** 并复述（`searchProvider` 覆写、值走 JSON flow），base 层未来加键不再被选择器一次点击静默剥离（回归 scenario 8b）；⑧ overlay `rebuildSearchEntry` 探测 config 块的实际键缩进并按它删除/落键，非规范手写缩进不再产出 YAML 重复键。
- **探测与兼容**（`lib/mcp-probe.js` / `lib/peer-compat.js`）：⑨ `killProcessTree` 只在 taskkill **无法启动**时回退裸 kill——taskkill 跑了但非零退出意味着 pid 已不在，裸 kill 正是 pid 复用误伤的来源（回归改钉 verify-run-command）；⑩ streamable-http 探测的后续请求（ping/tools/list/tools/call）按 initialize 应答携带协商出的 `MCP-Protocol-Version` 头，严格校验该头的 server 不再把探测判成协议违约；⑪ peer-compat 对部分版本的 `>`/`<=` 按 node-semver 脱糖到带界（`>1.2`=`>=1.3.0`、`<=1.2`=`<1.3.0`），两个方向对宿主的漏报/误报都有回归用例（verify-peer-compat 表扩 9 例）。
- **命令 / 钩子 / 子智能体**（`lib/command-hook-admin.js` / `lib/subagent-admin.js`）：⑫ `saveHook` 跨 store 迁移的两次原子写补对账回滚——第二份失败时恢复第一份，条目不再两侧各留一半；⑬ `rebuildActiveHooks` 特跳自有 `__proto__` 键（JSON.parse 可造出，普通赋值触发原型 setter）；⑭ `parseMapping` 键首允许下划线，`_FOO` 这类 env 键落盘后能被回读（此前回读丢键、下次保存连带抹掉；回归进 verify-subagents-host）。
- **cron**（`lib/cron-admin.js` + `src/client/panels/automation.js`）：⑮ watcher 不再"文件存在才挂"——监听目录按 basename 过滤，存储文件的**首次外部创建**也进镜像（此前要等下一次 RPC 写或重启）；⑯ cron 字段与步长只收十进制整数字面量（`0x10`/`1e1`/`+5` 此前被 `Number()` 静默折成域内值；回归进 verify-cron-admin）；⑰ 「调度器未运行」横幅删除（`schedulerActive` 恒真、服务缺席时 RPC 整体失败走 error 分支——不可达死 UI），宿主字段留 wire 兼容并注明。
- **用量台账**（`lib/usage-ledger.js` + `lib/index.js`）：⑱ `usageLedgerCap` 挂载校验收敛到 resolver 同一区间 `[100, 100000]`——50 这类值曾通过校验却被静默换成默认 2000（回归进 host-check）；⑲ 存在但解析失败的台账文件先改名 `.corrupt` 留证再按空表继续，下次合并的原子覆写不再销毁损坏现场（回归进 verify-usage-ledger）。
- **客户端**（`src/client/panels/workflow.js` / `src/client/i18n.js`）：⑳ 工作库卡片 React key 补 scope（项目/全局同名双卡片此前撞 key、节点错误复用）；㉑ i18n 共享状态加代际守卫——HMR 双挂载时旧实例的 disposer 不再把新实例刚 bind 的翻译函数置 null。
- **文档失真**（`lib/skills-admin.js` 注释 + `docs/ARCHITECTURE.md` + `docs/COMPAT.md` + `src/client/native-coverage.js`）：㉒ `standingKeyFor` 旧宿主回退如实改写——没有任何已发布宿主暴露该成员，缺 `acquireScope` 的宿主按作用域读取失败上报 `complete:false`（防御探测分支保留）；㉓ cron 秋令时回拨日重复墙钟分钟只投一次，ARCHITECTURE 注明与 POSIX cron 的偏差；㉔ native-coverage 的覆盖探测依赖"官方面板先于第三方客户端装配"的时点假设，COMPAT 接缝表与代码注释注明（重载设置页自愈，localStorage 可强制开关）。

## [1.27.2] - 2026-10-02

### Fixed

- **工作流 jobs 完成回调写错契约字段名，完成文本全部丢失**（`lib/workflow-runs.js`）：`JobHooks.done` 的契约值是宿主 `JobOutcome{status, detail?, result?}`，插件却 resolve `{status, output: formatCompletion(record)}`——宿主 jobs-local 的 settle 只读 `detail`/`result`，`output` 被静默丢弃，任何注册了 `ctx.jobs` 的 run 结束时模型收到的完成通知只有状态没有结果。修复：`output` → `result`（注释里的契约拼写同步改正）。回归：`verify-workflow-runs` 的 jobs 断言改钉 `result` 并断言无遗留 `output` 键；负样本即修复前行为（`assert.match(outcome.output, …)` 直接 TypeError）。
- **跨 run 全局并发信号量在生产路径从未生效**（`lib/workflow-engine.js`）：`globalSem` 只被引擎侧 facade 的 `parallel`/`pipeline` acquire，而生产 run 跑在 worker realm 里——realm 侧 parallel/pipeline 用自己的 per-run 信号量做编排、从不过桥，`runAgent` 直接 `subagents.start`。N 个并发 run × 各自上限即总并发无上限，子代理花费可被放大。修复：收口点下沉到叶子——`makeAgentCall` 经新增的 `gated()` 让每次 `agent()`/`shell()` 过全局信号量（realm 侧 per-run 信号量保留，只做编排节流）；引擎侧 facade 的 `parallel`/`pipeline` 改为不 acquire 的纯编排（在那里 acquire 会造成「parallel 持票、它的叶子再等票」的自等死锁）。回归：`verify-workflow-engine` 的 parallel/信号量用例改钉新设计——parallel 本身不 acquire（纯 thunk 峰值 = 全部并发）且叶子的 agent() 调用过共享信号量（5 个并发叶子、上限 2，实测峰值恰为 2）。
- **agent() 失败产生的 null 被写进步骤缓存，resume/amend 永远回放失败**（`lib/workflow-runs.js`）：agent 步骤失败按 facade 契约落 `outcome: null` 的 after 事件，缓存加载条件只要求 `outcome !== undefined`——null 通过。瞬时子代理失败后 run 落定 errored/stopped，续跑按同指纹命中缓存、原样回放 null，失败步骤永远无法通过 resume 重试（对照：shell 抛错不落 after、不缓存、可重试）。修复：缓存加载排除 `null`（null 在 facade 契约里只有"失败"一个含义；shell 的 after 结果恒为对象、不受影响），journal 照记失败步骤供展示。
- **并发 ask() 共享单槽句柄，第一个 ask 永久挂死**（`lib/workflow-runs.js`）：`onAsk` 直接覆盖 `questionResolve/questionReject`——两个 parallel thunk 同时 ask 时第一个的句柄被丢弃，永远无人可答（挂到 stop/terminate）；`pendingQuestion` 只显示第二个，`answer()` 还返回 `answered:true`。另：abort 后 `answerQuestion` 仍返回 true（race 已被 reject，resolve 是空操作）。修复：挂起问题改为按 id 的 `Map` 多槽——FIFO 应答最老的问题，摘要（`record.pendingQuestion`）恒展示最老的一个、答完下一条顶上；abort 时全部 reject 并清摘要；注册与 aborted 检查同一同步段内完成，不存在两头都不管的句柄。回归 1 项进 `verify-workflow-runs`：并发双 ask 断言摘要么展示第一问、要么首答后第二问顶上、两次回答按 FIFO 织入结果（`A1|A2`）；既有「stop while asking」与「answer 幂等」用例全绿。
- **webhook 交付历史/去重 sidecar 整文件重写无锁无队列：双实例互相覆盖，丢失的去重 id 让重放重新执行动作**（`lib/webhook-triggers.js`）：`flushHistory`/`flushSeen` 与挂载期迁移写直接走 `writeJsonAtomic`（原子但不加 `withFileLock`、不过共享队列；同文件的规则存储及 cron/patch/ledger 全部加锁）——两个 dsh 实例共享同一 `$DSH_HOME`（文件锁明确支持的形态）同时收投递时，各自用内存镜像整文件覆盖磁盘：A 刚 claim 的 delivery id 被 B 的覆盖抹掉，重启后该 id 的重放会**重新执行动作**（重复 steer / 重复建会话）。修复：三个写点全部包进相邻文件锁，锁内**先读盘并集再写**——seen 侧并集键列表（尾截到 `DELIVERY_DEDUP_CAP`），历史侧按 `deliveryId` 并集（同 id 后写者原位替换，无 id 行透传）；**release 的语义单独保留**：release 携带被释放的 key，flusher 在并集之后显式扣除——否则并集会把磁盘上仍有的旧 claim 复活，"失败动作交还 id 让重试真正重跑"的保证被击穿（修复过程中被既有用例 `a FAILED action releases its id ACROSS a restart` 当场抓住后修正）。回归：两个纯函数（`unionSeenKeys` / `mergeHistoryRows`）各得断言 + 新增行为级用例（兄弟实例的历史行与 claim 在本实例 flush 后仍在盘上、本实例的行落在旁边），`verify-webhook-triggers` 36 → 38 checks。
- **cron watcher 的防抖定时器 dispose 清不到：卸载后 rearmAll 重新武装全部定时器**（`lib/cron-admin.js`）：teardown 只做 `clearAllArmed()` + `watchController.abort()`，而 300ms 防抖 `timer` 是 `startWatch` 的局部变量——卸载前 300ms 内落进来的 watch 事件会在 dispose 之后触发回调，`rearmAll()` 为全部 enabled 任务重新 `setTimeout`：插件已卸载而旧闭包的 cron 动作继续执行，HMR 下新旧实例各挂一套调度器、同一任务双触发。修复：防抖 timer 提升到挂载作用域（`startWatch` 三个调用点共用，重挂 watch 前也先清）、teardown 一并 `clearTimeout`、回调以 `disposed` 旗标短路。
- **`ownerProbeProvesDeath` 把无法识别的探活失败也读成死亡证据，与三处文档/断言矛盾**（`lib/patch-utils.js` + `scripts/verify-file-lock.mjs`）：实现 `code !== 'EPERM'` 即"证明死亡"——无 code 的错误、字符串/数字、任何其他 errno 都放行偷锁；而同一份改动里它自己的 JSDoc（"An unidentifiable failure counts as ALIVE"）、`docs/ARCHITECTURE.md`（"过期回收只认 ESRCH 这一种确凿的死亡证据"）与新测试的断言消息（"never proof of death"——断言值却写 `true`，与自己的消息相反，且把宽松方向钉死：按文档改成 `code === 'ESRCH'` 该测试反而会红）三处都写着更严格的政策。修复：实现改为 `code === 'ESRCH'`（按函数自述的代价权衡：拒绝偷活锁最多损失 3s fail-open，偷错一次就是丢更新），测试期望值翻转为 `false`（消息从此名实相符）。今日 libuv 对 `kill(pid, 0)` 只产 EPERM/ESRCH，故无实际行为分歧——这是提交前解决的契约矛盾。`verify-file-lock` 13 项全绿（EPERM 不偷锁的行为级半段不受影响）。

- **轻微项清理（审查遗留的 19 项轻微发现，按域归并；另有 6 项经权衡跳过——设计取舍/已文档化边界/需宿主语义确认）**：

  - **webhook 限速的上界与极值计算**（`lib/index.js` + `lib/webhook-triggers.js`）：`webhookRateLimit` 原本只有"正整数"校验、无上界——极大值配合洪水让单桶时间戳数组无界增长，且 `sweep`/`retryAfterSeconds` 用 `Math.max(...list)`/`Math.min(...fresh)` 展开求极值，列表超 V8 变参上限即抛 RangeError，被 handler 吞成此后每个请求 503。修复：新增 `WEBHOOK_RATE_LIMIT_MAX = 10000`（挂载期 fail-loud），两处极值改循环；无 socket 传输层的共享 `'unknown'` 桶补注释明示是有意退化（真实 `http.createServer` 恒有 socket，该形状实际不可达）。
  - **webhook create 规则的 workspacePath 信任只在保存时评估**（`lib/webhook-triggers.js`）：读回与投递路径直接使用持久化路径，操作者注销工作区后存量规则仍按旧路径建会话。修复：`runRule` 的 create 分支每次投递经同一道 `assertTrustedWebhookWorkspacePath` 复核（一次 realpath 的成本），信任漂移落进历史环像普通动作错误一样呈现。cron 的同类持久化路径（`create` 动作同样 durable）为同构问题，待后续以同一模式处理。
  - **用量台账的两处卫生**（`lib/index.js`）：`flushObservedUsage` 在 await 后无条件清 dirty，把 await 窗口内新到事件的增量一并清掉（该次增量失去 flush 触发）——改为先摘标记再写、失败恢复，窗口内的再标脏自然留给下一次；`usageEventTimer` 补卸载 disposer，卸载后残留的 2 秒 flush 不再经旧实例闭包写台账。
  - **会话删除的活跃守卫覆盖所有清理路径**（`lib/session-admin.js`）：活跃重取原本只在 `existsSync` 分支内，删除序列的 await 期间"刚 resume、日志目录尚未落盘"的会话绕过守卫仍被执行 detach / 投影缓存 / 归档清理（记账被剥离）。修复：stat 之后、分支之前加第一道活跃重取（覆盖全部路径），rm 前的紧邻重取保持不变（TOCTOU 性质不放宽）。
  - **工作流显示与呈现口径**（`lib/workflow-runs.js`）：`stepCount` 数的是 before+after 双条目（面板显示实际步数的 2 倍），改为按 after 计数、与 `formatCompletion` 同口径；`list()`/sidecar 的 `result` 改为有界投影（240 字符截断，`get()` 详情保持全量），兑现 sidecar"不携带结果体"的注释承诺，两条 list 来源（sidecar / journal 回退）同界可比；磁盘卡在 running 的记录 `get()` 显示 orphaned 而 resume 报 "cannot resume a running workflow" 的自相矛盾——resume 只以**活句柄**判"真在跑"，孤儿残留放行（与 amend 既有行为一致）。`verify-workflow-runs` 两处 stepCount 断言改钉新口径。
  - **工作流引擎的两处收紧**（`lib/workflow-engine.js`）：`invokeFacade` 改白名单分发（8 个 facade 成员之外一律 unknown，不做原型链查找）；worker 补 `resourceLimits.maxOldGenerationSizeMb: 1024`——线程边界防 CPU 失控但不防内存，失控脚本现在在自己的 isolate 里 OOM 而不是拖垮宿主。
  - **deleteSaved 与 saveSaved 同一姿态**（`lib/workflow-library.js`）：删除原本不入串行队列、unlink 前无 adjacent 复验——队列里排着的 save 与乱序的 delete 竞争，等待期间的 junction 换入可让项目删除越过闸门。修复：删除入队、槽内紧贴 unlink 复跑 `assertDirInsideRoot`；名称/作用域校验保持同步抛出（调用方编程错误在调用点炸）。三个调用方（workflowAdmin RPC / workflow 工具）改 await；`verify-workflow-admin` 两处断言补 await。
  - **会话 cwd 中途失效不再炸读取**（`lib/workflow-tools.js` + `lib/workflow-command.js`）：`list_saved` / `run_saved` / `/workflow list` / `/workflow run` 对已删除的项目目录读取降级全局作用域（写路径保持 fail-loud），不再以裸异常代替 errorBody。
  - **文档与注释对齐**（`docs/ARCHITECTURE.md` + `lib/patch-utils.js` + `scripts/run-gate.mjs` + `scripts/build-client.mjs`）：§1 "缺的服务逐面板降级，绝不让整个插件挂掉"改为如实的分层表述（六服务硬 inject 缺一即整插件不加载，与 COMPAT.md 一致；可选服务才逐面板降级）；`npm run build:client --check` 的文档命令补 `--`（npm 会把不带 `--` 的旗标当自身配置吞掉，照原文执行会走重建而非校验，实测证实）；`dshHome()` 的 JSDoc 明示与宿主 `resolveDshHome` 的边界（不读宿主 `config.dshHome` 覆盖通道，此类部署下插件自有存储落在 env/默认根）；run-gate 头注释的闸门数/步数（5 道 / 40 步）与 build-client 的粘行注释修正。
  - **面板 chunk 加载成功广播给全部实例**（`src/client/impl.js`，bundle 已重建）：共享 chunk 单飞加载失败后，只有点「重试」的那个面板恢复，其余已挂载实例永远停在失败占位——加载成功现在经模块级 watcher 集合通知所有挂着的 LazyPanel，一次成功全场跟上。

## [1.27.1] - 2026-10-01

### Fixed

- **webhook 来源判定建立在对 Node socket 的错误模型上：默认配置下一切真实投递（含本机）都被 403，端点整体不可用**（`lib/webhook-triggers.js`）：`remoteAddressOf` 要求 `remoteAddress` 是 socket 上**自有且非访问器**的数据属性，注释断言"node 在接受连接时把它设为自有数据属性"——**对真实 Node 实测不成立**：`remoteAddress`/`remoteFamily` 定义在 `Socket.prototype` 上（原型访问器，`getOwnPropertyDescriptor(socket, …)` 为 undefined），实测真实 `http.createServer` + 真实请求上 `remoteAddressOf(req)` 恒返回 `null`，而路由的 fail-closed 闸门把 `caller === null` 一律 403——本机投递也被拒；唯一出路 `webhookAllowRemote: true` 又恰好整体拆除本机闸门，于是"默认只接受本机投递"的安全姿态从未存在过。该缺陷能存活是因为整条认证链的测试 mock 全部用自有数据属性构造 socket、无一真实 socket 用例。修复：放弃自有属性校验（它把守的"同进程拼出来的伪造对象"在真实威胁模型里不存在，且值形状校验已把主机名/端口文本挡在闸门外），来源证明落在**只有内核对端才有的值形状**上——非数组 `req`/`socket`、`net.isIP` 字面量（`127.evil.com`、带端口文本在这里就死）、`remoteFamily` 一致；一处**有意豁免**：IPv4-mapped 字面量按 isIP 是 6，而不同版本/平台对同一形状上报过 `IPv6`（win32/Node 24 实测）也上报过 `IPv4`（旧版），故 `IPv4` + `::ffff:` 前缀视为一致而非伪造，其余矛盾照旧拒绝。回归：改写来源判定契约用例 + **新增一条真实 HTTP 往返用例**（`verify-webhook-hardening` 18 → 19 checks）——先在真实 server 上断言 `remoteAddressOf` 读得出真实 socket 且解析为本机，再经真实 POST 断言投递被 202 而非 403；mock socket 用例对这类缺陷天然免疫，只有真实往返能抓到。负样本即修复前的行为本身（本审查实测复现）。
- **工作流 journal 写盘失败会以 unhandledRejection 杀掉整个 dsh 宿主进程**（`lib/workflow-runs.js`）：`persist()` 内部的 journal 写没有 try/catch（紧邻的 sidecar 写有），而四个调用点里三个是火忘调用（onAsk / answerQuestion / onStep-after / start）、共享串行队列会把任务内异常原样传给调用方——一次普通的磁盘写失败（ENOSPC / EACCES / AV 锁文件）就是 unhandledRejection，而 dsh 宿主对未处理拒绝是 fail-loud 退出（app-boot 的 `installFailLoud` exit(1)，"every other rejection … remains fatal"）。修复：`persist` 刻意**不向调用方抛错**——镜像 steps 追加失败的既有姿态（吞掉、每个失败回合只记一条 `journal-persist-failed` 日志、下次写成功时随 journal 落盘）；落定（settle）前的最后一次写入失败则让磁盘状态停在最近一次成功写入（读路径与崩溃同语义）。回归 1 项进 `verify-workflow-runs`：把 runs 目录换成同名文件让 settle 的 journal 写确定性 ENOENT，断言运行照常落定 completed、失败进运行日志、且**进程不产生任何 unhandledRejection**；负样本即修复前行为（拒绝漏接）。
- **`installScripts: 'registry-only'` 可被"别名 + 远端 spec"绕过：任意仓库被克隆且 prepare 脚本照跑**（`lib/plugin-admin.js`）：`isRegistryInstallSpec` 只在**整条 spec 开头**检查协议前缀，切出 range 后对 range 完全不检查——`foo@git+https://github.com/evil/repo.git`、`foo@github:user/repo`、`foo@user/repo`、`git@github.com:host/repo.git`（scp 形）全部被判成"registry 包"：`assertInstallSpecAllowed` 放行、`shouldIgnoreScripts` 不插 `--ignore-scripts`，pnpm 按别名 git 规格克隆任意仓库并执行其构建脚本，§5"任意远程仓库/协议规格直接拒绝"的声明被掏空（涉及的字符全在 pnpm 操作数白名单内）。修复：对切出的 range 再检——semver 区间与 dist-tag 永不含 `:` 与 `/`，而所有远程引用都含其一，一个字符类关死旁路且不收窄任何真实区间（`^1.2.3`、`~2.0`、`1.2.3-beta.1`、`next` 等既有形态逐条回归）。`host-check` 契约表新增 5 种别名远端形态（逐一断言拒绝）与 2 种真实区间/dist-tag（断言仍放行）；负样本即修复前分类结果（实测判 true）。
- **`fsAdmin/reveal` 的 UNC 闸只查输入串、不复检 realpath 结果：junction 可把盘符路径解析成网络共享**（`lib/workspace-path.js`）：UNC/命名空间检查只跑在调用方的拼写上，`realpathSync` 的返回值（实际交给 explorer 的那份）直接 return——宿主存在指向 `\\host\share` 的 junction 或映射盘时（`mklink /j` 无需特权），三项输入检查全过的路径被解析成 UNC 交给 explorer，向该主机发起外发 SMB 认证，恰是该闸存在的唯一理由"泄露凭据的形状"。修复：对解析结果再跑一次 `isNamespacePath` / `isUncPath`（报错措辞区分"输入是"与"解析为"）。回归进 `host-check`：junction 指向本地目录仍放行（钉住不误伤合法 junction）；junction 解析到 UNC 的拒绝用例在能构造该形态的环境执行（本机 admin share 不可解析时**如实 SKIP**，不假装通过）；负样本即修复前行为（实测放行并返回 UNC）。
- **会话删除前的用量快照把"读取失败 = 全 0"写进台账，永久覆盖真实用量**（`lib/session-admin.js` + `lib/usage-ledger.js`）：`recordUsageBeforeRemoval` 不查 `derived.summaryError`（读日志失败时 tokens/messageCount 是全 0 的错误形状），照常 `upsert`——同值比较判 changed 后无条件覆盖台账既有数字，随后日志被删、再无恢复来源，「删了会话，用量还在」在最需要它的失败路径上反转成"删了就清零"。修复：`summaryError` 非空时整条快照跳过（删除照常进行，台账保留背景快照/实时观察者早先写下的数字）；顺带补上同函数的第二处覆盖面——`upsert` 接受 `{ protect }`，删除路径传入 `observedIds()`，本进程从 seq 0 观察的会话（日志折算值可能落后：未 flush 尾巴、扫描上限截断）不被日志折算值盖掉，与后台快照路径的同一保护对齐。
- **MCP 探测对 `.cmd`/`.bat` server 假阴性：正则集合写反，探测分支与 cross-spawn 相反**（`lib/mcp-probe.js`）：`spawnMcpCommand` 的 cmd.exe 包裹分支排除了 `exe|com|bat|cmd`——`.cmd`/`.bat` 落进 `shell:false` 裸 spawn，而 node ≥18.20（CVE-2024-27980）对无 shell 的 .cmd spawn 直接报 EINVAL。真实 dsh-mcp-client（cross-spawn）能启动的 `.cmd` shim 条目，探测必然失败。修复：排除集收窄为 `exe|com`（与 cross-spawn 一致），`.cmd`/`.bat` 改走 cmd.exe `/d /s /c` 包裹分支。回归进 `host-check`（Windows）：真实 `.cmd` shim 走完整 `probeMcpServer`，断言失败形态是握手/EOF 而非 spawn EINVAL；负样本即修复前行为（EINVAL）。
- **工作流工具与 `/workflow` 命令的 disposer 被丢弃：卸载后残留，重挂载让整个插件挂载失败**（`lib/workflow-admin.js` + `lib/workflow-tools.js`）：`applyWorkflowTools` / `applyWorkflowCommand` 返回的精确 disposer 被调用点丢弃（同插件 command-hook-admin 是保留并接进卸载级联的正确范例）——卸载后 `workflow_admin` 工具与 `/workflow` 命令仍在（闭包指向已 `disposeAll` 的旧 registry），重挂载时 `tools.register` 同名抛错且 `applyWorkflowTools` 无 try/catch，异常穿透 `applyWorkflowAdmin` → **整个插件挂载失败**。修复：两个 disposer 保留并接进本模块的 `ctx.effect` 卸载级联；`applyWorkflowTools` 的 register 包进与命令侧同款的 try/catch（全局层同名时告警降级而不是拖垮挂载）。回归：`verify-workflow-tools` / `verify-workflow-admin` 全绿。
- **受管子代理 toolName 不与运行时/内置工具查重：保存成功、下次 boot 才爆**（`lib/subagent-admin.js`）：toolName 只查保留名与其它受管行，`bash` 这类已挂载工具名或种子名录里的内置名都能落盘——全局工具层同名注册会被宿主拒绝，下次启动才失败（`workflow_admin` 刻意改名避开内置 `workflow` 就是同一约束），面板毫无拦截。修复：校验链加占用门——`toolName ∈ knownTools`（runtime ∪ seed）且不是**本行改名前的旧名**（编辑保名必须放行）即拒绝。回归进 `verify-subagents-host`（22 → 24 checks）：runtime 名与 seed 名各断言拒绝、本行旧名放行。
- **手写 `disabled:` 的受管行被面板保存静默复活**（`lib/subagent-admin.js`）：`serializeEntryLines` 逐键重建行、白名单外全丢，而 `disabled` 不是面板键——手编 patch 给某受管行加的 `disabled: true`（宿主组合层按它跳过挂载）在任意一次编辑保存后消失，行在下次热重载/重启挂载，且禁用态在面板完全不可见。修复：`upsertIntoLines` 在整键替换前从**被替换的行**里把 `disabled` 读出（复用 patch-utils 的 `entryDisabled`，插入子行与遗留顶层行两种形状都认），随新行原样写回（显式 `false` 也是操作者写下的信息，同样保留）；从未携带该键的行不凭空多出。回归进 `verify-subagents-host`：disabled true / 显式 false / 从未携带三种形态逐一断言。

- **限速表的上界形同虚设：地址轮换可无界撑大两张 Map**（`lib/webhook-triggers.js`）：`sweep()` 以 `if (map.size <= MAX_TRACKED_CALLERS) return` 提前返回，所以它只在**第 513 个来源**出现时才"上膛"——而此刻表里已经有 513 条，且滚动换址的攻击者**永远不会让任何窗口排空**，于是"回收已排空的桶"这一步永远没有可回收的对象。**实测 5000 个不同来源在 `hits` 与 `fails` 里各留下 5000 条**（`MAX_TRACKED_CALLERS = 512` 实际什么都没界住），而且这长在与 UI 共用的那条事件循环上，`webhookAllowRemote` 打开时由远端流量驱动。修复：上界改为**硬上界**——先按原意回收真正排空的桶（不损害任何活跃来源），若换址让无一排空则从表的**最冷端**逐出直到回到上界。逐出按**最后触达**排序而非插入顺序，因此**持续被触达的调用方**（一个长期集成）不会被一次换址洪水挤掉，闲置键才会——这一点是靠 `prune` 以 delete-then-set 重插实现的（实测：`Map.set` 对已存在的键**保持原位置**，只有 delete+set 才会移到末尾，仅用 set 会变成 FIFO，最老的活跃调用方反而先被逐出）。**取舍如实记录**：逐出会清零该来源的计数，这是硬上界的必然代价，另一侧是无上界内存；每请求预算与无地址共享刹车不受影响。回归 2 项进 `verify-webhook-hardening`（5000 次轮换后两张表都 ≤600，且继续轮换到 50000 次上界不随之抬升；LRU 性质——被持续触达的键存活、最冷的键被逐出），16 → 18 checks；既有那条"突发 600 个一次性来源"的断言原本编码了旧的无界行为（断言全部保留），已改判为"被上界截住"，这是本修复的直接后果。负样本实测（去掉硬逐出）该用例报 `got 5000`。
- **`installScripts` 缺一档：想放行 registry 构建脚本就无法禁掉任意远程仓库安装**（`lib/plugin-admin.js` + `lib/index.js`）：策略只有 `allow` / `local-only` / `deny` 三态，而三者都覆盖不了实际需求——`allow` 下 `git+https://host/repo.git`、`github:user/repo`、`user/repo`、tarball URL 都可装且可跑构建（从浏览器载荷触发"克隆 + 执行不可信构建"）；`local-only` 与 `deny` 会**连 registry 包的 `prepare` 一起禁**，而原生模块没有它装不起来。新增第四态 **`registry-only`**：registry 包（裸名 / 作用域名 / 带版本区间）本机路径照常装且可跑脚本，**任意远程仓库/协议规格直接拒绝**（不是禁脚本）——`isRegistryInstallSpec` 负责区分"发布在 registry 上"与"远程引用"，拒绝发生在 **pnpm 启动之前**（拒绝之后已经克隆并构建完了），`remove` 不受约束（卸载不取代码）。默认仍是 `allow`（与 `dsh plugin add` 一致），**既有部署行为不变**。回归进 `host-check`：分类器对 5 类 registry / 7 类本地 / 6 类远程规格逐一断言；`registry-only` 挂载下三种远程规格在**没有 pnpm、没有网络**的机器上也确定被策略拒绝（这正是"拒绝先于包管理器"的证明）；四态各自被 `resolvePluginConfig` 接受、默认值仍是 `allow`、拼错值仍挂载期报错。负样本实测（摘掉 `install()` 里的策略调用 / 把分类器强制为全 true）`registry-only: install() refuses git+https://… before pnpm runs` 即变红。
- **`fsAdmin/reveal` 把浏览器字符串原样交给 OS，是唯一没有路径门的 RPC**（`lib/fs-admin.js` + `lib/workspace-path.js`）：此前只检查"非空字符串"就 `spawn('explorer.exe', ['/select,' + path])` / `open` / `xdg-open`。新增 `assertRevealablePath` 门：必须**已存在**的**绝对**路径（相对路径会按**宿主 cwd** 解析，不存在的只会换来一个资源管理器报错框）；**拒绝 UNC**——`\\server\share`（含 `//server/share` 写法）会让本机向调用方指定的主机做**外发 SMB 认证**，是这里唯一会泄露凭据而非仅仅开窗的形状；**拒绝 Win32 命名空间前缀**（`\\?\` / `\\.\`，绕过常规路径解析）；**拒绝控制字符与双引号**（Windows 提窗助手以 `-File` + argv 调 PowerShell，其引号规则比 CreateProcess 粗，双引号可把路径变成脚本参数）。**刻意不做工作区包含性校验**——`assertTrustedWorkspacePath` 管插件要**写**的路径、`assertTrustedCliPaths` 管决定跑哪个可执行文件的路径，那些场景里路径就是权限本身；`reveal` 只是在操作者同样能导航到的位置开只读窗口，加包含性是形式主义且有实际代价：RPC 不带会话上下文，不挂注册表的 CLI 部署里会话在本目录之外时每次 reveal 都会被拒。顺带修：Windows 上 `explorer /select,` 只在**第一个逗号**处切分，文件名带逗号的文件会被截断成前缀，现降级为打开其父目录。回归 15 项进 `host-check`（含"别盘符且无注册表仍放行"，钉住不引入功能回退）；负样本实测（把门摘掉）`reveal rejects empty path` 即变红。
- **会话删除把"读不到"报成"删除成功"**（`lib/session-admin.js`）：`persistence.stat()` **抛错**时（日志锁死 / 无权限 / 头部解码失败）catch 把 header 置空，整个日志删除步骤被跳过，而步骤 2-5（detach、投影缓存、归档集合、缓存清理）照常执行，`deleteSession` 仍返回 `{deleted}`——日志还在盘上、注册表条目已经丢了，一次没发生的删除被报成成功。修复：区分两种事实——**抛错**意味着日志是否存在**未知**，直接拒绝并说明 nothing was removed，且在此之前不做任何部分清理（可重试）；**返回 undefined** 才是"后端没有这个会话"的合法空操作，行为不变。`closeSession` 走同一条路径。回归 2 项进 `host-check`（delete/close 都拒绝，且断言 `detachSession` 一次都没被调用）；负样本实测（把 fail-loud 关掉）`Missing expected rejection` 即变红。
- **webhook 端点用尾段路径绕过"不可枚举"保证**（`lib/webhook-triggers.js`）：handler 只取 `/webhook-triggers/<ruleId>` 的**第一个**路径分量、静默丢弃其余，于是 `/webhook-triggers/<id>/anything` 被当成裸路径正常处理。实测：持**任意**有效 secret 时，`<id>` 存在答 202/503（已越过认证）、不存在答 401——调用方比较这两者即可逐个问出规则是否存在，正是统一 401 明确要关掉的那件事（该保证的注释与既有测试都写着，但测试只探裸路径，所以一直没被发现）。修复：路径必须**恰好一段**，任何多余段（含尾随 `/`、深层路径）在任何规则被读取之前一律 404，因此不携带关于规则集的任何信息。既有测试只覆盖裸路径，新增 1 项覆盖尾段/深层/尾斜杠三种形态 + 裸路径仍正常投递（`verify-webhook-triggers` 35 → 36 checks）；负样本实测（改回"取第一段"）该用例即以 `202 !== 404` 变红。
- **git 读取失败被当成"工作区干净"**（`lib/session-admin.js` + `src/client/panels/todo.js`）：`runGit` 把所有失败（非仓库、无 git、超时）折叠成 `null`，`gitDiff` 再 `?? ''`，`fileStats` 折叠成全零——于是大仓库超时或 git 缺失时，面板显示"0 个文件已改"并让「复制 diff」复制**空字符串**同时弹出「工作区干净」，把与事实相反的结论说得斩钉截铁。修复：新增 `runGitOutcome` 保留 `ok`/`timedOut`/`code`/`stderrTail`（超时由耗时判定，因为超时与 spawn 失败的 `code` 都是 null），`gitDiff` 与 `fileStats` 各自带 `error` 字段（成功路径为 `null`，形状统一，读一个字段即可分支）；超时与非超时给不同措辞，因为二者对用户含义不同；"没有 cwd"仍是合法的空答案。诊断只取 stderr 里能说明原因的那一行（git 失败时常先喷几十行 `--break-rewrites` 之类的用法说明，且尾部缓冲可能已把真正的解释挤掉），取不到就只报退出码，不把无关 flag 念给用户。客户端按 `error` 分支：`gitDiff` 失败弹错误而非「工作区干净」，`fileStats` 失败清空区段而非渲染 `0 个文件`。回归 3 项进 `verify-todo-panel`（失败带 error / 干净树是空 diff 且 error 为 null / 无 cwd 不算错误），28 → 30 checks；负样本实测（关掉失败上报）`gitDiff carries an error too` 即变红。
- **Windows 上 `^` 版本区间被静默破坏成精确锁定，且原注释声称已修**（`lib/plugin-admin.js`）：pnpm 经 cmd.exe（`.cmd` shim）启动，cmd.exe 把 `^` 当转义字符吃掉，`pkg@^1.2.3` 会**静默**落成 `pkg@1.2.3`——用户要区间，profile 却记下精确版本，此后永不升级。原实现靠"双写 `^`"（`^` → `^^`）应对，并注释断言"Doubling the caret survives cmd's unescaping"；**对着真实 pnpm 实测，该断言是错的**：cmd.exe 只按 **4 个一组**放行 caret（实测 1/2/3 个都落成 0 个，4 个才剩 1 个），所以插件实际发出的 `^^1.2.3` 仍然被吃成 `1.2.3`，manifest 实测记录 `7.0.0` 而非 `^7.0.0`。修复：改为**给带 caret 的操作数加引号**（引号内 cmd.exe 不再把 `^` 当转义），实测 manifest 正确记下 `^7.0.0`；无 caret 的参数一律原样透传，不改变任何它无需触碰的参数含义。引号安全的前提是白名单已排除 `"` 与空白，host-check 新增断言把这对搭配钉住（`'pkg"@^1.2.3'`、`'pkg ^& calc'` 仍被拒）。**原单元测试固化了不安全行为**——它断言 `pnpmSpawnArgs(...,'win32')` 返回 `'pkg@^^1.2.3'`，即把坏行为当成正确行为——已改为断言引号形态。新增 `scripts/check-pnpm-caret.mjs`（真实 pnpm 端到端复验，缺 pnpm / 无网 / 非 Windows 时如实 SKIP，不在 `npm test` 内），负样本实测：把转换改回双写，该脚本即以 `pnpm recorded "7.0.0", expected "^7.0.0"` 失败。
- **`jsonSafeValue` 的 `__proto__` 会静默丢键并把脚本写入的内容变成原型**（`lib/workflow-realm-shared.js`）：跨 realm 回宿主的值用 `out[key] = safe` 赋值，而 `__proto__` 在 `Object.prototype` 上是访问器——普通赋值设置的是**原型**而非属性，于是脚本写的键从结果里消失（静默数据丢失），宿主拿到的对象却继承了脚本放进去的东西。`JSON.parse` 会把 `__proto__` 建成**自有属性**（而非设置原型），所以返回解析结果的脚本真能走到这里，实测复现：输入 `{"__proto__":{"isAdmin":true},"keep":1}` 后自有键只剩 `["keep"]`、而结果对象 `.isAdmin === true`（未污染全局 `Object.prototype`，也未跨进 journal/wire，因此定级为中等而非严重）。修复：该键改以 `defineProperty` 存成普通数据——键保留、原型不变、全局不受影响。回归 3 项进 `verify-workflow-engine`（该函数此前**没有任何测试覆盖**）：`__proto__` 键存活且不注入 / null-prototype 源同样处理 / 既有安全契约（BigInt 抛错、环检测、共享非环引用不误判）不被破坏，负样本实测（把守卫改回普通赋值）前两条即变红。
- **`remoteAddressOf` 读取未校验的鸭子类型属性，来源可被伪造**（`lib/webhook-triggers.js`）：原实现只做 `typeof addr === 'string'`，于是任何带 `remoteAddress` 字符串的对象都被当成内核观测到的对端地址——而本机判定是未认证请求通往 steer 活跃会话的**唯一**闸门。实测：访问器属性、原型继承的值、乃至挂在数组上的键都会被读成可信地址；**最尖锐的一种是返回完全合法 `127.0.0.1` 的访问器**，只校验"值合法"永远抓不到它。修复：把判定拆成"先证明这是被观测到的地址，再判断它是不是本机"两步。第一步要求地址是 socket 上**自有且非访问器**的数据属性（`getOwnPropertyDescriptor` 有 `value` 才认），并要求 `socket`/`req` 不是数组、地址是 IPv4/IPv6 字面量（`net.isIP`，排除主机名与带端口文本）、传输层上报的 `remoteFamily` 与字面量一致（二者同出一次内核调用，不一致说明对象是拼出来的）；不认识的 family 拼写不做断言，免得把正常的传输层判成伪造。回归 1 项进 `verify-webhook-hardening`（15 → 16 checks，覆盖合法 socket / IPv4-mapped / 访问器 / 继承 / 数组 / 主机名 / 带端口 / family 矛盾 / 空串 / 非字符串 / 隐藏对端），负样本实测（把来源校验退化成普通属性读取）该用例即变红。
- **webhook / cron 的 `create` 模式动作接受任意绝对 `workspacePath`（含 `C:\`）与任意 `permissionPreset`**（`lib/webhook-triggers.js` + `lib/cron-admin.js`）：`validateRuleEntry` 对 create 动作只检查 `isAbsolute` + 非空，**实测 `workspacePath: 'C:\'`、不存在路径、`C:\Windows\System32` 全部被接受并持久化**。规则会**存下**该路径且每次投递都按它新建会话，而本端点刻意绕过浏览器认证、secret 是唯一防线——一次 secret 泄露即可从网络侧拿到一个 cwd 落在文件系统根、权限为 `danger-full-access`、提示词还由投递方控制的会话，全程不经过 RPC 网关与审计日志。**同一插件早已实现正确对策**（`lib/workspace-path.js` 的 `assertTrustedWorkspacePath`，`workflowAdmin` 保存库与 CLI 后端绝对路径都在用），唯独这条路径豁免。修复：`validateRuleEntry` 接受显式 `trust` 参数（`{ registry }`），create 的 `workspacePath` 走同一道闸门——必须是**已存在的目录**且落在调用会话树或本实例已知工作区内，返回 `realpath` 规范化结果；`cron-admin` 的 `validateTaskEntry` 同样透传（cron 任务同样 durable、同样由调用方提供）。省略 trust 上下文时**拒绝一切显式路径**（安全方向）。回归 1 项进 `verify-webhook-triggers`（根目录 / 不存在路径 / 未知目录全拒，已知工作区及其子目录仍收，35 checks）；两侧既有 fixture 原本用**不存在的路径**充当 `workspacePath`，即测试固化了不安全行为，已一并改为真实且登记在工作区表里的目录。
- **`sessionIsLive` 只查 `sessions` 注册表，判定"非在线"后 `rm -rf` 掉活跃写入者的日志目录**（`lib/session-admin.js`）：dsh 自己判定活跃要**同时**看两个注册表（`agent-loop`：`agents.get(id) === undefined && sessions.get(id) === undefined`），而本插件只看 `sessions`。`resume()` 的顺序是先取写租约（`persistence.open(id,'write')`）→ 再 `sessions.prepare` → 最后 `setupAndPublish` 才插入会话表，**中间存在一个窗口：会话已持有写句柄与目录内的 `session.lock`，但 `sessions.get(id)` 仍是 undefined**。此时删除路径判定"非在线"并递归删除该目录：租约文件随之消失（`lease.ts` 原文写明 "Removing a live session's lock file therefore forfeits exclusion on POSIX"，flock 按 inode 绑定），且租约的 `mkdir` 会把目录**重新建出来**——正是删除守卫注释声称要避免的"flush 时复活"损坏。修复：`sessionIsLive` 遍历 `['agents','sessions']`，任一注册表命中即为活跃。
- **会话删除的正反检查之间存在 TOCTOU，且只校验叶子目录**（`lib/session-admin.js`）：`existsSync` → `assertRemovableSessionDir`（只 `realpath` 叶子）→ `await rm`。中间路径分量（`sessions/<projectKey>`）是 junction 时叶子 realpath 仍可能落在根内、却指向**另一个会话**的目录，于是删 A 实际删掉 B 的日志；且校验与 `rm` 之间隔着 await，分量可被换成链接。修复：新增 `assertNoLinkComponents`，从 sessions 根**逐级 `lstat` 到叶子**，任一分量是符号链接/junction 或（非叶子）不是目录即拒绝；校验与 `rm` 之间**不留 await**，检查到的状态就是删除作用的状态。
- **`deleteSession` / `closeSession` 无互斥，双击删除或删除与关停赛跑会双双通过检查后各自动手**（`lib/session-admin.js`）：两个并发删除都能通过活跃/存在/守卫检查，然后各自 `rm`（其中一条会撞上"持久化字节但目录不在"的 fail-loud），且 `detachSession`、投影缓存删除、归档清理会并发执行两遍。修复：同一把模块内互斥锁（`makeOperationMutex`）串行化两个破坏性操作，活跃判据在 `rm` 前**重新取值**（`stat` 与关停路径上数秒的用量快照都是 await 点）。**刻意不入共享补丁队列**：删除序列内部的 `usageLedger.upsert()` 本身就入该队列，从队列槽位内部再入队会**永久死锁**（已实测——把删除挂上 `enqueue` 后 `repro-delete-session` 直接挂死，本修复的第一版正是这样）。同时重复删除改为**幂等**：第二次看到"目录已不在"是实现目标（记入本进程 `removedLogDirs` 集合），真实的布局漂移（SQLite 后端 / 自定义根）仍 fail-loud——两者此前共用同一条读取，无法区分。回归进 `host-check`：只活在 `agents` 里的会话被拒且日志留存、并发双删双双落定且目录只删一次、随后的重复删除仍报成功、从未落盘的会话仍 fail-loud；负样本实测（把活跃判据改回只查 `sessions`）该用例即变红。
- **`closeSession` 的 dispose 抛错会留下悬空句柄**（`lib/session-admin.js`）：`await handle.dispose()` 失败时其后的 `handleCapture.delete()` 永不执行，捕获表里留下过期句柄，重试会对同一句柄二次 dispose。修复：`dispose()` 包进 `try/finally`，无论成败都摘除捕获项，失败本身照旧上抛。
- **微任务自旋的工作流脚本会永久冻结整个 dsh 宿主，且一切预算全部失效**（`lib/workflow-engine.js` + 新增 `lib/workflow-realm-worker.js` / `lib/workflow-realm-shared.js`）：`while (true) { await 0 }` 在首个 `await` 处挂起后靠微任务自续，微任务队列永不清空、定时器（宏任务）永远排不上——主线程上**没有**任何用户态手段能插进微任务清排，于是 `stop()` 的 10s 落定预算、eval 的硬超时（全是定时器）全部饿死，整个 dsh 进程挂死到 SIGKILL；而 `workflow_admin` 的工具描述当时正向模型承诺相反的保护（"a runaway loop cannot freeze the host"），`eval` 这个"先验证再 create"的防线自身也会被同一形状挂死。修复：**脚本执行整体移入 worker 线程**——vm realm 与 realm 侧 facade（含 `parallel`/`pipeline` 的 realm 内实现，thunk 是 realm 闭包跨不了线程，并发上限由宿主注入逐行对齐宿主侧语义）跑在 worker 里，主线程只留 facade 分发（`invokeFacade`，envelope 与同进程旧桥同构，脚本视角是同一条纯文本桥）；微任务自旋只冻住 worker 自己，主线程的预算照常醒来，`stop()` 预算到点与 eval 超时都 `terminate()` 把卡死 isolate 连脚本一起回收——**"abandoned" 语义随之收窄**：不可抢占的运行被确定性回收落定为 stopped，不再有"仍在执行"的僵尸句柄（amend 对已回收运行的旧拒绝随之撤销，双跑防线改由互斥锁 + 派生活动检查承担，见下条）。realm 源码/安全化助手迁入 `workflow-realm-shared.js` 供两线程共享同一份定义。回归 3 项进 `verify-workflow-engine`（微任务自旋的 eval 超时照常落地 / `run()` 自旋被 `terminate()` 回收且 runner 可复用 / 同步死循环用例改判快速拒绝），38 → 40 checks。
- **amend/resume/stop 无每运行互斥，并发操作双开运行**（`lib/workflow-runs.js`）：两个并发 amend（或 amend 与 stop/resume 赛跑）都能通过"handle 还在 / journal 已落定"检查然后各自 `start` 一份新运行——双跑、子代理花费翻倍。修复：同一 runId 的生命周期操作过一把进程内 `withRunLock`（amend 内部走未加锁的 `stopInner` 防自锁），并新增 `hasDerivedActiveRun` 守卫——同一份 journal 已有派生中的 amend/resume 运行时再开一律拒绝（锁管赛跑，守卫管重放）。回归 3 项进 `verify-workflow-runs`（abandoned 运行被回收后 amend 安全继续 / 派生活动期间的二次 amend 与 resume 被拒 / 并发双 amend 恰好一份落地），27 → 29 checks。
- **工作流步骤缓存可服务陈旧结果，且缓存传递性断代**（`lib/workflow-runs.js` + `lib/workflow-tools.js`）：三处收敛——① 命中缓存的步骤现在也作为本 run 自己的 after 步骤进 journal（此前命中不落盘，链式 amend/resume 只从上一代取缓存，隔代重花已付费步骤、`stepCount` 少计）；② amend/resume 换绑到不同 parent 会话时**缓存整体弃用**并落一条 `cache-skipped`（指纹不绑定会话，跨会话命中会把旧会话语境下算出的 shell/agent 结果当命中；`amendedFrom` 血缘仍保留）；③ `args` 不进键的行为保留（这是"改 args 只重跑受影响步骤"的特性），但工具描述改为明示其边界——某步产出可能依赖 args 时必须把差异写进该步 prompt/opts，否则会拿到旧 args 的缓存值；`cwd` 选项的注释同步改为如实陈述（当前 dsh 不消费 `request.cwd`，进键是防宿主将来支持时的陈旧缓存）。
- **`mcpAdmin/test` / `callTool` 探测跑在掩码后的配置上，凭据型 server 必然失败**（`lib/mcp-admin.js`）：`listMcpEntries()` 把 `env`/`headers` 值掩成 `''`（读投影），而 `test`/`callTool` 直接把这份掩码条目喂给 `probeMcpServer`——任何需要 `Authorization`/API key 的 MCP server（最常见形态）在面板上测试必失败、诊断误导。修复：新增 `findStoredMcpEntryConfig()` 返回未掩码的存储配置供探测使用（探测必须等价于真实挂载），掩码仍只是读投影，跨 RPC 的探测结果不含秘密。
- **MCP HTTP 探测的两个 SSE 读循环无字节上限，恶意/异常 server 可把宿主 OOM**（`lib/mcp-probe.js`）：`httpToolCall`/`httpToolList` 的 `text/event-stream` 分支 `acc += …` 无 cap——server 只要不发带匹配 id 的帧，累积串一直涨到 `AbortSignal` 超时，本地快速端点足以吃掉数 GB（同文件其他所有读路径都有 `MCP_PROBE_MAX_RESPONSE_BYTES`，唯独这两处漏了）。修复：两处循环同上限，超限取消 reader 并按各自形状返回错误。
- **内建 CLI 后端把明文 env 值（API key）回传浏览器，破坏「只写不回显」契约**（`lib/subagent-admin.js` + `src/client/panels/subagents.js`）：`cliList` 的内建 codex/claude-code 分支原样返回存储 `config.env`（通用后端同文件处显式 `maskSecretMap` 并注释 write-only）；浏览器侧值输入框恰好漏写 `value` prop（非受控）才没把密钥渲染出来——纯属侥幸，且 `key: index` 下删除中间行时 DOM 残留文本与底层草稿错位、保存写入与屏幕不符的值。修复成对：主机侧 `cliList` 掩码内建 `env`（投影副本，不动共享常量）、`cliUpsert` 内建分支补 `inheritSecretFields(effective, previous, ['env'])`（掩码不配继承 = 首次保存清空全部凭据——`secret-fields.js` 头注释警告的正是这对坑；appendJournal 仍记掩码版，不把继承来的明文抄进第三个文件）；客户端值输入框改受控（宿主只投影空值，草稿即唯一真相）。
- **用量台账：串行队列上的后写入者用入场镜像覆盖刚落盘的新数据**（`lib/usage-ledger.js`）：`persist()` 入场捕获 `mirror`，队列槽内 `unionUsageEntries(磁盘, mirror)` 让 mirror 按 id 优先——两个并发 persist 的入场镜像同源，先写者（如删前快照的最终用量）落盘后，后写者（后台扫描）仍拿入场快照当 merge base，把刚落盘的新行用旧值盖回去，且已删会话再无来源刷新：「删了会话，用量还在」的核心保证被打穿。修复：队列槽内读**当前**内存镜像（`entries ?? mirror`）——串行队列保证槽内 `entries` 就是最近一次已提交的内存状态，入场快照仅剩预检用途。
- **MCP 面板探测序号守卫是全局单计数器，先后探测两台 server 第一台永远卡「检测中…」**（`src/client/panels/mcp.js`）：单个 `testSeq` 被所有条目共享，"点 A 再点 B"会把 A 的（完全现行有效的）响应整体丢弃——busy 复位也被跳过，该行永久转圈。修复：序号按条目分键。
- **工作流详情卡无竞态守卫，快速切换显示错 run、回答路由到错误运行**（`src/client/panels/workflow.js`）：`openRun` 无序号裁决，点 A 再快点 B 时 A 的慢回复覆盖 B 的详情，而作答按 `state.runDetail.id` 提交——提交给显示中的错误运行。修复：`detailSeq` 按最后点击裁决，慢响应整体丢弃（与 sessions 的 `searchSeq`、web-search 的 `configRequest` 同款守卫）。
- **`config.panels.webSearch: 'off'` 是无效旋钮**（`src/client/impl.js` + `src/client/panels/sessions.js` + `src/client/panels/context.js`）：`webSearch` 在 11 个合法面板 id 里（挂载期 fail-loud 校验、文档承诺"off 不注册，优先级最高"），但它与历史会话共用一条 nav 入口、没有独立 slot——`reconcileSlots` 只遍历 10 个 slot spec，页签也无条件渲染，旋钮静默失效。修复：主 bundle 把三态决策解析器（`yielded`，含 localStorage 强制与自动让位）经 `configure()` 注入面板 chunk，Web 与会话页按它摘除/保留 Web 搜索页签。
- **顺手**：`jsonSafeValue` 的 `toISOString` 鸭子命中现在对**返回值**递归安全化——冒充 Date 的普通对象不能借它把 realm 对象/循环引用种进宿主记录（`lib/workflow-realm-shared.js`）。
- **文档对齐**（`docs/ARCHITECTURE.md`）：webhook §3/§5 的限速描述改为与实现一致（按来源地址分桶、无地址调用方才共享刹车、`webhookAllowRemote` 下无全局刹车；401/429 与封锁每来源每窗口至多一条 + 全局 10 条/窗口预算）；MCP 探测、工作流 realm/生命周期/缓存各节同步上文修复。

### Changed

- **`noImplicitAny` 也折进 `tsconfig.json`，两条严格轨道全部退役**（折叠终局；43 → 40 步 / 7 → 5 道静态闸门）：浏览器半场（`src/client/**`）达到 20/20 后，两个半场都已全量，于是把 `noImplicitAny: true` 写进主配置（与 `strictNullChecks` 并列、仍是独立键而非 `strict: true`——剩下几个严格 flag 仍按文件逐个收），**删除 `tsconfig.strict.json` / `tsconfig.strict-client.json` 与 `verify-strict-track.mjs` 守卫，以及两个 `check:types-strict*` 静态步与 `verify-strict-track` 守卫步**。从此任何文件的隐式 any / 空值误用都在默认 `check:types` 步直接失败，"轨道"这个概念在本仓彻底结束（机制与纪律存档于 CONTRIBUTING 的「strict 化轨道」一节）。ARCHITECTURE / COMPAT 的数字同步（40 步 / 5 道静态闸门 / 34 个 verify-* / 35 个脚本）。折叠前实测：全仓（`lib/**` + `src/client/**`）在 `noImplicitAny` 下 **0 错误**。负样本实测：往 `plugin-admin.js` 注入空值解引用 → 默认 `check:types` 直接报 `TS18047`。行为回归：`npm test` 40 步全绿。
- **client 轨道 15 → 20/20：浏览器半场全量覆盖，两条 strict 轨道至此都走完**（入口清单 + 3 个模块的类型建模 + 两个聚合入口零改动纳入）：`automation.js`（118）+ `plugins.js`（68）+ `usage.js`（54）清零后，`panels/index.js` 与 `src/client/index.js`（聚合入口，闭包全部已清）零改动纳入。**贯穿本轮的手法仍是 `props.call` 接缝建模**：给各 section 的 `props` 打上标准 `call: (method, args: Record<string, any>) => Promise<any>` 签名后，`.then(result)/.then(…, failure)` 回调参数由上下文定型（automation 30 处、plugins 16 处、usage 若干），`{any}` 只出现在 RPC 边界与宿主鸭子类型。新增 typedef 有 mcp 的 `McpSectionState`/`McpPlayground`、plugins 的 10 个、usage 的 `UsageKpi`/`UsageTokenFold`、sessions 的 `WebSessionsSectionProps`、automation 的四个事件形状等。**开关抓到多处"增量构造的对象被推成封闭字面量"**（`entry.action` 分支挂字段 TS2339 ×10、`k.tokens`/`k.activeDays` 循环后追加、`heat[day][hour] += v` 二阶索引）与两处**注释悬错函数**（plugins 的 `checkUpdates` docblock 因中间夹行注释被挂到 `loadAudit`、sessions/todo 各一处）——均按实现改类型或补自有 docblock，未重排原注释。负样本实测：注入空值解引用 → 报 `TS18047`。行为回归：`self-check`、`host-check`、`verify-usage-ledger` 9 检查、`npm test` 43 步全绿。客户端 bundle 已重建。
- **client 轨道 11 → 15/20：四个面板清零**（入口清单 + 类型建模）：`workflow.js`（53）+ `commands-hooks.js`（59）+ `mcp.js`（115）+ `sessions.js`（81），共 308 条。**共同的关键手法是精确化 `props.call`**：`call` 获得 `Promise<any>` 真类型后，所有 `call(...).then(...)/.catch(...)` 的结果/错误回调参数变成上下文 any——这批文件里约 26+ 个 TS7006 直接消失，无需逐个标 `{any}`（模式是"把 RPC 接缝建模一次"而不是"到处撒 any"）。鸭子记录（RPC 回调元素、`run`/`rec`/`command`/`hook`/`spec`/`payload` 等）一律 `Record<string, any>`；被写属性或动态索引的字面量补 `Record<string, boolean>` 视图（`CH_MATCHERLESS`——它被任意事件字符串索引，诚实模型就是"查无则 undefined"）；事件形状内联（`{target:{value:string}}` / `{key:string}` / `{preventDefault:()=>void}` / `KeyboardEvent`）；布尔 `next`、字符串 `runId/name/scope/key/label`。三处**可选参数**是必需的（`[hint]`、两个 `act` 的 `[after]`——ChHooksTab 的 setHookEnabled 处 `act(call(...))` 只传 1 参，不标可选会 TS2554）。`{any}` 仅两处：host 鸭子类型（`chField` 的 `input`）与 RPC 边界（`act` 的 promise/call 结果），未消音任何有真实类型的参数。行为回归：`self-check`（含 MCP editor save 流程、headers editing、reconnect toggle、env 分号往返）、`verify-command-hooks` 27 检查、`verify-workflow-command`、`host-check` 全过。
- **client 轨道 9 → 11/20：`shared.js`（34）+ `subagents.js`（160）**（入口清单 + 类型建模）：它们是 `commands-hooks` / `mcp` / `workflow` / `automation` / `plugins` / `sessions` / `usage` 七个面板的共同依赖，**互相 import，只能一起清**。新增两个 typedef——`SubagentDraft`（表单草稿的 14 个字段，供 `emptyDraft`/`draftFromEntry`/`validateDraft`/`adjustDraftForProvider`/`draftToPayload` 共用）与 `PanelCallProps`（`call: (method, args) => Promise<any>`，精确化 `props.call` 后两文件共 20 余个 `.then(raw)/.catch(error)` 回调由上下文定型免于 TS7006）；不需要 `call` 的组件（SubagentCard/SubagentForm/CliBackendCard/GenericCliCard/EnvPairsEditor）用裸 `Record<string, any>` props，避免把 `call` 写成必填后破坏调用点。其余按既有模式：`{}` 字面量补 Record 视图（`cliConfigFromDraft`/`cliConfigFromGenericDraft` 的 env 写入、drafts 的 backendId 索引）、CLI 草稿四个函数的参数补类型（`cliDraftFromConfig` 接受 `null`——函数体本身就是 `config || {}`）、env 对补 `{key, value}` 形状、picker/checkbox 的 `next` 按接收方分别标 `string[]`/`boolean`、事件回调用最小宿主形状 `{target:{value:string}}`。`tabKeyDown` 的 docblock 是原有 `{KeyboardEvent}`（合并而非新增——新加第二块会遮蔽它）。行为回归：`self-check`（tab 切换/数据渲染/MCP editor/skills/web-search 等全套）、`verify-subagents-host` 22 检查、`host-check` 全过；客户端 bundle 已重建。
- **client 轨道 5 → 9/20：四个面板清零**（入口清单 + 类型建模）：`skills.js`（26）+ `web-search.js`（37）+ `todo.js`（33）+ `workspaces.js`（38），闭包均为 `context.js` + `styles.js`（均已清）。**关键手法是精确化 `props.call`**：一个 `PanelSectionProps` typedef（`call: (method, args) => Promise<any>`）顺带消解各文件里共 14+ 个 `.then(result/err => …)` 的 TS7006（RPC 边界，`Promise<any>` 与 host 侧 `@returns {Promise<any>}` 的建模一致，docblock 注明"boundary, not unmodelled data"）。回调参数全部给真实类型（`copyTextSilently` 的 err 用 `{unknown}`——只传 messageOf 无属性访问；onChange 的 `e` 用最小宿主形状 `{target:{value:string}}`）；**零 `@param {any}` 消音**。web-search 另 8 个 typedef（`ConfigField` / `ProviderConfigView` / `ConfigEditorUi` / `ProviderRow` / `WebSearchSectionState` / `ConfigEditorHandlers` 等）。**开关抓到一处文档不实**：`renderProviderConfig` 既有 docblock 声称 `view` 不含 `revision`，而 `saveProviderConfig` 实际读它并作 `expectedRevision` 传给 saveConfig——与 CONTRIBUTING 记载的 `scopeInfoFor` cwd 案例同类；已把 `revision: number|null` 补进 typedef 并删掉 prose 里从未被读取的 `label`。行为回归：`self-check`（含 skills 花名册/过滤、web-search 配置编辑器、todo 面板）、`verify-skills-admin` 19 检查、`verify-web-search-admin`、`verify-todo-panel`、`oxlint` 全过。
- **client 轨道 4 → 5/20：`impl.js`（66 条）**（入口清单 + 注解）：主 bundle 入口（闭包 = `native-coverage` + `i18n`，均已清）。`sectionState` 的 `patch(partial)`/`mount(reload)`、`showToast(type,text,duration)`（`duration` 声明为可选——既有调用方都只传两个）、`baseName`/`formatDate`/`messageOf`/三个复制/下载辅助、`buildNavIconSvg`、菜单注入全家（`setupMenuInjection`/`sessionTitleFromRow`/`rowForMenu`/`injectItems`/`appendMenuItem`/`norm`/两个 resolve 回调）、`lazyPanel`、`apply(ctx)` 与其内部 `call`/`yielded`/`installOne`/`uninstallOne`/读写策略缓存全部补类型；`SETTINGS_NAV_ICONS` 与 `I18N_EN` 同样加 `Record<string, string>` 视图（按 DOM 文本索引，索引签名正是诚实模型）；`injectDisposers`/`registerDisposers` 两个 `{}` 标注为 `Record<string, (() => void)|undefined>`；新增 `ToastState` typedef 供 activeToast/`quit` 共用，`quit` 参数改为 `ToastState|null` + 守卫（替换闭包在守卫之后触发，`var` 绑定丢失收窄——这是接缝把真实语义现形的一个例子），`clearTimeout(state.timer)` 补非空守卫。行为回归：`self-check`（bundle load / slot 注册 / 侧边菜单两步确认 / en-mode 冒烟等 20+ 项）、`host-check` 全过。
- **`noImplicitAny` 浏览器半场轨道开建：`check:types-strict-client`（4/20）**（新增 `tsconfig.strict-client.json` + 静态闸门步 + 守卫泛化；42 → 43 步、6 → 7 道静态闸门）：主机半场 39/39 走完后，`noImplicitAny` 想真正成为全仓默认还差 `src/client/**`（主配置同时管着两半）。新轨道与主机轨道**同一机制**（只增不减清单、extends 主配置、失败落在常驻静态步），**共用同一个守卫**——`verify-strict-track.mjs` 泛化为同时重算两条覆盖数与地板值（各自用自己的 import 图，lib 图继续排除构建产物 `client.js`/`client.panels.js`）。**零依赖接缝**：新增 `types/react.d.ts` 声明两个外部模块（`react`、`@deepseek-ai/dsh-client-ui-primitives`），使 `import React from 'react'` 可解析（`panels/context.js` 的 TS7016 清零）；**签名刻意保持松**——真实泛型 hook 会把 `useState(null)` 的状态字面量钉死，实测点亮四个面板约 90 条错误（主配置必须全绿），而严格轨道检查的是面板自己的代码，不是 React 的类型参数。首批纳入 4 个叶子（`styles.js` 0 错 / `context.js` 1 / `i18n.js` 11 / `native-coverage.js` 4）：`I18N_EN` 加 `Record<string, string>` 视图（dshT 对任意输入的键查找本就是索引语义）、`localeActiveId` cast 初值、两个检测表用 Record 视图、`detect` 的 `ctx` 与 `readActiveLocaleId` 的 `locale` 标注。行为回归：`verify-i18n`（881 调用点）、`build:client --check`、`npm test` 43 步全绿。
- **any 轨道 37 → 39/39：主机半场全量覆盖**（`tsconfig.strict.json` 扩清单 + 两个模块的类型建模）：`subagent-admin`（**168 条**，全仓最大的文件）与 `index.js`（33 条，整插件入口）清零后纳入。`subagent-admin` 补了四个 typedef（`CliBackend` / `ParsedManagedEntry` / `ProbeOutcome` / `SubagentEntryEnv`）与 12 处边界 `{any}`（subprocess 服务、live Session、collector 等宿主鸭子类型，以及"裸参或 `{id}` 包装"的 RPC 绑定形态），其余为既有 docblock 的 `@param` 补 `{type}`；**diff 里唯一一行可执行改动是为 cast 补括号**（`.filter(name => name !== undefined && missing.includes(name))` 原本就存在，行为零变化）。`index.js` 把 `apply()` 的 `ctx` 收成 `DshContext`、`config` 收成 `{Record<string, any>}`，配置校验器六个箭头函数、`assertPersistenceShape`、`installAgentHandleCapture` 的 `wrap()`（rest 参数 + `originals` 数组形状）、`Config.validate`、两个 session 事件观察器全部补类型；**`oneOf` 补 `typeof value !== 'string'` 前置守卫**（`unknown` 边界下 `Array.includes` 不再接受任意值，与"必须是其中之一"的语义一致）；**`ctx.baseUrl` 缺失改为挂载期 fail-loud**（对齐 `assertPersistenceShape` 的风格，真实调用方都传 `file:` URL，行为不变）；`ctx.typert.register` 用 cast 声明"该服务必需"（运行时行为不变）。**轨道至此覆盖全部 39 个宿主文件**；下一段是浏览器半场（`src/client/**` 全量实测 **962 条 / 17 个文件**，最大 `panels/subagents.js` 160 条）——那需要另一条只增不减轨道，在它清完之前 `noImplicitAny` 不能折进 `tsconfig.json`（主配置同时管着两半）。负样本实测：往新纳入的 `index.js` 注入空值解引用 → 折叠了 `strictNullChecks` 的主 `check:types` 直接报 `TS18047`。行为回归：`verify-subagents-host` 22 检查、`host-check` 全过、`npm test` 42 步全绿。
- **any 轨道 36 → 37/39：`session-admin`（52 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：grep/fold 一族（`enforceCacheCap` / `readEventsOf` / `parseGitStatusZ` / `parseGitBranch` / `normalizeNumstatPath` / `parseGitNumstat` / `gitFileStats` / `countUntrackedLines`）与八个 RPC 方法（`archive` / `unarchive` / `deleteSession` / `closeSession` / `fileStats` / `computeFileStats` / `gitDiff` / `exportSession` / `healthReport` / `searchSessions`）全部补 `@param`；RPC 边界参数用 `{unknown}`（入口都有 `typeof` 守卫，收窄后再往下传），内部函数用 `{string}`；`gitFileStats` 裸 `{Array}` 泛型补齐，`fileStats` 的 `@returns` 行字段同步为可选（numstat 之外的行的 `added`/`removed` 运行时确实可能缺省，早先声明成必填是不准确的）。**过程中主配置的 `check:types`（strictNullChecks 已折叠）抓到 `mcp-probe.js` 一处 `let quote = null` 的 JSDoc 陷阱**——null 轨道那轮只在该文件开了 `strictNullChecks`，但这个函数那会儿没有该 flag 的报错路径，直到本轮全量闸门才现形；用标准 cast 初值修掉。行为回归：`host-check`（closeSession 句柄捕获、usage-ledger 保留与清扫、活跃事件观察器）全过、`npm test` 42 步全绿。
- **any 轨道 35 → 36/39：`web-search-admin`（13 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`setActive` / `install` / `uninstall` / `config` / `saveConfig` 五个 RPC 方法的 `@param` 补 `{unknown}`（入口都有运行时类型守卫，边界值本就是未知的——与 `cron-admin` 的 `id`、`command-hook-admin` 的 `raw` 同一模式）；两处 `@returns {Array}` 泛型补 `{Array<object>}`；`saveConfig` 的 `merged` 标注为 `Record<string, any>`；`isRecord` 补 `@param {unknown}` **并升级为类型谓词**（`@returns {value is Record<string, any>}`）——`input[field.key]` 的三处索引由此获得窄化后的类型；`parseWebRow` 补 `@param {string[]}`。行为回归：`host-check`、`verify-workflow-admin` 全过。
- **any 轨道 34 → 35/39：`mcp-admin`（16 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`isMcpBlock` / `mcpEntryViews` / `mcpInsertBlockLines` / `blockIdentity` / `configFromBlock` / `mcpEntryLines` 补参数类型（`entryLines` 的 `.map(line => …)` 与 `.find(l => …)` 等回调由 `{string[]}` 上下文闭合）；`upsert` / `remove` / `test` / `callTool` 四个 RPC 方法补 `@param`。**注意**：null 轨道的注解（`blockIdentity` 的 `id`/`serverName`、`configFromBlock` 的 `config` Record 视图）在本轮直接复用——这正说明两条轨道补的是同一份注解的不同侧面。行为回归：`host-check`（mcpAdmin 列表/upsert/remove 往返 + 并发 upsert 串行化）全过。
- **any 轨道 33 → 34/39：`plugin-admin`（49 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：mcp-probe 清完后它成为叶子。绝大多数是既有 docblock 的 `@param` 缺 `{type}`（`compareSemver` / `mapConcurrent` / `requireOf` / `readManifest` / `declaresBundle` / `localSpecPath` / `resolveNpmRegistry` / `resolveLatestSpec` / `fetchLatestVersion` / `checkPluginUpdate` / `writeManifest` / `updateManifest` / `reconcileBundles` / `runPnpm` / `assertPnpmOperand` 及 `install` / `remove` / `setEnabled` / `checkUpdates` 四个 RPC 方法）；`preOf`（semver 预发布解析）补齐 `{RegExpExecArray}` + `{string}`；`scrubbedPnpmEnv` 的 `out` 标注为 `Record<string, string>`；`listLayers` 的 `bundles` 加 `string[]` 视图；`runPnpm` 的 `child.pid` 加非空守卫（`ChildProcess.pid` 本身是 `number|undefined`）；`assessInstalledCompat` 的 `@returns` 此前把行字段写成无类型的字面量（`TS7008`），按实际形状补齐（`version: string|null`）。行为回归：`host-check`（pluginAdmin.checkUpdates registry stub + skip rules + registry resolution、mcpAdmin 往返、审计日志）全过。
- **any 轨道 32 → 33/39：`mcp-probe`（80 条，枢纽）**（`tsconfig.strict.json` 扩清单 + 类型建模）：它是 `plugin-admin` / `mcp-admin` / `web-search-admin` / `session-admin` / `subagent-admin` / `index` 的共同依赖，清掉它解锁整个后半段。绝大多数是既有 docblock 的 `@param` 缺 `{type}`（kill/child 事件回调、四个 probe 函数的 `cfg`/`callRequest`/`outcome`/`line`、`scaryEnv` 的 `extra`）；另有几个真实形状问题——`jsonSafe` 的 `out` 从 `{}` 改为 `Record<string, any>`（循环里的写入不再 TS7053）、`normalizeMcpToolResult` 的 `out` 补可选 `structured`/`structuredTruncated` 视图、`scrubbedProbeEnv` 的 `env` 标注为 `Record<string, string>`（`env.HTTP_PROXY` 等六个代理变量的读取由此闭合）、`probeInlineWarning` 挂载用的 `outcome` 标注为 `Record<string, any>`、`send` 的 `params` 用 docblock 声明为可选（`send('tools/list')` 单参调用）、stdio/http 两条 SSE 分支的 `response.body` 补非空守卫。裸 `{Array}` 泛型改为 `any[]`。行为回归：`host-check`（mcpAdmin 列表/upsert/remove 往返 + 探针环境代理叠加触发器）、`verify-workflow-runs`/`webhook-triggers`/`cron-admin` 全过。
- **any 轨道 31 → 32/39：`cron-admin`（16 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`webhook-triggers` 清完后它的闭包只剩自己。`resolve`（cron 字段别名解析）、`record`（历史环写入）、`clearArmed`、`loadTasks`、`upsert`/`remove`/`toggle`/`runNow` 四个 RPC 入口全部补 `@param`；默认串行队列 `(async (fn) => fn())` 的 `fn` 补 `{() => unknown}`；`ctx.inject(['webhookRuntime'], rtCtx)` 的 `rtCtx` 与 `run: async (delivery, signal)` 补类型；`agents.list().map(a => a.id)` 的 `a` 补 `{any}`。行为回归：`verify-cron-admin` 32/32、`verify-cron-panel`（jsdom 挂载自动化页 + 保存每小时频率）、`host-check` 全过。
- **any 轨道 30 → 31/39：`webhook-triggers`（34 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`normalizeRule` 的 `action` 对象用带可选字段的 typedef（不再 `Record<string, any>`——那会破坏返回类型的 `mode` 收窄）；`deepFreeze` 补 `@param {any}`；历史/去重侧车的 `.filter` 回调、`createHistoryRing` 的 `ring`/`push`、`loadRules`/`normalizeRule`/`lastOf`/`prune`/`waitSeconds`/`WebhookHttpError` 构造函数全部补类型；`list()` 的 `presets` 数组补形状、`permissionSvc.names.filter` 回调补 `{string}`；`webhookInvocations` 的 `@returns {Array}` 改 `{Array<object>}`（裸 `Array` 是非法泛型）。行为回归：`verify-webhook-triggers` 36 检查、`verify-webhook-hardening` 18、`host-check` 全过。清掉后 `cron-admin` 闭包只剩自己。
- **any 轨道 29 → 30/39：`workflow-admin`（2 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`applyWorkflowAdmin` 的 `ctx` 改为 `DshContext`、`options` 补属性注解；`workflow-command` 的 `CommandDeps['library']` 按真实接缝对齐（`listSaved`/`getSaved` 的可选参数改为"必传可为 undefined"，行形状用 `Record<string, any>`）——这让 `applyWorkflowCommand(ctx, { registry, library })` 的类型检查闭合。行为回归：`verify-workflow-admin`、`command`、`tools`、`runs` 全过。
- **any 轨道 28 → 29/39：`workflow-library`（34 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`assertValidName`/`listSaved`/`getSaved`/`saveSaved`/`deleteSaved`/`withScope` 补参数类型；`workflowAdmin` 的 11 个 RPC 方法（`getRun`/`startRun`/`stopRun`/`amendRun`/`resumeRun`/`answerRun`/saved 库 5 个）全部补 `runId`/`spec`/`text` 等参数类型；`createWorkflowLibrary`/`createWorkflowAdmin` 的 `deps` 补属性注解；`withScope` 补 `{Record<string, any>}` 返回视图（`listSaved` 的 `a.name.localeCompare` 由此闭合）；`resolveRunParent`/`parentUnavailableError`/`resolveParent` 补类型。行为回归：`verify-workflow-admin`、`verify-workflow-tools` 全过。
- **any 轨道 27 → 28/39：`workflow-tools`（21 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：`render` / `execute` / `presentCall` 三个工具回调参数、`registry.list().sort` 的 `a`/`b`、`describeArgsProblem` 及其内部 `typeOf`/`matches` 回调、`isAgent`/`sessionCwd`/`clampLimit`/`raceWithSignal`/`errorBody`/`runSummary`/`messageOf`/`json` 全部补上参数类型。行为回归：`verify-workflow-tools` 全过。
- **any 轨道 25 → 27/39：`workspace-path`（1 条）+ `fs-admin`（2 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：中段集群闭合后的首批"零头"——`isInsidePath` 的 `fold` 回调补 `{string}`；`bringExplorerWindowToFront` 的 `@param path` 补 `{string}`；`fsService.reveal` 的 docblock 原本挂在 `fsService` 对象上（方法级参数因此没有类型），挪到 `reveal` 方法内部后 `{unknown} path` 才生效。行为回归：`host-check`（含 fsAdmin 的 reveal 门禁）全过。
- **any 轨道 24 → 25/39：`project-hooks`（89 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：它是中段集群最后一个大依赖——清掉后 `workspace-path`/`fs-admin`/`webhook-triggers`/`workflow-library`/`workflow-tools`/`cron-admin`/`workflow-admin` 的闭包全部闭合。新增 `HookOutput` typedef（`parseHookOutput` 的可选字段统一），`output` 字面量按它标注后 12 处 `TS2339` 一次清零；`parseHooksConfig` 的 `groupsByEvent` 改 `Record<string, any[]>`、`skipped` 补数组形状；`applyProjectHooks` 的 `ctx`/`options.settings`、`askProjectHooks`/`hooksTrustAllows`/`runEvent`/`runSessionStartHooks` 等补 `@param`；`inflightAsks` Map 标注为 `Map<string, Promise<boolean>>`（`settled.then((allowed) =>…)` 的隐式 any 由此消失）；四个事件回调（`agent/pre-step` 的水瀑布、`tools/pre-execute`、`tools/post-execute`、`agent/turn-stopping`）的解构参数与 `next` 都补了类型；`projectAdmin/list` 的 `cwdArg` 也补上 `{any}`。**顺带修一个真实边界**：`hooksFingerprint(activePath.split(sep).pop(), raw)` 的 `.pop()` 在空路径下返回 `undefined`，补 `?? ''`——路径非空时行为不变。行为回归：`verify-project-hooks` 29 检查、`verify-project-commands` 11、`host-check` 全过。
- **any 轨道 23 → 24/39：`workflow-runs`（46 条，叶子）**（`tsconfig.strict.json` 扩清单 + 类型建模）：清掉后 `workflow-admin` 闭包只剩自己。绝大多数是 `runId`/`record`/`opts` 的 `@param` 补 `{type}`。**修了一个真正的类型标注 bug**：`RunHandle` 的 `@typedef` docblock 插在 `createRunRegistry` 的函数注释与函数之间，把 `deps` 的 `@param` 挤掉（连续两个 JSDoc 块时后者优先，函数因此拿到 `@typedef` 块、`deps` 变隐式 any）——把 typedef 移到 `STEPS_SUFFIX` 之后，`deps` 恢复 `@param {object}` 标注。`summarize` 补返回 typedef（含可选的 `script`/`log`，`get` 才可以在摘要后补活跃态字段）；`formatCompletion` 的 `record.steps || []` 加 `any[]` 视图，避免 `s` 隐式 any；`record` 字面量补 `pendingQuestion` 字段（cast 初值，回答通道的两处读写不再 TS2339）。**amend/resume 的 `opts.parent` 从"必填"改为可选**，并在 `amendInner`/`resumeInner` 各加一句 fail-loud 守卫（`workflow amend/resume requires a parent Agent`）——行为不变（原来也靠 `start` 的通用检查兜底），但报错点前移到操作名上，且默认值 `{}` 与类型不再冲突。行为回归：`verify-workflow-runs` 24 项、`verify-workflow-engine`/`command`/`tools` 全过。
- **any 轨道 22 → 23/39：`project-agents`（26 条）**（`tsconfig.strict.json` 扩清单 + 类型建模）：它依赖已清的 `command-hook-admin`，所以本轮只付自己的 26 条。`parseCommandFrontmatter` 的 `data` 从 `{}` 改为 `Record<string, string>`（`TS7053` 消失）；`scanCommandsDir` 的 `entries`/`errors` 各补了数组形状；`mountForAgent` / `rescanProject` / `ensureWatcher` / `warn` / `info` 补 `@param`；`child` 插件纤维的 `inner` 回调参数补了 `@type`；两个事件回调（`agent/session-start` 与 `agent/created` 共用 `onAgentStart`、`agent/disposed` 内联）的解构 `agent` 都补了形状。**顺带把 `makeHandler` 的参数类型从完整的 `CommandEntry` 收窄成它真正只用到的 `{ name, prompt }`**——`project-agents` 的扫描条目本来就没有 `inputHint`/`images`/`enabled`，收窄后两种来源共用同一签名而不必放宽命令条目的 typedef。行为回归：`verify-project-commands` 11 检查、`host-check` 全过。
- **any 轨道 21 → 22/39：`command-hook-admin`（83 条，叶子）**（`tsconfig.strict.json` 扩清单 + 类型建模）：它是 `project-agents` / `project-hooks` / `workspace-path` / `fs-admin` / `webhook-triggers` / 六个 workflow 系 / `session-admin` / `subagent-admin` 的共同依赖，清掉它就解锁整个中段。绝大多数是既有 docblock 的 `@param` **缺 `{type}`**（`noImplicitAny` 下仍算隐式 any），补上类型即可；另补三个 typedef——`CommandEntry`（含可选 `fileError`，把 `readCommandFile` 的两种返回收成同一个形状）、`HookEntry`（`event/matcher/command/timeoutSec/enabled`，`assignStableHookIds` 按它签名后 `readActiveHooks`/`readDisabledHooks` 的返回类型才闭合）、`BlockSpan`（patch 块）。`readCommandFile` 的错误返回补上 `inputHint: null` / `images: false` 两个缺省字段，`rebuildActiveHooks` 的 `byEvent` Map 加了 `HookEntry[]` 视图（顺带 `.get(...)?.push` 显式化"键已存在"的守卫）。`makeHandler` 的返回箭头补了 `@type`（`req` 解构出 `agent/rawInput/attachments`）。`applyCommandHookAdmin` 的 `ctx`/`options` 第一次有了形状（`settings` 可空、`runPnpm` 按 `ensureProfileDependency` 的真实签名 `(dir, args) => Promise<string>`、`reconcileBundles` 可空回调）。行为回归：`verify-command-hooks` 27 检查、`host-check`（含 commandHookAdmin 统一描述符 11 次调用）全过。`npm test` 42 步全绿。
- **`strictNullChecks` 折进 `tsconfig.json`，`strict-null` 轨道退役**（清 `src/client` 32 条 + 删轨道文件；42 步 / 6 道静态闸门）：先清掉浏览器侧最后 6 个文件——`impl.js`（18，toast 状态/`disarmTimer`/`panelsLoad`/`panelsModule`/`refreshSessions`/`ask` 的 `let = null`，`clearTimeout` 加非空守卫）、`i18n.js`（6，`I18N_ZH`/`boundTranslate`/`localeSetLocale`/`dispose` 的 `let = null`）、四个 panel（8：`JSON.parse(localStorage.getItem())` 的可空实参、`nodes[to]` 可能 undefined、`globalScope`/`startMs` 的 `let = null`）。然后把 `strictNullChecks: true` 写进 `tsconfig.json`（保持独立键而非 `strict: true`，因为 `noImplicitAny` 仍在 `tsconfig.strict.json` 里渐进），删除 `tsconfig.strict-null.json` 与 `npm run check:types-strict-null`，`verify-strict-track.mjs` 收敛为只守 `noImplicitAny` 一条轨道；ARCHITECTURE/CONTRIBUTING 同步改写（43 → 42 步、7 → 6 道静态闸门，`strict-null` 一节改为"已折回"的终态叙事）。负样本实测：注入空值解引用 → 报 `TS18047`（拦得住）。行为回归：`check:types` 对全仓（lib + src/client）在 `strictNullChecks` 下 0 错误，`verify-workflow-runs` 24 项、`host-check` 等全部通过，`npm test` 42 步全绿。现在这个开关对全仓是常开的默认约束，不再是"轨道"。
- **strict-null 轨道 35 → 39/39：lib 层全量覆盖，成为第一条清完的轨道**（`tsconfig.strict-null.json` 扩清单 + 3 个模块的注解）：清掉 `workflow-runs`（17）、`subagent-admin`（12），随后 `workflow-admin`（依赖 workflow-runs）与 `index.js`（整插件入口，闭包 38）**零改动**纳入，一次冲到 39/39。**`workflow-runs` 里踩到一个真实的顺序坑**：`settle(runId)` 一进来就 `active.get(runId)`，所以「把 done promise 提前建好再放进 handle」的重构会让 `active.set` 晚于 settle 的同步头部、done 立即 resolve 而脚本从没跑过——`verify-workflow-runs` 24 项当场变红。恢复原顺序（先注册 handle、后赋 done），并用 `RunHandle` typedef（`done: Promise<any>|null`）让 TS 接受 `done: null` 初值 + 后续赋值；`handle.done.then(...)` 的三处读取改用 `?? Promise.resolve()` 兜底（语义不变，因为赋值先于使用）。**这轮的教训**：类型清理时若发现"重构更顺"，必须同时跑行为套件，24 项红灯就是这种重构引入回归的代价。`subagent-admin` 是各类既有模式的一次集中：两处 `locateManagedBlock`/`locateCliBlock` 的 `@returns` 把可空结果写成非空、两处 `current` 的 `let = null`、`genericIdBase` 的 `.pop()` 可能 undefined、以及 `createCliCommandProvider` 里 `handle` 的经典 Promise 执行器陷阱（cast 初值后 `.done`/`.terminate` 才可调）。负样本实测：往新覆盖的 `subagent-admin.js` 注入空值解引用 → 报 `TS18047`。行为回归：`verify-workflow-runs` 24 项、`verify-workflow-admin`、`verify-workflow-engine`、`verify-workflow-command`、`verify-workflow-tools` 全过。两条轨道现为 **any 21/39、null 39/39**——下一步可把 `strictNullChecks` 折进主配置（需先清 `src/client` 的文件）。
- **strict-null 轨道 29 → 35/39**（`tsconfig.strict-null.json` 扩清单 + 5 个模块的注解）：先清枢纽 `mcp-probe`（14 条）——它是 `plugin-admin` / `web-search-admin` / `mcp-admin` 的共同依赖，清掉后 `plugin-admin` **零改动**即纳入。随后 `web-search-admin`（1，docblock 把可空返回写成非空，诚实改为 `| null`）、`cron-admin`（3，debounce 定时器 + `nextRun` 的 `let = null`）、`mcp-admin`（5，`blockIdentity` 的 `id`/`serverName`、`configFromBlock` 的 `{}` 改为 `Record<string, any>` 视图 + `collection` 注解）、`session-admin`（5，`statError` 与 `derived` 的 `let = null`——后者补了联合 typedef，让归零后的 `revision`/`at` 写入可检查）。**`mcp-probe` 那 3 处 `TS2783` 是这轮最有价值的发现**：`{ ok: probe.ok, transport: 'stdio', ms: ms(), ...probe }` 里 `...probe` 展开在后，而 probe 自身带 `ok`/`transport`/`ms`，三个显式字段全被覆盖——与 `webhook-triggers` 那轮同类，但这里的 `ms: ms()` 是**在调用点实时算的**，确实被丢掉了。修法是展开在前、显式归一字段在后，让意图生效。负样本实测：往新覆盖的 `mcp-admin.js` 注入空值解引用 → 报 `TS18047`。行为回归：`verify-cron-admin` 32/32、`host-check`（覆盖 session-admin / mcp-admin / plugin-admin 的探针）全过。
- **strict-null 轨道 24 → 29/39**（`tsconfig.strict-null.json` 扩清单 + 2 个模块的注解，共 12 处）：这一轮的关键是 `lib/workspace-path.js`——它只有 **1 条**错误，却是 `fs-admin` / `workflow-library` / `workflow-tools` 三个入口的共同依赖，修掉它**一次解锁 4 个入口**（这正是按闭包代价排序的价值）。另清 `webhook-triggers.js`（11 条）。**它抓到 3 处真实缺陷**：`saveRule` / `deleteRule` / `runtimeInstall` 的返回值写成 `{ ok: true, …, ...await list() }`，而 `list()` 自己就返回 `ok`，**展开在后把前面显式写的 `ok: true` 覆盖掉**（`TS2783` 点名）——本次实际结果是同一个值所以没出错，但这是"写了但没生效"的同类模式（比对 `mcp-probe` 那次，那里真的把调用点算出的 `ms` 丢掉了）。修法是把展开提到前面、显式键放最后，让**意图**成为最终生效的那个；另外给 `runtimeInstall` 补上 `options.enqueue` 的 fail-loud 守卫（`runPnpm` 早已守卫，`enqueue` 漏了——两者都是可选注入，缺它时原本会在调用深处抛 "not a function" 而不是指名缺什么）。负样本实测：往新覆盖的 `webhook-triggers.js` 注入空值解引用 → 报 `TS18047`。行为回归：`verify-webhook-triggers` 36 检查、`verify-webhook-hardening` 18、`host-check` 全过。
- **strict-null 轨道 21 → 24/39（已超过 any 轨道的 21/39）**（`tsconfig.strict-null.json` 扩清单 + 3 个模块的注解，共 16 处）：按闭包代价排序取最便宜的一组——`command-hook-admin`（6）+ `project-agents`（2）+ `project-hooks`（8）。**这一轮最值的一处是把 7 条错误归成一个类型**：`project-hooks` 的折叠结果散落在多个对象字面量里各自推断（`additionalContext: []` 推成 `never[]`、`reason` 只在有值时出现），于是 7 处 `merged.reason` 读取全部报 `TS2339`；补一个 `MergedDecision` typedef（`reason?` / `stopReason?` 显式可选）后 7 条**一次全清**——这正是"补类型而不是逐点 cast"的收益。其余为既有模式：两处 `let x = null`（`timeoutSec` / `oldPath`）与两处 debounce 定时器（`command-hook-admin` 的闭包变量、`project-agents` 的 `state.timer`——后者注释里已写明"必须经对象改，闭包变量会冻住旧值"，属设计约束不是缺陷，故改为给该字段声明类型而非改结构）。负样本实测：往新覆盖的 `project-hooks.js` 注入空值解引用 → 报 `TS18047`。行为回归：`verify-project-hooks` 29 检查、`verify-command-hooks` 27、`verify-project-commands` 11 全过。
- **strict-null 轨道一步扩到 21/39（与 any 轨道同批），并实测出一个 JSDoc 类型陷阱**（`tsconfig.strict-null.json` 扩清单 + 6 个模块的注解）：这一轮之所以能一次扩这么多，是因为**先量后做**发现那批"any 轨道已清"的文件空值代价实测为 **0 或个位数**——14 个文件**零改动**即可纳入（含 `skills-admin` / `workspace-admin` / `session-export` / `peer-compat` 等），另有 2 个文件只因**传递 import 闭包**带进 `audit-log` / `rpc-schema` 的 3 条（闭包规则在两条轨道上一致）。实际改动 6 处：`audit-log` 把 `audit.record` 在守卫后**绑定为非可选局部量**（闭包内 narrowing 追不进去，否则两处调用点都要 cast）；`rpc-schema` 的 `Object.values` 补 `Record` 视图；`overlay-admin` 的 `SEARCH_OPEN_AT_ENABLED.includes(openAt)` 改为**先 `!== undefined` 再判成员**（`entryOpenAt` 返回 `string|undefined`，不是把列表元素类型放宽）；`usage-ledger` 的 `usageRowOf` 参数按它自己的 docblock 改成 `unknown` 并在体内命名 `Record` 视图（它本来就是边界校验器）；`workflow-realm-worker` 给 `parentPort` 加**一次 fail-loud 守卫**并把端口绑成非空局部量（闭包内 narrowing 失效，4 处引用随之收窄）；`workflow-engine` 的 eval 分支三处（`parent: null` 在 dry run 下无父代理、`timer` 的 `let = null`、`compiled.code` 的 `string|null`）。**另实测并记录一个 JSDoc 陷阱**：`let x = null` 在 `strictNullChecks` 下类型是字面量 `null`，于是 Promise 执行器里的赋值报错、之后每次读取都收窄成 `never`（报 `Type 'never' has no call signatures`）——**加 `@type {((r)=>void)|null}` 注解也无效**（实测带注解与不带注解都失败），必须把初始化写成 `/** @type {any} */ (null)` 才能钉住类型；用 `const` 别名转发同样失败。负样本实测：往新覆盖的 `usage-ledger.js` 注入空值解引用 → 报 `TS18047`。行为回归：12 个受影响的 verify-* 套件全过。两条轨道现均覆盖 **21/39**。
- **搭起第二条严格轨道 `strict-null`（`strictNullChecks`），并实测出一个会误导人的 flag 交互**（新增 `tsconfig.strict-null.json` + `npm run check:types-strict-null` + 扩充 `verify-strict-track.mjs` 守两条轨道；41 → 43 步 / 6 → 7 道静态闸门）：轨道从 `lib/patch-utils.js` 起步（覆盖 1/39），机制与 any 轨道相同（只增不减清单 + 覆盖率闸门）。**关键发现：两条轨道必须彼此独立、各自 extends `tsconfig.json`，不能叠加**——`noImplicitAny` 会**屏蔽** `strictNullChecks` 的发现。最小复现：`let q = null; q = '"'` 在 `strictNullChecks` 单独开启时报错（`q` 被钉成字面量类型 `null`），**再打开 `noImplicitAny` 后不再报错**（该 flag 让声明推成更宽的联合类型）。在 `patch-utils.js` 上实测 3 条 → 0 条。**因此一个文件加入 any 轨道并不代表它的空值处理被检查过**，反之亦然；CONTRIBUTING 里那个"139 条"是只开 `strictNullChecks`、不叠加时的数字，对已在 any 轨道上的文件并不适用。`verify-strict-track.mjs` 新增断言专门防这个退化（null 轨道不得开 `noImplicitAny`、any 轨道不得开 `strictNullChecks`、两者都必须直接 extends 主配置）。**同时更正我上一轮的一个错误结论**：我先前说"`patch-utils.js` 6 → 0 靠 5 处注解"——那 6 条读数是**叠加了两个 flag**时得来的，属误测；正确情形是该文件在 `strictNullChecks` 单独开启下需要 **3 处**注解（三个 `let quote = null`），另两处（锁句柄、`keyIndent`）经逐一实测确认是**冗余的**（TS 能从赋值推出来，删掉不报错）。负样本实测两类都拦得住：回退那 3 处注解报 `TS2322`、注入真正的空值解引用报 `TS18047`。
- **实测 `strictNullChecks` 可行性，并先清掉其机械部分**（`lib/patch-utils.js` + CONTRIBUTING 的评估一节）：全量开该开关是 **139 条**（对照 `noImplicitAny` 约 1900 条），影响 26/50 个文件且分布平坦（最大 `impl.js` 18 条，无长尾）——**建议优先于继续刷 `noImplicitAny` 覆盖率**。按成因实测分类：44 条是 `let x = null` 后赋值、20 条是空数组字面量推成 `never[]`（都属纯机械，补 `@type` 即可），25 条是"possibly null"解引用但**多数运行时已有守卫、只是类型证不出**，其余 42 条待逐个看。**本轮先做 `patch-utils.js` 作为样板**：它原本 6 条，加 5 处注解（三个 `let quote = null` → `@type {'"'|"'"|null}`、锁句柄 `number|null`、`keyIndent` `string|null`）后**归零**，逻辑未动，`verify-file-lock` / `verify-store-version` 与全量 `npm test` 均无回归。**该开关确实抓到了 `noImplicitAny` 看不见的真缺陷**：`mcp-probe.js:348/351` 的 `{ ok: probe.ok, transport: 'stdio', ms: ms(), ...probe }` 里 `...probe` 展开在后，而 probe 自身返回 `ok`/`transport`/`ms`，于是前面三个显式字段全被覆盖（调用点算出的 `ms` 被丢弃、硬编码 `transport` 失效）——`TS2783` 把这类"写了但没生效"直接点名。评估与推进建议（不要一次性打开，照 `noImplicitAny` 的只增不减清单机制另起一条 `strict-null` 轨道）记入 CONTRIBUTING。
- **strict 轨道再扩：`noImplicitAny` 覆盖 20 → 21 个宿主文件，本轮收在 `workflow-engine.js`**（`tsconfig.strict.json` + 该模块的类型化）：清掉 48 处隐式 any，**依然没有一处 `@param {any}`**。这是这条轨道上第一个"需要设计类型"而非"补注解"的模块，补的都是跨边界契约：`RunnerDeps` / `Runner` / `StepEvent` / `LogEvent` / `Semaphore` 五个 typedef 把 runner 的输入输出、journal 事件、信号量形状一次说清；`SubagentStartRequest` 的两条**只写在注释里的事实**（`provider` 走 `start(name, …)` 第一参而不是请求字段；`cwd` 是语义占位、今天的 provider 从 parent 会话取工作区）随之进了类型；`runThunks` 的泛型与 `finish(settle, value)` 的结算签名也补上了。**这一轮的类型化又抓出两处真实不一致**：① `createSemaphore` 的 `acquire()` 用 `waiters.push(resolve)` 直接存 resolve，而 `waiters` 声明为 `() => void`——类型对不上，改为 `() => resolve()`；② `normalizeAgentArgs` 的单对象分支把 `first` 解构成 `{ prompt, ...opts }` 后展开 `second`，在类型上 `second` 可能是非对象，改为显式视图 + 对象判断。负样本实测：往该模块注入一个隐式 any 参数，`check:types-strict` 即以 `TS7006` 报错。行为回归：`verify-workflow-engine` 与 `verify-workflow-runs` 全过。覆盖数与 ARCHITECTURE / CONTRIBUTING 同步（21/39）。
- **strict 轨道再扩：`noImplicitAny` 覆盖 18 → 20 个宿主文件**（`tsconfig.strict.json` + 2 个模块的类型化）：新增纳入 `workflow-command.js`（清 22 处）与 `workspace-admin.js`（清 24 处），**依然没有一处 `@param {any}`**。这一轮补的都是真正缺失的类型模型而非注解：`workflow-command.js` 补 `SavedRow` / `RunRow` / `CommandAgent` / `Invocation` / `CommandDeps` 五个 typedef，并把 `isAgent` 从"返回 boolean"改成**类型谓词**（`@returns {agent is CommandAgent}`），于是 `agent.steer` / `agent.session` 在调用点自然收窄而不必逐个 cast；`workspace-admin.js` 的类型化暴露出此前**只写在注释里、没有类型承载**的接口（`create`/`rename`/`insertBefore`/`attachSession` 等方法的 `@param` 全无类型），逐一补上后 `requireWorkspace` 的边界校验参数类型也顺势改为 `unknown`（它本来就是运行时校验器，不该要求调用方先断言）。`STATUS_TEXT` 这类 `Object.freeze` 字面量表在两处被字符串索引，改为显式命名其 `Record<string, string>` 视图。负样本实测：往新纳入的 `workflow-command.js` 注入一个隐式 any 参数，`check:types-strict` 即以 `TS7006` 报错。覆盖数与 ARCHITECTURE / CONTRIBUTING 同步（20/39）。
- **strict 轨道再扩：`noImplicitAny` 覆盖 13 → 18 个宿主文件**（`tsconfig.strict.json` + 2 个模块的类型化 + 4 个"顺带"入口）：新增纳入 `overlay-admin.js`（清 6 处）与 `skills-admin.js`（清 15 处），并顺势把 4 个**闭包早已清零但从未列为入口**的叶子补进清单（`run-command` / `shell-policy` / `store-version` / `tool-seed`）——它们此前只被别的入口间接覆盖，列成入口后自身也受闸门保护。**依然没有一处 `@param {any}`**：`skills-admin.js` 补 `CoverageRow` 与 `PresetRow` typedef（把 `readPresetRoster` 的 `Record<string, any>[]` 换成真实行形状，并让 `readPresetScope` 的四个参数随之有型）、`overlay-admin.js` 把 `{Array}` 这类缺类型参数的注解补全。**这一轮的类型化又抓出两处真实漂移**：① `scopeInfoFor` 的注释声明 `cwd: string; preset: string`，而实现在无 cwd / 无预设时返回 `null`——类型一写下来就暴露；② 记入 CONTRIBUTING 的一条环境陷阱：**`strictNullChecks` 关着时 `!x.ok` 不能收窄布尔字面量联合类型**（实测 `x.message` 报 TS2339），必须写 `x.ok === false`；且 `catch` 里构造的失败对象需要 `@type` 断言（catch 绑定是 `any`，不注释会推出 `ok: boolean` 从而毁掉判别）。负样本实测：往新纳入的 `skills-admin.js` 注入一个隐式 any 参数，`check:types-strict` 即以 `TS7006` 报错。文档同步：CONTRIBUTING 的覆盖数改为 18/39 并补上述环境陷阱，ARCHITECTURE 同步。
- **strict 轨道再扩：`noImplicitAny` 覆盖从 9 个宿主文件扩到 13 个，并给这条轨道本身加了闸门**（`tsconfig.strict.json` + 4 个模块的类型化 + 新增 `erify-strict-track.mjs`）：新增纳入 `rpc-manifest.js` / `audit-log.js` / `session-export.js` / `peer-compat.js`，清掉 34 处隐式 any，同样**没有一处 `@param {any}`**：`rpc-manifest.js` 补 `ManifestMethod`/`ManifestNamespace` typedef（表是 `Object.freeze` 的字面量，计算出来的 `namespace/method` 键不能直接索引，改为显式命名其字符串视图）、`session-export.js` 补 `ContentBlock` typedef 并给 `renderBlocks`/`exportFilename` 补参（顺带修掉 `Number.isFinite(h.createdAt)` 这类**不窄化 `unknown`** 的写法——运行时是守卫、类型上不是）、`peer-compat.js` 补 `ParsedVersion` 并把"只缓存正结果"的契约写成显式类型 `string|null|undefined`、`audit-log.js` 的递归 redactor 补 `unknown` 返回类型与 `WeakSet<object>`。**新增 `verify-strict-track.mjs` 进 `npm test`（41 → 42 步）**，它从配置与真实 import 图**重算**覆盖率并断言三件事：入口都存在、清单只增不减（地板值随新增上调）、**文档里那句"覆盖 N 个宿主文件中的 M 个"必须等于重算结果**——这条最实用，它把"改了清单忘了改散文"和"改了散文忘了改清单"都变成红灯（本轮它已经当场抓到我自己的两处不一致）。负样本实测：从清单删一个入口，`the list only ever grows` 与 `the docs quote the real coverage number` 两条同时报错。文档同步：CONTRIBUTING 的覆盖数改为 13/39 并记录该闸门，ARCHITECTURE/COMPAT 的步数与脚本数随 42 步更新。
- **strict 轨道扩容：`noImplicitAny` 覆盖从 3 个宿主文件扩到 9 个**（`tsconfig.strict.json` + 6 个模块的类型化）：新增纳入 `health-report.js` / `panel-ids.js` / `rpc-schema.js` / `secret-fields.js` / `workflow-realm-shared.js` / `workflow-realm-worker.js`，清掉 17 处隐式 any。**清的是类型而不是注解**：`health-report.js` 补 `HealthReport`/`ToolHealth`/`ErrorCodeCount` typedef（顺带抓出原文档注释写错的 `errorCodes` 形状——实际是 `{code,count}[]` 而非 `string[]`，这正是开关值得开的地方）、`secret-fields.js`/`panel-ids.js`/`rpc-schema.js`/`workflow-realm-shared.js` 把「用 string 索引一个已收窄为 `object` 的值」改为显式命名其 `Record<string, unknown>` 视图、`workflow-realm-worker.js` 给桥与 `runTimed` 补参类型。**没有一处用 `@param {any}` 糊过去**——那只是把错误挪走、同时废掉开关本身。同时发现并记入 CONTRIBUTING 的一条机制：`include` 列的是入口文件，但 `tsc` 会顺 import 往下走，所以一个文件只有在**它整条传递 import 闭包**都清零后才能纳入（`patch-utils.js` 能当第一个入口，正因为它的闭包只有它自己）——不了解这点会在"清单只加一行"时带进别人的几百条错误。全量开 `noImplicitAny` 目前约 2000 条（~72% 是 `TS7006` 回调参数缺类型），属需要逐文件建模的长线工作，不属缺陷。负样本实测：往已纳入的 `health-report.js` 注入一个隐式 any 参数，`check:types-strict` 即以 `TS7006` 报错（证明清单是真的在保护，不是装饰）。
- **`host-check` 的 pluginAdmin 挂载改用一次性 profile 目录**（`scripts/host-check.mjs`）：`applyXxx` 的 `install()` 从 `ctx.baseUrl` 推导 profile 目录，而这道夹具原本锚在**仓库根**——任何"通过了校验"的 `install()` 都会往仓库的 `package.json` 写入依赖，并在目录里丢下 `pnpm-lock.yaml` / `pnpm-workspace.yaml`。本轮开发中确实发生过一次（一条本地路径规格的真实安装）。夹具现在指向 `.host-check-tmp/` 下的临时目录，使这种污染在结构上不可能发生。
- **pnpm 副产物进 `.gitignore`**：本包走 npm 发布、刻意不提交 pnpm 锁文件，但任何一次从仓库目录发起的 pnpm 调用都会留下这两个文件；它们是 untracked，距离一次 `git add -A` 只差一步，因此显式忽略。

## [1.27.0] - 2026-09-29

### Added

- **`smoke:real-host` 步骤 8：真实 Chromium 里的会话面板渲染计时（O-1 的判决数据）**。结论：**O-1 不建议做**——重建 400 张会话卡片在真实浏览器里的**净开销低于测量噪声**（100 / 400 / 800 会话分别为 −0.40 / −0.30 / −0.10 ms）。探针自带**对照组**（同样的双 rAF 等待但不调 `onChange`），并在语料未真正渲染时**拒绝报告数字**。三个被推翻的假数据全是"量到了漂亮数字但量错了对象"：①jsdom 的 170 ms/按键 → CPU profile 显示自耗时分散在 jsdom 的 DOM/CSS 路径、无我方热点，同一份 400 卡片在裸 React+jsdom 里只要 2.7 ms；②第一版真实浏览器探针报 `median 0.00 ms` → React 18 批处理 setState，`onChange` 立即返回、渲染尚未发生；③第二版报"稳定 33 ms 且 100→800 会话完全一样" → 33 ms 正好是 60 Hz 两帧的节拍，加上无 onChange 的对照后净开销变成 −0.3 ms。另有一次"DOM 从 9 374 崩到 572"看似面板重挂载，实为探针查询 `perf-0` 只匹配 400 行里的 1 行；现固定用"匹配全部"的查询并逐次打印节点数当哨兵。顺带排除：插件 bundle 内**没有 `fetch(` 也没有 `XMLHttpRequest`**，RPC 走 shell 注入的 `ctx.connection.rpc`；用 CDP 对 fetch/XHR/WebSocket/EventSource/sendBeacon 全部埋点后确认 shell 自身用 fetch，但对它打桩并不能截获面板的 RPC。保留的结构性结论：`SESSION_RENDER_CAP = 400` 是**截断而非虚拟化**（产品取舍，非性能问题）；`sectionState` 的 `patch` 每次渲染都是新函数且作为 prop 传给每张卡片——**将来若要加 `React.memo` 必须先用 `useCallback` 固定它**，否则浅比较永远失败、memo 等于没加。
- **`scripts/verify-line-anchors.mjs` —— 文档行号锚点门禁**（静态闸门，`npm test` 40 → 41 步 / 静态闸门 5 → 6）。行号锚点的失效方式比路径更隐蔽：重构把代码挪走后**文件还在、路径还对**，"路径存在"检查照旧全绿，而行号已指向无关函数甚至越过文件末尾。**上线即抓到两条真实失效**：`CHANGELOG.md` 与 `docs/COMPAT.md` 都引用 ~~`lib/index.js:1756-1795`（用量台账观察器），而 v1.26.2 的拆分把 `index.js` 从 3648 行减到 936 行——该行号早已不存在；已改指真实范围 `610-763`（区块起止经人工核对：`Usage ledger live event observer` 注释头 → `session/flush` 监听）。三类分别处理：**本仓锚点**（`lib|src|scripts|types|docs/`）必须落在文件内；**上游锚点**（`packages/…`，指向未 vendored 的 dsh checkout）只校验形态并在输出里**如实报告"未核对"**而非假装通过——设 `DSH_CHECKOUT` 后按真实 checkout 核对（本机实测：有 checkout 时 3 条上游锚点全部真实通过）；**反例引用**用 `~~` 前缀标记、闸门跳过——没有这个出口，"把闸门当初为什么存在写进文档"本身就会让闸门变红。另有锚点形态断言（只认已知顶层目录，裸文件名与未知目录不算声明）。负样本 4 条：锚点越界、指向不存在的文件、移除反例标记、真锚点越界，各自都会红。
- **`scripts/verify-doc-claims.mjs` —— 把"文档不得与仓库脱节"从自觉变成会红的闸门**（新增静态闸门，`npm test` 39 → 40 步 / 静态闸门 4 → 5）。起因是这轮评审里查出**四类同源事故**：`ARCHITECTURE.md` 写"3 道静态闸门 / 共 38 步"（实际 4 / 39）、`COMPAT.md` 写"34 个脚本"（实际 35）、CHANGELOG 把 `verify-webhook-triggers` 的用例数写成"33 → 35"（实测 32 → 34）、`projectWorkflowsDir` 注释声称两道包含性守卫而实现只有一道。这四处的共同点是：**都是机器能数出来的声明**。"注意保持同步"不是人能可靠执行的规则，承诺小心也一文不值；可数就去数。闸门检查：步数 / 静态闸门数 / `verify-*` 磁盘数量 vs `run-gate.mjs` 表、文档点名的 `scripts/*.mjs` 与最新 CHANGELOG 点名的 `lib|src/*` 是否存在、最新三节 CHANGELOG 的 `N → M checks` 是否自洽且不超出该套件自身声明的用例数、config 键数（受校验 / 直通 / 总数）是否等于 `lib/index.js` 的两张表。范围**刻意收窄**到"文档里有且不靠判断即可从仓库推出"的声明——意图与设计取舍不查，靠猜的闸门比没有更糟。只查最新三节（更早的是冻结快照）。**闸门上线即抓到两条真问题**：它自己没被加进 `run-gate.mjs` 的 `STEPS` 表（磁盘 33 个 `verify-*` vs 闸门只引用 32 个），以及因它入列而使刚修好的步数/闸门数文档再次过期。三条检查均经负样本验证（改错步数、点名不存在的脚本、把 checks 数写成超出套件声明值，各自都会红）。
- **两个基准脚本 + `docs/BENCHMARKS.md`（O-1 / O-2 的决策依据，不进 `npm test`）**：`scripts/bench-journal.mjs` 与 `scripts/bench-client-render.mjs` 测量而非断言，存在目的是让"要不要做 O-1/O-2"由实测决定。实测（Windows / Node 24.12 / jsdom）：**500 步 / 8KB 回复的工作流最终落盘 4.36 MB，但为写出它一共写了 4.36 GB**（`persist()` 每步重写整份 record，写入量平方增长）；`list()` 随运行数线性增长——100 → 52 ms、500 → 260 ms、2000 → **1.04 s**，且是宿主线程上的同步整目录读取。客户端侧：按键代价随渲染出的卡片数**线性增长**（20/50/100/200/400 会话 = 8.1/17.5/26.3/115.9/170.3 ms/jsdom），`SESSION_RENDER_CAP = 400` 是**截断而非虚拟化**。**注意：这些绝对毫秒数不可当作"用户可感延迟"**——CPU profile 显示自耗时高度分散（GC 5.5%、jsdom CSS 解析 8.5% 分散在 4 个条目、`installInterfaces`/`NamedNodeMap` 等 jsdom 内部），没有单一热点，即代价由 jsdom 的 DOM/CSS 开销摊薄而来；同一份 400 卡片在裸 React + jsdom 里只要 2.7 ms（0.67 µs/节点）而真实面板 ~20 µs/节点。**初版"O-1 先做、修法是纯局部 useMemo"的结论因此被撤回**（过滤+分组是纯计算，远不到 1 ms，改动它省不下什么）。修正后的顺序：①先用 `useCallback` 让回调稳定（`sectionState` 的 `patch` 每渲染都是新函数，不固定它 `React.memo` 的浅比较永远失败），②再 memo 卡片，③必要时虚拟化（唯一能改变线性曲线的手段），④**每层都在真实浏览器复测**。结论：**O-2 数据充分可直接动手**（Node 侧测量，与渲染环境无关）；**O-1 经真实浏览器实测后退回——不建议做**（见下条）。踩坑记录：两个基准各自都被"假成功"骗过一次——journal 基准的 mock 缺 `run.dispose()` 使每步抛错、量到的是空 record（943 KB → 修正前 189 KB）；渲染基准用 `dispatchEvent` 打不到 React 的 `onChange`（value tracker 认为值没变），量到的是"什么都没做"（0.5 ms vs 真实 62.9 ms）。两处都加了断言/哨兵防止再次静默退化。

### Fixed

- **工作流 journal 每步重写整份 record，写入量是步骤数的平方**（`lib/workflow-runs.js`）：`steps` 数组占 record 载荷的 **96.7%**（实测 120 步：531 KB 里 513 KB），而旧 `persist()` 每步把它连同整个 record 重新序列化并重写全文件——**200 步 / 8KB 回复的单次运行写出 697 MB**（最终文件才 1.7 MB，写放大 400×）。修复：`steps` 挪到 `<runId>.steps.jsonl` **只追加**，journal 只保留就地改写的字段。**journal 格式本身没变**，所以 `get()` / `amend()` / `resume()` 的读取契约不变——`loadRecord()` 读 journal 后把 JSONL 拼回 `steps`，调用方看不出差别（回归用例逐字段对照）。实测同一形状：journal 1742.9 KB → **37.1 KB**，每步序列化 1.88 ms → **0.08 ms**，**整轮写入量 697 MB → 5.28 MB**，写放大 400× → **3.2×**；按步数缩放（50/200/500 步）确认总写入量**由平方降为线性**。**数据安全**：追加非原子，但尾部半行可容忍——读到解析失败的行即停止，最多丢掉被中断的那一行，而该行对应的步骤在它的 `after` 事件落盘前本就未算完成；相比旧实现"整份重写被中断即丢整个文件"，损坏面更小（回归用例把最后一行截半，断言之前所有完整行都还在）。**升级兼容**：旧版本的 journal 把 steps 内联、且没有 JSONL，`loadRecord()` 与 `list()` 的回落分支都能正确读取，且**不在读路径迁移**（`list()`/`get()` 是读路径，读者不该改存储）。**顺带修掉一个由此暴露的缺陷**：`list()` 的回落分支直接 `summarize(rawJournal)`，而 journal 已不再含 steps，`stepCount` 会恒为 0——是我自己写的"侧车路径与回落路径逐字段等价"用例抓到的（断言 `stepCount: 2` vs `0`）。回归 5 项进 `verify-workflow-runs`（steps 落在 JSONL 且 journal 不含它 / `loadRecord` 拼回后 `get()` 与 amend 正常且 `stepCount` 一致 / 截断行只丢该行 / 旧格式内联 steps 仍可读且不迁移 / 原有 parity 用例），2 条负样本验证（截断时抛错而非停在坏行、`loadRecord` 不拼回 steps，各自都会红）。`scripts/bench-journal.mjs` 各节改为测量新格式（新增写入量实测、per-persist 前后对照、按步数缩放的线性表）。
- **`workflowAdmin/listRuns` 在宿主线程上整读每个 journal，2000 个运行时阻塞 1.2 秒**（`lib/workflow-runs.js`）：`list()` 把每个 `<runId>.json` **整份读进来再 `JSON.parse`**——而 journal 装着每一步的 prompt 与完整 outcome。它是**同步**读，且面板轮询与 `/workflow runs` 都会反复调用。实测（120 个 40 步运行、42 MB journals）：**75.3 ms → 10.9 ms（6.9×）**；外推 2000 个运行 **1245 ms → 180 ms**。修复：`persist()` 在**同一个串行队列槽位**里顺带原子写一份**摘要侧车** `<runId>.summary.json`（只含 `summarize()` 需要的 13 个标量字段，**不含** steps / log / script / result 正文），`list()` 优先读侧车。同槽位写入意味着读者永远看不到"摘要描述的版本与旁边 journal 不一致"的状态。**升级兼容**：旧版本留下的运行没有侧车，`list()` 回落到整读该 journal——只会慢一次，之后仍无侧车（停掉的运行不会再 persist），刻意**不在读路径补写**侧车：`list()` 是读路径（面板与 `/workflow runs` 都调它），读者不该改存储。侧车损坏时同样回落。回归 4 项进 `verify-workflow-runs`（侧车真的写了且不含重字段 / 侧车路径与回落到整读**逐字段等价** / 状态变更后侧车不残留旧状态 / 侧车损坏仍能列出），并经 2 条负样本验证（不写侧车、侧车写死 status 为 running，各自都会红）。`scripts/bench-journal.mjs` 增加两条路径的对照测量。
- **`stop()` 的落定预算定时器不清除（每次 stop/amend 泄漏一个被引用的 Timeout）**（`lib/workflow-runs.js`）：`Promise.race([handle.done, setTimeout(…, stopSettleTimeoutMs)])` 里的定时器在 `handle.done` 抢先时从不 `clearTimeout`——注释说明它刻意不 `unref`（裸进程里 unref 会让预算永不触发），于是竞速赢了之后它仍被事件循环引用满一个预算，裸进程还会被它多撑住。**实测**：12 次瞬时落定的 `stop()` 在修复前留下 **12 个** 活跃 `Timeout`（`process.getActiveResourcesInfo()`），修复后 **0 个**。修复：`.finally()` 中 `clearTimeout`。回归用例进 `verify-workflow-runs`，负样本实测移除修复后 `was 4, now 14`（10 次 stop 泄漏 10 个）。

- **审计日志的压实计数是进程内缓存，外部写入会让它永久漂移**（`lib/audit-log.js`）：`count` 只在首次 append 时从文件重算，之后仅内存自增。任何本进程之外的写入——同一 `$DSH_HOME` 上的第二个 dsh 实例（仓库其余部分用跨进程文件锁明确支持的部署形态），或手工编辑——都会让它漂移：**少计**时 `cap` 形同虚设、文件无界增长；**多计**时触发一次压实，把从未计入的最新条目丢掉。附带的退化分支：`Math.floor(cap / 2)` 在 `cap === 1` 时得 `slice(-0)` = `slice(0)`，即**全部保留**，于是 cap-1 的日志每次 append 都重写整个文件且永不收缩。修复：计数改为**每次从文件读取**（不再持有共享可变状态的缓存），压实保留数改 `Math.max(1, Math.min(Math.floor(cap / 2), cap - 1))`——半数是稳态目标（约每 cap/2 次 append 重写一次，摊还 O(1)），`cap - 1` 是硬上限（压实发生在 append **之前**，必须为即将写入的那条留位）。回归 3 项进 `verify-audit-log`（跨实例写入不越界、cap-1 有界、`size()` 跟随外部截断），11 → 14 checks。
- **工作流 `amend`/`resume` 丢弃模型传入的 `args`/`provider`/`label`**（`lib/workflow-tools.js`）：工具 schema 明确为 amend/resume 声明了 `args`（`workflow-tools.js:65`），实现只透传 `{ parent }`，于是 registry 回落 `opts.args || old.args` —— **用上一次运行的输入**。后果不是省一次调用而是**报出旧文件的结果**：模型以 `args: {file:'b.csv'}` amend 一个 `agent('process ' + args.file)` 的脚本时，prompt 哈希"未变"从而命中缓存，返回值属于旧文件。修复：amend 透传 `args`/`provider`/`label`，resume 透传 `args`/`provider`；缺省时保持 `undefined`，让 registry 的"继承旧记录"语义继续生效。回归 1 项进 `verify-workflow-tools`。
- **`run_saved` 存了 `argsSchema` 却从不校验**（`lib/workflow-tools.js`）：保存的 workflow 记录带 `argsSchema`（`workflow-library.js:127`），启动路径完全忽略它——调用方可以违反该 workflow 保存时的契约启动，唯一症状是脚本深处一个难以对号入座的失败。修复：新增 `describeArgsProblem()`，在启动前校验 `args`，命中即回 `{ok:false,error}`。刻意只实现 JSON Schema 的**小子集**（type / required / properties / enum / items），**未识别的关键字一律忽略而非拒绝**——未来版本存的更丰富 schema 退化为"无意见"，而不是卡死每一次运行。回归 1 项进 `verify-workflow-tools`（合规放行 / 缺必填 / 类型不符 / 无 schema 不受限 / 未知关键字不拦截）。
- **工作流步骤指纹漏 `cwd`，且材料用字符分隔符拼装、哈希截断到 64 位**（`lib/workflow-engine.js`）：`agent()` 的"语义 opts"是硬编码 3 字段数组，`opts.cwd` 既不入键也**从未传给** `SubagentStartRequest`（`runAgent` 只处理 schema/provider/model）。修复：`cwd` 同时进键**并**进请求——只改缓存不改调用的键比两者都不做更糟；指纹材料由 `payload + '\0' + k=v` 拼接改为**规范 JSON 数组**（边界由结构而非字符保证；payload 是脚本提供的裸字符串，理论上可携带真 NUL，而 canonical 化的值经 JSON 引号转义不会），哈希去掉截断改为**全 64 hex**。回归 3 项进 `verify-workflow-engine`（cwd 进键 / 结构定界 / 全宽哈希）。
- **`projectWorkflowsDir` 只实现了两道包含性守卫中的一道**（`lib/workspace-path.js`）：注释声称 `.dsh` 与 `.dsh/workflows` 各查一次，实现只查了 `.dsh`。**这不是漏洞**——调用方 `ensureDir`（`workflow-library.js`）在 `mkdir` 之后已经 realpath 复检并拒绝同一逃逸，端到端测试（`.dsh` junction 用例）一直覆盖着。补上第二道是让**该函数自身的判定为真**，不依赖调用方是否记得复检；注释同步改写为如实描述"已存在的链接在此拒绝、两步之间新出现的链接由调用方的创建后复检兜住"。新增直接单元断言 `projectWorkflowsDir refuses an existing .dsh/workflows link itself`——刻意做成**直接调用该函数**的形式：端到端用例在移除第二道守卫后依然全绿（调用方兜住了），只有直接断言才能把这道守卫钉住。
- **浏览器半：面板卸载后不释放 slot inject 订阅**（`src/client/impl.js`）：`uninstallOne` 只调用 register disposer，`injectDisposers[panel]` 从不清除。**面板可见行为其实是对的**——残留的 inject thunk 仍活着，而它正是 `installOne` 守卫的键，所以 shell 下一次触发 slot 时那个 thunk 又把面板注册回来（"off→on 需要刷新页面"的说法经实测证伪）。真正的缺陷是簿记不一致：被"卸载"的面板仍持有活跃订阅，每次 off/on 循环都让订阅集合增长。修复：`uninstallOne` 一并释放 inject 订阅，注册权归 `installOne` 独占。新增断言进 `self-check`，用**已安装→off**这一唯一能暴露泄漏的顺序（eager 阶段就判 off 的面板根本不会订阅）；负样本实测移除修复后计数 10 vs 10（泄漏）对比修复后 9 vs 10。

### Security

- **webhook 去重 claim 在动作失败后不回滚，瞬时故障会永久丢投递**（`lib/webhook-triggers.js`）：`claimDelivery.claim()` 在动作**执行前**把 `(ruleId, deliveryId)` 写入 `.seen.json`，动作抛错时只记 `ok:false` + 回 503，**claim 不释放**。占位先于动作是崩溃安全的设计（重试型 provider 不得重复执行），但把它同样套用到**上报失败**就反了：目标会话离线这类可重试错误会永久烧掉该 delivery id，provider 用同一 `x-webhook-delivery` 重试时收到 `202 {duplicate:true}`，steer 静默永久丢失——**且跨重启**（claim 落盘）。运维只看到一次 503。修复：`makeDeliveryClaimer` 新增 `release()`（删 key + 经既有 `flushSeen` 落盘，故释放同样跨重启存活）；HTTP 直连路径在 catch 中释放；runtime 路径用 `claimed`/`claimSettled` 两个标志**只释放"已 claim 且动作未完成"**的那一个，claim 之前的守卫（未知规则 / 空 secret / 事件名不匹配）绝不释放别人的 id。崩溃中途仍保留 claim——崩溃根本走不到 release。回归用例两条进 `verify-webhook-triggers`（失败后可重投、且**跨 remount** 仍可重投），32 → 34 checks。
- **`isLoopbackAddress()` 用字符串前缀匹配判定本机来源**（`lib/webhook-triggers.js`）：原实现末尾是裸 `ipv4.startsWith('127.')`，于是**任何以 `127.` 开头的文本**都被判为本机——实测 `'127.evil.com'`、`'127.0.0.1.evil.com'`、`'127.0.0.1:8080'` 全部返回 `true`。原生 http 下 `req.socket.remoteAddress` 由内核填数字字面量，故不可经常规 transport 触发；但该函数**被导出**、是「未认证调用方 → steer 一个在线会话」之间唯一的闸门，且模块自身已设想「传输层报不出地址」的非常规 transport（`verify-webhook-hardening` 就构造了 `socket: { remoteAddress: remote }`）。**闸门只值它的谓词那么多。** 修复：改为**解析**而非前缀匹配（严格 dotted-quad，四位 0–255，`::1` 与 `::ffff:` 映射分别处理），并去掉 `'localhost'` 分支——主机名不是本地性的证明，任何报得出真实对端的 transport 都不会报一个名字。回归用例 10 条断言进 `verify-webhook-hardening`，13 → 14 checks。
- **通用 CLI 子代理后端可持久化任意绝对可执行路径（信任栅门缺失）**（`lib/subagent-admin.js`）：`validateGenericCliBackend` 接受任意绝对路径 `command`，随后由 `createCliCommandProvider` 以 `spawn(<command>, args)` 执行，`cwd` 亦可为任意绝对路径。唯一准入检查是 provider 名唯一性——**缺少与 `workspacePath` 同级的信任栅门**（`assertTrustedWorkspacePath` 早已实现「只允许调用会话自身的树或已注册工作区」）。`spawn` 走 argv 数组、无 shell 插值，故**不存在命令注入**；这是「同源脚本可决定**跑哪个可执行文件**」的 confused deputy（把 `cmd.exe /c …` 存成后端，再当子代理跑起来）——正是仓库自身威胁模型为 `workspacePath` 写下的那条（"a same-origin script asking workflowAdmin to drop an arbitrary JSON file … or unlink one"）。修复：新增 `assertTrustedCliPaths`——裸命令名（PATH 解析）不动，绝对 `command`/`cwd` 必须落在本实例已知工作区内。刻意**不**复用 `assertTrustedWorkspacePath`：那个 helper 规范的是**项目目录**（拒绝文件、要求目录已存在），而 `command` 指的是可执行**文件**、`cwd` 允许尚未创建，所以这里复用同族的 `realpathIfExists` + `isInsidePath` 原语与同一批可信根；路径不存在时回落到最近的**已存在**祖先做 realpath，防符号链接父目录走私。**可判定才拦截**：宿主没有 `workspaceRegistry`（纯 CLI / headless profile）时无可比对的根，闸门**让位**而不是凭空拒绝——否则会打断这些部署手工配置的绝对路径后端（浏览器 RPC 场景下 registry 恒在，闸门在该存在的地方存在）。回归用例进 `verify-subagents-host`（已知工作区内放行 / 区外拒绝且不落盘 / 裸名不拦 / `cwd` 同规格 / 陈旧 registry 条目不致锁死 / 无 registry 时让位），20 → 21 checks。

## [1.26.4] - 2026-09-29

### Fixed

- **`evalSnippet` 的调用方取消在「编译窗口」内会失效**（`lib/workflow-engine.js`）：调用方信号（工具 `exec.signal`，即用户打断会话）的转发发生在 `await compileScript(...)` **之前**，而内部 abort 竞速的 `onSettleAbort` 监听挂在编译**之后**。当 abort 落在这段窗口内——测试里 `setTimeout(abort, 80)` 撞上一次冷启动 esbuild 编译就是这种竞态——内部 controller 早已 abort，监听永远收不到事件，`abortedPromise` 不 reject，`Promise.race` 只剩硬超时兜底：日志表现为断言期望 `/eval aborted/`、实得 `eval timeout after 10000ms`（`npm test` 首次全量运行在 `verify-workflow-engine` 的偶发红）。用户侧影响是打断会话后交互式 eval 干等满硬超时（默认 5s / 后台 30s）才返回，而非立即取消。修复：挂监听前先判 `controller.signal.aborted`，预取消直接拒绝，不再依赖「事件是否已错过」。回归用例（预取消信号必须立即以 `/eval aborted/` 拒绝、不得等待超时）已进 `verify-workflow-engine`，并经负样本验证——**旧实现下该用例 FAIL、新实现下全绿**。实测：预取消 1–76ms 返回，原 80ms 竞态路径 86ms 不受影响。其余计时敏感断言（vm 预算余量、`verify-cron-admin` 真实分钟边界、`verify-file-lock` 等待窗口）未纳入本次修复，登记为 GitHub issue #2 待评估。

## [1.26.3] - 2026-09-29

### Changed

- **验证基线升到 dsh 0.2.0-rc.1，支持下限 0.1.7-rc.2 保留为回归哨兵**：此前全仓 pin 在 0.1.7-rc.2（那是我方声明的**支持下限**，不是最新可用版本），而插件实际早已在 0.2.0-rc.1 上验证通过（`integration-check` 142 条接缝契约零漂移、`smoke:real-host` 28/28）——只是 CI 没跑它。现 CI 的 `test`/`host-smoke` 与之配套的 pinned checkout、`smoke-published` 的全局 dsh 安装、`seam-early-warning` 三处 pin 全部改指 `dsh-v0.2.0-rc.1`；`seam-matrix` 变**三档**（验证基线 0.2.0-rc.1 + 支持下限 0.1.7-rc.2 + master 预警行），下限档在声明承诺移动前不删。`check-matrix.mjs` 用法示例与 `docs/COMPAT.md`（基线段、矩阵表头、版本策略、实测行）、两个 README 的版本行同步更新。语义分工：**基线段证明插件在用户当前版本上可用，下限档证明它在承诺支持的最老版本上仍可用。** 实证：真实 dsh 0.2.0-rc.1 上 `smoke:real-host` 28/28、`test:matrix` 对 0.2.0-rc.1 checkout 142 契约零漂移、`npm test` 39 步全绿。

## [1.26.2] - 2026-09-29

### Changed

- **原子写配方收敛为 `writeTextAtomic` / `writeJsonAtomic`**（`lib/patch-utils.js`）：`tempPathFor + writeFileSync(0o600) + atomicRename` 三行配方此前在 9 处各写一遍、0600 的凭据理由只有 webhook 一处有注释——收敛后理由住进 helper 一处，cron / webhook×3 / usage-ledger / subagent / command-hook / workflow / plugin-admin manifest 全部改挂（行为逐字节等价）；audit-log 的 JSONL 压实与 writePatch 自身路径刻意不动。
- **克隆合一 + 错误格式化单点化**：`createHistoryRing` 采 webhook 版为规范实现（cap/seed/flush 参数化，flush 可选），cron 删除已漂移的本地克隆改导入；`nowISO` 同族合一；40 处 catch 直写 `String(error)` 改挂 patch-utils 的 `messageOf`（message 优先、String 兜底）——非 Error 抛出物不再渲染成 `[object Object]`。
- **verify-i18n 增设裸 CJK 扫描（第 8 节）+ 修「取消」漏网**：原闸门只校验「dshT 调用点 ↔ 词典」互覆盖，从未包装的裸中文字面量两侧都看不见（工作流保存库删除确认条的「取消」是现成反例，英文界面点出中文按钮）。新扫描先剥注释再枚举单引号字面量，含 CJK 必须是 dshT / 词典行 / 图标键 / 豁免表条目；豁免表 45 条逐条枚举并注明理由，刻意不提供整文件豁免（负样本实测整文件豁免会吞掉同文件新增的漏网串）。
- **panels.js 单文件拆为 `src/client/panels/` 十五个模块（纯机械重组，产物语义等价）**：14 个 banner 分区 + 声明级依赖解析落位——`context.js`（React hooks 解构 + configure() 注入面，经 ES 活绑定跨模块可见重赋值）、`shared.js`（ConfirmButton/tabKeyDown/Picker/样式工厂/浅合并）、十一个面板各一文件（plugins / sessions / mcp / usage / subagents / commands-hooks / todo / automation / workspaces / workflow / web-search / skills 中的面板簇）+ barrel `index.js` 保持 13 个命名导出与 configure 再导出。esbuild 内联相对 import，chunk 策略不变（`build-client.mjs` 入口改指 `panels/index.js`；结构断言原样通过）。三处消费方改为递归发现（verify-i18n / host-check 客户端调用面扫描 / integration-check 的 ui-primitives 导入探针——后者的「扫描不得为空」防呆在拆分后立即变红，防呆设计奏效）。验面：`npm test` 38 步全绿、`smoke:real-host` 28/28、verify-i18n 调用点计数与拆分前一致（881，源码零丢失）。
- **`react/hooks` 规则实测不可用于本仓库**（4e 条件项结论）：oxlint 内置该规则但按文件类型门控，只在 `.jsx`/`.tsx` 触发——客户端源码是手写 `createElement` 的纯 `.js`，规则永不生效（故意违规探针实测 0 命中，.jsx 同文件 1 error）。不引入 eslint-plugin-react-hooks（新依赖），hooks 纪律记入 CONTRIBUTING 人工条目。
- **类型网渐进 strict 化轨道落地（波次 5，第一梯次）**：新增 `tsconfig.strict.json`（extends 主配置，先开 `noImplicitAny`），`include` 从并发正确性核心 `lib/patch-utils.js` 与 `lib/usage-ledger.js` 起步——这是一个**只增不减**的清单，每纳入一个文件先清零它的隐式 any。以 `npm run check:types-strict` 挂进 run-gate 常驻静态段（39 步）。首轮清掉 9 处：patch-utils 的 `profileDirOf`/`installedVersion` 缺类型参数注解、顶层逗号切分的元组 push 补显式 cast、`ensureProfileDependency` 内嵌 add 箭头补参注解；usage-ledger 两处 `count` 辅助与 enqueue 回落补 `@param {unknown}`/`() => Promise<any>`。扩展方式记入 CONTRIBUTING（strict 轨道一节）。宿主接缝的 duck-type 声明保持现状（防线在 host-check 接缝探针，类型只是文档）——cron-admin / webhook-triggers 等后续逐个纳入。
- **发布后对 npm 包本体的真实冒烟（波次 6，修复计划收尾）**：`smoke-real-host.mjs` 新增包模式（`SMOKE_PACKAGE_SPEC=dsh-plugin-admin@<版本>` 时从 registry 安装已发布产物而非 link 本地 checkout，默认行为不变）——这是唯一能抓到 files 白名单缺口（v1.26.x 的「docs/ 漏出 tarball」对一切基于路径的检查不可见，因为 checkout 永远有这些文件）的检查形态；包模式下额外断言 6 个关键文件（package.json / cordis.patch.yml / docs×2 / README×2）确实随包落盘。`release.yml` 新增 `smoke-published` 作业（needs: publish，timeout 20 分钟）：装 pinned dsh + pnpm → 轮询 registry 传播（上限 5 分钟，缺失 fail loud）→ 以包模式跑完整冒烟（无浏览器段自动跳过）。冒烟脚本自身零 npm 依赖，该作业无需 `npm ci`。实证：包模式对真实 registry 的 v1.26.1 跑出 34/34（顺带确认 v1.26.1 的 files 修复确实已随包发布）；默认模式 28/28 无回归；`npm test` 39 步全绿。
- **apply() 巨函数按既有 applyXxx 委派模式拆为四个模块**（`lib/index.js` 3648 → 942 行纯装配，四个提交逐个命名空间落地）：fsAdmin → `lib/fs-admin.js`；pluginAdmin 连同包/pnpm 机器（pnpm 运行器与预算/生命周期脚本策略、manifest 协调器、停用行 upsert/remove、registry 更新检查、peer 兼容判定、semver 比较）→ `lib/plugin-admin.js`；mcpAdmin（双行形解析、密钥只写不回显、热应用、探测/试调用）→ `lib/mcp-admin.js`；sessionAdmin 连同 git porcelain/numstat 解析器、JSONL 布局编码器与可选 workspace 注册表辅助 → `lib/session-admin.js`。RPC 面不变（91 方法/14 命名空间仍由 manifest 单一真相表 + host-check 双向闸门钉死）；index.js 对测试的既有导出面经 re-export 原样保留（host-check / verify-todo-panel / repro-delete-session 的动态导入零改动）；预算随消费者走——各 applyXxx 从同一 cfg 校准自己模块的 let。用量台账接线（观察器/清扫）留在 index，经 deps 钩子跨界；顺带清除死状态 `usageSweepAt`（唯一读者已随 usageReport 迁走，只写不读）。每个提交 38 步门禁全绿；波末 `smoke:real-host` 28/28（真实 dsh + 真实 Chromium 渲染面板无未捕获异常）。开发中 checkJs 闸门抓到一处搬移残留（`flushObservedUsage` 对已删变量的赋值，运行时才会爆 ReferenceError）——tsc 在提交前拦下。
- **`npm test` 的 38 步长链收进 `scripts/run-gate.mjs`，新增 `CONTRIBUTING.md` 最小验证集映射**：`package.json` 里那条 38 命令 `&&` 串联改为一个执行器——步骤表（名称 + 一句职责）内聚在脚本里，逐步打印名称与耗时，失败点名步骤并以原退出码收场；与 `ci-failure-annotation.mjs` 兼容（子进程经 `NODE_OPTIONS` 继承 preload，各自仍会自注解）。支持 `--list` 与 `--filter <子串>`（静态三闸门始终前置，合计约 2s；例：`npm test -- --filter cron` = 三闸门 + `verify-cron-admin` + `verify-cron-panel`），步骤严格串行（多个脚本有真实分钟边界等待，交错输出会毁掉可读性）。CI 命令不变（仍是 `npm test`）；`ci.yml` 的门禁步骤名里过时的计数（34 scripts / 124 contracts）改为指向步骤表。`CONTRIBUTING.md`：三条验证路径（单脚本 / `--filter` 定向 / 全量）+「改了什么 → 最小验证集」映射表（verify 脚本与 lib 模块基本一一对应）+ 冒烟与接缝矩阵的适用时机。
- **CI 作业补超时兜底 + 宿主接缝预警从拉式改滚动**（`.github/workflows/`）：`ci.yml` 的三个作业与 `release.yml` 的 publish 补 `timeout-minutes`（test 30 / host-smoke 20 / seam-matrix 20 / release 30）——门禁内部的等待（cron 分钟边界轮询、真实宿主 boot 预算）只约束它们知道的那条路径，一次意外挂死不该烧掉 GitHub 默认的 6 小时 runner。新增 `seam-early-warning.yml`：每日 03:17 UTC 定时（+ `workflow_dispatch` 手动触发）对 pinned release 与 `dsh master` 双 checkout 跑同一套接缝探针（`npm run test:matrix`）——`ci.yml` 的 seam-matrix 只在本仓库有 push/PR 时才跑，预警是拉式的：插件静默期内的宿主漂移此前无人察觉（scheduled 运行失败 GitHub 默认邮件通知仓库所有者；该工作流不装依赖，与 seam-matrix 同为两个浅 checkout + 一次 node 运行）。

## [1.26.1] - 2026-09-29

安全修正一轮 + 对照 dsh 核心（0.1.6 / 0.2.0-rc.1 接缝）的审查收口 + 无障碍与竞态加固。本轮的快照：`npm test` 38 步全绿（`integration-check` 142 条探针）、oxlint 144 warnings / 0 errors、真实宿主冒烟 `smoke:real-host` 28/28（真实 Chromium 渲染本插件面板无未捕获异常）。

### Security

- **技能 `url` 只放行 http(s)**（`lib/skills-admin.js` 的 `projectSummary()`）：宿主投影此前对 `resourceBase.url` 只校验「非空字符串」，而技能卡片把它原样放进 `<a href>`（`src/client/panels.js` SkillsSection）。技能元数据是第三方可控的——本面板自己支持从 npm 安装插件（插件可携带技能），项目 `.agents/skills` 与用户目录也在扫描范围；React 18 对 `javascript:` href 只在开发模式警告、生产不阻断，点击即在 web UI 同源执行脚本，同源等于整个管理 RPC 面（pnpm 安装、会话删除、webhook secret）。修复落在 RPC 信任边界：url 须匹配 `^https?://` 否则投为 null（卡片不渲染该行）。这是全插件唯一的外部可控 HTML sink——其余全部插值走 React 文本通道。

### Fixed

- **CliPanel 保存不再重置其他卡片的草稿**（`src/client/panels.js`）：拆出 `adopt()`（只更新列表数据），保存/卸载/安装/挂载四条路径改用它并只清自己卡片的 busy；`absorb()` 的全量草稿重置留给（重）加载。此前 A 卡保存在途时编辑 B 卡，A 返回即静默重置 B 的草稿并提前解锁其按钮（与同文件 markBusy 注释自述的教训相悖）。
- **MCP headers/env 的无效行不再静默清除已存值**（`src/client/panels.js`）：解析统计缺「=」的行并计入保存提示；全部无效时整块视为未修改——清空整个输入框才是显式「全删」。此前一行手滑丢等号，宿主会按「字段缺省 = 删除」清掉全部已存键值（含密钥）。
- **模块级 `dshT()` 快照改函数化**（`src/client/panels.js`）：`LIVE_HINT` / `CRON_TEMPLATES` / `WEBHOOK_TEMPLATES` / `EXAMPLE_SCRIPT` / `WF_TEMPLATES` 改为渲染/点击时求值。接入宿主 locale 后切语言不刷新页面，这批文案曾固化在 chunk 首载时的语言。
- **长列表渲染上限 + 截断可见**（`src/client/panels.js`）：会话卡片（400）/ 全文命中（200）/ 技能卡片（400）三处加渲染上限并渲染可见提示行；数千会话的部署不再冻结设置页。
- **探测与搜索的请求序号**（`src/client/panels.js`）：`testMcpEntry` / `runFulltext` 加序号守卫，慢的旧响应不再覆盖新结果（沿用 WebSearchSection 的既有模式）。
- **`removeEntry` 在途防重**（`src/client/panels.js`）：确认按钮 3.2s 自解除后的双击不再发出第二个 remove RPC（根因在调用方守卫，ConfirmButton 未动）。
- **工作流轮询移入 effect**（`src/client/panels.js`）：`schedulePoll()` 从渲染体移入 `useEffect([state.runs])` 并在卸载清定时器——渲染体重排曾随每次按键重置 2s 轮询、可无限推迟下一次 listRuns，退避计数也随之真正生效。
- **命令启停的英文文案与 nullish 提示**（`src/client/panels.js`、`src/client/impl.js`、`i18n.js`）：启停提示重组为整句键，英文纠正为 "has been disabled/enabled."（原文渲染成 "Command /x is Disable."）；`messageOf` 对 nullish 返回空串，失败提示不再出现字面 "undefined"；i18n 表补 8 个新词条并删除孤儿键 `" 已"`。
- **profile `package.json` 的 pnpm override 写入补跨进程文件锁**（`lib/patch-utils.js`）：`writePnpmOverride` / `pruneStalePnpmOverride` 的读改写套上 `withFileLock`，与同模块其他 JSON 写入的纪律对齐（无同路径嵌套，无死锁面）。
- **最后 29 处未声明的伪令牌改挂真实语义令牌**（`src/client/panels.js`；产物同步重建）：`--accent` / `--accent-soft` / `--border` / `--code-bg` / `--muted` 全仓共 29 处、**全部集中在这一个文件**，且只属于两个从未做过字面色迁移的面板——工作流面板（`WorkflowSection` 的引导条、页签、模板卡、运行/工作库行）与 Webhook / 定时任务的模板区，另有 `btnStyle` / `inputStyle` / `textareaStyle` / `preStyle` 四个共享样式助手。它们全都只在吃浅色字面回退，深色下是另一套颜色。映射按语义就近：文本三级灰 → `--dsw-alias-label-tertiary`、二级灰 → `--dsw-alias-label-secondary`、引导蓝 → `--dsw-static-blue-500`、柔蓝底 → `--dsw-alias-interactive-bg-hover`、代码底 → `--dsw-alias-bg-base`、描边 → `--dsw-alias-border-l2`（与同面板内已迁移行的选法一致，浅色近似等价、深色不再错色）。
- **`btnStyle()` 的默认描边色被当成填充色**（`src/client/panels.js`）：`border: '1px solid ' + (bg || 'var(--border, #ddd)')` 与 `background: bg || 'transparent'` 是同一次求值，于是那个灰描边令牌**只进了 border**；`bg` 为空时 background 取 `transparent`。令牌换成真名后这处"名实不符"会读成 bug，故把注释与选法对齐（**渲染结果不变**，无需目视）。
- **`--dsh-alias-border-l2` 前缀笔误**（`src/client/styles.js`）：文档说用 `--dsw-`（dsh 主题令牌的 `--dsh-` 是壳层的另一族），全仓只有 `[data-dsh-admin-section] .session-panel` 这一处拼成了 `--dsh-`，于是这张卡片一直吃字面回退。改为 `--dsw-alias-border-l2`，与同族其余规则一致。

### Accessibility

- **ARIA tabs 完整支持**（`src/client/panels.js`）：新增共享 `tabKeyDown()`（←/→ 循环切换、Home/End、选中跟随焦点），三处 section 页签（Web 与会话 / 子智能体管理 / 自动化）补 `id` + `aria-controls` + tabpanel 关联 + roving tabindex（样式表全是后代选择器，tabpanel 包裹层无布局回归面）；Workflow 内部的「运行/工作库」页签此前连 role 都没有，现补 tablist/tab + roving tabindex + 方向键（面板内容非单个可寻址节点，不做 aria-controls 关联，注释已说明）；Picker 下拉补 `role="listbox"` 与 `role="option"` + `aria-selected`（按当前选中态，单/多选语义各自正确）。
- **PluginsSection 变更类动作加 ref 单飞守卫**（`src/client/panels.js`）：新增 `busyRef`（沿用 `checkingRef` 注释自述的 ref 模式），覆盖 install / upgrade / upgradeAll / removePlugin——remove 此前完全没有守卫；每条终止路径都释放标志。
- **导航图标扫描不再把宿主 DOM 文本插值进属性选择器**（`src/client/impl.js`）：改为扫描自有标记节点后比较属性值，消除「依赖固定键守卫才安全」的隐性前置条件。

### Changed

- **文档与元数据**：`docs/ARCHITECTURE.md` 补 `withFileLock` 的既定取舍（同步实现 `Atomics.wait`、争用时最多阻塞宿主事件循环约 3 秒后 fail-open、仅多实例并发写同一 profile 才发生）；「dsh-schedule every 下限 300s」加版本限定（旧 300s / 新 60s，`MIN_EVERY_INTERVAL_SECONDS`）；`lib/index.js` 的 validated-keys 注释 15→16；`package.json` description 计数 ten→eleven 并展开 automation 页签枚举（cron / webhook / workflow）。
- **README 中英收敛为一页式，架构与安全细节迁入 docs/ARCHITECTURE.md（内容搬家，非删除）**：README 只留「是什么 / 面板一览 / 三行安装 / 常见任务 + 文档导航」。源码结构（顺手补上 README 漏掉的 `src/client/panels.js` 与 `native-coverage.js`，职责描述按现状修正）、写回/降级机制、各面板机制细节（workflow facade 与 realm 边界、cron 调度语义、webhook 安全模型、用量台账三层兜底等）、30 个配置键两张表、信任边界与安全、测试与接缝契约全部迁入新文档 `docs/ARCHITECTURE.md`。安全节取中英并集（英文版 Security posture 此前比中文「信任边界」多出的条目——shell 元字符白名单、0600 权限收紧、进程树击杀、webhook 常量时间比较等——合并进同一节）；配置表以中文 16 键版本为准（英文表的"14 tunables"与缺失的 `installScripts` 行是过期内容，随迁退役）。`package.json` 的 description 压成一句话（keywords 不变）；未知配置键告警的指向文案 `— see README 可调配置键` 同步改为 `— see docs/ARCHITECTURE.md 可调配置键`（`lib/index.js` 两处；host-check 只断言键名部分，不受影响）。
- **`docs/` 随包发布**（`package.json` 的 `files`：`["lib", "cordis.patch.yml", "README.md"]` → 追加 `docs` 与 `README.en.md`）：搬家把配置键表与全部机制细节移进了 `docs/ARCHITECTURE.md`，但 `files` 白名单没跟上，于是**搬家后的两处指向在 npm 包里全是悬空的**——`lib/index.js` 的运行期告警让用户去看一个装不到的 `docs/ARCHITECTURE.md`（挂载即打印），两个 README 的相对链接在 npmjs 页面 404。`npm pack --dry-run` 实测：修前 tarball 41 个文件、`docs/` 一个都不含；修后 43 个，`docs/ARCHITECTURE.md` 与 `docs/COMPAT.md` 入包。顺带补上原本漏发的 `README.en.md`（英文文档此前只能从 npm 页面的 README 相互跳转拿到）。
- **文档里三处与代码不符的计数改正**：`docs/ARCHITECTURE.md` 的 RPC 真相表 **89 → 91 方法**（`host-check` 实测；搬来时即错）、`npm test` 的 **35 → 36 个脚本**（原文括号内的枚举 self-check + host-check + 32 个 `verify-*` + integration-check = 35，与"3 道静态闸门 + 35 个脚本"这句的 35 指向的是不同集合，现改为 35 个脚本 / 共 38 步并注明以输出为准）；README 中英的**「十个管理入口」→「十一个管理面板」**（表格列了 11 行，`PANEL_IDS` 也是 11 个；原文"3 + 6 + 1 = 10"的推导把「自动化」页内的第三个页签——工作流——漏在了外面，是该轮搬家新加的、HEAD 原文并没有这句推导）。三处都是"搬家时顺手改了数字反而改错"：HEAD 写的 28 个脚本是当时的真实口径。

## [1.26.0] - 2026-09-29

按契合度审查收口：**接缝动词**（`shell.run` → `execute`）、**沙箱策略**（按调用会话解析）、**realm 边界**（JSON 桥 + 同步前缀预算）、**密钥面**（env/headers 不回传、脱敏按值形态、自有存储 0600）、**进程管理**（不再同步阻塞宿主）、**webhook 限速/审计**、**删除与安装的护栏**，以及一批轻微项。本轮的快照：`integration-check` 142 条探针、`npm test` 38 步（3 道静态闸门 + 36 个脚本，其中 32 个 `verify-*`）、oxlint 144 warnings / 0 errors；真实宿主冒烟 `smoke:real-host` 28/28。

### Fixed

- **工作流 `shell()` 与项目 `.agents` hooks 在全部"受支持"的 dsh 上直接失效**（`lib/workflow-engine.js:runShell`、`lib/project-hooks.js:runEvent`）：两处都调用 `ctx.shell.run(spec)`，而 `ctx.shell`（`ShellExecutor`）自 0.1.7 起只有 `resolve()` + `execute()` —— `abstract run(spec)` 最后存在于 `0.1.5-rc.2`，而 `docs/COMPAT.md` 声明的基线正是 `0.1.7-rc.2`，所以这不是"上游刚改"的新伤，而是**一直坏着**。后果不对称：project-hooks 的守卫 `typeof shell.run !== 'function'` 每命中一次就 `warn` + `return empty`，于是整条项目 hooks 桥在 `projectHooks` **默认启用**的情况下静默空转；workflow 的 `shell()` 则把 `TypeError: shell.run is not a function` 抛进脚本。现在按官方接缝驱动：`handle = await shell.execute(shell.resolve(request))` → `result = await handle.result()`（`ShellRunResult` 的 `exitCode`/`stdout.text`/`stderr.text`/`timedOut`/`aborted` 读法不变），并在入口把 `resolve`/`execute` 缺失报成一句具名错误，而不是脚本里的一句 `is not a function`。
- **为什么四道闸门都没响，以及现在各自怎么变红**：两个行为套件的**替身 shell 自己实现了 `run`**（`scripts/verify-project-hooks.mjs`、`scripts/verify-workflow-engine.mjs`），把 bug 编码成了"期望" —— 替身改成 `execute()` → `handle.result()`，回退到 `shell.run()` 会立刻以 `shell.run is not a function` 失败。`integration-check` 的 "shell seam" 探针只 grep `packages/shell/shell/src/types.ts` 的**字段**（`workdir?/timeoutMs?/stdin?`），从不断言 `index.ts` 的**方法名**，漂移恰好发生在没被断言的那根轴上 —— 新增探针钉住 `abstract resolve(request)`、`abstract execute(spec) → Promise<ShellExecution>`、`run|start` 不复存在、`result(): Promise<ShellRunResult>`，以及 `ShellRunResult` 的 `exitCode: number | null`/`timedOut`/`aborted`/`stdout: CollectedOutput`/`stderr: CollectedOutput`。`scripts/verify-service-injects.mjs` 补上插件侧的那一半：`lib/**`（注释剥离后）出现 `shell.run(`/`shell.start(` 即失败并定位到行，同时断言扫描非空且确实存在 `shell.execute(` 调用点。负样本实测：把 `dsh-v0.1.5-rc.2` 的 `index.ts`/`types.ts` 当 `DSH_CHECKOUT` 时新探针逐条报红，临时插入一个 `shell.run(spec)` 文件时 `verify-service-injects` 报红。
- **两条 shell 路径的命令现在按"调用会话"的沙箱策略围栏**（新增 `lib/shell-policy.js`，`lib/workflow-engine.js:runShell`、`lib/project-hooks.js:runEvent` 共用）：此前 `shell.resolve({ command, workdir, timeoutMs, signal })` **不带 `sandboxPolicy`**，而围栏型执行器在缺省时会 `this.ctx.sandboxPolicy.resolve()`——**不带 session**（`packages/shell/pwsh-sandbox/src/index.ts:93`），也就是把**调用会话**的 `read-only`/`workspace-write` 覆盖丢掉、只剩部署默认：用户把会话切成只读，工作流脚本照样拿到 workspace-write。新的解析器照抄工具层（`packages/shell/tool-bash/src/index.ts:215-221`）的三条：围栏型执行器（`shell.sandboxMode !== undefined`）**必须有** `ctx.sandboxPolicy`，缺了就不是"无沙箱"而是"拒绝执行"（`docs/subsystems/sandbox.md` 的 "silent unconfined passthrough is never legal for a confined policy"）——项目 hooks 记一条告警后跳过本次事件（不让一个部署配置问题打断整个 turn），工作流 `shell()` 抛给脚本；非围栏型执行器不伪造 policy 字段；每次执行按 `{ session }` 现解析。
- **审批（`ctx.approval`）刻意不接在这两条路径上**，README 中英的"受宿主审批与沙箱策略约束"改成事实描述：dsh 只在调用方要**放宽**既定策略时问审批（bash 工具的 `sandbox_permissions` 升级通道），普通受限命令不问；而 `never` 策略——`danger-full-access` 部署下的默认——确定性地答 `rejected`，逐次询审批只会让恰好授权了全权的部署跑不动。本插件没有放宽沙箱的通道，所以也没有审批入口；顺带把 `node:vm` realm 不是安全边界这句写进 README（它本来就写在代码注释里）。这条同时补了 8 条接缝探针（`ShellExecRequest.sandboxPolicy`、`SandboxPolicyRequest` 的 `session?`、`resolve(request = {})` 的 agentless 回退、`session?.header.cwd ?? this.workspaceRoot`、工具层的按会话解析与"围栏型执行器缺 `ctx.sandboxPolicy` 就报错"、`pwsh-sandbox` 的 session-less 回退、`sandboxMode` getter；探针 127 → 142）与两个套件的 6 条行为断言（policy 确实带着 calling session 进 spec、缺服务时项目 hooks 跳过 / 工作流抛错、非围栏执行器不伪造字段）。沙箱这三条契约自 0.1.5-rc.2 起就稳定，所以负样本改用**合成漂移**：把上述 6 处逐一改坏后，6 条探针逐条报红并指名漂移行。
- **`smoke:real-host` 步骤 7 的 CDP 端口发现兼容 Edge**（`scripts/smoke-real-host.mjs:441-472`）：原来只从浏览器 stderr 抓 `DevTools listening on ws://…`，而这台机器上的 Edge 什么都不打印（实测 stderr 为空），只把端口写进 `<user-data-dir>/DevToolsActivePort`——浏览器完全健康，却让冒烟在 23/24 挂住。现在每次轮询回退读该文件首行，且只在**成功取到 page target 之后**才锁定端口，半写的行不会把错误端口钉到截止时间；抓到即回到 24/24。
- **realm 边界：宿主对象不再进 realm**（`lib/workflow-engine.js:REALM_FACADE_SOURCE` + `makeHostBridge`）：此前 realm 内每个值的**宿主原型链**都是通的——`args`、`agent()`/`shell()` 的返回值、`parallel()`/`pipeline()` 的数组、以及 rejection 里的宿主 `Error`，脚本用 `value.constructor.constructor('return process')()` 一步就能拿回宿主 `process`（`args.constructor` 是宿主 `Object`，`.constructor` 就是宿主 `Function`）。现在宿主侧只有**一个**对象进 realm（`host` 桥，只活在 realm 闭包里、脚本拿不到），它只回 **JSON 文本**，realm 内 `JSON.parse` 重建；业务错误也折进文本，桥自身的 rejection 在 realm 内重抛 realm 的 `Error`。负样本：用**同一段探针**跑旧接线（宿主对象直传）会打印 `{"fromArgs":"ESCAPED","fromAgent":"ESCAPED"}`，新接线则既不 `ESCAPED` 也不 `HOST-PROTOTYPE`，且 `args` / 结构化 `agent()` 结果 / `parallel()` 扇出仍是可用数据（`verify-workflow-engine` 的 3 组新断言）。
- **同步前缀有预算：一行 `while(true){}` 不再冻结宿主**（`lib/workflow-engine.js:run()` 的带超时调用 + `DEFAULT_SYNC_TIMEOUT_MS`）：async 函数体在首个 `await` 之前是同步执行的，那种死循环会占住唯一的事件循环——run 级 abort 与 eval 的 `Promise.race` 都靠定时器，永远排不上（`workflow-runs` 的 `stop()` 10s 预算同样落不了地）。现在**声明与调用都在 vm 内带 `timeout` 执行**（实测 V8 终止会抛 `ERR_SCRIPT_EXECUTION_TIMEOUT`，且 isolate 之后仍可用），并转成一句具名错误；`evalSnippet` 用调用方的 `timeoutMs` 作同一预算，后台运行取 30s（`createRunner` 的 `syncTimeoutMs` 可覆盖）。首个 `await` **之后**的挂起不受此保护——那时事件循环是自由的，仍由 abort / 硬超时负责，这点在注释与文档里写清楚。
- **对模型的工具描述与三份文档改成事实**（`lib/workflow-tools.js`、`README.md`、`README.en.md`、`docs/COMPAT.md`、`lib/index.js`）：`workflow_admin` 的描述原本写着 "require/import/fs/network/process globals are unreachable … it is not a hard security boundary"，前半句现在是**靠 JSON 桥兑现的**、不是 realm 全局的副作用，后半句留着但补上了真正的权力边界——脚本与宿主同进程同信任级、真正的能力是 `agent()`/`shell()`（后者跑真实宿主命令），"treat a workflow script exactly as you would treat shell access"。README 中英同步（`受限沙箱执行` 这类措辞一并去掉）。
- **项目作用域的 `workspacePath` 不再能指向任意目录**（新增 `lib/workspace-path.js`；`lib/workflow-library.js`、`lib/workflow-tools.js` 接线）：工作库把项目作用域落在 `<workspacePath>/.dsh/workflows/`，而 `workspacePath` 在两个入口是**不可信输入**——模型调 `workflow_admin` 时传的参数，以及浏览器 RPC 的 `spec.workspacePath`。此前 `join()` + `mkdirSync(recursive)` 直接照做，于是一句提示注入就能在任意目录建树并写入任意内容的 JSON，`delete_saved` 还能在任意路径 `unlink`。现在两层闸门：**形状**（必须是已存在的绝对目录、不能是文件系统根，返回 realpath）在库内每次项目作用域操作上强制；**信任**（只能是**调用会话自己的树**或**本 dsh 实例已知的工作区**，复用 `cwdInKnownWorkspaces`）在两个不可信入口上强制——来源决定信任，所以宿主给的 session cwd 照旧直接通过（CLI / headless 没有 workspace registry 也还能用）。另外 `<workspace>/.dsh` 若本身是指向项目外的符号链接/junction（克隆来的仓库可以带一个），`projectWorkflowsDir()` 在 `mkdir` 之前就拒绝，`ensureDir` 之后再按 realpath 复核一次。`workflow-command` 的斜杠命令传的是会话自己的 cwd，路径不变。
- **`jsonSafeValue` 不再把"共享但无环"当成循环引用**（`lib/workflow-engine.js`）：`seen` 从"访问过集合"改成**祖先栈**（递归返回时 `seen.delete(value)`）。此前 `const x = { a: 1 }; return { p: x, q: x }` 这种完全可 JSON 化的 DAG 结果会被判成 `circular reference` 让运行 errored；真环（`x.self = x`）照旧抛错，两种形状现在各有断言。

### Security（按契合度审查的收口：密钥面 / 进程 / webhook / 删除 / 安装）

- **密钥不再回传浏览器**（新增 `lib/secret-fields.js`；`lib/index.js` 的 MCP 编辑路径、`lib/subagent-admin.js` 的通用 CLI 后端）：`mcpAdmin/list` 此前把 MCP 条目的 `env` / `headers` **值**连同整段 YAML 原文（`raw`）一起发给浏览器——那里正是第三方 API Key 的位置，而同仓库的 webhook secret 与 web-search 的 `kind: 'secret'` 早就只回键名。现在两处都只回**键名 + 空值**（`raw` 直接删掉），写入侧按"空值即沿用已存值、缺键即删除"合并（`inheritSecretMap`），与 webhook 的既有契约一致。顺带修掉一个**数据丢失 bug**：通用 CLI 后端的面板从不发送 `env`，而旧代码 `env: rawConfig.env !== undefined ? … : {}` 于是在每次保存时静默清空已存的环境变量——现在缺字段即整体沿用。
- **审计脱敏改成"键名 + 值形态"双通道，并把台账收紧到 0600**（`lib/audit-log.js`）：旧的 `SENSITIVE_KEY` 匹配 `apikey`/`api_key` 却匹配不到 MCP header 实际使用的 **`x-api-key`**（DeepSeek 自家 web-search provider 就发这个头），于是真密钥明文入库；自由文本字段（`command` / `args` / `promptTemplate`）里的 `Bearer sk-…`、`ghp_…`、JWT、URL userinfo 也一样。现在密钥键正则覆盖连字符变体，且**每个字符串叶子**都过一遍值形态白名单（`redactSecretShapes`，导出供测试），rejection 的 `error` 文本同样过。落盘 `mode: 0o600`（父目录 `0o700`），并对已存在的旧文件做一次性收紧（`mode` 只在创建时生效）。
- **插件自有存储统一 0600**（`lib/patch-utils.js` 新增 `chmodPrivate()`）：profile patch 及其 `.dsh-admin.bak`、hooks.json、cron 存储、工作流 journal 与 saved 库、webhook 历史/去重 sidecar、subagent 自管的 patch 写入与备份、subagent journal——这些文件里都会出现操作者写进去的凭据或自由文本。rename 会把临时文件的 mode 带到目标，所以写临时文件时给 `mode: 0o600` 即可；`copyFileSync` 做的备份会继承源文件权限，故显式收紧。
- **进程管理不再阻塞宿主**（`lib/mcp-probe.js` 的 `killProcessTree`、`lib/subagent-admin.js` 的 npm 安装、新增 `lib/run-command.js`）：①`killProcessTree` 原来用 `spawnSync('taskkill', …, { timeout: 5000 })`，**同步冻结事件循环最长 5 秒**——恰好发生在"进程树卡死所以需要杀它"的场景；现在是异步 spawn（失败仍回落直接 SIGKILL），并且 `pid` 非法时绝不误杀。②`npm install -g` 原来用 `exec` 的内置 timeout，Windows 上只杀掉直接子进程，`npm`/`node` 孙进程继续写全局前缀；现在 `spawn` + 自己的预算 + `killProcessTree`，输出只留有界尾巴。③`runGit` 只读 stdout：git 往 stderr 写满管道缓冲时会阻塞到超时，表现为"文件变更小组件一直没有数据"；新的 `runCommandCaptured()` **两个流都排空**（stdout 有上限，stderr 只留尾巴）。
- **webhook 限速与审计同时收口**（`lib/webhook-triggers.js`）：限速桶此前是 `caller ?? 'unknown'`——传输层报不出对端地址时所有人共用一个桶，于是一个攻击者就能把别人的投递全部打成 429。现在**请求预算按连接**分桶（`WeakMap` 记连接身份），**认证失败预算**另加一个共享的匿名桶（否则"每次猜都用新连接"等于关掉暴力破解刹车）；封锁期内**出示正确 secret 仍然放行并解除封锁**（刹车针对猜测，不针对操作者自己的集成），错误 secret 在封锁期仍答 429（不给出可区分的信息）。两个上报 `Set` 随窗口滚动清空，每个窗口最多写 `WEBHOOK_AUTH_HISTORY_ROWS_PER_WINDOW = 10` 条拒绝历史（每条历史都是一次**整文件重写**），日志行照旧每来源一条。
- **会话日志的递归删除先验身**（`lib/index.js` 的 `assertRemovableSessionDir`）：删除路径是**推导**出来的（持久化 seam 没有 delete/path API），所以删之前必须确认它是**真实目录**且 realpath 仍在 sessions 根内——`lstat` 判符号链接/junction（递归删除会作用到链接目标）、非目录、或解析到根外，一律拒绝并给出原因。宿主侧不加 `ctx.approval`：审批只在打开的 turn 内合法，面板删除发生在 turn 之外，逐次询问只会把删除整体堵死；双层 UI 确认与这条路径校验是这里的门禁。
- **pnpm 安装的生命周期脚本由部署方决定**（`lib/index.js` 新增受校验键 `installScripts`）：`allow`（默认，与 `dsh plugin add` 行为一致，不让既有 profile 悄悄改变）/ `local-only`（只有本机路径与 `file:`/`link:` 规格可跑脚本，registry / git / URL 一律 `--ignore-scripts`）/ `deny`（一律忽略）；写错值挂载期报错。同时 pnpm 子进程剔除 `DSH_*`（宿主内部状态），其余环境**刻意保留**——私有 registry 可能就靠环境里的凭据，一并剔除会把"能装"变成看起来像网络故障的 401。README 的中英配置表同步补上这一行，并顺手修正了原来写错的键数（实际 16 可调 + 14 直通 = 30，文档一直写 25 / 14 / 11）。

### Fixed（轻微项：正确性 / 可读性 / 文案）

- **子智能体的样式表补上归属标记**（`src/client/styles.js:injectSaStyles`）：另外三个注入器都会写 `data-plugin` / `data-plugin-css`，只有它没写。客户端模块系统会**认领**任何未标记的 `<style>` 并归给下一个 materialize 的插件，那个插件卸载时把它删掉——而 `injectSaStyles()` 只在面板 chunk 加载时跑一次（语言切换也不会重跑 `configure()`），于是"子智能体"面板会**永久丢掉样式**，必须刷新页面。现在与其余三处一致。
- **深色模式白底白字**：`--dsw-alias-bg-elevated` **不是 dsh 主题里的令牌**（真实的是 `--dsw-alias-bg-layer-1/2/3`；全仓 grep 无声明），所以 16 处都在吃各自的字面回退——其中 `<select option>` 与 Picker 列表的回退是 `#fff`、提示条是 `rgba(245,245,250,0.5)`，而文字用的是深色下近白的 `--dsw-alias-label-primary`。改为真正的 raised-surface 令牌 `--dsw-alias-bg-layer-2`（浅色下与原来等价；深色下从"白底白字"变成正确的浮层面）。另有一处把令牌拼成了 `--dsh-alias-`，一并修掉。
- **英文界面不再漏中文标点**：批量失败摘要、工具列表、会话统计、目录提示等处把 `'，'`/`'；'`/`'、'`/`'（'`/`'）'` 当作**裸字面量**拼接，于是英文 locale 下会出现「，」「（…）」这类字符（`verify-i18n` 只看字典值里的 CJK，看不见调用点）。24 处改为 `dshT('，')` 之类的字典键，并在英文表里补上 `", "` / `"; "` / `", "` / `" ("` / `")"`。
- **面板 chunk 加载失败现在会说出来，并且能重试**（`src/client/impl.js:lazyPanel`）：失败只写在模块变量 `panelsError` 上，而没有任何 `setState`，所以 chunk 404（升级后命中 immutable 缓存的旧 `client.js`、dev server 重启、CSP 拦截）会让**所有面板永远停在「加载面板…」**，既没有错误也没有重试入口——注释里承诺的 "surface inside the placeholder" 从未成立。现在失败入 state（含"本宿主不提供 chunk"那条），并带一个「重试」按钮。
- **工作流运行列表的轮询会退避**（`src/client/panels.js:schedulePoll`）：成功与失败都按固定 2s 重排，接口不可用时就是每秒半次的永久重试；现在失败按 2s→4s→…→30s 封顶退避，成功即复位。顺带补上 `openRun` 的失败分支：`getRun` 传输失败时详情卡只在 `runDetail` 有值才渲染，此前表现为"点了没反应"+ 一个未处理的 rejection。
- **时区标签**（`src/client/panels.js:tzLabel`）：`-getTimezoneOffset()/60` 本身带符号，却又按符号再拼一次，于是纽约显示 `GMT--5`；半小时时区显示 `GMT+5.5`。现在输出 `GMT+8` / `GMT-5` / `GMT+5:30`。
- **计数进位**（`src/client/panels.js` 的 `formatCount`）：999999 走 `k` 分支四舍五入成 `1000k`；现在 ≥999950 进位到 `M`。
- **webhook 的 JSON ack 声明成 JSON**：`respond()` 一律发 `text/plain`，而四个 202 分支的 body 都是 `JSON.stringify(...)`——按 JSON 解析回执的投递方会失败，与处理函数自身要求请求必须是 `application/json` 的严格姿态也不一致。
- **MCP 探针的上限按字节而不是 UTF-16 code unit**（`lib/mcp-probe.js`）：`stdout.length` 数的是 code unit，含 CJK/emoji 的响应能放到约 1MB 才触发一个自称 "256 KiB" 的上限；现在按 chunk 累计 `Buffer.byteLength`。
- **死代码清理**：`usage-ledger` 里 `let changed = before !== byId.size`（两行之间没有任何可能改变 `byId` 的语句，恒为 false）；`workflow-engine` 的 `stepCache`（`createRunner` 导出、无人读写，上层 runs 有自己的缓存）；`session-export` 里在 `data === null` 分支上读 `data.text` 的不可达表达式（`data && data.text` 在同一分支恒为 null）。`cron-admin` 的 `lastFiredAt` 现在随任务删除一起清（此前反复 create/delete 会无界增长）。
- **`handleCapture` 的降级形状补齐**（`lib/index.js`）：文档承诺"没有 agents 服务时在线关闭优雅降级、绝不崩"，但降级对象没有 `delete`/`size`，而 `closeSession` 会调用它——`sessions` 在而 `agents` 缺失/变形的部署会在无关分支上抛 TypeError。现在两个分支形状一致。
- **peer-compat 只缓存正结果**：解析失败得到的 `null` 也被钉死在整个进程生命周期里，一次瞬时失败（checkout 还没构建、manifest 一时读不到）就会把装后兼容性检查永久变成"未检查"。现在只有真正解析出版本才置 `cacheResolved`。
- **`rpc-manifest` 的注释与实现对齐**：`jsonParam` 的文档块写着"任意参数都可缺省"（src-json 时代的语义），与同文件顶部的严格 arity 契约相反、也与实现相反；改为"`acceptsUndefined` 是唯一的缺省途径"。
- **出口形状**：`lib/index.js` 补上函数插件约定的命名导出 `name`（`apply`/`inject`/`Config` 本来就有；缺 `name` 会让 fiber 与日志前缀失去插件标识）。

> **本批明确不做**（都需要"看一眼"而不是机械改，留作后续）：
> - 那五个**未声明的伪令牌**已于 `[Unreleased]` 处理完（29 处，全在 `src/client/panels.js`；其中 `btnStyle` 的"填充位吃了描边令牌"一并按注释对齐，渲染不变）。当时判断为"各有 7–16 处、需要逐屏目视"，实测范围收窄到两个未迁移面板 + 四个共享样式助手，浅色近似等价。
> - 圆角/发丝线/阴影与 `docs/web-styling.md` 的偏差（26 处 `1px` 边框、8 处 `12px` 圆角、卡片阴影）属于一次视觉规约对齐，不是单点修复。**注：`docs/web-styling.md` 至今不在仓库里**（只有本条与 `IMPROVEMENT-PLAN.md` 引用它），当前测试全绿口径下 `styles.js` 的 `1px` 边框 30 处、`12px` 圆角 8 处，而字面色 `rgba()` 有 137 处 —— 真实待改面是"所有带字面色的边框与圆角"，且零视觉回归基建（无截图测试），改完无法自证。**先补规约文档/令牌对照表，再按它改**，否则这条只是换一批字面值。
> - **客户端 sourcemap 加不了**：宿主的 chunk 路由只服务 `client*.js`（`CLIENT_CHUNK` 文法），`.map` 取不回来；要它先得宿主支持，否则只是多发布一个没人能取的文件。（已核对真实 checkout：`packages/client/modules/src/index.ts` 与 `src/client/system.ts` 的 `CLIENT_CHUNK = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/` —— `.map` 不匹配。）
> - 设置弹窗导航图标的注入仍靠 `MutationObserver` + **按本地化标签文本反查**（`impl.js:setupSettingsNavIcons`）。原写"改成官方 slot 需要重做那段 UI 接线"，**这个说法不准**：宿主侧根本没有这条通道，不是接线方式问题。三个事实——`ui-settings-general` 的 `navIcon(id)` 是**硬编码 6 个官方 id 的 if 链**（其余一律回落齿轮 `IconSettingsOutlineMedium`）、行投影 `SettingsSectionRow` 只有 `id`/`order`/`label`、`ui-slots` 的 `ErasedOptions` **没有 `icon` 成员** —— 合起来说明：插件注册的 section 无论怎么写，导航行都只画齿轮。**这是上游依赖，本仓无解**；除非放弃自定义图标接受统一齿轮（那反而是"减少脆弱耦合"的正解，属产品取舍）。

### Changed（行为变化）

- **同步前缀超预算的脚本现在失败，而不是把宿主卡住**：默认 30s（`eval` 为调用方给的 `timeoutMs`，默认 5s）。真要在脚本里做大计算，就把它放到 `await` 之后（或交给 `agent()`/`shell()`）；错误信息直接这么写。旧行为不是"慢"，是**整个宿主停摆**（所有会话、面板、定时器一起卡死，只能杀进程）。
- **项目作用域的工作库要求项目根已经存在**：库不再为一个不存在的 `workspacePath` 造目录（那正是 S2 的写入原语）。真实调用里项目根就是会话的 cwd 或用户注册的工作区，永远存在；只有"指一个还没建的路径"会失败，错误信息里写明。
- `log()` / `phase()` / `report()` 现在返回一个 promise（此前返回 `undefined`）：它们经同一条 JSON 桥走，语义仍是"记进度、不阻塞"，只是不再同步返回。不 `await` 也不会有副作用。
- `<realm 桥>` 只为 JSON 值：一个脚本在 `parallel()` 的 thunk 里返回带环的对象时，桥会把它折成 `{ ok: false, error: 'Converting circular structure to JSON' }` 让脚本自己 catch，而不是把宿主拖进 `JSON.stringify` 的异常里。

## [1.25.5] - 2026-09-28

按契合度审查的优先级收口：文档与实现同源、G1 接缝收敛、交付历史去写放大、工作流缓存键、用量台账跨进程写。

### Fixed（先证伪再动手的：上一轮审查里有两条"扣分"其实不存在）

- **Phase D2 其实早已落地**，`docs/COMPAT.md` 却仍写着"无 schema / `schemas` 为空 / Phase D 待补"：实际是 87 个 wire 挂 `mode:strict`、`lib/rpc-schema.js` 零依赖手写 7 个 schema、`RPC_OPTIONAL_WIRES` 把 82/5 收紧为 81/6 必填。文档改成事实并补上校验现状（键集、schema 名、必填/可选拆分），基线从手抄的 `HEAD 477b4f4` 改为 CI 真正 pin 的 tag，探针条数改为"以 `integration-check` 实际输出为准"（93/112/124 是历史快照，写死必然与 HEAD 漂移）。

### Changed（行为变化）

- **工作流 step 缓存键纳入语义 opts**（`lib/workflow-engine.js:stepFingerprint`，`workflow-admin` 的 amend/resume 行为随之变化）：旧键只有 `站点:kind:sha256(prompt)`，于是"只把 `opts.provider` 从 A 换成 B、脚本一个字不改"的 amend 会命中缓存，把**上一个模型**的结果当成这次运行的结果报出来——那不是省一次调用，是给了错的值。新键为 `站点:kind:sha256(prompt + 语义 opts)`，其中语义 opts 只取 `agent()` 的 `provider`/`model`/`schema` 与 `shell()` 的 `workdir`/`timeoutMs`（`label` 之类展示字段不进键，改个显示名不该重花一次子代理调用；`args` 也不进键——脚本用它拼出的 prompt 变了哈希自然变）。比较材料走新增的 `canonicalJson()`（键排序，循环引用与 BigInt 有兜底），所以同一份 schema 换种写法仍是同一个键。**升级后第一次 amend 会从旧 journal 全部落空（步骤重跑）**，方向是多花调用而不是复用错值；README 中英 + `workflow_admin` 工具描述同步改成事实。`verify-workflow-engine.mjs` 补 3 组断言（语义 opts 进键、键序无关/展示字段忽略、非对象与 BigInt 不抛）。
- **交付历史与投递去重拆成两个 sidecar**（`lib/webhook-triggers.js`）：合并文件每次投递被**整份**重写两遍（先落去重集、动作后再落历史行），于是 200 条历史 + 512 条去重合成一份、约 1400 条 JSON 的同步 I/O 走两次，而 `webhookHistoryCap` 还会放大去重写的成本。现在 `webhook-history.json` 只装历史环，去重集搬到派生路径 `webhook-history.seen.json`（新导出 `seenPathFor()`；**派生而非新增 config 键**，25 键的配置面与 `host-check` 的键集断言不变，迁移 `webhookHistoryPath` 的部署自动一起搬）。每个"更新版本的文件"降级也各自独立（`readSeenFile` 带自己的 `newer`），老版本留下的合并文件仍可读：挂载时把内联的 `seen` 先写进新文件，在任何一次历史写丢掉那个键之前，升级不会遗忘已认领的投递 id。`verify-webhook-triggers.mjs` 补 3 项（拆分后的双文件内容、老文件迁移、路径派生规则）。
- **用量台账的读-改-写移进跨进程锁**（`lib/usage-ledger.js:persist`）：此前串行队列只管本进程，两个 dsh 实例共用一个 `$DSH_HOME` 时各自从自己的镜像合并、然后整份替换文件，后写的把先写的行静默抹掉。现在是**锁内读-合并-替换**：文件在临界区里重读，与本进程镜像取并集（新增导出 `unionUsageEntries()`，镜像优先——它是"文件 + 本进程读数"派生出来的更新一份）再合并写回，因此另一个实例的行得以保留、本进程还没落盘的行也不会被挤掉。锁是同步的（`Atomics.wait`），所以读/合并/写都在同一个同步回调里，合并基因此是"文件 ∪ 镜像"而不是一次 await 的实时读。"没学到新东西就不写"的短路保留在更外层：预判合并未变化时连 `enqueue` 都不进，2000 行的文件不会被一次无变化的刷新重写。`verify-usage-ledger.mjs` 补第 9 项（两个 ledger 共用一个文件 = 第二个写者不丢第一个的行 + 锁已释放）。

### Added（G1：接缝从"两处内联 try"收敛成一个可测的助手）

- **`lib/patch-utils.js:hotApplyFiberConfig(fiber, config)`**：MCP 条目热应用（`lib/index.js:hotApplyMcpEntry`）与 hooks 桥热重启（`lib/command-hook-admin.js:reloadBridge`）此前各写一份 `fiber.update(cfg, true)` + try/catch，能力探测和"需重启"回落文案都只存在于各自模块里。现在两处共用这一个助手，契约明确：**永不抛**，缺 fiber / 没有 `update` / update 拒绝都变成 `{applied:false, reason}`，面板因此不可能在没有接缝时谎报"无需重启/已生效"。`verify-file-lock.mjs` 补一组断言（noSave 恒为 true、配置确实是新配置、三种降级都带重启提示）。
- **`integration-check` 新增 3 条接缝探针**钉住这个仍属内部 API 的通道：`vendor/cordis/src/fiber.ts` 的 `update(config, noSave = false)` 签名、它的"validate→restart"文档语义、以及 **loader 侧消费 `noSave` 的 `internal/update` 钩子**（少了最后这条，`noSave` 会被忽略，一次热应用就会把插件自己写的 patch 行改写掉）。G1 的上游化（公开的 config-patch 热应用 API）仍未落地，但接缝消失现在会先在 `npm test` 里响，而不是静默退化成"每次都需重启"。

## [1.25.4] - 2026-09-27

冒烟再进两步：**写路径**与**真实浏览器**（14 → 28 项，dsh `0.1.7-rc.2` 上约 11–30 秒）。

### Added

- **写路径（步骤 6）**——此前冒烟只读，写入面（F1 锁、原子写、审计、HMR）只在替身 ctx 与假 `DSH_HOME` 上验证过：
  - `cronAdmin/upsert` + `remove` 真的写进一次性 `$DSH_HOME` 的 `cron-tasks.json`，断言磁盘内容加了又删；
  - `pluginAdmin/setEnabled` 在**真实 profile patch** 里写入 / 移除 `disabled: true` 行（走 `mutateProfilePatch` 的锁 + 原子 rename + hot-apply），并用**产品自己的读路径**（`pluginAdmin/list` 的 `disabled` 字段）做往返断言；
  - 两次写都由 `admin-audit.jsonl` 记录（断言两个 action 都在）；
  - 切换目标是**冒烟自己生成的 no-op 插件**（`smoke-toggle-target`，临时目录 + `dsh plugin add link:`）：切换我们自己的行会卸载正在服务这次调用的那个服务，所以不能拿它当靶子。顺带验证了 dsh 插件清单的一个细节——带 `exports` 映射时必须显式导出 `./package.json`，否则 `require.resolve('<name>/package.json')` 抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`，该插件的 bundle patch 就被当成"未声明 bundle patch"。
- **真实浏览器（步骤 7）**——headless Chromium（Edge/Chrome/Chromium 任一，`SMOKE_BROWSER` 可覆盖）+ **原生 CDP**（Node 内置 `WebSocket`，零新依赖）打开真实 shell：
  - 断言页面**无未捕获异常**、设置入口渲染并可点击；
  - 点开后断言**我们自己的 `settings.section` 面板文案**（`用量仪表盘` / `自动化`）出现在 DOM 里 —— 这些文案只存在于我们的 i18n 表，出现即证明客户端 bundle 被真实 shell 执行并挂载了插槽；
  - **踩过的坑写进注释**：侧栏的「插件 / 会话」是 **shell 自带** plugin manager 与会话列表的入口，拿它们当断言会在"我们的 bundle 什么都没渲染"时照样通过（第一版正是如此，已改正，并用改名的伪证锁住）；
  - 缺浏览器时这一步 SKIP；CI 的 `host-smoke` 作业设 `SMOKE_REQUIRE_BROWSER=1` 让缺失变成失败（ubuntu runner 自带 Chrome）。

## [1.25.3] - 2026-09-27

补丁版：把"真实宿主冒烟"从 1 条 RPC 扩到全命名空间，**它第一次跑就抓到一个生产 bug**，另一个静态闸门又抓出 4 处同类潜伏点。

### Fixed

- **`projectAdmin/list` 在真实宿主上必然失败**（1.25.0 起）：`lib/project-hooks.js` 直接读了 `ctx.workspaceRegistry`，而 `workspaceRegistry` **不在**插件的 `inject` 声明里（它是有意不硬依赖的可选服务）。Cordis 的 scope guard 会抛 `cannot get property "workspaceRegistry" without inject`，面板拿到的是 `gateway/internal`。改用 `ctx.get('workspaceRegistry')`（与其它模块一致，缺失时走既有的 fail-closed 分支）。**所有替身 ctx 的检查都看不见它** —— 假 ctx 没有 scope guard，`host-check` / `self-check` / 30 个 `verify-*` 全绿；是新的真实宿主冒烟在第一次调用该端点时抓到的（错误信息前后对比即为证据）。
- **同类的 4 处潜伏点**：`lib/subagent-admin.js` 的 `ctx.get('subprocess') ?? ctx.subprocess` 与三处 `ctx.get?.('agents') ?? ctx.agents` —— 这些回退本意是"服务缺失时降级"，但在 Cordis 下**恰好**在服务缺失/不在 scope 时抛 guard 错误（即回退分支自己想覆盖的那种情况）。现在只保留 `ctx.get(...)`；`typeof ctx.get === 'function'` 的能力守卫保留，因为测试桩可能根本没有 `get`。
- **测试夹具保真**：`verify-project-hooks.mjs` 的桩 ctx 原先把 `workspaceRegistry` 当**属性**暴露 —— 正是生产禁止的那条路径，所以它一直替真实宿主"背了锅"。现在通过 `get('workspaceRegistry')` 提供。

### Added

- **接缝扫描闸门 `verify-service-injects.mjs`**（已进 `npm test`）：静态扫描 `lib/*.js`（排除生成的 client bundle），断言每一处直接的 `ctx.<service>` 读取都在 `inject` 声明里。这类错误**任何替身检查都看不见**，只能靠真实宿主或静态规则；冒烟只覆盖它调用的路径，静态规则覆盖写入路径与冷分支。已双向伪证（把 `ctx.workspaceRegistry` 或 `ctx.agents` 放回去 → 立刻失败并点名文件与行号）。
- **真实宿主冒烟扩到全命名空间**：21 次**只读**调用覆盖 **13/14** 个命名空间（`fsAdmin` 是唯一豁免：它只有 `reveal`，会在宿主上打开文件管理器），并新增一条"没有任何端点撞上 Cordis inject guard"的显式断言。冒烟自身从 11 项增到 **14 项**，dsh `0.1.7-rc.2` 上约 6 秒跑完。
- **真实宿主冒烟（L3）：`npm run smoke:real-host`**（`scripts/smoke-real-host.mjs`，零依赖）。此前所有检查都在替身 ctx / jsdom / 只读源码这一层：能证明契约还在，但证明不了"loader 组出了我们的行、服务却没挂上"、"客户端 bundle 没进模块表"、"网关不认我们的描述符"。这个脚本用**一次性 `DSH_HOME`**（dsh 自带 web 模板生成 profile + `dsh plugin … add link:<repo>` 装本插件）把真实宿主机跑起来，断言四件事：
  1. `--dump-config` 里出现 `- id: plugin-admin / name: dsh-plugin-admin`（宿主读到了我们包里的 `dsh.bundle.patch`）；
  2. Host 打印带 token 的 URL（插件存在时能正常 boot）；
  3. shell 的模块表列出 `plugins/??dsh-plugin-admin/client.js`，且取回的是**我们的字节**（`PluginsSection` 等标记）；
  4. `POST /api/pluginAdmin/list` 经真实网关返回 `ok:true` 且列表里是本插件（服务挂上 + typert 描述符注册 + strict codec 校验都成立），另用畸形信封确认网关回 `gateway/bad-request`。

  实测 dsh `0.1.7-rc.2` 上 **11/11 通过、约 5 秒**；跑完 `finally` 杀进程树并删临时目录，**绝不碰真实 `$DSH_HOME`**（已在真机上核对：你的 `~/.dsh/profiles` 与实时实例不受影响）。它**不进 `npm test`**（需要真实 dsh + 起进程），CI 里作为独立 `host-smoke` 作业（装 pin 住的 dsh，`SMOKE_REQUIRE_DSH=1` 让"缺 CLI"变成失败而不是静默跳过）。`docs/COMPAT.md` 新增「真实宿主冒烟（L3）」一节，README 中英同步。

### Changed

- **补齐"钉得比用到的浅"的 5 条接缝探针**（接缝矩阵 112 → **124 条契约**）：这几条原本有探针或替身，但**没钉住插件真正调用的那个成员**：
  - `slots.inject(key, callback)` 的声明生命周期 —— 声明**不在 `packages/client/ui-slots` 包里**，而由 renderer 组合（`packages/client/ui-renderer/src/client/registry.ts`），所以此前只查 ui-slots 等于整条面板注入路径没人看着；现在钉住"已声明即同步运行、折叠后重跑、返回 disposer"三条语义。
  - `slots.register(options: ErasedOptions, component)` 的签名 + 插件实际传的四个选项键（`name` / `id` / `order` / `inject`）。
  - `commands.register(definition)` 的签名 + `CommandInvocation.agent/rawInput/attachments`（命令钩子的 handler 解构这三个字段，`/workflow` 读 `agent`/`rawInput`）。
  - `sessions.get(id)`（宿主侧的会话存活判定）与客户端 `ISessions.refresh()/refreshProjections()`（删除会话后刷新侧栏）。
  - 逐条伪证：7 个漂移用例全部被捕获（含"改掉 `ErasedOptions.order`"与"改掉 `CommandInvocation.agent`"这类成员级改动），随后 checkout 复原并核对干净。

  顺带确认两件此前只是推测的事：`slots.inject` **确实存在**（dsh 自家 40+ 个客户端插件都在用，只是声明在 renderer），客户端 `sessions.refresh()` **也确实在 `ISessions` 契约里**（`packages/api/session-controller/src/client/contract/sessions.ts:109`）—— 两处都不是"调了不存在的 API"。`docs/COMPAT.md` 接缝表补上这几行并把条数对齐 124。

### Changed

- **补上 7 条零覆盖接缝的探针**（接缝矩阵 95 → **112 条契约**）：这 7 条此前**既无上游探针、也无替身用例** —— 上游改名或挪走时不会有任何一条测试变红，表现为静默失效：
  - `session/created` / `disposed` / `event` / `flush` 四个事件，以及观察者真正读的 `Session.id` / `firstLiveSeq` / `header`（用量台账的实时观察与 drain 时机，`lib/index.js:610-763`）；
  - `llm.listProviders()` / `listModels(provider)` 与 `LlmProviderInfo` / `LlmModelInfo` 两个形状（子代理面板的 provider/model 下拉，缺了退化成空列表）；
  - `storageDomain.get(name)` → `table(name).delete(key)`（删除会话时清 projection cache，否则侧栏残留到刷新）；
  - `subagentModelSelection` 服务键（子代理入口校验里的"模型选择是否可用"）。

  六条新探针**逐条做了伪证**（把上游声明改坏 → 对应契约失败，6/6 捕获，随后 checkout 复原并核对干净），并确认在 pin 与上游 `master` 上都通过。`docs/COMPAT.md` 的接缝表补上这四行并把引用的条数对齐到 112（README 中英与 CI 步骤名一并同步）。

  顺带发现：上游目前**只有 `master` 一个分支，且正停在 pin 的那个提交**（`477b4f42`）—— 所以 CI 的「master 预警行」当下没有额外信号，一旦上游推进它会先响。

## [1.25.2] - 2026-09-27

补丁版：修复「最近一次触发被重复执行」——cron 定时器的重排会在提前 1ms 唤醒时选回**刚跑过的那一次**。

### Fixed

- **cron 任务可被同一个触发点执行两次**（1.25.0/1.25.1 均存在）：`nextOccurrence` 只在"到达或已过"某时刻后才是严格向后 —— 传 `at - 1` 它会返回 `at` 本身（实测：`* * * * *` 传 `at - 1` → `at`，传 `at` → `at + 60_000`）。而定时器提前 1ms 唤醒恰恰是 `FIRE_SLACK_MS` 有意容忍的情形，于是触发后的重排用 `Date.now()` 又把 `at` 选回来，得到一个 ~1ms 的定时器 → **同一个触发点执行两次**（例如同一条 steer 消息发两遍）。修法两层：
  1. `arm(task, firedAt)` 在触发后从"**严格晚于**刚跑过的 `at`"重排（`max(now, firedAt + 1)`），从源头消除重复重排；
  2. `fire()` 增加"每个触发点只执行一次"的守卫（按 taskId 记录已服务的 occurrence），任何残留的、指向同一触发点的定时器都不会再执行一次动作 —— 与既有的 orphan-timer 防护同一类问题的上一层。

  这是 1.25.1 在 windows-latest 上 `✗ runNow on an armed task leaves no orphan timer … 3 !== 2` 的真正原因（此前误判为等待预算过紧）。新增**确定性**回归用例：把时钟钉在 `at - 1` 唤醒定时器，断言重排指向下一个边界、且同一触发点的第二个定时器被抑制；两层各自都做了伪证。

## [1.25.1] - 2026-09-27

补丁版：修复 1.25.0 引入的锁缺陷（在 Windows 双实例争用同一存储锁时必现），并补上 CI 失败的可诊断性。

### Fixed

- **`withFileLock` 把 Windows 上的非 `EEXIST` 竞争误判成致命错误**（1.25.0 里就存在的真实缺陷，被新的跨进程用例触发）：`open(lock, 'wx')` 在另一个进程正创建/删除锁文件时，Windows 会报 `EPERM` / `EACCES` / `EBUSY`，而不只是 `EEXIST`；原实现只放行 `EEXIST`，其余直接抛出 —— 表现是 `scripts/verify-cron-admin.mjs exited 1`、异常带 `path: '…cron-tasks.json.dsh-admin.lock'`（windows-latest / Node 22 一腿）。现在四种码都视为"有人持锁"而继续等待（`ENOSPC` / `EISDIR` / `EROFS` 等仍照抛），判定抽成 `isLockContention()` 并有单测覆盖两个方向；顺带把"open 成功但写 pid 失败"留下的半锁自行清理，不再让下一个调用者白等一个 stale 窗口。
- **`verify-cron-admin` 的分钟边界等待预算过紧**（70s → 150s）：该断言在 `check()` 开始真正 `await` 异步体之后才被强制执行，而 70s 只给"下一分钟边界（≤60s）+ 定时器延迟"留 10s 余量，负载高的 2 核 runner 上偏紧。两处等待一并放宽（真正导致那次转红的是上面那条锁缺陷）。

### Changed

- **CI 失败现在会自报是哪个脚本、哪条断言**：发布任务的日志需要 admin 权限才能读（REST 日志接口无权限返回 403），而 `::error::` 行会被 GitHub 变成**注解**、公开仓库可匿名读取。`ci.yml` / `release.yml` 的门禁步骤加上 `NODE_OPTIONS=--import=./scripts/lib/ci-failure-annotation.mjs`：预载保留 stderr 尾部，进程非零退出时把"脚本路径 + 最后几行"重新发成注解。30 多个脚本零改动（19 个各有自己的失败输出形状），本地只是多几行文本 —— **上面那条锁缺陷正是靠它第一次跑就定位到脚本与锁文件路径的**。

## [1.25.0] - 2026-09-27

### Added（收尾批次：审计、并发写与质量门）

- **`.oxlintrc.json`（lint 策略落地）**：两个**生成产物**（`lib/client.js` / `lib/client.panels.js`）不再被 lint；`lib/**`（随包发布的宿主半）把 `no-unused-vars` / `no-useless-escape` 提为 **error**，`src/client/**` 与 `scripts/**` 保持 warning（客户端是 9k 行 React 树、改它要重建 470KB 产物；验证脚本保留可读性辅助）。首次收紧即清掉宿主半的真实死代码：4 个未用导入、`jobs`、3 个死常量 `RUN_*_PARAMS`、未用的 `stepFingerprint` / `SERVICE_KEY`、死函数 `lastDayOfMonth`、`toolCount`（含 2 处赋值）、3 处多余转义。lint 从 207 warning 降到 **145 warning / 0 error**。
- **CI 接缝探测新增一条**：读 dsh 的 `packages/client/ui-primitives/src/index.ts` 导出表，断言**浏览器半真正 import 的每个官方原子**都在其中（93 → 95 条契约）。这是替身桩看不到的一类漂移：原子改名后 bundle 会在加载时 "missed the module table" 整包失败。
- **`workflowAdmin` 纳入审计**（Phase F3 收口）：`startRun` / `stopRun` / `amendRun` / `resumeRun` / `answerRun` / `saveSaved` / `deleteSaved` / `runSaved` 进 trail —— 工作流能执行 `shell` 步骤，"谁启动的、什么时候"值得留痕。`listRuns` / `getRun` / `listSaved` / `getSaved` 是读路径，不进。
  这些动词**没有 `ok` 字段**（失败形态分别是 `{ id: null, error }`、非空 `diagnostics`、`{ answered: false }`、`{ stopped: false }`），通用"非 `ok:false` 即成功"的读法会把失败的启动记成成功，因此 `auditService` 新增可选的 `okOf`，由 `workflowAuditOk` 提供这个命名空间的读法。agent 侧入口（`workflow_admin` 工具、`/workflow` 命令）直接走 registry/library、不经过 RPC 服务面，仍由 run journal 记录。
- **`cron-tasks.json` 与 `webhook-triggers.json` 的读-改-写进锁**（F1/F2 扩展）：两个 dsh 实例同写一个 profile 时不再"各读、各改、各写"（后写者覆盖前者的任务/规则）。`mutateTasksStore` / `mutateRulesStore` 把「守卫读 + 校验 + 原子写」放进同一个跨进程锁，校验看到的 id 集/规则集就是写入替换的那一份。`docs/COMPAT.md` 新增「已知边界（并发写）」把仍有 ⚠️ 的存储逐条列清。
- **`LICENSE`（MIT 正文）**：此前 `package.json` 声明 MIT 但仓库没有许可文件，发布出去的 tarball 也就没有正文。

### Changed（收尾批次）

- **`esbuild` 改为可选 peer**（`peerDependenciesMeta.optional: true`）：代码本来就是"缺 peer 时给出明确诊断"的降级路径，声明为必需会让 npm 7+/pnpm 为每个消费者自动安装约 10MB。README 中英同步改成"可选；CI 用 `^0.28` 验证"。
- **`types/` 的两处准确性**：`dsh-client-ui-primitives.d.ts` 不再 `import type { ComponentType } from 'react'`（react 无类型，那行等于 `any` 却看着像真契约），改用本地结构类型并注明"启用 `@types/react` 是全客户端树的独立迁移"；`dsh-seams.d.ts` 的 `DshAgentPresets` 补上实际调用的 `list` / `resolve` / `serviceFor` / `defaultId` / `selectionPolicy`（原声明描述的是一个不存在的服务），文件头写明**哪些是强制的**（host-check / integration-check 探针）**哪些只是文档**。
- **`docs/COMPAT.md`「已知边界（并发写）」补齐两条易误判项**：交付历史一次投递最多整文件重写两次（先落去重集、再落历史行，都是有意为之，因此 `webhookHistoryCap` 建议 ≤ 1000）；`withFileLock` 是**失败开放**的（等 3 秒拿不到锁就照写，宁丢一次更新也不拒绝用户操作，原子 rename 仍保证不撕裂）。

### Fixed（收尾批次）

- **换行规则与产物校验的冲突（本版引入、CI 上必现）**：`.gitattributes` 的 `*.js text eol=crlf` 也命中了两个**生成的 bundle**，而 `build-client --check` 是拿磁盘上的文件与 esbuild 输出**逐字节**比对（esbuild 恒输出 LF）——于是**每一次全新 clone**（即 CI 的每一腿）都判定 "STALE" 并中断整个门禁；开发机上因为工作副本还是旧的 LF 反而看不出来。修法是两处：`.gitattributes` 把 `lib/client.js` / `lib/client.panels.js` 显式钉成 `eol=lf`（后出现的规则胜出），`build-client --check` 再把 CRLF 归一化后比对（这样编辑器重写文件也不会因换行而误报 STALE）。已用"删掉文件 → `git checkout` 重新物化"复现原故障、并验证两处修法各自生效。
- **Release 工作流缺少接缝探针的 checkout**：`integration-check` 在 CI 里没有 checkout 时**拒绝静默跳过**（第一档的改动），而 `release.yml` 从未取过 dsh 源码 —— 于是打 tag 后发布任务在 `npm test` 处就失败，**版本号校验与 `npm publish` 都没轮到**（v1.25.0 首次打 tag 的结果）。现在它和 `ci.yml` 一样先 checkout 固定版本 dsh 并设 `DSH_CHECKOUT`。
- **两处跨进程断言与锁的"失败开放"契约相矛盾**（测试自身的问题，非实现变更）：`withFileLock` 等 3 秒拿不到锁就照写是**有意设计**，而新加的并发写用例却断言"一个都不能丢"，在慢的 CI 机器上（windows-latest / Node 22 一腿）会因此偶发失败。改为允许 ≤2 / ≤1 的损耗并注明理由 —— 去掉锁的对照组仍会丢约一半，检测力不受影响（已重新伪证）。
- **`webhook-history.json` 的 `version` 此前只写不读**：来自更新版本的 sidecar 会被当成空 v1 读入、随后被覆写；`seen` 形状一变，已投递过的 delivery id 会被重新执行。现在读到更高的 `version` 就标记 `newer`：进程内历史环与去重仍工作（best-effort 不变），但**绝不回写**该文件，并告警一次。
- **`looksLikeTs` 的两个漏检**（esbuild 缺失时的降级路径）：`agent<Result>("x")` 与 `const rows: Row[] = []` 此前会被当成纯 JS交给 `new Function()`，报的是难懂语法错误而不是"esbuild 不可用"。补了泛型**调用**与类型注解两条模式（泛型要求首字母大写且后随调用，避免把 `a < B > c` 当类型实参）；该函数已导出并配 19 例断言，其中两个已知误报（注释/字符串里出现 `interface X`）也写进用例 —— 方向保持"保守拒绝、失败可见"。
- **`withFileLock` 的抢占路径不再空转**：抢到（unlink）过期锁后原本**立即**重试，两个进程可以互相抢对方的锁文件打满 CPU；现在退避 5ms + 随机抖动，并把「预算耗尽」的判断挪到抢占**之前**，失败开放照旧生效。另外**半写锁**（`open(…, 'wx')` 与写入 pid 之间的窗口）不再被当作过期锁抢占：250ms 内无主的锁一律等待，避免两个写者同时进入临界区。
- **`verify-cron-admin.mjs` 的异步断言此前在「最后一个注册」时会被静默吞掉**：`check()` 用 `chain.then(body, fail)`，rejected promise 只由**下一个**链节处理，末位失败被 `settle()` 的拒绝处理吞掉 —— 去掉存储锁的伪证因此"通过"了。现在 `check()` 自己 `await` 并计数，异步断言失败必定进 `failures`。
- `lib/webhook-triggers.js` 删除已无调用者的 `persist()`（`saveRule` / `deleteRule` 改走锁内的 `mutateRulesStore`）；`lib/index.js` 删掉 4 个未用导入。

### Changed (breaking)

- **不再支持 dsh 0.1.6**：支持范围收紧为 **dsh ≥ 0.1.7-rc.2**（决策与依据见 `docs/COMPAT.md` 的「版本策略」）。客户端静态引用平台共享模块（`@deepseek-ai/dsh-client-ui-primitives` / `-ui-slots` / `-client-store`）与 `ctx.locale`，0.1.6 的宿主模块表里没有这些 seed —— 缺一项就是**整包加载失败**而非降级。实现里已经没有 0.1.6 的回落分支，本次把口径改成事实。**升级前请先把 dsh 升到 ≥ 0.1.7-rc.2**；CI 也按该范围跑（pin `dsh-v0.1.7-rc.2` + `master` 预警）。
- **Webhook 入站默认只接受本机投递**（Phase F4 引入，本版明确为破坏性默认）：非 loopback 来源、以及**传输层报不出对端地址**的请求一律 403；要收远程投递必须显式开启 `webhookAllowRemote`。README 的端点步骤与 `docs/COMPAT.md` 均已注明。
- **部分管理动作的「拒绝」从返回 `ok:false` 载荷改为抛错**：`webSearchAdmin/uninstall`（`pnpm remove` 失败）、`webSearchAdmin/saveConfig`（未安装的 provider、非标量字段值）。原因是面板把 **RPC 信封**的 `ok` 当成功标志，载荷里的 `ok:false` 过去会被显示成成功 —— 现在这些拒绝会真正报失败。（对直接调 RPC 的调用方，失败形态从载荷变为错误，语义仍是失败。）

### Changed

- `webSearchAdmin/saveConfig.expectedRevision` 由必填改为可选：服务本就把非数字当作「不做版本守卫」，要求必填会让「未来宿主不再回传 revision」变成一个费解的边界错误。契约表随之变为 **87 = 81 必填 + 6 可选**。
- 换行规则写进仓库（新增 `.gitattributes`）：blob 存 LF、检出为 CRLF，并把此前 6 个 CRLF blob（`lib/command-hook-admin|cron-admin|overlay-admin|skills-admin|web-search-admin|webhook-triggers.js`）一次性归一化为 LF —— 纯换行改动，`git diff --ignore-cr-at-eol` 无内容差异。此后普通 `git add` 即可，不再依赖 `core.autocrlf` 的取值。

### Fixed（审查修复：F1 锁的作用域、审计写失败、版本拒读的爆炸半径）

三条都是本次改动**自己引入或声称已解决**的问题，独立复现后修复：

- **F1 的锁没盖住「读」**（`lib/patch-utils.js`）：锁只包住「备份 + rename」，读-改-写整体仍在锁外，两个实例照样各读、各改、各写 —— 正是它声称解决的那个丢失更新。新增 `mutatePatch(patchPath, mutate)` / `mutateProfilePatch(profileDir, mutate)`：**锁住 读 → 变换 → 写**（`mutate` 契约为同步 —— 持跨进程锁时不能 await）。6 个文件、21 处 patch 写入点（index / command-hook / web-search / subagent / webhook / overlay）全部迁到它；`writePatch` 保留给"内容不是读来的"场景，并在文档里写明它保护不了读。
- **固定临时文件名**（新增 `tempPathFor`）：`<目标>.dsh-admin.tmp` 是所有写入共享的，实例 A 的 rename 会把实例 B 刚写的载荷装进去，B 自己的 rename 再抛 `ENOENT`（已复现：`# A-edit` 落成 `# B-edit`，B 报错）。现在每次写入用 `pid.计数器` 唯一名，且临时文件写在**锁内**；同类的固定名（cron/webhook 的 `.wt-tmp`/`.wh-tmp`、台账 `.ul-tmp`、审计与 `package.json` 的 `.dsh-admin.tmp`、subagent 的 `.tmp-subagent-admin`、命令钩子的 `.cha-tmp`、引擎的 `.tmp`）一并换成 `tempPathFor`。
- **rename 的瞬时共享冲突**（新增 `atomicRename`）：Windows 会在文件刚落地时（杀毒/索引器/监视器仍持有句柄）短暂拒绝 rename，随后同一句 rename 立刻成功 —— 本次跑闸门时就撞到过一次（`EPERM ... rename '<patch>.3388.7.dsh-admin.tmp' -> '<patch>'`，同一份代码随后连跑三次全绿）。所有原子替换改走 `atomicRename`：对 `EPERM`/`EACCES`/`EBUSY` 最多重试 5 次（10ms 递增退避），其余 errno 立即上抛（重试是安全的：rename 失败时源文件仍在原地）。
- **审计写失败会改变动作结果**（`lib/audit-log.js`）：`await audit.record(...)` 没有兜错，而 `auditLogPath` 只校验「非空字符串」—— 指向不存在的目录时 `appendFileSync` 抛 ENOENT。已复现「动作已执行、RPC 却报失败」（`cronAdmin/runNow` 会让用户重点一次、任务跑两遍），`.catch` 分支还会再记一次并把原始错误换成审计错误。现在两个分支都吞掉审计自身的失败（动作结果不受影响、原始错误保留），并在写入前 `mkdirSync(dirname, { recursive: true })`。
- **版本拒读在挂载期抛出 → 整个插件挂不上**（`lib/cron-admin.js` / `lib/webhook-triggers.js`）：拒绝读发生在 `readTasksFile`/`readRulesFile` 里，而挂载读路径也走它们，`apply()` 末尾才是 typert 注册 —— 一个 `{"version":2}` 的文件会让 14 个命名空间与所有面板一起消失。现在**写路径的守卫保持 fail-loud**（绝不改写读不懂的文件），挂载 / 文件监听 / 入站请求的读路径降级为空集 + 一条 warn（`isStoreVersionRefusal` 按 `code` 判定，重复的模块实例也能分类）；webhook 端点因此对每次投递回 401，属 fail-closed。
- 回归覆盖：`verify-file-lock` 增 **两个真实子进程并发 mutate 同一 patch 零丢失**（对旧实现会失败，已验证可伪证）与临时文件卫生；`verify-audit-log` 增 **审计写失败不改动作结果**（同样可伪证）与目录自动创建；`verify-store-version` 把「挂载必抛」的旧契约改为「挂载降级 + 写路径仍拒」，并新增 webhook 挂载降级与 `code` 分类断言。

### Fixed（审查第一档：webhook 加固收口、web-search/skills 拒绝语义、参数可选化）

- **入站闸门改为 fail-closed**（`lib/webhook-triggers.js`）：原判定 `caller !== null && !isLoopbackAddress(caller)` 在**传输层报不出对端地址时直接放行** —— 仓库自带的 28 条老测试 `mockReq` 没有 `socket`，全程走的正是这条放行路径。现在只有**证实的 loopback** 才放行（`caller === null` 同样 403），`webhookAllowRemote: true` 是文档化的逃生口；闸门同时挪到方法/Content-Type 检查**之前**，远端扫描器不再拿到 405/415 这种路由存在性信号。老测试的 mock 补上真实 socket（并支持 `remote: null` 复现拒绝路径）。
- **`retry-after` 改为两条预算里更晚的那个**：调用方被请求预算与认证失败预算**同时**约束，而原实现取两个桶里最早的时间戳 —— 一次新请求 + 两次旧失败会告诉客户端"再等 5 秒"，实际封锁还有 55 秒。
- **限速表不再无界增长**：`prune` 排空的桶直接 `delete`（原实现 `set(key, [])` 让每个见过的地址永久留两条），并在跟踪数超过 512 时清扫整窗已排空的键；两个 push 调用点改为重新挂回数组（否则时间戳会推进一个已脱离表外的数组）。新增只读 `trackedCallers()` 供测试钉住回收行为。
- **401/429/封锁留痕**：此前 10 次错密钥投递产生**零日志零历史** —— 封锁要防的攻击在系统里不可观测。现在每个来源、每个窗口**一条日志 + 一条交付历史**（不是每请求一条，否则攻击者能刷爆它触发的日志），认证成功后才重置去重，于是下一次失败会重新上报。
- **`secretMatches` 两个尖角**：`secretMatches('', '')` 不再返回 `true`（"空 secret 授权空猜测"这条只能靠 HTTP 处理器里的一次判断挡住，而 provider 路由不经过它）；非字符串返回 `false` 而不是抛 `TypeError`。
- **runtime 规则回调也拒绝空 secret**：`rule.secret === ''` 原本只在 HTTP 处理器里成立，provider 路由（如 GitHub 桥）直达该回调，旧版本存下的空 secret 规则会照样执行。
- **web-search 三个拒绝语义**：`pnpm remove` 失败不再被吞成 `{ok:true, state:'row-stripped-only'}`（挂载行已删、依赖仍在，面板却报成功）；`patch.size === 0` 的早返回改为**同样受"先安装"前置约束**（此前未挂载的 opt-in provider 空提交也报成功）；非标量字段值被拒（原先 `String({})` 会把字面量 `"[object Object]"` 存成 API key —— RPC 的 `entry` schema 刻意不枚举字段类型，这里是唯一防线）。
- **skills 的完整性语义**：预设作用域"组合不可用"或读失败时返回 `complete: false`（原先返回 `true`，导致"名册完整"与"整层没读到"同时成立；同文件的会话作用域分支早已翻 false）。
- **一个 wire 从必填改回可选**：`webSearchAdmin/saveConfig.expectedRevision`（服务把它当可选：非数字即"不做版本守卫"）。契约表随之变为 **87 = 81 必填 + 6 可选**，`verify-rpc-schema` 的独立期望表同步。
- 四个新增 verify 脚本注册 `process.on('exit')` 清理：断言抛错时不再把临时目录留在 `%TEMP%`。

### Fixed（审查修复：审计覆盖面、D2 闸门、矩阵 SKIP）

- **审计覆盖面与声明不符**：`AUDITED_METHODS` 缺 `webSearchAdmin` 行 —— 该模块已把 recorder 交给 `auditService`，但包装器在缺行时**静默原样返回**，于是 `install`/`uninstall`/`setActive`/`saveConfig`（含 API key 写入）一条都不落盘，而 CHANGELOG 声称已接入。反向也有一处：`workspaceAdmin` / `subagentAdmin` 两行是**死配置**（`apply*` 从未收到 recorder），`overlayAdmin/searchEnable`（改写启动关键的 profile patch）根本没接。现在：补 `webSearchAdmin` / `overlayAdmin` 两行、把 recorder 传给 workspace / subagent / overlay、删掉从未存在的 `pluginAdmin:'update'` 行，并让**未知 namespace 直接抛错**而不是空转。
- **D2 的必填闸门此前不可能失败**：`verify-rpc-schema` 的「必填 vs 可选」断言把描述符（由 `RPC_OPTIONAL_WIRES` 派生）与同一张表比较 —— 往表里加一条 wire 仍然通过。改为对着**独立的字面量契约**（5 条可选 wire + 82 必填计数）断言；任一侧漂移即失败。
- **运行时载荷的盲区变成显式清单**：`host-check` 只能逐键校验字面量载荷，动态拼接的载荷此前只校验 target 就放弃了必填检查。新增 `RPC_DYNAMIC_CLIENT_PAYLOADS`（3 条，各带理由）：**新的运行时载荷会让 host-check 失败**，直到有人把它列出（或改写字面量），而已失效的豁免也会失败。
- **多版本矩阵的 SKIP 不再等同于成功**：`check-matrix` 现在分别报告 probed / skipped；当清单是显式给出的（`DSH_CHECKOUTS`/`DSH_CHECKOUT`）或运行在 CI 下时，**探测到 0 个 checkout 即失败**（此前打印 `OK: N checkout(s) probed` 并退出 0，路径写错也看不出来）。
- **CI 里接缝探针不再空转**（`.github/workflows/ci.yml` + `integration-check`）：`test` 作业先 `actions/checkout` 一个 pin 住的 dsh（`deepseek-ai/deepseek-harness@dsh-v0.1.7-rc.2`，公开仓库、`fetch-depth: 1`、不安装不构建）并把路径交给 `DSH_CHECKOUT`；**CI 下找不到 checkout 直接失败**（本地仍按 SKIP，保持无 checkout 的机器可跑）。新增 `seam-matrix` 作业：同一 pin 与 `master` 两档跑 `npm run test:matrix`，`master` 作为上游漂移的预警行。`.gitignore` 随之忽略 `.dsh-checkout/`/`.dsh-release/`/`.dsh-main/`。
- 回归覆盖：`verify-audit-log` 新增**双向覆盖扫描**（"接了 recorder 却没行" 与 "有行却没接线" 都会失败 —— 两个方向都已伪证）；`host-check` 新增**受审方法存在性断言**（`pluginAdmin:'update'` 这类死行会被点名，已伪证）。

### Changed（剩余两项收口：可迁移的原生控件 + 参数必填化）

**1. 还能迁移的原生控件都迁了；不能迁的有了确凿依据。**

- **Picker 的输入框改用官方 `Input`**（此前因"需要 ref 管焦点"刻意保留原生）。`Input` 不转发 ref，而它需要的是**按键时的实时值**：改从事件自身读取（`e.target.value`，事件无 target 时回落草案状态），ref 因此不再必要。官方原子不回退。
- **workflow 面板的 4 个输入框改用官方 `Input`**，原先靠 `inputStyle()` 内联模拟共享外观；原子的包裹层是 `inline-flex`，所以宽度与间距改由 `.wf-input` 一条 CSS 承担（布局不丢）。
- **剩下的 30 处原生控件是"官方没有对应原子"，不是偏好**：对照 `ui-primitives` 的全部 **42 个** 导出（无 `Select`、无 `Textarea`、无 `Radio`）—— 18 个 `select`、11 个 `textarea`、1 个 `radio` 全部保留原生；它们的 `select.input` / `textarea.input` 样式继续由插件 CSS 承担。

**2. 参数从"一律可省"收紧为"默认必填"。**

- 判定权交给 `RPC_OPTIONAL_WIRES` 一张表：**87 个 wire 里 82 个必填、5 个显式可选**。必填项在网关上被真正强制（缺参数 → `gateway/input-invalid`），不再是"谁都能省"。
- 新增的两条可选 wire 都有具体出处：`workspaceAdmin/create.title`（无标题的工作区）与 `workspaceAdmin/insertBefore.beforeWorkspaceId`（移到列表最前）—— 面板按字段构造载荷，没内容就**不发这个键**，写成必填会拒掉合法调用。
- 静态证明：host-check 扫描浏览器半的每个字面量载荷，**必填 wire 缺一个就报错**（本次收紧后零告警，说明前端一直在发全量字段）；`verify-rpc-schema.mjs` 另断言**描述符**的 `acceptsUndefined` 与可选表逐条一致（对着描述符断言，而不是再读一遍同一张表）。

### Verified（本轮）

- `npm test` 全绿：`host-check D2: 87 parameters validated by strict codecs`、`91 methods / 73 client call targets`、`verify-rpc-schema` 6 项、93 条接缝契约。
- 迁移原生控件时抓到一处真实回归：Picker 的 Enter 处理器只读 React 状态会在"DOM 值已变但渲染未跟上"时读到空值（测试用它驱动出 `deny: ['bash','glob']` 而非 `['write','edit']`）。改成读事件 target 的实时值后修复 —— 这也是去掉 ref 的正确替代。
### Added（D2 边界校验 + E3 面板开关，用户点名实现）

**D2 — 每个 RPC 参数由网关做严格校验。** 参数此前一律 `codec: { mode: 'src-json' }`，网关原样透传：**类型错的载荷能直接进服务**。现在 87 个参数全部改挂 `mode: 'strict'`，网关按 `codec.create().parse(value)` 在边界校验（`packages/api/gateway/src/index.ts` 的 `decode()`），失败即 `gateway/input-invalid`。

- 校验器是**手写的、零依赖**（`lib/rpc-schema.js`，7 个 schema：`text` / `scalar` / `number` / `boolean` / `textList` / `entry` / `json`）。注册表只要求 `typeSymbol` 非空 + `create()` 返回带 `parse` 的对象，所以不必引入 zod，也不必生成类型。
- **刻意不比服务更严**：id 是字符串、entry 是对象、sessionIds 是字符串数组 —— **不枚举 entry 的字段**。服务本来就接受调用方形状的 draft，猜一个字段集只会拒掉合法载荷。
- **省略语义随后收紧了**（见上文"参数从「一律可省」收紧为「默认必填」"）：本节当时的结论是「所有参数仍 `acceptsUndefined: true`」，最终提交把 82 条改成了必填 —— 本节保留为当时的记录，**以最终一节为准**。
- 单一真相表多一列：`RPC_PARAM_SCHEMAS`（66 个带参方法），host-check 断言它**完整**（每个 wire 都有 schema）且**忠实**（无孤儿行、wire 顺序一致）；`scripts/verify-rpc-schema.mjs` 另证每个 schema 接受自身样本、拒绝错误类型。

**E3 — 面板级开关走 profile 配置行。** 新增 `config.panels`：`{ <面板 id>: 'auto' | 'on' | 'off' }`。

- 键名与取值都 fail-loud（写错面板 id 或状态**挂载期报错**，不做静默失效的开关）。面板 id 单一来源 `lib/panel-ids.js`（11 个），宿主校验与浏览器半的覆盖表共用一份，两边不一致会在导入时直接抛错。
- **浏览器半读不到 config 行**，所以挂载时经新增只读 RPC `pluginAdmin/panels` 问宿主一次；**注册是立即的**（用上次答案的 localStorage 缓存 `dsh-admin-panels-policy`，常见情况下无闪烁），新答案到达后再对账：`off` 的注销、`on` 的补注册。宿主没答（或没有连接）时按缓存、再退回自动让位。
- 优先级（从高到低）：`config.panels.<id> = 'off'` → `= 'on'` → `dsh-admin-panels`（浏览器强制开启）→ 官方覆盖自动让位。
- 注册表从十段内联 `ctx.slots.inject(...)` 改成 `SLOT_SPECS` 表 + `reconcileSlots()`，顺带让"晚到的配置"可以安装/卸载。

### Verified（D2 + E3）

- `npm test` 全绿：host-check 报 `87 parameters validated by strict codecs`、`91 methods / 73 client call targets`、`93 contracts probed`；verify-rpc-schema 5 项；self-check 的 E3 用例覆盖 自动让位 / localStorage 强制 / config off（压过强制）/ config on（压过官方覆盖）/ 缓存经失败询问仍生效 / 无缓存无宿主退回自动让位。
### Changed（Phase B3e：复选框换官方 Checkbox）

- **11 个复选框全部改为官方 `Checkbox`**（面板源码里 `type: 'checkbox'` 归零，`UiCheckbox` 12 处）。官方原子要求一个 `label` 字符串（可见且可访问），所以每处都把**文案提升为原子的 label**：`label.check` / `label.checkbox-row` 包裹被原子取代，布局类改由 `className` 传给原子（`.check`、`.checkbox-row` 继续生效）。
- **原子没有 `style` / `onClick` / `id` 属性**，三处因此用 `<span>` 包一层保留原有行为：`maxDepthManaged`（`flex:none`）、任务卡片上的启用开关（`title` + `onClick` 阻止冒泡到卡片）、cron 编辑器的启用（内联 flex 布局）。这不是妥协 —— 原子的 API 就是这六个属性，包裹层是它给的组合方式。
- 顺带补上一个**原本没有可见标签**的复选框（Webhook 编辑器的启用开关），现在是「启用」并进入 i18n 词典。
- 测试同步：`#reconnect-toggle` 不再存在（原子不转发 `id`），改为按 label 文案定位；harness 的 `Checkbox` 桩改成与真实原子同构（label 包 input + 文案 span）—— 原先的通用桩把 label 当 `<input>` 的子节点渲染，React 直接报 "void element"，这个报错正是本次迁移的哨兵。
- i18n 门槛照旧抓到一条失去调用点的词条（`" 启用"`，带前导空格的老文案），已删除。

### Phase B4b（输入类样式）结论

- **不需要再删任何规则**：复选框迁移后，剩下的控件样式只剩 `select.input` / `textarea.input` —— 这两类**刻意保留原生**（官方没有 select/textarea 原子），规则仍在服役。原子化的控件通过 `className` 继续拿到布局类（`.check` / `.checkbox-row` / `.danger` / `.pin-active` …）。
- 因此 B4 以"**按理由收口**"结束而非"删干净"：退役的是自绘控件外观（.btn/.pill 共 17 条已删），保留的是**非原子控件**与**布局语义**两类，且各自有明确归属。

### Verified（Phase B3e + B4b）

- `npm test` 全绿（tsc / oxlint / 产物一致性 / 33 个脚本 / 88 条接缝契约）。
### Added（Phase G：接缝断言与多版本矩阵）

- **接缝探测 78 → 88 条**：补上插件最新能力实际依赖的三条接缝 —— `slots.entries(key)`（Phase E 的官方优先自动让位靠它判断，读不到条目就不让位）、客户端 locale 运行时 `register/bind/subscribe/setLocale`（Phase C）、宿主 `WebRoute { kind: 'prefix' | 'exact', path, handler(req,res) }`（Webhook 入站，F4 的加固还要读 `req.socket.remoteAddress`）。探测仍只读 dsh 的 TypeScript 源码，无需构建。
- **`scripts/check-matrix.mjs` + `npm run test:matrix`**：把同一份探测跑在多个 checkout 上（`DSH_CHECKOUTS`，逗号/分号分隔），逐个给出裁决 —— 没有 dsh 的目录记 SKIP 不算失败（与单版本探测的契约一致），**任何一个存在的 checkout 契约漂移则整体失败**。"支持哪些 dsh 版本"因此从文档承诺变成可执行事实。
- `docs/COMPAT.md` 新增「接缝矩阵」：用法、以及三条承重接缝各自的来源文件与使用者。

### Fixed

- **修掉 F2 引入的一处真实回归**：cron 的写路径守卫当时用了 `loadTasks`（会**替换内存镜像**），多出来的镜像交换让调度器多arm 了一次定时器 —— 边界到点时任务**多触发一次**。因为该检查是时序敏感的，F2 那轮的绿灯掩盖了它，本轮重跑才炸出来（3/4 !== 2）。现在守卫换成**只读**的 `readTasksFile`：保护不变（更新文件依旧拒写），镜像与定时器的既有语义完全保留，`verify-cron-admin` 29/29。

### Verified（Phase G）

- 矩阵实测三个目录：真实 checkout ✅ 88 条契约；合成目录（只有 package.json）❌ 43 条漂移并逐条列出探测名；不存在的目录 ➖ SKIP。
### Added（Phase F4：Webhook 入站加固）

- **默认只收本机投递**：入站端点是本机集成能力，非 loopback 来源一律 403 并说明如何显式开启（新增 `webhookAllowRemote`，默认 `false`）。`::ffff:127.0.0.1` 这类 IPv4 映射地址按本机处理；传输层不暴露来源地址时**不拒绝**（判断不了就不诬告），但仍计入限速。
- **限速与暴力破解封锁**：每个来源一个滑动窗口 —— 默认 60 请求/分钟（`webhookRateLimit` 可覆盖），超出答 **429 + `retry-after`**；**认证失败单独记账**，同一来源 10 次失败/分钟即封锁该窗口。这直接补上了模块自己注释里承认的空缺："端点没有按来源限速，所以密钥长度是唯一的暴力破解成本"。
- **常量时间比较本来就已存在**（`secretMatches`：两侧各做 SHA-256 再 `timingSafeEqual`）。我没有重新实现它，而是**核实它是模块里唯一的真实比较**（其余 `===` 都只是判空），并用回归测试把它钉住（等长错误、变长错误都不抛异常）。
- 配置直通键 **12 → 14**（`webhookAllowRemote` / `webhookRateLimit`），README 双语更新。
- `scripts/verify-webhook-hardening.mjs`（6 项）：地址判定（127/8 全段、`::1`、IPv4 映射、传输层隐藏）、密钥比较的等长/变长行为、限速窗口滑动与按来源隔离、**非本机 403 / 显式开启后放行 / loopback 正常投递**、**连续失败封锁后即使密钥正确也 429**、请求预算封顶。

### Fixed

- `webhookRateLimit` 的校验一开始漏了"缺省即直通"的约定（`positiveInteger` 需要 fallback），导致**配置里没写这个键就挂载失败** —— 被 host-check 当场拦住，改为与其它直通键一致的 `if (cfg.x !== undefined)` 守卫。
### Added（Phase F2：落盘文件版本化）

- **`lib/store-version.js`**：每个存储本来就**写** `version`，但从来不**读**它 —— 于是更新版本插件写的文件会被当成当前格式解析，下一次保存再把误读的数据写回去，**静默丢数据**。现在读侧有契约：缺省版本按 v1（版本化之前写的所有文件）、更旧的文件按声明的迁移链逐级迁移并盖上新版本、**更新的文件大声拒绝**（`StoreVersionError`，带 code/实际版本/支持版本）、无法解析的文件报 `invalid` 让调用方保留自己的尽力策略（历史副作用是尽力而为，规则不是）。
- 接入三个权威存储：`usage-ledger.json`、`webhook-triggers.json`、`cron-tasks.json`。**校验放在 JSON 解析的 try/catch 之外** —— 第一版塞在里面，拒绝被吞成"文件为空"，等于没做（这条是被测试逼出来的）。
- **顺带修掉一个真实的数据丢失口子**：cron 的 `upsert`/`remove`/`toggle` 是**先写内存镜像、再回读文件** —— 覆盖发生时校验才触发，那边数据已经被抹掉了。现在统一改成 **先读并校验 → 再改 → 再写**；webhook 的 `persist` 与用量台账的 `persist` 也补上了"替换前先校验"。
- `scripts/verify-store-version.mjs`（7 项）：分类（v1/相等/更新/非法）、迁移链顺序与盖版本、缺环报 `unmigratable`、三类错误类型化，以及**三条写路径各自的拒绝**（cron 挂载点与写入、webhook 保存、台账落盘）。脚本按仓库既有做法在结尾硬退出（webhook 挂载的 `fs.watch` 会吊住事件循环）。
### Added（Phase F1：跨进程写保护）

- **`withFileLock` + `mutatePatch` / `mutateProfilePatch`（`lib/patch-utils.js`）**：跨进程建议锁现在盖住 **读 → 变换 → 写**（第一版只包住「备份 + rename」，读在锁外，等于没防住丢失更新 —— 见上方 Fixed）。在此之前，同一 profile 上的两个 dsh 实例会各自读 patch、各自改、各自 rename —— 后写者胜，另一处修改**静默丢失**。
- 三条刻意的性质：**失败开放**（等 3 秒后照写：原子 rename 仍保证文件不撕裂，而拒绝写入比丢一次更新更糟）；**过期可回收**（锁超过 30 秒、或持有者 pid 已死 → 抢占，崩溃的实例不会让 profile 卡死）；**同步**（用 `Atomics.wait` 真睡眠，不空转 CPU）。
- `scripts/verify-file-lock.mjs`（7 项）：正常段落返回值不被吞、锁必被释放、过期锁被回收、**活锁只延迟不拒绝**（用父进程 pid 造锁，断言等待 ≥2.5s 后仍然写入），以及**两个真实子进程并发 mutate 同一 patch 零丢失**（F1 的验收场景）、"每次写入独立临时名、写完不留残file"、`atomicRename` 搬家成功且对非瞬时错误（ENOENT）立即上抛。

### Added（Phase F3：特权动作审计日志）

- **`lib/audit-log.js`**：每次特权 RPC 追加一行 JSON（`$DSH_HOME/admin-audit.jsonl`）。设计要点：**只追加不改写**（崩溃最多丢在途那一行）；**按参数键名脱敏**（`secret`/`token`/`apiKey`/`password`… 的值永不落盘，但留下 `[redacted]` 让"确实有敏感字段"这件事也可查）；超过 2000 行时压缩到一半（走同一条串行队列）；`AUDITED_METHODS` 只列**变更类**方法 —— 读路径不进日志，审计才是信号。
- 接入：`pluginAdmin` / `mcpAdmin` / `sessionAdmin`（index.js 内联服务）+ `commandHookAdmin` / `webhookAdmin` / `cronAdmin` / `webSearchAdmin`（options.audit）。**记录是 await 的**：动作返回时日志里已经有它，读者不会和写者赛跑（这一点是先写成 fire-and-forget 后被 host-check 抓出来的）。
- 新增只读 RPC **`pluginAdmin/auditLog`**（最新在前 + 文件路径 + 条数），插件面板新增「操作审计」卡片按需加载并展示。RPC 门禁随之更新：**90 个方法 / 72 处客户端调用点**。
- `scripts/verify-audit-log.mjs`（5 项）：脱敏与长度上限、只记变更方法、失败调用也记为 `ok:false`、磁盘上是逐行 JSON、超过上限会压缩；host-check 追加**接线探针**（经真实 `apply()` 调 `cronAdmin/upsert`，验证成功与失败两条都进日志、条目带 pid、`pluginAdmin/auditLog` 能读回）。

### Changed

- 配置直通键 **+1：`auditLogPath`**（默认 `$DSH_HOME/admin-audit.jsonl`），fail-loud 校验列表 11 → 12 键，README/README.en 同步。
### Added（Phase E：官方优先，面板自动让位）

- **`src/client/native-coverage.js`**：一张探测表，逐面板写明"官方哪个界面覆盖了它"以及**客户端可见的探测信号**。策略是**自动让位**：探测命中的面板**根本不注册 slot**（不是隐藏、不是禁用），未命中的照常注册；`localStorage['dsh-admin-panels']`（逗号分隔面板 id）可强制要回某个面板。
- 当前唯一命中的是 **扩展插件**：官方 0.1.7 的「插件」侧边栏页（`ui-plugin-manager`）与「插件列表」页签（`ui-settings-plugin-inventory`）已覆盖装/停/卸 —— 探测 `sidebar.panellist` 的 `plugins` 或 `settings.plugins.tab` 的 `all`，命中即让位。
- **其余面板刻意保留**：MCP 管理、hooks 管理、文件化命令、子代理编写侧、批删/导出/体检、provider 切换、用量台账、宿主级 cron 与 Webhook 入站 —— 官方仍无对应界面（表里连"官方对应 = 无"也写清楚）。**探测不到就不让位**是硬规则：把看不见的东西当作已覆盖，会让功能凭空消失。
- **宿主半无配置行可读**：浏览器半拿不到 profile 的 config，所以探测只用壳层在客户端 Context 上暴露的信号（slot 条目 / 服务）。这也意味着"面板级开关"目前是客户端 override（localStorage）而非 config 行 —— 见计划里的 E3 备注。
- `docs/COMPAT.md` 新增「官方覆盖与让位」表，与该模块同源。

### Verified（Phase E）

- `self-check` 新增三个用例：无官方面板列表 → 扩展插件注册；`sidebar.panellist` 出现官方 `plugins` → 扩展插件**不注册**（其余 9 个照常注册，总数恰好 −1）；写入 `dsh-admin-panels=extensions` → 该面板被强制要回。
### Changed（Phase B3d：文本框换官方 Input）

- **47 个文本框改为官方 `Input`**：删除自绘 `input` 类（原子的 `className` 会落在包裹 span 上，不再是输入框自身的类），保留带语义的额外类名。
- 三类保持原生，各有明确理由：**10 个 checkbox + 1 个 radio**（官方只有 `Checkbox`，需要 `label` 语义，属另一轮）；**5 个 workflow 面板的无类输入**（它们用面板自己的 `inputStyle()` 内联样式，从未使用共享 `.input` 外观）；**1 个 Picker 组合控件内的输入**——官方 `Input` 的 props 被解构，**不转发 `ref`**，而这个控件靠 ref 管理键盘与焦点，改用原子会让它失去 ref 能力。
- 测试的选择器随之收敛：3 处 `input.input` → `input`（后续仍按 placeholder/value 过滤）。

### 事故与恢复（Phase B3d）

- 批量转换里"className 独占一行就整行删除"的规则，把**与 className 同行的其它属性一起删掉了**：12 个受控输入丢了 `value`（其中 MCP/子智能体表单的 id 还丢了 `disabled`），skills 过滤框丢了 `placeholder`。
- 检出方式分三层，缺一不可：(1) 行为测试（子智能体编辑流断言"id 输入框在编辑时禁用"）；(2) **i18n 覆盖闸门**（丢弃的 placeholder 让词条变成孤儿，`verify-i18n` 直接点名 `按名称 / 描述 / 路径过滤…`）；(3) 结构化审计（扫描所有原子，比对 `value:` / `placeholder:` 是否成对存在）。
- 丢失的属性按语义逐一还原：`value` 从各自的 `onChange` 键名与所在表单的 draft 字段推出（`onPatch({ id })` + draft 形状 → `value: draft.id`），`disabled` 从表单的 `form.editing` 推出，placeholder 从词条表取回。**教训与上一轮同源：批量改写的删除边界必须是"单个属性表达式"，不能用"整行"。**
### Changed（Phase B4a：删除已退役的控件样式）

- **17 条 `.btn*` / `.pill*` 纯外观规则删除**：官方原子的 `variant`/`size` 已覆盖基座、悬停、按下、焦点环、禁用态与主色填充 —— 插件侧再定义一遍就是"等着分叉的第二份定义"。
- **承载布局/语义意图的规则改挂到原子的 `className` 上**（不是简单删除）：`.btn.pin-active` → `.pin-active`；`.group-header .btn` → `.group-header .group-action`（分组删除按钮改传 `className: 'group-action danger'`）；`.update-strip .btn.sm` → `.update-strip button`；`.cli-scan-card .btn` → `.cli-scan-card button`。另外删掉一条已死的 `[data-dsh-sa-section] .btn.sm.active`。
- **测试里的 CSS 覆盖断言同步**："CH 按钮用统一蓝色主色"换成**回归守卫**——任一 sheet 若重新定义 `[scope] .btn` / `.pill` 就失败；共享类覆盖清单里去掉 `.btn` / `.btn.primary` / `.btn.sm`。

### Verified（Phase B4a）

- `npm test` 全绿；chunk 472.4 → 468.7 KB（控件样式退役带来的净减，剩余体积是面板逻辑与尚未迁移的 input/select 样式）。
### Changed（Phase B3c：胶囊与剩余按钮换官方原子）

- **9 个筛选胶囊改为官方 `Pill`**：用量页的日期范围（今天/24H/7D/30D/90D/全部）、会话页的状态筛选（在线/已归档/已结束/已置顶）、Webhook 与任务的「动作模式」二选一 —— 全部改为 `active` + `onClick` 属性，`pill`/`pill active` 类名与 `type: 'button'` 一并删除（原子自带）。
- 最后 2 处 `btn` 也在全文检索面板里换掉了；`grep "className: 'btn"` 与 `"className: 'pill"` 现在都是 **0**，`UiButton`/`UiPill` 共 148 处。
- 测试改为按语义识别胶囊：`.usage-toolbar .pill` → `.usage-toolbar button`，`className.includes('active')` → `aria-pressed === 'true'`（官方 `Pill` 的选中态是 CSS Modules 类名，测试断言不该依赖哈希类名）。

### Verified（Phase B3c）

- `npm test` 全绿。
- **未做**：B4 的 CSS 清理。盘点后发现它不只是"删死规则"——`.group-header .btn { margin-left: auto }`、`.update-strip .btn.sm`、`.list.grid2 .card .btn.sm` 这类规则承载的是**布局意图**，删掉 `.btn` 会让按钮失去定位；`variant`/`size` 已覆盖纯外观规则（可删），布局与语义规则需要改挂到传给原子的 `className` 上。这一批（约 6 条规则）留到下一轮连同 CSS 覆盖断言一起改。
### Changed（Phase B3b：按钮批量换官方 Button）

- **127 个自绘按钮改为官方 `Button`**：按类名词表机械映射 —— `btn primary` → `variant: 'primary'`，`btn`/`btn sm`/`btn xs` → `variant: 'outline'`（`sm` 取 `size: 'sm'`），`danger` / `danger-solid` 作为语义类保留下来，CSS 选择器同步从 `.btn.danger` 改为 `.danger`（17 处规则），配色不失。
- 变体补全：39 处按钮在转换中只剩 `size`，按标签语义回填（保存/创建/挂载/安装等确认动作 → `primary`，其余 → `outline`）。
- 测试改为**按标签识别**控件而不是按类名：`button.btn`、`classList.contains('primary')` 这类断言在官方原子上不成立（CSS Modules 的类名是哈希的）。共改 5 处（self-check 的置顶按钮、verify-workspace-admin 的重命名/删除/保存/确认）。

### 过程中的一次真实事故（记录在案）

- 批量转换脚本用「行首到 className 之间」作为替换区，**对 className 与其它属性同行的内联写法会误删行首代码**；另有若干站点残留 `+ (...)`、双逗号、丢失的 `{`/`?`/`:` 与 `actionChildren.push(` 前缀。共有 100+ 处站点受损。
- 恢复方式：以 `lib/client.panels.js`（转换前最后一次成功构建的产物）为**参照物**核对原始类名与属性，再逐类修复（缺失的 props 起始括号、孤立属性行、三元分支错位、粘在标识符上的残留字符），最后以 esbuild 的语法错误 + 28 个自检脚本收敛。**教训**：批量改写必须以「括号配平 + 逐站点验证」为边界，不能用行首做替换锚点；产物在关键时刻充当了最后一份可核对的快照。

### Verified（Phase B3b）

- `npm test` 全绿（tsc / oxlint / 产物一致性 / 28 个脚本），其中 `verify-workspace-admin` 的 7 个场景端到端跑通了新建/重命名/排序/两步删除的按钮路径。
- 仍未迁移：9 个 pill、58 个 input、16 个 select（下一轮）。
### Changed（Phase B3a：接入官方控件原子）

- **平台基线保持 external**：`scripts/build-client.mjs` 现在把壳层种子表（`PLATFORM_MODULES`：react / cordis / client-store / ui-slots / **ui-primitives** / dockkit）整体列为 esbuild external，两个产物里因此只留 `require("@deepseek-ai/dsh-client-ui-primitives")` 一行，由加载器从种子表回答。**没有**写进 `dsh.client.external` —— 这是 package/client/AGENTS.md 明确禁止的：基线对所有动态 bundle 都是隐式的，重复声明等于把依赖边写错。
- **`types/dsh-client-ui-primitives.d.ts`**：该包是本仓之外的构建输入，类型检查期无法解析，故用环境声明补齐插件用到/可能用到的原子（权限宽松，权威 props 在上游 catalog）。
- **首批控件替换（插件面板 + 会话面板的同款控件）**：搜索框改官方 `Input`（自带前置图标），清空/安装/检查更新/全部更新改官方 `Button`（`toolbar` / `primary` / `outline` 三种 variant，`size` 取 `sm`），三个筛选胶囊改官方 `Pill`（`active` + `onClick`）。共 9 处；`btn`/`input`/`pill` 自绘类在这 9 处不再参与渲染。
- 夹具补 `@deepseek-ai/dsh-client-ui-primitives` 替身：按名字**记忆化**每个原子（Proxy 每次返回新函数会让 React 每帧重挂 DOM，测试里表现为“同一个节点在两次断言之间被换掉”），并剥掉 `active`/`variant`/`size` 等非 DOM 属性。

### 未完（B3b / B4）

- 仍有约 148 个 `createElement('button')`、58 个 input、16 个 select、11 个 pill 未迁移（其余面板）。
- B4 待办：迁移完成后删除随之失效的自绘 CSS（当前 chunk 里仍有约 76 KB 样式，其中一部分已是死规则）。

### Verified（Phase B3a）

- `npm test` 全绿；`self-check` 的两处搜索框选择器改为定位原子内部的原生 `input`（原子的包裹元素是 span，类名不再是 `input`）。
### Changed（Phase B2：面板改懒加载 chunk）

- **入口 bundle 与面板代码分家**：`src/client/impl.js` 现在只做三件事——注册 10 个 slot、注入样式、按需拉取面板；所有面板实现移到 `src/client/panels.js`，构建成包内 chunk `lib/client.panels.js`，由 `require.async('./client.panels.js')` 在**首次渲染**时加载。
  - 体积：`lib/client.js` **592 KB → 116 KB（−80%）**，面板 + 样式 chunk 468 KB 只在真正打开管理面板时才下载/解析（目标 ≤150 KB 达成）；
  - 协议：chunk 文件名必须匹配加载器的包内 chunk 文法（`client.<名>.js`）且与 `client.js` 同目录——加载器由 bundle URL 推导 chunk URL；`lib/client.panels.js` 因此与 `lib/client.js` 并列，随包发布；
  - 跨包共享：chunk 是独立 bundle（不能引用主 bundle 的模块），locale 表与共享辅助函数（`dshT`/`sectionState`/`showToast`/剪贴板等 12 个）通过 `configure(env)` 一次性注入；四组注入样式也随 chunk 走——`configure()` 里注入，既让面板一定有样式，又把 76 KB CSS 挪出关键路径；
  - 每个 slot 组件用 `lazyPanel(exportName)` 包装：首帧渲染一个小占位（“加载面板…”），chunk 到位后渲染真组件；宿主机不支持 chunk 时显示明确错误而不是空白面板。
- **构建产物结构断言**：`build-client --check` 现在除了比对产物与源码，还断言面板代码**不在**入口产物里（`PluginsSection` 等标记不得出现）、入口保留了 chunk 加载器与 chunk 名、chunk 里确实有面板代码——防止一次误改把懒加载悄悄还原成 eager。
- **测试夹具补上 chunk 面**：新增 `scripts/lib/harness-client.mjs`，给 11 处 `factory(...)` 提供带 `require.async` 的 loader 形 require（它按需评估 `lib/<chunk>`，与加载器同款注册再物化）；三个直接挂载面板的脚本改为先 `await loadPanels()`。
- **两处扫描器改为枚举源文件**：`host-check` 的客户端调用点扫描与 `verify-i18n` 的文案扫描原先写死了 `['index.js','impl.js','i18n.js','styles.js']`；面板搬到 `panels.js` 后它们会**静默漏掉 800+ 个调用点**——现在改为读取 `src/client/*.js` 全集。这正是闸门存在的意义：`host-check` 当场以“workflowAdmin 等 4 个方法无人调用”报红。

### Verified（Phase B2）

- `npm test` 全绿：面板脚本全部经由 chunk 路径运行（栈里能看到 `req.async`），`self-check` 的 18 个面板用例、`verify-workflow-client`、`verify-workspace-admin` 直接挂载 chunk 组件。
- 自查过程中被自己的闸门拦下两次：一次是改了源码忘了 `npm run build:client`（`--check` 报 stale），一次是上面那个写死的扫描清单——两条都不是“测试太严”，而是它们本来就要抓的东西。
### Changed（Phase C：文案表接回 dsh 的语言服务）

- **面板文案不再自成一岛**：`installLocaleRuntime(ctx)` 把中英对照表注册为 shell locale 服务的 `dshAdmin` 命名空间（`{ zh, en }`）并 bind，`dshT()` 改为在调用点读取绑定后的翻译函数 —— 生效语言就是 shell 的当前语言，切换语言**即时重绘、不再刷新页面**。
- 注册的 zh 字典是**从 en 表的键派生**的恒等映射（`I18N_ZH[key] = key`），不是第二份手写表：locale 运行时按 fallback 链查找，只注册 `en` 会让中文读者读到英文。`verify-i18n` 现在断言这份派生关系，`self-check` 在运行时断言两份字典的键集完全一致。
- 🌐 语言开关改为驱动 shell 的 `setLocale`（原来写 localStorage + `location.reload()`），标题从「面板语言（所有管理面板）」改为「界面语言 / Interface language」，`value` 读 shell 的当前语言而不是本地回退值。
- slot 标签改为 **thunk**（`label: () => dshT('…')`）——这是 ui-slots 官方的 `SlotLabel` 形态，壳层每次读取都重新求值，因此导航行/页签标题跟随语言而不需要重新注册；各 panel 组件用一层 `withLocale()` 包裹，订阅语言变更后重绘整棵子树。
- **软化依赖**：`locale` 不放进 `inject`（硬依赖会让没有该服务的宿主整个插件挂不上），改为 `ctx.get('locale')` + 能力探测，服务缺失时自动回落到原有的「localStorage / 浏览器语言 + 中文原文兜底」路径 —— 这正是测试环境走的路径。

### Verified（Phase C）

- `self-check` 新增 ctx.locale 用例：假 locale 服务 → 断言注册命名空间与键集一致 → zh 渲染中文 → `setLocale('en')` 后**同一个挂载**重绘为英文且无中文残留 → 🌐 开关只调用 `setLocale`（无刷新路径）。
- `verify-todo-panel` / `self-check` 里所有 `options.label` 断言改为经 `slotLabel()` 解析 thunk。
- 另外两处读 `declaration.label` 的断言（`verify-subagents-client` / `verify-cron-panel`）同样改为解析 thunk —— 全仓 18 处 label 断言现在都不假设标签是字符串。
- 语言表注册加了**重复注册兜底**：同一页面第二次物化本 bundle（HMR、测试多次挂载）会命中 locale 的 "already has locale"，此时退化为直接 bind 已注册的同内容表，而不是让挂载失败。
### Changed（Phase D1b：模块从表生成描述符）

- **十四个命名空间的描述符全部改为 `invocationsFor(namespace)` 生成**，模块里的手写 `descriptor()`/`desc()`/内联对象清单（共 89 条）全部删除，`lib/rpc-manifest.js` 成为唯一真相：端点不可能只存在于模块而不在表里。
- 顺带清掉随之失效的死代码：4 处 `DESCRIPTOR_PACKAGE` 与各模块的 `descriptor`/`param` 辅助函数。
- 把描述符搬进表之后，两处"读 `lib/index.js` 源码文本找 id"的断言失效（`verify-todo-panel.mjs` 的 fileStats / exportSession / gitDiff）：这类断言现在改为直接读 `RPC_MANIFEST`，检查对象从"某个文件的字节"变成"线上契约"。这正是 D1b 想要的连带收益——测试不再把实现细节当契约。
- `npm test` 全绿（含 tsc / oxlint / 产物一致性 / 28 个自检脚本）。

- 迁移过程中的一次失误值得记录：用"非贪婪匹配到第一个 `\n}\n`"批量删除辅助函数声明时，正则跨过了函数边界，把 6 个模块的 `*Invocations()` 函数一起删掉了（webhook-triggers 还留下半截对象字面量）。host-check 的挂载断言立刻以 `ReferenceError` / 语法错误拦下，逐文件按行修复后恢复。教训：删除代码块要用括号配平，不能用"最近的花括号"——这也是为什么要先有闸门再重构。

### Added（Phase D1：RPC 单一真相表 + 双向闸门）

- **`lib/rpc-manifest.js`**：把 14 个命名空间、**89 个方法**及其线序参数名收进一张表（由挂载后的真实描述符导出，不再与模块里的 `*Invocations()` 手工并行维护）。表里同时登记：
  - `RPC_DYNAMIC_CLIENT_TARGETS`——浏览器半用变量/字符串拼接调用的目标（`'sessionAdmin/' + method`、`'commandHookAdmin/' + verb`），静态扫描看不见，必须显式登记；
  - `RPC_HOST_ONLY_TARGETS`——无 UI 入口的端点（CLI/SDK/兼容面），登记后新增一个"悄悄失去入口"的端点就会让闸门失败；
  - `RPC_OPTIONAL_WIRES`——服务自己已用 `spec && …` 兜住的参数（amend/resume/listSaved 的 `spec`），客户端省略它们不再算漂移，但省略**未登记**的必填参数会失败。
- `scripts/host-check.mjs` 新增契约块：挂载后的 89 条描述符必须与表逐条相等（命名空间/方法/参数线序/服务键/调用类型），同时扫描 `src/client/**` 的每个 `call('ns/method', …)` 调用点——目标必须已声明、字面量载荷的键必须是声明的线名、必填线名不得缺失。
- 调试钩子：`DSH_ADMIN_DUMP_RPC=<file> node scripts/host-check.mjs` 导出挂载后的真实表面（表就是由它导出的，便于下次增量核对）。

### Verified

- 负向验证：把表里 `pluginAdmin/install` 的参数改成空数组，host-check 立即以 `pluginAdmin/install parameter wires` 失败——闸门不是空转。
- 正向结果：89 条挂载描述符 ↔ 71 个客户端字面量调用点 ↔ 6 个动态目标 ↔ 12 个 host-only 端点，四者闭合，无未声明调用、无未达端点。

### Changed（Phase B1：浏览器半源码化）

- **`lib/client.js` 从手写入库改为构建产物**：源码拆到 `src/client/`（`index.js` 入口 / `impl.js` 面板与 slot 装配 / `i18n.js` 文案表 / `styles.js` 四组注入样式），`scripts/build-client.mjs` 用 esbuild 打包并保留加载器要求的 `window.__ModuleLoader__.load({ id, factory })` 外壳与 `require('react')` 外部化（React 必须仍是壳层那个实例）。
- `npm test` 新增 `node scripts/build-client.mjs --check`：产物与源码不一致即失败，"改了源码忘重建"再也发不出去。
- `verify-i18n.mjs` 改为读 `src/client/**` 源码（原先读产物），检查对象与人工编辑的对象一致。
- `tsconfig.json` 纳入 `src/client/**`（补 DOM lib）：浏览器半首次进入 `checkJs` 覆盖。

### Fixed（Phase B1 期间由静态检查抓出）

- **`inputStyle()` 丢弃调用方的覆盖对象**：它声明无参，但两处调用传了 `{ flex: '1' }`，该覆盖在运行时被静默忽略（同文件的 `textareaStyle`/`preStyle` 都会合并覆盖）。已按兄弟函数的契约补上合并。
- **文案表 5 组重复键**：`" 步"` 同时映射 " of the plan" 与 " steps"（后者胜出，前者是死条目），另有 4 组完全重复的条目；已删除先出现的死条目（行为不变），并消除 esbuild / oxlint 的重复键告警。

### Added

- 导出 `VALIDATED_CONFIG_KEYS` / `PASSTHROUGH_CONFIG_KEYS`：25 个文档化配置键的代码形态；`host-check` 断言前者与 `resolvePluginConfig` 实际填出的键集完全一致，新增旋钮若忘记登记会在测试里失败，而不是在挂载期被读成"未知键"。
- 导出 `warnUnknownConfigKeys()`：未文档化的 config 键每进程告警一次（HMR 重复 apply 不会刷屏），日志形如 `plugin-admin: unknown config key(s) ignored: xxx — see README 可调配置键`。
- 导出 `WEBHOOK_HISTORY_CAP_MIN` / `WEBHOOK_HISTORY_CAP_MAX`：挂载期校验与 `lib/webhook-triggers.js` 运行时钳制共用同一组边界。

### Changed

- **11 个直通配置键纳入 fail-loud 校验**（配置写错的行会挂载失败，属于有意的破坏性收紧）：`commandsDir` / `hooksPath` / `disabledPath` / `codexHooksPath` / `cronTasksPath` / `webhookTriggersPath` / `webhookHistoryPath` 须为非空字符串；`projectCommands` / `projectHooks` 须为布尔；`projectHooksTrust` 只接受 `confirm` / `allow-all`；`webhookHistoryCap` 须为 1–10000 的整数。此前这些键写错类型会被静默忽略（例如 `commandsDir: 5` 不报错也不生效）。
- 缺省的直通键在解析结果里仍保持 undefined，各子模块继续沿用自身历史默认值，行为不变。
- README / README.en.md 的配置键章节与实现对齐，去掉"已知的不对称"说明。

### Fixed

- **真实缺陷**：`lib/index.js` 的用量台账后台快照与实时事件观察在 catch 分支调用 `messageOf(error)`，但该标识符从未从 `lib/patch-utils.js` 导入 —— 一旦落盘失败，catch 自身会抛 `ReferenceError` 并掩盖原始错误。已补导入。
- `lib/index.js` 的 `runGit()` 给 `child_process.spawn()` 传了 `encoding: 'utf8'` —— spawn 没有这个选项（那是 exec/execFile 的），运行时被忽略、类型上非法，已删除。
- `lib/index.js` 工作区注册表告警一段的缩进（单空格 → 两空格）。
- 大量 JSDoc 类型表达式修成合法 TS：`@returns { ok, action }` 这类解构式简写、`object[]`/`object|null`、缺 `Promise<>` 包裹的 async 返回类型、单花括号对象类型（应为双花括号）等 —— 它们此前从未被任何工具校验过。

### Added（承上）

- **静态检查闸门**：`tsconfig.json`（`allowJs` + `checkJs`，`lib/client.js` 与 Phase B1 的产物暂排除）、`types/dsh-seams.d.ts`（插件 duck-type 的宿主接缝声明）、`@types/node`、oxlint；`npm test` 现在先跑 `npm run check:types` 与 `npm run check:lint`。
- 首次运行的收获：tsc 从 677 条错误降到 0，其中至少两条是真实缺陷（见上）；oxlint 0 error / 155 warning（warning 多为 `lib/client.js` 字典重复键与风格项，留待 Phase C 的 i18n 迁移一并处理）。

## [1.24.1] - 2026-09-26

### Changed

- 注释与 README 对齐实现事实；`host-check` 补 workflowAdmin 面；cron 冒烟用例转正为 `verify-cron-panel`。
- README 去掉版本兼容性（钳制）章节与版本沿革注记，徽章更新至 v1.24.0。

### Fixed

- 同步 `package-lock.json` 补齐 esbuild@0.28.2 依赖树（修复 v1.23.x / v1.24.0 `npm ci` 发布失败）。

## [1.24.0] - 2026-09-25

### Added

- 自动化页签模板与新手引导；Webhook 规则密钥自动生成。
- 适配 dsh 0.1.7-rc.2，设置侧边栏重组（自动化 / Web 与会话）。

### Removed

- 移除 Loader 运行时相关代码路径。

## [1.23.1] - 2026-09-24

### Fixed

- 待办面板首行右对齐内容与悬浮铃铛重叠。

## [1.23.0] - 2026-09-24

### Added

- 动态工作流模块（引擎 / 运行库 / RPC / agent 工具 / 面板）。
- `/workflow` 斜杠命令（挂载自动注入）与保存作用域自动识别。
- `/workflow create <任务描述>`：按描述自动创建工作流。

### Fixed

- 全插件审查整改：安全、边界与契约修复。

## [1.22.0] - 2026-09-22

### Added

- 面板中英双语切换；MCP 已挂载条目热应用；容量可配与交付历史持久化。
- 已归档会话注入面板美化。

## [1.21.0] - 2026-09-22

### Changed

- 定时任务结构化调度编辑器；插件卡片分行排版；下拉统一样式；技能作用域摘要收敛。

## [1.20.0] - 2026-09-22

### Added

- 技能预设作用域；用量台账持久化；统一 UI 设计系统；宿主级定时任务。
- 归档会话面板：目录折叠 + 批量删除；原「工作区」面板合并进官方面板。
