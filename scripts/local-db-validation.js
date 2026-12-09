"use strict";

// No dotenv, remote fallback, project creation or database reset.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "..");
const tests = ["preflight_schema_check.sql", "core_state_foundation_test.sql",
  "data_architecture_test.sql", "profile_authorization_guard_test.sql", "core_v1_reliability_test.sql"];

function localConnection(value) {
  let url;
  try { url = new URL(value); } catch { throw Error("local_database_url_required"); }
  // Literal loopback avoids DNS changes and libpq query-string overrides.
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.search || url.hash || url.pathname !== "/postgres" ||
      decodeURIComponent(url.username) !== "postgres") throw Error("local_database_destination_rejected");
  return { host: url.hostname === "[::1]" ? "::1" : url.hostname,
    port: Number(url.port || 54322), database: "postgres", user: "postgres",
    password: decodeURIComponent(url.password), ssl: false,
    connectionTimeoutMillis: 5000, statement_timeout: 120000 };
}

function manifest() {
  const migrations = fs.readdirSync(path.join(root, "supabase/migrations"))
    .filter(name => name.endsWith(".sql")).sort();
  return [...migrations.map(name => `supabase/migrations/${name}`),
    ...tests.map(name => `supabase/tests/${name}`)].map(file => ({ file,
    sha256: crypto.createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex") }));
}

async function main(action) {
  if (action === "plan") {
    console.log(JSON.stringify({ status: "PREPARED_NOT_EXECUTED", files: manifest() }, null, 2));
    return;
  }
  if (!["bootstrap", "sql-tests"].includes(action)) throw Error("use_plan_bootstrap_or_sql_tests");
  const options = localConnection(process.env.STS_LOCAL_DATABASE_URL);
  const { Client } = require("pg");
  const client = new Client(options);
  await client.connect();
  try {
    const { rows: [state] } = await client.query(`select
      to_regclass('auth.users') is not null as supabase_auth,
      current_setting('server_version_num')::integer >= 170000 as version_ok,
      exists(select 1 from pg_roles where rolname='service_role' and rolbypassrls) as service_role_ok,
      exists(select 1 from pg_roles where rolname='authenticated') as authenticated_ok,
      exists(select 1 from pg_tables where schemaname='public') as has_public_tables`);
    if (!state.supabase_auth || !state.version_ok || !state.service_role_ok || !state.authenticated_ok)
      throw Error("isolated_supabase_postgres17_required");
    if (action === "bootstrap" && state.has_public_tables) throw Error("bootstrap_requires_empty_public_schema_no_reset_performed");
    const files = manifest().filter(entry => entry.file.includes(action === "bootstrap" ? "/migrations/" : "/tests/"));
    for (const entry of files) {
      await client.query(fs.readFileSync(path.join(root, entry.file), "utf8"));
      // Baseline is a pg_dump: do not carry its disabled body/RLS checks forward.
      await client.query("reset all; reset role;");
      await client.query("set statement_timeout = '120s'");
      console.log(`PASS ${entry.file} sha256=${entry.sha256}`);
    }
  } finally { await client.end(); }
}

if (require.main === module) main(process.argv[2]).catch(error => {
  // Do not print connection strings, credentials or fixture values.
  console.error(`local_validation_failed: ${error.code || error.message}`);
  process.exitCode = 1;
});
module.exports = { localConnection, manifest };
