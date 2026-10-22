/**
 * Host / Client 共用的 remote 载荷校验（纯函数，无 node:*）。
 * Host：index.js import；Client：零构建手写镜像，由 test/codec-parity.mjs 锁同口径。
 */

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** @returns {{ revoke: boolean, dir?: string, opClass?: 'create'|'edit' }} */
export function parseGrantsRequest(value) {
  if (value === undefined || value === null) return { revoke: false }
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid auto-review-router grants request')
  if (value.revoke !== undefined && typeof value.revoke !== 'boolean') throw new Error('Invalid auto-review-router grants.revoke')
  const out = { revoke: value.revoke === true }
  const hasDir = value.dir !== undefined
  const hasOp = value.opClass !== undefined
  if (hasDir !== hasOp) throw new Error('Invalid auto-review-router grants.dir/opClass')
  if (hasDir) {
    if (typeof value.dir !== 'string' || value.dir === '' || value.dir.length > 1024) {
      throw new Error('Invalid auto-review-router grants.dir')
    }
    if (value.opClass !== 'create' && value.opClass !== 'edit') {
      throw new Error('Invalid auto-review-router grants.opClass')
    }
    out.dir = value.dir
    out.opClass = value.opClass
  }
  return out
}

export function parseGrantsResult(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid auto-review-router grants result')
  const { available, reason, grants, revoked } = value
  if (typeof available !== 'boolean' || typeof revoked !== 'boolean') throw new Error('Invalid auto-review-router grants flags')
  if (reason !== null && reason !== undefined && typeof reason !== 'string') throw new Error('Invalid auto-review-router grants.reason')
  if (!Array.isArray(grants)) throw new Error('Invalid auto-review-router grants.grants')
  for (const grant of grants) {
    if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) throw new Error('Invalid auto-review-router grant entry')
    if (typeof grant.dir !== 'string' || grant.dir.length === 0 || grant.dir.length > 1024) throw new Error('Invalid grant.dir')
    if (grant.opClass !== 'create' && grant.opClass !== 'edit') throw new Error('Invalid grant.opClass')
    if (typeof grant.tool !== 'string' || grant.tool.length > 160) throw new Error('Invalid grant.tool')
    if (!Number.isSafeInteger(grant.at) || grant.at < 0) throw new Error('Invalid grant.at')
    if (!Number.isSafeInteger(grant.useCount) || grant.useCount < 0) throw new Error('Invalid grant.useCount')
  }
  return value
}

export function parseRouterStatus(value) {
  if (!plain(value) || value.plugin !== 'dsh-auto-review-router' || typeof value.enabled !== 'boolean') {
    throw new Error('Invalid auto-review-router status')
  }
  const registration = value.registration
  if (!registration || typeof registration !== 'object'
    || typeof registration.observed !== 'boolean' || typeof registration.attempted !== 'boolean'
    || typeof registration.registered !== 'boolean' || typeof registration.conflict !== 'boolean'
    || typeof registration.closeFailed !== 'boolean'
    || (registration.conflictWarning !== null && typeof registration.conflictWarning !== 'string')
    || (registration.error !== null && typeof registration.error !== 'string')) {
    throw new Error('Invalid auto-review-router status.registration')
  }
  if (!value.route || typeof value.route.source !== 'string') throw new Error('Invalid auto-review-router status.route')
  const budget = value.budget
  if (!budget || typeof budget !== 'object'
    || typeof budget.maxContextBytes !== 'number' || typeof budget.historyLimit !== 'number'
    || typeof budget.timeoutMs !== 'number' || typeof budget.temperature !== 'number'
    || typeof budget.logDecisions !== 'boolean') {
    throw new Error('Invalid auto-review-router status.budget')
  }
  return value
}

export function statusCodec(typeSymbol, parse) {
  return {
    mode: 'strict',
    typeSymbol,
    schema: { parse },
    create: () => ({ parse }),
  }
}

/** Client 镜像用的同一套 grants 校验（错误文案与 Host 可不同，形状必须一致）。 */
export function parseGrantsRequestClient(value) {
  if (value === undefined || value === null) return { revoke: false }
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_GRANTS_REQUEST')
  if (value.revoke !== undefined && typeof value.revoke !== 'boolean') throw new Error('INVALID_GRANTS_REQUEST')
  const out = { revoke: value.revoke === true }
  const hasDir = value.dir !== undefined
  const hasOp = value.opClass !== undefined
  if (hasDir !== hasOp) throw new Error('INVALID_GRANTS_REQUEST')
  if (hasDir) {
    if (typeof value.dir !== 'string' || value.dir === '' || value.dir.length > 1024) throw new Error('INVALID_GRANTS_REQUEST')
    if (value.opClass !== 'create' && value.opClass !== 'edit') throw new Error('INVALID_GRANTS_REQUEST')
    out.dir = value.dir
    out.opClass = value.opClass
  }
  return out
}

export function parseGrantsResultClient(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_GRANTS_RESULT')
  if (typeof value.available !== 'boolean' || typeof value.revoked !== 'boolean') throw new Error('INVALID_GRANTS_RESULT')
  if (!Array.isArray(value.grants)) throw new Error('INVALID_GRANTS_RESULT')
  for (const grant of value.grants) {
    if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) throw new Error('INVALID_GRANT_ENTRY')
    if (typeof grant.dir !== 'string' || grant.dir === '' || grant.dir.length > 1024) throw new Error('INVALID_GRANT_DIR')
    if (grant.opClass !== 'create' && grant.opClass !== 'edit') throw new Error('INVALID_GRANT_OPCLASS')
    if (typeof grant.tool !== 'string' || grant.tool.length > 160) throw new Error('INVALID_GRANT_TOOL')
    if (!Number.isSafeInteger(grant.at) || grant.at < 0) throw new Error('INVALID_GRANT_AT')
    if (!Number.isSafeInteger(grant.useCount) || grant.useCount < 0) throw new Error('INVALID_GRANT_USECOUNT')
  }
  return value
}
