// Only setup and explicit model startup may take longer in a full-system x86-64 emulator.
export function nativeTimeouts(flag) {
  const emulated = flag === '1'
  return {
    rpcMs: method => emulated && (method === 'initialize' || method === 'thread/start') ? 120_000 : 10_000,
    startupMs: emulated ? 120_000 : 8000,
    codexConnectAttempts: emulated ? 1200 : 30,
    setupAttempts: emulated ? 2400 : undefined,
    requestMs(path, method) {
      if (!emulated || method !== 'POST') return 5000
      return path === 'session' || /^session\/[^/]+\/prompt$/.test(path) ? 120_000 : 5000
    },
  }
}
