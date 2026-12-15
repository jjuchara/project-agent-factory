// Only setup operations may take longer in a full-system x86-64 emulator.
export function nativeTimeouts(flag) {
  const emulated = flag === '1'
  return {
    startupMs: emulated ? 120_000 : 8000,
    startupAttempts: emulated ? 2400 : undefined,
    requestMs: (path, method) => emulated && path === 'session' && method === 'POST' ? 120_000 : 5000,
  }
}
