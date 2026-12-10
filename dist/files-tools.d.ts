import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { MemoryToolConfig } from "./memory-tools.js";
/** The gateway's own limits for Files (`/gw/v1/knowledge/*`); a value outside them is refused here, before any request. */
export declare const FILES_SEARCH_DEFAULT_LIMIT = 6;
export declare const FILES_SEARCH_MAX_LIMIT = 20;
export declare const FILES_QUERY_MAX_CHARS = 500;
export declare const FILES_READ_DEFAULT_CHARS = 20000;
export declare const FILES_READ_MAX_CHARS = 20000;
export declare const FILES_LIST_DEFAULT_LIMIT = 100;
export declare const FILES_LIST_MAX_LIMIT = 200;
export declare const FILES_TOOLS: Tool[];
export declare const FILES_TOOL_NAMES: ReadonlySet<string>;
/** What a call is told when Eragon Flux did not launch this agent. */
export declare const FILES_NEED_FLUX_KEY = "files_list, files_search and files_read work only in an agent Eragon Flux launched (claude-flux or codex-flux), whose model calls go through Eragon.";
export declare function callFilesTool(name: string, args: Record<string, unknown>, config: MemoryToolConfig): Promise<CallToolResult>;
//# sourceMappingURL=files-tools.d.ts.map