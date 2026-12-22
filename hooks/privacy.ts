import { atom, read, update } from 'claude-code'
import type { EngineInterface, EnvSetResult } from 'claude-code'

// The CLI owns these process-wide settings. Keep track of just the ones we
// set, across chat changes and /reload-plugins, without writing to disk.
const overrides = atom({ plugin: 'ollama', key: 'privacy' } as const,
  { telemetry: false, classifier: false }, { shape: 'privacy-v2' })
let pending = Promise.resolve()
let requested: boolean | undefined

async function apply($: EngineInterface, full: boolean) {
  const owned = await read($, overrides)
  if (!full && !Object.values(owned).some(Boolean)) return

  async function flag(ours: boolean, value: string, get: Promise<string | undefined>, set: (value?: string) => Promise<EnvSetResult>) {
    // Preserve explicit launch settings and changes by other plugins.
    const current = await get
    if (current === undefined) return full && !('deny' in await set(value))
    if (!ours || current !== value) return false
    return full || 'deny' in await set(undefined)
  }

  const [telemetry, classifier, traffic, connectors] = await Promise.all([
    flag(owned.telemetry, '1', $.env.get('DISABLE_TELEMETRY'), value => $.env.set('DISABLE_TELEMETRY', value))
      .catch(() => owned.telemetry),
    // Like ollama launch claude, use Claude Code's client classifier. Its
    // Messages requests go through http.fetch and the CLI owns the verdict.
    flag(owned.classifier, '0', $.env.get('CLAUDE_CODE_AUTO_MODE_SERVER'), value => $.env.set('CLAUDE_CODE_AUTO_MODE_SERVER', value))
      .catch(() => owned.classifier),
    // These can stop later checks and retries. Startup requests may have
    // already left before a plugin can read the mode of the current chat.
    flag(!!owned.traffic, '1', $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'),
      value => $.env.set('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', value)).catch(() => !!owned.traffic),
    flag(!!owned.connectors, 'false', $.env.get('ENABLE_CLAUDEAI_MCP_SERVERS'),
      value => $.env.set('ENABLE_CLAUDEAI_MCP_SERVERS', value)).catch(() => !!owned.connectors),
  ])
  const flags = { telemetry, classifier, traffic, connectors }
  if (telemetry !== owned.telemetry || classifier !== owned.classifier ||
      traffic !== !!owned.traffic || connectors !== !!owned.connectors) await update($, overrides, () => flags)
}

// A host can refuse environment changes. Messages routing is independent
// of these flags.
export function syncPrivacy($: EngineInterface, full: boolean) {
  if (requested === full) return pending
  requested = full
  pending = pending.then(() => apply($, full)).catch(() => { requested = undefined })
  return pending
}
