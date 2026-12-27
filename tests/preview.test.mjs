import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("aperçu facultatif, local et limité à 200 Kio", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "railsbox-preview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const index = join(dir, "index.html");
  const source = readFileSync("public/index.html", "utf8");
  writeFileSync(index, source);
  const run = (app) =>
    execFileSync(process.execPath, ["tools/preview.mjs", app, dir], { stdio: "pipe" });
  run(dir);
  assert.equal(readFileSync(index, "utf8"), source);
  run("tools/demo-app/demo");
  assert.match(readFileSync(index, "utf8"), /id="apercu"><img src="railsbox-preview.jpg"/);
  const jpg = join(dir, "railsbox-preview.jpg");
  assert.deepEqual(readFileSync(jpg), readFileSync("tools/demo-app/demo/railsbox-preview.jpg"));
  writeFileSync(jpg, "<html>");
  assert.throws(() => run(dir), /JPEG attendu/);
  writeFileSync(jpg, Buffer.alloc(200 * 1024 + 1));
  assert.throws(() => run(dir), /200 Kio/);
});
