import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScribeHost } from "../src/control-ui/host-rpc.js";
import { runScribeNow, ScribeActionError, startScribe } from "../src/scribes/actions.js";
import {
  defaultOptions,
  SCRIBES,
  scribeById,
  scribeSetup,
} from "../src/scribes/catalog.js";
import type { ScribeHost } from "../src/scribes/host.js";
import { resetScribeSchedulerForTests } from "../src/scribes/scheduler.js";
import {
  assertScribeSkillAnswer,
  SCRIBE_SKILL_RPC,
  SCRIBE_SKILLS,
  ScribeSkillUnavailableError,
} from "../src/scribes/skills.js";
import {
  checkScribeSkills,
  reportScribeSkillProblems,
  scribeSkillCheckAnswer,
} from "../src/scribes/skills-host.js";
import type { ScribeSnapshot } from "../src/scribes/state.js";

const SKILL_NAMES = [...SCRIBE_SKILLS] as const;
const roots: string[] = [];

/** A minimal plugin package: a manifest, a skills directory and the requested SKILL.md files. */
function skillFixture(options: { present?: readonly string[]; skillsDir?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "memory-sag-skills-"));
  roots.push(root);
  writeFileSync(
    path.join(root, "openclaw.plugin.json"),
    JSON.stringify({ id: "memory-sag", skills: ["./skills"] }),
  );
  if (options.skillsDir !== false) {
    mkdirSync(path.join(root, "skills"));
    for (const skill of options.present ?? SKILL_NAMES) {
      mkdirSync(path.join(root, "skills", skill), { recursive: true });
      writeFileSync(
        path.join(root, "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: fixture\n---\n\n## Scribe runs\n`,
      );
    }
  }
  return root;
}

const snapshot = (scribe: (typeof SCRIBES)[number]): ScribeSnapshot =>
  ({ scribe, status: "available", jobs: [] }) as ScribeSnapshot;

/** A host whose run-time skill check reads the same fixture as the Gateway would. */
function hostFor(root: string) {
  const request = vi.fn(async () => ({}));
  const create = vi.fn(async () => "s-1");
  const checkScribeSkill = vi.fn(async (scribeId: string) => {
    assertScribeSkillAnswer(
      scribeId,
      scribeSkillCheckAnswer({ scribeId }, { pluginRoot: root }),
    );
  });
  const host: ScribeHost = {
    request,
    sessions: { create },
    checkScribeSkill,
  };
  return { host, request, create, checkScribeSkill };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("scribe skill availability", () => {
  it("passes when the plugin ships every scribe skill", () => {
    const status = checkScribeSkills({ pluginRoot: skillFixture() });
    expect(status.ok).toBe(true);
    expect(status.missingSkills).toEqual([]);
    expect(status.problems).toEqual([]);
    for (const skill of SKILL_NAMES) {
      expect(status.skills[skill], skill).toBe(true);
    }
  });

  it("names the missing skill and refuses only the scribe that needs it", () => {
    const root = skillFixture({ present: SKILL_NAMES.filter((skill) => skill !== "sag-ingest") });
    const status = checkScribeSkills({ pluginRoot: root });
    expect(status.ok).toBe(false);
    expect(status.missingSkills).toEqual(["sag-ingest"]);
    expect(status.problems.join("\n")).toContain('"sag-ingest"');

    const conversations = scribeSkillCheckAnswer({ scribeId: "conversations" }, { pluginRoot: root });
    expect(conversations).toMatchObject({ available: false, skill: "sag-ingest" });
    expect(conversations.missingSkills).toEqual(["sag-ingest"]);
    expect(() => assertScribeSkillAnswer("conversations", conversations)).toThrow(
      new ScribeSkillUnavailableError(scribeById("conversations")!),
    );
    expect(() => assertScribeSkillAnswer("memory", conversations)).toThrow(
      'Scribe failed — skill "sag-ingest" is not available to this agent (plugin skills not loaded).',
    );
    // Another scribe's skill is present, so its own run is not blocked by the missing one.
    expect(
      scribeSkillCheckAnswer({ scribeId: "granola" }, { pluginRoot: root }),
    ).toMatchObject({ available: true, skill: "sag-meeting-ingest" });
    expect(() =>
      assertScribeSkillAnswer(
        "granola",
        scribeSkillCheckAnswer({ scribeId: "granola" }, { pluginRoot: root }),
      ),
    ).not.toThrow();
  });

  it("reports a skills directory the manifest declares but the package lacks", () => {
    const root = skillFixture({ skillsDir: false });
    const status = checkScribeSkills({ pluginRoot: root });
    expect(status.ok).toBe(false);
    expect(status.missingDirs).toEqual(["./skills"]);
    expect(status.problems.join("\n")).toContain('skills directory "./skills" does not exist');
    expect(status.missingSkills).toEqual([...SKILL_NAMES]);
  });

  it("logs a visible activation error naming every missing skill", () => {
    const root = skillFixture({ present: ["sag-ingest"] });
    const error = vi.fn();
    const status = reportScribeSkillProblems({ error }, { pluginRoot: root });
    expect(status.ok).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    const message = error.mock.calls[0]![0] as string;
    expect(message).toContain("memory-sag: scribe skills unavailable");
    for (const skill of SKILL_NAMES.filter((skill) => skill !== "sag-ingest")) {
      expect(message).toContain(`"${skill}"`);
    }
    expect(message).not.toContain('"sag-ingest"');
  });

  it("checks the real plugin package", () => {
    expect(checkScribeSkills()).toMatchObject({ ok: true, missingSkills: [] });
  });
});

describe("scribe runs check their skill first", () => {
  beforeEach(() => {
    resetScribeSchedulerForTests();
  });

  it("fails all six scribes before creating a session or sending a message", async () => {
    for (const scribe of SCRIBES) {
      const root = skillFixture({
        present: SKILL_NAMES.filter((skill) => skill !== scribe.skill),
      });
      const { host, request, create, checkScribeSkill } = hostFor(root);
      const setup = scribeSetup(scribe.id, "once", defaultOptions(scribe.id), "UTC");
      const error = await startScribe(
        host,
        snapshot(scribe),
        "main",
        setup,
        "PROMPT",
        `a-${scribe.id}`,
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ScribeActionError);
      expect((error as ScribeActionError).message).toBe(
        `Scribe failed — skill "${scribe.skill}" is not available to this agent (plugin skills not loaded).`,
      );
      expect(checkScribeSkill).toHaveBeenCalledWith(scribe.id);
      expect(request).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    }
  });

  it("fails Run now before the gateway is asked to run the automation", async () => {
    const root = skillFixture({ present: SKILL_NAMES.filter((skill) => skill !== "sag-ingest") });
    const { host, request } = hostFor(root);
    const job = {
      id: "job-conversations",
      enabled: true,
      schedule: { kind: "cron", expr: "0 4 * * *", tz: "UTC" },
      state: {},
    };
    await expect(
      runScribeNow(host, job, { scribeId: "conversations" }),
    ).rejects.toThrow(
      'Scribe failed — skill "sag-ingest" is not available to this agent (plugin skills not loaded).',
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("runs when every skill is present", async () => {
    const root = skillFixture();
    const { host, request } = hostFor(root);
    request.mockResolvedValue({ enqueued: true });
    const job = {
      id: "job-conversations",
      enabled: true,
      schedule: { kind: "cron", expr: "0 4 * * *", tz: "UTC" },
      state: {},
    };
    await runScribeNow(host, job, { scribeId: "conversations" });
    expect(request).toHaveBeenCalledWith("cron.run", {
      id: "job-conversations",
      mode: "force",
    });
  });
});

describe("Control UI skill-check adapter", () => {
  it("asks the Gateway and surfaces a missing skill", async () => {
    const request = vi.fn(async (method: string) =>
      method === SCRIBE_SKILL_RPC
        ? { available: false, skill: "sag-ingest", missingSkills: ["sag-ingest"], problems: [] }
        : {},
    );
    const host = createScribeHost({ host: { request } } as never);
    await expect(host.checkScribeSkill("conversations")).rejects.toThrow(
      'Scribe failed — skill "sag-ingest" is not available to this agent (plugin skills not loaded).',
    );
    expect(request).toHaveBeenCalledWith(SCRIBE_SKILL_RPC, { scribeId: "conversations" });
  });

  it("passes an available answer through", async () => {
    const request = vi.fn(async () => ({
      available: true,
      skill: "sag-meeting-ingest",
      missingSkills: [],
      problems: [],
    }));
    const host = createScribeHost({ host: { request } } as never);
    await expect(host.checkScribeSkill("granola")).resolves.toBeUndefined();
  });
});
