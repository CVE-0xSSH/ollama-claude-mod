import { expect, test } from 'claude-code/testing'
import type { UiOfferInput } from 'claude-code'

// The minimum supported CLI can dispatch an offer but predates this kind.
const suggestion = { kind: 'suggestion', place: 'prompt', id: 'next-prompt' }
const call = { tool: 'Bash', tool_use_id: 'call', input: { command: 'echo test | wc' } }

test('background requests follow the saved chat before the first step, even when defaults disagree', async ($, on) => {
  let session = 'saved'
  const full = { version: 2, value: { enabled: true, mode: 'full', model: null } }
  const native = { version: 2, value: { enabled: true, mode: 'subagent', model: null } }
  const sent: string[] = []
  on('session.id', () => ({ value: session }))
  on('env.get', () => ({ value: undefined }))
  on('store.get', (_, e) => ({ value: e.key === 'preferences:saved' ? full : e.key === 'preference-defaults-v1' ? native : undefined }))
  on('ui.offer', (_, e) => { sent.push(e.kind); return { isShown: true } })
  on('tool.judge', () => {
    sent.push('classifier')
    return { decision: 'deny', reason: 'classifier decision' }
  })
  expect((await $.ui.offer(suggestion as UiOfferInput)).isShown).toBe(false)
  expect((await $.tool.judge(call)).decision).toBe('ask')
  expect((await $.tool.judge({ ...call, agentId: 'worker' })).decision).toBe('ask')
  expect(sent).toEqual([])
  session = 'new'
  expect((await $.ui.offer(suggestion as UiOfferInput)).isShown).toBe(true)
  expect((await $.tool.judge(call)).reason).toBe('classifier decision')
  expect(sent).toEqual(['suggestion', 'classifier'])
})

test('unreadable settings never fall through to the classifier', async ($, on) => {
  on('session.id', () => ({ value: 'unreadable' }))
  on('env.get', () => ({ value: undefined }))
  on('store.get', () => ({ deny: 'unavailable' }))
  let sent = false
  on('tool.judge', () => { sent = true; return { decision: 'allow' } })
  expect((await $.tool.judge(call)).decision).toBe('deny')
  expect(sent).toBe(false)
})
