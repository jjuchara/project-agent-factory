import { realpathSync } from 'node:fs'
import type { JobRoute } from '../services/execution/jobs'
import { decodeNativeJobResult } from './native-job-result'

type Activation = {
  result: Promise<{ stopReason: string, output: readonly { type: string, text?: string }[] }>,
  dispose: () => Promise<void>,
}
type Request<Parent> = {
  parent: Parent, cwd: string, provider: 'spawn', agentPreset: string,
  label: string, delivery: 'caller', signal: AbortSignal, prompt: { type: 'text', text: string }[],
}

export function dshJobRoute<Parent>(transport: {
  parent: () => { agent: Parent, cwd: string } | undefined,
  spawnCapability: () => { inheritsParentContext: boolean, capabilities: { agentPreset: boolean } } | undefined,
  start: (request: Request<Parent>) => Promise<Activation>,
}, preset: string): JobRoute {
  return {
    kind: 'native',
    async run(job, signal) {
      const correlation = { jobId: job.jobId, requestId: job.requestId }
      const stopped = { ...correlation, exitCode: null, error: true }
      const parent = transport.parent()
      const capability = transport.spawnCapability()
      if (signal.aborted || !parent || !capability?.capabilities.agentPreset || capability.inheritsParentContext ||
          realpathSync(parent.cwd) !== realpathSync(job.cwd)) return stopped
      const activation = await transport.start({
        parent: parent.agent, cwd: job.cwd, provider: 'spawn', agentPreset: preset,
        label: 'HeLm job ' + job.jobId, delivery: 'caller', signal,
        prompt: [{ type: 'text', text: 'Return one JSON object with the exact jobId, requestId and string output. ' +
          JSON.stringify(job) }],
      })
      let disposal: Promise<void> | undefined
      const dispose = () => disposal ??= activation.dispose()
      const cancel = () => { void dispose().catch(() => {}) }
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      try {
        const result = await activation.result
        if (result.stopReason !== 'completed') return stopped
        try {
          const output = decodeNativeJobResult(result.output.filter(part => part.type === 'text')
            .map(part => part.text ?? '').join(''))
          const matches = output.jobId === job.jobId && output.requestId === job.requestId
          return { ...correlation, exitCode: 0, error: !matches, output: matches ? output.output : undefined }
        } catch {
          return { ...correlation, exitCode: 0, error: true }
        }
      } finally {
        signal.removeEventListener('abort', cancel)
        await dispose()
      }
    },
  }
}
