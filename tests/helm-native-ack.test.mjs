import assert from 'node:assert/strict'
import test from 'node:test'
import { openCodeAck } from './helm-native-ack.mjs'

const id = 'HELM-123-OC'
const reply = (...parts) => ({ type: 'assistant', content: parts.map(text => ({ type: 'text', text })) })

test('OpenCode accepts a split marker within one assistant message only', () => {
  assert.equal(openCodeAck([reply('HELM-', '123-OC')], id, false), 'acknowledged')
  assert.equal(openCodeAck([reply(id + '-wrong')], id, false), 'marker-mismatch')
  assert.equal(openCodeAck([reply('HELM-'), reply('123-OC')], id, false), 'marker-mismatch')
  assert.equal(openCodeAck([{ ...reply(id), type: 'user' },
    { type: 'assistant', content: [{ type: 'reasoning', text: id }] }], id, false), 'no-assistant-text')
})

test('OpenCode diagnostics separate delayed, missing, mismatched and failed replies without exposing content', () => {
  assert.equal(openCodeAck([reply('partial')], id, true), 'still-running')
  assert.equal(openCodeAck([], id, false), 'no-assistant-text')
  assert.equal(openCodeAck([reply('private')], id, false), 'marker-mismatch')
  assert.equal(openCodeAck([{ ...reply(id), error: 'private' }], id, false), 'model-error')
})
