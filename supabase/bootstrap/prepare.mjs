import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const read = name => readFileSync(new URL(name,import.meta.url),"utf8").trim();
export const guard = read("verify_recovery.sql");
const source = read("recovery_after_0007.sql");
if (!/\nbegin;/i.test(source) || !/\ncommit;$/i.test(source)) throw Error("Unexpected transaction layout");
export const guarded = source.slice(0,-7) + guard + "\ncommit;\n";
if (pathToFileURL(process.argv[1]).href === import.meta.url)
  writeFileSync("build/recovery-guarded.sql",guarded);
