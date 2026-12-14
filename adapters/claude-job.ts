import { managedJobProcess } from './managed-job-process'
import { decodeNativeJobResult, jobResultEnvelope } from './native-job-result'

export function claudeJobRoute(options: { executable: string, env: Readonly<NodeJS.ProcessEnv> }) {
  return managedJobProcess({
    ...options,
    args: [
      '--bare', '--print', '--no-session-persistence', '--setting-sources', '',
      '--tools', '', '--disallowedTools', 'mcp__*', '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}',
      '--max-turns', '2', '--permission-prompts', 'none', '--output-format', 'json', '--json-schema', JSON.stringify(jobResultEnvelope),
      '--system-prompt', 'Process the JSON task packet supplied on stdin. Return its exact jobId and requestId and a string output.',
    ],
    decode(stdout) {
      const result = JSON.parse(stdout)
      if (result?.type !== 'result' || result.subtype !== 'success' || result.is_error !== false) return undefined
      return { ...decodeNativeJobResult(JSON.stringify(result.structured_output)), error: false }
    },
  })
}
