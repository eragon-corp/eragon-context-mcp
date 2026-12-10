import { describe, expect, it } from "vitest";

import { callFilesTool, FILES_TOOLS } from "../src/files-tools.js";

type Sent = { url: string; init: RequestInit };

function gateway(status: number, body: unknown) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { sent, config: { gatewayUrl: "https://ryt.eragon.example/gw/", token: "esk_flux", fetchImpl } };
}

const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content[0]?.text ?? "";
const hit = {
  id: "doc_1", document: "SRE runbook", file: "runbook.md", section: 2, content: "Restart the pod.",
  where: "Team SRE", link: "https://ryt.eragon.example/knowledge?document=doc_1",
};

describe("files_search", () => {
  it("searches the key owner's Files through the gateway and shows each section with its file id, place and link", async () => {
    const { sent, config } = gateway(200, { results: [hit, { ...hit, id: "doc_2", document: "On-call", section: 0, where: undefined }] });
    const result = await callFilesTool("files_search", { query: "  restart a pod  " }, config);
    expect(result.isError).not.toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://ryt.eragon.example/gw/v1/knowledge/search");
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ query: "restart a pod", limit: 6 });
    expect(new Headers(sent[0]?.init.headers).get("authorization")).toBe("Bearer esk_flux");
    expect(text(result)).toBe(
      "[doc_1 · SRE runbook · section 2 · Team SRE · in Files: https://ryt.eragon.example/knowledge?document=doc_1]\nRestart the pod." +
      "\n\n---\n\n" +
      "[doc_2 · On-call · section 0 · in Files: https://ryt.eragon.example/knowledge?document=doc_1]\nRestart the pod.",
    );
  });

  it("searches inside one folder and names each hit's folder", async () => {
    const { sent, config } = gateway(200, { results: [{ ...hit, folder: "SRE / Runbooks", folderId: "kfold_runbooks" }, { ...hit, id: "doc_3", content: "" }] });
    const result = await callFilesTool("files_search", { query: "restart", folder: "kfold_sre" }, config);
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ query: "restart", limit: 6, folder: "kfold_sre" });
    expect(text(result)).toBe(
      "[doc_1 · SRE runbook · section 2 · in SRE / Runbooks (folder kfold_runbooks) · Team SRE · in Files: https://ryt.eragon.example/knowledge?document=doc_1]\nRestart the pod." +
      "\n\n---\n\n" +
      "[doc_3 · SRE runbook · section 2 · Team SRE · in Files: https://ryt.eragon.example/knowledge?document=doc_1]\n" +
      "(Its name matched, but it has no searchable text yet. Read it with files_read, or open it in Files.)",
    );
  });

  it("says so when nothing matches", async () => {
    const { config } = gateway(200, { results: [] });
    expect(text(await callFilesTool("files_search", { query: "x", limit: 3 }, config))).toBe("No matching sections in Files.");
  });

  it.each([{}, { query: "" }, { query: "   " }, { query: "q", limit: 0 }, { query: "q", limit: 21 }, { query: "q", limit: 2.5 }])(
    "refuses %j before calling the gateway",
    async (args) => {
      const { sent, config } = gateway(200, { results: [] });
      expect((await callFilesTool("files_search", args, config)).isError).toBe(true);
      expect(sent).toEqual([]);
    },
  );

  it("passes the gateway's refusal on", async () => {
    const { config } = gateway(403, { error: { message: "this gateway key cannot read Eragon context" } });
    const result = await callFilesTool("files_search", { query: "q" }, config);
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("this gateway key cannot read Eragon context");
  });
});

describe("files_read", () => {
  const page = {
    id: "doc_1", document: "SRE runbook", file: "runbook.md", where: "Team SRE",
    link: "https://ryt.eragon.example/knowledge?document=doc_1", content: "Step one.", offset: 0, totalChars: 30, nextOffset: 9,
  };

  it("reads a page of one file and says where the next page starts", async () => {
    const { sent, config } = gateway(200, page);
    const result = await callFilesTool("files_read", { id: " doc_1 " }, config);
    expect(sent[0]?.url).toBe("https://ryt.eragon.example/gw/v1/knowledge/read");
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ id: "doc_1", offset: 0, maxChars: 20_000 });
    expect(text(result)).toBe(
      "SRE runbook (runbook.md) · Team SRE · in Files: https://ryt.eragon.example/knowledge?document=doc_1\n" +
      "Characters 0 to 9 of 30.\n\nStep one.\n\n" +
      'More of this file: call files_read with id "doc_1" and offset 9.',
    );
  });

  it("asks for the page it is given, and ends without a next page on the last one", async () => {
    const { sent, config } = gateway(200, { ...page, content: "The end.", offset: 22, totalChars: 30, nextOffset: undefined });
    const result = await callFilesTool("files_read", { id: "doc_1", offset: 22, max_chars: 50_000 }, config);
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ id: "doc_1", offset: 22, maxChars: 50_000 });
    expect(text(result)).toContain("Characters 22 to 30 of 30.\n\nThe end.");
    expect(text(result)).not.toContain("More of this file");
  });

  it.each([{}, { id: "" }, { id: "doc_1", offset: -1 }, { id: "doc_1", max_chars: 0 }, { id: "doc_1", max_chars: 50_001 }])(
    "refuses %j before calling the gateway",
    async (args) => {
      const { sent, config } = gateway(200, page);
      expect((await callFilesTool("files_read", args, config)).isError).toBe(true);
      expect(sent).toEqual([]);
    },
  );

  it("says the file cannot be opened when the gateway does not find it", async () => {
    const { config } = gateway(404, { error: { message: "no file with this id that you can open" } });
    const result = await callFilesTool("files_read", { id: "doc_9" }, config);
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("no file with this id that you can open");
  });
});

describe("files_list", () => {
  const page = {
    folder: { id: "kfold_sre", path: "SRE" },
    folders: [{ id: "kfold_runbooks", name: "Runbooks" }],
    files: [{ id: "doc_1", document: "SRE runbook", file: "runbook.md", status: "ready", sizeBytes: 2048, link: "https://ryt.eragon.example/knowledge?document=doc_1" }],
    nextCursor: "abc",
  };

  it("lists a folder's subfolders and files, and how to get the next page", async () => {
    const { sent, config } = gateway(200, page);
    const result = await callFilesTool("files_list", { folder: "kfold_sre" }, config);
    expect(sent[0]?.url).toBe("https://ryt.eragon.example/gw/v1/knowledge/list");
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ folder: "kfold_sre", limit: 100 });
    expect(text(result)).toBe([
      "Folder: SRE (kfold_sre)",
      "Folders:",
      "- kfold_runbooks · Runbooks",
      "Files:",
      "- doc_1 · SRE runbook (runbook.md) · 2 KB · in Files: https://ryt.eragon.example/knowledge?document=doc_1",
      "",
      'More files: call files_list with folder "kfold_sre" and cursor "abc".',
    ].join("\n"));
  });

  it("lists the top of Files with no folder, and says when a folder is empty", async () => {
    const top = gateway(200, { folder: null, folders: [], files: [] });
    const result = await callFilesTool("files_list", {}, top.config);
    expect(JSON.parse(String(top.sent[0]?.init.body))).toEqual({ limit: 100 });
    expect(text(result)).toBe("Folder: the top of Files\nNo folders or files here.");
  });

  it("names a file that is not ready yet", async () => {
    const { config } = gateway(200, { folder: null, folders: [], files: [{ ...page.files[0], status: "processing" }] });
    expect(text(await callFilesTool("files_list", {}, config))).toContain("· processing ·");
  });

  it.each([{ folder: "" }, { cursor: "" }, { limit: 0 }, { limit: 201 }])("refuses %j before calling the gateway", async (args) => {
    const { sent, config } = gateway(200, page);
    expect((await callFilesTool("files_list", args, config)).isError).toBe(true);
    expect(sent).toEqual([]);
  });
});

describe("the Files tools' schemas", () => {
  it("match what the gateway takes", () => {
    const [list, search, read] = FILES_TOOLS;
    expect(list?.name).toBe("files_list");
    expect(list?.inputSchema).toMatchObject({ properties: { limit: { minimum: 1, maximum: 200, default: 100 } } });
    expect(search?.name).toBe("files_search");
    expect(search?.inputSchema).toMatchObject({ required: ["query"], properties: { limit: { minimum: 1, maximum: 20, default: 6 } } });
    expect(read?.name).toBe("files_read");
    expect(read?.inputSchema).toMatchObject({
      required: ["id"],
      properties: { offset: { minimum: 0, default: 0 }, max_chars: { minimum: 1, maximum: 50_000, default: 20_000 } },
    });
  });
});
