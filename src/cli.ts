// crl: the lab's command line.
//   crl dev [--limit N]      run every design on the dev company, write results/dev.json
//   crl heldout              run the held-out company once (refuses if results/heldout.lock exists)
//   crl claims [--split S]   check the pre-registered claims (default: held-out)
//   crl readme               regenerate README.md and docs/charts from the results
//   crl serve                start the HTTP service on a demo company

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { repoPath } from "./config.js";
import { evaluate, loadClaims } from "./lab/claims.js";
import { renderReadme } from "./lab/report.js";
import { runStudy, type StudyResult } from "./lab/study.js";

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

function write(name: string, r: StudyResult): void {
  mkdirSync(repoPath("results"), { recursive: true });
  mkdirSync(repoPath("web", "public", "data"), { recursive: true });
  const text = `${JSON.stringify(r, null, 1)}\n`;
  writeFileSync(repoPath("results", `${name}.json`), text);
  writeFileSync(repoPath("web", "public", "data", `${name}.json`), text);
}

async function main(): Promise<void> {
  switch (cmd) {
    case "dev": {
      const limit = flag("limit") ? Number(flag("limit")) : undefined;
      const r = await runStudy("dev", { limitRequests: limit, log: console.log });
      write(limit ? "dev-sample" : "dev", r);
      break;
    }
    case "heldout": {
      const lock = repoPath("results", "heldout.lock");
      if (existsSync(lock))
        throw new Error("held-out already run: results/heldout.lock exists. The first run is the result.");
      const dirty = execSync("git status --porcelain configs/claims.yml", { cwd: repoPath() })
        .toString()
        .trim();
      const tracked = execSync("git ls-files configs/claims.yml", { cwd: repoPath() }).toString().trim();
      if (!tracked || dirty) throw new Error("commit and push configs/claims.yml before the held-out run");
      const head = execSync("git rev-parse HEAD", { cwd: repoPath() }).toString().trim();
      const r = await runStudy("heldout", { log: console.log });
      write("heldout", r);
      const digest = createHash("sha256")
        .update(readFileSync(repoPath("results", "heldout.json")))
        .digest("hex")
        .slice(0, 16);
      writeFileSync(lock, `claims_commit: ${head}\nresults_sha256_16: ${digest}\n`);
      console.log(`held-out written, lock ${digest}`);
      break;
    }
    case "claims": {
      const split = flag("split") ?? "heldout";
      const r = JSON.parse(readFileSync(repoPath("results", `${split}.json`), "utf8")) as StudyResult;
      const results = loadClaims().map((c) => evaluate(c, r));
      for (const c of results) console.log(`${c.holds ? "HOLDS " : "FAILS "} ${c.id}: ${c.lhs} vs ${c.rhs}`);
      writeFileSync(repoPath("results", `claims-${split}.json`), `${JSON.stringify(results, null, 1)}\n`);
      console.log(`${results.filter((c) => c.holds).length} of ${results.length} hold`);
      break;
    }
    case "readme":
      renderReadme();
      break;
    case "serve": {
      const { startDemoServer } = await import("./service/demo.js");
      await startDemoServer(Number(process.env.PORT ?? 8080));
      break;
    }
    default:
      console.log("usage: crl dev|heldout|claims|readme|serve");
      process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
