import type { SagMessages } from "./en.js";
type DeepString<T> = {
    [K in keyof T]: T[K] extends string ? string : DeepString<T[K]>;
};
/** Simplified Chinese (`zh-CN`) Control UI message catalog for `openclaw-memory-sag`. */
export declare const zhCnMessages: DeepString<SagMessages>;
export {};
//# sourceMappingURL=zh-CN.d.ts.map