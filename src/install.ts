/**
 * `eragon-context-mcp install`: registers this bridge with each coding agent
 * found on PATH, in the form that agent was tested with, so a person runs one
 * command instead of following four agent-specific recipes.
 *
 * No configuration it writes holds the Gateway key. Every agent reads it from
 * its own environment at run time (ERAGON_API_KEY, or ANTHROPIC_AUTH_TOKEN for
 * Claude Code), so a key that is replaced never lingers in a file. A file it
 * changes is first copied beside itself as `<file>.eragon-backup`.
 *
 * `linked`: the bridge reads the Client Link `eragon-context-mcp link` saved
 * in the system's secret store (`--linked`), so the entry forwards no key at
 * all and the agent's model login, whatever it is, is never touched.
 */
import { execFile } from "node:child_process";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

export const AGENTS = ["claude-code", "codex", "pi", "opencode"] as const;
export type Agent = (typeof AGENTS)[number];

/** The binary whose presence on PATH says the agent is installed. */
const AGENT_BINARY: Record<Agent, string> = {
  "claude-code": "claude",
  codex: "codex",
  pi: "pi",
  opencode: "opencode",
};

const SERVER = "eragon";
const COMMAND = "eragon-context-mcp";
const KEY_VARIABLE = "ERAGON_API_KEY";
const BACKUP_SUFFIX = ".eragon-backup";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseObject(current: string | undefined, file: string): JsonObject {
  if (current === undefined || current.trim() === "") return {};
  const parsed: unknown = JSON.parse(current);
  if (!isObject(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed;
}

function child(parent: JsonObject, key: string): JsonObject {
  const value = parent[key];
  return isObject(value) ? value : {};
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The bridge's arguments: its Gateway, and with a saved link, `--linked`. */
const bridgeArgs = (gatewayUrl: string, linked: boolean): string[] => ["--url", gatewayUrl, ...(linked ? ["--linked"] : [])];

const TOML_HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/;

/**
 * Codex's config.toml with exactly one `[mcp_servers.eragon]` table.
 *
 * Codex starts MCP servers with a filtered environment and forwards only the
 * variables an entry names in `env_vars`, so the key is named there and never
 * written. An earlier eragon table and its subtables are removed first: a
 * second `[mcp_servers.eragon]` table makes the whole file unparseable. An
 * entry written as an inline table or dotted key is refused rather than
 * guessed at.
 */
export function codexConfig(current: string, gatewayUrl: string, linked = false): string {
  const kept: string[] = [];
  let table = "";
  let skipping = false;
  for (const line of current.split("\n")) {
    const header = TOML_HEADER.exec(line);
    if (header !== null) {
      table = header[1] ?? "";
      skipping = table === `mcp_servers.${SERVER}` || table.startsWith(`mcp_servers.${SERVER}.`);
      if (skipping) continue;
    } else if (
      /^\s*mcp_servers\.eragon\b/.test(line) ||
      (table === "mcp_servers" && /^\s*eragon\s*[.=]/.test(line))
    ) {
      throw new Error(
        `config.toml defines mcp_servers.${SERVER} inline; remove that entry, then run install again`,
      );
    }
    if (!skipping) kept.push(line);
  }
  const body = kept.join("\n").replace(/\s+$/, "");
  const entry = [
    `[mcp_servers.${SERVER}]`,
    `command = "${COMMAND}"`,
    `args = [${bridgeArgs(gatewayUrl, linked).map((arg) => JSON.stringify(arg)).join(", ")}]`,
    ...(linked ? [] : [`env_vars = ["${KEY_VARIABLE}"]`]),
  ].join("\n");
  return body === "" ? `${entry}\n` : `${body}\n\n${entry}\n`;
}

/**
 * Pi's mcp.json with the bridge declared directly. Pi's default exposure,
 * codemode, hides MCP tools until a script searches for them; on the PR
 * preview that cost a correction three attempts, and direct exposure took one.
 */
export function piMcpConfig(current: string | undefined, gatewayUrl: string, linked = false): string {
  const config = parseObject(current, "mcp.json");
  return json({
    ...config,
    mcpServers: {
      ...child(config, "mcpServers"),
      [SERVER]: {
        command: COMMAND,
        args: bridgeArgs(gatewayUrl, linked),
        ...(linked ? {} : { env: { [KEY_VARIABLE]: `\${${KEY_VARIABLE}}` } }),
        exposure: "direct",
      },
    },
  });
}

/** Pi's models.json with an Eragon provider that speaks Anthropic Messages through the Gateway. */
export function piModelsConfig(current: string | undefined, gatewayUrl: string, model: string): string {
  const config = parseObject(current, "models.json");
  const providers = child(config, "providers");
  const existing = child(providers, SERVER);
  const models = Array.isArray(existing.models) ? existing.models.filter(isObject) : [];
  return json({
    ...config,
    providers: {
      ...providers,
      [SERVER]: {
        ...existing,
        baseUrl: gatewayUrl,
        api: "anthropic-messages",
        apiKey: `$${KEY_VARIABLE}`,
        models: [...models.filter((entry) => entry.id !== model), { id: model }],
      },
    },
  });
}

/**
 * OpenCode's opencode.json with the bridge, and an `eragon` provider when a
 * model is named. Its own provider, not an override of `anthropic`, so the
 * person's direct Anthropic setup keeps working.
 */
export function opencodeConfig(current: string | undefined, gatewayUrl: string, model: string | undefined, linked = false): string {
  const config = parseObject(current, "opencode.json");
  const providers = child(config, "provider");
  const existing = child(providers, SERVER);
  return json({
    ...config,
    ...(model === undefined
      ? {}
      : {
          provider: {
            ...providers,
            [SERVER]: {
              ...existing,
              npm: "@ai-sdk/anthropic",
              name: "Eragon",
              options: { baseURL: `${gatewayUrl}/v1`, apiKey: `{env:${KEY_VARIABLE}}` },
              models: { ...child(existing, "models"), [model]: {} },
            },
          },
        }),
    mcp: {
      ...child(config, "mcp"),
      [SERVER]: {
        type: "local",
        command: [COMMAND, ...bridgeArgs(gatewayUrl, linked)],
        ...(linked ? {} : { environment: { [KEY_VARIABLE]: `{env:${KEY_VARIABLE}}` } }),
        enabled: true,
      },
    },
  });
}

export type InstallEnvironment = Record<string, string | undefined>;

export type InstallReport = {
  agent: Agent;
  /** Files written, or that a dry run would write. */
  files: string[];
  /** Commands run, or that a dry run would run. */
  commands: string[];
  /** What the person still has to do or know. */
  notes: string[];
};

/** Windows installs a CLI as `<name>.cmd` (npm) or `<name>.exe`, found through PATHEXT. */
function candidates(binary: string, env: InstallEnvironment): string[] {
  if (process.platform !== "win32") return [binary];
  return [binary, ...(env.PATHEXT ?? ".EXE;.CMD").split(";").filter(Boolean).map((ext) => `${binary}${ext.toLowerCase()}`)];
}

async function onPath(binary: string, env: InstallEnvironment): Promise<boolean> {
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const name of candidates(binary, env)) {
      try {
        await access(join(dir, name), constants.X_OK);
        return true;
      } catch {
        // Not here.
      }
    }
  }
  return false;
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Writes `next` to `file` through a temporary file and a rename, so an agent
 * starting meanwhile never reads half a config; the previous contents are
 * kept as `<file>.eragon-backup`.
 */
async function writeConfig(file: string, current: string | undefined, next: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  if (current !== undefined && current !== next) await writeFile(`${file}${BACKUP_SUFFIX}`, current);
  const staged = `${file}.eragon-tmp-${process.pid}`;
  await writeFile(staged, next);
  await rename(staged, file);
}

const run = promisify(execFile);

type Plan = { files: Array<{ file: string; next: (current: string | undefined) => string }>; commands: string[][]; notes: string[] };

function plan(agent: Agent, gatewayUrl: string, model: string | undefined, env: InstallEnvironment, linked: boolean): Plan {
  // Windows has no HOME; its agents keep their config under the profile directory.
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const missingKey = env[KEY_VARIABLE] === undefined && !linked
    ? [`Export ${KEY_VARIABLE}=<your personal Gateway key> in the shell you start it from.`]
    : [];
  switch (agent) {
    case "claude-code":
      if (linked) {
        // The bridge reads its own link; Claude Code's login stays its own.
        return {
          files: [],
          commands: [
            ["claude", "mcp", "remove", SERVER, "--scope", "user"],
            ["claude", "mcp", "add", "--scope", "user", SERVER, "--", COMMAND, ...bridgeArgs(gatewayUrl, true)],
          ],
          notes: [],
        };
      }
      return {
        files: [],
        // Claude Code passes its whole environment to the bridge, which reads
        // the URL and key the model calls already use.
        commands: [
          ["claude", "mcp", "remove", SERVER, "--scope", "user"],
          ["claude", "mcp", "add", "--scope", "user", SERVER, "--", COMMAND],
        ],
        notes: [
          ...(env.ANTHROPIC_BASE_URL === undefined || env.ANTHROPIC_AUTH_TOKEN === undefined
            ? ["Set ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN as the Gateway Connect page shows; the bridge uses them."]
            : []),
          ...(env[KEY_VARIABLE] !== undefined && env[KEY_VARIABLE] !== env.ANTHROPIC_AUTH_TOKEN
            ? [`Unset ${KEY_VARIABLE} for Claude Code: the bridge refuses to start beside a key other than the model's.`]
            : []),
        ],
      };
    case "codex": {
      const codexHome = env.CODEX_HOME ?? join(home, ".codex");
      return {
        files: [{ file: join(codexHome, "config.toml"), next: (current) => codexConfig(current ?? "", gatewayUrl, linked) }],
        commands: [],
        notes: missingKey,
      };
    }
    case "pi": {
      const dir = env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent");
      return {
        files: [
          { file: join(dir, "mcp.json"), next: (current) => piMcpConfig(current, gatewayUrl, linked) },
          ...(model === undefined
            ? []
            : [{ file: join(dir, "models.json"), next: (current: string | undefined) => piModelsConfig(current, gatewayUrl, model) }]),
        ],
        commands: [],
        notes: [...missingKey, ...(model === undefined ? [] : [`Start it with: pi --model ${SERVER}/${model}`])],
      };
    }
    case "opencode": {
      const dir = join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "opencode");
      return {
        files: [{ file: join(dir, "opencode.json"), next: (current) => opencodeConfig(current, gatewayUrl, model, linked) }],
        commands: [],
        notes: [...missingKey, ...(model === undefined ? [] : [`Start it with: opencode --model ${SERVER}/${model}`])],
      };
    }
  }
}

/**
 * Configures each requested agent, or with `"detect"` each one whose binary
 * is on PATH, in the order of AGENTS. A dry run reports what it would do and
 * changes nothing.
 */
export async function install(options: {
  agents: readonly Agent[] | "detect";
  gatewayUrl: string;
  model: string | undefined;
  env: InstallEnvironment;
  dryRun: boolean;
  /** Register the bridge to read the link `link` saved, forwarding no key. */
  linked?: boolean;
}): Promise<InstallReport[]> {
  const wanted: Agent[] = [];
  for (const agent of AGENTS) {
    const asked = options.agents === "detect" ? await onPath(AGENT_BINARY[agent], options.env) : options.agents.includes(agent);
    if (asked) wanted.push(agent);
  }
  const reports: InstallReport[] = [];
  for (const agent of wanted) {
    const steps = plan(agent, options.gatewayUrl, options.model, options.env, options.linked === true);
    if (!options.dryRun) {
      for (const { file, next } of steps.files) {
        const current = await readOptional(file);
        await writeConfig(file, current, next(current));
      }
      for (const [command, ...args] of steps.commands) {
        try {
          // A `.cmd` shim runs only through a shell on Windows.
          await run(command ?? "", args, { env: options.env, shell: process.platform === "win32" });
        } catch (error) {
          // `mcp remove` fails when nothing is registered yet; that is the
          // state it is there to reach.
          if (args[1] !== "remove") throw error;
        }
      }
    }
    reports.push({
      agent,
      files: steps.files.map(({ file }) => file),
      commands: steps.commands.map((command) => command.join(" ")),
      notes: steps.notes,
    });
  }
  return reports;
}
