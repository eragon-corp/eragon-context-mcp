/**
 * Where a Client Link lives on this machine: the system's own secret store,
 * never a file a coding agent reads, a shell profile or an argument list.
 *
 * - macOS: the login keychain, through `/usr/bin/security -i`, the link on
 *   stdin so `ps` never shows it.
 * - Linux: the Secret Service through `secret-tool`, which reads stdin.
 * - Windows: DPAPI through Windows PowerShell, encrypted to this user.
 * - Otherwise, or when the store above is unavailable: a file only this
 *   user can read, with a warning saying so.
 *
 * One link per Eragon, named by a digest of its origin, so two Eragons
 * never share an item. The bridge reads it at start (`--linked`); no MCP
 * configuration ever holds it.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type LinkStoreKind = "macos-keychain" | "secret-service" | "windows-dpapi" | "file";

export type RunResult = { code: number; stdout: string; stderr: string };
export type Runner = (command: string, args: string[], input?: string) => Promise<RunResult>;

export const SERVICE = "eragon-context-mcp";
const SECURITY = "/usr/bin/security";
const NOT_FOUND_IN_KEYCHAIN = 44;

/** A Client Link as Eragon issues one; anything else is refused before it is stored. */
export const LINK_SHAPE = /^esk_[A-Za-z0-9_-]{8,200}$/;

/** The Eragon a URL names, with or without its `/gw` path: `https://acme.s.eragon.ai`. */
export function eragonOrigin(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("The Eragon URL must use HTTPS or HTTP.");
  return parsed.origin;
}

export const linkAccount = (origin: string): string =>
  `link:${createHash("sha256").update(eragonOrigin(origin)).digest("hex").slice(0, 32)}`;

export const runProcess: Runner = (command, args, input) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", (error: NodeJS.ErrnoException) =>
      resolve({ code: error.code === "ENOENT" ? 127 : 1, stdout, stderr: stderr || error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input ?? "");
  });

export interface LinkStore {
  kind: LinkStoreKind;
  /** Where the link is, for a message. */
  where: string;
  save(link: string): Promise<void>;
  read(): Promise<string | null>;
  /** True when there was something to remove. */
  remove(): Promise<boolean>;
}

/** `security -i` splits on spaces and honours double quotes; a value with a quote or newline cannot pass safely. */
const securityWord = (value: string): string => {
  if (/["\\\n\r]/.test(value)) throw new Error("cannot pass this value to the keychain");
  return `"${value}"`;
};

function macosKeychain(run: Runner, origin: string): LinkStore {
  const account = linkAccount(origin);
  const item = ["-a", account, "-s", SERVICE];
  return {
    kind: "macos-keychain",
    where: "the login keychain",
    async save(link) {
      const line = `add-generic-password -U -a ${securityWord(account)} -s ${securityWord(SERVICE)} -l ${securityWord(`Eragon link for ${origin}`)} -w ${securityWord(link)}\n`;
      const result = await run(SECURITY, ["-i"], line);
      // `security -i` reports a failed command on stderr and still exits 0.
      if (result.code !== 0 || result.stderr.trim() !== "") {
        throw new Error(`Could not save the link in the keychain: ${result.stderr.trim().replaceAll(link, "[redacted]") || `exit ${result.code}`}`);
      }
    },
    async read() {
      const result = await run(SECURITY, ["find-generic-password", ...item, "-w"]);
      if (result.code === NOT_FOUND_IN_KEYCHAIN) return null;
      if (result.code !== 0) throw new Error(`Could not read the link from the keychain: ${result.stderr.trim() || `exit ${result.code}`}`);
      return result.stdout.trim() || null;
    },
    async remove() {
      const result = await run(SECURITY, ["delete-generic-password", ...item]);
      if (result.code === NOT_FOUND_IN_KEYCHAIN) return false;
      if (result.code !== 0) throw new Error(`Could not remove the link from the keychain: ${result.stderr.trim() || `exit ${result.code}`}`);
      return true;
    },
  };
}

function secretService(run: Runner, origin: string): LinkStore {
  const attributes = ["service", SERVICE, "account", linkAccount(origin)];
  return {
    kind: "secret-service",
    where: "the Secret Service keyring",
    async save(link) {
      const result = await run("secret-tool", ["store", `--label=Eragon link for ${origin}`, ...attributes], link);
      if (result.code !== 0) throw new Error(`secret-tool could not save the link: ${result.stderr.trim() || `exit ${result.code}`}`);
    },
    async read() {
      const result = await run("secret-tool", ["lookup", ...attributes]);
      // `lookup` exits 1 with nothing on stdout when there is no such item.
      if (result.code !== 0) return null;
      return result.stdout.trim() || null;
    },
    async remove() {
      const had = (await this.read()) !== null;
      const result = await run("secret-tool", ["clear", ...attributes]);
      if (result.code !== 0 && had) throw new Error(`secret-tool could not remove the link: ${result.stderr.trim() || `exit ${result.code}`}`);
      return had;
    },
  };
}

const powershell = (script: string) => ["-NoProfile", "-NonInteractive", "-Command", script];
const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const DPAPI_PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Security",
  "$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser",
];

function windowsDpapi(run: Runner, file: string): LinkStore {
  return {
    kind: "windows-dpapi",
    where: file,
    async save(link) {
      const script = [
        ...DPAPI_PRELUDE,
        "$link = [Console]::In.ReadToEnd().Trim()",
        "$blob = [System.Security.Cryptography.ProtectedData]::Protect([System.Text.Encoding]::UTF8.GetBytes($link), $null, $scope)",
        `New-Item -ItemType Directory -Force -Path (Split-Path -Parent ${psQuote(file)}) | Out-Null`,
        `[System.IO.File]::WriteAllText(${psQuote(`${file}.tmp`)}, [Convert]::ToBase64String($blob), (New-Object System.Text.UTF8Encoding $false))`,
        `Move-Item -LiteralPath ${psQuote(`${file}.tmp`)} -Destination ${psQuote(file)} -Force`,
      ].join("\n");
      const result = await run("powershell.exe", powershell(script), link);
      if (result.code !== 0) throw new Error(`Could not protect the link with DPAPI: ${result.stderr.trim() || `exit ${result.code}`}`);
    },
    async read() {
      if (readIfThere(file) === null) return null;
      const script = [
        ...DPAPI_PRELUDE,
        `$blob = [Convert]::FromBase64String([System.IO.File]::ReadAllText(${psQuote(file)}).Trim())`,
        "$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, $scope)",
        "[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($bytes))",
      ].join("\n");
      const result = await run("powershell.exe", powershell(script));
      if (result.code !== 0) throw new Error(`Could not read the link with DPAPI: ${result.stderr.trim() || `exit ${result.code}`}`);
      return result.stdout.trim() || null;
    },
    async remove() {
      return removeIfThere(file);
    },
  };
}

function readIfThere(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function removeIfThere(path: string): boolean {
  const had = readIfThere(path) !== null;
  rmSync(path, { force: true });
  return had;
}

function privateFile(file: string): LinkStore {
  return {
    kind: "file",
    where: file,
    async save(link) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const staged = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(staged, `${link}\n`, { mode: 0o600, flag: "wx" });
        chmodSync(staged, 0o600);
        renameSync(staged, file);
      } finally {
        rmSync(staged, { force: true });
      }
    },
    async read() {
      return readIfThere(file)?.trim() || null;
    },
    async remove() {
      return removeIfThere(file);
    },
  };
}

export type LinkStoreEnvironment = Record<string, string | undefined>;

const KINDS: readonly LinkStoreKind[] = ["macos-keychain", "secret-service", "windows-dpapi", "file"];

function linkFile(env: LinkStoreEnvironment, origin: string, kind: "file" | "windows-dpapi"): string {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  return join(home, ".eragon", "links", `${linkAccount(origin).slice("link:".length)}${kind === "windows-dpapi" ? ".dpapi" : ""}`);
}

export function openLinkStore(kind: LinkStoreKind, origin: string, env: LinkStoreEnvironment, run: Runner = runProcess): LinkStore {
  const at = eragonOrigin(origin);
  switch (kind) {
    case "macos-keychain":
      return macosKeychain(run, at);
    case "secret-service":
      return secretService(run, at);
    case "windows-dpapi":
      return windowsDpapi(run, linkFile(env, at, "windows-dpapi"));
    case "file":
      return privateFile(linkFile(env, at, "file"));
  }
}

function forcedKind(env: LinkStoreEnvironment): LinkStoreKind | undefined {
  const forced = env.ERAGON_LINK_STORE;
  if (forced === undefined || forced === "") return undefined;
  const kind = KINDS.find((candidate) => candidate === forced);
  if (kind === undefined) throw new Error(`ERAGON_LINK_STORE must be one of ${KINDS.join(", ")}`);
  return kind;
}

const platformKind = (platform: string): LinkStoreKind =>
  platform === "darwin" ? "macos-keychain" : platform === "win32" ? "windows-dpapi" : "secret-service";

/**
 * The places a saved link for this Eragon may be, in the order they are
 * read: the platform's store, then the private file a session without it
 * fell back to. `ERAGON_LINK_STORE` names one outright.
 */
export function linkStoresFor(origin: string, env: LinkStoreEnvironment, platform = process.platform, run: Runner = runProcess): LinkStore[] {
  const forced = forcedKind(env);
  const kinds: LinkStoreKind[] = forced !== undefined ? [forced] : platform === "win32" ? ["windows-dpapi"] : [platformKind(platform), "file"];
  return kinds.map((kind) => openLinkStore(kind, origin, env, run));
}

/** The saved link for this Eragon, or null. A store that cannot be read is skipped, never mistaken for no link. */
export async function readLink(origin: string, env: LinkStoreEnvironment, platform = process.platform, run: Runner = runProcess): Promise<string | null> {
  let failure: unknown;
  for (const store of linkStoresFor(origin, env, platform, run)) {
    try {
      const link = await store.read();
      if (link !== null) return link;
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
  return null;
}

/**
 * Saves the link in the first store that takes it, and removes any older
 * link for this Eragon from the others. Returns where it went, and a warning
 * when that is a private file rather than the system's store.
 */
export async function saveLink(
  origin: string,
  link: string,
  env: LinkStoreEnvironment,
  platform = process.platform,
  run: Runner = runProcess,
): Promise<{ where: string; warning?: string }> {
  if (!LINK_SHAPE.test(link)) throw new Error("Eragon answered with something that is not a link.");
  const stores = linkStoresFor(origin, env, platform, run);
  for (const [index, store] of stores.entries()) {
    try {
      await store.save(link);
    } catch (error) {
      if (index === stores.length - 1) throw error;
      continue;
    }
    for (const other of stores) if (other !== store) await other.remove().catch(() => false);
    return store.kind === "file" && stores.length > 1
      ? { where: store.where, warning: `The system keychain is unavailable here, so the link is in ${store.where}, readable only by you.` }
      : { where: store.where };
  }
  throw new Error("No place to save the link.");
}

/** Removes this Eragon's saved link from every store. True when one was there. */
export async function removeLink(origin: string, env: LinkStoreEnvironment, platform = process.platform, run: Runner = runProcess): Promise<boolean> {
  let removed = false;
  for (const store of linkStoresFor(origin, env, platform, run)) removed = (await store.remove().catch(() => false)) || removed;
  return removed;
}
