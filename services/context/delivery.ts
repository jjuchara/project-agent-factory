import { createHash, randomUUID } from 'node:crypto'
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkTarget } from '../../core/platform-adapter-core/contract'
import type { Authority } from '../../core/runtime-core/catalog'
import type { Scope } from '../../core/runtime-core/protocol'
import { currentEndpoint } from '../agents/discovery'
import type { Endpoint, EndpointSelection, Workspace } from '../agents/discovery'
import { validateContext } from './package'
import type { ContextPackage, Fingerprint } from './package'

type Receipt = {
  deliveryId: string
  status: 'pending' | 'queued' | 'delivered' | 'accepted' | 'rejected' | 'unknown'
  reason?: string
  nativeReceiptId?: string
}
type Entry = Receipt & { fingerprint: string }
export type TransportReply = {
  deliveryId: string
  status: 'queued' | 'delivered' | 'accepted' | 'rejected'
  reason?: 'busy' | 'stale-turn'
  nativeReceiptId?: string
}

export interface DeliveryAdapter {
  resolve(selection: EndpointSelection, signal: AbortSignal): Promise<Endpoint | undefined>
  // An implementation enforces the exact checked identity and turn at its native boundary.
  send(endpoint: Endpoint, deliveryId: string, packet: ContextPackage, signal: AbortSignal): Promise<TransportReply>
}

export function deliveryJournal(directory: string) {
  const path = (key: string) => join(directory, key + '.json')
  return {
    claim(key: string, entry: Entry): Entry | undefined {
      const temporary = path(key) + '.' + randomUUID()
      try {
        writeFileSync(temporary, JSON.stringify(entry), { flag: 'wx', mode: 0o600 })
        linkSync(temporary, path(key))
        return undefined
      } catch (error) {
        if ((error as { code?: string }).code !== 'EEXIST') throw error
        return JSON.parse(readFileSync(path(key), 'utf8'))
      } finally {
        rmSync(temporary, { force: true })
      }
    },
    save(key: string, entry: Entry) {
      const temporary = path(key) + '.' + randomUUID()
      try {
        writeFileSync(temporary, JSON.stringify(entry), { flag: 'wx', mode: 0o600 })
        renameSync(temporary, path(key))
      } finally {
        rmSync(temporary, { force: true })
      }
    },
  }
}

function digest(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export async function deliverContext(options: {
  deliveryId: string
  packet: unknown
  source: Scope
  target: EndpointSelection
  targetAuthority: Authority
  workspaces: readonly Workspace[]
  fingerprint: Fingerprint
  adapter: DeliveryAdapter
  journal: ReturnType<typeof deliveryJournal>
  timeoutMs: number
  expectedTurnId?: string
}): Promise<Receipt> {
  const { deliveryId, packet, source, target, targetAuthority, workspaces, adapter, journal,
    fingerprint, timeoutMs, expectedTurnId } = options
  const reject = (reason: string): Receipt => ({ deliveryId, status: 'rejected', reason })
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(deliveryId) ||
      !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) return reject('invalid-input')
  const validated = validateContext(packet, source, target.identity, Date.now(), fingerprint)
  if (!validated.valid) return reject(validated.issue)
  const { projectId, workspaceId, provider, instanceId, sessionId, activationId } = target.identity
  const key = digest([source.projectId, source.workspaceId, deliveryId])
  const inputFingerprint = digest([validated.package.id, target.endpointId, projectId, workspaceId, provider,
    instanceId, sessionId, activationId, expectedTurnId ?? null])
  const pending: Entry = { deliveryId, status: 'pending', fingerprint: inputFingerprint }
  const prior = journal.claim(key, pending)
  if (prior) {
    if (prior.fingerprint !== inputFingerprint) return reject('delivery-id-conflict')
    return {
      deliveryId,
      status: prior.status === 'pending' ? 'unknown' : prior.status,
      reason: prior.status === 'pending' ? 'previous-delivery-unconfirmed' : prior.reason,
      nativeReceiptId: prior.nativeReceiptId,
    }
  }

  const finish = (receipt: Receipt): Receipt => {
    journal.save(key, { ...receipt, fingerprint: inputFingerprint })
    return receipt
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let sent = false
  const timeout = new Promise<never>((_, rejectTimeout) => {
    timer = setTimeout(() => { controller.abort(); rejectTimeout(new Error('timeout')) }, timeoutMs)
  })
  try {
    const result = await Promise.race([timeout, (async (): Promise<Receipt> => {
      const found = await adapter.resolve(target, controller.signal)
      const endpoint = currentEndpoint(target, found, workspaces, Date.now())
      const failure = checkTarget(target.identity, endpoint, targetAuthority, 'delivery', 'context.receive')
      if (failure || !endpoint) return reject(failure ?? 'stale-endpoint')
      if (Date.now() >= validated.package.draft.expiresAt) return reject('expired')
      if (endpoint.state === 'busy') {
        const capability = expectedTurnId ? 'context.steer' : 'context.queue'
        if (!endpoint.capabilities.includes(capability) || !targetAuthority.capabilities.includes(capability) ||
            (expectedTurnId && endpoint.activeTurnId !== expectedTurnId)) return reject('busy')
      }
      if (endpoint.state === 'idle' && expectedTurnId) return reject('stale-turn')
      if (controller.signal.aborted) return reject('timeout-before-send')
      sent = true
      const reply = await adapter.send(endpoint, deliveryId, validated.package, controller.signal)
      if (reply?.deliveryId !== deliveryId || !['queued', 'delivered', 'accepted', 'rejected'].includes(reply.status)) {
        return { deliveryId, status: 'unknown', reason: 'unmatched-receipt' }
      }
      if (reply.status === 'rejected' && (reply.reason === 'busy' || reply.reason === 'stale-turn')) {
        return reject(reply.reason)
      }
      const nativeReceiptId = reply.nativeReceiptId
      return typeof nativeReceiptId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(nativeReceiptId)
        ? { deliveryId, status: reply.status, nativeReceiptId } : { deliveryId, status: reply.status }
    })()])
    return finish(result)
  } catch {
    return finish(sent ? { deliveryId, status: 'unknown', reason: 'delivery-unconfirmed' } : reject('endpoint-unavailable'))
  } finally {
    clearTimeout(timer)
  }
}
