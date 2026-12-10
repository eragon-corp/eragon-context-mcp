import { describe, expect, it } from "vitest";

import { resolveConfig } from "../src/cli.js";

describe("resolveConfig", () => {
  it("uses Claude Code's existing Gateway environment without storing another secret", () => {
    expect(
      resolveConfig([], {
        ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
        ANTHROPIC_API_KEY: "test-token",
      }),
    ).toEqual({
      ok: true,
      gatewayUrl: "https://s.eragon.ai/gw",
      token: "test-token",
    });
  });

  it("lets an explicit URL override the model Gateway URL", () => {
    expect(
      resolveConfig(["--url", "https://preview.s.eragon.ai/gw"], {
        ERAGON_GATEWAY_URL: "https://s.eragon.ai/gw",
        ERAGON_API_KEY: "test-token",
      }),
    ).toEqual({
      ok: true,
      gatewayUrl: "https://preview.s.eragon.ai/gw",
      token: "test-token",
    });
  });

  it("uses the key the Connect page gives Claude Code in ANTHROPIC_AUTH_TOKEN", () => {
    expect(
      resolveConfig([], {
        ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
        ANTHROPIC_AUTH_TOKEN: "model-key",
      }),
    ).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "model-key" });
  });

  it("refuses to save Memory under a different key than the model calls use", () => {
    const resolved = resolveConfig([], {
      ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
      ANTHROPIC_AUTH_TOKEN: "new-model-key",
      ERAGON_API_KEY: "old-memory-key",
    });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.error).toContain("ERAGON_API_KEY");
      expect(resolved.error).not.toContain("old-memory-key");
      expect(resolved.error).not.toContain("new-model-key");
    }
  });

  it("checks the key Claude Code sends, which is ANTHROPIC_API_KEY when both are set", () => {
    expect(
      resolveConfig([], {
        ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
        ANTHROPIC_API_KEY: "model-key",
        ANTHROPIC_AUTH_TOKEN: "unused-token",
        ERAGON_API_KEY: "model-key",
      }),
    ).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "model-key" });
  });

  it("accepts ERAGON_API_KEY beside the same model key", () => {
    expect(
      resolveConfig([], {
        ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
        ANTHROPIC_AUTH_TOKEN: "one-key",
        ERAGON_API_KEY: "one-key",
      }),
    ).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "one-key" });
  });

  it("marks a bridge Eragon Flux's launcher started, and only that one", () => {
    expect(resolveConfig(["--url", "https://s.eragon.ai/gw"], { ERAGON_API_KEY: "esk_flux", ERAGON_FLUX_LAUNCH: "1" }))
      .toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "esk_flux", fluxLaunch: true });
    for (const value of [undefined, "", "0", "true"]) {
      expect(resolveConfig(["--url", "https://s.eragon.ai/gw"], { ERAGON_API_KEY: "esk_flux", ...(value === undefined ? {} : { ERAGON_FLUX_LAUNCH: value }) }))
        .toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "esk_flux" });
    }
  });

  it("uses a Client Link as its own key, whatever model key the agent runs with (ERA-5056)", () => {
    expect(
      resolveConfig([], {
        ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
        ANTHROPIC_AUTH_TOKEN: "flux-model-key",
        ERAGON_API_KEY: "some-other-key",
        ERAGON_CLIENT_LINK: "  client-link  ",
      }),
    ).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "client-link" });
    // Without Flux: a Claude.ai login sets no model key at all.
    expect(
      resolveConfig(["--url", "https://s.eragon.ai/gw"], { ERAGON_CLIENT_LINK: "client-link" }),
    ).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "client-link" });
  });

  it("an empty ERAGON_CLIENT_LINK is not a link: the keys are compared as before", () => {
    const resolved = resolveConfig([], {
      ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
      ANTHROPIC_AUTH_TOKEN: "new-model-key",
      ERAGON_API_KEY: "old-memory-key",
      ERAGON_CLIENT_LINK: " ",
    });
    expect(resolved.ok).toBe(false);
  });

  it("does not compare keys when model calls do not go through a base URL", () => {
    expect(
      resolveConfig(["--url", "https://s.eragon.ai/gw"], {
        ANTHROPIC_API_KEY: "anthropic-direct-key",
        ERAGON_API_KEY: "memory-key",
      }),
    ).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "memory-key" });
  });

  it("keeps the explicit execution key separate from the Client Link and model key", () => {
    expect(resolveConfig([], {
      ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
      ANTHROPIC_AUTH_TOKEN: "model-key",
      ERAGON_CLIENT_LINK: "context-link",
      ERAGON_WORKER_API_KEY: " execution-key ",
    })).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "context-link", workerToken: "execution-key" });
  });

  it("starts execution-only without lending the execution key to Context", () => {
    expect(resolveConfig(["--url", "https://s.eragon.ai/gw"], {
      ERAGON_WORKER_API_KEY: "execution-key",
    })).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", workerToken: "execution-key" });
  });

  it("does not use Context or model credentials as execution fallback", () => {
    expect(resolveConfig([], {
      ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
      ANTHROPIC_AUTH_TOKEN: "model-key",
      ERAGON_CLIENT_LINK: "context-link",
      ERAGON_WORKER_API_KEY: " ",
    })).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "context-link" });
  });

  it("preserves a workers-only launcher's Context opt-out despite saved Context and model keys", () => {
    expect(resolveConfig([], {
      ANTHROPIC_BASE_URL: "https://s.eragon.ai/gw",
      ANTHROPIC_AUTH_TOKEN: "model-key",
      ERAGON_API_KEY: "stale-context-key",
      ERAGON_CLIENT_LINK: "context-link",
      ERAGON_WORKER_API_KEY: "execution-key",
      ERAGON_CONTEXT_DISABLED: "1",
    })).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", workerToken: "execution-key", contextDisabled: true });
  });

  it("requires an execution key when Context is disabled instead of borrowing a Context credential", () => {
    const resolved = resolveConfig(["--url", "https://s.eragon.ai/gw"], {
      ERAGON_API_KEY: "context-key",
      ERAGON_CONTEXT_DISABLED: "1",
    });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.error).toContain("ERAGON_WORKER_API_KEY");
  });
});
