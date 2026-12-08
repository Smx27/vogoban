import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startPlatform, type Platform } from "./helpers.ts";

let p: Platform;

beforeAll(async () => {
  p = await startPlatform();
});

afterAll(async () => {
  await p.stop();
});

describe("platform public server docs 404", () => {
  test("excluded release/coverage docs return 404 on the platform server", async () => {
    const release = await fetch(`${p.base}/docs/release/release-check-0.18.0`);
    expect(release.status).toBe(404);

    const releaseReadme = await fetch(`${p.base}/docs/release/README`);
    expect(releaseReadme.status).toBe(404);

    const coverage = await fetch(`${p.base}/docs/coverage`);
    expect(coverage.status).toBe(404);

    const coverageMd = await fetch(`${p.base}/docs/coverage.md`);
    expect(coverageMd.status).toBe(404);
  });

  test("public docs still serve on the platform server", async () => {
    const res = await fetch(`${p.base}/docs/getting-started`);
    expect(res.status).toBe(200);
  });
});
