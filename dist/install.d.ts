export declare const AGENTS: readonly ["claude-code", "codex", "pi", "opencode", "gemini-cli", "copilot", "cursor", "cline", "roo-code", "kilo-code", "kimi-code", "continue"];
export type Agent = (typeof AGENTS)[number];
type JsonObject = Record<string, unknown>;
/**
 * Codex's config.toml with exactly one `[mcp_servers.eragon]` table.
 *
 * Codex starts MCP servers with a filtered environment and forwards only the
 * variables an entry names in `env_vars`, so the key is named there and never
 * written. An earlier eragon table and its subtables are removed first: a
 * second `[mcp_servers.eragon]` table makes the whole file unparseable. An
 * entry written as an inline table or dotted key is refused rather than
 * guessed at.
 */
export declare function codexConfig(current: string, gatewayUrl: string): string;
/**
 * Pi's mcp.json with the bridge declared directly. Pi's default exposure,
 * codemode, hides MCP tools until a script searches for them; on the PR
 * preview that cost a correction three attempts, and direct exposure took one.
 */
export declare function piMcpConfig(current: string | undefined, gatewayUrl: string): string;
/** Pi's models.json with an Eragon provider that speaks Anthropic Messages through the Gateway. */
export declare function piModelsConfig(current: string | undefined, gatewayUrl: string, model: string): string;
/**
 * OpenCode's opencode.json with the bridge, and an `eragon` provider when a
 * model is named. Its own provider, not an override of `anthropic`, so the
 * person's direct Anthropic setup keeps working.
 */
export declare function opencodeConfig(current: string | undefined, gatewayUrl: string, model: string | undefined): string;
/**
 * A harness's MCP file with the bridge under `servers`, keeping every other
 * server and setting. A `servers` value that is not an object is refused
 * rather than replaced: it is the person's, in a shape this does not know.
 */
export declare function mcpFileConfig(current: string | undefined, file: string, servers: string, entry: JsonObject): string;
export type InstallEnvironment = Record<string, string | undefined>;
/** VS Code's user folder, where an extension's global storage lives. */
export declare function vscodeUserDir(home: string, env: InstallEnvironment, platform?: NodeJS.Platform): string;
export type InstallReport = {
    agent: Agent;
    /** Files written, or that a dry run would write. */
    files: string[];
    /** Commands run, or that a dry run would run. */
    commands: string[];
    /** What the person still has to do or know. */
    notes: string[];
};
/**
 * Configures each requested agent, or with `"detect"` each one whose binary
 * is on PATH, in the order of AGENTS. A dry run reports what it would do and
 * changes nothing.
 */
export declare function install(options: {
    agents: readonly Agent[] | "detect";
    gatewayUrl: string;
    model: string | undefined;
    env: InstallEnvironment;
    dryRun: boolean;
}): Promise<InstallReport[]>;
export {};
//# sourceMappingURL=install.d.ts.map