import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { AGENTS, install, mcpFileConfig, vscodeUserDir, type Agent } from "../src/install.js";

const GW = "https://acme.s.eragon.ai/gw";
const SECRET = "esk_secret_never_written";

/** The agents that keep their MCP servers in one JSON file, and where each one's file is under a home folder. */
const FILE_AGENTS = ["gemini-cli", "copilot", "cursor", "cline", "roo-code", "kilo-code", "kimi-code", "continue"] as const;

function fileOf(agent: (typeof FILE_AGENTS)[number], home: string): string {
  switch (agent) {
    case "gemini-cli": return join(home, ".gemini", "settings.json");
    case "copilot": return join(home, ".copilot", "mcp-config.json");
    case "cursor": return join(home, ".cursor", "mcp.json");
    case "cline": return join(home, ".cline", "data", "settings", "cline_mcp_settings.json");
    case "roo-code": return join(vscodeUserDir(home, {}), "globalStorage", "rooveterinaryinc.roo-cline", "settings", "mcp_settings.json");
    case "kilo-code": return join(home, ".config", "kilo", "kilo.json");
    case "kimi-code": return join(home, ".kimi-code", "mcp.json");
    case "continue": return join(home, ".continue", "mcpServers", "eragon.json");
  }
}

/** The settings folder whose presence says each agent is installed. */
function folderOf(agent: (typeof FILE_AGENTS)[number], home: string): string {
  return agent === "cline" ? join(home, ".cline")
    : agent === "roo-code" ? join(vscodeUserDir(home, {}), "globalStorage", "rooveterinaryinc.roo-cline")
    : agent === "kilo-code" ? join(home, ".config", "kilo")
    : agent === "continue" ? join(home, ".continue", "mcpServers").replace(/[/\\]mcpServers$/, "")
    : dirname(fileOf(agent, home));
}

/** The bridge's entry each agent should end up with: its own shape, and the key named in its own syntax or not at all. */
const EXPECTED: Record<(typeof FILE_AGENTS)[number], { servers: string; entry: unknown }> = {
  "gemini-cli": { servers: "mcpServers", entry: { command: "eragon-context-mcp", args: ["--url", GW], env: { ERAGON_API_KEY: "${ERAGON_API_KEY}" } } },
  copilot: {
    servers: "mcpServers",
    entry: { type: "local", command: "eragon-context-mcp", args: ["--url", GW], env: { ERAGON_API_KEY: "${ERAGON_API_KEY}" }, tools: ["*"] },
  },
  cursor: { servers: "mcpServers", entry: { command: "eragon-context-mcp", args: ["--url", GW], env: { ERAGON_API_KEY: "${env:ERAGON_API_KEY}" } } },
  cline: { servers: "mcpServers", entry: { command: "eragon-context-mcp", args: ["--url", GW], env: { ERAGON_API_KEY: "${env:ERAGON_API_KEY}" } } },
  "roo-code": { servers: "mcpServers", entry: { command: "eragon-context-mcp", args: ["--url", GW], env: { ERAGON_API_KEY: "${env:ERAGON_API_KEY}" } } },
  // Kilo and Kimi Code pass their whole environment to the bridge and have no placeholder syntax.
  "kilo-code": { servers: "mcp", entry: { type: "local", command: ["eragon-context-mcp", "--url", GW], enabled: true } },
  "kimi-code": { servers: "mcpServers", entry: { command: "eragon-context-mcp", args: ["--url", GW] } },
  continue: { servers: "mcpServers", entry: { command: "eragon-context-mcp", args: ["--url", GW], env: { ERAGON_API_KEY: "${ERAGON_API_KEY}" } } },
};

describe("mcpFileConfig", () => {
  const entry = { command: "eragon-context-mcp", args: ["--url", GW] };

  it("adds the bridge and keeps every other server and setting", () => {
    const current = JSON.stringify({ theme: "dark", mcpServers: { github: { command: "gh-mcp" }, eragon: { command: "old" } } });
    const next = JSON.parse(mcpFileConfig(current, "settings.json", "mcpServers", entry));
    expect(next.theme).toBe("dark");
    expect(next.mcpServers.github).toEqual({ command: "gh-mcp" });
    expect(next.mcpServers.eragon).toEqual(entry);
  });

  it("gives the same file when run twice", () => {
    const once = mcpFileConfig('{"a":1}', "f.json", "mcpServers", entry);
    expect(mcpFileConfig(once, "f.json", "mcpServers", entry)).toBe(once);
  });

  it("starts a file that does not exist or is empty", () => {
    expect(JSON.parse(mcpFileConfig(undefined, "f.json", "amp.mcpServers", entry))).toEqual({ "amp.mcpServers": { eragon: entry } });
    expect(JSON.parse(mcpFileConfig("  \n", "f.json", "mcpServers", entry)).mcpServers.eragon).toEqual(entry);
  });

  it("refuses a servers value it does not know rather than replace it", () => {
    expect(() => mcpFileConfig('{"mcpServers":[{"name":"x"}]}', "f.json", "mcpServers", entry)).toThrow(/f\.json: "mcpServers" is not an object/);
  });

  it("refuses a file with comments, without quoting it, rather than drop them", () => {
    const withComment = '{\n  // my servers\n  "mcpServers": {"note": "private words"}\n}';
    const error = (() => {
      try {
        mcpFileConfig(withComment, "settings.json", "mcpServers", entry);
      } catch (thrown) {
        return thrown as Error;
      }
      return undefined;
    })();
    expect(error?.message).toMatch(/settings\.json is not plain JSON/);
    expect(error?.message).not.toContain("private words");
  });
});

describe("vscodeUserDir", () => {
  it("is VS Code's user folder on each platform", () => {
    expect(vscodeUserDir("/Users/a", {}, "darwin")).toBe(join("/Users/a", "Library", "Application Support", "Code", "User"));
    expect(vscodeUserDir("/home/a", {}, "linux")).toBe(join("/home/a", ".config", "Code", "User"));
    expect(vscodeUserDir("/home/a", { XDG_CONFIG_HOME: "/xdg" }, "linux")).toBe(join("/xdg", "Code", "User"));
    expect(vscodeUserDir("C:\\Users\\a", { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32"))
      .toBe(join("C:\\Users\\a\\AppData\\Roaming", "Code", "User"));
  });
});

describe("install, for agents that keep their servers in a file", () => {
  let home = "";
  afterEach(() => {
    if (home !== "") rmSync(home, { recursive: true, force: true });
    home = "";
  });

  /** A temp HOME with nothing on PATH but the system's own folders. */
  function sandbox(extra: Record<string, string> = {}) {
    home = mkdtempSync(join(tmpdir(), "eragon-install-more-"));
    return { HOME: home, PATH: "/usr/bin:/bin", ...extra };
  }

  it("lists every agent once, the original four first", () => {
    expect(AGENTS.slice(0, 4)).toEqual(["claude-code", "codex", "pi", "opencode"]);
    expect(new Set(AGENTS).size).toBe(AGENTS.length);
    expect(AGENTS.slice(4)).toEqual([...FILE_AGENTS]);
  });

  it.each(FILE_AGENTS)("writes %s's file in its shape, with no key in it, and keeps what was there", async (agent) => {
    const env = sandbox({ ERAGON_API_KEY: SECRET });
    const file = fileOf(agent, home);
    const { servers } = EXPECTED[agent];
    const before = `${JSON.stringify({ keep: true, [servers]: { other: { command: "other-mcp" } } }, null, 2)}\n`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, before);

    const [report] = await install({ agents: [agent], gatewayUrl: GW, model: undefined, env, dryRun: false });

    expect(report?.files).toEqual([file]);
    const written = readFileSync(file, "utf8");
    expect(written).not.toContain(SECRET);
    const config = JSON.parse(written);
    expect(config.keep).toBe(true);
    expect(config[servers].other).toEqual({ command: "other-mcp" });
    expect(config[servers].eragon).toEqual(EXPECTED[agent].entry);
    expect(readFileSync(`${file}.eragon-backup`, "utf8")).toBe(before);

    // A second run changes nothing.
    await install({ agents: [agent], gatewayUrl: GW, model: undefined, env, dryRun: false });
    expect(readFileSync(file, "utf8")).toBe(written);
  });

  it("finds each agent by its settings folder when its binary is not on PATH, and nothing in an empty home", async () => {
    const env = sandbox();
    expect(await install({ agents: "detect", gatewayUrl: GW, model: undefined, env, dryRun: true })).toEqual([]);
    for (const agent of FILE_AGENTS) mkdirSync(folderOf(agent, home), { recursive: true });
    const found = await install({ agents: "detect", gatewayUrl: GW, model: undefined, env, dryRun: true });
    expect(found.map((r) => r.agent)).toEqual([...FILE_AGENTS]);
    // A dry run writes nothing.
    for (const agent of FILE_AGENTS) expect(existsSync(fileOf(agent, home))).toBe(false);
  });

  it("finds an agent by its binary on PATH", async () => {
    const env = sandbox();
    const bin = join(home, "bin");
    mkdirSync(bin);
    for (const binary of ["gemini", "copilot", "cursor-agent", "cline", "kilo", "kimi", "cn"]) {
      writeFileSync(join(bin, binary), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, binary), 0o755);
    }
    const found = await install({ agents: "detect", gatewayUrl: GW, model: undefined, env: { ...env, PATH: `${bin}:${env.PATH}` }, dryRun: true });
    // Roo Code is an extension with no binary.
    expect(found.map((r) => r.agent)).toEqual(FILE_AGENTS.filter((agent) => agent !== "roo-code"));
  });

  it("follows each agent's own folder variables", async () => {
    const env = {
      ...sandbox(),
      COPILOT_HOME: join(home, "copilot-home"),
      CLINE_DIR: join(home, "cline-dir"),
      KIMI_CODE_HOME: join(home, "kimi-home"),
      CONTINUE_GLOBAL_DIR: join(home, "continue-dir"),
      XDG_CONFIG_HOME: join(home, "xdg"),
    };
    const reports = await install({ agents: ["copilot", "cline", "kimi-code", "continue", "kilo-code"], gatewayUrl: GW, model: undefined, env, dryRun: true });
    expect(Object.fromEntries(reports.map((r) => [r.agent, r.files[0]]))).toEqual({
      copilot: join(home, "copilot-home", "mcp-config.json"),
      cline: join(home, "cline-dir", "data", "settings", "cline_mcp_settings.json"),
      "kimi-code": join(home, "kimi-home", "mcp.json"),
      continue: join(home, "continue-dir", "mcpServers", "eragon.json"),
      "kilo-code": join(home, "xdg", "kilo", "kilo.json"),
    });
    const [cline] = await install({
      agents: ["cline"], gatewayUrl: GW, model: undefined, dryRun: true,
      env: { ...env, CLINE_DATA_DIR: join(home, "data-dir"), CLINE_MCP_SETTINGS_PATH: " " },
    });
    // A blank variable is unset, as Cline reads it.
    expect(cline?.files).toEqual([join(home, "data-dir", "settings", "cline_mcp_settings.json")]);
  });

  it("writes Kilo's entry into the config file Kilo reads, not a second one", async () => {
    const env = sandbox();
    const dir = join(home, ".config", "kilo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "opencode.json"), '{"model":"x"}\n');
    const [kilo] = await install({ agents: ["kilo-code"], gatewayUrl: GW, model: undefined, env, dryRun: false });
    expect(kilo?.files).toEqual([join(dir, "opencode.json")]);
    expect(JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8"))).toMatchObject({ model: "x", mcp: { eragon: { type: "local" } } });
    expect(existsSync(join(dir, "kilo.json"))).toBe(false);
  });

  it("leaves a file with comments as it was", async () => {
    const env = sandbox();
    const file = fileOf("gemini-cli", home);
    mkdirSync(dirname(file), { recursive: true });
    const before = '{\n  // mine\n  "theme": "dark"\n}\n';
    writeFileSync(file, before);
    await expect(install({ agents: ["gemini-cli"], gatewayUrl: GW, model: undefined, env, dryRun: false })).rejects.toThrow(/not plain JSON/);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(`${file}.eragon-backup`)).toBe(false);
  });

  it("tells the person what each agent still needs", async () => {
    const env = sandbox();
    const reports = await install({ agents: [...FILE_AGENTS], gatewayUrl: GW, model: undefined, env, dryRun: true });
    const notes = Object.fromEntries(reports.map((r) => [r.agent, r.notes.join(" ")])) as Record<Agent, string>;
    for (const agent of FILE_AGENTS) expect(notes[agent]).toContain("ERAGON_API_KEY");
    expect(notes["gemini-cli"]).toContain("trusted folder");
    expect(notes.cline).toContain("Cline CLI");
  });

  it("takes the new agents by name on the command line", () => {
    const env = sandbox();
    const out = execFileSync(process.execPath, [fileURLToPath(new URL("../bin/eragon-context-mcp.mjs", import.meta.url)), "install", "--agent", "gemini-cli", "--agent", "kimi-code", "--url", GW], {
      encoding: "utf8",
      env,
    });
    expect(out).toContain("gemini-cli: configured");
    expect(out).toContain("kimi-code: configured");
    expect(JSON.parse(readFileSync(fileOf("kimi-code", home), "utf8")).mcpServers.eragon.args).toEqual(["--url", GW]);
  });
});
