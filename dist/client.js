import { VERSION } from "./version.js";
export async function requestGateway({ gatewayUrl, token, path, method = "POST", body, fetchImpl = fetch, signal, }) {
    const base = gatewayUrl.replace(/\/+$/, "");
    const response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
            accept: "application/json",
            authorization: `Bearer ${token}`,
            ...(method === "POST" ? { "content-type": "application/json" } : {}),
            "user-agent": `eragon-context-mcp/${VERSION}`,
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        ...(signal === undefined ? {} : { signal }),
    });
    const text = await response.text();
    if (text === "")
        return { status: response.status, body: null };
    try {
        return { status: response.status, body: JSON.parse(text) };
    }
    catch {
        return { status: response.status, body: text };
    }
}
//# sourceMappingURL=client.js.map