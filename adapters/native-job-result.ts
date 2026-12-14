export const jobResultEnvelope = {
  type: 'object', additionalProperties: false, required: ['jobId', 'requestId', 'output'],
  properties: { jobId: { type: 'string' }, requestId: { type: 'string' }, output: { type: 'string' } },
}

export function decodeNativeJobResult(stdout: string) {
  const result = JSON.parse(stdout)
  if (typeof result?.jobId !== 'string' || typeof result.requestId !== 'string' || typeof result.output !== 'string') {
    throw new Error('Invalid native job output')
  }
  return { jobId: result.jobId, requestId: result.requestId, output: result.output }
}
