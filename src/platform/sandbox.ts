import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { platformLogger } from "./telemetry.ts";

/** Repository root (…/src/platform -> repo root). */
export const APP_DIR = join(import.meta.dir, "../..");
const SANDBOX_SCRIPT = join(import.meta.dir, "sandbox.sh");

export interface SandboxPlan {
  /** Analysis of untrusted repository code is confined (filesystem + network). */
  available: boolean;
  /** How confinement is achieved, for logs and the audit trail. */
  mode: "namespace-jail" | "static-only" | "trusted-unconfined";
  reason: string;
  /** `nugetDir` is the tenant's private NuGet root (tenantNugetDir): it is the only package cache the analysis can see or write. */
  wrap(command: string[], tenantDir: string, nugetDir: string, extraReadOnly?: string[]): string[];
  env(base: Record<string, string>, nugetDir: string): Record<string, string>;
}

/**
 * Every tenant gets its own NuGet root inside its tenant directory. `dotnet restore` runs repository-controlled
 * MSBuild logic (property functions can write files) and the jailed analyzer mounts the package cache read-write,
 * so a shared `$HOME/.nuget` would let one tenant's repository plant packages or metadata that another tenant's
 * analysis then reads. Isolation costs duplicate downloads per tenant.
 */
export const tenantNugetDir = (tenantDir: string) => join(tenantDir, ".nuget");

const log = platformLogger("sandbox");

/** Environment allowlist for the analyzer subprocess: only toolchain and correlation, never platform or provider secrets. */
const ALLOWED_ENV = /^(PATH|HOME|LANG|LC_[A-Z]+|TZ|TMPDIR|DOTNET_[A-Z_]+|NUGET_[A-Z_]+|MSBUILD[A-Z]*|VOGOBAN_(CORRELATION_ID|JOB_ID|MSBUILD_EVALUATION))$/;

function cleanEnv(base: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && ALLOWED_ENV.test(k)) out[k] = v;
  out.DOTNET_CLI_TELEMETRY_OPTOUT = "1";
  out.DOTNET_NOLOGO = "1";
  return out;
}

function unshareArgs() {
  return ["--user", "--map-root-user", "--mount", "--pid", "--fork", "--net"];
}

/** One-time probe: can we create a user+mount+PID+net namespace and actually run the real sandbox script end-to-end? */
function probe(): { ok: boolean; reason?: string } {
  try {
    const work = mkdtempSync(join(tmpdir(), "vogoban-jail-probe-"));
    const tenant = join(work, "tenant");
    const nuget = join(tenantNugetDir(tenant), "packages");
    mkdirSync(nuget, { recursive: true });
    // Probe with the real runtime (not just sh): if the JS runtime lives outside the default toolchain
    // mounts, the jail must still be able to execute it. A passing sh-only probe would falsely report
    // namespace-jail available and then fail actual analysis with exit 127.
    const runtime = process.execPath;
    const r = Bun.spawnSync(["unshare", ...unshareArgs(), "--", SANDBOX_SCRIPT, tenant, APP_DIR, sandboxDotnetDir(), tenantNugetDir(tenant), ...runtimeReadOnlyRoots(), "--", runtime, "-e", "console.log('__JAIL_OK__')"], { stdout: "pipe", stderr: "pipe" });
    rmSync(work, { recursive: true, force: true });
    if (r.exitCode === 0 && r.stdout.toString().includes("__JAIL_OK__")) return { ok: true };
    const err = r.stderr.toString().trim().split("\n").slice(-2).join(" | ");
    return { ok: false, reason: `sandbox probe failed (exit ${r.exitCode}${err ? `: ${err}` : ""})` };
  } catch (error) {
    return { ok: false, reason: `sandbox probe error: ${error instanceof Error ? error.message : String(error)}` };
  }
}

let cached: SandboxPlan | null = null;

/**
 * Decides how to confine repository analysis. Analysis evaluates repository-controlled build files (MSBuild
 * property functions can read files and environment), so untrusted repositories must not run with access to
 * the host, other tenants' data, or the network.
 *   namespace-jail   — confined to the toolchain, SDK, NuGet cache and one tenant directory; no network.
 *   static-only      — no sandbox available: MSBuild evaluation is disabled so no repository code is executed.
 *   trusted-unconfined — operator has declared repositories trusted (VOGOBAN_ANALYSIS_TRUST_REPOSITORIES=1).
 */
export function sandboxPlan(dotnetDir: string): SandboxPlan {
  if (cached) return cached;
  const trusted = process.env.VOGOBAN_ANALYSIS_TRUST_REPOSITORIES === "1";
  const probeResult = existsSync(SANDBOX_SCRIPT) ? probe() : { ok: false, reason: "sandbox script missing" };
  if (probeResult.ok) {
    cached = {
      available: true, mode: "namespace-jail", reason: "user+mount+net namespace jail",
      wrap: (command, tenantDir, nugetDir, extraReadOnly = []) => ["unshare", ...unshareArgs(), "--", SANDBOX_SCRIPT, tenantDir, APP_DIR, dotnetDir, nugetDir, ...extraReadOnly, "--", ...command],
      env: (base, nugetDir) => ({ ...cleanEnv(base), NUGET_PACKAGES: join(nugetDir, "packages"), HOME: tenantHome(nugetDir), DOTNET_CLI_HOME: tenantHome(nugetDir) }),
    };
  } else if (trusted) {
    cached = { available: false, mode: "trusted-unconfined", reason: `no namespace sandbox (${probeResult.reason}); VOGOBAN_ANALYSIS_TRUST_REPOSITORIES=1`, wrap: (c) => c, env: (base, nugetDir) => ({ ...cleanEnv(base), NUGET_PACKAGES: join(nugetDir, "packages"), HOME: tenantHome(nugetDir), DOTNET_CLI_HOME: tenantHome(nugetDir) }) };
  } else {
    cached = {
      available: false, mode: "static-only", reason: `no namespace sandbox (${probeResult.reason}); MSBuild evaluation disabled so repository build logic is not executed`,
      wrap: (c) => c, env: (base, nugetDir) => ({ ...cleanEnv(base), VOGOBAN_MSBUILD_EVALUATION: "0", NUGET_PACKAGES: join(nugetDir, "packages"), HOME: tenantHome(nugetDir), DOTNET_CLI_HOME: tenantHome(nugetDir) }),
    };
  }
  log.info("sandbox.plan", { mode: cached.mode, reason: cached.reason });
  if (cached.mode === "trusted-unconfined") log.warn("sandbox.trusted", { message: "repository analysis runs unconfined; only analyze trusted repositories" });
  return cached;
}

/** The tenant directory that owns a NuGet root; used as HOME so NuGet/dotnet user state (NuGet.Config, http cache, plugins) is per tenant too. */
const tenantHome = (nugetDir: string) => dirname(nugetDir);

export const sandboxDotnetDir = () => (process.env.VOGOBAN_DOTNET ? dirname(process.env.VOGOBAN_DOTNET) : existsSync(`${process.env.HOME}/.dotnet/dotnet`) ? `${process.env.HOME}/.dotnet` : "/usr/share/dotnet");

/** Read-only mounts needed for the current JS runtime and app dependencies when they live outside the default roots. */
export function runtimeReadOnlyRoots(): string[] {
  const roots = new Set<string>();
  const covered = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/opt"];
  const add = (p: string | null | undefined) => {
    if (!p || p === "/") return;
    if (covered.some((c) => p === c || p.startsWith(c + "/"))) return;
    // Already inside the app dir (mounted separately) or a temp probe dir — skip.
    if (p === APP_DIR || p.startsWith(APP_DIR + "/")) return;
    roots.add(p);
  };
  const candidates = [process.execPath];
  try { candidates.push(realpathSync(process.execPath)); } catch { /* ignore */ }
  for (const c of candidates) add(dirname(c));
  // node_modules is often a symlink (worktrees) pointing outside APP_DIR; mount its real target.
  const nm = join(APP_DIR, "node_modules");
  try { add(realpathSync(nm)); } catch { /* no node_modules */ }
  return [...roots];
}
