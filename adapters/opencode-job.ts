import { realpathSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import type { JobRoute } from '../services/execution/jobs'
import { decodeNativeJobResult } from './native-job-result'

type Request = (path: string, method?: 'GET' | 'POST' | 'DELETE', body?: object) => Promise<unknown>
type Session = { id: string, location?: { directory?: string }, parentID?: string | null }
type AssistantMessage = { type: string, error?: unknown, content?: { type: string, text?: string }[] }

export function openCodeJobRoute(request: Request, model: { providerID: string, id: string }): JobRoute {
  return {
    kind: 'native',
    async run(job, signal) {
      const correlation = { jobId: job.jobId, requestId: job.requestId }
      const stopped = { ...correlation, exitCode: null, error: true }
      if (signal.aborted) return stopped
      const session = await request('session', 'POST', {
        title: 'HeLm job ' + job.jobId, location: { directory: job.cwd }, model,
        permissions: [{ action: '*', resource: '*', effect: 'deny' }],
      }) as Session
      if (!/^[A-Za-z0-9_-]+$/.test(session?.id)) throw new Error('Invalid OpenCode job session')
      const path = 'session/' + session.id
      const historyPath = 'experimental/' + path + '/export'
      const stored = await request(path) as Session
      const empty = await request(historyPath) as { messages?: unknown[] }
      if (stored?.id !== session.id || stored.parentID || !stored.location?.directory ||
          realpathSync(stored.location.directory) !== realpathSync(job.cwd) || empty.messages?.length !== 0) {
        throw new Error('Unexpected OpenCode job session')
      }
      if (signal.aborted) {
        await request(path, 'DELETE')
        return stopped
      }
      await request(path + '/prompt', 'POST', {
        text: 'Return a single JSON object with the exact jobId and requestId and a string output. Task packet: ' + JSON.stringify(job),
        resume: true, delivery: 'queue',
      })
      const until = AbortSignal.timeout(Math.max(1000, job.deadline - Date.now() + 5000))
      let interrupted = false
      while (!until.aborted) {
        if (signal.aborted && !interrupted) {
          const reply = await request(path + '/interrupt?resume=false', 'POST') as { interrupted?: boolean }
          interrupted = reply?.interrupted === true
        }
        const history = await request(historyPath) as { messages?: AssistantMessage[] }
        const active = await request('session/active') as Record<string, { type: string }>
        if (!history.messages || !active || typeof active !== 'object' || Array.isArray(active)) {
          throw new Error('Invalid OpenCode job status')
        }
        const message = history.messages.filter(message => message.type === 'assistant').at(-1)
        if (!Object.hasOwn(active, session.id) && (interrupted || message)) {
          if (interrupted || message?.error) return stopped
          try {
            const result = decodeNativeJobResult((message?.content ?? []).filter(part => part.type === 'text')
              .map(part => part.text ?? '').join(''))
            const matches = result.jobId === job.jobId && result.requestId === job.requestId
            return { ...correlation, exitCode: 0, error: !matches, output: matches ? result.output : undefined }
          } catch {
            return { ...correlation, exitCode: 0, error: true }
          }
        }
        await delay(100, undefined, { signal: until })
      }
      throw new Error('OpenCode job completion unconfirmed')
    },
  }
}
