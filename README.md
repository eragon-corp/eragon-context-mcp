# Eragon Context MCP

Connect coding agents to the key owner's Eragon Memory, and to the apps they
connected in Eragon, through a narrow local MCP bridge.

When a Context credential is configured, the bridge exposes three Memory tools:

- `memory_search` searches permission-filtered General Memory.
- `memory_save` writes durable facts, preferences, procedures, or contacts to
  the key owner's **Personal Memory in General**, or corrects one of the key
  owner's own entries when given its `memory_id`.
- `memory_share` asks to share selected memories with named colleagues, the
  key owner's team, or the whole workspace. It shares nothing itself: the
  request waits in the key owner's Eragon Inbox, and the memories are shared
  only when they approve it there.

When the Gateway serves the key the owner's Eragon connections (its
capabilities say `connections: true`), the bridge also exposes:

- `connector_apps` lists the apps the key owner connected in Eragon.
- `connector_discover` searches an app's tools, or reads one tool's inputs.
- `connector_run` runs a **read** as the key owner, as Eragon's own agents do.
  Anything that creates, changes, sends or deletes is refused by the Gateway
  and never sent.
- `connector_request_auth` names the Eragon page where the owner connects an
  app; never an OAuth link.

Otherwise, for example against an older Gateway or a key without the grant,
it lists the Memory tools alone.

When Eragon Flux's launcher starts the bridge (`claude-flux`, `codex-flux`),
it also exposes the key owner's Eragon Files:

- `files_list` browses Files like a file system: the top, or one folder's
  path, subfolders and files, a page at a time.
- `files_search` searches the files the owner can open by name and by text,
  in every folder and project or inside one folder and the folders under it,
  and returns each hit's file id, folder path, who can open it and its link.
- `files_read` reads one file by id, a page of text at a time (20,000
  characters at most), and says where the next page starts,
  so an agent can read a file of any length to the end.

The Gateway serves Files only to an Eragon Flux key and refuses a Client
Link, and Flux's launcher sends them with that key. A bridge a plain client
starts does not list them, so files go to the models behind the owner's
Eragon, not to one the client picked.

The agent needs no memory instructions in CLAUDE.md or AGENTS.md. The bridge
tells it when to search and save as it connects, and the Gateway adds the same
guidance to every model call.

It cannot write Team, Organization, Files, or Project data. A memory reaches
a team or the workspace only when the key owner approves a share in Eragon. It never stores
the Gateway key in MCP configuration; the child process reads the key already
present in the coding agent's environment.

## Requirements

- Node.js 22.19 or newer
- A personal Eragon Gateway key
- **Use my Eragon context** enabled for `memory_search`
- **Allow Memory write-back** enabled for `memory_save` and `memory_share`

Use an HTTPS Gateway URL outside isolated local testing.

## Remote workers

Remote workers require an Eragon server that serves the worker endpoints and a
personal Gateway key explicitly granted `workers:execute`. The bridge reads that
key only from `ERAGON_WORKER_API_KEY`. It never falls back to a Client Link,
Context key, or model key. The client or launcher must forward the variable to
the bridge without writing its value into MCP configuration.
The execution key may be the same personal key used for inference, but its
execution grant must be approved separately. Configuring a model or Context key
alone never enables workers.

When `GET /gw/v1/workers/capabilities` returns `{ "workers": true }` for that
key, the bridge lists four additional tools. Each tool listing probes again,
waiting at most five seconds; an older server, refusal, malformed reply or
timeout hides only the worker tools. Initialization makes no Gateway request.

- `remote_worker_spawn` starts an explicit task and returns a durable `workerId`.
- `remote_worker_read` reads progress and results, optionally waiting up to
  25 seconds. Keep the returned cursor when paging or reconnecting.
- `remote_worker_steer` sends a further instruction without restarting a terminal
  worker.
- `remote_worker_cancel` requests cancellation by `workerId`. A request is not
  confirmation that execution stopped; read the resulting state.

Tool arguments match the server's strict camelCase request schemas:

| Tool | Required | Optional |
|---|---|---|
| `remote_worker_spawn` | `requestId`, nonblank `task` (up to 20,000 UTF-16 units) | `context` (80,000 units), `attachments` (up to 8 uploaded-file references, 1–200 units each), `clientSessionId` (1–200 units), `timeoutSeconds` (integer 30–3600; default 900) |
| `remote_worker_read` | `workerId` | `afterSeq` (nonnegative safe integer; default 0), `limit` (integer 1–250; default 100), `waitMs` (integer 0–25000; default 0) |
| `remote_worker_steer` | `workerId`, `requestId`, nonblank `text` (20,000 units) | None |
| `remote_worker_cancel` | `workerId` | None |

`requestId` is 8–64 characters matching `[A-Za-z0-9._:-]+`; `workerId` is
1–100 characters matching `[A-Za-z0-9_-]+`. Unknown fields and coerced values
are refused before HTTP. The bridge preserves supplied text and leaves defaults
to the server. Steering and cancellation receipts are returned as the API sends
them, without inventing a common worker envelope.

Spawn and steer require a stable `requestId` for retries of the same content.
The bridge never retries writes automatically. A lost response can mean work was
accepted, not that nothing happened. Responses are limited to 2 MiB.

The primary harness remains the coordinator; native child threads are
unnecessary. Workers cannot delegate more workers. Only explicit task context
and authorized uploaded-file references are sent. No local files or conversation
are synchronized, and returned patches are not applied automatically.

Execution consent is independent of Memory consent. A worker credential alone
does not enable Context. For workers-only installs, the Flux launcher sets
`ERAGON_CONTEXT_DISABLED=1`: no Memory, Skills or Connections are listed, probed
or called, even if a saved Context key still has those grants.
Codex must forward `ERAGON_WORKER_API_KEY` and, for workers-only use,
`ERAGON_CONTEXT_DISABLED` by name through its MCP entry's `env_vars`.

## Skills

Each MCP tool listing checks `GET /gw/v1/skills` with the same Gateway key.
A successful response, including an empty list, enables Skills. The Gateway's
unknown-path response hides them. A temporary failure keeps the last known
availability and triggers a background retry with backoff and any
`Retry-After` delay. The bridge notifies clients when the tool list changes.
The first listing can also retry once within its five-second budget.

A key with Skills access needs Memory write-back (`memory:write`) to propose
changes. If the Gateway returns an unknown-path response for a proposal, the
bridge hides both proposal tools from the current listing and keeps skill reads
available. The next tool listing offers both proposal tools again whenever skill
reads are available. A direct proposal call can also retry in the same session.
After a Skills read refusal, only proposal calls started after that refusal can
hide the proposal tools.

| Tool | Arguments and result |
|---|---|
| `skill_list` | Check before redoing a known procedure. Optional `query` requires every word to appear somewhere in the name or description, ignoring case. Hyphens, underscores, and whitespace separate query words. `truncated: true` means the Gateway returned the first 500 skills by name, even if the filter finds none. |
| `skill_get` | Pass `idOrName` for the published version, `SKILL.md` as `body`, and a list of companion files. Add a bundle-relative `path` to read a text file up to 256 KiB. |
| `skill_propose` | Propose a reusable procedure with a kebab-case `name`, `description`, `body`, `reason`, and optional `files` with `path` and `content`. |
| `skill_revise` | Propose a body-only improvement. Pass `skillId` and `baseVersion` from `skill_get`, the new `body`, and a `reason`. Companion files carry over. |

A new skill may come back with `status: "published"`: Eragon puts it live at
once in the key owner's own skills when they keep asking a coding agent for
that task, have no skill like it, and it carries no files. `reviewUrl` is then
where they see it. If they already have a similar skill, the proposal is
refused with that skill's name and ID, and the agent is told to send a
`skill_revise` of it instead.

Otherwise proposals wait on **Skills → Installed**. The key owner can **Publish** a new
skill or review the diff and **Accept revision** to apply a draft. The receipt
returns the skill ID as both `proposalId` and `skillId`, the `kind`
(`skill` or `revision`), and a clickable `reviewUrl`. The bridge uses its
Gateway origin when the server returns the relative `/skills/installed` path.
Revision receipts also return `baseVersion`.

New skill names use lowercase letters and digits separated by single hyphens,
up to 100 characters. A description contains 1–500 characters. A proposal
body is limited to 64 KiB, its reason to 1–2000 characters, and a new skill's
files to 50 files totaling 1 MiB. Send SKILL.md as the body and give every
companion file a unique path of at most 500 characters. The whole JSON
request is limited to 2 MiB. Eragon adds name and description frontmatter when
the body arrives without it, and the resulting body must still fit 64 KiB.

The bridge submits a revision directly. Eragon restores the skill's existing
name if the submitted frontmatter declares a different one. For a body
without frontmatter, Eragon adds it using the skill's existing name and
description.

The bridge retries a new skill proposal once if the connection fails before
any response, using the identical request. Eragon returns the earlier
proposal only when the name, SKILL.md, and companion file paths and contents
match. If the name is taken, check **Skills → Installed** for an earlier
proposal before submitting under another name.

If the published version changes, call `skill_get` again, reconcile the
changes, and retry `skill_revise` once. If another change is being applied,
wait for it to land before re-reading the skill.

## Install from GitHub

Until the first tagged release, install the current `main` branch archive:

```sh
npm install -g https://github.com/eragon-corp/eragon-context-mcp/archive/refs/heads/main.tar.gz
```

After releases begin, pin the tag instead:

```sh
npm install -g https://github.com/eragon-corp/eragon-context-mcp/archive/refs/tags/v0.1.0.tar.gz
```

Verify the binary:

```sh
eragon-context-mcp --help
```

## Set up every agent at once

After installing, run:

```sh
eragon-context-mcp install --url https://<your-eragon>/gw --model <model-id>
```

It finds each agent below on your PATH, or by its settings folder, and
registers the bridge with each in the form that agent reads:

| Agent | What it writes |
|---|---|
| Claude Code | `claude mcp add --scope user eragon -- eragon-context-mcp` |
| Codex | `[mcp_servers.eragon]` in `config.toml`, with `env_vars = ["ERAGON_API_KEY"]` |
| Pi | `mcp.json` with `exposure: "direct"`, and an `eragon` provider in `models.json` when `--model` is given |
| OpenCode | the bridge in `opencode.json`, and an `eragon` provider when `--model` is given |
| Gemini CLI (`gemini-cli`) | `mcpServers.eragon` in `~/.gemini/settings.json`, with `env: {"ERAGON_API_KEY": "${ERAGON_API_KEY}"}` |
| GitHub Copilot CLI and VS Code (`copilot`) | `mcpServers.eragon` in `~/.copilot/mcp-config.json` (`$COPILOT_HOME`), `type: "local"`, `tools: ["*"]`, `env` as above |
| Cursor (`cursor`) | `mcpServers.eragon` in `~/.cursor/mcp.json`, with `env: {"ERAGON_API_KEY": "${env:ERAGON_API_KEY}"}` |
| Cline (`cline`) | `mcpServers.eragon` in `~/.cline/data/settings/cline_mcp_settings.json` (`CLINE_MCP_SETTINGS_PATH`, `CLINE_DATA_DIR`, `CLINE_DIR`), `env` as for Cursor |
| Roo Code (`roo-code`) | `mcpServers.eragon` in VS Code's `globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json`, `env` as for Cursor |
| Kilo Code (`kilo-code`) | `mcp.eragon` in the first of `kilo.jsonc`, `kilo.json`, `opencode.jsonc`, `opencode.json`, `config.json` in `~/.config/kilo` (else a new `kilo.json`); no `env`, Kilo passes its own |
| Kimi Code (`kimi-code`) | `mcpServers.eragon` in `~/.kimi-code/mcp.json` (`$KIMI_CODE_HOME`); no `env`, Kimi Code passes its own |
| Continue (`continue`) | a file of its own, `~/.continue/mcpServers/eragon.json` (`$CONTINUE_GLOBAL_DIR`), `env` as for Gemini CLI |

Each of these agents fills in `ERAGON_API_KEY` from its own environment, so
export it where the agent starts; restart an editor after exporting it.
A file that holds comments is left alone with a message, since writing it back
as plain JSON would drop them. Known limits:

- Gemini CLI starts a local server only in a trusted folder (`gemini trust`).
- Gemini CLI, Cursor and Amp send model calls to their own backends, so
  Memory and Skills work there but Flux Sessions do not show them.
- The Cline CLI does not expand `${env:...}`; the entry works in the Cline
  VS Code extension.
- Not set up by `install` yet: Windsurf (Devin Desktop), whose docs name three
  different user MCP files; Amp, where how a server gets its environment is
  not documented; Goose, whose settings are YAML (add an `eragon` extension
  with `cmd: eragon-context-mcp`, `args: ["--url", "<gw>"]` and
  `env_keys: [ERAGON_API_KEY]`); Aider, which has no MCP.

Name agents with `--agent` (repeatable) to skip detection, and add
`--dry-run` to see what it would change. It never writes the Gateway key:
Claude Code reads `ANTHROPIC_AUTH_TOKEN`, the others `ERAGON_API_KEY`, from
the environment they start in. A file it changes is kept beside itself as
`<file>.eragon-backup`.

A Client Link, made in Eragon for one coding agent, is the bridge's own key:
set it as `ERAGON_CLIENT_LINK` and the bridge uses it for Memory and your
Eragon connections whatever model login the agent runs with (Claude.ai, an
API key, or Eragon Flux). Eragon refuses it for model calls. On Flux,
`eragon-flux link` saves it for you.

The sections below are the same setup by hand.

## Claude Code

The bridge reads the Gateway URL and key Claude Code already uses for model
traffic, as the Gateway Connect page sets them:

```sh
export ANTHROPIC_BASE_URL="https://<your-eragon>/gw"
export ANTHROPIC_AUTH_TOKEN="<personal-gateway-key>"
```

Register the bridge once:

```sh
claude mcp add --scope user eragon -- eragon-context-mcp
```

Then restart Claude Code and check:

```sh
claude mcp list
```

Try it without naming a tool:

```text
I always deploy on Friday afternoons.
```

In a new session:

```text
When should I schedule the deploy?
```

## Codex

Codex starts MCP servers with a filtered environment. It forwards only the
variables an entry lists in `env_vars`, so `codex mcp add` alone leaves the
bridge without a key and Codex shows no memory tools. Write the entry
yourself, with the URL as an argument and the key forwarded by name:

```sh
export ERAGON_API_KEY="<personal-gateway-key>"

codex mcp remove eragon >/dev/null 2>&1
mkdir -p "${CODEX_HOME:-$HOME/.codex}"
cat >> "${CODEX_HOME:-$HOME/.codex}/config.toml" <<'EOF'

[mcp_servers.eragon]
command = "eragon-context-mcp"
args = ["--url", "https://<your-eragon>/gw"]
env_vars = ["ERAGON_API_KEY"]
EOF
codex mcp get eragon
```

`codex mcp get eragon` should show `env: ERAGON_API_KEY=*****`. The key stays
in your shell and is never written to `config.toml`. Removing the old entry
first keeps a re-run from adding a second `[mcp_servers.eragon]` table, which
Codex would refuse to load.

`codex exec` runs without a person to approve tool calls and cancels any
that need approval. For headless runs, approve the Eragon tools for that run:

```sh
codex exec -c 'mcp_servers.eragon.default_tools_approval_mode="approve"' "<prompt>"
```

## Configuration

The URL is resolved in this order:

1. `--url`
2. `ERAGON_GATEWAY_URL`
3. `ANTHROPIC_BASE_URL`

The key is resolved in this order:

1. `ERAGON_API_KEY`
2. `ANTHROPIC_API_KEY`
3. `ANTHROPIC_AUTH_TOKEN`

When `ANTHROPIC_BASE_URL` is set, the bridge refuses to start if
`ERAGON_API_KEY` differs from the key Claude Code sends (`ANTHROPIC_API_KEY`,
or else `ANTHROPIC_AUTH_TOKEN`). A stale `ERAGON_API_KEY` would otherwise save
Memory under another key than the model calls use.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
npm pack --dry-run
```

The Gateway remains authoritative for identity, permissions, storage scope,
deduplication, and audit behavior. This repository is only the local stdio MCP
adapter.
