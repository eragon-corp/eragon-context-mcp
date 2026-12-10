type ConfigEnvironment = Partial<Record<"ERAGON_GATEWAY_URL" | "ANTHROPIC_BASE_URL" | "ERAGON_API_KEY" | "ERAGON_CLIENT_LINK" | "ERAGON_WORKER_API_KEY" | "ERAGON_CONTEXT_DISABLED" | "ERAGON_FLUX_LAUNCH" | "ANTHROPIC_API_KEY" | "ANTHROPIC_AUTH_TOKEN", string>>;
export type ResolvedConfig = {
    ok: true;
    gatewayUrl: string;
    token?: string;
    workerToken?: string;
    contextDisabled?: true;
    fluxLaunch?: true;
} | {
    ok: false;
    error: string;
};
export declare function resolveConfig(argv: string[], environment?: ConfigEnvironment): ResolvedConfig;
export declare function main(argv?: string[]): Promise<number>;
export {};
//# sourceMappingURL=cli.d.ts.map