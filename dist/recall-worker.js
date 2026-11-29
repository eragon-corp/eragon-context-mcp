import { resolveConfig } from "./cli.js";
import { runRecallHook } from "./recall-hook.js";
// The host can kill just the supervisor while native DNS is still pending.
// Watch the private IPC channel without keeping successful workers alive.
if (process.channel !== null && process.channel !== undefined) {
    process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));
    process.channel.unref();
}
const config = resolveConfig(process.argv.slice(2));
if (config.ok)
    await runRecallHook(config);
//# sourceMappingURL=recall-worker.js.map