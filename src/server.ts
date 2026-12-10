import { randomUUID } from "node:crypto";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { callConnectorTool, connectorCapabilities, connectorTools, CONNECTOR_TOOL_NAMES, type ConnectorCapabilities } from "./connector-tools.js";
import { callFilesTool, FILES_NEED_FLUX_KEY, FILES_TOOL_NAMES, FILES_TOOLS } from "./files-tools.js";
import { callMemoryTool, MEMORY_TOOLS, type MemoryToolConfig } from "./memory-tools.js";
import { callRemoteWorkerTool, remoteWorkersAvailable, REMOTE_WORKER_TOOL_NAMES, REMOTE_WORKER_TOOLS } from "./remote-worker-tools.js";
import { createSkillSession, SKILL_TOOL_NAMES } from "./skill-tools.js";
import { VERSION } from "./version.js";

export function fallbackIdempotencyKey(
  sessionId: string,
  requestId: string | number,
): string {
  return `mcp:${sessionId}:${String(requestId)}`;
}

/**
 * What the agent is told about Memory when it connects, so nobody has to put
 * the same thing in CLAUDE.md or AGENTS.md. The gateway adds a matching
 * protocol to every model call; this covers a client that does not keep the
 * gateway's system prompt.
 */
export const MEMORY_INSTRUCTIONS = [
  "Eragon Memory is the long-term memory this user shares between Eragon and their coding agents.",
  "Call memory_search when the task depends on the user's preferences, people, past decisions, or how their systems work, and what you already have does not settle it.",
  "Call memory_save without being asked when the user states a lasting fact, preference, procedure, or contact, or corrects one. To correct one of the user's own memories, pass its id from memory_search or from the Memory context as memory_id; either is the memory's real id, not a guess.",
  "A save may combine what the user said with what Memory already holds; never add details from neither, and never save secrets or the current task's temporary state. If memory_save says this key cannot write Eragon Memory, stop calling it.",
  "Call memory_share only when the user asks to share memories with named colleagues, their team, or the whole workspace. Nothing is shared until the user approves it in their Eragon Inbox, so tell them it is waiting there.",
].join("\n");

/**
 * About the user's Eragon connections. Sent at initialize, before the probe
 * has answered, so it is conditional on the tools being listed.
 */
export const CONNECTION_INSTRUCTIONS = [
  "If connector_apps is among your tools: when the work needs something from an app the user connected in Eragon (Linear, Slack, Gmail, Drive, GitHub, and others), read it through connector_apps, connector_discover and connector_run rather than asking the user to paste it.",
  "If connector_run advertises reviewed writes, use only the reviewedWrites IDs returned by connector_discover. Otherwise the connection tools are read-only; ask the user to do the write.",
  "When the user asks about an app that connector_apps does not list, or connector_run says an app is not connected or needs a new sign-in, call connector_request_auth for it and give the user the link it returns. Never offer to connect an app an administrator has disabled.",
].join("\n");

/** About Files, only when Eragon Flux launched the agent. */
export const FILES_INSTRUCTIONS = [
  "When the work depends on the organization's own documents (runbooks, specs, policies, reports) kept in Eragon Files, find them yourself rather than asking the user to paste them: browse folders with files_list, search by name or content (in one folder if you know it) with files_search, and read a file to the end with files_read, page after page.",
].join("\n");

export const REMOTE_WORKER_INSTRUCTIONS = [
  "If remote_worker_spawn is among your tools, you coordinate remote workers directly from this primary harness; native child threads are unnecessary.",
  "Send only the task, explicit context and authorized attachment references. Never send credentials, assume local files are synchronized, or ask workers to delegate more workers.",
  "Queued work is not running. Keep read cursors for reconnects and distinguish cancellation_requested from confirmed cancellation.",
].join("\n");

export type BridgeConfig = Omit<MemoryToolConfig, "token"> & {
  token?: string;
  workerToken?: string;
  contextDisabled?: true;
  /** Eragon Flux's launcher started this bridge, so the agent's model calls go through Eragon: Files are listed. */
  fluxLaunch?: true;
};

export type BridgeOptions = {
  /** Whether the gateway serves this key the user's Eragon connections; the capabilities probe by default. */
  connections?: () => Promise<boolean>;
};

export function createMemoryMcpServer(config: BridgeConfig, options: BridgeOptions = {}): Server {
  const sessionId = randomUUID();
  const context = config.contextDisabled || config.token === undefined ? undefined : { ...config, token: config.token };
  const files = context !== undefined && config.fluxLaunch === true;
  const probe = async (): Promise<ConnectorCapabilities> => {
    if (context === undefined) return { connections: false, connectorWrites: false };
    return options.connections === undefined
      ? connectorCapabilities(context)
      : { connections: await options.connections(), connectorWrites: false };
  };
  // Recheck on each tool list so it reflects a withdrawn write grant.
  let probing: Promise<ConnectorCapabilities> | undefined;
  const connections = () => probing ??= probe().finally(() => { probing = undefined; });
  const server = new Server(
    { name: "eragon-context", version: VERSION },
    // listChanged: the skill session says when the server starts or stops
    // serving skills; the connector probe is asked again at each list.
    { capabilities: { tools: { listChanged: true } }, instructions: [...(context === undefined ? [] : [MEMORY_INSTRUCTIONS, CONNECTION_INSTRUCTIONS]), ...(files ? [FILES_INSTRUCTIONS] : []), REMOTE_WORKER_INSTRUCTIONS].join("\n") },
  );
  const skills = createSkillSession(() => { server.sendToolListChanged().catch(() => undefined); });
  server.onclose = () => skills.close();
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const [capabilities, skillTools, workersServed] = await Promise.all([
      connections(),
      context === undefined ? [] : skills.list(context),
      remoteWorkersAvailable(config),
    ]);
    return { tools: [...(context === undefined ? [] : MEMORY_TOOLS), ...(files ? FILES_TOOLS : []), ...connectorTools(capabilities), ...skillTools, ...(workersServed ? REMOTE_WORKER_TOOLS : [])] };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args = {} } = request.params;
    if (REMOTE_WORKER_TOOL_NAMES.has(name)) {
      return callRemoteWorkerTool(name, args, config, extra.signal);
    }
    if (context === undefined) {
      return { isError: true, content: [{ type: "text", text: "Configure an Eragon Context credential to use Context tools." }] };
    }
    if (SKILL_TOOL_NAMES.has(name)) {
      return skills.call(name, args, context);
    }
    if (CONNECTOR_TOOL_NAMES.has(name)) {
      return callConnectorTool(name, args, context);
    }
    if (FILES_TOOL_NAMES.has(name)) {
      return files ? callFilesTool(name, args, context) : { isError: true, content: [{ type: "text", text: FILES_NEED_FLUX_KEY }] };
    }
    return callMemoryTool(name, args, context, fallbackIdempotencyKey(sessionId, extra.requestId));
  });
  return server;
}

export async function runMemoryMcp(config: BridgeConfig): Promise<void> {
  await createMemoryMcpServer(config).connect(new StdioServerTransport());
}
