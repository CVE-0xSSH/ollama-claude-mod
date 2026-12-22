import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import { defaultEndpoint, initial, pinChat, readDefaults, readEndpoint, readPreferences, route, savePreferences } from './settings'
import type { Preferences, SavedPreferences, ViewState } from '../types'

const empty: ViewState = {
  owner: '',
  preferences: initial,
  models: [], endpoint: '', settingsOpen: false, openMenu: null, notice: '',
}
const view = atom({ plugin: 'ollama', key: 'view' } as const, empty, { shape: 'view-v2' })

const sessionIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const desktopPrefix = 'desktop:local_'
function desktopOwner(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(desktopPrefix) && sessionIdPattern.test(value.slice(desktopPrefix.length))
}

// Desktop keeps a logical chat while /clear replaces its CLI process.
// Remember the owner on first use so a later CLI resume finds the same chat.
export async function preferenceOwner($: EngineInterface, sessionId: string, saving = false): Promise<string> {
  const key = `chat-owner-v1:${encodeURIComponent(sessionId)}`
  const saved = await $.store.get(key)
  if (saved !== undefined) {
    if (!desktopOwner(saved)) throw new Error('The saved chat identity needs attention.')
    return saved
  }
  if (sessionId !== await $.session.id() || await $.env.get('CLAUDE_CODE_ENTRYPOINT') !== 'claude-desktop') return sessionId
  const hostId = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')
  const owner = `desktop:${hostId}`
  if (!desktopOwner(owner)) return sessionId
  if (saving) await $.store.set(key, owner)
  return owner
}

async function savedSettings($: EngineInterface, owner: string, knownEmpty = false) {
  const preferences = await readPreferences($, owner, knownEmpty)
  if (preferences) return { owner, preferences, endpoint: await readEndpoint($, owner) }
}

async function findSettings($: EngineInterface, id: string, owner: string, knownEmpty = false) {
  return await savedSettings($, owner, knownEmpty) ??
    (owner !== id ? savedSettings($, id, knownEmpty) : undefined)
}

// Desktop resumes a copy for a fork. After /clear, an earlier CLI ID can
// be the one that maps to the parent's saved Desktop settings.
async function startingSettings($: EngineInterface, id: string): Promise<{ preferences: SavedPreferences; endpoint?: string }> {
  if (await $.env.get('CLAUDE_CODE_ENTRYPOINT') === 'claude-desktop') {
    const parents = await $.env.get('CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS')
    for (const candidate of parents?.split(',') ?? []) {
      if (candidate === id || !sessionIdPattern.test(candidate)) continue
      const saved = await findSettings($, candidate, await preferenceOwner($, candidate))
      if (saved) return saved
    }
    if (await $.env.get('CLAUDE_CODE_SIDE_CHAT') === '1') return { preferences: { ...initial, enabled: false } }
  }
  return { preferences: await readDefaults($) }
}

// One selection for the active chat. The host mirrors it for redraws and
// plugin reloads. Rendering alone never writes to the durable store.
function selection(preferences: SavedPreferences, endpoint: string) {
  return { preferences, endpoint, route: route(preferences) }
}

type Chat = { id: string; selected?: ReturnType<typeof selection>; stored?: boolean }
let active: Chat | undefined
let parent: { id: string; preferences: SavedPreferences; endpoint: string; once: boolean } | undefined

export async function prepareBranch($: EngineInterface, id: string, once = false) {
  if (once && parent?.id === id) return () => {}
  const { preferences, endpoint } = await getChat($)
  const source = { id, preferences, endpoint, once }
  parent = source
  return () => { if (parent === source) parent = undefined }
}

export function endChat(id: string) {
  if (active?.id === id) active = undefined
}

export async function getChat($: EngineInterface, source?: 'cached' | 'pin') {
  const id = await $.session.id()
  if (active?.id !== id) active = { id }
  const chat = active
  const previous = await read($, view).catch(() => empty)
  const state = forSession(previous, id)
  if (source === 'cached' && chat.selected) return { ...atEndpoint(state, chat.selected.endpoint), owner: id, ...chat.selected }

  const owner = await preferenceOwner($, id, source === 'pin')
  const saved = await findSettings($, id, owner, chat.stored === false)
  chat.stored = !!saved
  const branch = parent?.id !== id ? parent : undefined
  if (branch?.once) parent = undefined
  const mirrored = previous.owner === id && previous.preferences.enabled != null
    ? { preferences: previous.preferences, endpoint: previous.endpoint || undefined } : undefined
  const start = saved ?? chat.selected ?? branch ?? mirrored ?? await startingSettings($, id)
  const preferences = start.preferences
  const endpoint = start.endpoint ?? chat.selected?.endpoint ?? mirrored?.endpoint ?? await defaultEndpoint($)
  if (active !== chat || id !== await $.session.id()) throw new Error('Chat changed while reading settings.')
  let selected = selection(preferences, endpoint)
  if (source === 'pin' && (saved?.owner !== owner || saved.endpoint === undefined)) {
    const pinned = await pinChat($, owner, preferences, endpoint)
    if (active !== chat || id !== await $.session.id()) throw new Error('Chat changed while saving settings.')
    selected = selection(pinned.preferences, pinned.endpoint)
    chat.stored = true
  }
  chat.selected = selected
  // The host forbids reactive writes during a render.
  if (source !== 'cached' && (previous.owner !== id || previous.endpoint !== selected.endpoint ||
      JSON.stringify(previous.preferences) !== JSON.stringify(selected.preferences))) {
    await updateView($, current => active === chat && current.owner === id
      ? { ...atEndpoint(current, selected.endpoint), preferences: selected.preferences } : current).catch(() => undefined)
  }
  return { ...atEndpoint(state, selected.endpoint), owner: id, ...selected }
}

export async function saveChat($: EngineInterface, id: string, patch: Partial<Preferences>, seed: ReturnType<typeof selection>) {
  const owner = await preferenceOwner($, id, true)
  try {
    const preferences = await savePreferences($, owner, patch, seed)
    const selected = selection(preferences, seed.endpoint)
    if (id === await $.session.id()) {
      active = { id, selected, stored: true }
      await updateView($, state => state.owner !== id ? state : { ...state, preferences, notice: '',
        openMenu: !state.settingsOpen && state.openMenu?.key === 'model' && !selected.route.main ? null : state.openMenu,
        routingWarning: 'enabled' in patch || patch.model ? undefined : state.routingWarning })
    }
    return selected
  } catch (error) {
    // A chat edit may have succeeded before publishing the default failed.
    if (id === await $.session.id()) await getChat($).catch(() => undefined)
    throw error
  }
}

function forSession(current: ViewState, owner: string): ViewState {
  if (current.owner === owner) return current
  return current.owner === undefined ? { ...current, owner } : { ...empty, owner }
}

export async function readView($: EngineInterface): Promise<ViewState> {
  const owner = await $.session.id()
  return forSession(await read($, view), owner)
}

// A change of server invalidates all information learned from the old one.
export function atEndpoint(state: ViewState, endpoint: string): ViewState {
  return state.endpoint === endpoint ? state : { ...state, endpoint, models: [], modelWindow: undefined,
    connectionIssue: undefined, notice: '', routingWarning: undefined }
}

export async function notice($: EngineInterface, message: string): Promise<void> {
  await updateView($, current => ({ ...current, notice: message }))
}

export async function updateView($: EngineInterface, change: (current: ViewState) => ViewState): Promise<void> {
  const owner = await $.session.id()
  await update($, view, current => change(forSession(current, owner)))
}
