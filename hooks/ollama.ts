import type { EngineInterface, HttpInit, HttpResponse } from 'claude-code'
import type { OllamaModel, Thinking } from '../types'
import { connectionAddress, parseShow, shortName, textOnlyMessages, toOllamaBody, type Show } from './route'
import { CLOUD_CATALOG, isChatModel, isCloudModel, mergeModels, tagModels } from './catalog'

export type Connection = Readonly<{ base: string; key: string }>

export class OllamaRequestError extends Error {
  constructor(message: string, readonly response: HttpResponse) { super(message) }
}

export class OllamaConnectionError extends Error {
  constructor(endpoint: string) {
    const host = new URL(endpoint).host
    super(endpoint === 'https://ollama.com'
      ? `Can't reach ${host}. Check your internet connection and try again.`
      : `Can't reach Ollama at ${host}. Check that Ollama is running and that the address in Settings → Advanced is correct.`)
  }
}

export async function getConnection($: EngineInterface, endpoint: string): Promise<Connection> {
  if (!endpoint) {
    throw new Error('The saved Ollama address is invalid. Enter the address in Settings → Advanced.')
  }
  const base = connectionAddress(endpoint)
  // Existing cloud credentials are read from the environment only. They are
  // never copied into a chat record or sent to a custom endpoint.
  const key = base === 'https://ollama.com' ? await $.env.get('OLLAMA_API_KEY') ?? '' : ''
  return Object.freeze({ base, key })
}

export function headers(connection: Connection): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(connection.base === 'https://ollama.com' && connection.key ? { authorization: `Bearer ${connection.key}` } : {}),
  }
}

export async function showModel($: EngineInterface, connection: Connection, name: string): Promise<OllamaModel> {
  const model = connection.base === 'https://ollama.com' ? shortName(name) : name
  const response = await $.http.fetch(`${connection.base}/api/show`, {
    method: 'POST', headers: headers(connection), body: JSON.stringify({ model }),
  }).catch(() => { throw new OllamaConnectionError(connection.base) })
  if (!response.ok) throw new OllamaRequestError(response.status === 404
    ? 'Ollama could not find this model. Check the name or choose another model.'
    : `Ollama could not load this model (HTTP ${response.status}).`, response)
  let shown: Show
  try { shown = JSON.parse(response.text) }
  catch { throw new Error('Ollama returned invalid model capabilities.') }
  if (!Array.isArray(shown?.capabilities)) throw new Error('Ollama returned invalid model capabilities.')
  if (!isChatModel(shown.capabilities)) throw new Error('Choose an Ollama chat model that supports tools.')
  const parsed = parseShow(shown)
  const cloud = connection.base === 'https://ollama.com' || isCloudModel(name, shown.remote_host)
  return { name, ...parsed, contextLength: cloud ? parsed.contextLength : parsed.parameterContext ?? 0, maximumContext: parsed.contextLength || undefined, isCloud: cloud }
}

export type Discovery = { models: OllamaModel[]; complete: boolean; connectionIssue?: string }

// Only a live response from the configured endpoint confirms connectivity.
async function readTags($: EngineInterface, connection: Connection): Promise<
  { models: OllamaModel[] } | { connectionIssue: string }
> {
  const response = await $.http.fetch(`${connection.base}/api/tags`, { headers: headers(connection) }).catch(() => undefined)
  try {
    if (response?.ok) return { models: tagModels(response.text, connection.base === 'https://ollama.com') }
  } catch { /* A malformed response cannot confirm a working endpoint. */ }
  const connectionIssue = !response ? new OllamaConnectionError(connection.base).message
    : response.status === 401 || response.status === 403 ? 'Ollama refused access to the model list. Check your Ollama sign-in.'
    : 'Could not read the Ollama model list. Check the address in Settings → Advanced.'
  return { connectionIssue }
}

export async function discoverModels($: EngineInterface, connection: Connection): Promise<Discovery> {
  const [tags, catalog] = await Promise.all([
    readTags($, connection),
    connection.base === 'https://ollama.com' ? undefined : $.http.fetch(CLOUD_CATALOG)
      .then(response => response.ok ? tagModels(response.text, true) : undefined).catch(() => undefined),
  ])
  if ('connectionIssue' in tags) return { models: catalog ?? [], complete: false, ...tags }
  // Details are loaded only for the selected model. A public cloud entry
  // carries its advertised context even when it also appears in local tags.
  return { models: mergeModels(catalog ?? [], tags.models), complete: catalog !== undefined || connection.base === 'https://ollama.com' }
}

export async function prepareRequest(
  $: EngineInterface,
  body: Parameters<typeof toOllamaBody>[0],
  model: string,
  effort: Thinking | 'least' | undefined,
  connection: Connection,
  known?: OllamaModel,
): Promise<{ url: string; init: HttpInit; capabilities: OllamaModel }> {
  if (!model.trim()) throw new Error('Choose an Ollama model.')
  const capabilities = known ?? await showModel($, connection, model)
  // Omit an unsupported override so Ollama resolves its own model default.
  // A short background answer has no room for that much thinking. Ollama
  // accepts off for any model and uses the lowest level if it can't stop.
  const supportedEffort = effort === 'least' ? 'off' : effort !== undefined && capabilities.efforts.includes(effort) ? effort : undefined
  // Session titles carry their JSON schema alongside Claude's effort.
  const format = body.output_config?.format
  const named = supportedEffort && !['on', 'off'].includes(supportedEffort) ? supportedEffort : undefined
  // Ollama gives an explicit thinking switch precedence over named effort.
  // Clear Claude's switch in this copy; the original remains intact for native requests.
  // toOllamaBody adds the switch back for on and off.
  const request = {
    ...body,
    // Keep Anthropic account and device IDs, diagnostics and alternative
    // Claude models out of requests to the selected Ollama model.
    metadata: undefined,
    diagnostics: undefined,
    fallbacks: undefined,
    messages: capabilities.vision ? body.messages : textOnlyMessages(body.messages),
    thinking: undefined,
    output_config: format || named ? { format, effort: named } : undefined,
  }
  return {
    url: `${connection.base}/v1/messages`,
    capabilities,
    init: {
      method: 'POST',
      headers: { ...headers(connection), 'anthropic-version': '2023-06-01' },
      body: toOllamaBody(request, connection.base === 'https://ollama.com' ? shortName(model) : model, supportedEffort),
    },
  }
}

// Running local allocations, unlike model_info, describe the context actually
// reserved by Ollama. Failure or an unloaded model leaves allocation unknown.
export async function runningContext($: EngineInterface, connection: Connection, name: string): Promise<number | undefined> {
  const response = await $.http.fetch(`${connection.base}/api/ps`, { headers: headers(connection) })
  if (!response.ok) return undefined
  const result = JSON.parse(response.text) as { models?: { name?: string; model?: string; context_length?: number }[] }
  const normalized = (value: string) => value.includes(':') ? value : `${value}:latest`
  const model = result.models?.find(model => [model.name, model.model].some(value => value && normalized(value) === normalized(name)))
  const length = model?.context_length
  return Number.isSafeInteger(length) && length! > 0 ? length : undefined
}
