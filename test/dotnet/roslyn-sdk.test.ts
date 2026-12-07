import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseRoslynOutput } from "../../src/dotnet/roslyn.ts";

const root = process.cwd();
const cleanArchitecture = "/tmp/vogoban-audit/repos/CleanArchitecture";
const eShop = "/tmp/vogoban-audit/repos/eShopOnWeb";

describe("Roslyn process protocol and SDK selection", () => {
  test("ignores host stdout and accepts only analyzer response objects", () => {
    const warnings: string[] = [];
    const facts = parseRoslynOutput([
      "9.0.307 [/home/priya/dotnet/sdk]",
      JSON.stringify({ projectId: "p1", success: true, frameworks: [] }),
      JSON.stringify({ event: "not a project response" }),
    ].join("\n"), (line) => warnings.push(line));
    expect(facts.map((f) => f.projectId)).toEqual(["p1"]);
    expect(warnings).toEqual(["9.0.307 [/home/priya/dotnet/sdk]", '{"event":"not a project response"}']);
  });

  test("CleanArchitecture global.json works with mismatched DOTNET_ROOT and multiple SDK majors", async () => {
    if (!existsSync(join(cleanArchitecture, "global.json"))) return;
    const sdk = Bun.spawnSync(["dotnet", "--list-sdks"]);
    const majors = new Set(sdk.stdout.toString().match(/^\d+\./gm)?.map((x) => x.slice(0, -1)) ?? []);
    expect(majors.size).toBeGreaterThan(1);
    const proc = Bun.spawn(["bun", join(root, "src/cli/main.ts"), "analyze", cleanArchitecture, "--analyzers", "dotnet", "--json", "--db", join(tmpdir(), `roslyn-${crypto.randomUUID()}.db`)], {
      stdout: "pipe", stderr: "pipe", env: { ...process.env, DOTNET_ROOT: "/home/priya/dotnet" },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(code).toBe(0, stderr);
    const output = `${stdout}\n${stderr}`;
    expect(output).toContain('"entities": 2010');
    expect(output).toContain('"relationships": 5811');
    expect(output).not.toContain("plugin-failed");
    expect(output).not.toContain("JSON Parse error");
  }, 180_000);

  test("net8 eShop evaluates with newer installed SDKs", async () => {
    if (!existsSync(eShop)) return;
    const proc = Bun.spawn(["bun", join(root, "src/cli/main.ts"), "analyze", eShop, "--analyzers", "dotnet", "--db", join(tmpdir(), `roslyn-${crypto.randomUUID()}.db`)], {
      stdout: "pipe", stderr: "pipe", env: { ...process.env, DOTNET_ROOT: "/home/priya/dotnet" },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(code).toBe(0, stderr);
    const logs = `${stdout}\n${stderr}`;
    expect(logs).toContain("evaluation=msbuild");
    expect(logs).toContain("project=Web targetFramework=net8.0 evaluation=msbuild");
    expect(logs).toContain('project=Web frameworks=["net8.0"]');
    expect(logs).toContain("compilerErrors=0");
    expect(logs).not.toContain("no .NET SDK compatible with runtime 8");
  }, 180_000);
});
