"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { localConnection, manifest } = require("../scripts/local-db-validation");

test("local SQL runner rejects remote, DNS and parameter-based destination overrides", () => {
  for (const value of [undefined, "postgres://postgres:x@db.example.com/postgres",
    "postgres://postgres:x@localhost/postgres", "postgres://postgres:x@127.0.0.1/postgres?host=db.example.com",
    "https://postgres:x@127.0.0.1/postgres", "postgres://postgres:x@127.0.0.1/production",
    "postgres://authenticated:x@127.0.0.1/postgres", "postgres://postgres:x@127.0.0.1/postgres#remote"])
    assert.throws(() => localConnection(value));
  assert.equal(localConnection("postgres://postgres:x@127.0.0.1:54322/postgres").host, "127.0.0.1");
  assert.equal(localConnection("postgres://postgres:x@[::1]:54322/postgres").host, "::1");
});

test("local validation plan fingerprints all migrations and includes reliability SQL", () => {
  const files = manifest();
  assert.equal(files[0].file, "supabase/migrations/000_legacy_cold_baseline.sql");
  assert.ok(files.some(item => item.file.endsWith("core_v1_reliability_test.sql")));
  assert.ok(files.every(item => /^[a-f0-9]{64}$/.test(item.sha256)));
});
