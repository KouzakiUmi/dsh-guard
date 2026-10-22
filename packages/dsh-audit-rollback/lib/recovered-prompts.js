/**
 * 被回滚轮次的用户提示文本（契约 §10.6 第 7 条 / §10.11 降级）。
 *
 * DSH 会话不可截断：回滚只改文件。把该轮用户提示落到
 * `<stateDir>/recovered-prompts/<sessionId>-t<turn>.txt`，供复制重发。
 * 纯 node:*，CLI 与插件共用。
 */

import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { safeMkdir, safeStateWrite } from './ledger.js'

const MAX_PROMPT_CHARS = 200_000

/** 安全文件名片段：避免 sessionId 破坏路径。 */
export function promptFileStem(sessionId, turn) {
  const sid = typeof sessionId === 'string' && sessionId.length > 0
    ? sessionId.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 96)
    : 'unknown'
  const t = Number.isSafeInteger(turn) ? turn : -1
  return `${sid}-t${t}`
}

export function recoveredPromptPath(stateDir, sessionId, turn) {
  return join(stateDir, 'recovered-prompts', `${promptFileStem(sessionId, turn)}.txt`)
}

/**
 * 尽力从会话事件抽出最近一条人类用户提示（非 tool / agent-instructions）。
 * @param {object|null|undefined} session
 * @returns {string|null}
 */
export function extractLatestUserPrompt(session) {
  try {
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : null
    if (!Array.isArray(events)) return null
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]
      if (!event || event.type !== 'user/message') continue
      const kind = event.data?.source?.kind
      if (kind === 'tool' || kind === 'agent-instructions') continue
      const text = renderPromptBlocks(event.data?.content)
      if (typeof text === 'string' && text.trim().length > 0) {
        return text.length > MAX_PROMPT_CHARS ? `${text.slice(0, MAX_PROMPT_CHARS)}\n…[truncated]` : text
      }
    }
  } catch {
    return null
  }
  return null
}

function renderPromptBlocks(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'text' && typeof block.content === 'string') parts.push(block.content)
  }
  const joined = parts.join('\n').trim()
  return joined.length > 0 ? joined : null
}

/**
 * 写入（或覆盖）某轮的可复制提示文件。
 * @returns {{ ok: boolean, path: string|null, reason: string|null }}
 */
export function writeRecoveredPrompt(stateDir, { sessionId, turn, text, meta = {} } = {}) {
  if (typeof stateDir !== 'string' || stateDir.length === 0) {
    return { ok: false, path: null, reason: 'NO_STATE_DIR' }
  }
  const path = recoveredPromptPath(stateDir, sessionId, turn)
  const body = typeof text === 'string' ? text : ''
  const header = [
    `# dsh-audit-rollback recovered prompt`,
    `# session=${sessionId}`,
    `# turn=${turn}`,
    `# updatedAt=${new Date().toISOString()}`,
    meta.source ? `# source=${meta.source}` : null,
    meta.note ? `# note=${meta.note}` : null,
    '',
  ].filter((line) => line !== null).join('\n')
  try {
    safeMkdir(join(stateDir, 'recovered-prompts'))
    try { unlinkSync(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
    safeStateWrite(path, `${header}${body.length > 0 ? body : '(本轮未捕获到可复制的用户提示文本)'}\n`, { exclusive: true })
    return { ok: true, path, reason: null }
  } catch (error) {
    return { ok: false, path, reason: error && error.message ? error.message : String(error) }
  }
}

/** 读取已落盘提示正文（去掉 `#` 头）；缺失返回 null。 */
export function readRecoveredPrompt(stateDir, sessionId, turn) {
  try {
    const raw = readFileSync(recoveredPromptPath(stateDir, sessionId, turn), 'utf8')
    const lines = raw.split(/\r?\n/)
    while (lines.length > 0 && (lines[0].startsWith('#') || lines[0] === '')) lines.shift()
    const text = lines.join('\n').replace(/\n$/, '')
    return text.length > 0 ? text : null
  } catch {
    return null
  }
}
