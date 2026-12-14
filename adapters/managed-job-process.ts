import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import type { JobCompletion, JobRoute } from '../services/execution/jobs'

// For host-approved executables whose exit attests that all job work has stopped.
export function managedJobProcess(options: {
  executable: string, args: readonly string[], env: Readonly<NodeJS.ProcessEnv>,
  decode?: (stdout: string) => unknown,
}): JobRoute {
  if (!isAbsolute(options.executable)) throw new Error('Job executable must be absolute')
  const { executable, args, env } = { executable: options.executable, args: [...options.args], env: { ...options.env } }
  return {
    kind: 'process',
    run(job, signal) {
      return new Promise<JobCompletion>((resolve, reject) => {
        const correlation = { jobId: job.jobId, requestId: job.requestId }
        if (signal.aborted) {
          resolve({ ...correlation, exitCode: null, error: true })
          return
        }
        const body = JSON.stringify(job)
        const child = spawn(executable, args, {
          cwd: job.cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
        })
        const kill = () => { child.kill('SIGKILL') }
        signal.addEventListener('abort', kill, { once: true })
        const chunks: Buffer[] = []
        let bytes = 0
        let processError = false
        let started = false
        child.once('spawn', () => { started = true })
        child.once('error', error => {
          if (started) reject(error)
          else processError = true
        })
        child.stdin.on('error', () => { processError = true })
        child.stdout.on('error', () => { processError = true; kill() })
        child.stdout.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes <= 128 * 1024) chunks.push(chunk)
          else if (!processError) {
            processError = true
            kill()
          }
        })
        child.once('close', exitCode => {
          signal.removeEventListener('abort', kill)
          if (processError || exitCode !== 0 || signal.aborted) {
            resolve({ ...correlation, exitCode, error: true })
            return
          }
          try {
            const stdout = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
            const result = (options.decode ?? JSON.parse)(stdout) as
              { jobId?: string, requestId?: string, error?: boolean, output?: unknown } | undefined
            if (result?.jobId === job.jobId && result.requestId === job.requestId && typeof result.error === 'boolean') {
              resolve({ ...correlation, exitCode, error: result.error, output: result.output })
              return
            }
          } catch { /* An exited process without a valid envelope reports a provider error. */ }
          resolve({ ...correlation, exitCode, error: true })
        })
        child.stdin.end(body)
      })
    },
  }
}
