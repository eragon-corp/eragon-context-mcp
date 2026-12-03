import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { linkAccount, readLink, removeLink, saveLink, type Runner } from "../src/link-store.js";

const ORIGIN = "https://acme.s.eragon.ai";
const LINK = "esk_linktoken123";
let home: string | undefined;
afterEach(() => {
  if (home !== undefined) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

/** A keychain that keeps items in memory, and records every argument list it was given. */
function fakeKeychain(working = true) {
  const items = new Map<string, string>();
  const argLists: string[][] = [];
  const run: Runner = async (command, args, input) => {
    argLists.push([command, ...args]);
    if (!working) return { code: 1, stdout: "", stderr: "keychain locked" };
    if (args[0] === "-i") {
      const account = /-a "([^"]+)"/.exec(input ?? "")?.[1] ?? "";
      items.set(account, /-w "([^"]+)"/.exec(input ?? "")?.[1] ?? "");
      return { code: 0, stdout: "", stderr: "" };
    }
    const account = args[args.indexOf("-a") + 1] ?? "";
    if (args[0] === "find-generic-password") {
      const value = items.get(account);
      return value === undefined ? { code: 44, stdout: "", stderr: "" } : { code: 0, stdout: `${value}\n`, stderr: "" };
    }
    if (args[0] === "delete-generic-password") return items.delete(account) ? { code: 0, stdout: "", stderr: "" } : { code: 44, stdout: "", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { run, items, argLists };
}

describe("the link store", () => {
  it("saves the link in the macOS keychain through stdin, never on an argument list, and reads it back", async () => {
    home = mkdtempSync(join(tmpdir(), "link-store-"));
    const keychain = fakeKeychain();
    const env = { HOME: home };
    await expect(saveLink(ORIGIN, LINK, env, "darwin", keychain.run)).resolves.toEqual({ where: "the login keychain" });
    expect(keychain.argLists.flat().join(" ")).not.toContain(LINK);
    expect(keychain.items.get(linkAccount(ORIGIN))).toBe(LINK);
    await expect(readLink(`${ORIGIN}/gw`, env, "darwin", keychain.run)).resolves.toBe(LINK);
    await expect(removeLink(ORIGIN, env, "darwin", keychain.run)).resolves.toBe(true);
    await expect(readLink(ORIGIN, env, "darwin", keychain.run)).resolves.toBeNull();
  });

  it("falls back to a file only this user can read when the keychain is unavailable, and says so", async () => {
    home = mkdtempSync(join(tmpdir(), "link-store-"));
    const keychain = fakeKeychain(false);
    const saved = await saveLink(ORIGIN, LINK, { HOME: home }, "darwin", keychain.run);
    expect(saved.warning).toMatch(/keychain is unavailable/);
    expect(readFileSync(saved.where, "utf8").trim()).toBe(LINK);
    expect(statSync(saved.where).mode & 0o777).toBe(0o600);
    await expect(readLink(ORIGIN, { HOME: home }, "darwin", fakeKeychain().run)).resolves.toBe(LINK);
  });

  it("keeps two Eragons' links apart, and refuses anything that is not a link", async () => {
    home = mkdtempSync(join(tmpdir(), "link-store-"));
    const env = { HOME: home, ERAGON_LINK_STORE: "file" };
    await saveLink(ORIGIN, LINK, env);
    await saveLink("https://other.s.eragon.ai", "esk_otherlink999", env);
    await expect(readLink(ORIGIN, env)).resolves.toBe(LINK);
    await expect(readLink("https://other.s.eragon.ai/gw", env)).resolves.toBe("esk_otherlink999");
    await expect(saveLink(ORIGIN, "not a link", env)).rejects.toThrow(/not a link/);
  });
});
