#!/usr/bin/env node
/**
 * StitchFlow Automated Multilingual Quality Gate (en / ta / hi)
 *
 * Checks:
 *  1. Valid JSON, no duplicate keys, no empty values across all 9 namespaces x 3 languages
 *  2. 100% key parity (missing & orphaned keys) & value type parity
 *  3. Interpolation variable parity ({{var}}) across en, ta, hi
 *  4. No accidental English duplicates in ta / hi (excluding documented technical allowlist)
 *  5. AST check across app/ and src/: all static t('ns:key') / i18n.t('ns:key') calls resolve cleanly
 */

const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'src/i18n/locales');
const LANGS = ['en', 'ta', 'hi'];
const NAMESPACES = [
  'common',
  'auth',
  'production',
  'quality',
  'inventory',
  'packing',
  'reports',
  'errors',
  'notifications',
];

const TECHNICAL_SAME_AS_EN_ALLOWLIST = new Set([
  'common:appName',
  'production:extendedCapture',
]);

function flattenKeys(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenKeys(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

function extractVars(str) {
  if (typeof str !== 'string') return [];
  const matches = str.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) || [];
  return [...new Set(matches.map((m) => m.replace(/[\{\}\s]/g, '')))].sort();
}

function findDuplicateJsonKeys(raw) {
  const duplicates = [];
  const stack = [new Set()];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.endsWith('{')) {
      const keyMatch = trimmed.match(/^"([^"]+)"\s*:\s*\{/);
      if (keyMatch) {
        if (stack[stack.length - 1].has(keyMatch[1])) duplicates.push(keyMatch[1]);
        stack[stack.length - 1].add(keyMatch[1]);
      }
      stack.push(new Set());
      continue;
    }
    if (trimmed.startsWith('}')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const kv = trimmed.match(/^"([^"]+)"\s*:/);
    if (kv) {
      if (stack[stack.length - 1].has(kv[1])) duplicates.push(kv[1]);
      stack[stack.length - 1].add(kv[1]);
    }
  }
  return duplicates;
}

const failures = [];
const allKeys = new Set();

for (const ns of NAMESPACES) {
  const maps = {};
  for (const lang of LANGS) {
    const filePath = path.join(LOCALES_DIR, lang, `${ns}.json`);
    if (!fs.existsSync(filePath)) {
      failures.push(`Missing locale file: ${lang}/${ns}.json`);
      continue;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const dups = findDuplicateJsonKeys(raw);
    if (dups.length > 0) {
      failures.push(`Duplicate JSON keys in ${lang}/${ns}.json: ${dups.join(', ')}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      failures.push(`Invalid JSON in ${lang}/${ns}.json: ${err.message}`);
      continue;
    }
    const flat = flattenKeys(parsed);
    maps[lang] = flat;
    for (const [k, v] of Object.entries(flat)) {
      if (typeof v !== 'string' || !v.trim()) {
        failures.push(`Empty or non-string translation in ${lang}/${ns}.json -> ${k}`);
      }
    }
  }

  if (!maps.en || !maps.ta || !maps.hi) continue;

  const enKeys = Object.keys(maps.en);
  enKeys.forEach((k) => allKeys.add(`${ns}:${k}`));

  for (const lang of ['ta', 'hi']) {
    const langKeys = Object.keys(maps[lang]);
    for (const k of enKeys) {
      if (!(k in maps[lang])) {
        failures.push(`Missing ${lang} key: ${ns}:${k}`);
        continue;
      }
      const enVars = extractVars(maps.en[k]);
      const langVars = extractVars(maps[lang][k]);
      if (enVars.join(',') !== langVars.join(',')) {
        failures.push(
          `Interpolation mismatch in ${lang}/${ns}.json -> ${k}: expected [${enVars.join(',')}], got [${langVars.join(',')}]`,
        );
      }
      const fqKey = `${ns}:${k}`;
      if (
        !TECHNICAL_SAME_AS_EN_ALLOWLIST.has(fqKey) &&
        maps[lang][k] === maps.en[k] &&
        /[A-Za-z]{4,}/.test(maps.en[k])
      ) {
        failures.push(`Accidental English copy in ${lang}/${ns}.json -> ${k}`);
      }
    }
    for (const k of langKeys) {
      if (!(k in maps.en)) {
        failures.push(`Orphaned ${lang} key not present in en: ${ns}:${k}`);
      }
    }
  }
}

// AST verification of static t('ns:key') and i18n.t('ns:key') references across app/ & src/
function walkTs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

const tsFiles = [...walkTs(path.join(ROOT, 'app')), ...walkTs(path.join(ROOT, 'src'))];
let checkedReferences = 0;

for (const file of tsFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.startsWith('src/i18n/')) continue;
  const code = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  function visit(node) {
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const fn = node.expression.getText(sf);
      if ((fn === 't' || fn === 'i18n.t') && ts.isStringLiteral(node.arguments[0])) {
        const key = node.arguments[0].text;
        if (key.includes(':')) {
          checkedReferences += 1;
          if (!allKeys.has(key)) {
            failures.push(`Unresolved translation key in ${rel}: ${key}`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
}

console.log(
  `i18n:check scanned ${NAMESPACES.length} namespaces (${allKeys.size} keys x 3 languages) and ${checkedReferences} static t() calls across ${tsFiles.length} files.`,
);

if (failures.length > 0) {
  console.error(`\nFAILED with ${failures.length} i18n issue(s):`);
  for (const f of failures.slice(0, 60)) {
    console.error(`  - ${f}`);
  }
  if (failures.length > 60) {
    console.error(`  ... and ${failures.length - 60} more.`);
  }
  process.exit(1);
}

console.log('i18n:check PASSED (0 missing, 0 orphaned, 0 interpolation mismatches, 0 unresolved keys).');
