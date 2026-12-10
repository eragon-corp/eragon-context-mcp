import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createMemoryMcpServer } from "../src/server.js";

async function connected(fluxLaunch = false) {
  // A gateway that serves neither skills nor connections: the bridge as it is with Memory alone.
  const server = createMemoryMcpServer({
    gatewayUrl: "https://s.eragon.ai/gw",
    token: "test-secret",
    fetchImpl: async () => new Response(null, { status: 404 }),
    ...(fluxLaunch ? { fluxLaunch: true as const } : {}),
  }, { connections: async () => false });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe("memory MCP server", () => {
  it("tells the agent when to search and save Memory without any CLAUDE.md or AGENTS.md text", async () => {
    const client = await connected();
    const instructions = client.getInstructions() ?? "";

    expect(instructions).toContain("memory_search");
    expect(instructions).toContain("memory_save");
    expect(instructions).toContain("without being asked");
    expect(instructions).toContain("memory_id");
    // ERA-5056: an app not connected gets the connect link, never one an administrator disabled.
    expect(instructions).toContain("call connector_request_auth for it");
    expect(instructions).toContain("Never offer to connect an app an administrator has disabled.");
    expect(instructions).toContain("Nothing is shared until the user approves it in their Eragon Inbox");
    await client.close();
  });

  it("offers exactly the three Memory tools to an agent Eragon Flux did not launch, and refuses Files", async () => {
    const client = await connected();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["memory_search", "memory_save", "memory_share"]);
    expect(client.getInstructions()).not.toContain("files_search");
    const refused = await client.callTool({ name: "files_search", arguments: { query: "runbook" } });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("Eragon Flux launched");
    await client.close();
  });

  it("adds the two Files tools when Eragon Flux launched the agent", async () => {
    const client = await connected(true);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["memory_search", "memory_save", "memory_share", "files_list", "files_search", "files_read"]);
    expect(client.getInstructions()).toContain("files_search");
    await client.close();
  });

  it("offers memory_id on memory_save for corrections", async () => {
    const client = await connected();
    const { tools } = await client.listTools();
    const save = tools.find((tool) => tool.name === "memory_save");

    expect(save?.inputSchema.properties).toHaveProperty("memory_id");
    expect(save?.inputSchema.required).toEqual(["kind", "title", "content"]);
    expect(save?.description).toContain("Private matters of anyone other than the user");
    await client.close();
  });
});
