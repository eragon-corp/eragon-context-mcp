import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
/**
 * The user's Eragon connections (ERA-5056): every app they connected in
 * Eragon, read the way Eragon's own agents read it, through the gateway's
 * /v1/connectors/apps, /discover and /run. Offered only when the gateway's
 * capabilities probe says `connections: true`, so a server without them, or
 * a key without the grant, leaves the bridge as it was: Memory alone.
 *
 * Reads only. The gateway refuses a write and never sends it; the agent is
 * told to ask the user to do it.
 */
export declare const CONNECTOR_TOOLS: Tool[];
export declare const CONNECTOR_TOOL_NAMES: ReadonlySet<string>;
export type ConnectorToolConfig = {
    gatewayUrl: string;
    token: string;
    fetchImpl?: typeof fetch;
};
/** How long the probe may hold up the first tool list: Claude Code and Codex wait 30 s for a server to start. */
export declare const CAPABILITIES_TIMEOUT_MS = 5000;
/**
 * Whether the gateway serves this key the user's Eragon connections. Any
 * failure, a timeout, a 404 from a server without them, or a key without
 * the grant, is "no": the bridge lists Memory alone, as before.
 */
export type ConnectorCapabilities = {
    connections: boolean;
    connectorWrites: boolean;
};
export declare function connectorTools(capabilities: ConnectorCapabilities): Tool[];
export declare function connectorCapabilities(config: ConnectorToolConfig, timeoutMs?: number): Promise<ConnectorCapabilities>;
export declare function connectionsAvailable(config: ConnectorToolConfig, timeoutMs?: number): Promise<boolean>;
export declare function callConnectorTool(name: string, args: Record<string, unknown>, config: ConnectorToolConfig): Promise<CallToolResult>;
//# sourceMappingURL=connector-tools.d.ts.map