import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { type MemoryToolConfig } from "./memory-tools.js";
export declare function fallbackIdempotencyKey(sessionId: string, requestId: string | number): string;
/**
 * What the agent is told about Memory when it connects, so nobody has to put
 * the same thing in CLAUDE.md or AGENTS.md. The gateway adds a matching
 * protocol to every model call; this covers a client that does not keep the
 * gateway's system prompt.
 */
export declare const MEMORY_INSTRUCTIONS: string;
/**
 * About the user's Eragon connections. Sent at initialize, before the probe
 * has answered, so it is conditional on the tools being listed.
 */
export declare const CONNECTION_INSTRUCTIONS: string;
/** About Files, only when Eragon Flux launched the agent. */
export declare const FILES_INSTRUCTIONS: string;
export declare const REMOTE_WORKER_INSTRUCTIONS: string;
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
export declare function createMemoryMcpServer(config: BridgeConfig, options?: BridgeOptions): Server;
export declare function runMemoryMcp(config: BridgeConfig): Promise<void>;
//# sourceMappingURL=server.d.ts.map