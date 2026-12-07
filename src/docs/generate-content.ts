/** Regenerates src/platform/public/doc-content.ts from docs/ while excluding internal docs.
 *  Run: bun src/docs/generate-content.ts
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isExcludedDocPath } from "./policy.ts";

const root = process.cwd();
const docsDir = join(root, "docs");
const outFile = join(root, "src/platform/public/doc-content.ts");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".md")) out.push(full);
  }
  return out;
}

const files = walk(docsDir)
  .map((full) => ({ full, rel: relative(docsDir, full).replace(/\\/g, "/") }))
  .filter((f) => !isExcludedDocPath(f.rel))
  .sort((a, b) => a.rel.localeCompare(b.rel));

const entries = files.map(({ full, rel }) => {
  const content = readFileSync(full, "utf8");
  return `  ${JSON.stringify(rel)}: ${JSON.stringify(content)}`;
});

const out = `// Generated from docs/ by src/docs/generate-content.ts. The Markdown files remain the source of truth.
export const DOC_CONTENT: Readonly<Record<string, string>> = Object.freeze(
{
${entries.join(",\n")}
});
`;
writeFileSync(outFile, out);
console.log(`wrote ${files.length} docs to ${relative(root, outFile)}`);
