import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

const BIN = fileURLToPath(new URL("../bin/eragon-context-mcp.mjs", import.meta.url));
const TOKEN = "fake-gateway-key";
const TEXT = "<eragon_memory_context>\n[Memory: Review]\n</eragon_memory_context>";
const EVENT = { hook_event_name: "UserPromptSubmit", prompt: "How do we review this?" };
/** The Gateway's recall reply, exactly as `POST /gw/v1/memory/recall` sends it (Eragon_s PR #5796): no `ok` field. */
const REPLY = { text: TEXT, count: 2, status: "ok" };
/** The client kills the hook at this many milliseconds after spawn and reports a timeout error. */
const CLIENT_TIMEOUT_MS = 5000;

describe("recall-hook executable", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server === undefined) return;
    const current = server;
    server = undefined;
    current.closeAllConnections();
    await new Promise<void>((resolve, reject) => current.close((error) => error ? reject(error) : resolve()));
  });

  async function gateway(respond: (response: ServerResponse, request: IncomingMessage) => void) {
    const calls: { method?: string; url?: string; headers: IncomingMessage["headers"]; body: string }[] = [];
    server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request.setEncoding("utf8")) body += chunk;
      calls.push({ method: request.method, url: request.url, headers: request.headers, body });
      respond(response, request);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected a TCP address");
    return { url: `http://127.0.0.1:${address.port}/gw`, calls };
  }

  function runHook(input: string | undefined, gatewayEnv: NodeJS.ProcessEnv, args: string[] = []) {
    const env = {
      ...process.env,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      ANTHROPIC_BASE_URL: undefined,
      ERAGON_API_KEY: undefined,
      ERAGON_GATEWAY_URL: undefined,
      ...gatewayEnv,
    };
    return new Promise<{ code: number | string | undefined; stdout: string; stderr: string; elapsed: number }>((resolve) => {
      const started = performance.now();
      const child = execFile(BIN, ["recall-hook", ...args], { env, timeout: 6500 }, (error, stdout, stderr) => {
        resolve({ code: error === null ? 0 : error.code ?? undefined, stdout, stderr, elapsed: performance.now() - started });
      });
      child.stdin?.on("error", () => { /* The hook can exit without consuming stdin. */ });
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  it.each([
    ["Claude Code", "ANTHROPIC_API_KEY"],
    ["Claude Code", "ANTHROPIC_AUTH_TOKEN"],
    ["Codex", "ANTHROPIC_API_KEY"],
    ["Codex", "ANTHROPIC_AUTH_TOKEN"],
  ])("does not forward a direct key from %s (%s)", async (agent, variable) => {
    const { url, calls } = await gateway((response) => response.end(JSON.stringify(REPLY)));
    const result = await runHook(JSON.stringify(EVENT), {
      [variable]: "direct-provider-fixture",
      ...(agent === "Claude Code" ? { ERAGON_GATEWAY_URL: url } : {}),
    }, agent === "Codex" ? ["--url", url] : []);
    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  it("recalls with a model key when the explicit URL matches ANTHROPIC_BASE_URL", async () => {
    const { url, calls } = await gateway((response) => response.end(JSON.stringify(REPLY)));
    const result = await runHook(JSON.stringify(EVENT), { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: TOKEN }, ["--url", url]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(result).toMatchObject({ code: 0, stderr: "", stdout: `${JSON.stringify({
      hookSpecificOutput: { hookEventName: EVENT.hook_event_name, additionalContext: TEXT },
    })}\n` });
  });

  it.each(["Claude Code", "Codex"])("sends one authenticated POST for a %s hook event and emits the rendered block verbatim", async (agent) => {
    const { url, calls } = await gateway((response) => response.end(JSON.stringify(REPLY)));
    const common = { ...EVENT, prompt: "  How do we review this?\n", cwd: "/workspace", session_id: "session-id" };
    const input = agent === "Claude Code"
      ? { ...common, transcript_path: "/workspace/claude.jsonl", permission_mode: "default" }
      : { ...common, transcript_path: "/workspace/codex.jsonl", turn_id: "turn-id", permission_mode: "default" };
    const result = agent === "Claude Code"
      ? await runHook(JSON.stringify(input), { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: TOKEN })
      : await runHook(JSON.stringify(input), { ERAGON_API_KEY: TOKEN }, ["--url", url]);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "/gw/v1/memory/recall",
      headers: { authorization: `Bearer ${TOKEN}`, "user-agent": `eragon-context-mcp/${VERSION}` },
      body: JSON.stringify({ query: input.prompt }),
    });
    expect(result).toMatchObject({
      code: 0,
      stdout: `${JSON.stringify({ hookSpecificOutput: { hookEventName: EVENT.hook_event_name, additionalContext: TEXT } })}\n`,
      stderr: "",
    });
  });

  it("accepts the Gateway's exact recall reply, which has no ok field", async () => {
    const body = '{"text":"<eragon_memory_context>…</eragon_memory_context>","count":2,"status":"ok"}';
    const { url, calls } = await gateway((response) => {
      response.writeHead(200, { "content-type": "application/json" }).end(body);
    });
    const result = await runHook(JSON.stringify(EVENT), { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: "<eragon_memory_context>…</eragon_memory_context>",
      },
    });
  });

  it("stays silent for an old gateway returning 404, even if its body looks successful", async () => {
    const { url, calls } = await gateway((response) => {
      response.writeHead(404).end(JSON.stringify(REPLY));
    });
    const result = await runHook(JSON.stringify(EVENT), { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  it("ignores malformed, blank, multiple and wrong-event inputs without calling the gateway", async () => {
    const { url, calls } = await gateway((response) => response.end());
    const env = { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN };
    for (const input of ["{", '{"prompt":"  "}', '[]', '{"prompt":42}', '{"prompt":"one"}\n{"prompt":"two"}', '{"hook_event_name":"Stop","prompt":"x"}']) {
      expect(await runHook(input, env)).toMatchObject({ code: 0, stdout: "", stderr: "" });
    }
    expect(calls).toHaveLength(0);
  });

  it("is silent with missing configuration, empty recall, or a malformed or unsuccessful response", async () => {
    const bodies = ["", '{"text":"  ","count":0,"status":"ok"}', '{"text":42,"count":1,"status":"ok"}', '{"count":0,"status":"ok"}', "invalid json", JSON.stringify(TEXT), JSON.stringify([REPLY])];
    const { url, calls } = await gateway((response) => response.end(bodies.shift()));
    const input = JSON.stringify(EVENT);
    expect(await runHook(input, { ERAGON_GATEWAY_URL: url })).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(calls).toHaveLength(0);
    const count = bodies.length;
    for (let index = 0; index < count; index += 1) {
      expect(await runHook(input, { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN })).toMatchObject({ code: 0, stdout: "", stderr: "" });
    }
    expect(calls).toHaveLength(count);
  });

  it("silently drops recall text above 16 KiB even when its UTF-16 length fits", async () => {
    const text = "界".repeat(5462);
    const { url, calls } = await gateway((response) => response.end(JSON.stringify({ ...REPLY, text })));
    const result = await runHook(JSON.stringify(EVENT), { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  it("exits successfully and silently when the gateway disconnects", async () => {
    const { url, calls } = await gateway((response) => response.destroy());
    const result = await runHook(JSON.stringify(EVENT), { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  it("exits silently before the client timeout when the Gateway never answers", async () => {
    const { url, calls } = await gateway(() => { /* Never answers. */ });
    const result = await runHook(JSON.stringify(EVENT), { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(result.elapsed).toBeLessThan(CLIENT_TIMEOUT_MS);
  }, 7500);

  it("gives up before the client's timeout even when headers arrived, and emits nothing for a late body", async () => {
    let sentLateBody = false;
    const { url, calls } = await gateway((response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.write('{"count":2,"status":"ok",');
      const late = setTimeout(() => {
        sentLateBody = true;
        response.end(`"text":${JSON.stringify(TEXT)}}`);
      }, 4500);
      response.on("close", () => clearTimeout(late));
    });
    const result = await runHook(JSON.stringify(EVENT), { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(result.elapsed).toBeLessThan(CLIENT_TIMEOUT_MS);
    expect(sentLateBody).toBe(false);
  }, 7500);

  it("exits silently on its own budget when DNS is stuck in the libuv pool", async () => {
    const dir = mkdtempSync(join(tmpdir(), "recall-lookup-"));
    const preload = join(dir, "lookup.cjs");
    const marker = join(dir, "lookup-started");
    writeFileSync(preload, `
      const fetch = globalThis.fetch;
      globalThis.fetch = function (...args) {
        require('node:fs').writeFileSync(process.env.LOOKUP_MARKER, 'started');
        require('node:crypto').pbkdf2('a', 'b', 100000000, 32, 'sha256', () => {});
        return fetch.apply(this, args);
      };
    `);
    try {
      const result = await runHook(JSON.stringify(EVENT), {
        ERAGON_GATEWAY_URL: "http://localhost:1/gw",
        ERAGON_API_KEY: TOKEN,
        UV_THREADPOOL_SIZE: "1",
        LOOKUP_MARKER: marker,
        NODE_OPTIONS: `--require=${JSON.stringify(preload)}`,
      });
      expect(readFileSync(marker, "utf8")).toBe("started");
      expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
      expect(result.elapsed).toBeLessThan(3500);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 7500);

  it("kills the blocked worker within one second of losing only its parent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "recall-orphan-"));
    const preload = join(dir, "lookup.cjs");
    const marker = join(dir, "worker-pid");
    writeFileSync(preload, `
      const fetch = globalThis.fetch;
      globalThis.fetch = function (...args) {
        require('node:crypto').pbkdf2('a', 'b', 100000000, 32, 'sha256', () => {});
        require('node:fs').writeFileSync(process.env.LOOKUP_MARKER, String(process.pid));
        return fetch.apply(this, args);
      };
    `);
    const parent = spawn(process.execPath, [BIN, "recall-hook", "--url", "http://localhost:1/gw"], {
      env: { ...process.env, ANTHROPIC_BASE_URL: "", ERAGON_API_KEY: TOKEN,
        UV_THREADPOOL_SIZE: "1", LOOKUP_MARKER: marker, NODE_OPTIONS: `--require=${JSON.stringify(preload)}` },
      stdio: ["pipe", "ignore", "ignore"],
    });
    const exited = once(parent, "exit");
    parent.stdin.end(JSON.stringify(EVENT));
    let pid = 0;
    try {
      await expect.poll(() => {
        try { pid = Number(readFileSync(marker, "utf8")); } catch { /* Not ready. */ }
        return pid;
      }, { timeout: 1500 }).toBeGreaterThan(0);
      expect(pid).not.toBe(parent.pid);
      expect(parent.kill("SIGKILL")).toBe(true);
      await expect.poll(() => {
        try { process.kill(pid, 0); return false; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; throw error; }
      }, { timeout: 1000, interval: 20 }).toBe(true);
    } finally {
      if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
      await exited;
      if (pid > 0 && pid !== parent.pid) {
        try { process.kill(pid, "SIGKILL"); } catch { /* Already gone. */ }
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies the same deadline to stdin that never closes", async () => {
    const { url, calls } = await gateway((response) => response.end());
    const result = await runHook(undefined, { ERAGON_GATEWAY_URL: url, ERAGON_API_KEY: TOKEN });
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(result.elapsed).toBeLessThan(CLIENT_TIMEOUT_MS);
    expect(calls).toHaveLength(0);
  }, 7500);
});
