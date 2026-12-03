/**
 * `eragon-context-mcp link`: one device flow that asks Eragon for a Client
 * Link and nothing else (docs/gateway-connectors.md, "Client Links"). No
 * sign-in, no Gateway key, no model login: the coding agent keeps whichever
 * it has. The person approves in the browser, choosing Memory and the apps;
 * this polls until the link is handed over, once.
 */
import { spawn } from "node:child_process";

export type MintedLink = {
  id: string;
  name: string;
  token: string;
  expiresAt: string;
  memory: { read: boolean; write: boolean };
  apps: string[];
};

type StartAnswer = {
  deviceCode: string;
  userCode: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
  link?: boolean;
};

type PollAnswer =
  | { status: "pending" | "denied" | "expired" | "unknown" }
  | { status: "slow_down"; interval?: number }
  | { status: "issued"; clientLink?: MintedLink };

export type LinkFlowOptions = {
  origin: string;
  label: string;
  fetch?: typeof fetch;
  /** Told the code and the page; prints by default. */
  show: (message: string) => void;
  openBrowser?: (url: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export class LinkRefused extends Error {}

async function postJson<T>(fetcher: typeof fetch, url: string, body: unknown): Promise<{ status: number; body: T | undefined }> {
  const response = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let parsed: T | undefined;
  try {
    parsed = text === "" ? undefined : (JSON.parse(text) as T);
  } catch {
    parsed = undefined;
  }
  return { status: response.status, body: parsed };
}

/** Opens the approval page in the person's browser, quietly doing nothing where there is none. */
export function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  try {
    const child = spawn(command, args as string[], { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // No browser here: the printed link is enough.
  }
}

export async function linkThroughDevice(options: LinkFlowOptions): Promise<MintedLink> {
  const fetcher = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;

  const started = await postJson<StartAnswer & { error?: string }>(fetcher, `${options.origin}/v1/auth/device/start`, {
    label: options.label,
    link: true,
  });
  if (started.status !== 200 || started.body === undefined) {
    throw new LinkRefused(
      started.status === 400 || started.status === 404
        ? "This Eragon cannot link coding agents yet. Ask an administrator to update it."
        : `Eragon did not start the link (HTTP ${started.status}${started.body?.error ? `: ${started.body.error}` : ""}).`,
    );
  }
  const start = started.body;
  // A server from before answers a plain sign-in, which would hand over nothing usable.
  if (start.link !== true) throw new LinkRefused("This Eragon cannot link coding agents yet. Ask an administrator to update it.");

  options.show(`Approve this link in your browser:\n\n  ${start.verificationUriComplete}\n\nCode: ${start.userCode}\n`);
  options.openBrowser?.(start.verificationUriComplete);

  const deadline = now() + start.expiresIn * 1_000;
  let interval = Math.max(start.interval, 1) * 1_000;
  while (now() < deadline) {
    await sleep(interval);
    const polled = await postJson<PollAnswer>(fetcher, `${options.origin}/v1/auth/device/token`, { deviceCode: start.deviceCode });
    const answer = polled.body;
    if (polled.status >= 500 || answer === undefined) continue;
    switch (answer.status) {
      case "pending":
        continue;
      case "slow_down":
        interval = Math.max(interval + 1_000, (answer.interval ?? 0) * 1_000);
        continue;
      case "issued":
        if (answer.clientLink === undefined) throw new LinkRefused("Eragon approved the request but handed over no link. Run link again.");
        return answer.clientLink;
      case "denied":
        throw new LinkRefused("The link was denied in the browser. Nothing was saved.");
      case "expired":
        throw new LinkRefused("The code expired before it was approved. Run link again.");
      case "unknown":
        throw new LinkRefused("Eragon no longer knows this code. Run link again.");
    }
  }
  throw new LinkRefused("The code expired before it was approved. Run link again.");
}
