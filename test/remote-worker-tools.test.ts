import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { callRemoteWorkerTool, remoteWorkersAvailable, REMOTE_WORKER_MAX_RESPONSE_BYTES, REMOTE_WORKER_TOOLS } from "../src/remote-worker-tools.js";
import { createMemoryMcpServer, type BridgeConfig } from "../src/server.js";

const GATEWAY = "https://tenant.example/gw";
const WORKER = "worker_1";
const workerNames = ["remote_worker_spawn", "remote_worker_read", "remote_worker_steer", "remote_worker_cancel"];
const contextToken = "context-test-credential";
const workerToken = "execution-test-credential";
const spawn = { requestId: "spawn-0001", task: "Review the explicit task." };
const read = { workerId: WORKER };
const steer = { workerId: WORKER, requestId: "steer-0001", text: "Check the tests too." };
const cancel = { workerId: WORKER };
const receipt = { workerId: WORKER, status: "queued" };

type Call = { path: string; method: string; body: unknown; authorization: string | null; signal: AbortSignal | null | undefined };

function gateway(answer: (call: Call) => Response | Promise<Response> = ({ path }) => Response.json(path === "/v1/workers/steer" ? { accepted: true } : receipt)) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = {
      path: String(url).replace(GATEWAY, ""),
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      authorization: new Headers(init?.headers).get("authorization"),
      signal: init?.signal,
    };
    calls.push(call);
    return answer(call);
  }) as unknown as typeof fetch;
  return { calls, config: { gatewayUrl: GATEWAY, workerToken, fetchImpl } };
}

function text(result: Awaited<ReturnType<typeof callRemoteWorkerTool>>): string {
  return result.content[0]!.text as string;
}

async function connected(config: BridgeConfig) {
  const server = createMemoryMcpServer(config);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  onTestFinished(() => client.close());
  return client;
}

afterEach(() => vi.restoreAllMocks());

describe("remote worker capabilities", () => {
  it.each([
    [200, { workers: true }, true],
    [200, { workers: false }, false],
    [200, {}, false],
    [200, { workers: "true" }, false],
    [200, null, false],
    [200, [{ workers: true }], false],
    [401, { workers: true }, false],
    [403, { workers: true }, false],
    [404, { workers: true }, false],
    [429, { workers: true }, false],
    [503, { workers: true }, false],
  ])("requires HTTP 200 and literal workers:true (%s, %j)", async (status, body, available) => {
    const g = gateway(() => Response.json(body, { status }));
    expect(await remoteWorkersAvailable(g.config)).toBe(available);
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0]).toMatchObject({ method: "GET", path: "/v1/workers/capabilities", authorization: `Bearer ${workerToken}` });
  });

  it("never probes with a Context credential when no execution key is configured", async () => {
    const g = gateway();
    expect(await remoteWorkersAvailable({ gatewayUrl: GATEWAY, token: contextToken, fetchImpl: g.config.fetchImpl } as BridgeConfig)).toBe(false);
    expect(await remoteWorkersAvailable({ ...g.config, workerToken: " " })).toBe(false);
    expect(g.calls).toEqual([]);
  });

  it("fails closed on malformed replies, network failure and an exhausted deadline", async () => {
    const malformed = gateway(() => new Response("not JSON"));
    expect(await remoteWorkersAvailable(malformed.config)).toBe(false);
    const failed = gateway(() => { throw new TypeError("fetch failed"); });
    expect(await remoteWorkersAvailable(failed.config)).toBe(false);
    expect(failed.calls).toHaveLength(1);
    expect(await remoteWorkersAvailable(failed.config, 0)).toBe(false);
    expect(failed.calls).toHaveLength(1);
  });

  it("bounds discovery even if the launcher's key reader stalls before fetch sees the abort signal", async () => {
    const delayed = Promise.withResolvers<Response>();
    try {
      expect(await remoteWorkersAvailable({
        gatewayUrl: GATEWAY, workerToken, fetchImpl: () => delayed.promise,
      }, 10)).toBe(false);
    } finally {
      delayed.resolve(Response.json({ workers: true }));
    }
  });

  it("refuses a capability reply larger than 64 KiB", async () => {
    const g = gateway(() => Response.json({ workers: true, padding: "x".repeat(64 * 1024) }));
    expect(await remoteWorkersAvailable(g.config)).toBe(false);
    expect(g.calls).toHaveLength(1);
  });
});

describe("remote worker calls", () => {
  it("posts exact camelCase inputs to four fixed routes using only the execution key", async () => {
    const g = gateway();
    const payloads = [
      { ...spawn, task: "  Keep this exact text.  ", context: "Explicit context.", attachments: ["file_ref"], clientSessionId: "client-session", timeoutSeconds: 30 },
      { ...read, afterSeq: 4, limit: 2, waitMs: 25_000 },
      steer,
      cancel,
    ];
    for (const [index, name] of workerNames.entries()) {
      const result = await callRemoteWorkerTool(name, payloads[index], { ...g.config, token: contextToken } as BridgeConfig);
      expect(result.isError).toBeUndefined();
      expect(JSON.parse(text(result))).toEqual(name === "remote_worker_steer" ? { accepted: true } : receipt);
    }
    expect(g.calls.map(({ method, path, body, authorization }) => ({ method, path, body, authorization }))).toEqual(
      ["spawn", "read", "steer", "cancel"].map((operation, index) => ({
        method: "POST", path: `/v1/workers/${operation}`, body: payloads[index], authorization: `Bearer ${workerToken}`,
      })),
    );
    expect(JSON.stringify(g.calls)).not.toContain(contextToken);
  });

  it("leaves defaults to the server without coercing, trimming or changing requestId", async () => {
    const g = gateway();
    await callRemoteWorkerTool("remote_worker_spawn", spawn, g.config);
    await callRemoteWorkerTool("remote_worker_read", read, g.config);
    expect(g.calls.map(({ body }) => body)).toEqual([spawn, read]);
    expect(spawn).toEqual({ requestId: "spawn-0001", task: "Review the explicit task." });
  });

  it.each([
    ["remote_worker_steer", steer, { accepted: true }],
    ["remote_worker_cancel", cancel, { status: "cancellation_requested" }],
  ])("preserves the API's %s receipt without requiring a common worker envelope", async (name, args, body) => {
    const g = gateway(() => Response.json(body));
    const result = await callRemoteWorkerTool(name, args, g.config);
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(text(result))).toEqual(body);
    expect(g.calls).toHaveLength(1);
  });

  it.each([
    {}, { accepted: false }, { accepted: "true" }, { accepted: 1 }, receipt, { error: "not admitted" },
  ])("does not confirm steering without literal accepted:true (%j)", async (body) => {
    const g = gateway(() => Response.json(body));
    const result = await callRemoteWorkerTool("remote_worker_steer", steer, g.config);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("Could not confirm the remote worker request.");
    expect(g.calls).toHaveLength(1);
  });

  it("accepts exact limits, including JavaScript character counts and safe sequence integers", async () => {
    const g = gateway();
    const maximum = {
      requestId: "x".repeat(64), task: "😀".repeat(10_000), context: "😀".repeat(40_000),
      attachments: Array.from({ length: 8 }, () => "x".repeat(200)), clientSessionId: "x".repeat(200), timeoutSeconds: 3_600,
    };
    expect((await callRemoteWorkerTool("remote_worker_spawn", maximum, g.config)).isError).toBeUndefined();
    expect((await callRemoteWorkerTool("remote_worker_read", { workerId: "x".repeat(100), afterSeq: Number.MAX_SAFE_INTEGER, limit: 250, waitMs: 25_000 }, g.config)).isError).toBeUndefined();
    expect(g.calls).toHaveLength(2);
  });

  const invalid: Array<[string, unknown]> = [
    ["remote_worker_spawn", null], ["remote_worker_spawn", []], ["remote_worker_spawn", "task"],
    ["remote_worker_spawn", {}],
    ...[
      { requestId: "short" }, { requestId: "x".repeat(65) }, { requestId: "request!" }, { requestId: 12345678 },
      { task: "" }, { task: " \n\t" }, { task: "x".repeat(20_001) }, { task: "😀".repeat(10_001) },
      { context: "x".repeat(80_001) }, { context: "😀".repeat(40_001) }, { context: null },
      { attachments: Array(9).fill("file") }, { attachments: "file" }, { attachments: [""] },
      { attachments: [3] }, { attachments: ["😀".repeat(101)] }, { attachments: ["file\0reference"] },
      { clientSessionId: "" }, { clientSessionId: "x".repeat(201) }, { clientSessionId: "😀".repeat(101) },
      { clientSessionId: "client\0session" },
      { timeoutSeconds: "30" }, { timeoutSeconds: null }, { timeoutSeconds: 29 }, { timeoutSeconds: 3_601 },
      { timeoutSeconds: 30.5 }, { timeoutSeconds: NaN }, { timeoutSeconds: Infinity },
      { extra: "unknown" },
    ].map((fields): [string, unknown] => ["remote_worker_spawn", { ...spawn, ...fields }]),
    ...[
      { workerId: "" }, { workerId: "../worker" }, { workerId: "x".repeat(101) },
      { afterSeq: -1 }, { afterSeq: 0.5 }, { afterSeq: Number.MAX_SAFE_INTEGER + 1 }, { afterSeq: "0" },
      { limit: 0 }, { limit: 251 }, { limit: "100" },
      { waitMs: -1 }, { waitMs: 25_001 }, { waitMs: 1.5 }, { waitMs: "0" }, { waitMs: null }, { extra: true },
    ].map((fields): [string, unknown] => ["remote_worker_read", { ...read, ...fields }]),
    ["remote_worker_steer", { ...steer, text: " " }],
    ["remote_worker_steer", { ...steer, requestId: "bad" }],
    ["remote_worker_steer", { ...steer, extra: "unknown" }],
    ["remote_worker_cancel", { workerId: WORKER, requestId: "not-accepted" }],
    ["remote_worker_cancel", { workerId: 1 }],
    ["remote_worker_cancel", {}],
    ["remote_worker_spawn", JSON.parse('{"requestId":"spawn-0001","task":"x","__proto__":{"extra":true}}')],
    ["not_a_worker_tool", {}],
  ];
  it.each(invalid.map(([name, args], index) => [index, name, args] as const))("rejects invalid input %i for %s before HTTP", async (_index, name, args) => {
    const g = gateway();
    expect((await callRemoteWorkerTool(name, args, g.config)).isError).toBe(true);
    expect(g.calls).toEqual([]);
  });

  it("preserves non-NUL opaque identifiers without interpreting literal escapes", async () => {
    const g = gateway();
    const args = { ...spawn, attachments: ["file\\u0000reference/😀"], clientSessionId: "client\\u0000session/😀" };
    expect((await callRemoteWorkerTool("remote_worker_spawn", args, g.config)).isError).toBeUndefined();
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0]!.body).toEqual(args);
  });

  it("refuses a direct tool call with no execution key, even with Context configured", async () => {
    const g = gateway();
    const result = await callRemoteWorkerTool("remote_worker_spawn", spawn, { gatewayUrl: GATEWAY, token: contextToken, fetchImpl: g.config.fetchImpl } as BridgeConfig);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("ERAGON_WORKER_API_KEY");
    expect(text(result)).not.toContain(contextToken);
    expect(g.calls).toEqual([]);
  });

  it.each([400, 401, 403, 404, 409, 429, 503])("reports HTTP %i errors without retry or credential fallback", async (status) => {
    const g = gateway(() => Response.json({ error: { code: "worker_refused", message: "The execution grant is unavailable." } }, { status }));
    const result = await callRemoteWorkerTool("remote_worker_spawn", spawn, g.config);
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: `Eragon remote worker request failed (HTTP ${status}).` }] });
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0]?.authorization).toBe(`Bearer ${workerToken}`);
  });

  it.each(workerNames)("does not expose reflected credentials or request bodies in %s HTTP errors", async (name) => {
    const g = gateway(() => Response.json({
      error: { code: workerToken, message: JSON.stringify(spawn) },
    }, { status: 500 }));
    const result = await callRemoteWorkerTool(name, [spawn, read, steer, cancel][workerNames.indexOf(name)], g.config);
    expect(result.isError).toBe(true);
    expect(text(result)).not.toContain(workerToken);
    expect(text(result)).not.toContain(spawn.task);
    expect(text(result)).not.toContain(spawn.requestId);
    expect(g.calls).toHaveLength(1);
  });

  it.each([["remote_worker_spawn", spawn], ["remote_worker_steer", steer]] as const)("passes caller retries of %s unchanged", async (name, args) => {
    const g = gateway();
    await callRemoteWorkerTool(name, args, g.config);
    await callRemoteWorkerTool(name, args, g.config);
    expect(g.calls.map(({ body }) => body)).toEqual([args, args]);
  });

  it("does not follow a redirect or treat it as success", async () => {
    const g = gateway(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }));
    expect((await callRemoteWorkerTool("remote_worker_spawn", spawn, g.config)).isError).toBe(true);
    expect(g.calls).toHaveLength(1);
  });

  it("relays every lifecycle state and read payload without interpreting execution or cancellation", async () => {
    const states = ["queued", "running", "waiting_approval", "completed", "failed", "cancellation_requested", "cancelled", "expired", "unknown"];
    for (const status of states) {
      const body = { workerId: WORKER, status, cursor: 7, hasMore: true, events: [{ seq: 7, type: "progress", data: "untrusted text" }], results: ["result"], usage: { cost: 0.1 } };
      const g = gateway(() => Response.json(body));
      expect(JSON.parse(text(await callRemoteWorkerTool("remote_worker_read", read, g.config)))).toEqual(body);
    }
  });

  it.each([
    ["remote_worker_spawn", spawn], ["remote_worker_steer", steer], ["remote_worker_cancel", cancel],
  ])("never retries an ambiguous %s transport failure or leaks exception secrets", async (name, args) => {
    const g = gateway(() => { throw new TypeError("fetch failed"); });
    const result = await callRemoteWorkerTool(name, args, g.config);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("Could not confirm");
    expect(g.calls).toHaveLength(1);
    const secret = gateway(() => { throw new Error(workerToken); });
    expect(text(await callRemoteWorkerTool(name, args, secret.config))).not.toContain(workerToken);
  });

  it.each([
    null, [], "not JSON", { status: "queued" }, { workerId: WORKER },
    { workerId: "", status: "queued" }, { workerId: "../worker", status: "queued" },
    { workerId: WORKER, status: "" },
  ])("does not confirm malformed successful replies (%j)", async (body) => {
    const g = gateway(() => Response.json(body));
    expect(text(await callRemoteWorkerTool("remote_worker_spawn", spawn, g.config))).toContain("may have been accepted");
    expect(g.calls).toHaveLength(1);
  });

  it.each([{}, { accepted: true }, { status: 1 }, { status: "" }])("does not confirm cancellation without a returned state (%j)", async (body) => {
    const g = gateway(() => Response.json(body));
    expect(text(await callRemoteWorkerTool("remote_worker_cancel", cancel, g.config))).toContain("Could not confirm cancellation");
    expect(g.calls).toHaveLength(1);
  });

  it("stops an oversized response stream without retrying a possibly accepted spawn", async () => {
    const cancelBody = vi.fn();
    const g = gateway(() => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(REMOTE_WORKER_MAX_RESPONSE_BYTES + 1)); },
      cancel: cancelBody,
    })));
    expect(text(await callRemoteWorkerTool("remote_worker_spawn", spawn, g.config))).toContain("may have been accepted");
    expect(cancelBody).toHaveBeenCalledOnce();
    expect(g.calls).toHaveLength(1);
  });

  it("bounds probes, reads and mutations by their own deadlines", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const g = gateway(({ path }) => Response.json(path === "/v1/workers/steer" ? { accepted: true } : { workers: true, ...receipt }));
    await remoteWorkersAvailable(g.config);
    await callRemoteWorkerTool("remote_worker_read", read, g.config);
    await callRemoteWorkerTool("remote_worker_read", { ...read, waitMs: 25_000 }, g.config);
    await callRemoteWorkerTool("remote_worker_spawn", spawn, g.config);
    await callRemoteWorkerTool("remote_worker_steer", steer, g.config);
    await callRemoteWorkerTool("remote_worker_cancel", cancel, g.config);
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([5_000, 5_000, 30_000, 45_000, 45_000, 45_000]);
  });

  it("aborts a read HTTP request without requesting worker cancellation", async () => {
    const g = gateway(({ signal }) => new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
    }));
    const controller = new AbortController();
    const pending = callRemoteWorkerTool("remote_worker_read", { ...read, waitMs: 25_000 }, g.config, controller.signal);
    controller.abort(new Error("MCP wait cancelled"));
    expect(text(await pending)).toContain("does not cancel the worker");
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0]?.signal?.aborted).toBe(true);
    expect(g.calls[0]?.path).toBe("/v1/workers/read");
    expect((await callRemoteWorkerTool("remote_worker_read", read, g.config, controller.signal)).isError).toBe(true);
    expect(g.calls).toHaveLength(1);
  });

  it("handles a read deadline without retrying or cancelling the worker", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const g = gateway(({ signal }) => new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
    }));
    const pending = callRemoteWorkerTool("remote_worker_read", read, g.config);
    controller.abort(new DOMException("Deadline", "TimeoutError"));
    expect(text(await pending)).toContain("Read again with the same cursor");
    expect(g.calls).toHaveLength(1);
  });
});

describe("remote worker MCP registration", () => {
  it.each([true, false])("serves workers-only over stdio only after the execution key's capability is verified (%s)", async (granted) => {
    const calls: Array<{ path: string; authorization: string | undefined }> = [];
    const gatewayServer = createServer((request, response) => {
      calls.push({ path: request.url!, authorization: request.headers.authorization });
      response.writeHead(granted ? 200 : 403, { "content-type": "application/json" });
      response.end(JSON.stringify(request.url?.endsWith("/capabilities") ? { workers: granted } : receipt));
    });
    gatewayServer.listen(0, "127.0.0.1");
    onTestFinished(() => new Promise<void>((resolve, reject) => {
      gatewayServer.close((error) => error ? reject(error) : resolve());
      gatewayServer.closeAllConnections();
    }));
    await once(gatewayServer, "listening");
    const address = gatewayServer.address();
    if (address === null || typeof address === "string") throw new Error("Missing test gateway port.");
    const client = new Client({ name: "test", version: "0.0.0" });
    onTestFinished(() => client.close());
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../bin/eragon-context-mcp.mjs", import.meta.url)), "--url", `http://127.0.0.1:${address.port}/gw`],
      env: { ERAGON_API_KEY: contextToken, ERAGON_CLIENT_LINK: contextToken, ERAGON_WORKER_API_KEY: workerToken, ERAGON_CONTEXT_DISABLED: "1" },
    }));
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(granted ? workerNames : []);
    if (granted) expect((await client.callTool({ name: "remote_worker_spawn", arguments: spawn })).isError).toBeUndefined();
    expect((await client.callTool({ name: "skill_list", arguments: {} })).isError).toBe(true);
    expect(calls).toEqual([
      { path: "/gw/v1/workers/capabilities", authorization: `Bearer ${workerToken}` },
      ...(granted ? [{ path: "/gw/v1/workers/spawn", authorization: `Bearer ${workerToken}` }] : []),
    ]);
  });

  it("honors an explicit Context opt-out even when the Context credential still has grants", async () => {
    const g = gateway(({ path }) => {
      if (path === "/v1/workers/capabilities") return Response.json({ workers: true });
      if (path.startsWith("/v1/workers/")) return Response.json(receipt);
      throw new Error("Context must not be probed or called.");
    });
    const client = await connected({ ...g.config, token: contextToken, contextDisabled: true });
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(workerNames);
    expect(client.getInstructions()).not.toContain("memory_search");
    expect(client.getInstructions()).not.toContain("connector_apps");
    for (const name of ["memory_search", "memory_save", "memory_share", "skill_list", "skill_get", "skill_propose", "skill_revise", "connector_apps", "connector_discover", "connector_run", "connector_request_auth"]) {
      expect((await client.callTool({ name, arguments: {} })).isError).toBe(true);
    }
    expect((await client.callTool({ name: "remote_worker_spawn", arguments: spawn })).isError).toBeUndefined();
    expect(g.calls).toHaveLength(2);
    expect(g.calls.every(({ authorization }) => authorization === `Bearer ${workerToken}`)).toBe(true);
  });

  it("supports execution-only credentials without granting or using Context", async () => {
    const g = gateway(({ path }) => Response.json(path.endsWith("/capabilities") ? { workers: true } : receipt));
    const client = await connected(g.config);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(workerNames);
    expect(client.getInstructions()).toContain("native child threads are unnecessary");
    expect((await client.callTool({ name: "remote_worker_spawn", arguments: spawn })).isError).toBeUndefined();
    expect((await client.callTool({ name: "memory_search", arguments: { query: "x" } })).isError).toBe(true);
    expect(g.calls.every(({ path }) => path.startsWith("/v1/workers/"))).toBe(true);
  });

  it("preserves Memory, connector and skill routing beside a separate execution key", async () => {
    const g = gateway(({ path }) => {
      if (path === "/v1/workers/capabilities") return Response.json({ workers: true });
      if (path === "/v1/connectors/capabilities") return Response.json({ connections: true });
      if (path === "/v1/skills") return Response.json({ skills: [] });
      if (path === "/v1/workers/steer") return Response.json({ accepted: true });
      return Response.json(path.startsWith("/v1/workers/") ? receipt : { result: [] });
    });
    const client = await connected({ ...g.config, token: contextToken });
    const tools = (await client.listTools()).tools.map(({ name }) => name);
    expect(tools).toEqual([
      "memory_search", "memory_save", "memory_share", "files_search", "files_read",
      "connector_apps", "connector_discover", "connector_run", "connector_request_auth",
      "skill_list", "skill_get", "skill_propose", "skill_revise",
      ...workerNames,
    ]);
    await client.callTool({ name: "memory_search", arguments: { query: "x" } });
    await client.callTool({ name: "connector_apps", arguments: {} });
    await client.callTool({ name: "skill_list", arguments: {} });
    for (const [index, name] of workerNames.entries()) {
      expect((await client.callTool({ name, arguments: [spawn, read, steer, cancel][index] })).isError).toBeUndefined();
    }
    for (const call of g.calls) {
      expect(call.authorization).toBe(`Bearer ${call.path.startsWith("/v1/workers/") ? workerToken : contextToken}`);
    }
  });

  it("hides worker tools without an execution key and refuses direct calls without Context fallback", async () => {
    const g = gateway(() => new Response(null, { status: 404 }));
    const client = await connected({ gatewayUrl: GATEWAY, token: contextToken, fetchImpl: g.config.fetchImpl });
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["memory_search", "memory_save", "memory_share", "files_search", "files_read"]);
    expect((await client.callTool({ name: "remote_worker_spawn", arguments: spawn })).isError).toBe(true);
    expect(g.calls.some(({ path }) => path.startsWith("/v1/workers/"))).toBe(false);
  });

  it("reprobes a revoked grant, hides tools, and relays direct-call refusal without retry", async () => {
    let granted = true;
    const g = gateway(({ path }) => {
      if (!path.startsWith("/v1/workers/")) return new Response(null, { status: 404 });
      if (!granted) return Response.json({ error: { code: "missing_scope", message: "workers:execute is required." } }, { status: 403 });
      return Response.json(path.endsWith("/capabilities") ? { workers: true } : receipt);
    });
    const client = await connected({ ...g.config, token: contextToken });
    expect((await client.listTools()).tools.map(({ name }) => name)).toContain("remote_worker_spawn");
    granted = false;
    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain("remote_worker_spawn");
    expect((await client.callTool({ name: "remote_worker_spawn", arguments: spawn })).isError).toBe(true);
    expect(g.calls.filter(({ method }) => method === "POST")).toHaveLength(1);
    expect(g.calls.filter(({ path }) => path.startsWith("/v1/workers/")).every(({ authorization }) => authorization === `Bearer ${workerToken}`)).toBe(true);
  });

  it("rejects unknown fields through MCP before dispatch", async () => {
    const g = gateway();
    const client = await connected(g.config);
    expect((await client.callTool({ name: "remote_worker_cancel", arguments: { workerId: WORKER, requestId: "unknown-field" } })).isError).toBe(true);
    expect(g.calls).toEqual([]);
  });

  it.each([false, true])("bounds invalid argument results when discovery hides workers (execution key: %s)", async (configured) => {
    const g = gateway(({ path }) => path === "/v1/workers/capabilities"
      ? Response.json({ workers: false }) : new Response(null, { status: 404 }));
    const client = await connected({
      gatewayUrl: GATEWAY, token: contextToken, fetchImpl: g.config.fetchImpl,
      ...(configured ? { workerToken } : {}),
    });
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["memory_search", "memory_save", "memory_share", "files_search", "files_read"]);
    expect(g.calls.filter(({ path }) => path.startsWith("/v1/workers/"))).toHaveLength(configured ? 1 : 0);
    vi.mocked(g.config.fetchImpl).mockClear();
    const args = { ...read, ...Object.fromEntries(Array.from({ length: 12_000 }, (_, index) => [`unknown_${index}`, true])) };
    const result = await client.callTool({ name: "remote_worker_read", arguments: args });
    expect(g.config.fetchImpl).not.toHaveBeenCalled();
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(128);
    expect(result).toEqual({
      isError: true, content: [{ type: "text", text: "Invalid arguments for remote_worker_read." }],
    });
  });

  it("propagates MCP read cancellation to HTTP, not to the worker lifecycle", async () => {
    let started!: () => void;
    let stopped!: () => void;
    const reading = new Promise<void>((resolve) => { started = resolve; });
    const aborted = new Promise<void>((resolve) => { stopped = resolve; });
    const g = gateway(({ signal }) => new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => { stopped(); reject(signal!.reason); }, { once: true });
      started();
    }));
    const client = await connected(g.config);
    const controller = new AbortController();
    const pending = client.callTool({ name: "remote_worker_read", arguments: { ...read, waitMs: 25_000 } }, undefined, { signal: controller.signal });
    await reading;
    controller.abort(new Error("Stop waiting"));
    await expect(pending).rejects.toThrow("Stop waiting");
    await aborted;
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0]?.path).toBe("/v1/workers/read");
    expect(g.calls[0]?.signal?.aborted).toBe(true);
  });
});
