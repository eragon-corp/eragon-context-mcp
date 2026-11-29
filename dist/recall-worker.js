import { resolveConfig } from "./cli.js";
import { runRecallHook } from "./recall-hook.js";
const config = resolveConfig(process.argv.slice(2));
if (config.ok)
    await runRecallHook(config);
//# sourceMappingURL=recall-worker.js.map