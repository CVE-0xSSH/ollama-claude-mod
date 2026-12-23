import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

// The CLI owns this process-wide setting. Remember whether we set it, across
// chat changes and /reload-plugins, without writing to disk. Leave telemetry,
// nonessential traffic and connectors alone: Artifacts, Remote Control and
// other features stop working without them.
const overrides = atom({ plugin: 'ollama', key: 'privacy' } as const, { classifier: false }, { shape: 'privacy-v3' })
let pending = Promise.resolve()
let requested: boolean | undefined

async function apply($: EngineInterface, full: boolean) {
  const { classifier } = await read($, overrides)
  if (!full && !classifier) return
  const record = (classifier: boolean) => update($, overrides, () => ({ classifier }))

  // Like ollama launch claude, use Claude Code's client classifier. Its
  // Messages requests go through http.fetch and the CLI owns the verdict.
  // Preserve explicit launch settings and changes by other plugins.
  const current = await $.env.get('CLAUDE_CODE_AUTO_MODE_SERVER')
  if (full && current === undefined) {
    // Record this first. If either write fails, a later switch can still
    // clear the setting, and only does so while it holds our value.
    if (!classifier) await record(true)
    if ('deny' in await $.env.set('CLAUDE_CODE_AUTO_MODE_SERVER', '0')) await record(false)
  } else if (classifier && current !== '0') await record(false)
  else if (!full && !('deny' in await $.env.set('CLAUDE_CODE_AUTO_MODE_SERVER', undefined))) await record(false)
}

// A host can refuse environment changes. Messages routing is independent
// of this setting.
export function syncPrivacy($: EngineInterface, full: boolean) {
  if (requested === full) return pending
  requested = full
  pending = pending.then(() => apply($, full)).catch(() => { requested = undefined })
  return pending
}
