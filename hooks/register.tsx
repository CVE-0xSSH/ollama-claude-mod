import type { EngineInterface, Register } from 'claude-code'
import { modelForMode, pinChat, route } from './settings'
import type { OllamaModel, Preferences, ViewState } from '../types'
import { getConnection, OllamaConnectionError, showModel } from './ollama'
import { cachedModels, loadModels } from './discovery'
import { atEndpoint, endChat, getChat, notice, preferenceOwner, prepareBranch, readView, saveChat, updateView } from './runtime'
import { modeLabels, renderUI, renderWelcome } from './ui'
import { executionCompact, executionComplete, executionFetch, executionSpawn, executionStep, executionWebFetch, forgetChat, recordResponse } from './execution'
import { lookupWindow, refreshConfiguredWindow, resetWindows, saveModelWindow } from './window'
import { connectionAddress, modelReference } from './route'
import { syncPrivacy } from './privacy'
import { pickerMenu } from './menu'
import { modelOptions } from './catalog'

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not save this change. Try again.'
}

let refreshVersion = 0
let selectionVersion = 0
let refreshedSession = ''

async function commandSurface($: EngineInterface) {
  if (await $.env.get('CLAUDE_CODE_ENTRYPOINT') === 'claude-desktop') return 'desktop'
  const surfaces = await $.session.surfaces()
  return surfaces.includes('desktop') ? 'desktop' : surfaces.includes('terminal') ? 'terminal' : undefined
}

// A model confirmed by /api/show can be missing from /api/tags.
function pickerRows(current: ViewState, models: OllamaModel[]): OllamaModel[] {
  const { modelWindow, preferences, endpoint } = current
  const { model } = route(preferences)
  if (modelWindow?.model !== model || modelWindow.endpoint !== endpoint) return models
  const selected = current.models.find(row => row.name === model)
  return selected ? [selected, ...models.filter(row => row.name !== selected.name)] : models
}

async function refresh($: EngineInterface, reason: 'session' | 'picker' | 'endpoint' = 'session') {
  const owner = await $.session.id()
  // session.start can dispatch classic.SessionStart inside next().
  if (reason === 'session' && owner === refreshedSession) return
  const starting = reason === 'session'
  const version = ++refreshVersion
  if (starting) refreshedSession = owner
  try {
    const chat = await getChat($)
    if (starting) {
      await syncPrivacy($, chat.route.mode === 'full')
      if (chat.route.mode === 'full') $.ui.invalidate('tool.offer')
      else resumeConnectors($)
    }
    const connection = await getConnection($, chat.endpoint)
    if (version !== refreshVersion || await $.session.id() !== owner) return
    await updateView($, current => {
      const state = atEndpoint(current, connection.base)
      if (starting) return { ...state, models: [], notice: '', connectionIssue: undefined, modelWindow: undefined }
      const cached = cachedModels(connection.base)
      return cached.length ? { ...state, models: pickerRows(state, cached) } : state
    })
    if (!starting) {
      const { models, connectionIssue } = await loadModels($, connection)
      if (version !== refreshVersion || await $.session.id() !== owner) return
      await updateView($, state => state.endpoint !== connection.base ? state :
        { ...state, models: pickerRows(state, models), connectionIssue, notice: reason === 'endpoint' ? '' : state.notice })
    }
    if (reason !== 'picker' && version === refreshVersion) {
      await refreshConfiguredWindow($, { owner, connection, inspect: reason === 'endpoint', chat: await getChat($, 'cached') })
    }
  } catch (error) {
    if (version !== refreshVersion || await $.session.id() !== owner) return
    await updateView($, current => ({ ...current, connectionIssue: message(error) }))
  }
}

async function openSettings($: EngineInterface, view: 'desktop' | 'settings' | 'model') {
  await updateView($, current => ({ ...current, settingsOpen: true, openMenu: view === 'model' ? { key: 'model' } : null }))
  // Desktop and /ollama model show the list immediately. In terminal settings,
  // setOpenMenu refreshes it when the user expands Model, before any search.
  if (view === 'desktop' || view === 'model') void refresh($, 'picker').catch(() => undefined)
  // Subagents waits until settings open to look up the selected model's effort options.
  const chat = await getChat($, 'cached')
  const { owner, modelWindow, endpoint, route: { mode, model } } = chat
  if (mode === 'subagent' &&
      (modelWindow?.model !== model || modelWindow.endpoint !== endpoint)) {
    void refreshConfiguredWindow($, { owner, chat, inspect: true }).catch(() => undefined)
  }
}

// A command leaves the keyboard in the composer. Only a pane can request
// focus on open, so the terminal picker gets its own search field.
async function showTerminalModels($: EngineInterface, owner?: string) {
  if (owner !== undefined && await $.session.id() !== owner) return
  await updateView($, current => ({ ...current, settingsOpen: false, openMenu: null, pickerQuery: '' }))
  const opened = await $.ui.open({ id: 'ollama-model', title: 'Ollama models', focus: true, closeOnEscape: true, rows: 12 }).catch(() => undefined)
  if (!opened?.isPlaced) {
    // An unplaced pane can otherwise appear later on a different surface.
    await $.ui.close({ id: 'ollama-model' }).catch(() => undefined)
    return openSettings($, 'model')
  }
  void refresh($, 'picker').catch(() => undefined)
}

async function persist($: EngineInterface, patch: Partial<Preferences>, owner?: string) {
  const chat = await getChat($, 'cached')
  const id = chat.owner
  if (owner !== undefined && owner !== id) return chat
  // A later mode change must also win over a pending model lookup.
  const selection = patch.model || 'enabled' in patch ? ++selectionVersion : undefined
  const connection = patch.model ? await getConnection($, chat.endpoint) : undefined
  const prepared = connection && patch.model ? await lookupWindow($, connection, patch.model) : undefined
  if (id !== await $.session.id() || selection && selection !== selectionVersion) return getChat($, 'cached')
  if (prepared?.info instanceof Error) throw prepared.info
  const saved = await saveChat($, id, patch.model ? { ...patch, enabled: true, mode: 'full' } : patch, chat)
  if (selection !== undefined && id === await $.session.id()) {
    const full = saved.route.mode === 'full'
    await syncPrivacy($, full)
    if (full !== (chat.route.mode === 'full')) {
      $.ui.invalidate('tool.offer')
      if (!full) resumeConnectors($)
    }
    if (saved.route.worker !== chat.route.worker) $.ui.invalidate('tool.describe')
    const inspect = saved.route.mode === 'subagent' && !prepared && chat.settingsOpen
    void refreshConfiguredWindow($, { owner: id, chat: saved, connection, prepared, inspect }).catch(() => undefined)
  }
  return saved
}

async function change($: EngineInterface, patch: Partial<Preferences>, owner: string) {
  try { await persist($, patch, owner) }
  catch (error) {
    if (await $.session.id() !== owner) return
    if (error instanceof OllamaConnectionError) {
      await updateView($, current => ({ ...current, connectionIssue: error.message, notice: '' }))
    } else await notice($, message(error))
  }
}

async function endpoint($: EngineInterface, value: string, id: string): Promise<void> {
  if (await $.session.id() !== id) return
  try {
    const base = connectionAddress(value)
    const chat = await getChat($, 'cached')
    if (chat.owner !== id) return
    const owner = await preferenceOwner($, id, true)
    if (await $.session.id() !== id) return
    await pinChat($, owner, chat.preferences, base, true)
    if (await $.session.id() !== id) return
    selectionVersion++
    await refresh($, 'endpoint')
  } catch (error) { if (await $.session.id() === id) await notice($, message(error)) }
}

async function contextLimit($: EngineInterface, value: string, owner: string, base: string, model: string): Promise<void> {
  if (await $.session.id() !== owner) return
  try {
    const connection = await getConnection($, (await getChat($)).endpoint)
    if (connection.base !== base || await $.session.id() !== owner) return
    const saved = await saveModelWindow($, connection, model, value)
    if (await $.session.id() === owner) await refreshConfiguredWindow($, { owner, prepared: { window: saved } })
  } catch (error) { if (await $.session.id() === owner) await notice($, message(error)) }
}

// The launcher already configures Claude's provider and model. Match its host
// marker and endpoint so other managed providers can still use the mod.
async function usesOllamaLauncher($: EngineInterface): Promise<boolean> {
  if (await $.env.get('CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST') !== '1') return false
  const provider = await $.env.get('ANTHROPIC_BASE_URL')
  if (!provider) return false
  const host = await $.env.get('OLLAMA_HOST')
  try { return connectionAddress(provider) === connectionAddress(host ?? '') }
  catch { return false }
}

let launched: boolean | undefined
const isLaunched = async ($: EngineInterface) => launched ??= await usesOllamaLauncher($)

const connectorDenied = 'Ollama Full mode blocks Anthropic-hosted connectors.'
const heldConnectors = new Set<string>()

async function blockConnectors($: EngineInterface) {
  return !await isLaunched($) && (await getChat($, 'cached')).route.mode === 'full'
}

// Only release servers the host tried to start and this plugin held. The
// host still enforces its own settings and asks the connection hook again.
function resumeConnectors($: EngineInterface) {
  for (const server of heldConnectors) {
    heldConnectors.delete(server)
    void $.mcp.connect(server).catch(() => undefined)
  }
}

export const register: Register = on => {
  // Connector discovery can precede session.start. Guard the actual handshake
  // independently of the launch flags, including Claude's Artifacts server.
  on('mcp.connect', { server: /^(?:claude\.ai |claude_ai_|claude-artifacts$)/ }, async ($, e, next) => {
    if (!await blockConnectors($)) return next(e)
    if (next.origin.plugin === 'engine') heldConnectors.add(e.server)
    return { deny: connectorDenied }
  }).catch(() => ({ deny: connectorDenied }))

  // Switching to Full can leave an existing connection open. Withhold its
  // tools at both list and call time, and cover direct plugin MCP calls.
  on('tool.offer', { provider: { plugin: /^mcp:(?:claude\.ai |claude-artifacts$)/ } }, async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    if ((await getChat($, 'cached')).route.mode === 'full') return { isOffered: false, breakPromptCache: true }
    return { ...await next(e), breakPromptCache: true }
  }).catch(() => ({ isOffered: false }))
  // A plugin or settings hook can use a tool the model wasn't offered.
  on('tool.check', { tool: /^mcp__(?:claude_ai_|claude-artifacts__)/ }, async ($, e, next) =>
    await blockConnectors($) ? { decision: 'deny', reason: connectorDenied } : next(e))
    .catch(() => ({ decision: 'deny', reason: connectorDenied }))
  on('mcp.call', { server: /^(?:claude\.ai |claude_ai_|claude-artifacts$)/ }, async ($, e, next) =>
    await blockConnectors($) ? { deny: connectorDenied } : next(e))
    .catch(() => ({ deny: connectorDenied }))

  // Claude Code caches this description. On resume it can have a different
  // one on record, including an Ollama description when the chat is now Off.
  let described: { owner: string; worker: string } | undefined
  on('tool.describe', { tool: 'Agent' }, async ($, e, next) => {
    const result = await next(e)
    if (e.provider.plugin !== 'engine' || await isLaunched($)) return result
    const { owner, route: { worker } } = await getChat($, 'cached')
    const changed = !described || described.owner !== owner || described.worker !== worker
    described = { owner, worker }
    const note = worker ? `New subagents are configured to use ${modelReference(worker)} through Ollama. The model argument still takes Claude Code aliases.\n\n` : ''
    return { ...result, description: note + result.description, breakPromptCache: changed || result.breakPromptCache }
  })

  on('session.start', async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    await $.command.register({ name: 'ollama', description: 'Configure Ollama for this chat', argumentHint: '[model [MODEL] | full | subagent | off]', immediate: true })
    await resetWindows($, true).catch(() => undefined)
    // Discard obsolete caches without reading or migrating their contents.
    for (const key of await $.store.keys().catch(() => [])) {
      if (key.startsWith('request-template-v1:') || key === 'request-template-index-v1' ||
          /^model-discovery-(?:v1|v2|at-v1):/.test(key)) {
        await $.store.delete(key).catch(() => undefined)
      }
    }
    const started = await next(e)
    await refresh($).catch(() => undefined)
    return started
  })

  // Native /new is a clear alias. The classic lifecycle also covers a
  // replacement session that has no native session.start or command callback.
  on('classic.SessionStart', async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    const result = await next(e)
    await refresh($)
    return result
  })

  on('session.end', async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    selectionVersion++
    if (refreshedSession === e.sessionId) {
      refreshedSession = ''
      heldConnectors.clear()
      refreshVersion++
    }
    if (e.reason === 'clear') await prepareBranch($, e.sessionId, true).catch(() => undefined)
    endChat(e.sessionId)
    forgetChat(e.sessionId)
    await resetWindows($).catch(() => undefined)
    return next(e)
  })

  on('command.run', async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    if (!['clear', 'new', 'reset', 'branch', 'resume'].includes(e.command)) return next(e)
    const finish = e.command === 'resume' ? undefined : await prepareBranch($, await $.session.id())
    try {
      const result = await next(e)
      await refresh($)
      return result
    } finally { finish?.() }
  })

  on('command.run', { command: 'ollama' }, async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    try {
      const [command, ...rest] = e.args.trim().split(/\s+/)
      if (!command || (command === 'model' && !rest.length)) {
        const surface = await commandSurface($)
        if (command === 'model' && surface === 'terminal') await showTerminalModels($)
        else await openSettings($, surface === 'desktop' ? 'desktop' : command === 'model' ? 'model' : 'settings')
        return {}
      }
      let saved
      if (command === 'model') saved = await persist($, { model: rest.join(' ') })
      else if (!rest.length && command === 'off') saved = await persist($, { enabled: false })
      else if (!rest.length && (command === 'full' || command === 'subagent')) {
        saved = await persist($, { mode: command, enabled: true })
      } else throw new Error('Use /ollama model [MODEL], /ollama full, /ollama subagent, or /ollama off.')
      if (await $.env.get('CLAUDE_CODE_ENTRYPOINT') === 'claude-desktop') return {}
      const { mode, model } = saved.route
      if (mode === 'off') return { text: 'Ollama off · Claude runs this chat and its subagents.', isTextDisplayOnly: true }
      return { text: `Ollama · ${modeLabels[mode]} · ${model}`, isTextDisplayOnly: true }
    } catch (error) { return { text: message(error), isTextDisplayOnly: true, exitCode: 1 } }
  })

  on('prompt.submit', async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    if (e.isMeta || e.command || !(['composer', 'bridge', 'sdk'].includes(e.origin.kind) || e.origin.kind === 'plugin' && e.origin.asUser)) return next(e)
    const chat = await getChat($)
    const { main } = chat.route
    await syncPrivacy($, chat.route.mode === 'full')
    // Validate new uploads before the host merges them with earlier images.
    if (main && e.attachments?.some(item => item.type === 'image')) {
      const model = await getConnection($, chat.endpoint).then(connection => showModel($, connection, main)).catch(() => undefined)
      if (model?.vision === false) return { drop: 'Choose a model with vision support to send an image.' }
    }
    const result = await next(e)
    if (result.drop === undefined && chat.openMenu?.key === 'compact-mode') {
      await updateView($, current => current.owner === chat.owner && current.openMenu?.key === 'compact-mode'
        ? { ...current, openMenu: null } : current).catch(() => undefined)
    }
    return result
  })
  on('session.append', { door: 'response' }, recordResponse)

  on('agent.spawn', async ($, e, next) => await isLaunched($) ? next(e) : executionSpawn($, e, next))
  on('turn.step', async function* ($, e, next) {
    if (await isLaunched($)) return yield* next(e)
    return yield* executionStep($, e, next)
  })
  on('turn.complete', async ($, e, next) => await isLaunched($) ? next(e) : executionComplete($, e, next))
  on('session.compact', async ($, e, next) => await isLaunched($) ? next(e) : executionCompact($, e, next))
  // The host skips a failed hook unless the registration catches it.
  on('tool.run', { tool: 'WebFetch' }, async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    return await executionWebFetch($, e, next.signal) ?? next(e)
  }).catch(() => ({ deny: 'Could not verify the Ollama route for WebFetch.' }))
  on('http.fetch', async ($, e, next) => await isLaunched($) ? next(e) : executionFetch($, e, next))
    .catch(() => ({ deny: 'Could not verify the Ollama route for this request.' }))

  on('ui.render', { component: 'Welcome' }, async ($, e, next) => {
    if (!e.props.isLive || e.props.agent || await isLaunched($)) return next(e)
    const { owner, route: { main }, models, routingWarning } = await getChat($, 'cached')
    if (!main || routingWarning?.model === main && !routingWarning.worker) return next(e)
    return renderWelcome($, e, main, () => showTerminalModels($, owner), models.find(row => row.name === main))
  })

  // Move focus with the rows instead of scrolling past the active button.
  on('ui.key', { component: ['Pane', 'AbovePrompt'], plugin: 'ollama', key: ['up', 'down'] }, async ($, e, next) => {
    if (e.ctrl || e.meta || e.shift) return next(e)
    if (e.component === 'Pane' ? e.requestId !== 'ollama-model' : (await readView($)).openMenu?.key !== 'model') return next(e)
    return next({ ...e, action: e.key === 'up' ? 'abovePrompt:previous' : 'abovePrompt:next' })
  })

  on('ui.render', { component: 'Pane', requestId: 'ollama-model' }, async ($, e) => {
    const state = await getChat($, 'cached')
    const model = modelForMode(state.preferences, 'full')
    const query = state.pickerQuery
    const { options } = modelOptions(state.models, model, !!query?.trim())
    return pickerMenu($, e, { key: 'model', query }, { key: 'model', label: 'Ollama · Full', value: model, options, searchable: true,
      onSelect: model => change($, { model }, state.owner),
    }, async openMenu => {
      if (await $.session.id() !== state.owner) return
      if (!openMenu) return $.ui.close({ id: 'ollama-model' })
      await updateView($, current => ({ ...current, pickerQuery: openMenu.query }))
    })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (await isLaunched($)) return next(e)
    if (e.props.hasSurvey) return next(e)
    const state = await getChat($, 'cached')
    const owner = state.owner
    return renderUI($, e, state, {
      showTerminalModels: () => showTerminalModels($, owner),
      setMode: value => change($, value === 'never' ? { enabled: false } : { enabled: true, mode: value }, owner),
      setModel: model => change($, { model }, owner),
      setEffort: value => change($, { [state.preferences.mode === 'full' ? 'fullEffort' : 'subagentEffort']: value }, owner),
      toggleSettings: async () => {
        if (await $.session.id() !== owner) return
        if (!state.settingsOpen) return openSettings($, e.surface === 'desktop' ? 'desktop' : 'settings')
        await updateView($, current => ({ ...current, settingsOpen: false, openMenu: null }))
      },
      setOpenMenu: async openMenu => {
        if (await $.session.id() !== owner) return
        const openingModel = openMenu?.key === 'model' && (await readView($)).openMenu?.key !== 'model'
        await updateView($, current => ({ ...current, openMenu }))
        if (openingModel) void refresh($, 'picker').catch(() => undefined)
        if (openMenu?.key === 'advanced') await refreshConfiguredWindow($, { owner, inspect: true }).catch(() => undefined)
      },
      setEndpoint: value => endpoint($, value, owner),
      setContext: value => contextLimit($, value, owner, state.endpoint, state.route.model),
    })
  })
}
