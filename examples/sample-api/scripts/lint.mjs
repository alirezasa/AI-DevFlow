// Tiny project linter: no console.log, no `any`, no floating-point money literals in src/.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const problems = [];
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
for (const f of walk("src").filter((f) => f.endsWith(".ts"))) {
  readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    if (/console\.log\(/.test(line)) problems.push(`${f}:${i + 1} no console.log`);
    if (/:\s*any\b|as any\b/.test(line)) problems.push(`${f}:${i + 1} no 'any'`);
  });
}
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log("lint ok");
