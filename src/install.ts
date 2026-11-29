/**
 * `eragon-context-mcp install`: registers this bridge with each coding agent
 * found on PATH, in the form that agent was tested with, so a person runs one
 * command instead of following four agent-specific recipes.
 *
 * No configuration it writes holds the Gateway key. Every agent reads it from
 * its own environment at run time (ERAGON_API_KEY, or ANTHROPIC_AUTH_TOKEN for
 * Claude Code), so a key that is replaced never lingers in a file. A file it
 * changes is first copied beside itself as `<file>.eragon-backup`.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, chmod, lstat, mkdir, readFile, readlink, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RECALL_EVENT, RECALL_TIMEOUT_SECONDS } from "./recall-hook.js";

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
const RECALL_STATUS = "Recalling Eragon Memory (eragon-context-mcp)";
const BRIDGE_BIN = fileURLToPath(new URL("../bin/eragon-context-mcp.mjs", import.meta.url));

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseObject(current: string | undefined, file: string): JsonObject {
  if (current === undefined || current.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(current.replace(/^\uFEFF/, ""));
  } catch (error) {
    // V8 sometimes includes source text in its message. Report only numeric coordinates.
    const coordinates = error instanceof SyntaxError ? / \(line (\d+) column (\d+)\)$/.exec(error.message) : null;
    const location = coordinates ? ` (line ${coordinates[1]}, column ${coordinates[2]})` : "";
    throw new Error(`${file} is not valid JSON${location}. Fix or move it, then run this again.`);
  }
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

export type InstallEnvironment = Record<string, string | undefined>;

export type InstallReport = {
  agent: Agent;
  /** Files written, or that a dry run would write. */
  files: string[];
  /** Commands run, or that a dry run would run. */
  commands: string[];
  /** What the person still has to do or know. */
  notes: string[];
  /** Why this agent was skipped or left partly configured; the other agents are still configured. */
  error?: string;
};

/** Windows installs a CLI as `<name>.cmd` (npm) or `<name>.exe`, found through PATHEXT. */
function candidates(binary: string, env: InstallEnvironment): string[] {
  if (process.platform !== "win32") return [binary];
  return [binary, ...(env.PATHEXT ?? ".EXE;.CMD").split(";").filter(Boolean).map((ext) => `${binary}${ext.toLowerCase()}`)];
}

/** The first executable named `binary` on PATH, as written there. */
async function findOnPath(binary: string, env: InstallEnvironment): Promise<string | undefined> {
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const name of candidates(binary, env)) {
      try {
        await access(join(dir, name), constants.X_OK);
        return join(dir, name);
      } catch {
        // Not here.
      }
    }
  }
  return undefined;
}

async function onPath(binary: string, env: InstallEnvironment): Promise<boolean> {
  return (await findOnPath(binary, env)) !== undefined;
}

/**
 * Whether `eragon-context-mcp` on PATH is this very binary, as after `npm
 * install -g`. Then the hook calls it by name, like the MCP registration, and
 * keeps working when the package moves with a Node upgrade. Another copy on
 * PATH may be an older version without `recall-hook`, so it is not used.
 */
async function bridgeOnPath(env: InstallEnvironment): Promise<boolean> {
  const found = await findOnPath(COMMAND, env);
  if (found === undefined) return false;
  try {
    return (await realpath(found)) === (await realpath(BRIDGE_BIN));
  } catch {
    return false;
  }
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
 * The file a path finally names. A settings file kept in a dotfiles repository
 * is often a symlink; writing through to its target keeps the link.
 */
async function linkTarget(file: string): Promise<string> {
  let current = file;
  for (let hops = 0; hops < 40; hops += 1) {
    try {
      if (!(await lstat(current)).isSymbolicLink()) return current;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return current;
      throw error;
    }
    current = resolve(await realpath(dirname(current)), await readlink(current));
  }
  throw new Error(`${file} is a symlink loop`);
}

async function writeAtomically(file: string, contents: string, mode: number, beforeRename?: () => Promise<void>): Promise<void> {
  const staged = `${file}.eragon-tmp-${randomUUID()}`;
  try {
    await writeFile(staged, contents, { mode: 0o600, flag: "wx" });
    await chmod(staged, mode);
    if (beforeRename !== undefined) await beforeRename();
    await rename(staged, file);
  } finally {
    await unlink(staged).catch(() => { /* A successful rename moved the file. */ });
  }
}

/** Keep a private backup and replace the whole configuration atomically. */
async function writeConfig(file: string, current: string | undefined, next: string, backup = true, beforeRename?: (target: string) => Promise<void>): Promise<void> {
  if (current === next) return;
  const target = await linkTarget(file);
  await mkdir(dirname(target), { recursive: true });
  const mode = current === undefined ? 0o600 : (await stat(target)).mode & 0o777;
  if (backup && current !== undefined) await writeAtomically(`${file}${BACKUP_SUFFIX}`, current, 0o600);
  await writeAtomically(target, next, mode, beforeRename === undefined ? undefined : () => beforeRename(target));
}

function hookFile(agent: Agent, env: InstallEnvironment): string | undefined {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (agent === "claude-code") return join(env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "settings.json");
  if (agent === "codex") return join(env.CODEX_HOME || join(home, ".codex"), "hooks.json");
  return undefined;
}

function shellArgument(value: string): string {
  return /^[\w/.:=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * One double-quoted argument that cmd, PowerShell and Git Bash all read the
 * same way. Codex runs `commandWindows` in the session's shell, which is any
 * of the three. Each expands something inside double quotes (`%`, `$`, a
 * backtick), so a value containing one cannot be passed safely.
 */
export function windowsArgument(value: string): string {
  if (/^[\w/.:=-]+$/.test(value)) return value;
  if (/["%$`\r\n]/.test(value)) {
    throw new Error(`cannot quote ${JSON.stringify(value)} for every Windows shell; install to a path without ", %, $ or a backtick`);
  }
  return `"${value}"`;
}

export type RecallHandlerOptions = {
  platform: NodeJS.Platform;
  /** `eragon-context-mcp` on PATH is this binary. */
  byName: boolean;
  /** The bridge entry point, `bin/eragon-context-mcp.mjs`. */
  bin?: string;
};

/**
 * The hook entry for one client.
 *
 * On macOS and Linux both clients run `command` with a shell. It names the
 * bridge as `eragon-context-mcp` when that is this binary on PATH, otherwise by
 * its absolute path; the entry point runs through `#!/usr/bin/env node`.
 *
 * Windows cannot execute the `.mjs` entry point, and the npm `.cmd` shim needs
 * a shell. Claude Code gets its exec form, `node` with arguments and no shell
 * at all. Codex gets `commandWindows`, run by the session's shell (cmd by
 * default, or PowerShell or Git Bash): `node "<entry point>" …` with forward
 * slashes reads the same in all three.
 */
export function recallHandler(agent: Agent, gatewayUrl: string, options: RecallHandlerOptions): JsonObject {
  const bin = options.bin ?? BRIDGE_BIN;
  // Claude Code already uses its environment for the MCP URL. Codex's --url
  // matches the URL in its existing MCP registration.
  const args = agent === "codex" ? ["recall-hook", "--url", gatewayUrl] : ["recall-hook"];
  const command = [options.byName ? COMMAND : bin, ...args].map(shellArgument).join(" ");
  const windowsBin = bin.replaceAll("\\", "/");
  const windows = options.platform !== "win32" ? {} : agent === "claude-code"
    ? { command: "node", args: [windowsBin, ...args] }
    : { commandWindows: ["node", windowsBin, ...args].map(windowsArgument).join(" ") };
  return {
    type: "command",
    command,
    timeout: RECALL_TIMEOUT_SECONDS,
    statusMessage: RECALL_STATUS,
    ...(agent === "codex" ? { additionalContextLimit: 0 } : {}),
    ...windows,
  };
}

function promptHookGroups(config: JsonObject, file: string): unknown[] {
  if (config.hooks !== undefined && !isObject(config.hooks)) throw new Error(`${file}: hooks must be an object`);
  const groups = child(config, "hooks")[RECALL_EVENT];
  if (groups === undefined) return [];
  if (!Array.isArray(groups)) throw new Error(`${file}: hooks.${RECALL_EVENT} must be an array`);
  return groups;
}

function isManagedRecall(handler: unknown): handler is JsonObject {
  return isObject(handler) && handler.type === "command" && handler.statusMessage === RECALL_STATUS;
}

function separateRecallHooks(groups: unknown[], replacement?: JsonObject, preserveIndexes = false): { userGroups: unknown[]; managed: JsonObject[] } {
  const userGroups: unknown[] = [];
  const managed: JsonObject[] = [];
  for (const [index, group] of groups.entries()) {
    if (!isObject(group) || !Array.isArray(group.hooks)) {
      userGroups.push(group);
      continue;
    }
    let changed = false;
    const handlers: unknown[] = [];
    for (const handler of group.hooks) {
      if (!isManagedRecall(handler)) {
        handlers.push(handler);
        continue;
      }
      if (replacement !== undefined && managed.length === 0) handlers.push(replacement);
      managed.push(handler);
      changed = true;
    }
    if (!changed) userGroups.push(group);
    else if (handlers.length > 0) userGroups.push({ ...group, hooks: handlers });
    else if (preserveIndexes && index < groups.length - 1) userGroups.push({ hooks: [] });
  }
  return { userGroups, managed };
}

function withRecallHook(config: JsonObject, groups: unknown[], handler?: JsonObject, reuseSlot = false): string {
  const next = [...groups];
  if (handler !== undefined) {
    // Codex enumerates groups before handlers, so an empty group reserves its index.
    const slot = reuseSlot ? next.findIndex((group) => isObject(group) &&
      Object.keys(group).length === 1 && Array.isArray(group.hooks) && group.hooks.length === 0) : -1;
    next[slot < 0 ? next.length : slot] = { hooks: [handler] };
  }
  const hooks = child(config, "hooks");
  return json({ ...config, hooks: { ...hooks, [RECALL_EVENT]: next } });
}

async function prepareRecallInstall(file: string, handler: JsonObject, codex: boolean): Promise<() => Promise<void>> {
  const current = await readOptional(file);
  const config = parseObject(current, file);
  const { userGroups, managed } = separateRecallHooks(promptHookGroups(config, file), handler);
  const next = withRecallHook(config, userGroups, managed.length === 0 ? handler : undefined, codex);
  // Reinstall can update the command while retaining the original backup.
  return async () => {
    if (await readOptional(file) !== current) {
      throw new Error(`${file} changed during install; rerun install to add the recall hook`);
    }
    await writeConfig(file, current, next, managed.length === 0);
  };
}

/**
 * Removes the managed recall hook from each client's hook file. A file that
 * cannot be read or parsed is reported in `errors` and left alone; the other
 * clients are still handled.
 */
export async function uninstallRecallHooks(
  agents: readonly Agent[],
  env: InstallEnvironment,
  dryRun: boolean,
): Promise<{ files: string[]; errors: string[] }> {
  const files: string[] = [];
  const errors: string[] = [];
  for (const agent of new Set(agents)) {
    const file = hookFile(agent, env);
    if (file === undefined) continue;
    try {
      if (await uninstallRecallHook(file, dryRun, agent === "codex")) files.push(file);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { files, errors };
}

/** Whether `file` had a managed recall hook to remove. */
async function uninstallRecallHook(file: string, dryRun: boolean, codex: boolean): Promise<boolean> {
  const current = await readOptional(file);
  const config = parseObject(current, file);
  const groups = promptHookGroups(config, file);
  if (codex && groups.some((group) => {
    if (!isObject(group) || !Array.isArray(group.hooks)) return false;
    const firstManaged = group.hooks.findIndex(isManagedRecall);
    return firstManaged >= 0 && group.hooks.slice(firstManaged).some((handler) => !isManagedRecall(handler));
  })) {
    throw new Error(`${file}: the Eragon recall hook stays because removing it would require you to re-trust your own Codex hook`);
  }
  const { userGroups, managed } = separateRecallHooks(groups, undefined, codex);
  if (current === undefined || managed.length === 0) return false;
  if (dryRun) return true;

  // Check after backup lookup and staging, as close to the mutation as possible.
  const checkUnchanged = async (target: string) => {
    if (await linkTarget(file) !== target || await readOptional(target) !== current) {
      throw new Error(`${file} changed during uninstall; rerun uninstall to remove the recall hook`);
    }
  };
  const [handler] = managed;
  if (handler !== undefined && managed.length === 1) {
    const backupFile = `${file}${BACKUP_SUFFIX}`;
    const backup = await readOptional(backupFile);
    let unchanged = false;
    try {
      const original = parseObject(backup, backupFile);
      unchanged = current === withRecallHook(original, promptHookGroups(original, backupFile), handler, codex);
    } catch {
      // An invalid backup cannot restore the file. Remove the managed hook below.
    }
    if (unchanged) {
      // A symlinked file keeps its link: only the file it points to changes.
      if (backup === undefined) {
        const target = await linkTarget(file);
        await checkUnchanged(target);
        await unlink(target);
      } else await writeConfig(file, current, backup, false, checkUnchanged);
      return true;
    }
  }
  const hooks = child(config, "hooks");
  if (userGroups.length === 0) delete hooks[RECALL_EVENT];
  else hooks[RECALL_EVENT] = userGroups;
  if (Object.keys(hooks).length === 0) delete config.hooks;
  await writeConfig(file, current, json(config), false, checkUnchanged);
  return true;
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
      const codexHome = env.CODEX_HOME || join(home, ".codex");
      return {
        files: [{ file: join(codexHome, "config.toml"), next: (current) => codexConfig(current ?? "", gatewayUrl) }],
        commands: [],
        notes: [...missingKey, "Review and trust the Eragon recall hook with /hooks in Codex."],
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
    const asked = options.agents === "detect" ? await onPath(AGENT_BINARY[agent], options.env) : options.agents.includes(agent);
    if (asked) wanted.push(agent);
  }
  const reports: InstallReport[] = [];
  const handlerOptions = { platform: process.platform, byName: await bridgeOnPath(options.env) };
  for (const agent of wanted) {
    const steps = plan(agent, options.gatewayUrl, options.model, options.env);
    const recallFile = hookFile(agent, options.env);
    const report: InstallReport = {
      agent,
      files: [...steps.files.map(({ file }) => file), ...(recallFile === undefined ? [] : [recallFile])],
      commands: steps.commands.map((command) => command.join(" ")),
      notes: steps.notes,
    };
    reports.push(report);
    if (options.dryRun) continue;
    // One agent's unreadable file must not stop the others being configured.
    // Every file this agent needs is read and parsed before anything is
    // written, so a malformed one leaves this agent untouched.
    try {
      const writeHook = recallFile === undefined ? undefined
        : await prepareRecallInstall(recallFile, recallHandler(agent, options.gatewayUrl, handlerOptions), agent === "codex");
      const writes = await Promise.all(steps.files.map(async ({ file, next }) => {
        const current = await readOptional(file);
        return { file, current, next: next(current) };
      }));
      for (const { file, current, next } of writes) await writeConfig(file, current, next);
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
      await writeHook?.();
    } catch (error) {
      report.error = error instanceof Error ? error.message : String(error);
    }
  }
  return reports;
}
