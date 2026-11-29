import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { install, uninstallRecallHooks } from "../src/install.js";

const onBackupRead = vi.hoisted(() => ({ run: undefined as (() => Promise<void>) | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: async (file: string, encoding: BufferEncoding) => {
      if (file.endsWith(".eragon-backup")) await onBackupRead.run?.();
      return fs.readFile(file, encoding);
    },
  };
});

let home: string;
let file: string;
const agents = ["codex"] as const;
const env = () => ({ HOME: home, CODEX_HOME: join(home, ".codex"), PATH: "" });
const setup = () => install({ agents, env: env(), gatewayUrl: "https://example.com", model: undefined, dryRun: false });
const uninstall = () => uninstallRecallHooks(agents, env(), false);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "eragon-uninstall-"));
  await mkdir(env().CODEX_HOME);
  file = join(env().CODEX_HOME, "hooks.json");
});

afterEach(async () => {
  onBackupRead.run = undefined;
  await rm(home, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")("preserves a symlink target's group-write permission under umask 0022", async () => {
  const target = join(home, "hook-target.json");
  await writeFile(target, "{}\n");
  await chmod(target, 0o660);
  await symlink(target, file);
  const previous = process.umask(0o022);
  try {
    expect((await setup())[0]?.error).toBeUndefined();
    expect((await stat(target)).mode & 0o777).toBe(0o660);
    expect((await stat(file + ".eragon-backup")).mode & 0o777).toBe(0o600);
    expect(await uninstall()).toEqual({ files: [file], errors: [] });
    expect((await stat(target)).mode & 0o777).toBe(0o660);
  } finally {
    process.umask(previous);
  }
});

it.each(["delete", "restore", "rewrite"])("preserves an edit during backup lookup before %s", async (operation) => {
  if (operation === "restore") await writeFile(file, "{}\n");
  expect((await setup())[0]?.error).toBeUndefined();
  const config = JSON.parse(await readFile(file, "utf8"));
  if (operation === "rewrite") await writeFile(file, JSON.stringify({ ...config, firstEdit: true }));
  config.hooks.UserPromptSubmit.push({ hooks: [{ type: "command", command: "user-hook" }] });
  const edited = JSON.stringify(config);
  onBackupRead.run = () => writeFile(file, edited);
  const result = await uninstall();
  expect(await readFile(file, "utf8")).toBe(edited);
  expect(result).toEqual({ files: [], errors: [expect.stringContaining("changed during uninstall")] });
});

it("leaves a Codex hook file unchanged rather than shifting a trusted user handler", async () => {
  expect((await setup())[0]?.error).toBeUndefined();
  const config = JSON.parse(await readFile(file, "utf8"));
  config.hooks.UserPromptSubmit[0].hooks.push({ type: "command", command: "user-hook" });
  const edited = JSON.stringify(config);
  await writeFile(file, edited);
  const result = await uninstall();
  expect(await readFile(file, "utf8")).toBe(edited);
  expect(result).toEqual({ files: [], errors: [expect.stringContaining("re-trust")] });
});
