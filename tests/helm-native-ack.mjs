// Only return fixed labels. Never expose model text, provider errors or auth data.
export function openCodeAck(messages, deliveryId, running) {
  const assistant = messages.filter(message => message.type === 'assistant')
  if (assistant.some(message => message.error)) return 'model-error'
  const texts = assistant.map(message => (message.content ?? [])
    .filter(part => part.type === 'text').map(part => part.text ?? '').join(''))
  if (texts.some(text => text.split(/[^A-Za-z0-9_-]+/).includes(deliveryId))) return 'acknowledged'
  if (running) return 'still-running'
  if (texts.some(text => text.trim())) return 'marker-mismatch'
  return 'no-assistant-text'
}
