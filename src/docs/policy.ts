export const EXCLUDED_DOC_DIRS = new Set(["release"]);
export const EXCLUDED_DOC_FILES = new Set(["coverage.md"]);

/** True for internal docs that must not appear in the public docs site or platform docs. */
export function isExcludedDocPath(relPath: string): boolean {
  const normalized = relPath.replace(/^\.\//, "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.some((part) => EXCLUDED_DOC_DIRS.has(part))) return true;
  const last = parts[parts.length - 1] ?? normalized;
  if (EXCLUDED_DOC_FILES.has(last)) return true;
  // Also match route/id forms without the .md suffix (e.g. "coverage", "release/foo").
  if (EXCLUDED_DOC_FILES.has(`${last}.md`)) return true;
  return false;
}
