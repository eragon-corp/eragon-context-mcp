export type LinkStoreKind = "macos-keychain" | "secret-service" | "windows-dpapi" | "file";
export type RunResult = {
    code: number;
    stdout: string;
    stderr: string;
};
export type Runner = (command: string, args: string[], input?: string) => Promise<RunResult>;
export declare const SERVICE = "eragon-context-mcp";
/** A Client Link as Eragon issues one; anything else is refused before it is stored. */
export declare const LINK_SHAPE: RegExp;
/** The Eragon a URL names, with or without its `/gw` path: `https://acme.s.eragon.ai`. */
export declare function eragonOrigin(url: string): string;
export declare const linkAccount: (origin: string) => string;
export declare const runProcess: Runner;
export interface LinkStore {
    kind: LinkStoreKind;
    /** Where the link is, for a message. */
    where: string;
    save(link: string): Promise<void>;
    read(): Promise<string | null>;
    /** True when there was something to remove. */
    remove(): Promise<boolean>;
}
export type LinkStoreEnvironment = Record<string, string | undefined>;
export declare function openLinkStore(kind: LinkStoreKind, origin: string, env: LinkStoreEnvironment, run?: Runner): LinkStore;
/**
 * The places a saved link for this Eragon may be, in the order they are
 * read: the platform's store, then the private file a session without it
 * fell back to. `ERAGON_LINK_STORE` names one outright.
 */
export declare function linkStoresFor(origin: string, env: LinkStoreEnvironment, platform?: NodeJS.Platform, run?: Runner): LinkStore[];
/** The saved link for this Eragon, or null. A store that cannot be read is skipped, never mistaken for no link. */
export declare function readLink(origin: string, env: LinkStoreEnvironment, platform?: NodeJS.Platform, run?: Runner): Promise<string | null>;
/**
 * Saves the link in the first store that takes it, and removes any older
 * link for this Eragon from the others. Returns where it went, and a warning
 * when that is a private file rather than the system's store.
 */
export declare function saveLink(origin: string, link: string, env: LinkStoreEnvironment, platform?: NodeJS.Platform, run?: Runner): Promise<{
    where: string;
    warning?: string;
}>;
/** Removes this Eragon's saved link from every store. True when one was there. */
export declare function removeLink(origin: string, env: LinkStoreEnvironment, platform?: NodeJS.Platform, run?: Runner): Promise<boolean>;
//# sourceMappingURL=link-store.d.ts.map