import { atom, read, update } from 'claude-code'
import type { EngineInterface, EnvSetResult } from 'claude-code'

// The CLI owns these process-wide settings. Keep track of just the ones we
// set, across chat changes and /reload-plugins, without writing to disk.
const overrides = atom({ plugin: 'ollama', key: 'privacy' } as const,
  { telemetry: false, title: false }, { shape: 'privacy-v1' })
let pending = Promise.resolve()
let requested: boolean | undefined

async function apply($: EngineInterface, full: boolean) {
  const owned = await read($, overrides)
  if (!full && !owned.telemetry && !owned.title) return

  async function flag(ours: boolean, get: Promise<string | undefined>, set: (value?: string) => Promise<EnvSetResult>) {
    // Preserve explicit launch settings and changes by other plugins.
    const current = await get
    if (current === undefined) return full && !('deny' in await set('1'))
    if (!ours || current !== '1') return false
    return full || 'deny' in await set(undefined)
  }

  const [telemetry, title] = await Promise.all([
    flag(owned.telemetry, $.env.get('DISABLE_TELEMETRY'), value => $.env.set('DISABLE_TELEMETRY', value))
      .catch(() => owned.telemetry),
    flag(owned.title, $.env.get('CLAUDE_CODE_DISABLE_TERMINAL_TITLE'), value => $.env.set('CLAUDE_CODE_DISABLE_TERMINAL_TITLE', value))
      .catch(() => owned.title),
  ])
  if (telemetry !== owned.telemetry || title !== owned.title) await update($, overrides, () => ({ telemetry, title }))
}

// A host can refuse environment changes. The Messages and permission hooks
// protect the conversation independently of either flag.
export function syncPrivacy($: EngineInterface, full: boolean) {
  if (requested === full) return pending
  requested = full
  pending = pending.then(() => apply($, full)).catch(() => { requested = undefined })
  return pending
}
