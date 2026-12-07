import { describe, expect, it } from "bun:test";
import { isExcludedDocPath } from "../../src/docs/policy.ts";
import { docGroups, docs, getDoc } from "../../src/platform/public/docs.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("public docs eligibility", () => {
  it("excludes internal release/coverage pages from the shared policy", () => {
    expect(isExcludedDocPath("coverage.md")).toBe(true);
    expect(isExcludedDocPath("release/README.md")).toBe(true);
    expect(isExcludedDocPath("release/release-check-0.18.0.md")).toBe(true);
    expect(isExcludedDocPath("release/release-gate-phase18.md")).toBe(true);
    expect(isExcludedDocPath("docs/release/foo.md")).toBe(true); // any path containing a release/ segment is internal
    expect(isExcludedDocPath("/docs/release/release-check-0.18.0")).toBe(true);
    expect(isExcludedDocPath("getting-started.md")).toBe(false);
    expect(isExcludedDocPath("cli/analyze.md")).toBe(false);
  });

  it("does not expose excluded docs in the platform docs model", () => {
    expect(docs.some((page) => /^release\//.test(page.id))).toBe(false);
    expect(docs.some((page) => page.id === "coverage.md")).toBe(false);
    expect(docGroups.flatMap((g) => g.pages).some((page) => /^release\//.test(page.id) || page.id === "coverage.md")).toBe(false);

    expect(getDoc("release/release-check-0.18.0")).toBeUndefined();
    expect(getDoc("release/README")).toBeUndefined();
    expect(getDoc("coverage")).toBeUndefined();
    expect(getDoc("coverage.md")).toBeUndefined();
    expect(getDoc("/docs/coverage")).toBeUndefined();
    expect(getDoc("/docs/release/release-check-0.18.0")).toBeUndefined();
  });

  it("keeps public docs content free of stale install/version strings", () => {
    const root = process.cwd();
    const app = readFileSync(join(root, "src/platform/public/app.ts"), "utf8");
    const docContent = readFileSync(join(root, "src/platform/public/doc-content.ts"), "utf8");

    expect(app).not.toContain("0.18.0");
    expect(app).not.toContain("vogoban-0.18.0-src.tar.gz");
    expect(app).toContain("npm install -g vogoban@beta");
    expect(app).toContain("vogoban --version");

    expect(docContent).not.toContain('"coverage.md"');
    expect(docContent).not.toContain('"release/');
    expect(docContent).not.toContain("vogoban-0.18.0-src.tar.gz");
    expect(docContent).not.toContain("0.18.0");
  });
});
