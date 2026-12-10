import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { requestGateway } from "./client.js";
import type { MemoryToolConfig } from "./memory-tools.js";

/** The gateway's own limits for Files (`/gw/v1/knowledge/*`); a value outside them is refused here, before any request. */
export const FILES_SEARCH_DEFAULT_LIMIT = 6;
export const FILES_SEARCH_MAX_LIMIT = 20;
export const FILES_QUERY_MAX_CHARS = 500;
export const FILES_READ_DEFAULT_CHARS = 20_000;
export const FILES_READ_MAX_CHARS = 50_000;

export const FILES_TOOLS: Tool[] = [
  {
    name: "files_search",
    description:
      "Search the user's Eragon Files: documents people uploaded, synced from SharePoint or OneDrive, or saved from Eragon sessions (runbooks, specs, policies, reports), in every folder and project the user can open. Returns the most relevant sections, each with its file's id, where the file lives and its link in Files. Use it before answering questions about the organization's own systems, procedures or facts, and read a whole file with files_read.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What you want to know.", maxLength: FILES_QUERY_MAX_CHARS },
        limit: { type: "integer", minimum: 1, maximum: FILES_SEARCH_MAX_LIMIT, default: FILES_SEARCH_DEFAULT_LIMIT },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "files_read",
    description:
      `Read one file from the user's Eragon Files by its id from files_search, a page of text at a time: up to max_chars characters (default ${FILES_READ_DEFAULT_CHARS}, at most ${FILES_READ_MAX_CHARS}) from offset. The result says where the next page starts. A file with no text (such as an image without readable text) returns none; a file too large or one whose text cannot be extracted returns an error saying to open it in Files.`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The file's id, from files_search." },
        offset: { type: "integer", minimum: 0, default: 0, description: "The first character to read." },
        max_chars: { type: "integer", minimum: 1, maximum: FILES_READ_MAX_CHARS, default: FILES_READ_DEFAULT_CHARS },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

export const FILES_TOOL_NAMES: ReadonlySet<string> = new Set(FILES_TOOLS.map((tool) => tool.name));

/** What a call is told when Eragon Flux did not launch this agent. */
export const FILES_NEED_FLUX_KEY =
  "files_search and files_read work only in an agent Eragon Flux launched (claude-flux or codex-flux), whose model calls go through Eragon.";

type Hit = { id: string; document: string; file: string; section: number; content: string; where?: string; link: string };
type Page = {
  id: string; document: string; file: string; where?: string; link: string;
  content: string; offset: number; totalChars: number; nextOffset?: number;
};

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });
const textResult = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const wholeIn = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

function gatewayError(body: unknown, status: number): string {
  const error = body !== null && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  if (typeof error === "string") return error;
  const message = error !== null && typeof error === "object" ? (error as { message?: unknown }).message : undefined;
  return typeof message === "string" ? message : `Eragon Files request failed (${status})`;
}

function request(name: string, args: Record<string, unknown>): { path: string; body: Record<string, unknown> } | string {
  if (name === "files_search") {
    if (!nonEmpty(args.query) || args.query.trim().length > FILES_QUERY_MAX_CHARS) {
      return `files_search needs a query of 1 to ${FILES_QUERY_MAX_CHARS} characters`;
    }
    const limit = args.limit ?? FILES_SEARCH_DEFAULT_LIMIT;
    if (!wholeIn(limit, 1, FILES_SEARCH_MAX_LIMIT)) return `files_search limit must be a whole number from 1 to ${FILES_SEARCH_MAX_LIMIT}`;
    return { path: "/v1/knowledge/search", body: { query: args.query.trim(), limit } };
  }
  if (!nonEmpty(args.id)) return "files_read needs the file's id from files_search";
  const offset = args.offset ?? 0;
  if (!wholeIn(offset, 0, Number.MAX_SAFE_INTEGER)) return "files_read offset must be a whole number, 0 or more";
  const maxChars = args.max_chars ?? FILES_READ_DEFAULT_CHARS;
  if (!wholeIn(maxChars, 1, FILES_READ_MAX_CHARS)) return `files_read max_chars must be a whole number from 1 to ${FILES_READ_MAX_CHARS}`;
  return { path: "/v1/knowledge/read", body: { id: args.id.trim(), offset, maxChars } };
}

function searchText(results: Hit[]): string {
  if (results.length === 0) return "No matching sections in Files.";
  return results
    .map((hit) => `[${hit.id} · ${hit.document} · section ${hit.section}${hit.where === undefined ? "" : ` · ${hit.where}`} · in Files: ${hit.link}]\n${hit.content}`)
    .join("\n\n---\n\n");
}

function pageText(page: Page): string {
  const end = page.offset + page.content.length;
  return [
    `${page.document} (${page.file})${page.where === undefined ? "" : ` · ${page.where}`} · in Files: ${page.link}`,
    `Characters ${page.offset} to ${end} of ${page.totalChars}.`,
    "",
    page.content,
    ...(page.nextOffset === undefined ? [] : ["", `More of this file: call files_read with id "${page.id}" and offset ${page.nextOffset}.`]),
  ].join("\n");
}

export async function callFilesTool(name: string, args: Record<string, unknown>, config: MemoryToolConfig): Promise<CallToolResult> {
  const call = request(name, args);
  if (typeof call === "string") return errorResult(call);
  try {
    const response = await requestGateway({
      gatewayUrl: config.gatewayUrl,
      token: config.token,
      path: call.path,
      body: call.body,
      ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
    });
    if (response.status >= 400) return errorResult(gatewayError(response.body, response.status));
    return textResult(name === "files_search" ? searchText((response.body as { results: Hit[] }).results) : pageText(response.body as Page));
  } catch (error) {
    return errorResult(`Eragon Files request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
