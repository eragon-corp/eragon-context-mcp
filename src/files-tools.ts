import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { requestGateway } from "./client.js";
import type { MemoryToolConfig } from "./memory-tools.js";

/** The gateway's own limits for Files (`/gw/v1/knowledge/*`); a value outside them is refused here, before any request. */
export const FILES_SEARCH_DEFAULT_LIMIT = 6;
export const FILES_SEARCH_MAX_LIMIT = 20;
export const FILES_QUERY_MAX_CHARS = 500;
export const FILES_READ_DEFAULT_CHARS = 20_000;
export const FILES_READ_MAX_CHARS = 50_000;
export const FILES_LIST_DEFAULT_LIMIT = 100;
export const FILES_LIST_MAX_LIMIT = 200;
const FILES_ID_MAX_CHARS = 200;
const FILES_CURSOR_MAX_CHARS = 400;

export const FILES_TOOLS: Tool[] = [
  {
    name: "files_list",
    description:
      "Browse the user's Eragon Files like a file system. With no folder, it shows the top: the top-level folders and the files in no folder. With a folder id, it shows that folder's path, its subfolders and its files (id, title, file name, size and link in Files), newest first, a page at a time. Only folders and files the user can open appear. Use it to find a file by where it lives, then read it with files_read or search inside a folder with files_search.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "A folder id from files_list, or one a files_search hit names. Leave out for the top of Files." },
        cursor: { type: "string", description: "The cursor a previous files_list gave for the next page of files." },
        limit: { type: "integer", minimum: 1, maximum: FILES_LIST_MAX_LIMIT, default: FILES_LIST_DEFAULT_LIMIT },
      },
      additionalProperties: false,
    },
  },
  {
    name: "files_search",
    description:
      "Search the user's Eragon Files: documents people uploaded, synced from SharePoint or OneDrive, or saved from Eragon sessions (runbooks, specs, policies, reports), in every folder and project the user can open. Files whose name holds the query come first, then the sections whose text answers it, each with its file's id, its folder path and folder id, who can open it and its link in Files; at most limit results in all. Give a folder id to search only that folder and the folders under it. Use it before answering questions about the organization's own systems, procedures or facts, and read a whole file with files_read.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What you want to know, or part of a file's name.", maxLength: FILES_QUERY_MAX_CHARS },
        folder: { type: "string", description: "A folder id from files_list: search only it and the folders under it." },
        limit: { type: "integer", minimum: 1, maximum: FILES_SEARCH_MAX_LIMIT, default: FILES_SEARCH_DEFAULT_LIMIT },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "files_read",
    description:
      `Read one file from the user's Eragon Files by its id from files_search or files_list, a page of text at a time: up to max_chars characters (default ${FILES_READ_DEFAULT_CHARS}, at most ${FILES_READ_MAX_CHARS}) from offset. The result says where the next page starts; call it again with that offset, as many times as you need, to read a file of any length to the end. A file with no text (such as an image without readable text) returns none; a file whose text cannot be extracted returns an error saying to open it in Files.`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The file's id, from files_search or files_list." },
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
  "files_list, files_search and files_read work only in an agent Eragon Flux launched (claude-flux or codex-flux), whose model calls go through Eragon.";

type Hit = { id: string; document: string; file: string; section: number; content: string; folder?: string; folderId?: string; where?: string; link: string };
type Listing = {
  folder: { id: string; path: string } | null;
  folders: Array<{ id: string; name: string }>;
  files: Array<{ id: string; document: string; file: string; status: string; sizeBytes: number; link: string }>;
  nextCursor?: string;
};
type Page = {
  id: string; document: string; file: string; where?: string; link: string;
  content: string; offset: number; totalChars: number; nextOffset?: number;
};

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });
const textResult = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const wholeIn = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
const optionalId = (value: unknown, max: number): value is string | undefined =>
  value === undefined || (nonEmpty(value) && value.trim().length <= max);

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
    if (!optionalId(args.folder, FILES_ID_MAX_CHARS)) return "files_search folder must be a folder id from files_list";
    return { path: "/v1/knowledge/search", body: { query: args.query.trim(), limit, ...(args.folder === undefined ? {} : { folder: args.folder.trim() }) } };
  }
  if (name === "files_list") {
    if (!optionalId(args.folder, FILES_ID_MAX_CHARS)) return "files_list folder must be a folder id from files_list or files_search";
    if (!optionalId(args.cursor, FILES_CURSOR_MAX_CHARS)) return "files_list cursor must be the cursor a previous files_list gave";
    const limit = args.limit ?? FILES_LIST_DEFAULT_LIMIT;
    if (!wholeIn(limit, 1, FILES_LIST_MAX_LIMIT)) return `files_list limit must be a whole number from 1 to ${FILES_LIST_MAX_LIMIT}`;
    return {
      path: "/v1/knowledge/list",
      body: { ...(args.folder === undefined ? {} : { folder: args.folder.trim() }), ...(args.cursor === undefined ? {} : { cursor: args.cursor }), limit },
    };
  }
  if (!nonEmpty(args.id)) return "files_read needs the file's id from files_search or files_list";
  const offset = args.offset ?? 0;
  if (!wholeIn(offset, 0, Number.MAX_SAFE_INTEGER)) return "files_read offset must be a whole number, 0 or more";
  const maxChars = args.max_chars ?? FILES_READ_DEFAULT_CHARS;
  if (!wholeIn(maxChars, 1, FILES_READ_MAX_CHARS)) return `files_read max_chars must be a whole number from 1 to ${FILES_READ_MAX_CHARS}`;
  return { path: "/v1/knowledge/read", body: { id: args.id.trim(), offset, maxChars } };
}

const NO_SEARCHABLE_TEXT = "(Its name matched, but it has no searchable text yet. Read it with files_read, or open it in Files.)";

function searchText(results: Hit[]): string {
  if (results.length === 0) return "No matching sections in Files.";
  return results
    .map((hit) => {
      const folder = hit.folder === undefined ? "" : ` · in ${hit.folder}${hit.folderId === undefined ? "" : ` (folder ${hit.folderId})`}`;
      const text = hit.content === "" ? NO_SEARCHABLE_TEXT : hit.content;
      return `[${hit.id} · ${hit.document} · section ${hit.section}${folder}${hit.where === undefined ? "" : ` · ${hit.where}`} · in Files: ${hit.link}]\n${text}`;
    })
    .join("\n\n---\n\n");
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function listText(listing: Listing): string {
  const lines = [listing.folder === null ? "Folder: the top of Files" : `Folder: ${listing.folder.path} (${listing.folder.id})`];
  if (listing.folders.length === 0 && listing.files.length === 0) return [...lines, "No folders or files here."].join("\n");
  if (listing.folders.length > 0) lines.push("Folders:", ...listing.folders.map((folder) => `- ${folder.id} · ${folder.name}`));
  if (listing.files.length > 0) {
    lines.push("Files:", ...listing.files.map((file) =>
      `- ${file.id} · ${file.document} (${file.file}) · ${file.status === "ready" ? "" : `${file.status} · `}${size(file.sizeBytes)} · in Files: ${file.link}`));
  }
  if (listing.nextCursor !== undefined) {
    const folder = listing.folder === null ? "" : `folder "${listing.folder.id}" and `;
    lines.push("", `More files: call files_list with ${folder}cursor "${listing.nextCursor}".`);
  }
  return lines.join("\n");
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
    if (name === "files_search") return textResult(searchText((response.body as { results: Hit[] }).results));
    return textResult(name === "files_list" ? listText(response.body as Listing) : pageText(response.body as Page));
  } catch (error) {
    return errorResult(`Eragon Files request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
