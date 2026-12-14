import { realpathSync } from 'node:fs'
import type { JobRoute } from '../services/execution/jobs'
import { decodeNativeJobResult, jobResultEnvelope } from './native-job-result'

type Turn = { status: string, text?: string }

export function codexJobRoute(transport: {
  rpc: (method: string, input: object) => Promise<unknown>,
  completed: (threadId: string, turnId: string, signal: AbortSignal) => Promise<Turn>,
}, model: string): JobRoute {
  const { rpc, completed } = transport
  return {
    kind: 'native',
    async run(job, signal) {
      const correlation = { jobId: job.jobId, requestId: job.requestId }
      const stopped = { ...correlation, exitCode: null, error: true }
      if (signal.aborted) return stopped
      const response = await rpc('thread/start', {
        cwd: job.cwd, model, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
        config: {
          'features.shell_tool': false, 'features.multi_agent': false, 'features.multi_agent_v2': false,
          'features.apps': false, 'features.hooks': false, 'features.memories': false,
          'web_search': 'disabled', 'mcp_servers': {},
        },
        developerInstructions: 'Process only the fresh job packet. Echo its jobId and requestId in the structured output.',
      }) as { thread?: { id: string, cwd: string, turns: unknown[] } }
      const thread = response.thread
      if (!thread?.id || realpathSync(thread.cwd) !== realpathSync(job.cwd) || thread.turns?.length !== 0) {
        throw new Error('Unexpected Codex job thread')
      }
      if (signal.aborted) return stopped
      const started = await rpc('turn/start', {
        threadId: thread.id, input: [{ type: 'text', text: JSON.stringify(job), text_elements: [] }],
        outputSchema: jobResultEnvelope,
      }) as { turn?: { id: string } }
      const turnId = started.turn?.id
      if (!turnId) throw new Error('Missing Codex job turn')
      // Interrupt separately from the completion wait. Only the terminal turn releases the slot.
      const interrupt = () => { void rpc('turn/interrupt', { threadId: thread.id, turnId }).catch(() => {}) }
      signal.addEventListener('abort', interrupt, { once: true })
      if (signal.aborted) interrupt()
      try {
        const result = await completed(thread.id, turnId, AbortSignal.timeout(Math.max(1000, job.deadline - Date.now() + 5000)))
        if (!['completed', 'failed', 'interrupted'].includes(result.status)) throw new Error('Codex job is still active')
        if (result.status !== 'completed') return stopped
        try {
          const output = decodeNativeJobResult(result.text ?? '')
          const matches = output.jobId === job.jobId && output.requestId === job.requestId
          return { ...correlation, exitCode: 0, error: !matches, output: matches ? output.output : undefined }
        } catch {
          return { ...correlation, exitCode: 0, error: true }
        }
      } finally {
        signal.removeEventListener('abort', interrupt)
      }
    },
  }
}
