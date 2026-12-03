import { readLink } from "./link-store.js";
type ConfigEnvironment = Partial<Record<"ERAGON_GATEWAY_URL" | "ANTHROPIC_BASE_URL" | "ERAGON_API_KEY" | "ERAGON_CLIENT_LINK" | "ANTHROPIC_API_KEY" | "ANTHROPIC_AUTH_TOKEN", string>>;
export type ResolvedConfig = {
    ok: true;
    gatewayUrl: string;
    token: string;
} | {
    ok: false;
    error: string;
};
export declare function resolveConfig(argv: string[], environment?: ConfigEnvironment): ResolvedConfig;
/** What a link reaches, for the person: its Memory and its apps. */
export declare function describeLink(link: {
    memory: {
        read: boolean;
        write: boolean;
    };
    apps: string[];
}): string;
/**
 * `--linked`: the bridge speaks with the Client Link `link` saved for its
 * Eragon, read from the system's secret store at start. No key is taken from
 * the environment, so the agent's model login is never compared or used.
 */
export declare function resolveLinkedConfig(argv: string[], environment: NodeJS.ProcessEnv, read?: typeof readLink): Promise<ResolvedConfig>;
export declare function main(argv?: string[]): Promise<number>;
export {};
//# sourceMappingURL=cli.d.ts.map