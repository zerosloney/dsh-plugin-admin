/**
 * Unit verification for the marketplace install peer-compatibility preflight
 * (lib/peer-compat.js).
 *
 *  1. parseVersion accepts semver cores, prereleases, build metadata and a
 *     `v` prefix; rejects prose, loose versions and non-strings.
 *  2. satisfiesDshRange mirrors the host's admission rule
 *     (packages/boot/app-boot/src/plugin-compatibility.ts): includePrerelease
 *     semantics, workspace protocols satisfied, empty/invalid fail closed —
 *     covering caret/tilde/x/comparator/alternation/hyphen forms including
 *     the 0.x caret corners and the -0 band-edge fences node-semver's
 *     desugar synthesizes (^0.0.3 = [0.0.3, 0.0.4-0), >1.2 = >=1.3.0-0).
 *  3. dshPeersOf keeps only @deepseek-ai/dsh / @deepseek-ai/dsh-* peers.
 *  4. evaluateDshPeerCompat reports each incompatible peer by name.
 *  5. resolveDshRuntimeVersion honors the DSH_RUNTIME_VERSION override and
 *     caches; readInstalledDshPeers reads the profile's node_modules manifest
 *     and returns null for a missing one.
 *
 * Run: node scripts/verify-peer-compat.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { parseVersion, satisfiesDshRange, dshPeersOf, evaluateDshPeerCompat, resolveDshRuntimeVersion, readInstalledDshPeers, resetRuntimeVersionCacheForTests, versionExemptionFor } = await import('../lib/peer-compat.js')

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

check('1. parseVersion accepts semver spellings and rejects everything else', () => {
  assert.deepEqual(parseVersion('0.1.7-rc.2'), { major: 0, minor: 1, patch: 7, pre: ['rc', '2'] })
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3, pre: [] })
  assert.deepEqual(parseVersion('v2.0.1+build.7'), { major: 2, minor: 0, patch: 1, pre: [] })
  assert.equal(parseVersion('^0.1.6'), null)
  assert.equal(parseVersion('1.2'), null)
  assert.equal(parseVersion('latest'), null)
  assert.equal(parseVersion(''), null)
  assert.equal(parseVersion(42), null)
  assert.equal(parseVersion(null), null)
})

const SATISFIED = [
  // The exact production shape: a prerelease runtime inside a release range.
  ['0.1.7-rc.2', '^0.1.6'],
  ['0.1.7-rc.2', '>=0.1.5'],
  ['0.1.7-rc.2', '*'],
  // The workspace protocols are PEERS semantics: the host substitutes the
  // runtime version for these three values in peerDependencies only
  // (plugin-compatibility.ts:60 `["workspace:^",...].includes(range) ?
  // runtimeVersion : range`). engines.dsh gets NO substitution — those
  // refusals are pinned engines-side in check 9.
  ['0.1.7-rc.2', 'workspace:*'],
  ['0.1.7-rc.2', 'workspace:^'],
  ['0.1.7-rc.2', 'workspace:~'],
  ['0.1.7-rc.2', '^0.1.6 || ^0.2.0'],
  ['0.1.7-rc.2', '>=0.1.0 <0.2.0'],
  ['0.1.7-rc.2', '0.1.x'],
  ['0.1.7-rc.2', '0.1.7-rc.2'],
  ['0.1.7-rc.2', '~0.1.6'],
  ['1.2.3', '^1.2.3'],
  ['1.9.9', '^1.2.3'],
  ['2.0.0', '^2.0.0'],
  ['0.0.3', '^0.0.3'],
  ['1.2.9', '1.2.x'],
  ['1.2.9', '1.2.x || 3.0.0'],
  ['1.2.9', '1.2.3 - 1.4.0'],
  ['0.1.10-rc.1', '^0.1.9'],
  // node-semver desugars a PARTIAL version on `>` and `<=` to the band edge,
  // not to the zero-padded literal: `>1.2` = >=1.3.0-0 (the 1.2.* band
  // excluded, its -0 edge included), `<=1.2` = <1.3.0-0 (the band included,
  // the 1.3.0 edge not). The old zero-padded literal comparison admitted
  // 1.2.5 on `>1.2` (precheck passed while the host skipped the bundle) and
  // warned on 1.2.5 for `<=1.2` (host ran it fine) — both directions pinned
  // here. These values mirror semver.satisfies(v, r, {includePrerelease: true}).
  ['1.3.0', '>1.2'],
  ['1.3.0-rc.1', '>1.2'],
  ['1.3.0-rc.1', '>1.2.x'],
  ['1.2.0-rc.1', '>=1.2'],
  ['1.2.0-rc.1', '>=1.2.x'],
  ['1.2.0-rc.1', '^1.2'],
  ['1.2.0-rc.1', '~1.2'],
  ['1.2.3-rc.1', '1.2.3 - 1.4.0'],
  ['1.4.0-rc.1', '1.2 - 1.4'],
  ['9.9.9', '>=x'],
  ['2.0.0', '>1.2'],
  ['1.2.3', '<=1.2'],
  ['1.0.0', '<=1.2'],
  ['2.0.0', '>1'],
  ['1.9.9', '<=1'],
  ['1.5.0', '>1.2'],
  // The plugin's own declared range (package.json engines.dsh): the lower bound
  // is the verified floor, the upper bound is the first UNVERIFIED minor. Both
  // ends are load-bearing — the host's admission rule ignores peerDependencies
  // once engines.dsh exists, so a missing upper bound admits every future minor.
  ['0.1.7-rc.2', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.2.1-rc.2', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.2.9', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.3.0-rc.2', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.3.9', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.4.0-rc.1', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.4.9', '>=0.1.7-rc.2 <0.5.0-0'],
  // The bare ceiling, pinned in the ADMIT direction on purpose: it is why the
  // shipped range carries the `-0` fence. semver 7.7.4 with the host's own
  // includePrerelease admits 0.5.0-rc.1 under `<0.5.0` — the next minor's first
  // candidate would walk through the gate the bound exists to close.
  ['0.5.0-rc.1', '>=0.1.7-rc.2 <0.5.0'],
]
const REFUSED = [
  ['0.1.7-rc.2', '^0.1.8'],
  ['0.1.7-rc.2', '>=0.2.0'],
  ['0.1.7-rc.2', ''],
  ['0.1.7-rc.2', '   '],
  ['0.1.7-rc.2', 'latest'],
  ['0.1.7-rc.2', 'workspace:1.2.3'],
  ['0.1.7-rc.2', '^0.1.6 !garbage'],
  ['0.2.0', '^0.1.6'],
  ['0.1.5', '^0.1.6'],
  ['2.0.0', '^1.2.3'],
  ['0.0.4', '^0.0.3'],
  ['0.0.2', '^0.0.3'],
  ['1.3.0', '~1.2.3'],
  ['1.3.0', '1.2.x'],
  ['1.4.1', '1.2.3 - 1.4.0'],
  ['0.1.9', '^0.1.10'],
  // The desugar's exclusion/inclusion edges, pinned in the refused direction:
  // a caret/tilde ceiling is -0-fenced (2.0.0-rc.1 misses ^1.2.3), a FULL
  // lower bound stays unfenced (^0.1.6 keeps 0.1.6-rc.1 below it), and a
  // fenced band edge rejects its own release. All mirror
  // semver.satisfies(v, r, {includePrerelease: true}).
  ['0.2.0-rc.1', '^0.1.6'],
  ['0.0.4-rc.1', '^0.0.3'],
  ['2.0.0-rc.1', '^1.2.3'],
  ['0.1.6-rc.1', '^0.1.6'],
  ['0.1.6-rc.1', '~0.1.6'],
  ['1.3.0-rc.1', '<=1.2'],
  ['1.3.0-0', '<=1.2'],
  ['1.2.0-rc.1', '<1.2.x'],
  ['1.4.1-rc.1', '1.2.3 - 1.4.0'],
  // The desugar's exclusion/inclusion edges, pinned in the refused direction.
  ['1.2.5', '>1.2'],
  ['1.3.0', '<=1.2'],
  // A prerelease on a wildcard major is unparseable at the host (satisfies
  // throws -> false); the all-or-nothing wildcard arm must not swallow it.
  ['0.2.0-rc.1', '^x-beta'],
  ['1.0.0', '>=x-beta'],
  ['1.0.0', '<=x-beta'],
  ['1.0.0', '=x-beta'],
  // N-3's negative control: the declared upper bound must actually bite. A
  // range without it (the v1.29.0 shape) admitted all of these.
  //
  // The `-0` fence on the ceiling is NOT decoration: measured against semver
  // 7.7.4 with the host's own `includePrerelease: true`
  // (packages/boot/app-boot/src/plugin-compatibility.ts:52), a bare `<0.5.0`
  // still admits `0.5.0-rc.1` — the next minor's first release candidate gets
  // through the very gate the bound exists to close. `<0.5.0-0` excludes the
  // whole 0.5 band. Both readings are pinned here so the fence cannot be
  // "simplified" away.
  ['0.5.0-rc.1', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.5.0', '>=0.1.7-rc.2 <0.5.0-0'],
  ['1.0.0', '>=0.1.7-rc.2 <0.5.0-0'],
  ['0.1.7-rc.1', '>=0.1.7-rc.2 <0.5.0-0'],
]

check('2. satisfiesDshRange mirrors the host admission rule (includePrerelease, workspace, fail closed)', () => {
  for (const [version, range] of SATISFIED) {
    assert.equal(satisfiesDshRange(version, range), true, `${version} SHOULD satisfy ${JSON.stringify(range)}`)
  }
  for (const [version, range] of REFUSED) {
    assert.equal(satisfiesDshRange(version, range), false, `${version} should NOT satisfy ${JSON.stringify(range)}`)
  }
  assert.equal(satisfiesDshRange('not-a-version', '*'), false, 'an unparseable runtime fails closed')
})

check('3. dshPeersOf keeps only the dsh peers the host enforces', () => {
  assert.deepEqual(dshPeersOf({
    '@deepseek-ai/dsh': '^0.1.6',
    '@deepseek-ai/dsh-webhook': 'workspace:*',
    esbuild: '>=0.17.0',
    react: '^18.0.0',
  }), { '@deepseek-ai/dsh': '^0.1.6', '@deepseek-ai/dsh-webhook': 'workspace:*' })
  assert.deepEqual(dshPeersOf(null), {})
  assert.deepEqual(dshPeersOf('nonsense'), {})
  assert.deepEqual(dshPeersOf({ '@deepseek-ai/dsh': 42 }), {}, 'a non-string range is dropped, not crashed on')
})

check('4. evaluateDshPeerCompat names each incompatible peer', () => {
  const peers = { '@deepseek-ai/dsh': '^0.1.6', '@deepseek-ai/dsh-skill': 'workspace:*' }
  assert.deepEqual(evaluateDshPeerCompat(peers, '0.1.7-rc.2'), { ok: true, incompatible: {} })
  assert.deepEqual(evaluateDshPeerCompat(peers, '0.2.0'), {
    ok: false,
    incompatible: { '@deepseek-ai/dsh': '^0.1.6' },
  }, 'only the genuinely unsatisfied peer is reported')
})

await checkAsync('5. runtime version override + installed manifest reads round-trip', async () => {
  process.env.DSH_RUNTIME_VERSION = '9.9.9-rc.1'
  resetRuntimeVersionCacheForTests()
  try {
    assert.equal(resolveDshRuntimeVersion(), '9.9.9-rc.1', 'the env override wins and is cached')
  } finally {
    delete process.env.DSH_RUNTIME_VERSION
    resetRuntimeVersionCacheForTests()
  }

  const profile = mkdtempSync(join(tmpdir(), 'dsh-peer-compat-'))
  try {
    const pkgDir = join(profile, 'node_modules', '@deepseek-ai', 'dsh-fake-plugin')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
      name: '@deepseek-ai/dsh-fake-plugin',
      version: '1.4.2',
      peerDependencies: { '@deepseek-ai/dsh': '^0.1.6', esbuild: '>=0.17.0' },
    }))
    const info = readInstalledDshPeers(profile, '@deepseek-ai/dsh-fake-plugin')
    assert.deepEqual(info, {
      version: '1.4.2',
      peers: { '@deepseek-ai/dsh': '^0.1.6' },
      enginesDsh: null,
    }, 'the manifest read filters to dsh peers and carries the exact version')

    // engines.dsh is the host's FIRST and exclusive rule: declaring it makes
    // peerDependencies irrelevant at boot.
    writeFileSync(join(profile, 'node_modules', '@deepseek-ai', 'dsh-fake-plugin', 'package.json'), JSON.stringify({
      name: '@deepseek-ai/dsh-fake-plugin',
      version: '1.4.2',
      engines: { dsh: '>=0.2.0' },
      peerDependencies: { '@deepseek-ai/dsh': '^0.1.6' },
    }))
    assert.equal(readInstalledDshPeers(profile, '@deepseek-ai/dsh-fake-plugin').enginesDsh, '>=0.2.0',
      'an engines.dsh range rides along so the precheck applies the host rule')
    assert.equal(readInstalledDshPeers(profile, '@deepseek-ai/dsh-absent'), null, 'a missing manifest is null, not a throw')
    assert.equal(readInstalledDshPeers(profile, ''), null)

    const verdict = evaluateDshPeerCompat(info.peers, '0.1.7-rc.2')
    assert.deepEqual(verdict, { ok: true, incompatible: {} }, 'the real production range evaluates compatible')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

check('6. versionExemptionFor reads the host compatibility.json grants (same records dsh plugin allow-version writes)', () => {
  // 宿主格式（app-boot profile-compatibility.ts）：<profile>/compatibility.json,
  // { "name@exactVersion": ["<exact runtime>", ...] }；键精确匹配 name@version,
  // 值必须包含**当前** runtime 才算豁免。assessInstalledCompat 据此放过已豁免
  // 的包（宿主照常引导它），缺失/损坏/形状不对一律读作「无豁免」——方向保守，
  // 预检宁可多一次警示也不替宿主放行。
  const profile = mkdtempSync(join(tmpdir(), 'peer-compat-exempt-'))
  try {
    writeFileSync(join(profile, 'compatibility.json'), JSON.stringify({
      'some-plugin@1.0.0': ['9.9.9'],
      'granted-plugin@2.0.0': ['0.2.0-rc.1', '0.1.9'],
      'bad-shape@3.0.0': 'not-a-list',
      'not-a-version-key': ['0.2.0-rc.1'],
      // 宿主 isVersionList 要求列表每一项都是精确 semver，任一项非法则**整条
      // 记录作废**；这里必须同款拒绝，否则宿主会跳过该插件而面板说「已豁免」。
      'tainted-list@4.0.0': ['0.2.0-rc.1', 'latest'],
    }, null, 2))
    const exempted = versionExemptionFor(profile, '0.2.0-rc.1')
    assert.equal(exempted('granted-plugin', '2.0.0'), true, 'an exact name@version grant naming this runtime exempts')
    assert.equal(exempted('some-plugin', '1.0.0'), false, 'a grant naming a DIFFERENT runtime does not')
    assert.equal(exempted('granted-plugin', '2.0.1'), false, 'a different plugin version is a different key')
    assert.equal(exempted('absent-plugin', '1.0.0'), false, 'an unlisted package is not exempted')
    assert.equal(exempted('bad-shape', '3.0.0'), false, 'a non-list value reads as absent (conservative)')
    assert.equal(exempted('tainted-list', '4.0.0'), false, 'one non-semver entry voids the record, exactly as the host reads it')
    assert.equal(exempted('granted-plugin', null), false, 'an unreadable installed version is never exempted')
    assert.equal(versionExemptionFor(profile, '0.1.9')('granted-plugin', '2.0.0'), true, 'the runtime version is the predicate parameter, not ambient state')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

check('7. versionExemptionFor treats a missing or broken compatibility.json as no exemptions', () => {
  const profile = mkdtempSync(join(tmpdir(), 'peer-compat-exempt-missing-'))
  try {
    assert.equal(versionExemptionFor(profile, '0.2.0-rc.1')('any-plugin', '1.0.0'), false, 'a missing file grants nothing')
    writeFileSync(join(profile, 'compatibility.json'), '{not json')
    assert.equal(versionExemptionFor(profile, '0.2.0-rc.1')('any-plugin', '1.0.0'), false, 'a broken file grants nothing')
    writeFileSync(join(profile, 'compatibility.json'), '["not", "an", "object"]')
    assert.equal(versionExemptionFor(profile, '0.2.0-rc.1')('any-plugin', '1.0.0'), false, 'a non-object shape grants nothing')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

check('7b. versionExemptionFor mirrors the host record rules exactly (key shape, all-canonical list, whole-record drop)', () => {
  // 宿主 readProfileCompatibility（app-boot profile-compatibility.ts）逐条校验、
  // 任一不过整条记录丢弃：键须过 PACKAGE_NAME（小写 npm 名正则）+ canonical
  // 精确版本（isExactPluginVersion：semver 解析成立且字符串是解析结果的规范
  // 拼写——v 前缀拒绝、+build 接受），版本列表须全为 canonical exact。本读取
  // 器宽松一丝，面板就会替宿主说「已豁免」——方向必须保守。
  const profile = mkdtempSync(join(tmpdir(), 'peer-compat-exempt-strict-'))
  try {
    writeFileSync(join(profile, 'compatibility.json'), JSON.stringify({
      // 混入一个 v 前缀项：宿主 isVersionList 整条拒绝——不得读作有效豁免。
      'v-prefixed@1.0.0': ['v0.2.2-rc.1', '0.2.2-rc.1'],
      // 全 canonical 列表 + 合法键：豁免成立。
      'clean@2.0.0': ['0.2.2-rc.1'],
      // +build 元数据：键与列表项都按规范拼写接受（宿主 isExactPluginVersion 同款）。
      'built@1.0.0+build.1': ['0.2.2-rc.1+build.7'],
      // 大写包名键：宿主 PACKAGE_NAME 只收小写 npm 名——整条丢弃。
      'Mixed-Case@3.0.0': ['0.2.2-rc.1'],
    }, null, 2))
    const exempted = versionExemptionFor(profile, '0.2.2-rc.1')
    assert.equal(exempted('v-prefixed', '1.0.0'), false, 'one v-prefixed list entry voids the whole record, exactly as the host reads it')
    assert.equal(exempted('clean', '2.0.0'), true, 'an all-canonical list under a valid key still exempts')
    assert.equal(exempted('built', '1.0.0+build.1'), false, 'exact comparison: the grant names 0.2.2-rc.1+build.7, not the bare runtime')
    assert.equal(versionExemptionFor(profile, '0.2.2-rc.1+build.7')('built', '1.0.0+build.1'), true, 'a canonical +build key and list item grant when the runtime matches exactly')
    assert.equal(exempted('Mixed-Case', '3.0.0'), false, 'an uppercase package-name key fails the host PACKAGE_NAME regex and is dropped')
    // v 前缀的插件版本键同样整条拒绝。
    writeFileSync(join(profile, 'compatibility.json'), JSON.stringify({ 'vp@v2.0.0': ['0.2.2-rc.1'] }))
    assert.equal(versionExemptionFor(profile, '0.2.2-rc.1')('vp', 'v2.0.0'), false, 'a v-prefixed KEY version is not canonical — record dropped')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

check('8. package.json engines.dsh carries BOTH a verified floor and an unverified-minor ceiling', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const declared = manifest?.engines?.dsh
  assert.equal(typeof declared, 'string', 'package.json must declare engines.dsh — the host admission gate reads nothing else')
  // Two independent invariants, because each one alone has already shipped broken:
  //   (a) a floor  — absent in v1.28.0, so the gate admitted every runtime;
  //   (b) a ceiling — absent in v1.29.0, so the gate admitted 0.3 and 1.0 too.
  assert.ok(/>=/.test(declared), `engines.dsh needs a lower bound (got ${JSON.stringify(declared)})`)
  assert.ok(/</.test(declared), `engines.dsh needs an upper bound (got ${JSON.stringify(declared)}) — without it the host gate admits every future minor`)
  // A bare ceiling is a half-open promise: under includePrerelease it still
  // admits the next minor's release candidates. Require the `-0` fence.
  assert.ok(/<[^<]*?-0(\s|$)/.test(declared),
    `engines.dsh 的上界必须带 -0 围栏（got ${JSON.stringify(declared)}）—— 裸 <0.5.0 在 includePrerelease 下仍放行 0.5.0-rc.1`)
  assert.equal(satisfiesDshRange('0.1.7-rc.2', declared), true, 'the declared floor must admit the verified floor')
  assert.equal(satisfiesDshRange('0.4.0-rc.1', declared), true, 'the declared range must admit the verification baseline')
  assert.equal(satisfiesDshRange('0.5.0-rc.1', declared), false, 'the declared ceiling must reject the first unverified minor, rc included')
  assert.equal(satisfiesDshRange('0.5.0', declared), false, 'the declared ceiling must reject the first unverified minor release')
  // And the README/COMPAT surface states the same ceiling, so a user reading the
  // badge is not told a wider promise than the gate enforces.
  const compat = readFileSync(new URL('../docs/COMPAT.md', import.meta.url), 'utf8')
  assert.ok(compat.includes('0.5.0'),
    'docs/COMPAT.md 的版本策略头应声明与 engines.dsh 相同的上界（提到 0.5.0）')
})

await checkAsync('9. engines.dsh is evaluated PLAIN (no workspace substitution): workspace:* refuses, the same value as a peer still passes', async () => {
  // The host's engines branch runs `satisfies(runtimeVersion, range)` on the
  // LITERAL string (plugin-compatibility.ts:41-43, 53-57): pnpm rewrites
  // workspace: protocols in dependencies at publish but NOT in engines, so a
  // monorepo package that ships `engines.dsh: workspace:*` is judged unmet
  // there and boot skips the bundle. The precheck must warn exactly like
  // that — while the peers branch keeps its substitution.
  const { satisfiesPlainDshRange } = await import('../lib/peer-compat.js')
  assert.equal(typeof satisfiesPlainDshRange, 'function', 'peer-compat exports the plain (engines) evaluator')
  assert.equal(satisfiesPlainDshRange('0.2.1-rc.2', 'workspace:*'), false, 'engines.dsh workspace:* is unmet (the host compares the raw string)')
  assert.equal(satisfiesPlainDshRange('0.2.1-rc.2', 'workspace:^'), false, 'engines.dsh workspace:^ is unmet too')
  assert.equal(satisfiesPlainDshRange('0.2.1-rc.2', 'workspace:~'), false, 'engines.dsh workspace:~ is unmet too')
  assert.equal(satisfiesPlainDshRange('0.2.1-rc.2', ''), false, 'an empty engines.dsh stays unmet on the plain path')
  assert.equal(satisfiesPlainDshRange('0.2.1-rc.2', '>=0.1.7-rc.2 <0.3.0-0'), true, 'a real engines.dsh range evaluates identically on the plain path')
  // The peers path keeps the substitution — same values, still satisfied.
  assert.equal(satisfiesDshRange('0.2.1-rc.2', 'workspace:*'), true, 'peerDependencies workspace:* still names the current runtime')
  assert.equal(satisfiesDshRange('0.2.1-rc.2', 'workspace:^'), true, 'peerDependencies workspace:^ still names the current runtime')
  assert.equal(satisfiesDshRange('0.2.1-rc.2', 'workspace:~'), true, 'peerDependencies workspace:~ still names the current runtime')

  // End to end through the precheck (assessInstalledCompat): the engines.dsh
  // verdict must follow the plain path, the peers verdict the substituted one.
  const { assessInstalledCompat } = await import('../lib/plugin-admin.js')
  const profile = mkdtempSync(join(tmpdir(), 'peer-compat-engines-'))
  try {
    process.env.DSH_RUNTIME_VERSION = '0.2.1-rc.2'
    resetRuntimeVersionCacheForTests()
    const pkgDir = join(profile, 'node_modules', '@deepseek-ai', 'dsh-fake-engine-plugin')
    const writeFixture = (/** @type {Record<string, unknown>} */ manifestExtra) => {
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-fake-engine-plugin', version: '1.0.0', ...manifestExtra }))
    }
    writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'profile-fixture', version: '0.0.0', dependencies: { '@deepseek-ai/dsh-fake-engine-plugin': '^1.0.0' } }))

    writeFixture({ engines: { dsh: 'workspace:*' }, peerDependencies: { '@deepseek-ai/dsh': '^0.1.6' } })
    const enginesVerdict = assessInstalledCompat(profile, null)
    assert.equal(enginesVerdict.ok, false, 'engines.dsh workspace:* is flagged incompatible (the host skips this bundle at boot)')
    assert.deepEqual(enginesVerdict.rows[0]?.incompatible, { 'engines.dsh': 'workspace:*' }, 'the row names engines.dsh with its literal range')

    writeFixture({ peerDependencies: { '@deepseek-ai/dsh': 'workspace:*' } })
    const peersVerdict = assessInstalledCompat(profile, null)
    assert.equal(peersVerdict.ok, true, 'the same workspace value as a peerDependency stays compatible')
    assert.deepEqual(peersVerdict.rows, [], 'no warning rows for the peers shape')
  } finally {
    delete process.env.DSH_RUNTIME_VERSION
    resetRuntimeVersionCacheForTests()
    rmSync(profile, { recursive: true, force: true })
  }
})

console.log(results.join('\n'))
console.log(`verify-peer-compat OK: ${results.length} checks`)
