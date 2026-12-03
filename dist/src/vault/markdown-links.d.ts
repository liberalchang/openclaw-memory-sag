export type LinkSpan = {
    href: string;
    raw: string;
    label: string;
    /** UTF-16 offset in the body. */
    start: number;
    verbatim: boolean;
    /** Written `[label](destination)`, not as a reference, shortcut, autolink or wikilink. */
    inline: boolean;
};
/** Links read from one body, in document order with offsets, so callers edit only link bytes. */
export declare function linkSpans(body: string): LinkSpan[];
export type LinkResolution = {
    href: string;
    status: "resolved" | "missing" | "ambiguous";
    id?: string;
};
type LinkRecord = {
    id: string;
    title: string;
    path: string;
    body: string;
    metadata: {
        aliases?: string[];
    };
};
/** Where one href leads from a record at path `from`; undefined when it is not a record link. */
export declare const resolveLinkHref: (href: string, from: string, records: LinkRecord[], canonical?: (id: string) => string) => LinkResolution | undefined;
export {};
//# sourceMappingURL=markdown-links.d.ts.map