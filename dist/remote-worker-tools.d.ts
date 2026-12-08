import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
/** Mirrors packages/protocol/src/remote-workers.ts in Eragon (ERA-5621). */
export declare const REMOTE_WORKER_TOOLS: (Tool & {
    inputSchema: JsonSchemaType;
})[];
export declare const REMOTE_WORKER_TOOL_NAMES: ReadonlySet<string>;
export type RemoteWorkerToolConfig = {
    gatewayUrl: string;
    /** Explicit execution credential only; Context credentials are never a fallback. */
    workerToken?: string;
    fetchImpl?: typeof fetch;
};
export declare const REMOTE_WORKER_CALL_TIMEOUT_MS = 45000;
export declare const REMOTE_WORKER_MAX_RESPONSE_BYTES: number;
export declare function remoteWorkersAvailable(config: RemoteWorkerToolConfig, timeoutMs?: number): Promise<boolean>;
export declare function callRemoteWorkerTool(name: string, args: unknown, config: RemoteWorkerToolConfig, signal?: AbortSignal): Promise<CallToolResult>;
//# sourceMappingURL=remote-worker-tools.d.ts.map