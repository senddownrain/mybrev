/**
 * Refuses a Web build that uses something Safari 15.4+ cannot run. Vite's
 * build target lowers syntax only: it turns a lookbehind literal into
 * `new RegExp(...)` and keeps newer methods, so the failure happens at runtime.
 *
 * This is a list of known traps, not a proof of compatibility.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseAst } from 'vite';

const LOOKBEHIND = /\(\?<[=!]/u;
// Method name → object it must be called on (null = any receiver).
const NEWER_METHODS = {
  isWellFormed: null, toWellFormed: null, withResolvers: 'Promise', fromAsync: 'Array',
  groupBy: 'Object', any: 'AbortSignal', timeout: 'AbortSignal',
  toSorted: null, toReversed: null, toSpliced: null,
};
// Vue wraps these array methods for reactive arrays; they run only if app code
// calls them, which this check still refuses in every other file.
const VENDOR_WRAPPERS = { 'vendor-vue': ['toSorted', 'toReversed', 'toSpliced'] };

export function findIncompatibilities(code, file = '') {
  const found = [];
  const allowed = Object.entries(VENDOR_WRAPPERS)
    .find(([chunk]) => path.basename(file).startsWith(chunk + '-'))?.[1] ?? [];
  const report = (problem, node) => found.push({ problem, excerpt: code.slice(node.start, node.start + 80) });
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Literal') {
      const text = node.regex?.pattern ?? (typeof node.value === 'string' ? node.value : '');
      if (LOOKBEHIND.test(text)) report('regex lookbehind (Safari 16.4)', node);
      if (node.regex?.flags.includes('v')) report('regex v flag (Safari 17)', node);
    } else if (node.type === 'TemplateElement' && LOOKBEHIND.test(node.value.raw)) {
      report('regex lookbehind (Safari 16.4)', node);
    } else if (node.type === 'StaticBlock') {
      report('class static block (Safari 16.4)', node);
    } else if (node.type === 'BinaryExpression' && node.left.type === 'PrivateIdentifier') {
      report('private-field `in` check (Safari 16.4)', node);
    } else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const { object, property, computed } = node.callee;
      const name = computed ? property.value : property.name;
      if (Object.hasOwn(NEWER_METHODS, name) && !allowed.includes(name)
        && (NEWER_METHODS[name] === null || object.name === NEWER_METHODS[name])) {
        report(NEWER_METHODS[name] ? `${object.name}.${name}()` : `${name}()`, node);
      }
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') visit(value);
  };
  visit(parseAst(code));
  return found;
}

export function checkBuild(directory) {
  const problems = [];
  let scripts = 0;
  const check = (name, code) => {
    scripts += 1;
    for (const item of findIncompatibilities(code, name)) problems.push({ file: name, ...item });
  };
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (/\.m?js$/u.test(entry.name)) check(path.relative(directory, file), readFileSync(file, 'utf8'));
    if (entry.name === 'index.html') {
      const inline = readFileSync(file, 'utf8').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/giu);
      let index = 0;
      for (const [, code] of inline) check(`${path.relative(directory, file)}#inline-${++index}`, code);
    }
  }
  return { scripts, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { scripts, problems } = checkBuild(process.argv[2] ?? 'dist');
  if (!scripts) throw new Error('No scripts found: build the Web first');
  if (problems.length) {
    for (const { file, problem, excerpt } of problems) console.error(`${file}: ${problem}: ${excerpt}`);
    console.error(`Browser compatibility check failed: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`Browser compatibility check passed (${scripts} scripts)`);
}
