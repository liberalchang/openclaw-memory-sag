import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AccessDeniedError, resolveFeaturePrincipal } from "../src/access.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { FederatedSearchEngine } from "../src/retrieval/federated.js";
import { configureRegexMatch, type RegexLineTester } from "../src/retrieval/match.js";

const localRegexTester: RegexLineTester = async (source, flags, lines) => {
  const matcher = new RegExp(source, flags);
  const matched: number[] = [];
  lines.forEach((line, index) => {
    if (matcher.test(line)) {
      matched.push(index);
    }
  });
  return matched;
};
import { createScorer } from "../src/retrieval/scorer.js";
import { StorageHost } from "../src/storage/host.js";
import {
  computeExpansionTerms,
  interleaveCandidateLists,
  runSag2DeepSearch,
  type Sag2Candidate,
} from "../src/retrieval/sag2.js";

describe("Unified Scorer & SAG2 multi-hop core", () => {
  it("prefers explicit baseUrl over host-decisions under auto, splits oversized HTTP 413 batches, caps host-decisions at 4, and falls back to BM25 on failure (Review Focus #3)", async () => {
    const hostEval = vi.fn().mockResolvedValue({ status: "ok", result: { answers: {} } });
    let batchCalls = 0;
    const seenAuthHeaders: Array<string | null> = [];
    const seenUrls: string[] = [];
    const seenQueries: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      batchCalls++;
      seenUrls.push(String(url));
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get("authorization"));
      const body = JSON.parse(String(init?.body));
      seenQueries.push(body.query);
      if (body.documents.length > 2) return new Response("too large", { status: 413 });
      return new Response(
        JSON.stringify({
          results: body.documents.map((_: unknown, i: number) => ({
            index: i,
            relevance_score: 0.9 - i * 0.1,
          })),
        }),
        { status: 200 },
      );
    });

    const scorer = createScorer(
      {
        provider: "auto",
        baseUrl: "https://rerank.example",
        path: "/v1/rerank",
        apiKey: "sk-secret-test-key",
        model: "bge-reranker-v2-m3",
        allowPrivateNetwork: false,
        timeoutMs: 5000,
        maxConcurrency: 8,
        batchTokenBudget: 24000,
      },
      { evaluateV2: hostEval } as never,
      mockFetch as never,
    );
    const res = await scorer.score({
      question: "急停阈值是多少",
      frontierTerms: ["激光雷达"],
      hop: 1,
      candidates: [1, 2, 3, 4].map((n) => ({
        id: `c${n}`,
        title: `D${n}`,
        heading: "",
        passage: `片段 ${n}`,
      })),
    });
    expect(hostEval).not.toHaveBeenCalled();
    expect(res.backend).toBe("rerank-http");
    expect(res.degraded).toBe(false);
    expect(batchCalls).toBeGreaterThanOrEqual(3); // split 4 -> 2 + 2
    expect(seenQueries[0]).toContain("关联线索: 激光雷达");
    expect(seenAuthHeaders.every((h) => h === "Bearer sk-secret-test-key")).toBe(true);
    expect(seenUrls.every((u) => !u.includes("sk-secret-test-key"))).toBe(true);

    const fallbackScorer = createScorer({
      provider: "auto",
      allowPrivateNetwork: true,
      timeoutMs: 100,
      maxConcurrency: 8,
      batchTokenBudget: 24000,
    });
    const fb = await fallbackScorer.score({
      question: "q",
      candidates: [{ id: "a", title: "A", heading: "", passage: "p", bm25Score: 0.8 }],
    });
    expect(fb.degraded).toBe(true);
    expect(fb.backend).toBe("bm25-only");
    expect(fb.scores.get("a")).toBe(0.8);

    // HTTP failure strips API key from degradedReason
    const failingFetch = vi.fn(async () => {
      throw new Error("Upstream failed with sk-secret-leak");
    });
    const secretSafeScorer = createScorer(
      {
        provider: "rerank-http",
        baseUrl: "https://rerank.example",
        apiKey: "sk-secret-leak",
        allowPrivateNetwork: false,
        timeoutMs: 1500,
        maxConcurrency: 4,
        batchTokenBudget: 24000,
      },
      undefined,
      failingFetch as never,
    );
    const failedRes = await secretSafeScorer.score({
      question: "q",
      timeoutMs: 1500,
      candidates: [{ id: "a", title: "A", heading: "", passage: "p", bm25Score: 0.7 }],
    });
    expect(failedRes.degraded).toBe(true);
    expect(failedRes.backend).toBe("bm25-only");
    expect(failedRes.degradedReason).not.toContain("sk-secret-leak");
  });

  it("supports host-decisions concurrency cap <=4 & timeout <=30s, per-call timeoutMs/signal isolation (Ruling #5), and jev-http systemone/decisions", async () => {
    let active = 0;
    let maxActive = 0;
    const seenTimeouts: number[] = [];
    const seenQuestions: Array<Record<string, { type: string; instructions: string; criteria: string }>> = [];
    const hostDecisions = {
      evaluateV2: vi.fn(async (input: { state: { type: "text"; text: string }; questions: Record<string, { type: string; instructions: string; criteria: string }>; timeoutMs?: number }) => {
        active++;
        maxActive = Math.max(maxActive, active);
        if (input.timeoutMs !== undefined) seenTimeouts.push(input.timeoutMs);
        seenQuestions.push(input.questions);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        const answers: Record<string, { type: "boolean"; answer: boolean; probabilityTrue: number }> = {};
        let idx = 0;
        for (const k of Object.keys(input.questions)) {
          answers[k] = { type: "boolean", answer: true, probabilityTrue: 0.9 - idx * 0.05 };
          idx++;
        }
        return { status: "ok" as const, result: { answers } };
      }),
    };

    const hdScorer = createScorer(
      {
        provider: "auto",
        allowPrivateNetwork: true,
        timeoutMs: 60_000,
        maxConcurrency: 16,
        batchTokenBudget: 120,
      },
      hostDecisions,
    );

    const candidates = Array.from({ length: 10 }, (_, i) => ({
      id: `doc-${i}`,
      title: `Title ${i}`,
      heading: "H",
      passage: "X".repeat(160),
      bm25Score: 0.5,
    }));

    const res = await hdScorer.score({
      question: "急停响应时间",
      frontierTerms: ["PLC"],
      hop: 1,
      timeoutMs: 45_000,
      candidates,
    });
    expect(res.backend).toBe("host-decisions");
    expect(res.degraded).toBe(false);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(seenTimeouts.every((t) => t <= 30_000)).toBe(true);
    expect(seenQuestions[0]?.c0?.type).toBe("boolean");

    // Per-call timeoutMs=1500 / AbortSignal overrides default 15000ms for Recall Gate isolation
    const abortController = new AbortController();
    abortController.abort();
    const abortedRes = await hdScorer.score({
      question: "q",
      timeoutMs: 1500,
      signal: abortController.signal,
      candidates: [{ id: "d1", title: "T", heading: "", passage: "P", bm25Score: 0.42 }],
    });
    expect(abortedRes.degraded).toBe(true);
    expect(abortedRes.backend).toBe("bm25-only");
    expect(abortedRes.scores.get("d1")).toBe(0.42);

    // jev-http /v1/systemone (noul) and /v1/decisions (predicate)
    const jevFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.previously_retrieved_evidence).toEqual(["prior evidence"]);
      if (String(url).includes("/systemone")) {
        return new Response(
          JSON.stringify({ results: [{ index: 0, noul: 0.92 }] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ answers: { c0: { predicate: 0.87 } } }),
        { status: 200 },
      );
    });

    const sysScorer = createScorer(
      {
        provider: "auto",
        baseUrl: "https://jev.example",
        path: "/v1/systemone",
        allowPrivateNetwork: false,
        timeoutMs: 5000,
        maxConcurrency: 4,
        batchTokenBudget: 24000,
      },
      undefined,
      jevFetch as never,
    );
    const sysRes = await sysScorer.score({
      question: "q",
      contextPassages: ["prior evidence"],
      candidates: [{ id: "j1", title: "J1", heading: "", passage: "Body" }],
    });
    expect(sysRes.backend).toBe("jev-http");
    expect(sysRes.scores.get("j1")).toBeCloseTo(0.92, 5);

    const decScorer = createScorer(
      {
        provider: "auto",
        baseUrl: "https://jev.example",
        path: "/v1/decisions",
        allowPrivateNetwork: false,
        timeoutMs: 5000,
        maxConcurrency: 4,
        batchTokenBudget: 24000,
      },
      undefined,
      jevFetch as never,
    );
    const decRes = await decScorer.score({
      question: "q",
      contextPassages: ["prior evidence"],
      candidates: [{ id: "j2", title: "J2", heading: "", passage: "Body" }],
    });
    expect(decRes.backend).toBe("jev-http");
    expect(decRes.scores.get("j2")).toBeCloseTo(0.87, 5);
  });

  it("computes TermScore expansion, round-robin interleave, and excludes library when scope=all uses Vault-only filters", async () => {
    const terms = await computeExpansionTerms({
      frontier: [{ id: "p1", title: "Doc", heading: "", passage: "激光雷达 触发 急停。激光雷达 周期 20Hz。", score: 0.9 }],
      queryTerms: new Set(["急停"]),
      totalChunks: 100,
      dfLookup: async (t) => (t === "激光雷达" ? 2 : 20),
      limit: 5,
    });
    expect(terms[0]!.term).toBe("激光雷达");
    expect(interleaveCandidateLists([["a", "b"], ["b", "c"]], 3)).toEqual(["a", "b", "c"]);

    // Sentence splitting protects "J. R. Smith" and extracts multi-word proper-noun phrases
    const phraseTerms = await computeExpansionTerms({
      frontier: [
        {
          id: "p2",
          title: "Safety Note",
          heading: "",
          passage: "J. R. Smith calibrated Laser Safety Controller at 20Hz.",
          score: 0.95,
        },
      ],
      queryTerms: new Set(["calibrated"]),
      totalChunks: 50,
      dfLookup: async () => 1,
      limit: 10,
    });
    expect(phraseTerms.some((t) => t.term.includes("j. r. smith") || t.term.includes("laser safety controller"))).toBe(
      true,
    );

    const { FederatedSearchEngine } = await import("../src/retrieval/federated.js");
    const libSearch = vi.fn().mockResolvedValue([{ chunkId: "lib1", sourceKind: "library", title: "PDF" }]);
    const vaultSearch = vi.fn().mockResolvedValue([{ chunkId: "v1", sourceKind: "vault", title: "Page" }]);
    const engine = new FederatedSearchEngine({ searchVault: vaultSearch, searchLibrary: libSearch } as never);
    const onlyVault = await engine.search({ canReadLibrary: true } as never, { query: "急停", scope: "all", mode: "fast", kind: "page" });
    expect(libSearch).not.toHaveBeenCalled();
    expect(onlyVault.hits.map((h) => h.chunkId)).toEqual(["v1"]);

    // Fail-closed: empty stub `{}` without canReadLibrary: true must NOT bypass Library ACL
    await expect(engine.search({} as never, { query: "急停", scope: "library", mode: "fast" })).rejects.toThrow(
      AccessDeniedError,
    );
  });

  it("runs SAG2 multi-hop search (diacritic repair, Hop 0 protected, conditional recall, trace) and FederatedSearchEngine anchor warnings & ACL", async () => {
    const docs: Record<string, Sag2Candidate> = {
      d1: {
        id: "d1",
        sourceKind: "vault",
        sourceId: "d1",
        title: "Café Protocol",
        heading: "",
        path: "pages/d1.md",
        startLine: 1,
        endLine: 3,
        text: "Café controller requires Optical Encoder synchronization.",
        score: 0.9,
        bm25Score: 0.9,
      },
      d2: {
        id: "d2",
        sourceKind: "library",
        sourceId: "f2",
        title: "Encoder Manual",
        heading: "Sync",
        path: "uploads/f2/manual.pdf",
        startLine: 10,
        endLine: 15,
        text: "Optical Encoder threshold is 12ms for emergency stop.",
        score: 0.8,
        bm25Score: 0.8,
      },
    };

    const scorer = createScorer(
      {
        provider: "rerank-http",
        baseUrl: "https://rerank.example",
        allowPrivateNetwork: false,
        timeoutMs: 5000,
        maxConcurrency: 4,
        batchTokenBudget: 24000,
      },
      undefined,
      (async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { documents: string[] };
        return new Response(
          JSON.stringify({
            results: body.documents.map((doc, idx) => ({
              index: idx,
              relevance_score: doc.includes("12ms") ? 0.99 : 0.7,
            })),
          }),
          { status: 200 },
        );
      }) as never,
    );

    const sag2Res = await runSag2DeepSearch({
      query: "cafe",
      scorer,
      maxHops: 1,
      lookupVocabulary: async (folded) =>
        folded === "cafe" ? [{ term: "café", foldedTerm: "cafe", df: 1 }] : [],
      searchFts: async ({ query }) => {
        const q = query.toLowerCase();
        if (q.includes("optical") || q.includes("encoder")) {
          return [docs.d2!];
        }
        if (q.includes("café")) {
          return [docs.d1!];
        }
        return [];
      },
      dfLookup: async () => 1,
      totalChunks: 20,
    });

    expect(sag2Res.trace.repairedTerms).toEqual([{ from: "cafe", to: "café" }]);
    expect(sag2Res.trace.hops).toHaveLength(2); // Hop 0 + Hop 1
    expect(sag2Res.hits[0]!.id).toBe("d2");
    expect(sag2Res.degraded).toBe(false);

    // FederatedSearchEngine merges Vault + Library, attaches missing/unverified anchor warnings, and blocks conversation Library reads
    const { FederatedSearchEngine } = await import("../src/retrieval/federated.js");
    const privAccess = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "owner-private" },
    });
    const convAccess = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "conv-1" },
    });

    const searchVault = vi.fn().mockResolvedValue([
      {
        chunkId: "priv::p1::0",
        sourceKind: "vault" as const,
        sourceId: "p1",
        title: "Page 1",
        heading: "",
        path: "pages/p1.md",
        startLine: 1,
        endLine: 4,
        text: "Vault hit",
        score: 0.75,
        bm25: -3,
      },
    ]);
    const searchLibrary = vi.fn().mockResolvedValue([
      {
        chunkId: "lib1::0",
        sourceKind: "library" as const,
        sourceId: "lib1",
        title: "Spec.pdf",
        filename: "Spec.pdf",
        heading: "Sec 1",
        path: "uploads/lib1/Spec.pdf",
        startLine: 1,
        endLine: 5,
        text: "Library hit",
        score: 0.9,
        bm25: -4,
      },
    ]);
    const listEvidenceAnchors = vi.fn().mockResolvedValue([
      {
        anchorId: "anc-1",
        recordId: "p1",
        sourceKind: "library",
        sourceId: "lib-deleted",
        path: "uploads/lib-deleted/spec.pdf",
        sha256: "a".repeat(64),
        startByte: 0,
        endByte: 10,
        startLine: 1,
        endLine: 2,
        quote: "deleted quote",
        state: "missing",
      },
    ]);

    const fed = new FederatedSearchEngine({
      searchVault,
      searchLibrary,
      listEvidenceAnchors,
    });

    const allRes = await fed.search(privAccess, {
      query: "急停",
      scope: "all",
      mode: "fast",
      updatedAfterMs: 100,
    });
    expect(searchLibrary).toHaveBeenCalledTimes(1);
    expect(allRes.hits.map((h) => h.chunkId)).toEqual(["lib1::0", "priv::p1::0"]);
    const vaultHit = allRes.hits.find((h) => h.chunkId === "priv::p1::0")!;
    expect(vaultHit.hasEvidenceWarning).toBe(true);
    expect(vaultHit.anchorWarnings?.[0]?.state).toBe("missing");

    // Conversation session without grant must NOT search Library even under scope="all", and scope="library" throws AccessDeniedError
    searchLibrary.mockClear();
    const convRes = await fed.search(convAccess, {
      query: "急停",
      scope: "all",
      mode: "fast",
    });
    expect(searchLibrary).not.toHaveBeenCalled();
    expect(convRes.hits.map((h) => h.chunkId)).toEqual(["priv::p1::0"]);
    await expect(
      fed.search(convAccess, { query: "急停", scope: "library", mode: "fast" }),
    ).rejects.toThrow(AccessDeniedError);

    // End-to-end FederatedSearchEngine.search(..., { mode: "deep" }) wires lookupCorpusTitles from listVaultTargets + listFiles
    const deepFallbackFed = new FederatedSearchEngine({
      scorer,
      listVaultTargets: async () => [
        { id: "v-seed", sourceKind: "vault", path: "seed.md", title: "Calibration Short" },
      ],
      listLibraryTargets: async () => [],
      listLibraryFiles: async () => [
        {
          fileId: "f-bin",
          origin: "upload",
          rootId: "",
          path: "uploads/f-bin/Brake Relay Hardware Calibration Specification.pdf",
          relPath: "uploads/f-bin/Brake Relay Hardware Calibration Specification.pdf",
          absPath: "Brake Relay Hardware Calibration Specification.pdf",
          filename: "Brake Relay Hardware Calibration Specification.pdf",
          mediaType: "application/pdf",
          format: "pdf",
          sizeBytes: 100,
          mtimeMs: 1,
          sha256: "a".repeat(64),
          stores: [],
          agents: [],
          parseStatus: "ready",
          dirty: false,
          firstChunkId: "f-bin::0",
        },
      ],
      searchVault: async (_a, input) => {
        const q = input.query.toLowerCase();
        if (q === "calibration") {
          return [
            {
              chunkId: "v-seed::0",
              sourceKind: "vault",
              sourceId: "v-seed",
              title: "Calibration Short",
              heading: "",
              path: "seed.md",
              startLine: 1,
              endLine: 2,
              text: "Calibration relies on Brake Relay Hardware.",
              score: 0.8,
            },
          ];
        }
        return [];
      },
      searchLibrary: async (input) => {
        const q = input.query.toLowerCase();
        if (q.includes("brake relay hardware calibration specification")) {
          return [
            {
              chunkId: "f-bin::0",
              sourceKind: "library",
              sourceId: "f-bin",
              title: "Brake Relay Hardware Calibration Specification.pdf",
              heading: "",
              path: "uploads/f-bin/Brake Relay Hardware Calibration Specification.pdf",
              startLine: 1,
              endLine: 2,
              text: "Target spec 15ms",
              score: 0.95,
            },
          ];
        }
        return [];
      },
    });
    const fedDeepFallbackRes = await deepFallbackFed.search(privAccess, {
      query: "calibration",
      scope: "all",
      mode: "deep",
      maxHops: 1,
    });
    expect(fedDeepFallbackRes.trace?.hops[1]?.titleFallbacks[0]?.matchedTitle).toContain(
      "Brake Relay Hardware Calibration Specification",
    );
    expect(fedDeepFallbackRes.hits.some((h) => h.chunkId === "f-bin::0")).toBe(true);
  });

  it("wires FederatedSearchEngine over real StorageHost + LibraryStorage (fast, deep with proper-noun title fallback, match, and missing anchor warning)", async () => {
    configureRegexMatch({ enabled: true, tester: localRegexTester });
    const dir = mkdtempSync(path.join(tmpdir(), "sag-fed-int-"));
    const stateDir = path.join(dir, "state");
    const storeDir = path.join(dir, "store");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    const libDb = openVerifiedDatabase(path.join(stateDir, "library.sqlite"));
    ensureLibrarySchema(libDb);
    const lib = new LibraryStorage({
      libraryRoot: path.join(stateDir, "library"),
      db: libDb,
      stateDir,
    });
    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath: path.join(storeDir, "state.sqlite"),
      vaultDir,
    });

    try {
      const access = resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        write: true,
      });

      const uploaded = await lib.uploadBuffer({
        filename: "servo-manual.md",
        buffer: Buffer.from(
          "# Servo Manual\nERR_SERVO_909 requires Brake Relay calibration at 15ms.",
          "utf8",
        ),
        stores: ["default"],
        canReadLibrary: true,
      });
      const cited = await lib.uploadBuffer({
        filename: "deleted-ref.txt",
        buffer: Buffer.from("原始引用规范内容", "utf8"),
        stores: ["default"],
        canReadLibrary: true,
      });

      const pageReceipt = await host.savePage(access, {
        requestId: "req-fed-1",
        type: "concept",
        title: "伺服急停排查",
        body: "急停故障触发时需参考 Servo Calibration Guide 中的继电器参数。",
        evidence: [
          {
            sourceKind: "library",
            fileId: cited.fileId,
            path: cited.path,
            sha256: cited.sha256,
            startLine: 1,
            endLine: 1,
            quote: "原始引用规范内容",
          },
        ],
      });
      expect(pageReceipt.state).toBe("published");

      // Delete cited file and reconcile -> Vault page remains active with missing anchor badge
      await lib.deleteUpload(cited.fileId, { canReadLibrary: true });
      const targetInfo = lib.checkAnchorTarget({
        sourceKind: "library",
        sourceId: cited.fileId,
        path: cited.path,
        sha256: cited.sha256,
        storeKey: "default",
        canReadLibrary: true,
      });
      await host.reconcileAnchors(access, {
        [`${cited.fileId}|${cited.path}`]: targetInfo,
      });

      const scorer = createScorer(
        {
          provider: "rerank-http",
          baseUrl: "https://rerank.example",
          allowPrivateNetwork: false,
          timeoutMs: 5000,
          maxConcurrency: 4,
          batchTokenBudget: 24000,
        },
        undefined,
        (async (_url: string | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { documents: string[] };
          return new Response(
            JSON.stringify({
              results: body.documents.map((doc, idx) => ({
                index: idx,
                relevance_score: doc.includes("15ms") ? 0.98 : 0.72,
              })),
            }),
            { status: 200 },
          );
        }) as never,
      );

      const fed = new FederatedSearchEngine({
        storageClient: host as never,
        libraryClient: lib as never,
        scorer,
      });

      // fast mode merges Vault + Library and attaches missing anchor warning to Vault hit
      const fastRes = await fed.search(access, {
        query: "急停",
        scope: "all",
        mode: "fast",
      });
      expect(fastRes.hits.some((h) => h.sourceKind === "vault" && h.hasEvidenceWarning)).toBe(true);
      expect(fastRes.hits[0]?.anchorWarnings?.[0]?.state).toBe("missing");

      // deep mode runs SAG2 with real StorageHost + LibraryStorage
      const deepRes = await fed.search(access, {
        query: "急停",
        scope: "all",
        mode: "deep",
        maxHops: 1,
      });
      expect(deepRes.degraded).toBe(false);
      expect(deepRes.trace?.hops.length).toBeGreaterThanOrEqual(1);

      // match mode scans authorized Vault + Library files
      const matchRes = await fed.search(access, {
        query: "ERR_SERVO_\\d+",
        scope: "all",
        mode: "match",
        regex: true,
      });
      expect(matchRes.hits).toHaveLength(1);
      expect(matchRes.hits[0]!.sourceId).toBe(uploaded.fileId);

      // Vault-only lifecycle, occurred*, and due* filters enforced end-to-end via FederatedSearchEngine + StorageHost
      const remOut = await host.remember(access, {
        requestId: "req-filter-rem-1",
        items: [
          {
            kind: "commitment",
            text: "巡检刹车继电器响应时间",
            occurred_at: "2026-12-03",
            due_at: "2026-12-10",
            origin: "source",
            attribution: "qa",
            evidence: [
              {
                sourceKind: "library",
                fileId: uploaded.fileId,
                path: uploaded.path,
                sha256: uploaded.sha256,
                quote: "q1",
              },
            ],
          },
          {
            kind: "commitment",
            text: "巡检刹车继电器 legacybaud999 老旧任务",
            occurred_at: "2026-11-01",
            due_at: "2026-11-15",
            origin: "source",
            attribution: "qa",
            evidence: [
              {
                sourceKind: "library",
                fileId: uploaded.fileId,
                path: uploaded.path,
                sha256: uploaded.sha256,
                quote: "q2",
              },
            ],
          },
        ],
      });
      const rec1 = await host.record(access, { id: remOut.recordIds[0]! });
      const rec2 = await host.record(access, { id: remOut.recordIds[1]! });
      expect(rec1.record && rec2.record).toBeTruthy();

      // Supersede rec2 so we have both active (rec1) and superseded (rec2)
      const corrRes = await host.correct(access, {
        requestId: "req-filter-corr-1",
        id: remOut.recordIds[1]!,
        expectedRevision: rec2.record!.revision,
        expectedHash: rec2.record!.hash,
        reason: "更新巡检时间",
        replacement: {
          kind: "claim",
          title: "新版巡检刹车继电器任务",
          body: "新版巡检刹车继电器任务",
          claim_kind: "commitment",
          assertion_origin: "source",
          occurred_at: "2026-12-05",
          due_at: "2026-12-20",
          attribution: "qa",
          evidence: [
            {
              sourceKind: "library",
              fileId: uploaded.fileId,
              path: uploaded.path,
              sha256: uploaded.sha256,
              quote: "q3",
            },
          ],
        },
      });
      expect(corrRes.state).toBe("published");

      const occurredMatch = await fed.search(access, {
        query: "刹车继电器",
        scope: "all",
        mode: "fast",
        occurredAt: "2026-12-03",
      });
      expect(occurredMatch.hits.map((h) => h.sourceId)).toEqual([remOut.recordIds[0]!]);

      const dueRangeMatch = await fed.search(access, {
        query: "刹车继电器",
        scope: "all",
        mode: "fast",
        dueAfter: "2026-12-15",
        dueBefore: "2026-12-25",
      });
      expect(dueRangeMatch.hits.map((h) => h.sourceId)).toEqual([corrRes.replacementId!]);

      const activeOnly = await fed.search(access, {
        query: "legacybaud999",
        scope: "vault",
        mode: "fast",
        lifecycle: "active",
        includeHistory: true,
      });
      expect(activeOnly.hits).toHaveLength(0);

      const supersededOnly = await fed.search(access, {
        query: "刹车继电器",
        scope: "vault",
        mode: "fast",
        lifecycle: "superseded",
      });
      expect(supersededOnly.hits.map((h) => h.sourceId)).toEqual([remOut.recordIds[1]!]);
      expect(supersededOnly.hits[0]!.supersededBy).toBe(corrRes.replacementId);

      const withdrawnOnly = await fed.search(access, {
        query: "刹车继电器",
        scope: "vault",
        mode: "fast",
        lifecycle: "withdrawn",
      });
      expect(withdrawnOnly.hits).toHaveLength(0);

      // Proper-noun zero-hit fallback to longest multi-word corpus title
      const fallbackSag2 = await runSag2DeepSearch({
        query: "calibration",
        scorer,
        maxHops: 1,
        lookupCorpusTitles: () => [
          "Calibration Short",
          "Brake Relay Hardware Calibration Specification",
        ],
        searchFts: async ({ query }) => {
          const q = query.toLowerCase();
          if (q.includes("brake relay hardware calibration specification")) {
            return [
              {
                id: "t-hit",
                sourceKind: "library",
                sourceId: "f-title",
                title: "Brake Relay Hardware Calibration Specification",
                heading: "",
                path: "manual.md",
                startLine: 1,
                endLine: 2,
                text: "Target spec 15ms",
                score: 0.9,
                bm25Score: 0.9,
              },
            ];
          }
          if (q === "calibration") {
            return [
              {
                id: "seed-1",
                sourceKind: "vault",
                sourceId: "v-seed",
                title: "Seed",
                heading: "",
                path: "seed.md",
                startLine: 1,
                endLine: 2,
                text: "Calibration relies on Brake Relay Hardware.",
                score: 0.8,
                bm25Score: 0.8,
              },
            ];
          }
          return [];
        },
        dfLookup: async () => 1,
        totalChunks: 10,
      });
      expect(fallbackSag2.trace.hops[1]?.titleFallbacks[0]?.matchedTitle).toBe(
        "Brake Relay Hardware Calibration Specification",
      );
      expect(fallbackSag2.hits.some((h) => h.id === "t-hit")).toBe(true);
    } finally {
      await host.close();
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("paginates fast, deep, and match search cleanly without repeating page 1 or overshooting exact boundaries", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-page-search-"));
    const access = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "owner-private" },
    });

    try {
      const targetFiles = [0, 1, 2, 3].map((i) => {
        const p = path.join(dir, `doc-${i}.md`);
        const text = `NeedleMatch line in doc ${i}`;
        const fsPath = p;
        return { id: `doc-${i}`, path: fsPath, title: `Doc ${i}`, text };
      });
      const { writeFileSync } = await import("node:fs");
      for (const f of targetFiles) {
        writeFileSync(f.path, f.text, "utf8");
      }

      const rawHits = [0, 1, 2, 3].map((i) => ({
        chunkId: `v-${i}::0`,
        sourceKind: "vault" as const,
        sourceId: `v-${i}`,
        title: `Doc ${i}`,
        heading: "",
        path: targetFiles[i]!.path,
        startLine: 1,
        endLine: 1,
        text: `pagetoken doc ${i}`,
        score: 0.95 - i * 0.1,
        bm25: -(4 - i),
      }));

      const scorer = createScorer(
        {
          provider: "rerank-http",
          baseUrl: "https://rerank.example",
          allowPrivateNetwork: false,
          timeoutMs: 5000,
          maxConcurrency: 4,
          batchTokenBudget: 24000,
        },
        undefined,
        (async (_url: string | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { documents: string[] };
          return new Response(
            JSON.stringify({
              results: body.documents.map((doc, idx) => {
                const m = /doc (\d+)/.exec(doc);
                const rank = m ? Number(m[1]) : idx;
                return { index: idx, relevance_score: 0.99 - rank * 0.1 };
              }),
            }),
            { status: 200 },
          );
        }) as never,
      );

      const fed = new FederatedSearchEngine({
        scorer,
        searchVault: async (_a, input) => {
          const off = input.offset ?? 0;
          const lim = input.limit ?? 20;
          return rawHits.slice(off, off + lim);
        },
        listVaultTargets: async () =>
          targetFiles.map((f) => ({
            id: f.id,
            sourceKind: "vault" as const,
            path: f.path,
            title: f.title,
          })),
      });

      // Fast mode: 4 hits total, limit=2 => page 1 hasMore=true, page 2 hasMore=false (exact boundary)
      const fastP1 = await fed.search(access, { query: "pagetoken", mode: "fast", limit: 2, offset: 0 });
      const fastP2 = await fed.search(access, { query: "pagetoken", mode: "fast", limit: 2, offset: 2 });
      expect(fastP1.hits.map((h) => h.chunkId)).toEqual(["v-0::0", "v-1::0"]);
      expect(fastP1.hasMore).toBe(true);
      expect(fastP2.hits.map((h) => h.chunkId)).toEqual(["v-2::0", "v-3::0"]);
      expect(fastP2.hasMore).toBe(false);

      // Deep mode: 4 hits total, limit=2 => page 2 returns items 2,3 instead of repeating 0,1
      const deepP1 = await fed.search(access, { query: "pagetoken", mode: "deep", maxHops: 0, limit: 2, offset: 0 });
      const deepP2 = await fed.search(access, { query: "pagetoken", mode: "deep", maxHops: 0, limit: 2, offset: 2 });
      expect(deepP1.hits.map((h) => h.chunkId)).toEqual(["v-0::0", "v-1::0"]);
      expect(deepP1.hasMore).toBe(true);
      expect(deepP2.hits.map((h) => h.chunkId)).toEqual(["v-2::0", "v-3::0"]);
      expect(deepP2.hasMore).toBe(false);

      // Match mode: 4 hits total, limit=2 => page 2 returns items 2,3 and stops at exact boundary
      const matchP1 = await fed.search(access, { query: "NeedleMatch", mode: "match", limit: 2, offset: 0 });
      const matchP2 = await fed.search(access, { query: "NeedleMatch", mode: "match", limit: 2, offset: 2 });
      expect(matchP1.hits.map((h) => h.sourceId)).toEqual(["doc-0", "doc-1"]);
      expect(matchP1.hasMore).toBe(true);
      expect(matchP2.hits.map((h) => h.sourceId)).toEqual(["doc-2", "doc-3"]);
      expect(matchP2.hasMore).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
