import { expect } from "vitest";
import {
  inspectPluginJsonValue,
  type HostJsonLimits,
  type PluginJsonInspection,
} from "../../src/feature-budget.js";

export type HostBoundOptions = Partial<HostJsonLimits> & {
  /** Explicitly surface undefined-valued object keys on the core four surfaces. */
  strictNoUndefinedKeys?: boolean;
};

/** Collect paths of object properties whose value is `undefined` (JSON.stringify drops them). */
export function collectUndefinedKeyPaths(
  value: unknown,
  path = "$",
  ancestors = new Set<object>(),
): string[] {
  if (value === null || typeof value !== "object") {
    return [];
  }
  if (ancestors.has(value)) {
    return [];
  }
  ancestors.add(value);
  const found: string[] = [];
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      found.push(...collectUndefinedKeyPaths(value[index], `${path}[${index}]`, ancestors));
    }
  } else {
    for (const key of Object.keys(value)) {
      const child = (value as Record<string, unknown>)[key];
      if (child === undefined) {
        found.push(`${path}.${key}`);
      } else {
        found.push(...collectUndefinedKeyPaths(child, `${path}.${key}`, ancestors));
      }
    }
  }
  ancestors.delete(value);
  return found;
}

/** Count every JSON value node the host inspector would visit, without short-circuiting. */
export function countJsonNodes(value: unknown, ancestors = new Set<object>()): number {
  if (value === null || typeof value !== "object") {
    return 1;
  }
  if (ancestors.has(value)) {
    return 0;
  }
  ancestors.add(value);
  let count = 1;
  if (Array.isArray(value)) {
    for (const item of value) {
      count += countJsonNodes(item, ancestors);
    }
  } else {
    for (const key of Object.keys(value)) {
      const child = (value as Record<string, unknown>)[key];
      if (child === undefined) {
        continue;
      }
      count += countJsonNodes(child, ancestors);
    }
  }
  ancestors.delete(value);
  return count;
}

/** Inspect with the same recursive rules as `src/feature-budget.ts`, plus strict undefined-key reporting. */
export function inspectHostBounded(
  value: unknown,
  options: HostBoundOptions = {},
): PluginJsonInspection {
  const { strictNoUndefinedKeys: _strict, ...limits } = options;
  return inspectPluginJsonValue(value, limits);
}

/** Assert that a core feature output satisfies the host's bounded-JSON contract. */
export function expectHostBoundedOutput(
  label: string,
  value: unknown,
  options: HostBoundOptions = {},
): PluginJsonInspection {
  const inspection = inspectHostBounded(value, options);
  expect(
    inspection.ok,
    `${label}: host JSON bound violated: ${inspection.reason ?? "unknown"} ` +
      `(nodes=${inspection.nodes}, bytes=${inspection.serializedBytes})`,
  ).toBe(true);
  if (options.strictNoUndefinedKeys === true) {
    const paths = collectUndefinedKeyPaths(value);
    expect(paths, `${label}: undefined object keys: ${paths.slice(0, 5).join(", ")}`).toEqual([]);
  }
  return inspection;
}
