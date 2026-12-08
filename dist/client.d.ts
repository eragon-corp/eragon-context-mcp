export type GatewayResponse = {
    status: number;
    body: unknown;
    retryAfterSeconds?: number;
};
export type GatewayRequest = {
    gatewayUrl: string;
    token: string;
    path: string;
    /** Absent: POST. A GET sends no body. */
    method?: "GET" | "POST";
    body?: unknown;
    fetchImpl?: typeof fetch;
    /** The caller's own abort. With `timeoutMs` too, whichever comes first ends the request. */
    signal?: AbortSignal;
    timeoutMs?: number;
    maxResponseBytes?: number;
    responseType?: "text";
    retryOnNetworkError?: boolean;
};
export declare function requestGateway({ gatewayUrl, token, path, method, body, fetchImpl, signal, timeoutMs, maxResponseBytes, responseType, retryOnNetworkError, }: GatewayRequest): Promise<GatewayResponse>;
//# sourceMappingURL=client.d.ts.map