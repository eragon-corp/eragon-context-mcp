import { randomUUID } from "node:crypto";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { callConnectorTool, connectorCapabilities, connectorTools, CONNECTOR_TOOL_NAMES, type ConnectorCapabilities } from "./connector-tools.js";
import { callMemoryTool, MEMORY_TOOLS, type MemoryToolConfig } from "./memory-tools.js";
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

export type BridgeOptions = {
  /** Whether the gateway serves this key the user's Eragon connections; the capabilities probe by default. */
  connections?: () => Promise<boolean>;
};

export function createMemoryMcpServer(config: MemoryToolConfig, options: BridgeOptions = {}): Server {
  const sessionId = randomUUID();
  const probe = async (): Promise<ConnectorCapabilities> => options.connections === undefined
    ? connectorCapabilities(config)
    : { connections: await options.connections(), connectorWrites: false };
  // Recheck on each tool list so it reflects a withdrawn write grant.
  let probing: Promise<ConnectorCapabilities> | undefined;
  const connections = () => probing ??= probe().finally(() => { probing = undefined; });
  const server = new Server(
    { name: "eragon-context", version: VERSION },
    // listChanged: the skill session says when the server starts or stops
    // serving skills; the connector probe is asked again at each list.
    { capabilities: { tools: { listChanged: true } }, instructions: `${MEMORY_INSTRUCTIONS}\n${CONNECTION_INSTRUCTIONS}` },
  );
  const skills = createSkillSession(() => { server.sendToolListChanged().catch(() => undefined); });
  server.onclose = () => skills.close();
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const [connectorsServed, skillTools] = await Promise.all([connections(), skills.list(config)]);
    return { tools: [...MEMORY_TOOLS, ...connectorTools(connectorsServed), ...skillTools] };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args = {} } = request.params;
    if (SKILL_TOOL_NAMES.has(name)) {
      return skills.call(name, args, config);
    }
    if (CONNECTOR_TOOL_NAMES.has(name)) {
      return callConnectorTool(name, args, config);
    }
    return callMemoryTool(name, args, config, fallbackIdempotencyKey(sessionId, extra.requestId));
  });
  return server;
}

export async function runMemoryMcp(config: MemoryToolConfig): Promise<void> {
  await createMemoryMcpServer(config).connect(new StdioServerTransport());
}
