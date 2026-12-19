import { expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'
import { getChat, endChat, preferenceOwner, prepareBranch } from '../hooks/runtime'
import { initial, readPreferences, savePreferences } from '../hooks/settings'

const getPreferences = async ($: EngineInterface) => (await getChat($)).preferences

const HOST_A = 'local_11111111-1111-4111-8111-111111111111'
const HOST_B = 'local_22222222-2222-4222-8222-222222222222'

function desktop() {
  endChat('cli-before-clear')
  let sessionId = 'cli-before-clear'
  let hostId = HOST_A
  let entrypoint = 'claude-desktop'
  const values = new Map<string, unknown>()
  const writes: string[] = []
  const engine = {
    session: { id: async () => sessionId },
    env: { get: async (key: string) => key === 'CLAUDE_CODE_ENTRYPOINT' ? entrypoint : key === 'CLAUDE_CODE_HOST_SESSION_ID' ? hostId : undefined },
    store: {
      get: async (key: string) => values.has(key) ? structuredClone(values.get(key)) : undefined,
      set: async (key: string, value: unknown) => { writes.push(key); values.set(key, structuredClone(value)) },
    },
  } as EngineInterface
  return {
    engine, values, writes,
    move: (id: string, host = HOST_A, entry = 'claude-desktop') => { sessionId = id; hostId = host; entrypoint = entry },
  }
}

const chosen = { ...initial, enabled: true, mode: 'subagent' as const, model: 'second', subagentEffort: 'high' as const }

test('reading settings is side-effect free and a CLI resume follows the Desktop mapping', async () => {
  const f = desktop()
  const $ = f.engine
  expect(await getPreferences($)).toEqual(initial)
  expect(f.writes).toEqual([])
  const owner = await preferenceOwner($, 'cli-before-clear', true)
  await savePreferences($, owner, chosen)
  expect(f.values.get('chat-owner-v1:cli-before-clear')).toBe(`desktop:${HOST_A}`)
  expect(f.values.has('preferences:cli-before-clear')).toBe(false)
  await savePreferences($, 'unrelated', { model: 'different-default' })
  const before = f.writes.length
  f.move('cli-after-clear')
  expect(await getPreferences($)).toEqual(chosen)
  f.move('other-chat', HOST_B)
  expect((await getPreferences($)).model).toBe('different-default')
  f.move('cli-before-clear', '', 'cli')
  expect(await getPreferences($)).toEqual(chosen)
  expect(f.writes).toHaveLength(before)
  await savePreferences($, await preferenceOwner($, 'cli-before-clear'), { enabled: false })
  f.move('cli-new-process')
  expect(await getPreferences($)).toEqual({ ...chosen, enabled: false })
})

test('the first turn keeps the starting defaults and origin through Desktop clear and CLI resume', async () => {
  const f = desktop()
  const $ = f.engine
  const endpoint = 'https://first.example'
  f.values.set('connection-v1', endpoint)
  f.values.set('preference-defaults-v1', { version: 2, value: chosen })
  expect((await getChat($)).preferences).toEqual(chosen)
  expect(f.writes).toEqual([])

  // Another chat changes defaults while this one is open but still idle.
  const newer = { ...chosen, mode: 'full' as const, model: 'other' }
  await savePreferences($, 'other', newer)
  f.values.set('connection-v1', 'https://second.example')
  expect(await getChat($, 'pin')).toMatchObject({ preferences: chosen, endpoint })
  const writes = [...f.writes]
  await getChat($, 'pin')
  expect(f.writes).toEqual(writes)

  f.move('another-chat', HOST_B)
  expect(await getChat($)).toMatchObject({ preferences: newer, endpoint: 'https://second.example' })
  f.move('after-clear')
  expect(await getChat($, 'pin')).toMatchObject({ preferences: chosen, endpoint })
  for (const id of ['cli-before-clear', 'after-clear']) {
    f.move(id, '', 'cli')
    expect(await getChat($)).toMatchObject({ preferences: chosen, endpoint })
  }
})

test('a stale callback owner is never attached to the currently open Desktop chat', async () => {
  const fixture = desktop()
  const $ = fixture.engine
  fixture.values.set('preferences:unmapped-old-cli', { version: 2, value: chosen })
  fixture.move('current-cli', HOST_B)
  const current = { ...initial, model: 'current-chat-model' }
  fixture.values.set('preferences:current-cli', { version: 2, value: current })
  expect(await getPreferences($)).toEqual(current)
  const staleOwner = await preferenceOwner($, 'unmapped-old-cli')
  expect(staleOwner).toBe('unmapped-old-cli')
  await savePreferences($, staleOwner, { model: 'old-chat-edit' })
  expect(fixture.values.has('chat-owner-v1:unmapped-old-cli')).toBe(false)
  expect(fixture.values.has('chat-owner-v1:current-cli')).toBe(false)
  expect(await getPreferences($)).toEqual(current)
  expect((await readPreferences($, 'unmapped-old-cli'))?.model).toBe('old-chat-edit')
})

test('only missing settings fall back to defaults, and an explicit choice wins', async () => {
  const { engine, values, writes } = desktop()
  const key = 'chat-owner-v1:cli-before-clear'
  values.set(key, { owner: `desktop:${HOST_A}` })
  values.set('preference-defaults-v1', { version: 2, value: { ...chosen, mode: 'full' } })
  await expect(getChat(engine)).rejects.toThrow('saved chat identity')
  expect(values.get(key)).toEqual({ owner: `desktop:${HOST_A}` })
  values.delete(key)
  expect((await getChat(engine)).route.mode).toBe('full')
  values.set('preferences:cli-before-clear', { version: 2, value: { ...chosen, enabled: false } })
  expect((await getChat(engine)).route.mode).toBe('off')
  expect(writes).toEqual([])
})

test('Desktop branches keep the parent selection when the host ID and defaults change', async () => {
  for (const saved of [false, true]) {
    const f = desktop()
    if (saved) await savePreferences(f.engine, await preferenceOwner(f.engine, 'cli-before-clear', true), chosen)
    const original = await getPreferences(f.engine)
    await savePreferences(f.engine, 'unrelated', { model: 'other-choice' })
    const before = f.writes.length
    const finish = await prepareBranch(f.engine, 'cli-before-clear')
    f.move('child', HOST_B)
    expect(await getPreferences(f.engine)).toEqual(original)
    finish()
    expect(await getPreferences(f.engine)).toEqual(original)
    expect(f.writes).toHaveLength(before)
  }
})
