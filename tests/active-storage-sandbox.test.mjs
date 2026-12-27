import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  KEEP_VARIABLE,
  buildActiveStorageInitializer,
} from "../tools/build-v86-image/active-storage.mjs";
import { buildArgs } from "../tools/build-v86-image/manifest-to-args.mjs";

test("l'initialiseur Active Storage fournit un Disk local, gardé et désarmable", () => {
  const source = buildActiveStorageInitializer();

  assert.match(source, /RAILSBOX_SANDBOX/);
  assert.match(source, new RegExp(KEEP_VARIABLE));
  assert.match(source, /"service" => "Disk"/);
  assert.match(source, /service = :railsbox_local/);
});

test("la démo peut installer la gem sans charger le moteur Active Storage", (t) => {
  const script = `
require "pathname"
module Rails
  def self.application = self
  def self.config = self
end
${buildActiveStorageInitializer()}
module Rails
  def self.root = Pathname.new("/app")
  def self.active_storage
    @storage ||= Struct.new(:service_configurations, :service).new
  end
end
${buildActiveStorageInitializer()}
abort unless Rails.active_storage.service == :railsbox_local
abort unless Rails.active_storage.service_configurations["railsbox_local"]["service"] == "Disk"
`;
  const result = spawnSync("ruby", ["-e", script], {
    encoding: "utf8",
    env: { ...process.env, RAILSBOX_SANDBOX: "1", [KEEP_VARIABLE]: "0" },
  });
  if (result.error && "code" in result.error && result.error.code === "ENOENT")
    return t.skip("Ruby absent");
  assert.equal(result.status, 0, result.stderr);
});

test("buildArgs ne l'émet que pour Active Storage et respecte le désarmement", () => {
  const common = { hasSeeds: false, appName: "demo" };
  const specs = new Map([["activestorage", "8.1.0"]]);

  const enabled = buildArgs({ manifest: { database: "sqlite3" }, specs, ...common });
  const absent = buildArgs({ manifest: { database: "sqlite3" }, specs: new Map(), ...common });
  const kept = buildArgs({
    manifest: { database: "sqlite3", env: { [KEEP_VARIABLE]: "1" } },
    specs,
    ...common,
  });

  assert.match(enabled.ACTIVE_STORAGE_INITIALIZER, /railsbox_local/);
  assert.equal(absent.ACTIVE_STORAGE_INITIALIZER, "");
  assert.equal(kept.ACTIVE_STORAGE_INITIALIZER, "");
});

test("les deux chemins de construction déposent le même initialiseur", () => {
  for (const path of [
    "tools/build-v86-image/Dockerfile",
    "tools/build-v86-image/base/app.Dockerfile",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /ARG ACTIVE_STORAGE_INITIALIZER/);
    assert.match(source, /zzz_railsbox_active_storage\.rb/);
  }
});
