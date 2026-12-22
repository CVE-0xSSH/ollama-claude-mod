# Ollama for Claude Code

Ollama models in Claude Code, in the terminal and Claude Desktop.

![Claude Desktop and a terminal both using Kimi K3.1 Pro through Ollama in Full mode.](docs/screenshots/ollama-claude-code.png)

## Install

You need Claude Code v2.1.337 or later, a Claude account, and a local or remote Ollama server.

```sh
claude plugin install ollama --marketplace ollama/ollama-claude-code
```

## Usage

Run `/ollama model MODEL` to start using that model in **Full** mode. To browse local and cloud models, run `/ollama model` or click the model name in the Ollama bar or terminal welcome header.

Choosing a model in the picker also turns on **Full** for the chat and its subagents. To keep Claude in the main chat, switch to `/ollama subagent`.

Switch modes in the Ollama bar or with a command.

| Mode | Command | Chat | Subagents |
| --- | --- | --- | --- |
| **Subagents** (default) | `/ollama subagent` | Claude | Ollama |
| **Full** | `/ollama full` | Ollama | Ollama |
| **Off** | `/ollama off` | Claude | Claude |

By default, **Subagents** uses Inkling 2 Small and **Full** uses Kimi K3.1 Pro. Both run on Ollama Cloud. Once you choose a model, both modes use it.

When an Ollama model calls WebSearch, the search also runs through Ollama. Searches with domain allowlists or blocklists fail because Ollama cannot enforce those filters.

In the terminal, type to filter models and versions, use ↑ and ↓ to move, and press Enter to select or Esc to cancel. Open settings with `/ollama` or **…** in the bar.

Each chat remembers its mode, model, effort and Ollama address from the first turn. Changing the mode, model or effort also sets the defaults for new chats. Changing **Advanced → Ollama address** affects only the current chat. New chats use the address saved by earlier versions, then `OLLAMA_HOST`, then localhost.

## Privacy

In **Full**, Claude Code sends automatic session titles, follow-up suggestions and auto-mode checks to your selected Ollama model. These requests can include the conversation and tool results. If Ollama can’t answer, the plugin won’t fall back to Claude.

Claude Code still applies local permission rules and interprets the model’s verdict. The plugin requests client-side checks by setting [`CLAUDE_CODE_AUTO_MODE_SERVER`](https://code.claude.com/docs/en/env-vars) to `0` when unset. If Claude Code requires server-side checks, it may block a tool call when it can’t get a verdict.

In **Full**, WebFetch sends the URL, including the path and query string, to [Ollama Cloud](https://docs.ollama.com/capabilities/web-search#web-fetch-api) even with a local model. Your selected model processes the page and the WebFetch prompt in a separate request. If cloud access is disabled or the fetch fails, WebFetch returns an error.

After Claude Code checks tool permissions, the plugin handles WebFetch without sending the hostname to [Anthropic’s domain blocklist](https://code.claude.com/docs/en/data-usage#webfetch-domain-safety-check). It rejects embedded credentials, IP addresses, single-label hosts and common local domain suffixes. Use WebFetch permission rules to restrict access to specific sites.

**Full** holds back [claude.ai connectors](https://code.claude.com/docs/en/mcp#disable-claudeai-connectors) and Claude Artifacts. If you switch into Full, the plugin blocks their tools. It cannot cancel requests already in progress or close existing connections. You can still use MCP servers configured directly in Claude Code.

The plugin asks Claude Code to pause [nonessential traffic](https://code.claude.com/docs/en/env-vars) and connector discovery while Full is active. It respects existing environment settings. Claude Code can request feature flags, check quota, list connectors and queue telemetry before plugins load. To start the terminal with these checks disabled, run

```sh
CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ENABLE_CLAUDEAI_MCP_SERVERS=false claude
```

These startup settings apply to all modes in that process and also disable features such as automatic updates and Remote Control. Signed-in Claude Code can still contact Anthropic for your profile, managed settings and policy limits. Full mode cannot guarantee zero traffic to Anthropic.

Switching providers or servers within a chat can send earlier messages and tool results to the new destination. Start a fresh chat to keep that history separate.

## Uninstall

```sh
claude plugin uninstall ollama@ollama --keep-data
```

This keeps your saved settings.

<a name="approve-ollama-in-managed-settings"></a>

<details>
<summary>Managed installations</summary>

If your organization uses `cc-plugin-sec-default`, ask an administrator to [approve Ollama in managed settings](https://code.claude.com/docs/en/plugins/mods/admin#install-your-organizations-mods-and-set-the-order). Merge these entries with existing settings and preserve plugin order.

```json
{
  "extraKnownMarketplaces": {
    "ollama": {
      "source": { "source": "github", "repo": "ollama/ollama-claude-code" }
    }
  },
  "enabledPlugins": { "ollama@ollama": true },
  "appendPlugins": ["ollama@ollama"]
}
```

If you use `strictKnownMarketplaces`, also add the following entry to the [marketplace allowlist](https://code.claude.com/docs/en/plugins/org#allowlist-with-strictknownmarketplaces).

```json
{ "source": "github", "repo": "ollama/ollama-claude-code" }
```

</details>

<details>
<summary>Development</summary>

Use Node.js 22.18 or later and a Claude Code CLI that supports `claude plugin test`.

```sh
npm ci
npm test
npm run validate
```

To debug a failed request, run `claude --debug-file ./ollama-debug.log` and search for `Ollama failure:`. Check the log for sensitive data before sharing it.

</details>
