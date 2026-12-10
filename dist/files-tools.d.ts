import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { MemoryToolConfig } from "./memory-tools.js";
/** The gateway's own limits for Files (`/gw/v1/knowledge/*`); a value outside them is refused here, before any request. */
export declare const FILES_SEARCH_DEFAULT_LIMIT = 6;
export declare const FILES_SEARCH_MAX_LIMIT = 20;
export declare const FILES_QUERY_MAX_CHARS = 500;
export declare const FILES_READ_DEFAULT_CHARS = 20000;
export declare const FILES_READ_MAX_CHARS = 50000;
export declare const FILES_TOOLS: Tool[];
export declare const FILES_TOOL_NAMES: ReadonlySet<string>;
/** What a call is told when the bridge runs on a Client Link: the gateway refuses it Files. */
export declare const FILES_NEED_FLUX_KEY = "files_search and files_read work only with an Eragon Flux gateway key, not a Client Link, so files reach only a model behind the user's Eragon.";
export declare function callFilesTool(name: string, args: Record<string, unknown>, config: MemoryToolConfig): Promise<CallToolResult>;
//# sourceMappingURL=files-tools.d.ts.map