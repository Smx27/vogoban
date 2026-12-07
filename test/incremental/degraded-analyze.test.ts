import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analysisExitCode, analyzeRepository } from "../../src/pipeline/analyze.ts";
import { SqliteGraphStore } from "../../src/store/sqlite.ts";
import { createLogger } from "../../src/log.ts";
import type { Plugin } from "../../src/plugins/types.ts";

const log = createLogger({ component: "test", level: "error", json: false });

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "vogoban-degraded-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "degraded-fixture", version: "1.0.0" }));
  writeFileSync(join(dir, "src", "index.ts"), "export const hello = 'world';\n");
  return dir;
}

describe("degraded analysis", () => {
  let repo: string;
  beforeAll(() => { repo = makeRepo(); });
  afterAll(() => { rmSync(repo, { recursive: true, force: true }); });

  test("crashed plugin records plugin-failed diagnostic but preserves partial graph", async () => {
    const db = join(repo, ".vogoban", "graph.db");
    mkdirSync(join(repo, ".vogoban"), { recursive: true });
    const store = new SqliteGraphStore(db);
    const broken: Plugin = {
      id: "test.broken",
      version: "0.0.1",
      category: "framework",
      async run() { throw new Error("boom: synthetic plugin failure"); },
    };
    try {
      const { repositoryId } = await analyzeRepository(repo, store, [broken], { semantic: false }, log);
      const diagnostics = store.findDiagnostics({ repositoryId, limit: 100000 });
      const failed = diagnostics.filter((d) => d.code === "plugin-failed");
      expect(failed.length).toBe(1);
      expect(failed[0]!.plugin).toBe("test.broken");
      expect(failed[0]!.message).toContain("boom: synthetic plugin failure");
      expect(failed[0]!.severity).toBe("error");
      expect(failed[0]!.recoverable).toBe(true);
      // A crashed plugin must not pass silently: the exit policy maps the diagnostic to code 4.
      expect(analysisExitCode(failed.map((d) => d.plugin ?? ""), false)).toBe(4);
      expect(analysisExitCode(failed.map((d) => d.plugin ?? ""), true)).toBe(0);
      // Partial graph was still produced (core file/repo entities exist).
      const stats = store.stats(repositoryId);
      const entities = Object.values(stats.entitiesByKind).reduce((n, v) => n + v, 0);
      expect(entities).toBeGreaterThan(0);
      expect(stats.files).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });

  test("analysisExitCode: 0 when healthy, 4 when degraded, 0 when degraded but explicitly allowed", () => {
    expect(analysisExitCode([], false)).toBe(0);
    expect(analysisExitCode([], true)).toBe(0);
    expect(analysisExitCode(["dotnet.roslyn"], false)).toBe(4);
    expect(analysisExitCode(["dotnet.roslyn"], true)).toBe(0);
  });
});
