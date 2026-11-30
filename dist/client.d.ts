export type GatewayResponse = {
    status: number;
    body: unknown;
};
export type GatewayRequest = {
    gatewayUrl: string;
    token: string;
    path: string;
    /** Absent: POST. A GET sends no body. */
    method?: "GET" | "POST";
    body?: unknown;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
};
export declare function requestGateway({ gatewayUrl, token, path, method, body, fetchImpl, signal, }: GatewayRequest): Promise<GatewayResponse>;
//# sourceMappingURL=client.d.ts.map