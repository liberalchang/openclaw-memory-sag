import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createMemorySagService } from "../src/service.js";

const HOST_EMITTER_UNAVAILABLE =
  "Feature event emitter is unavailable until its Gateway service starts";

type RegisteredService = {
  id: string;
  apiVersion: number;
  start: (ctx?: unknown) => Promise<void> | void;
  stop?: () => Promise<void> | void;
};

function makeHarness() {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-startup-emit-"));
  const stateDir = path.join(dir, "state");
  mkdirSync(stateDir, { recursive: true });

  const services: RegisteredService[] = [];
  const warn = vi.fn();
  const api = {
    id: "memory-sag",
    pluginConfig: {
      operatorRead: false,
      writesEnabled: false,
      scoring: { provider: "bm25-only" },
    },
    runtime: { stateDir },
    logger: { info: vi.fn(), warn },
    registerService: (service: RegisteredService) => {
      services.push(service);
    },
  };

  return {
    dir,
    api,
    services,
    warn,
    serviceFor: (id: string) => {
      const found = services.find((service) => service.id === id);
      if (!found) {
        throw new Error(`Service "${id}" was not registered.`);
      }
      return found;
    },
    cleanup: (dispose: () => Promise<void>) => async () => {
      await dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("startup feature-event delivery race", () => {
  it("queues library changes before service start and flushes them afterwards", async () => {
    const harness = makeHarness();
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const events = {
      emit: (event: string, payload: unknown) => {
        emitted.push({ event, payload });
      },
    };
    const service = createMemorySagService(
      harness.api as never,
      events as never,
    );

    try {
      // Reproduce the crash chain: library worker change -> Stores.emitChanged
      // -> plugin feature event emitter, while Gateway services are still starting.
      let libraryListener:
        | ((event: { type: string; reason?: string; payload?: unknown }) => void)
        | undefined;
      service.stores.attachLibraryClient({
        onChanged: (listener) => {
          libraryListener = listener as typeof libraryListener;
          return () => {};
        },
        dispose: async () => {},
      });

      expect(() =>
        libraryListener?.({ type: "changed", reason: "live-watch", payload: { paths: ["a.md"] } }),
      ).not.toThrow();
      expect(emitted).toHaveLength(0);
      expect(service.getChangeEventStats()).toEqual({
        ready: false,
        queued: 1,
        emitted: 0,
        dropped: 0,
      });
      expect(harness.warn).not.toHaveBeenCalled();

      await harness.serviceFor("memory-sag:live-state").start({});

      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.event).toBe("changed");
      expect(emitted[0]?.payload).toMatchObject({
        type: "library",
        payload: { type: "changed", reason: "live-watch", payload: { paths: ["a.md"] } },
      });
      expect(service.getChangeEventStats()).toEqual({
        ready: true,
        queued: 0,
        emitted: 1,
        dropped: 0,
      });
      expect(harness.warn).not.toHaveBeenCalled();
    } finally {
      await harness.cleanup(() => service.dispose())();
    }
  });

  it("never throws when the host emitter is unavailable before and after readiness", async () => {
    const harness = makeHarness();
    const emit = vi.fn(() => {
      throw new Error(HOST_EMITTER_UNAVAILABLE);
    });
    const service = createMemorySagService(harness.api as never, { emit } as never);

    try {
      // Before start: event is queued, never emitted.
      await expect(
        service.stores.reconfigure({ reason: "startup-before-ready" }),
      ).resolves.toBeUndefined();
      expect(emit).not.toHaveBeenCalled();
      expect(service.getChangeEventStats()).toMatchObject({ ready: false, queued: 1, dropped: 0 });

      // Flush now hits the unavailable emitter: swallowed, warned, counted.
      await expect(harness.serviceFor("memory-sag:live-state").start({})).resolves.toBeUndefined();
      expect(emit).toHaveBeenCalledTimes(1);
      expect(harness.warn).toHaveBeenCalledWith(
        expect.stringContaining("failed to flush 1 queued changed event(s)"),
      );
      expect(service.getChangeEventStats()).toEqual({
        ready: true,
        queued: 0,
        emitted: 0,
        dropped: 1,
      });

      // After start: a failing emit is still contained and counted.
      await expect(
        service.stores.reconfigure({ reason: "startup-after-ready" }),
      ).resolves.toBeUndefined();
      expect(emit).toHaveBeenCalledTimes(2);
      expect(harness.warn).toHaveBeenCalledWith(
        expect.stringContaining("failed to emit changed event"),
      );
      expect(service.getChangeEventStats()).toEqual({
        ready: true,
        queued: 0,
        emitted: 0,
        dropped: 2,
      });
    } finally {
      await harness.cleanup(() => service.dispose())();
    }
  });

  it("bounds the pre-ready queue and reports overflow drops", async () => {
    const harness = makeHarness();
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const service = createMemorySagService(harness.api as never, {
      emit: (event: string, payload: unknown) => {
        emitted.push({ event, payload });
      },
    } as never);

    try {
      for (let i = 0; i < 70; i += 1) {
        await service.stores.reconfigure({ reason: `startup-${i}` });
      }

      expect(service.getChangeEventStats()).toEqual({
        ready: false,
        queued: 64,
        emitted: 0,
        dropped: 6,
      });

      await harness.serviceFor("memory-sag:live-state").start({});

      expect(emitted).toHaveLength(64);
      expect(emitted[0]?.payload).toMatchObject({ type: "config", reason: "startup-6" });
      expect(emitted.at(-1)?.payload).toMatchObject({ type: "config", reason: "startup-69" });
      expect(service.getChangeEventStats()).toEqual({
        ready: true,
        queued: 0,
        emitted: 64,
        dropped: 6,
      });
    } finally {
      await harness.cleanup(() => service.dispose())();
    }
  });

  it("contains a throwing change listener without skipping later listeners", async () => {
    const harness = makeHarness();
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const service = createMemorySagService(harness.api as never, {
      emit: (event: string, payload: unknown) => {
        emitted.push({ event, payload });
      },
    } as never);

    try {
      const laterListener = vi.fn();
      service.stores.onChanged(() => {
        throw new Error("listener boom");
      });
      service.stores.onChanged(laterListener);

      await expect(
        service.stores.reconfigure({ reason: "listener-throw" }),
      ).resolves.toBeUndefined();

      expect(laterListener).toHaveBeenCalledTimes(1);
      expect(harness.warn).toHaveBeenCalledWith(
        expect.stringContaining("store change listener failed (config)"),
      );
      // The service's own listener still queued the event for the post-ready flush.
      expect(emitted).toHaveLength(0);
      expect(service.getChangeEventStats()).toMatchObject({ queued: 1, dropped: 1 });
    } finally {
      await harness.cleanup(() => service.dispose())();
    }
  });

  it("reports teardown drops when queued events never reach a ready service", async () => {
    const harness = makeHarness();
    const emit = vi.fn();
    const service = createMemorySagService(harness.api as never, { emit } as never);

    try {
      await service.stores.reconfigure({ reason: "before-shutdown" });
      expect(service.getChangeEventStats()).toMatchObject({ queued: 1, dropped: 0 });

      await service.dispose();

      expect(emit).not.toHaveBeenCalled();
      expect(service.getChangeEventStats()).toEqual({
        ready: false,
        queued: 0,
        emitted: 0,
        dropped: 1,
      });
    } finally {
      await harness.cleanup(() => service.dispose())();
    }
  });
});
