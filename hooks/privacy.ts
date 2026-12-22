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

  // Like ollama launch claude, use Claude Code's client classifier. Its
  // Messages requests go through http.fetch and the CLI owns the verdict.
  // Preserve explicit launch settings and changes by other plugins.
  const current = await $.env.get('CLAUDE_CODE_AUTO_MODE_SERVER')
  let ours = classifier && current === '0'
  if (full && current === undefined) ours = !('deny' in await $.env.set('CLAUDE_CODE_AUTO_MODE_SERVER', '0'))
  else if (!full && ours) ours = 'deny' in await $.env.set('CLAUDE_CODE_AUTO_MODE_SERVER', undefined)
  if (ours !== classifier) await update($, overrides, () => ({ classifier: ours }))
}

// A host can refuse environment changes. Messages routing is independent
// of this setting.
export function syncPrivacy($: EngineInterface, full: boolean) {
  if (requested === full) return pending
  requested = full
  pending = pending.then(() => apply($, full)).catch(() => { requested = undefined })
  return pending
}
