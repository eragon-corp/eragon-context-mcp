import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import { callConnectorTool, connectionsAvailable } from "../src/connector-tools.js";
import { createMemoryMcpServer } from "../src/server.js";

const GATEWAY = "https://s.eragon.ai/gw";

/** A gateway that answers each path with what the test says, and records what it was asked. */
function gateway(answers: Record<string, { status: number; body: unknown }>) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace(GATEWAY, "");
    calls.push({ method: init?.method ?? "GET", path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const answer = answers[`${init?.method ?? "GET"} ${path}`] ?? { status: 404, body: { error: "unknown gateway path" } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function connected(connections: boolean) {
  const server = createMemoryMcpServer({ gatewayUrl: GATEWAY, token: "t" }, { connections: async () => connections });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

describe("the user's Eragon connections", () => {
  it("are listed only when the gateway serves them; otherwise the bridge is Memory alone", async () => {
    const on = await connected(true);
    expect((await on.listTools()).tools.map((t) => t.name)).toEqual([
      "memory_search", "memory_save", "memory_share", "files_search", "files_read", "connector_apps", "connector_discover", "connector_run", "connector_request_auth",
    ]);
    await on.close();
    const off = await connected(false);
    expect((await off.listTools()).tools.map((t) => t.name)).toEqual(["memory_search", "memory_save", "memory_share", "files_search", "files_read"]);
    await off.close();
  });

  it("the probe says yes only for a 200 with connections: true; a 404, a refusal or a failure is no", async () => {
    const yes = gateway({ "GET /v1/connectors/capabilities": { status: 200, body: { version: 1, workspace: true, connections: true } } });
    expect(await connectionsAvailable({ gatewayUrl: GATEWAY, token: "t", fetchImpl: yes.fetchImpl })).toBe(true);
    expect(yes.calls[0]).toMatchObject({ method: "GET", path: "/v1/connectors/capabilities" });
    const reviewedOnly = gateway({ "GET /v1/connectors/capabilities": { status: 200, body: { version: 1, workspace: true } } });
    expect(await connectionsAvailable({ gatewayUrl: GATEWAY, token: "t", fetchImpl: reviewedOnly.fetchImpl })).toBe(false);
    expect(await connectionsAvailable({ gatewayUrl: GATEWAY, token: "t", fetchImpl: gateway({}).fetchImpl })).toBe(false);
    const broken = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await connectionsAvailable({ gatewayUrl: GATEWAY, token: "t", fetchImpl: broken })).toBe(false);
  });

  it("advertises reviewed writes only while the gateway grants them and forwards a stable retry ID", async () => {
    const capabilities = { connections: true, connectorWrites: false };
    const g = gateway({
      "GET /v1/connectors/capabilities": { status: 200, body: capabilities },
      "POST /v1/connectors/run": { status: 200, body: { result: { status: "executed" } } },
    });
    const server = createMemoryMcpServer({ gatewayUrl: GATEWAY, token: "t", fetchImpl: g.fetchImpl });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      const description = async () => (await client.listTools()).tools.find((tool) => tool.name === "connector_run")?.description;
      expect(await description()).toContain("Reads only");
      capabilities.connectorWrites = true;
      expect(await description()).toContain("reviewedWrites");
      const args = { app: "linear", tool: "linear.trash_issue", arguments: { issue_id: "e00f848c-27a8-4795-a201-9c0676469c2c", request_id: "retry-linear-01" } };
      for (let i = 0; i < 2; i++) await client.callTool({ name: "connector_run", arguments: args });
      expect(g.calls.filter((call) => call.path === "/v1/connectors/run").map((call) => call.body)).toEqual([args, args]);
      capabilities.connectorWrites = false;
      expect(await description()).toContain("Reads only");
    } finally {
      await client.close();
    }
  });

  it("each tool reaches its gateway path with what the agent gave it", async () => {
    const g = gateway({
      "GET /v1/connectors/apps": { status: 200, body: { apps: ["linear", "slack"] } },
      "POST /v1/connectors/discover": { status: 200, body: { tools: [{ slug: "LINEAR_LIST_ISSUES" }] } },
      "POST /v1/connectors/run": { status: 200, body: { result: { issues: [] } } },
    });
    const config = { gatewayUrl: GATEWAY, token: "t", fetchImpl: g.fetchImpl };
    expect(JSON.parse((await callConnectorTool("connector_apps", {}, config)).content[0]!.text as string)).toEqual({ apps: ["linear", "slack"] });
    await callConnectorTool("connector_discover", { app: " linear ", query: "issues" }, config);
    await callConnectorTool("connector_run", { app: "linear", tool: "LINEAR_LIST_ISSUES", arguments: { first: 5 }, account: "Work" }, config);
    expect(g.calls).toEqual([
      { method: "GET", path: "/v1/connectors/apps", body: undefined },
      { method: "POST", path: "/v1/connectors/discover", body: { app: "linear", query: "issues" } },
      { method: "POST", path: "/v1/connectors/run", body: { app: "linear", tool: "LINEAR_LIST_ISSUES", arguments: { first: 5 }, account: "Work" } },
    ]);
  });

  it("a refused write reaches the agent as the gateway said it, as an error", async () => {
    const g = gateway({ "POST /v1/connectors/run": { status: 409, body: { error: { code: "write_not_available", message: "SLACK_SEND_MESSAGE changes something in slack. Ask the person to do it." } } } });
    const result = await callConnectorTool("connector_run", { app: "slack", tool: "SLACK_SEND_MESSAGE", arguments: { text: "hi" } }, { gatewayUrl: GATEWAY, token: "t", fetchImpl: g.fetchImpl });
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: "SLACK_SEND_MESSAGE changes something in slack. Ask the person to do it." }] });
  });

  it("refuses a malformed call locally, before the gateway is asked", async () => {
    const g = gateway({});
    const config = { gatewayUrl: GATEWAY, token: "t", fetchImpl: g.fetchImpl };
    for (const [name, args] of [
      ["connector_discover", {}],
      ["connector_discover", { app: "linear", tool: "X", query: "y" }],
      ["connector_run", { app: "linear" }],
      ["connector_run", { app: "linear", tool: "X", arguments: [1] }],
      ["connector_request_auth", {}],
    ] as const) {
      expect((await callConnectorTool(name, args as Record<string, unknown>, config)).isError, name).toBe(true);
    }
    expect(g.calls).toHaveLength(0);
  });

  it("request_auth gives the user an Eragon page, never an OAuth link", async () => {
    const g = gateway({ "POST /v1/connectors/auth": { status: 200, body: { path: "/connectors?app=linear&connect=1&via=gateway" } } });
    const result = await callConnectorTool("connector_request_auth", { app: "linear" }, { gatewayUrl: GATEWAY, token: "t", fetchImpl: g.fetchImpl });
    expect(result.content[0]!.text).toBe("Ask the user to connect linear in Eragon at https://s.eragon.ai/connectors?app=linear&connect=1&via=gateway, then try again.");
  });
});
