#!/usr/bin/env node
/**
 * B5 停止联动：session/disposed 写 abort / note / recovered-prompt，并按档位提示。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { readAllEntries } from '../lib/ledger.js'
import { recoveredPromptPath } from '../lib/recovered-prompts.js'

const TMP = mkdtempSync(join(tmpdir(), 'dsh-abort-link-'))
process.on('exit', () => {
  try { rmSync(TMP, { recursive: true, force: true }) } catch { /* 尽力 */ }
})

let passed = 0
const failed = []

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`[PASS] ${name}`)
  } catch (error) {
    failed.push({ name, error })
    console.log(`[FAIL] ${name} — ${error && error.message ? error.message : String(error)}`)
  }
}

function makeCtx() {
  const handlers = new Map()
  const infos = []
  const warns = []
  const cleanups = []
  const ctx = {
    logger: {
      info: (message) => infos.push(String(message)),
      warn: (message) => warns.push(String(message)),
    },
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    effect: (fn) => { cleanups.push(fn()) },
    inject: () => {},
    get: () => undefined,
    config: {},
  }
  return {
    ctx,
    infos,
    warns,
    fire(event, session, data) {
      handlers.get('session/event')?.(session, { type: event, data })
    },
    dispose(session) {
      handlers.get('session/disposed')?.(session)
    },
    async cleanup() {
      await Promise.all(cleanups.map((fn) => typeof fn === 'function' ? fn() : undefined))
    },
  }
}

await test('rollbackOnAbort=prompt：中断写 abort + note + 日志，不改文件', async () => {
  const root = join(TMP, 'prompt-work')
  mkdirSync(root, { recursive: true })
  const victim = join(root, 'a.txt')
  writeFileSync(victim, 'keep-me')
  const stateDir = join(TMP, 'prompt-state')
  const harness = makeCtx()
  apply(harness.ctx, {
    stateDir,
    gitSnapshot: false,
    rollbackOnAbort: 'prompt',
    captureTools: ['write'],
  })
  const session = {
    id: 'sess-prompt',
    header: { cwd: root },
    snapshotEvents: () => ([{
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请改 a.txt' }] },
    }]),
  }
  harness.fire('turn/start', session, { turn: 3 })
  assert.equal(existsSync(recoveredPromptPath(stateDir, 'sess-prompt', 3)), true)
  assert.match(readFileSync(recoveredPromptPath(stateDir, 'sess-prompt', 3), 'utf8'), /请改 a\.txt/)
  harness.dispose(session)
  await harness.cleanup()

  const entries = readAllEntries(stateDir)
  assert.ok(entries.some((e) => e.kind === 'abort' && e.session === 'sess-prompt' && e.turn === 3),
    `应有 abort 条：${JSON.stringify(entries.filter((e) => e.kind === 'abort'))}`)
  assert.ok(entries.some((e) => e.kind === 'turn/end' && e.aborted === true && e.turn === 3))
  assert.ok(entries.some((e) => e.kind === 'note' && /undo sess-prompt 3/.test(e.text ?? '')),
    `prompt 档应写 undo 提示 note：${JSON.stringify(entries.filter((e) => e.kind === 'note'))}`)
  assert.ok(harness.infos.some((line) => /undo sess-prompt 3/.test(line)))
  assert.equal(readFileSync(victim, 'utf8'), 'keep-me', 'prompt 档不得改文件')
})

await test('rollbackOnAbort=off：只收尾，不写回滚提示 note', async () => {
  const root = join(TMP, 'off-work')
  mkdirSync(root, { recursive: true })
  const stateDir = join(TMP, 'off-state')
  const harness = makeCtx()
  apply(harness.ctx, { stateDir, gitSnapshot: false, rollbackOnAbort: 'off' })
  const session = { id: 'sess-off', header: { cwd: root } }
  harness.fire('turn/start', session, { turn: 1 })
  harness.dispose(session)
  await harness.cleanup()
  const entries = readAllEntries(stateDir)
  assert.ok(entries.some((e) => e.kind === 'abort'))
  assert.equal(entries.filter((e) => e.kind === 'note' && /回滚到本轮之前/.test(e.text ?? '')).length, 0)
})

await test('rollbackOnAbort=auto：降级为 prompt，不改文件', async () => {
  const root = join(TMP, 'auto-work')
  mkdirSync(root, { recursive: true })
  const victim = join(root, 'keep.txt')
  writeFileSync(victim, 'untouched')
  const stateDir = join(TMP, 'auto-state')
  const harness = makeCtx()
  apply(harness.ctx, { stateDir, gitSnapshot: false, rollbackOnAbort: 'auto' })
  const session = { id: 'sess-auto', header: { cwd: root } }
  harness.fire('turn/start', session, { turn: 2 })
  harness.dispose(session)
  await harness.cleanup()
  assert.ok(harness.warns.some((line) => /降级为 prompt/.test(line)))
  assert.ok(harness.infos.some((line) => /undo sess-auto 2/.test(line)))
  assert.equal(readFileSync(victim, 'utf8'), 'untouched')
})

console.log('')
console.log(`用例：通过 ${passed}，失败 ${failed.length}`)
if (failed.length > 0) {
  for (const item of failed) {
    console.log(`  - ${item.name}: ${item.error && item.error.stack ? item.error.stack.split('\n')[0] : item.error}`)
  }
  process.exitCode = 1
} else {
  process.exitCode = 0
}
