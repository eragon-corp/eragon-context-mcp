import { hostname } from "node:os";
import { AGENTS, install, type Agent } from "./install.js";
import { LinkRefused, linkThroughDevice, openInBrowser } from "./link.js";
import { eragonOrigin, readLink, removeLink, saveLink } from "./link-store.js";
import { runMemoryMcp } from "./server.js";

const USAGE = `eragon-context-mcp — Eragon Memory for coding agents

Usage:
  eragon-context-mcp link --url https://<your-eragon> [--agent NAME]... [--no-install] [--no-browser]
  eragon-context-mcp unlink --url https://<your-eragon>
  eragon-context-mcp [--url https://<your-eragon>/gw] [--linked]
  eragon-context-mcp install [--agent claude-code|codex|pi|opencode]... [--url URL] [--model ID] [--linked] [--dry-run]

link connects this machine's coding agents to your Eragon Memory and
connections, whatever model login each agent uses: you approve in the browser,
the link is saved in the system keychain, and the bridge is registered with
each coding agent on PATH (or each --agent named). Nothing about the agents'
model login changes. unlink removes the saved link from this machine; remove
it in Eragon under Connections > Coding agents to revoke it.

install registers this bridge with each coding agent on PATH (or each --agent
named), and for pi and opencode adds an Eragon model provider when --model is
given. It never writes the Gateway key: each agent reads it from its environment.

Environment:
  ERAGON_GATEWAY_URL or ANTHROPIC_BASE_URL
  ERAGON_CLIENT_LINK  a Client Link made in Eragon: the bridge's own key, used
                      whatever model key the agent runs with
  ERAGON_API_KEY     or ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN, without one

The server exposes three stdio MCP tools: memory_search, memory_save and
memory_share. When the gateway serves this key the user's Eragon connections,
it also exposes connector_apps, connector_discover, connector_run (reads only)
and connector_request_auth. With Skills read access, it also exposes
skill_list and skill_get; proposing changes with skill_propose and
skill_revise also requires Memory write-back.`;

type ConfigEnvironment = Partial<
  Record<
    | "ERAGON_GATEWAY_URL"
    | "ANTHROPIC_BASE_URL"
    | "ERAGON_API_KEY"
    | "ERAGON_CLIENT_LINK"
    | "ANTHROPIC_API_KEY"
    | "ANTHROPIC_AUTH_TOKEN",
    string
  >
>;

export type ResolvedConfig =
  | { ok: true; gatewayUrl: string; token: string }
  | { ok: false; error: string };

function explicitUrl(argv: string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--url") return argv[index + 1];
    if (argument?.startsWith("--url=")) return argument.slice("--url=".length);
  }
  return undefined;
}

export function resolveConfig(
  argv: string[],
  environment: ConfigEnvironment = process.env,
): ResolvedConfig {
  const gatewayUrl =
    explicitUrl(argv) ?? environment.ERAGON_GATEWAY_URL ?? environment.ANTHROPIC_BASE_URL;
  // A Client Link is the bridge's own key (ERA-5056): Context only, refused on
  // every model route, so it is never the model key and is not compared with
  // one. It reaches Memory and the user's Eragon connections whatever the
  // agent's model login is (Claude.ai, an API key, or Eragon Flux).
  const link = environment.ERAGON_CLIENT_LINK?.trim();
  // Claude Code sends ANTHROPIC_API_KEY when both are set.
  const modelKey = environment.ANTHROPIC_API_KEY ?? environment.ANTHROPIC_AUTH_TOKEN;
  // A Memory key that differs from the key model calls go out under files the
  // agent's saves under another person or workspace, with nothing to show it:
  // a stale ERAGON_API_KEY left in a shell profile after the model key was
  // replaced did exactly that. Only a gateway base URL makes the two comparable.
  if (
    (link === undefined || link === "") &&
    environment.ANTHROPIC_BASE_URL !== undefined &&
    environment.ERAGON_API_KEY !== undefined &&
    modelKey !== undefined &&
    environment.ERAGON_API_KEY !== modelKey
  ) {
    return {
      ok: false,
      error:
        "ERAGON_API_KEY is not the key your model calls use, so Memory would be saved under a different key. Unset ERAGON_API_KEY, or set it to the same Gateway key.",
    };
  }
  const token = link !== undefined && link !== "" ? link : environment.ERAGON_API_KEY ?? modelKey;
  if (gatewayUrl === undefined || gatewayUrl.trim() === "") {
    return {
      ok: false,
      error: "Pass --url https://<your-eragon>/gw or set ERAGON_GATEWAY_URL.",
    };
  }
  if (token === undefined || token.trim() === "") {
    return {
      ok: false,
      error: "Set ERAGON_API_KEY, ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN to a personal Gateway key.",
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(gatewayUrl);
  } catch {
    return { ok: false, error: "The Eragon Gateway URL is invalid." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "The Eragon Gateway URL must use HTTPS or HTTP." };
  }
  return { ok: true, gatewayUrl: gatewayUrl.replace(/\/+$/, ""), token };
}

/** The Gateway a link's Eragon serves the bridge on. */
const gatewayOf = (origin: string): string => `${origin}/gw`;

function values(argv: string[], flag: string): string[] {
  const found: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === flag && argv[index + 1] !== undefined) found.push(argv[index + 1] ?? "");
    else if (argument?.startsWith(`${flag}=`)) found.push(argument.slice(flag.length + 1));
  }
  return found;
}

const isAgent = (value: string): value is Agent => (AGENTS as readonly string[]).includes(value);

async function runInstall(argv: string[], environment: NodeJS.ProcessEnv): Promise<number> {
  const named = values(argv, "--agent");
  const unknown = named.filter((agent) => !isAgent(agent));
  if (unknown.length > 0) {
    console.error(`Unknown agent ${unknown.join(", ")}. Use one of: ${AGENTS.join(", ")}.`);
    return 1;
  }
  const gatewayUrl = (explicitUrl(argv) ?? environment.ERAGON_GATEWAY_URL ?? environment.ANTHROPIC_BASE_URL)?.replace(/\/+$/, "");
  if (gatewayUrl === undefined || gatewayUrl === "") {
    console.error("Pass --url https://<your-eragon>/gw.");
    return 1;
  }
  const dryRun = argv.includes("--dry-run");
  const reports = await install({
    agents: named.length === 0 ? "detect" : named.filter(isAgent),
    gatewayUrl,
    model: values(argv, "--model")[0],
    env: environment,
    dryRun,
    linked: argv.includes("--linked"),
  });
  if (reports.length === 0) {
    console.log(`No coding agent found on PATH (looked for ${AGENTS.join(", ")}). Name one with --agent.`);
    return 1;
  }
  for (const report of reports) {
    console.log(`${report.agent}: ${dryRun ? "would configure" : "configured"}`);
    for (const file of report.files) console.log(`  wrote ${file}`);
    for (const command of report.commands) console.log(`  ran ${command}`);
    for (const note of report.notes) console.log(`  next: ${note}`);
  }
  console.log("Start a new agent session to load the Eragon Memory tools.");
  return 0;
}

function originArgument(argv: string[], environment: NodeJS.ProcessEnv): string | undefined {
  const url = explicitUrl(argv) ?? environment.ERAGON_URL ?? environment.ERAGON_GATEWAY_URL;
  if (url === undefined || url.trim() === "") return undefined;
  return eragonOrigin(url);
}

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** What a link reaches, for the person: its Memory and its apps. */
export function describeLink(link: { memory: { read: boolean; write: boolean }; apps: string[] }): string {
  const parts = [
    ...(link.memory.read || link.memory.write ? [link.memory.write ? "your Memory" : "your Memory (read only)"] : []),
    ...(link.apps.includes("*") ? ["every app you connected"] : link.apps),
  ];
  return parts.length === 0 ? "nothing" : LIST.format(parts);
}

async function runLink(argv: string[], environment: NodeJS.ProcessEnv): Promise<number> {
  let origin: string | undefined;
  try {
    origin = originArgument(argv, environment);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (origin === undefined) {
    console.error("Pass --url https://<your-eragon>.");
    return 1;
  }
  const named = values(argv, "--agent");
  const unknown = named.filter((agent) => !isAgent(agent));
  if (unknown.length > 0) {
    console.error(`Unknown agent ${unknown.join(", ")}. Use one of: ${AGENTS.join(", ")}.`);
    return 1;
  }
  let minted;
  try {
    minted = await linkThroughDevice({
      origin,
      label: `Coding agents on ${hostname()}`,
      show: (message) => console.log(message),
      ...(argv.includes("--no-browser") ? {} : { openBrowser: openInBrowser }),
    });
  } catch (error) {
    console.error(error instanceof LinkRefused ? error.message : `Could not reach ${origin}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const saved = await saveLink(origin, minted.token, environment);
  if (saved.warning !== undefined) console.error(saved.warning);
  console.log(`Linked. Coding agents on this machine can use ${describeLink(minted)} until ${new Date(minted.expiresAt).toLocaleDateString()}.`);
  if (argv.includes("--no-install")) {
    console.log(`Register the bridge with: eragon-context-mcp install --url ${gatewayOf(origin)} --linked`);
    return 0;
  }
  return runInstall(["--url", gatewayOf(origin), "--linked", ...named.flatMap((agent) => ["--agent", agent])], environment);
}

async function runUnlink(argv: string[], environment: NodeJS.ProcessEnv): Promise<number> {
  let origin: string | undefined;
  try {
    origin = originArgument(argv, environment);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (origin === undefined) {
    console.error("Pass --url https://<your-eragon>.");
    return 1;
  }
  const removed = await removeLink(origin, environment);
  console.log(removed
    ? `Removed the link from this machine. To revoke it, remove it in ${origin}/connectors?tab=coding-agents.`
    : "No link for that Eragon is saved on this machine.");
  return 0;
}

/**
 * `--linked`: the bridge speaks with the Client Link `link` saved for its
 * Eragon, read from the system's secret store at start. No key is taken from
 * the environment, so the agent's model login is never compared or used.
 */
export async function resolveLinkedConfig(
  argv: string[],
  environment: NodeJS.ProcessEnv,
  read: typeof readLink = readLink,
): Promise<ResolvedConfig> {
  const gatewayUrl = explicitUrl(argv) ?? environment.ERAGON_GATEWAY_URL;
  if (gatewayUrl === undefined || gatewayUrl.trim() === "") {
    return { ok: false, error: "Pass --url https://<your-eragon>/gw with --linked." };
  }
  let origin: string;
  try {
    origin = eragonOrigin(gatewayUrl);
  } catch {
    return { ok: false, error: "The Eragon Gateway URL is invalid." };
  }
  let link: string | null;
  try {
    link = await read(origin, environment);
  } catch (error) {
    return { ok: false, error: `Could not read the Eragon link: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (link === null) {
    return { ok: false, error: `This machine is not linked to ${origin}. Run: eragon-context-mcp link --url ${origin}` };
  }
  return { ok: true, gatewayUrl: gatewayUrl.replace(/\/+$/, ""), token: link };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  if (argv[0] === "install") return runInstall(argv.slice(1), process.env);
  if (argv[0] === "link") return runLink(argv.slice(1), process.env);
  if (argv[0] === "unlink") return runUnlink(argv.slice(1), process.env);
  const config = argv.includes("--linked") ? await resolveLinkedConfig(argv, process.env) : resolveConfig(argv);
  if (!config.ok) {
    console.error(config.error);
    return 1;
  }
  await runMemoryMcp(config);
  return 0;
}
