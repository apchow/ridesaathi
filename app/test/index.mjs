// Node 22's `node --test app/test/` runs this directory as one module (package.json "main"), so this
// file imports every *.test.mjs here. When the test runner picks files itself (`node --test` with no
// arguments, or a glob), it runs each test file on its own and this file does nothing.
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
if (resolve(process.argv[1] || "") === here) {
  for (const f of readdirSync(here).filter((f) => f.endsWith(".test.mjs")).sort()) await import(`./${f}`);
}
