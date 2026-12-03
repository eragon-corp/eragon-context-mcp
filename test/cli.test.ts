import { describe, expect, it } from "vitest";

import { describeLink, resolveConfig, resolveLinkedConfig } from "../src/cli.js";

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
});

describe("resolveLinkedConfig", () => {
  it("speaks with the link saved for its Eragon and ignores every key in the environment", async () => {
    const seen: string[] = [];
    const resolved = await resolveLinkedConfig(["--url", "https://s.eragon.ai/gw", "--linked"], {
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      ANTHROPIC_API_KEY: "claude-ai-key",
      ERAGON_API_KEY: "some-other-key",
    }, async (origin) => { seen.push(origin); return "esk_savedlink123"; });
    expect(seen).toEqual(["https://s.eragon.ai"]);
    expect(resolved).toEqual({ ok: true, gatewayUrl: "https://s.eragon.ai/gw", token: "esk_savedlink123" });
  });

  it("tells the person how to link when nothing is saved", async () => {
    const resolved = await resolveLinkedConfig(["--url", "https://s.eragon.ai/gw", "--linked"], {}, async () => null);
    expect(resolved).toEqual({ ok: false, error: "This machine is not linked to https://s.eragon.ai. Run: eragon-context-mcp link --url https://s.eragon.ai" });
  });
});

describe("describeLink", () => {
  it("names what a link reaches", () => {
    expect(describeLink({ memory: { read: true, write: true }, apps: ["linear", "slack"] })).toBe("your Memory, linear, and slack");
    expect(describeLink({ memory: { read: false, write: false }, apps: ["*"] })).toBe("every app you connected");
  });
});
