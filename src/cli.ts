import { AGENTS, install, type Agent } from "./install.js";
import { runMemoryMcp } from "./server.js";

const USAGE = `eragon-context-mcp — Eragon Memory for coding agents

Usage:
  eragon-context-mcp [--url https://<your-eragon>/gw]
  eragon-context-mcp install [--agent claude-code|codex|pi|opencode]... [--url URL] [--model ID] [--dry-run]

install registers this bridge with each coding agent on PATH (or each --agent
named), and for pi and opencode adds an Eragon model provider when --model is
given. It never writes the Gateway key: each agent reads it from its environment.

Environment:
  ERAGON_GATEWAY_URL or ANTHROPIC_BASE_URL
  ERAGON_CLIENT_LINK  a Client Link made in Eragon: the bridge's own key, used
                      whatever model key the agent runs with
  ERAGON_API_KEY     or ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN, without one
  ERAGON_WORKER_API_KEY  explicit personal Gateway key with workers:execute;
                         never falls back to a Context credential
  ERAGON_CONTEXT_DISABLED=1  disable Memory, Skills and Connections
  ERAGON_FLUX_LAUNCH=1  set by Eragon Flux's launcher, whose model calls go
                        through Eragon: adds the Files tools

With a Context credential, the server exposes memory_search, memory_save and
memory_share. Started by Eragon Flux's launcher (ERAGON_FLUX_LAUNCH=1), it
also exposes files_list, files_search and files_read: the user's Eragon Files,
which the gateway serves only to an Eragon Flux key. When the gateway serves this key the user's Eragon connections,
it also exposes connector_apps, connector_discover, connector_run (reads only)
and connector_request_auth. With Skills read access, it also exposes
skill_list and skill_get; proposing changes with skill_propose and
skill_revise also requires Memory write-back.
When the execution key has workers:execute and the gateway serves it, the bridge
also exposes remote_worker_spawn, remote_worker_read, remote_worker_steer and
remote_worker_cancel. Execution consent is independent of Memory consent.`;

type ConfigEnvironment = Partial<
  Record<
    | "ERAGON_GATEWAY_URL"
    | "ANTHROPIC_BASE_URL"
    | "ERAGON_API_KEY"
    | "ERAGON_CLIENT_LINK"
    | "ERAGON_WORKER_API_KEY"
    | "ERAGON_CONTEXT_DISABLED"
    | "ERAGON_FLUX_LAUNCH"
    | "ANTHROPIC_API_KEY"
    | "ANTHROPIC_AUTH_TOKEN",
    string
  >
>;

export type ResolvedConfig =
  | { ok: true; gatewayUrl: string; token?: string; workerToken?: string; contextDisabled?: true; fluxLaunch?: true }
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
  const contextDisabled = environment.ERAGON_CONTEXT_DISABLED === "1";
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
    !contextDisabled &&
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
  const token = contextDisabled ? undefined : link !== undefined && link !== "" ? link : environment.ERAGON_API_KEY ?? modelKey;
  const workerToken = environment.ERAGON_WORKER_API_KEY?.trim();
  if (gatewayUrl === undefined || gatewayUrl.trim() === "") {
    return {
      ok: false,
      error: "Pass --url https://<your-eragon>/gw or set ERAGON_GATEWAY_URL.",
    };
  }
  if (!token?.trim() && !workerToken) {
    return {
      ok: false,
      error: "Set ERAGON_WORKER_API_KEY for remote workers, or ERAGON_API_KEY, ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN for Context.",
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
  return {
    ok: true,
    gatewayUrl: gatewayUrl.replace(/\/+$/, ""),
    ...(token?.trim() ? { token } : {}),
    ...(environment.ERAGON_FLUX_LAUNCH === "1" ? { fluxLaunch: true as const } : {}),
    ...(workerToken ? { workerToken } : {}),
    ...(contextDisabled ? { contextDisabled: true } : {}),
  };
}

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

export async function main(argv = process.argv.slice(2)): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  if (argv[0] === "install") return runInstall(argv.slice(1), process.env);
  const config = resolveConfig(argv);
  if (!config.ok) {
    console.error(config.error);
    return 1;
  }
  await runMemoryMcp(config);
  return 0;
}
