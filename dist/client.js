import { VERSION } from "./version.js";
function retryAfterSeconds(header) {
    if (!header)
        return undefined;
    const seconds = /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
    return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}
export async function requestGateway({ gatewayUrl, token, path, method = "POST", body, fetchImpl = fetch, signal, timeoutMs, maxResponseBytes, responseType, retryOnNetworkError = false, }) {
    if (timeoutMs !== undefined && timeoutMs <= 0)
        throw new Error("Eragon request timed out.");
    const base = gatewayUrl.replace(/\/+$/, "");
    const url = `${base}${path}`;
    const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    const abort = signal !== undefined && timeout !== undefined ? AbortSignal.any([signal, timeout]) : signal ?? timeout;
    const init = {
        method,
        headers: {
            accept: responseType === "text" ? "text/plain, application/json" : "application/json",
            authorization: `Bearer ${token}`,
            ...(method === "POST" ? { "content-type": "application/json" } : {}),
            "user-agent": `eragon-context-mcp/${VERSION}`,
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        ...(abort === undefined ? {} : { signal: abort }),
    };
    let response;
    try {
        response = await fetchImpl(url, init);
    }
    catch (error) {
        // Node fetch reports a transport failure this way before any response headers.
        if (!retryOnNetworkError || init.signal?.aborted || !(error instanceof TypeError) || error.message !== "fetch failed") {
            throw error;
        }
        response = await fetchImpl(url, init);
    }
    let text;
    if (maxResponseBytes === undefined) {
        text = await response.text();
    }
    else {
        const chunks = [];
        let bytes = 0;
        const reader = response.body?.getReader();
        if (reader !== undefined) {
            while (true) {
                const chunk = await reader.read();
                if (chunk.done)
                    break;
                bytes += chunk.value.byteLength;
                if (bytes > maxResponseBytes) {
                    await reader.cancel().catch(() => undefined);
                    throw new Error("Eragon response exceeds the byte limit.");
                }
                chunks.push(chunk.value);
            }
        }
        text = Buffer.concat(chunks).toString("utf8");
    }
    const retryAfter = retryAfterSeconds(response.headers?.get("retry-after"));
    const result = { status: response.status, ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }) };
    if (responseType === "text" && response.status === 200)
        return { ...result, body: text };
    if (text === "")
        return { ...result, body: null };
    try {
        return { ...result, body: JSON.parse(text) };
    }
    catch {
        return { ...result, body: text };
    }
}
//# sourceMappingURL=client.js.map