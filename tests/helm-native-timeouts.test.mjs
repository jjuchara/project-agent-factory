import assert from 'node:assert/strict'
import test from 'node:test'
import { nativeTimeouts } from './helm-native-timeouts.mjs'

test('native smoke keeps ordinary setup deadlines unless explicitly emulated', () => {
  for (const flag of [undefined, '0', 'true']) {
    const limits = nativeTimeouts(flag)
    assert.equal(limits.rpcMs('initialize'), 10_000)
    assert.equal(limits.rpcMs('thread/start'), 10_000)
    assert.equal(limits.requestMs('session/id/prompt', 'POST'), 5000)
    assert.equal(limits.startupMs, 8000)
    assert.equal(limits.codexConnectAttempts, 30)
    assert.equal(limits.setupAttempts, undefined)
    assert.equal(limits.requestMs('session', 'POST'), 5000)
  }
})

test('emulation extends setup polling and session creation and explicit model startup', () => {
  const limits = nativeTimeouts('1')
  assert.equal(limits.rpcMs('initialize'), 120_000)
  assert.equal(limits.rpcMs('thread/start'), 120_000)
  assert.equal(limits.rpcMs('turn/start'), 10_000)
  assert.equal(limits.startupMs, 120_000)
  assert.equal(limits.codexConnectAttempts * 100, limits.startupMs)
  assert.equal(limits.setupAttempts * 50, limits.startupMs)
  assert.equal(limits.requestMs('session', 'POST'), 120_000)
  assert.equal(limits.requestMs('session', 'GET'), 5000)
  assert.equal(limits.requestMs('session/id/prompt', 'POST'), 120_000)
  assert.equal(limits.requestMs('session/id/prompt', 'GET'), 5000)
  assert.equal(limits.requestMs('session/id/inbox', 'POST'), 5000)
  assert.equal(limits.requestMs('experimental/session/id/export', 'GET'), 5000)
  assert.equal(limits.requestMs('session/id/prompt_async', 'POST'), 5000)
  assert.equal(limits.requestMs('session/id', 'DELETE'), 5000)
})
