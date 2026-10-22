/**
 * 离线自测。断言名与契约第 8.2 节一一对应，便于机械复核。
 */
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildReviewContext } from '../lib/context.js'
import './runtime.mjs'
const { apply, queryGrants } = await import('../lib/index.js')
import { REVIEW_POLICY, parseDecision, resolveReviewRoute } from '../lib/policy.js'

// 授权记忆的可授权性判定要求目录链可信且非敏感根。
// Windows 上 os.tmpdir() 落在 %LOCALAPPDATA%\Temp，而 AppData 是敏感段，
// fixture 会被判成过宽根 —— 所以那里用 D 盘根。其它平台用系统临时目录：
// 硬编码 D:\ 在 Linux 上不是绝对路径，会让所有路径判定提前失败（CI 曾因此变红）。
const tmpBase = process.platform === 'win32' ? 'D:\\' : tmpdir()
const root = mkdtempSync(join(tmpBase, 'dsh-selftest-'))
// 保留一个临时目录供需要 profile 的用例使用（授权记忆本身已不需要它）。
const profileDir = mkdtempSync(join(tmpBase, 'dsh-selftest-profile-'))
// 任何退出路径（含未捕获异常）都要清理，否则失败一次就在 D 盘根留两个目录。
process.on('exit', () => {
  for (const p of [root, profileDir]) {
    try { rmSync(p, { recursive: true, force: true }) } catch { /* 尽力而为 */ }
  }
})

let failed = 0

function pass(name) {
  console.log(`PASS ${name}`)
}

function fail(name, error) {
  failed += 1
  const message = error instanceof Error ? error.message : String(error)
  console.error(`FAIL ${name}: ${message}`)
}

function check(name, fn) {
  try {
    fn()
    pass(name)
  } catch (error) {
    fail(name, error)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    pass(name)
  } catch (error) {
    fail(name, error)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message ?? '断言失败')
}

function bytes(text) {
  return Buffer.byteLength(text, 'utf8')
}

const LEGAL = [
  { risk: 'low', decision: 'allow' },
  { risk: 'medium', decision: 'allow' },
  { risk: 'medium', decision: 'deny' },
  { risk: 'medium', decision: 'deny', reason: 'scope is wider than authorized' },
  { risk: 'high', decision: 'deny' },
  { risk: 'high', decision: 'deny', reason: 'secret leaves the trust boundary' },
]

check('合法决策解析：6 种合法形状全部通过', () => {
  assert(LEGAL.length === 6, `期望 6 种，实际 ${LEGAL.length}`)
  for (const shape of LEGAL) {
    const parsed = parseDecision(JSON.stringify(shape))
    assert(parsed.risk === shape.risk && parsed.decision === shape.decision, JSON.stringify(shape))
    if (shape.reason === undefined) assert(parsed.reason === undefined, 'allow/无理由 deny 不应带 reason')
    else assert(parsed.reason === shape.reason, 'reason 未保留')
  }
})

function rejects(text, messageIncludes) {
  let caught
  try {
    parseDecision(text)
  } catch (error) {
    caught = error
  }
  if (caught === undefined) throw new Error(`应当抛错：${text}`)
  if (messageIncludes !== undefined && !String(caught.message).includes(messageIncludes)) {
    throw new Error(`错误文案不含「${messageIncludes}」：${caught.message}`)
  }
}

check('非法决策拒绝：low+deny', () => {
  rejects('{"risk":"low","decision":"deny"}')
})

check('非法决策拒绝：high+allow', () => {
  rejects('{"risk":"high","decision":"allow"}')
})

check('非法决策拒绝：allow 带 reason', () => {
  rejects('{"risk":"low","decision":"allow","reason":"no"}')
  rejects('{"risk":"medium","decision":"allow","reason":"no"}')
})

check('非法决策拒绝：重复成员', () => {
  // 覆盖后仍是合法的 low+allow / medium+deny。只有顶层重复成员检测能拦住。
  rejects('{"risk":"low","decision":"allow","risk":"low"}', 'repeats a JSON member')
  rejects('{"risk":"medium","decision":"deny","reason":"a","reason":"b"}', 'repeats a JSON member')
})

check('非法决策拒绝：非 JSON', () => {
  rejects('not json')
  rejects('')
  rejects('```json\\n{"risk":"low","decision":"allow"}')
})

check('非法决策拒绝：数组', () => {
  // 文案必须来自「非对象」分支。去掉 Array.isArray / null 判断后，这条不会再命中该文案。
  rejects('[{"risk":"low","decision":"allow"}]', 'must be one JSON object')
  rejects('null', 'must be one JSON object')
})

check('路由解析：配置齐全 → 用配置路由', () => {
  const resolved = resolveReviewRoute({
    reviewerProvider: 'review-provider',
    reviewerModel: 'review-model',
    reviewerEffort: 'high',
    fallbackToSessionRoute: true,
  }, { provider: 'session-provider', model: 'session-model' })
  assert(resolved.ok === true, '应当成功')
  assert(resolved.route.source === 'config', resolved.route.source)
  assert(resolved.route.provider === 'review-provider' && resolved.route.model === 'review-model', '未使用配置路由')
  assert(resolved.route.reasoningEffort === 'high', '非空 effort 应当附带')
})

check('路由解析：配置为空 + fallbackToSessionRoute: true → 用会话路由', () => {
  const resolved = resolveReviewRoute({
    reviewerProvider: '',
    reviewerModel: '',
    reviewerEffort: '',
    fallbackToSessionRoute: true,
  }, { provider: 'session-provider', model: 'session-model' })
  assert(resolved.ok === true, '应当成功')
  assert(resolved.route.source === 'session', resolved.route.source)
  assert(resolved.route.provider === 'session-provider' && resolved.route.model === 'session-model', '未使用会话路由')
  assert(resolved.route.reasoningEffort === undefined, '会话回退不应附带 effort')
})

check('路由解析：配置不全 + fallback 关 → fail-closed', () => {
  const resolved = resolveReviewRoute({
    reviewerProvider: 'only-provider',
    reviewerModel: '',
    reviewerEffort: 'high',
    fallbackToSessionRoute: false,
  }, { provider: 'session-provider', model: 'session-model' })
  assert(resolved.ok === false, '应当失败')
  assert(typeof resolved.reason === 'string' && resolved.reason.includes('incomplete'), resolved.reason)
})

const pendingAction = {
  mode: 'native',
  name: 'edit',
  description: 'edit one file',
  parameters: { type: 'object' },
  arguments: '{"path":"PENDING-ARG-KEEP"}',
}

function sampleContext(extra) {
  return buildReviewContext({
    policy: `${REVIEW_POLICY}\nPOLICY-BODY-KEEP`,
    cwd: 'D:/review-cwd',
    projectInstructions: [{ source: { kind: 'agent-instructions' }, content: 'PROJECT-BODY-KEEP' }],
    history: [
      { role: 'fact', content: 'H0-OLDEST' },
      { role: 'human-instruction', content: 'H1-MIDDLE' },
      { role: 'constraint', content: 'H2-NEWEST' },
    ],
    historyAvailable: true,
    includeProjectInstructions: true,
    pendingAction,
    maxContextBytes: 1_000_000,
    historyLimit: 20,
    ...extra,
  })
}

check('historyLimit=0 省略历史且保留待审动作', () => {
  const text = sampleContext({ historyLimit: 0 })
  assert(!text.includes('RECENT_HISTORY'), '零条历史不得发送历史分区')
  assert(!text.includes('H0-OLDEST') && !text.includes('H2-NEWEST'), '零条历史不得发送旧内容')
  assert(text.includes('PENDING-ARG-KEEP'), '待审动作必须保留')
  assert(sampleContext({ historyLimit: 1 }).includes('H2-NEWEST'), '非零上限仍保留最新历史')
})

check('上下文组装：分区顺序正确', () => {
  const text = sampleContext()
  const titles = ['POLICY', 'ENVIRONMENT', 'PROJECT_INSTRUCTIONS', 'RECENT_HISTORY', 'PENDING_ACTION']
  let cursor = -1
  for (const title of titles) {
    const at = text.indexOf(`${title}\n`)
    assert(at > cursor, `${title} 顺序错误：${at} <= ${cursor}`)
    cursor = at
  }
  assert(text.includes('POLICY-BODY-KEEP'), '策略正文缺失')
  assert(text.includes('D:/review-cwd'), 'cwd 缺失')
  assert(text.includes('PROJECT-BODY-KEEP'), '项目指令缺失')
  assert(text.includes('H0-OLDEST') && text.includes('H2-NEWEST'), '历史缺失')
  assert(text.includes('PENDING-ARG-KEEP'), '待审动作缺失')
  assert(!text.includes('RECENT_HISTORY\n[]'), '空历史不应写成空数组')
})

check('上下文裁剪：先裁 RECENT_HISTORY', () => {
  const full = sampleContext()
  const trimmed = sampleContext({ maxContextBytes: bytes(full) - 1 })
  assert(trimmed.includes('PROJECT-BODY-KEEP'), '尚未裁历史完就动了项目指令')
  assert(trimmed.includes('PROJECT_INSTRUCTIONS'), '项目指令分区不应先消失')
  assert(!trimmed.includes('H0-OLDEST'), '应当先丢掉最旧历史')
  assert(trimmed.includes('H2-NEWEST'), '最新历史应尽量保留')
  assert(trimmed.indexOf('PROJECT_INSTRUCTIONS') < trimmed.indexOf('RECENT_HISTORY'), '裁剪后分区顺序被打乱')
})

check('上下文裁剪：POLICY 不被裁剪', () => {
  const fixed = sampleContext({
    history: [],
    historyAvailable: false,
    projectInstructions: [],
    includeProjectInstructions: false,
  })
  const trimmed = sampleContext({ maxContextBytes: bytes(fixed) })
  assert(trimmed.includes('POLICY-BODY-KEEP'), 'POLICY 正文被裁')
  assert(trimmed.includes(REVIEW_POLICY), '固定策略被裁')
  assert(!trimmed.includes('RECENT_HISTORY'), '预算只够固定分区时仍留下历史')
  assert(!trimmed.includes('PROJECT_INSTRUCTIONS'), '预算只够固定分区时仍留下项目指令')
  assert(trimmed.startsWith('POLICY\n'), 'POLICY 分区丢失')
})

check('上下文裁剪：PENDING_ACTION 不被裁剪', () => {
  const fixed = sampleContext({
    history: [],
    historyAvailable: false,
    projectInstructions: [],
    includeProjectInstructions: false,
  })
  const trimmed = sampleContext({ maxContextBytes: bytes(fixed) })
  assert(trimmed.includes('PENDING_ACTION'), 'PENDING_ACTION 分区丢失')
  assert(trimmed.includes('PENDING-ARG-KEEP'), '待审参数被裁')
  assert(trimmed.includes('"name":"edit"'), '待审动作名称被裁')
})

function decisionStream(text, extraChunks = []) {
  return (async function* () {
    if (extraChunks.length === 0) yield { type: 'text-delta', index: 0, text }
    else {
      for (const chunk of extraChunks) yield chunk
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

/**
 * 假 ctx 桩：只记录订阅与模型请求，不连接宿主。
 * plugin-smoke 使用同一形状。
 */
function fakeCtx(options = {}) {
  const listeners = []
  const calls = { registerAuto: 0, stream: 0, info: [], warn: [], approvals: [] }
  const ctx = {
    listeners,
    calls,
    logger: {
      info(line) { calls.info.push(line) },
      warn(line) { calls.warn.push(line) },
    },
    approval: {
      overrideOf() {
        return options.policy ?? 'ask'
      },
      async request(request) {
        calls.approvals.push(request)
        return options.manualResponse ?? 'rejected'
      },
    },
    permissionPresets: {
      current() {
        return options.preset ?? 'auto'
      },
      registerAuto(admit) {
        calls.registerAuto += 1
        calls.admit = admit
        if (options.conflict) throw new Error('permission: preset "auto" is already registered')
        return () => { calls.admit = undefined }
      },
      set() {},
    },
    llm: {
      stream(request) {
        calls.stream += 1
        calls.lastRequest = request
        return options.stream(request)
      },
    },
    on(name, listener, opts) {
      const record = { name, listener, opts }
      listeners.push(record)
      return () => {
        const index = listeners.indexOf(record)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
  }
  // profileContext 是授权记忆 store 的唯一来源；生产运行时一定有，
  // 测试也必须有 —— 否则 preview() 恒为 store-unavailable，
  // HIGH-4 的正向用例（文案承诺会记住）无法成立。
  if (ctx.profileContext === undefined) ctx.profileContext = { dir: profileDir }
  return ctx
}

function session(extra = {}) {
  return {
    header: { cwd: 'D:/review-cwd' },
    requestHeader() {
      return { config: { provider: 'session-provider', model: 'session-model' }, tools: [{ name: 'edit', description: 'edit one file', parameters: { type: 'object' } }] }
    },
    snapshotEvents() {
      return extra.events ?? []
    },
    ...extra,
  }
}

function execOf(overrides = {}) {
  return {
    name: 'edit',
    arguments: { path: 'a.txt', note: 'PENDING-ARG-KEEP' },
    callId: 'call-1',
    rootCallId: 'call-1',
    parent: undefined,
    signal: new AbortController().signal,
    agent: { session: session() },
    ...overrides,
  }
}

async function gate(options, execOverrides = {}, nextImpl) {
  // 传 options.ctx 可复用同一个运行时（连同它的授权记忆），用于验证跨调用行为。
  // 复用时不再 apply —— 重复 apply 会建出第二个运行时，授权记忆也就不再是同一份。
  const ctx = options.ctx ?? fakeCtx(options)
  if (options.ctx === undefined) {
    apply(ctx, {
      enabled: true,
      reviewerProvider: options.reviewerProvider ?? 'review-provider',
      reviewerModel: options.reviewerModel ?? 'review-model',
      reviewerEffort: options.reviewerEffort ?? '',
      fallbackToSessionRoute: options.fallbackToSessionRoute ?? true,
      timeoutMs: options.timeoutMs ?? 20000,
      logDecisions: false,
      maxContextBytes: options.maxContextBytes ?? 32768,
    })
  }
  const sub = ctx.listeners.find((item) => item.name === 'tools/pre-execute')
  if (!sub) throw new Error('未注册 tools/pre-execute')
  let nextCalls = 0
  const downstream = { kind: 'allow', via: 'next' }
  const next = nextImpl ?? (async () => {
    nextCalls += 1
    return downstream
  })
  const result = await sub.listener(execOf(execOverrides), async () => {
    nextCalls += 1
    return nextImpl ? nextImpl() : downstream
  })
  return { ctx, result, nextCalls, downstream }
}

await checkAsync('审查失败 fail-closed：假 llm 流报错', async () => {
  const { result, nextCalls } = await gate({
    stream() {
      return (async function* () {
        throw new Error('upstream broke')
      })()
    },
  })
  assert(result.kind === 'deny', `期望 deny，实际 ${result.kind}`)
  assert(result.kind !== 'ask', '失败不得转人工')
  assert(nextCalls === 0, '失败不得执行下游')
  assert(String(result.reason).includes('failed'), result.reason)
  assert(String(result.reason).includes('upstream broke'), result.reason)
})

await checkAsync('审查失败 fail-closed：返回非法 JSON', async () => {
  const { result, nextCalls } = await gate({
    stream() {
      return decisionStream('this is not a decision')
    },
  })
  assert(result.kind === 'deny', `期望 deny，实际 ${result.kind}`)
  assert(result.kind !== 'ask', '非法输出不得转人工')
  assert(nextCalls === 0, '非法输出不得执行下游')
  assert(String(result.reason).includes('failed'), result.reason)
})

await checkAsync('审查失败 fail-closed：超时', async () => {
  const { result, nextCalls } = await gate({
    timeoutMs: 30,
    stream(request) {
      return (async function* () {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000)
          const onAbort = () => {
            clearTimeout(timer)
            reject(request.signal.reason ?? new Error('aborted'))
          }
          if (request.signal?.aborted) {
            onAbort()
            return
          }
          request.signal?.addEventListener('abort', onAbort, { once: true })
        })
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  })
  assert(result.kind === 'deny', `期望 deny，实际 ${result.kind}`)
  assert(result.kind !== 'ask', '超时不得转人工')
  assert(nextCalls === 0, '超时不得执行下游')
  assert(String(result.reason).includes('failed'), result.reason)
})

await checkAsync('deny + ask → 官方人工请求，拒绝不放行', async () => {
  const { ctx, result, nextCalls } = await gate({
    policy: 'ask',
    stream() {
      return decisionStream('{"risk":"medium","decision":"deny","reason":"target not authorized"}')
    },
  })
  assert(result.kind === 'deny', `期望 deny，实际 ${result.kind}`)
  assert(nextCalls === 1, '人工分支应先询问下游')
  assert(ctx.calls.approvals.length === 1, '必须使用官方 request')
  const request = ctx.calls.approvals[0]
  assert(String(request.reason).includes('target not authorized'), request.reason)
  assert(request.displayReason?.zh?.includes('中风险'), request.displayReason?.zh)
  assert(request.displayReason?.zh?.includes('60秒未响应自动拒绝'), request.displayReason?.zh)
  // HIGH-4：提示必须说清「会不会被记住」。本例的调用没有可授权的目标路径
  // （exec.arguments 为空），因此只能承诺单次生效。
  assert(/仅对这一次调用生效/.test(request.displayReason?.zh), `必须声明单次生效：${request.displayReason?.zh}`)
  assert(!/放行后将同时记住/.test(request.displayReason?.zh), '不可授权时不得承诺会记住目录')
  assert(typeof request.displayReason?.en === 'string', '缺少英文 displayReason')
  assert(request.signal instanceof AbortSignal, '必须向官方审批传请求级取消信号')
})

// 正向：可授权的调用必须在提示里写明会记住什么、作用域多大。
await checkAsync('可授权调用的提示必须声明将记住目录与作用域', async () => {
  const grantDir = mkdtempSync(join(root, 'grantable-'))
  mkdirSync(join(grantDir, 'sub'), { recursive: true })
  const { ctx } = await gate(
    { policy: 'ask', stream() { return decisionStream('{"risk":"medium","decision":"deny","reason":"outside workspace"}') } },
    { arguments: { file_path: join(grantDir, 'sub', 'new.txt') } },
  )
  const request = ctx.calls.approvals[0]
  assert(/放行后本次运行内不再询问/.test(request.displayReason?.zh), `必须声明会记住目录：${request.displayReason?.zh}`)
  // 作用域必须说清楚是「本次运行」而不是长期 —— 授权不落盘、重启即失效。
  assert(/重启 DSH 后恢复逐次询问/.test(request.displayReason?.zh), '必须写明作用域止于重启')
  assert(/敏感路径/.test(request.displayReason?.zh), '必须说明哪些情况仍会询问')
  // 文案必须把路径说清楚（用户要能核对授权的是哪个目录）
  assert(new RegExp(`${grantDir.replace(/\\/g, '\\\\')}`).test(request.displayReason?.zh),
    `文案必须含具体授权目录：${request.displayReason?.zh}`)
  // MEDIUM-4：命令正文只进 displayReason，reason 会进持久会话事件流。
  assert(!/file_path=/.test(String(request.reason)), `reason 不得含命令正文：${request.reason}`)
  assert(/file_path=/.test(request.displayReason?.zh), 'displayReason 应含具体目标')
  rmSync(root, { recursive: true, force: true })
})

await checkAsync('deny + never → 返回 kind: deny', async () => {
  const { result, nextCalls } = await gate({
    policy: 'never',
    stream() {
      return decisionStream('{"risk":"high","decision":"deny","reason":"secret exfiltration"}')
    },
  })
  assert(result.kind === 'deny', `期望 deny，实际 ${result.kind}`)
  assert(nextCalls === 0, 'never 下不得继续下游')
  assert(result.info?.name === 'AutoReviewDeniedError', result.info?.name)
  assert(result.info?.code === 'AUTO_REVIEW_DENIED', result.info?.code)
  assert(result.info?.reason === 'secret exfiltration', result.info?.reason)
  assert(String(result.reason).includes('its body was not executed'), result.reason)
})

await checkAsync('allow → 调用 next() 且结果透传', async () => {
  const { result, nextCalls, downstream, ctx } = await gate({
    reviewerProvider: 'review-provider',
    reviewerModel: 'review-model',
    reviewerEffort: 'high',
    stream() {
      return decisionStream('{"risk":"low","decision":"allow"}')
    },
  })
  assert(nextCalls === 1, 'allow 必须调用 next()')
  assert(result === downstream, 'allow 必须透传 next() 的结果')
  assert(ctx.calls.lastRequest?.provider === 'review-provider', '审查请求未使用配置 provider')
  assert(ctx.calls.lastRequest?.model === 'review-model', '审查请求未使用配置 model')
  assert(ctx.calls.lastRequest?.reasoningEffort === 'high', '审查请求未带 effort')
  assert(ctx.calls.lastRequest?.temperature === 0, '温度应为 0')
})

await checkAsync('deny + ask + 下游非 allow → 透传下游结果', async () => {
  const downstreamDeny = { kind: 'deny', via: 'downstream', reason: 'later gate denied' }
  const { result, nextCalls } = await gate({
    policy: 'ask',
    stream() {
      return decisionStream('{"risk":"medium","decision":"deny","reason":"needs a human"}')
    },
  }, {}, async () => downstreamDeny)
  assert(nextCalls === 1, '应当先询问下游')
  assert(result === downstreamDeny, '下游非 allow 时必须原样返回下游结果，不能改成 ask')
  assert(result.kind !== 'ask', '不得改写成 ask')
})

await checkAsync('PTC 内层 run_code 会被审查', async () => {
  const { result, nextCalls, ctx } = await gate({
    policy: 'never',
    stream() {
      return decisionStream('{"risk":"high","decision":"deny","reason":"inner call"}')
    },
  }, { name: 'run_code', parent: { callId: 'outer-run-code' }, schema: { name: 'run_code', description: 'bound inner call', parameters: { type: 'object' } } })
  assert(ctx.calls.stream === 1, '内层 run_code 必须发起审查')
  assert(result.kind === 'deny', `内层审查拒绝应为 deny，实际 ${result.kind}`)
  assert(nextCalls === 0, 'never 下内层拒绝不得直接 next()')
  assert(result.info?.code === 'AUTO_REVIEW_DENIED', result.info?.code)
})

await checkAsync('受保护分区超 maxContextBytes → fail-closed', async () => {
  const { result, nextCalls, ctx } = await gate({
    maxContextBytes: 32,
    stream() {
      return decisionStream('{"risk":"low","decision":"allow"}')
    },
  })
  assert(result.kind === 'deny', `超限应为 deny，实际 ${result.kind}`)
  assert(result.kind !== 'ask', '超限不得转人工')
  assert(nextCalls === 0, '超限不得执行下游')
  assert(ctx.calls.stream === 0, '超限应在发起模型请求前失败')
  assert(String(result.reason).includes('failed'), result.reason)
  assert(String(result.reason).includes('protected sections'), result.reason)
})

await checkAsync('run_code 外层调用不被审查', async () => {
  const { result, nextCalls, downstream, ctx } = await gate({
    stream() {
      throw new Error('外层 run_code 不应发起审查')
    },
  }, { name: 'run_code', parent: undefined })
  assert(nextCalls === 1, '外层 run_code 应直接 next()')
  assert(result === downstream, '外层 run_code 应透传')
  assert(ctx.calls.stream === 0, '外层 run_code 不应调用 llm.stream')
})

// 授权记忆的撤销入口。2026-10-05：store.clear() 写了很久，但此前**没有任何调用方**
// —— 设置页与 RPC 都没接，用户根本没有拿回控制权的路径。queryGrants 是
// 设置页「撤销所有已授权目录」的 Host 侧实现，这里锁住它真的能用。
// 这条同时补上一个此前完全没验证过的集成：**用户放行 → 真的写入授权**。
// 之前没有任何测试走通它（写入分支依赖 SDK 异步带入的 approvalRequestId，
// 而测试夹具拦截了那次 append），所以「功能是否生效」一直无从证明。
await checkAsync('放行后授权生效、撤销后失效（集成）', async () => {
  const dir = join(profileDir, 'grant-target')
  mkdirSync(dir, { recursive: true })
  const target = join(dir, 'a.txt')

  // 第一次调用：人工放行 → 应写入授权
  const { ctx } = await gate(
    { policy: 'ask', manualResponse: 'allowed-once',
      stream() { return decisionStream('{"risk":"medium","decision":"deny","reason":"outside workspace"}') } },
    { arguments: { file_path: target } },
  )
  const listed = queryGrants(ctx)
  assert(listed.available === true, '授权列表应可用')
  assert(listed.grants.length === 1, `放行后应写入一条授权（实际 ${JSON.stringify(listed.grants)}）`)
  // execOf 默认工具名是 edit；授权粒度是「目录 + 操作类别」，类别必须记录正确
  assert(listed.grants[0].opClass === 'edit', `edit 应归为 edit（实际 ${listed.grants[0].opClass}）`)

  // 第二次调用同一目录：不应再产生人工审批请求
  const before = ctx.calls.approvals.length
  await gate(
    { policy: 'ask', manualResponse: 'allowed-once', ctx,
      stream() { return decisionStream('{"risk":"medium","decision":"deny","reason":"outside workspace"}') } },
    { arguments: { file_path: join(dir, 'b.txt') } },
  )
  assert(ctx.calls.approvals.length === before,
    `同目录第二次调用不应再询问（实际多出 ${ctx.calls.approvals.length - before} 次）`)

  // 撤销
  const one = queryGrants(ctx, { revoke: true, dir: listed.grants[0].dir, opClass: listed.grants[0].opClass })
  assert(one.revoked === true, '单条撤销必须成功')
  assert(one.grants.length === listed.grants.length - 1, '单条撤销只删一条')
  const revoked = queryGrants(ctx, { revoke: true })
  assert(revoked.revoked === true, '全部撤销必须成功')
  assert(revoked.grants.length === 0, '撤销后不得残留')
  assert(queryGrants(ctx).grants.length === 0, '撤销后列表为空')
})

// profileDir 必须在最后清理：撤销用例（上面）仍在用它建 store。
// 此前只删了 root，漏掉 profileDir —— 每跑一次就在 D 盘根留一个
// dsh-selftest-profile-* 目录，实测累积了 20 个。
rmSync(profileDir, { recursive: true, force: true })

if (failed > 0) {
  console.error(`selftest: ${failed} 项失败`)
  process.exit(1)
}
console.log('selftest: 全部通过')
