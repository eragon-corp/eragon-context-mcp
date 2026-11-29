import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { addAbortSignal } from "node:stream";
import { requestGateway } from "./client.js";
const MAX_RECALL_TEXT_BYTES = 16 * 1024;
export const RECALL_EVENT = "UserPromptSubmit";
/** The timeout written into each client's hook entry. The client kills the hook then and reports an error. */
export const RECALL_TIMEOUT_SECONDS = 5;
/**
 * The hook's own deadline, in milliseconds from process start. The client
 * counts its timeout from spawn, so the hook finishes with time to spare and
 * a slow Gateway costs one silent turn without recall instead of a timeout error.
 */
export const RECALL_DEADLINE_MS = 2500;
/** Milliseconds left before the hook's own deadline. `performance.now()` counts from process start. */
export function recallTimeLeft() {
    return Math.max(0, Math.floor(RECALL_DEADLINE_MS - performance.now()));
}
/**
 * The text to add to the conversation, from a recall reply. The Gateway replies
 * `{ text, count, status }`; any 2xx with non-blank string `text` is a recall.
 */
export function recalledText(status, body) {
    if (status < 200 || status >= 300)
        return undefined;
    if (body === null || typeof body !== "object" || Array.isArray(body))
        return undefined;
    const { text } = body;
    return typeof text === "string" && text.trim() !== "" ? text : undefined;
}
export async function runRecallHook(config) {
    try {
        const left = recallTimeLeft();
        const deadline = performance.now() + left;
        const signal = AbortSignal.timeout(left);
        let input = "";
        for await (const chunk of addAbortSignal(signal, process.stdin.setEncoding("utf8"))) {
            input += chunk;
        }
        const event = JSON.parse(input);
        if (typeof event?.prompt !== "string" || event.prompt.trim() === "")
            return;
        if (event.hook_event_name !== undefined && event.hook_event_name !== RECALL_EVENT)
            return;
        if (performance.now() >= deadline)
            return;
        const response = await requestGateway({
            ...config,
            path: "/v1/memory/recall",
            body: { query: event.prompt },
            signal,
        });
        const text = recalledText(response.status, response.body);
        if (text === undefined || Buffer.byteLength(text, "utf8") > MAX_RECALL_TEXT_BYTES)
            return;
        const output = JSON.stringify({
            hookSpecificOutput: { hookEventName: RECALL_EVENT, additionalContext: text },
        });
        if (performance.now() < deadline)
            process.stdout.write(`${output}\n`);
    }
    catch {
        // Recall is optional. Invalid input, cancelled I/O and network errors are silent.
    }
}
/** Keep DNS and its libuv pool in a process that can be killed at the deadline. */
export async function superviseRecallHook(args) {
    const left = recallTimeLeft();
    if (left <= 0)
        return;
    const child = spawn(process.execPath, [fileURLToPath(new URL("./recall-worker.js", import.meta.url)), ...args], {
        stdio: ["inherit", "pipe", "ignore", "ipc"],
        windowsHide: true,
    });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    const timeout = setTimeout(() => child.kill("SIGKILL"), recallTimeLeft());
    const code = await new Promise((resolve) => {
        child.once("error", () => resolve(null));
        child.once("close", resolve);
    });
    clearTimeout(timeout);
    if (code === 0 && recallTimeLeft() > 0 && output !== "")
        process.stdout.write(output);
}
//# sourceMappingURL=recall-hook.js.map