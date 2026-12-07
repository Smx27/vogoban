import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteGraphStore } from "../../src/store/sqlite.ts";

test("human conflicts output distinguishes conflicts with the same subject", async () => {
  const root = mkdtempSync(join(tmpdir(), "vogoban-conflicts-"));
  const db = join(root, "graph.db");
  const repositoryId = "repo_fixture";
  const store = new SqliteGraphStore(db);
  try {
    store.saveRepositoryGraph(
      { id: repositoryId, name: "fixture", rootPath: root, remoteUrl: null, branch: null, commit: null, dirty: false },
      { id: "run_fixture", repositoryId, commit: null, startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z", schemaVersion: 1, analyzerVersion: "test", pluginVersions: {}, stats: {} },
      [],
      {
        entities: [], relationships: [], unresolved: [], diagnostics: [],
        conflicts: [
          { id: "conflict_one123", repositoryId, kind: "duplicate-registration", subject: "Checkout", factIds: ["fact_registration_a"], severity: "warning", status: "unresolved", description: "Checkout was registered twice", provenance: [] },
          { id: "conflict_two456", repositoryId, kind: "duplicate-registration", subject: "Checkout", factIds: ["fact_registration_b"], severity: "warning", status: "unresolved", description: "Checkout was registered twice", provenance: [] },
        ],
      },
    );
  } finally {
    store.close();
  }

  try {
    const process = Bun.spawn(["bun", join(import.meta.dir, "../../src/cli/main.ts"), "conflicts", "--db", db], { stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([
      process.exited,
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);
    expect(code).toBe(0);
    expect(err).toBe("");
    const lines = out.trim().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("Checkout");
    expect(lines[0]).toContain("conflict_o");
    expect(lines[2]).toContain("conflict_t");
    expect(lines[1]).toContain("fact_registration_a");
    expect(lines[3]).toContain("fact_registration_b");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
