/**
 * `eragon-context-mcp install`: registers this bridge with each coding agent
 * found on PATH or by its settings folder, in the form that agent reads, so a
 * person runs one command instead of following a recipe per agent.
 *
 * No configuration it writes holds the Gateway key. Every agent reads it from
 * its own environment at run time (ERAGON_API_KEY, or ANTHROPIC_AUTH_TOKEN for
 * Claude Code), so a key that is replaced never lingers in a file. A file it
 * changes is first copied beside itself as `<file>.eragon-backup`.
 */
import { execFile } from "node:child_process";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

export const AGENTS = [
  "claude-code", "codex", "pi", "opencode",
  "gemini-cli", "copilot", "cursor", "cline", "roo-code", "kilo-code", "kimi-code", "continue",
] as const;
export type Agent = (typeof AGENTS)[number];

/** The binary whose presence on PATH says the agent is installed; an editor extension has none. */
const AGENT_BINARY: Partial<Record<Agent, string>> = {
  "claude-code": "claude",
  codex: "codex",
  pi: "pi",
  opencode: "opencode",
  "gemini-cli": "gemini",
  copilot: "copilot",
  cursor: "cursor-agent",
  cline: "cline",
  "kilo-code": "kilo",
  "kimi-code": "kimi",
  continue: "cn",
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
export function codexConfig(current: string, gatewayUrl: string): string {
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
    `args = ["--url", ${JSON.stringify(gatewayUrl)}]`,
    `env_vars = ["${KEY_VARIABLE}"]`,
  ].join("\n");
  return body === "" ? `${entry}\n` : `${body}\n\n${entry}\n`;
}

/**
 * Pi's mcp.json with the bridge declared directly. Pi's default exposure,
 * codemode, hides MCP tools until a script searches for them; on the PR
 * preview that cost a correction three attempts, and direct exposure took one.
 */
export function piMcpConfig(current: string | undefined, gatewayUrl: string): string {
  const config = parseObject(current, "mcp.json");
  return json({
    ...config,
    mcpServers: {
      ...child(config, "mcpServers"),
      [SERVER]: {
        command: COMMAND,
        args: ["--url", gatewayUrl],
        env: { [KEY_VARIABLE]: `\${${KEY_VARIABLE}}` },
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
export function opencodeConfig(current: string | undefined, gatewayUrl: string, model: string | undefined): string {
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
        command: [COMMAND, "--url", gatewayUrl],
        environment: { [KEY_VARIABLE]: `{env:${KEY_VARIABLE}}` },
        enabled: true,
      },
    },
  });
}

/**
 * A harness's MCP file with the bridge under `servers`, keeping every other
 * server and setting. A `servers` value that is not an object is refused
 * rather than replaced: it is the person's, in a shape this does not know.
 */
export function mcpFileConfig(current: string | undefined, file: string, servers: string, entry: JsonObject): string {
  let config: JsonObject;
  try {
    config = parseObject(current, file);
  } catch {
    // Several of these agents also accept comments in their file; writing it
    // back as plain JSON would drop them. The parser's own message can quote
    // the file, so it is not repeated.
    throw new Error(`${file} is not plain JSON (comments are not kept); add the "${SERVER}" entry by hand or remove the comments, then run install again`);
  }
  if (config[servers] !== undefined && !isObject(config[servers])) {
    throw new Error(`${file}: "${servers}" is not an object; fix or move it, then run install again`);
  }
  return json({ ...config, [servers]: { ...child(config, servers), [SERVER]: entry } });
}

export type InstallEnvironment = Record<string, string | undefined>;

/** The agents whose MCP servers sit in one JSON file, each written by mcpFileConfig. */
type McpFileAgent = Exclude<Agent, "claude-code" | "codex" | "pi" | "opencode">;

type McpFile = {
  /** The file, from the person's home folder and environment. */
  file: (home: string, env: InstallEnvironment) => string;
  /** The key whose object maps server names to entries. */
  servers: string;
  /** The bridge's entry, in this agent's shape. */
  entry: (gatewayUrl: string) => JsonObject;
  /** The folder whose presence says the agent is installed, beside or instead of its binary on PATH. */
  folder: (home: string, env: InstallEnvironment) => string;
  /** What the person still has to do or know, beyond exporting the key. */
  notes: string[];
};

const bridgeArguments = (gatewayUrl: string): string[] => ["--url", gatewayUrl];

/** An environment variable that is set to something other than blanks. */
function setting(env: InstallEnvironment, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

const homeOf = (env: InstallEnvironment): string => env.HOME ?? env.USERPROFILE ?? homedir();

/** VS Code's user folder, where an extension's global storage lives. */
export function vscodeUserDir(home: string, env: InstallEnvironment, platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", "Code", "User");
  if (platform === "win32") return join(setting(env, "APPDATA") ?? join(home, "AppData", "Roaming"), "Code", "User");
  return join(setting(env, "XDG_CONFIG_HOME") ?? join(home, ".config"), "Code", "User");
}

/** The entry's `env` that has the agent fill in the key from its own environment, in its syntax. */
const keyFrom = (placeholder: string): JsonObject => ({ [KEY_VARIABLE]: placeholder });

const clineDir = (home: string, env: InstallEnvironment): string => setting(env, "CLINE_DIR") ?? join(home, ".cline");
const kiloDir = (home: string, env: InstallEnvironment): string => join(setting(env, "XDG_CONFIG_HOME") ?? join(home, ".config"), "kilo");
const ROO_STORAGE = ["globalStorage", "rooveterinaryinc.roo-cline"];

/**
 * Kilo reads the first of these in its folder and no other
 * (packages/opencode/src/config/config.ts in Kilo-Org/kilocode), so the entry
 * goes in that one, or a new kilo.json.
 */
const KILO_FILES = ["kilo.jsonc", "kilo.json", "opencode.jsonc", "opencode.json", "config.json"];

/**
 * Each agent's MCP file, from that agent's own source or documentation, at the
 * release the coverage matrix names. The key is never written: each entry
 * either names ERAGON_API_KEY for the agent to fill in from its own
 * environment, in that agent's syntax, or, where the agent passes its whole
 * environment to the bridge and has no such syntax, says nothing about it.
 */
const MCP_FILES: Record<McpFileAgent, McpFile> = {
  // Gemini CLI drops every variable whose name holds KEY or TOKEN before it
  // starts a server, and resolves `${NAME}` in settings.json against its own
  // full environment as it loads the file (gemini-cli v0.71.1).
  "gemini-cli": {
    file: (home) => join(home, ".gemini", "settings.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({ command: COMMAND, args: bridgeArguments(gatewayUrl), env: keyFrom(`\${${KEY_VARIABLE}}`) }),
    folder: (home) => join(home, ".gemini"),
    notes: [
      "Gemini CLI starts a local MCP server only in a trusted folder (gemini trust).",
      "Gemini CLI sends its model calls to Google, not to Eragon: Memory and Skills work in it, Flux Sessions do not show it.",
    ],
  },
  // Copilot CLI passes a server only PATH and a few platform variables, and
  // expands `${NAME}` in `env`; `tools` is required. VS Code's Copilot agent
  // reads the same file.
  copilot: {
    file: (home, env) => join(setting(env, "COPILOT_HOME") ?? join(home, ".copilot"), "mcp-config.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({
      type: "local", command: COMMAND, args: bridgeArguments(gatewayUrl), env: keyFrom(`\${${KEY_VARIABLE}}`), tools: ["*"],
    }),
    folder: (home, env) => setting(env, "COPILOT_HOME") ?? join(home, ".copilot"),
    notes: ["GitHub Copilot in VS Code reads this file too."],
  },
  // One file for the Cursor editor and its CLI; `${env:NAME}` in `env`.
  cursor: {
    file: (home) => join(home, ".cursor", "mcp.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({ command: COMMAND, args: bridgeArguments(gatewayUrl), env: keyFrom(`\${env:${KEY_VARIABLE}}`) }),
    folder: (home) => join(home, ".cursor"),
    notes: [
      "Restart Cursor after exporting the key, so Cursor's own environment has it.",
      "Cursor sends model calls from its own servers: Memory and Skills work in it, Flux Sessions do not show it.",
    ],
  },
  // Since Cline 4.0 one file serves the VS Code extension and the CLI
  // (sdk/packages/shared/src/storage/paths.ts). The extension starts a server
  // with a bare environment and expands `${env:NAME}`.
  cline: {
    file: (home, env) => setting(env, "CLINE_MCP_SETTINGS_PATH") ??
      join(setting(env, "CLINE_DATA_DIR") ?? join(clineDir(home, env), "data"), "settings", "cline_mcp_settings.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({ command: COMMAND, args: bridgeArguments(gatewayUrl), env: keyFrom(`\${env:${KEY_VARIABLE}}`) }),
    folder: clineDir,
    notes: [
      "This works in the Cline extension. The Cline CLI does not expand ${env:...}, so there the bridge gets no key yet.",
    ],
  },
  // Roo Code (no longer maintained) keeps its servers in VS Code's global
  // storage, starts them with a bare environment, and expands `${env:NAME}`.
  "roo-code": {
    file: (home, env) => join(vscodeUserDir(home, env), ...ROO_STORAGE, "settings", "mcp_settings.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({ command: COMMAND, args: bridgeArguments(gatewayUrl), env: keyFrom(`\${env:${KEY_VARIABLE}}`) }),
    folder: (home, env) => join(vscodeUserDir(home, env), ...ROO_STORAGE),
    notes: ["Roo Code in VS Code only; a Roo Code custom storage path is not followed."],
  },
  // Kilo is built on OpenCode: the same `mcp` shape, and a server inherits
  // Kilo's environment, so the entry names no key.
  "kilo-code": {
    file: (home, env) => {
      const dir = kiloDir(home, env);
      return join(dir, KILO_FILES.find((name) => existsSync(join(dir, name))) ?? "kilo.json");
    },
    servers: "mcp",
    entry: (gatewayUrl) => ({ type: "local", command: [COMMAND, ...bridgeArguments(gatewayUrl)], enabled: true }),
    folder: kiloDir,
    notes: [],
  },
  // A server inherits Kimi Code's whole environment, and the file has no
  // placeholder syntax, so the entry names no key.
  "kimi-code": {
    file: (home, env) => join(setting(env, "KIMI_CODE_HOME") ?? join(home, ".kimi-code"), "mcp.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({ command: COMMAND, args: bridgeArguments(gatewayUrl) }),
    folder: (home, env) => setting(env, "KIMI_CODE_HOME") ?? join(home, ".kimi-code"),
    notes: [],
  },
  // Continue reads every JSON file in ~/.continue/mcpServers in Claude's
  // `mcpServers` shape, so the bridge gets a file of its own; `${NAME}` is
  // read from Continue's .env files and then its environment.
  continue: {
    file: (home, env) => join(setting(env, "CONTINUE_GLOBAL_DIR") ?? join(home, ".continue"), "mcpServers", "eragon.json"),
    servers: "mcpServers",
    entry: (gatewayUrl) => ({ command: COMMAND, args: bridgeArguments(gatewayUrl), env: keyFrom(`\${${KEY_VARIABLE}}`) }),
    folder: (home, env) => setting(env, "CONTINUE_GLOBAL_DIR") ?? join(home, ".continue"),
    notes: ["Continue uses MCP tools in agent mode only."],
  },
};

const isMcpFileAgent = (agent: Agent): agent is McpFileAgent => Object.hasOwn(MCP_FILES, agent);

/** An agent whose binary is on PATH, or, for an editor or extension, whose settings folder exists. */
async function detected(agent: Agent, env: InstallEnvironment): Promise<boolean> {
  const binary = AGENT_BINARY[agent];
  if (binary !== undefined && (await onPath(binary, env))) return true;
  return isMcpFileAgent(agent) && existsSync(MCP_FILES[agent].folder(homeOf(env), env));
}

function mcpFilePlan(agent: McpFileAgent, gatewayUrl: string, env: InstallEnvironment, notes: string[]): Plan {
  const spec = MCP_FILES[agent];
  const file = spec.file(homeOf(env), env);
  return {
    files: [{ file, next: (current) => mcpFileConfig(current, file, spec.servers, spec.entry(gatewayUrl)) }],
    commands: [],
    notes: [...notes, ...spec.notes],
  };
}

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

function plan(agent: Agent, gatewayUrl: string, model: string | undefined, env: InstallEnvironment): Plan {
  // Windows has no HOME; its agents keep their config under the profile directory.
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const missingKey = env[KEY_VARIABLE] === undefined
    ? [`Export ${KEY_VARIABLE}=<your personal Gateway key> in the shell you start it from.`]
    : [];
  switch (agent) {
    case "claude-code":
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
        files: [{ file: join(codexHome, "config.toml"), next: (current) => codexConfig(current ?? "", gatewayUrl) }],
        commands: [],
        notes: missingKey,
      };
    }
    case "pi": {
      const dir = env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent");
      return {
        files: [
          { file: join(dir, "mcp.json"), next: (current) => piMcpConfig(current, gatewayUrl) },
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
        files: [{ file: join(dir, "opencode.json"), next: (current) => opencodeConfig(current, gatewayUrl, model) }],
        commands: [],
        notes: [...missingKey, ...(model === undefined ? [] : [`Start it with: opencode --model ${SERVER}/${model}`])],
      };
    }
    default:
      return mcpFilePlan(agent, gatewayUrl, env, missingKey);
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
}): Promise<InstallReport[]> {
  const wanted: Agent[] = [];
  for (const agent of AGENTS) {
    const asked = options.agents === "detect" ? await detected(agent, options.env) : options.agents.includes(agent);
    if (asked) wanted.push(agent);
  }
  const reports: InstallReport[] = [];
  for (const agent of wanted) {
    const steps = plan(agent, options.gatewayUrl, options.model, options.env);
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
