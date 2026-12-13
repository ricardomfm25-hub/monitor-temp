"use strict";
// Protege contra regressoes de higiene do codigo:
// 1) texto corrompido por codificacao errada (UTF-8 lido como Windows-1252);
// 2) mensagens internas da base de dados devolvidas ao cliente HTTP;
// 3) dominio antigo ar3dparts fora das zonas marcadas como temporarias.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage"]);
const TEXT_EXT = new Set([".js", ".mjs", ".json", ".md", ".sql", ".ino", ".h", ".css", ".html", ".yml", ".yaml"]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (TEXT_EXT.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

// Padrao escrito com escapes para o proprio ficheiro nao o conter:
// A-til / A-circunflexo / a-circunflexo seguidos de um caracter de continuacao
// (U+0080-U+00BF ou pontuacao Windows-1252) = UTF-8 lido como Windows-1252.
const MOJIBAKE = new RegExp(
  "[\\u00C3\\u00C2\\u00E2][\\u0080-\\u00BF\\u20AC\\u201A\\u0192\\u201E\\u2026\\u2020\\u2021\\u02C6\\u2030\\u0160\\u2039\\u0152\\u017D\\u2018\\u2019\\u201C\\u201D\\u2022\\u2013\\u2014\\u02DC\\u2122\\u0161\\u203A\\u0153\\u017E\\u0178]"
);

test("nenhum ficheiro de texto tem codificacao corrompida (mojibake)", () => {
  const bad = [];
  for (const file of walk(ROOT)) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (MOJIBAKE.test(line)) bad.push(`${path.relative(ROOT, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], "Texto corrompido. Gravar sempre em UTF-8. Linhas: " + bad.join(", "));
});

test("server.js nao devolve mensagens internas ao cliente", () => {
  const src = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  const leaks = [];
  src.split("\n").forEach((line, i) => {
    if (/res\b[^\n]*\.json\(\{[^\n]*\b\w*[Ee]rror\??\.message\b/.test(line)) leaks.push(i + 1);
    if (/^\s*(detail|code):\s*\w*[Ee]rror\??\.(message|code)\b/.test(line)) leaks.push(i + 1);
  });
  assert.deepEqual(leaks, [], "Resposta HTTP com mensagem interna nas linhas: " + leaks.join(", "));
});

test("dominio antigo ar3dparts so aparece em linhas marcadas TEMPORARIO", () => {
  const src = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  const bad = [];
  src.split("\n").forEach((line, i) => {
    if (/ar3dparts/i.test(line) && !/TEMPORARIO/.test(line)) bad.push(i + 1);
  });
  assert.deepEqual(bad, [], "ar3dparts fora de zona temporaria: " + bad.join(", "));
});
