import type { DatabaseSync } from "node:sqlite";
import type { ChronicleOutput, ChronicleScanData, DayQueryInput, LastSeenOutput, LastSeenQueryInput, TimelineQueryInput } from "./contract-types.js";
/** Query one authoritative scoped snapshot through its rebuildable SQLite date index. */
export declare function chronicleQuery(db: DatabaseSync, data: ChronicleScanData, binding: string, withdrawn: ReadonlySet<string>, requested: TimelineQueryInput, onDay?: DayQueryInput): ChronicleOutput;
/** Shape the last-seen projection from a descending one-row chronicle result. */
export declare function lastSeenOutput(input: LastSeenQueryInput, cutoff: string, result: ChronicleOutput): LastSeenOutput;
/** An operator can inspect an unprovisioned store without creating its files or database. */
export declare function emptyChronicle(input: TimelineQueryInput, onDay?: DayQueryInput): ChronicleOutput;
/** Empty last-seen projection for an unprovisioned store. */
export declare function emptyLastSeen(input: LastSeenQueryInput): LastSeenOutput;
//# sourceMappingURL=chronicle.d.ts.map