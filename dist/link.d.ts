export type MintedLink = {
    id: string;
    name: string;
    token: string;
    expiresAt: string;
    memory: {
        read: boolean;
        write: boolean;
    };
    apps: string[];
};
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
export declare class LinkRefused extends Error {
}
/** Opens the approval page in the person's browser, quietly doing nothing where there is none. */
export declare function openInBrowser(url: string): void;
export declare function linkThroughDevice(options: LinkFlowOptions): Promise<MintedLink>;
//# sourceMappingURL=link.d.ts.map