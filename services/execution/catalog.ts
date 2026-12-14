import { createCatalog } from '../../core/runtime-core/catalog'
import { jobInputSchema, jobManager } from './jobs'

const selection = {
  type: 'object', required: ['jobId'], additionalProperties: false,
  properties: { jobId: { type: 'string', pattern: '^[a-f0-9-]{36}$' } },
}
const receipt = {
  type: 'object',
  oneOf: [
    { required: ['error'], properties: { error: { type: 'string' } } },
    { required: ['schemaVersion', 'requestId', 'jobId', 'status'],
      properties: { schemaVersion: { const: 1 }, status: { type: 'string' } } },
  ],
}

// A trusted bridge binds parentJobId to the caller's actual job identity.
export function jobCatalog(manager: ReturnType<typeof jobManager>, parentJobId?: string) {
  return createCatalog([
    {
      id: 'jobs.submit', scope: 'project', effects: ['spawn', 'delivery'], capability: 'jobs.manage',
      route: { native: 'helm_jobs_submit' },
      input: jobInputSchema, result: receipt,
      run: (input, authority) => manager.submit(input, authority, parentJobId),
    },
    {
      id: 'jobs.status', scope: 'project', effects: ['read'], capability: 'jobs.manage',
      route: { native: 'helm_jobs_status' },
      input: selection, result: receipt,
      run: (input, authority) => manager.status((input as { jobId: string }).jobId, authority),
    },
    {
      id: 'jobs.cancel', scope: 'project', effects: ['spawn'], capability: 'jobs.manage',
      route: { native: 'helm_jobs_cancel' },
      input: selection, result: receipt,
      run: (input, authority) => manager.cancel((input as { jobId: string }).jobId, authority),
    },
    {
      id: 'jobs.recover', scope: 'project', effects: ['spawn'], capability: 'jobs.manage',
      route: { native: 'helm_jobs_recover' },
      input: selection, result: receipt,
      run: (input, authority) => manager.recover((input as { jobId: string }).jobId, authority),
    },
  ])
}
