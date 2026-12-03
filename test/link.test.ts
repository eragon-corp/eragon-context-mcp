import { describe, expect, it } from "vitest";

import { LinkRefused, linkThroughDevice } from "../src/link.js";

const ORIGIN = "https://acme.s.eragon.ai";
const minted = {
  id: "key_1", name: "Coding agents on host", token: "esk_linktoken123", expiresAt: "2027-03-01T00:00:00.000Z",
  memory: { read: true, write: true }, apps: ["linear"],
};

function fakeEragon(answers: Array<{ status: number; body: unknown }>, start: unknown = {
  deviceCode: "edc_x", userCode: "ABCD-EFGH", verificationUriComplete: `${ORIGIN}/cli?code=ABCD-EFGH`,
  expiresIn: 900, interval: 5, link: true, connectors: true,
}) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    const answer = url.endsWith("/start") ? { status: 200, body: start } : answers.shift() ?? { status: 200, body: { status: "pending" } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as typeof fetch;
  return { fetcher, calls };
}

const run = (fetcher: typeof fetch, shown: string[] = []) => {
  let clock = 0;
  return linkThroughDevice({
    origin: ORIGIN, label: "Coding agents on host", fetch: fetcher, show: (m) => shown.push(m),
    sleep: async (ms) => { clock += ms; }, now: () => clock,
  });
};

describe("linkThroughDevice", () => {
  it("asks for a link alone, shows the code, and returns the link once it is approved", async () => {
    const { fetcher, calls } = fakeEragon([
      { status: 200, body: { status: "pending" } },
      { status: 200, body: { status: "slow_down", interval: 10 } },
      { status: 200, body: { status: "issued", clientLink: minted } },
    ]);
    const shown: string[] = [];
    await expect(run(fetcher, shown)).resolves.toEqual(minted);
    expect(calls[0]).toEqual({ url: `${ORIGIN}/v1/auth/device/start`, body: { label: "Coding agents on host", link: true } });
    expect(calls.slice(1).every((call) => call.url === `${ORIGIN}/v1/auth/device/token`)).toBe(true);
    expect(shown.join("\n")).toContain("ABCD-EFGH");
  });

  it("refuses a server that answers a plain sign-in instead of a link", async () => {
    const { fetcher } = fakeEragon([], { deviceCode: "edc_x", userCode: "A", verificationUriComplete: "x", expiresIn: 900, interval: 5 });
    await expect(run(fetcher)).rejects.toThrow(/cannot link coding agents yet/);
  });

  it("says so when the person denies it, or the code expires", async () => {
    await expect(run(fakeEragon([{ status: 200, body: { status: "denied" } }]).fetcher)).rejects.toBeInstanceOf(LinkRefused);
    await expect(run(fakeEragon([{ status: 200, body: { status: "expired" } }]).fetcher)).rejects.toThrow(/expired/);
  });

  it("keeps polling through a server error", async () => {
    const { fetcher } = fakeEragon([
      { status: 503, body: { error: "busy" } },
      { status: 200, body: { status: "issued", clientLink: minted } },
    ]);
    await expect(run(fetcher)).resolves.toEqual(minted);
  });
});
