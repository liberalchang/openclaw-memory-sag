/** Local structural helpers shared by the Scribes modules (no SDK runtime imports). */

/** True for a non-null, non-array object, narrowed so property reads are safe. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
