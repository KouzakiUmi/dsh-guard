#!/usr/bin/env node
/**
 * Host remote-codecs 与 Client 手写镜像：同一套样例必须同接受 / 同拒绝。
 * Client 零构建不能 import 包内模块，故用形状契约锁口径，避免双份漂移。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  parseGrantsRequest,
  parseGrantsResult,
  parseGrantsRequestClient,
  parseGrantsResultClient,
} from '../lib/remote-codecs.js'

const testDir = dirname(fileURLToPath(import.meta.url))
let clientExports
vm.runInNewContext(readFileSync(join(testDir, '..', 'lib', 'client.js'), 'utf8'), {
  window: { __ModuleLoader__: { load({ factory }) { clientExports = factory(() => ({ createElement() {} })) } } },
  console: { info() {}, warn() {}, error() {} }, setTimeout, clearTimeout, AbortController, Date, Promise,
})

const clientGrants = clientExports.statusRemote.descriptors.find((d) => d.method === 'grants')
const clientReq = clientGrants.parameters[0].codec.schema.parse
const clientRes = clientGrants.result.schema.parse

const goodReq = [
  undefined,
  null,
  { revoke: false },
  { revoke: true },
  { revoke: true, dir: 'd:\\proj', opClass: 'edit' },
  { revoke: false, dir: '/tmp/a', opClass: 'create' },
]
const badReq = [
  { revoke: 'yes' },
  { revoke: true, dir: 'd:\\p' },
  { revoke: true, opClass: 'edit' },
  { revoke: true, dir: '', opClass: 'edit' },
  { revoke: true, dir: 'd:\\p', opClass: 'delete' },
]
const goodRes = {
  available: true, reason: null, revoked: false,
  grants: [{ dir: 'd:\\p', opClass: 'edit', tool: 'edit', at: 1, useCount: 2 }],
}
const badRes = [
  { revoked: false, grants: [] },
  { available: true, grants: [] },
  { available: true, revoked: false, grants: {} },
]

for (const value of goodReq) {
  const host = parseGrantsRequest(value)
  const mirrored = parseGrantsRequestClient(value)
  const client = clientReq(value)
  assert.equal(host.revoke, client.revoke)
  assert.equal(host.dir, client.dir)
  assert.equal(host.opClass, client.opClass)
  assert.equal(mirrored.revoke, client.revoke)
}
for (const value of badReq) {
  assert.throws(() => parseGrantsRequest(value))
  assert.throws(() => clientReq(value))
}
assert.doesNotThrow(() => parseGrantsResult(goodRes))
assert.doesNotThrow(() => clientRes(goodRes))
assert.doesNotThrow(() => parseGrantsResultClient(goodRes))
for (const value of badRes) {
  assert.throws(() => parseGrantsResult(value))
  assert.throws(() => clientRes(value))
}

console.log('PASS codec-parity: Host remote-codecs ↔ Client grants parsers')
