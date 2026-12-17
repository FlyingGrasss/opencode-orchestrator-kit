#!/usr/bin/env node
// Package verification for opencode-orchestrator-kit. Dependency-free ESM for Node 20+.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');

const KIT_NAME = 'opencode-orchestrator-kit';
const MANIFEST_NAME = 'install-manifest.json';

const READONLY_AGENTS = ['kit-planner', 'kit-reviewer'];
const ALLOWED_READONLY_ACTIONS = new Set(['read', 'external_directory', 'glob', 'grep', 'skill']);
const KIT_SKILL_EXTERNAL_RESOURCE = '~/.config/opencode/skills/kit-*/*';

const REQUIRED_AGENTS = [
  'kit-orchestrator',
  'kit-big-orchestrator',
  'kit-planner',
  'kit-reviewer',
  'kit-worker',
];

const REQUIRED_SKILLS = [
  'kit-acceptance-check',
  'kit-analytics-design',
  'kit-api-hardening',
  'kit-cache-design',
  'kit-content-editor',
  'kit-delivery-planning',
  'kit-delivery-report',
  'kit-git-deployment',
  'kit-harness-state',
  'kit-nextjs-feature',
  'kit-project-conventions',
  'kit-reply-style',
  'kit-testing-policy',
  'kit-ui-feature',
];

const ALLOWED_IDS = new Set([...REQUIRED_AGENTS, ...REQUIRED_SKILLS]);

const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const AGENT_FILE_RE = /^kit-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const SKILL_DIR_RE = /^kit-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);

const REQUIRED_FILES = [
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'README.md',
  'package.json',
  MANIFEST_NAME,
  '.gitattributes',
  'examples/agent-models.opencode.jsonc',
];

const HOME_PATH_PATTERNS = [
  { label: 'absolute Windows user profile path', re: /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>|]+/gi },
  { label: 'absolute POSIX home directory path', re: /(?:^|[^\w.-])\/(?:home|Users)\/[A-Za-z0-9._-]+/g },
];

// Optional caller-supplied denylist for personal or private identifiers. The
// public package never embeds such terms: set KIT_VERIFY_PRIVATE_TERMS to a
// comma, semicolon, or newline separated list when verifying a private copy.
const PRIVATE_TERMS_ENV = 'KIT_VERIFY_PRIVATE_TERMS';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPrivateIdentityPattern(envValue) {
  if (typeof envValue !== 'string') return null;
  const terms = [];
  for (const raw of envValue.split(/[\n,;]+/)) {
    const term = raw.trim();
    if (term.length < 3) continue;
    const key = term.toLowerCase();
    if (!terms.includes(key)) terms.push(key);
  }
  if (terms.length === 0) return null;
  const alternation = terms
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  return new RegExp(`(?<![A-Za-z0-9_])(?:${alternation})(?![A-Za-z0-9_])`, 'gi');
}

const ALLOWED_ROOT_ENTRIES = new Set([
  '.github',
  '.gitattributes',
  '.gitignore',
  'examples',
  MANIFEST_NAME,
  'LICENSE',
  'package.json',
  'payload',
  'README.md',
  'scripts',
  'tests',
  'THIRD_PARTY_NOTICES.md',
]);

// Clone and worktree metadata is not part of the package contents.
const IGNORED_ROOT_ENTRIES = new Set(['.git']);

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g;

function isAllowedPublicEmail(address) {
  const lower = address.toLowerCase();
  return lower === 'git@github.com'
    || lower === 'noreply@github.com'
    || lower.endsWith('@users.noreply.github.com');
}

const SECRET_PATTERNS = [
  { label: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { label: 'GitHub fine-grained token', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { label: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { label: 'Stripe live secret key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g },
  { label: 'OpenAI/Anthropic-style API key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: 'AWS access key ID', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g },
  { label: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  { label: 'JSON Web Token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  {
    label: 'hard-coded credential assignment',
    re: /\b(?:[A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN|SECRET|PASSWORD)|api_key|apikey|client_secret|access_token|auth_token|private_key)\b\s*[:=]\s*["']?(?!<|\$|\{|your|example|placeholder|changeme|xxx|\.\.\.)[A-Za-z0-9_./+=-]{12,}/gi,
  },
];

const USAGE = `opencode-orchestrator-kit package verifier (Node 20+, dependency-free)

Usage:
  node scripts/verify-package.mjs [kit-root]
  node scripts/verify-package.mjs --root <kit-root>
  node scripts/verify-package.mjs --help

Checks the payload against install-manifest.json, agent/skill frontmatter and
kit-* references, portable model settings, required package files, expected
root entries, JSON/JSONC validity, and obvious credential or private-path
leaks. The optional KIT_VERIFY_PRIVATE_TERMS environment variable accepts a
comma, semicolon, or newline separated denylist of private identifiers to flag.
Exits non-zero on any finding. Without a kit root, the repository containing
this script is checked.`;

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true, root };
    if (arg === '--root') {
      if (index + 1 >= argv.length) throw new Error('--root requires a directory path');
      index += 1;
      root = path.resolve(argv[index]);
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown argument: ${arg}`);
    } else {
      root = path.resolve(arg);
    }
  }
  return { help: false, root };
}

function checkRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    return 'must be a non-empty relative path of at most 200 characters';
  }
  if (value.includes('\\') || value.includes('\0')) {
    return 'contains an unsafe character';
  }
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    return 'must be relative, not absolute';
  }
  const segments = value.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return `contains unsafe path segment ${JSON.stringify(segment)}`;
    }
    if (!SEGMENT_RE.test(segment) || segment.endsWith('.')) {
      return `contains unsupported path segment ${JSON.stringify(segment)}`;
    }
    if (RESERVED_RE.test(segment)) {
      return `contains reserved device name ${JSON.stringify(segment)}`;
    }
  }
  return null;
}

function classifyDestination(destination) {
  if (typeof destination !== 'string') {
    return { ok: false, kind: null, id: null, error: 'must be a string' };
  }
  const pathError = checkRelativePath(destination);
  if (pathError) return { ok: false, kind: null, id: null, error: pathError };
  const segments = destination.split('/');
  const top = segments[0];
  if (top === 'agents') {
    if (segments.length !== 2 || !AGENT_FILE_RE.test(segments[1])) {
      return {
        ok: false,
        kind: 'agent',
        id: null,
        error: 'must be a single kit-*.md file directly under agents/',
      };
    }
    return { ok: true, kind: 'agent', id: segments[1].slice(0, -3), error: null };
  }
  if (top === 'skills') {
    if (segments.length < 3 || !SKILL_DIR_RE.test(segments[1])) {
      return {
        ok: false,
        kind: 'skill',
        id: null,
        error: 'must be below a kit-* skill directory such as skills/kit-name/SKILL.md',
      };
    }
    return { ok: true, kind: 'skill', id: segments[1], error: null };
  }
  return {
    ok: false,
    kind: null,
    id: null,
    error: 'is outside the allowed kit locations (agents/ or skills/); provider and config files are out of scope',
  };
}

function parseJsonc(text) {
  let stripped = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    const next = text[index + 1];
    if (inString) {
      stripped += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      index += 2;
      while (index < text.length && text[index] !== '\n' && text[index] !== '\r') index += 1;
      if (index < text.length) stripped += text[index];
      continue;
    }
    if (ch === '/' && next === '*') {
      index += 2;
      let closed = false;
      while (index < text.length) {
        if (text[index] === '*' && text[index + 1] === '/') {
          index += 1;
          closed = true;
          break;
        }
        if (text[index] === '\n') stripped += '\n';
        index += 1;
      }
      if (!closed) throw new Error('unterminated block comment');
      continue;
    }
    stripped += ch;
  }
  let cleaned = '';
  inString = false;
  escaped = false;
  for (let index = 0; index < stripped.length; index += 1) {
    const ch = stripped[index];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let ahead = index + 1;
      while (ahead < stripped.length && /\s/.test(stripped[ahead])) ahead += 1;
      if (stripped[ahead] === '}' || stripped[ahead] === ']') continue;
    }
    cleaned += ch;
  }
  return JSON.parse(cleaned);
}

function decodeYamlScalar(raw) {
  let value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      value = JSON.parse(value);
    } catch {
      value = value.slice(1, -1);
    }
  } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    value = value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseFrontmatter(text) {
  const normalized = text.startsWith(String.fromCharCode(0xfeff)) ? text.slice(1) : text;
  const lines = normalized.split(/\r?\n/);
  if ((lines[0] || '').trim() !== '---') {
    return { error: 'missing YAML frontmatter' };
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      end = index;
      break;
    }
  }
  if (end === -1) return { error: 'unterminated YAML frontmatter' };
  const rawLines = lines.slice(1, end);
  const keys = new Map();
  const nonPortableKeys = [];
  for (const line of rawLines) {
    const keyMatch = /^[\t ]*([A-Za-z0-9_-]+)[\t ]*:[\t ]*(.*)$/.exec(line);
    if (keyMatch) {
      const rawKey = keyMatch[1];
      const key = rawKey.toLowerCase();
      if (['model', 'modelid', 'model_id', 'model-id', 'provider', 'providerid', 'provider_id', 'provider-id'].includes(key)) {
        if (!nonPortableKeys.includes(rawKey)) nonPortableKeys.push(rawKey);
      }
      if (line === line.trimStart()) {
        keys.set(key, decodeYamlScalar(keyMatch[2]));
      }
    }
  }
  return { keys, nonPortableKeys, rawLines, error: null };
}

function parsePermissionRules(rawLines) {
  const start = rawLines.findIndex((line) => /^permissions\s*:\s*(?:#.*)?$/.test(line));
  if (start === -1) return { error: 'missing permissions list' };
  const rules = [];
  let current = null;
  let sawList = false;
  for (let index = start + 1; index < rawLines.length; index += 1) {
    const line = rawLines[index];
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (!/^[\t ]/.test(line)) break;
    const itemMatch = /^[\t ]*-\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (itemMatch) {
      if (current) rules.push(current);
      current = { _line: index + 2, [itemMatch[1]]: decodeYamlScalar(itemMatch[2]) };
      sawList = true;
      continue;
    }
    const propMatch = /^[\t ]+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!propMatch || !current) return { error: `unsupported permissions syntax: ${line.trim()}` };
    if (Object.prototype.hasOwnProperty.call(current, propMatch[1])) {
      return { error: `duplicate permission key "${propMatch[1]}"` };
    }
    current[propMatch[1]] = decodeYamlScalar(propMatch[2]);
  }
  if (current) rules.push(current);
  if (!sawList || rules.length === 0) return { error: 'permissions must be a non-empty list' };
  for (const rule of rules) {
    const keys = Object.keys(rule).filter((key) => key !== '_line');
    if (keys.length !== 3 || !keys.includes('action') || !keys.includes('resource') || !keys.includes('effect')) {
      return { error: 'each permission rule must contain exactly action, resource, and effect' };
    }
    if (typeof rule.action !== 'string' || !rule.action
      || typeof rule.resource !== 'string' || !rule.resource
      || typeof rule.effect !== 'string' || !rule.effect) {
      return { error: 'permission rule action, resource, and effect must be non-empty strings' };
    }
  }
  return { rules, error: null };
}

function validateReadOnlyPermissionRules(rawLines, relPath, add) {
  const parsed = parsePermissionRules(rawLines);
  if (parsed.error) {
    add('permissions', `${parsed.error} in ${relPath}`);
    return;
  }
  const { rules } = parsed;
  const ruleText = (rule) => `${rule.action} "${rule.resource}" -> ${rule.effect}`;
  const first = rules[0];
  if (!(first.action === '*' && first.resource === '*' && first.effect === 'deny')) {
    add('permissions', `first permission rule must be default deny (*:* -> deny) in ${relPath} (found ${ruleText(first)})`);
  }

  const expectedRules = [
    { action: 'read', resource: '*', effect: 'allow', message: 'missing broad read allow rule (read "*" -> allow)' },
    { action: 'read', resource: '*.env', effect: 'ask', message: 'missing read ask rule for "*.env"' },
    { action: 'read', resource: '*.env.*', effect: 'ask', message: 'missing read ask rule for "*.env.*"' },
    { action: 'read', resource: '*.env.example', effect: 'allow', message: 'missing read allow rule for "*.env.example"' },
    {
      action: 'external_directory',
      resource: KIT_SKILL_EXTERNAL_RESOURCE,
      effect: 'allow',
      message: `missing narrow external_directory allow rule for "${KIT_SKILL_EXTERNAL_RESOURCE}"`,
    },
    { action: 'glob', resource: '*', effect: 'allow', message: 'missing inspection rule for "glob"' },
    { action: 'grep', resource: '*', effect: 'allow', message: 'missing inspection rule for "grep"' },
    { action: 'skill', resource: '*', effect: 'allow', message: 'missing inspection rule for "skill"' },
  ];
  const ruleKey = (action, resource, effect) => `${action}\0${resource}\0${effect}`;
  const expectedByKey = new Map(expectedRules.map((rule) => [ruleKey(rule.action, rule.resource, rule.effect), rule]));
  const indices = new Map();
  const seenTargets = new Map();

  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (index === 0) {
      if (rule.action === '*' && rule.resource === '*' && rule.effect === 'deny') {
        indices.set(ruleKey(rule.action, rule.resource, rule.effect), index);
      }
      continue;
    }
    if (rule.action === '*') {
      add('permissions', `wildcard action "*" is only allowed in the first default-deny rule in ${relPath}`);
      continue;
    }
    if (!ALLOWED_READONLY_ACTIONS.has(rule.action)) {
      add('permissions', `disallowed permission action "${rule.action}" in ${relPath}; read-only agents may only use read, external_directory, glob, grep, and skill`);
      continue;
    }
    if (rule.effect !== 'allow' && rule.effect !== 'ask') {
      add('permissions', `unexpected permission effect "${rule.effect}" for ${rule.action} in ${relPath}; only the first default-deny rule may deny`);
      continue;
    }
    const targetKey = `${rule.action}\0${rule.resource}`;
    if (seenTargets.has(targetKey)) {
      add('permissions', `duplicate permission rule for ${rule.action} "${rule.resource}" in ${relPath}`);
      continue;
    }
    seenTargets.set(targetKey, index);
    const key = ruleKey(rule.action, rule.resource, rule.effect);
    if (!expectedByKey.has(key)) {
      if (rule.action === 'external_directory') {
        add('permissions', `external_directory must be narrowly limited to "${KIT_SKILL_EXTERNAL_RESOURCE}" with effect allow in ${relPath} (found ${ruleText(rule)})`);
      } else if (rule.action === 'read') {
        add('permissions', `read permission rule ${ruleText(rule)} is not part of the read-only policy in ${relPath}`);
      } else {
        add('permissions', `${rule.action} must use resource "*" and effect allow in ${relPath} (found ${ruleText(rule)})`);
      }
      continue;
    }
    indices.set(key, index);
  }

  for (const expected of expectedRules) {
    const key = ruleKey(expected.action, expected.resource, expected.effect);
    if (!indices.has(key)) add('permissions', `${expected.message} in ${relPath}`);
  }

  const broadRead = indices.get(ruleKey('read', '*', 'allow'));
  const envAsk = indices.get(ruleKey('read', '*.env', 'ask'));
  const envWildcardAsk = indices.get(ruleKey('read', '*.env.*', 'ask'));
  const envExampleAllow = indices.get(ruleKey('read', '*.env.example', 'allow'));
  if (broadRead !== undefined && envAsk !== undefined && envAsk < broadRead) {
    add('permissions', `read permission for "*.env" must come after the broad read allow rule in ${relPath}`);
  }
  if (broadRead !== undefined && envWildcardAsk !== undefined && envWildcardAsk < broadRead) {
    add('permissions', `read permission for "*.env.*" must come after the broad read allow rule in ${relPath}`);
  }
  if (envAsk !== undefined && envExampleAllow !== undefined && envExampleAllow < envAsk) {
    add('permissions', `"*.env.example" allow must come after the "*.env" ask rule in ${relPath}`);
  }
  if (envWildcardAsk !== undefined && envExampleAllow !== undefined && envExampleAllow < envWildcardAsk) {
    add('permissions', `"*.env.example" allow must come after the "*.env.*" ask rule in ${relPath}`);
  }
}

function validateFrontmatter(text, relPath, expectedId, add, options = {}) {
  const parsed = parseFrontmatter(text);
  if (parsed.error) {
    add('frontmatter', `${parsed.error} in ${relPath}`);
    return;
  }
  const name = parsed.keys.get('name');
  if (typeof name !== 'string' || name.trim().length === 0) {
    add('frontmatter', `missing frontmatter name in ${relPath}`);
  } else if (name !== expectedId) {
    add('frontmatter', `frontmatter name "${name}" does not match expected "${expectedId}" in ${relPath}`);
  }
  const description = parsed.keys.get('description');
  if (typeof description !== 'string' || description.trim().length === 0) {
    add('frontmatter', `missing frontmatter description in ${relPath}`);
  }
  for (const key of parsed.nonPortableKeys) {
    add('frontmatter', `non-portable frontmatter key "${key}" in ${relPath}; agents and skills must not pin a model or provider`);
  }
  if (options.readOnly) {
    validateReadOnlyPermissionRules(parsed.rawLines, relPath, add);
  }
}

function verifyPackage(root) {
  const findings = [];
  const add = (area, message) => findings.push({ area, message });

  const rootStat = (() => {
    try {
      return lstatOrNull(root);
    } catch (error) {
      add('layout', `cannot inspect kit root ${root}: ${error.message}`);
      return null;
    }
  })();
  if (!rootStat) {
    add('layout', `kit root does not exist: ${root}`);
    return findings;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    add('layout', `kit root is not a regular directory: ${root}`);
    return findings;
  }

  const privateIdentityRe = buildPrivateIdentityPattern(process.env[PRIVATE_TERMS_ENV]);

  let rootNames;
  try {
    rootNames = fs.readdirSync(root);
  } catch (error) {
    add('layout', `cannot read kit root ${root}: ${error.message}`);
    return findings;
  }
  rootNames.sort();
  for (const name of rootNames) {
    if (IGNORED_ROOT_ENTRIES.has(name.toLowerCase())) continue;
    if (!ALLOWED_ROOT_ENTRIES.has(name)) {
      add('layout', `unexpected root entry: ${name}`);
    }
  }

  const fileBytes = new Map();

  for (const rel of REQUIRED_FILES) {
    const absPath = path.join(root, ...rel.split('/'));
    let stat;
    try {
      stat = lstatOrNull(absPath);
    } catch (error) {
      add('layout', `cannot inspect required file ${rel}: ${error.message}`);
      continue;
    }
    if (!stat) {
      add('layout', `missing required file: ${rel}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      add('layout', `required file must not be a symlink or junction: ${rel}`);
      continue;
    }
    if (!stat.isFile()) {
      add('layout', `required path is not a regular file: ${rel}`);
      continue;
    }
    if (stat.size === 0) {
      add('layout', `required file is empty: ${rel}`);
      continue;
    }
    try {
      fileBytes.set(rel, fs.readFileSync(absPath));
    } catch (error) {
      add('layout', `cannot read required file ${rel}: ${error.message}`);
    }
  }

  const gitattributesBytes = fileBytes.get('.gitattributes');
  if (gitattributesBytes) {
    const rules = gitattributesBytes
      .toString('utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    const hasGlobalLf = rules.some((line) => /^\*\s+.*\beol=lf\b/.test(line));
    const hasPayloadLf = rules.some((line) => /^payload\/\*\*\s+.*\beol=lf\b/.test(line));
    if (!hasGlobalLf || !hasPayloadLf) {
      add('layout', '.gitattributes must enforce eol=lf for text files and payload/**');
    }
  }

  let pkg = null;
  const pkgBytes = fileBytes.get('package.json');
  if (pkgBytes) {
    try {
      pkg = JSON.parse(pkgBytes.toString('utf8'));
      if (!isPlainObject(pkg)) throw new Error('root must be an object');
    } catch (error) {
      add('json', `invalid JSON in package.json: ${error.message}`);
      pkg = null;
    }
  }
  if (pkg) {
    if (typeof pkg.name !== 'string' || pkg.name.length === 0) {
      add('package', 'package.json name must be a non-empty string');
    }
    if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
      add('package', 'package.json version must be a non-empty string');
    }
    if (pkg.type !== 'module') {
      add('package', 'package.json type must be "module"');
    }
    if (typeof pkg.license !== 'string' || pkg.license.length === 0) {
      add('package', 'package.json must declare a license');
    }
    if (!isPlainObject(pkg.engines) || typeof pkg.engines.node !== 'string' || pkg.engines.node.length === 0) {
      add('package', 'package.json must declare engines.node');
    }
    if (!isPlainObject(pkg.scripts) || typeof pkg.scripts.verify !== 'string' || typeof pkg.scripts.test !== 'string') {
      add('package', 'package.json must define verify and test scripts');
    }
  }

  const exampleFiles = new Map();
  const parsedExamples = new Map();
  const examplesDir = path.join(root, 'examples');
  let examplesStat = null;
  try {
    examplesStat = lstatOrNull(examplesDir);
  } catch (error) {
    add('examples', `cannot inspect examples directory: ${error.message}`);
  }
  if (examplesStat) {
    if (examplesStat.isSymbolicLink()) {
      add('examples', 'examples directory must not be a symlink or junction');
    } else if (!examplesStat.isDirectory()) {
      add('examples', 'examples path is not a directory');
    } else {
      const visitExamples = (absDir, relDir) => {
        let names;
        try {
          names = fs.readdirSync(absDir);
        } catch (error) {
          add('examples', `cannot read examples directory ${relDir || 'examples'}: ${error.message}`);
          return;
        }
        names.sort();
        for (const name of names) {
          const absPath = path.join(absDir, name);
          const rel = relDir ? `${relDir}/${name}` : name;
          let stat;
          try {
            stat = fs.lstatSync(absPath);
          } catch (error) {
            add('examples', `cannot inspect examples/${rel}: ${error.message}`);
            continue;
          }
          if (stat.isSymbolicLink()) {
            add('examples', `examples must not contain symlinks or junctions: examples/${rel}`);
            continue;
          }
          if (stat.isDirectory()) {
            visitExamples(absPath, rel);
            continue;
          }
          if (!stat.isFile()) {
            add('examples', `examples contains an unsupported file type: examples/${rel}`);
            continue;
          }
          const relPath = `examples/${rel}`;
          let bytes;
          try {
            bytes = fs.readFileSync(absPath);
          } catch (error) {
            add('examples', `cannot read ${relPath}: ${error.message}`);
            continue;
          }
          exampleFiles.set(relPath, absPath);
          if (rel.endsWith('.jsonc')) {
            try {
              const parsed = parseJsonc(bytes.toString('utf8'));
              if (!isPlainObject(parsed)) throw new Error('root must be an object');
              parsedExamples.set(relPath, parsed);
            } catch (error) {
              add('json', `invalid JSONC in ${relPath}: ${error.message}`);
            }
          } else if (rel.endsWith('.json')) {
            try {
              const parsed = JSON.parse(bytes.toString('utf8'));
              if (!isPlainObject(parsed)) throw new Error('root must be an object');
              parsedExamples.set(relPath, parsed);
            } catch (error) {
              add('json', `invalid JSON in ${relPath}: ${error.message}`);
            }
          }
        }
      };
      visitExamples(examplesDir, '');
      if (exampleFiles.size === 0) add('examples', 'examples directory is empty');
    }
  }

  let manifest = null;
  const manifestBytes = fileBytes.get(MANIFEST_NAME);
  if (manifestBytes) {
    try {
      manifest = JSON.parse(manifestBytes.toString('utf8'));
      if (!isPlainObject(manifest)) throw new Error('root must be an object');
    } catch (error) {
      add('json', `invalid JSON in ${MANIFEST_NAME}: ${error.message}`);
      manifest = null;
    }
  }

  const manifestDestinations = new Map();
  if (manifest) {
    if (manifest.schemaVersion !== 1) {
      add('manifest', `schemaVersion must be 1 (found ${JSON.stringify(manifest.schemaVersion)})`);
    }
    if (manifest.name !== KIT_NAME) {
      add('manifest', `name must be "${KIT_NAME}" (found ${JSON.stringify(manifest.name)})`);
    }
    if (pkg && typeof pkg.name === 'string' && manifest.name !== pkg.name) {
      add('manifest', `manifest name ${JSON.stringify(manifest.name)} does not match package.json name ${JSON.stringify(pkg.name)}`);
    }
    if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
      add('manifest', 'version must be a non-empty string');
    } else if (pkg && typeof pkg.version === 'string' && manifest.version !== pkg.version) {
      add('manifest', `manifest version "${manifest.version}" does not match package.json version "${pkg.version}"`);
    }
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      add('manifest', 'files must be a non-empty array');
    } else {
      const folded = new Map();
      manifest.files.forEach((item, index) => {
        const label = `files[${index}]`;
        if (!isPlainObject(item)) {
          add('manifest', `${label} must be an object`);
          return;
        }
        let destinationInfo = { ok: false, kind: null, id: null, error: 'must be a string' };
        if (typeof item.destination !== 'string') {
          add('manifest', `${label}.destination must be a string`);
        } else {
          destinationInfo = classifyDestination(item.destination);
          if (!destinationInfo.ok) {
            add('manifest', `unsafe or disallowed manifest destination ${JSON.stringify(item.destination)} (${label}): ${destinationInfo.error}`);
          }
        }
        const expectedSource = typeof item.destination === 'string' ? `payload/${item.destination}` : null;
        if (item.source !== expectedSource) {
          add('manifest', `${label}.source must be "payload/${item.destination}" (found ${JSON.stringify(item.source)})`);
        } else if (typeof item.source === 'string') {
          const sourceError = checkRelativePath(item.source);
          if (sourceError) {
            add('manifest', `unsafe manifest source ${JSON.stringify(item.source)} (${label}): ${sourceError}`);
          } else if (!item.source.startsWith('payload/')) {
            add('manifest', `manifest source must be under payload/: ${JSON.stringify(item.source)}`);
          }
        }
        const shaOk = typeof item.sha256 === 'string' && SHA256_RE.test(item.sha256);
        if (!shaOk) {
          add('manifest', `${label}.sha256 must be a lowercase 64-character SHA-256 hex digest`);
        }
        if (item.bytes !== undefined && (!Number.isInteger(item.bytes) || item.bytes < 0)) {
          add('manifest', `${label}.bytes must be a non-negative integer`);
        }
        if (typeof item.destination === 'string') {
          const key = item.destination.toLowerCase();
          if (manifestDestinations.has(item.destination)) {
            add('manifest', `duplicate manifest destination: ${item.destination}`);
          } else if (folded.has(key)) {
            add('manifest', `manifest has a case-fold collision: ${folded.get(key)} and ${item.destination}`);
          } else {
            folded.set(key, item.destination);
            manifestDestinations.set(item.destination, {
              sha256: shaOk ? item.sha256 : null,
              bytes: Number.isInteger(item.bytes) && item.bytes >= 0 ? item.bytes : null,
              source: item.source,
              index,
            });
          }
          if (destinationInfo.ok) {
            if (destinationInfo.kind === 'agent' && !REQUIRED_AGENTS.includes(destinationInfo.id)) {
              add('manifest', `manifest destination uses unexpected agent ID "${destinationInfo.id}": ${item.destination}`);
            }
            if (destinationInfo.kind === 'skill' && !REQUIRED_SKILLS.includes(destinationInfo.id)) {
              add('manifest', `manifest destination uses unexpected skill ID "${destinationInfo.id}": ${item.destination}`);
            }
          }
        }
      });
    }
  }

  const payloadFiles = new Map();
  const payloadDir = path.join(root, 'payload');
  let payloadStat = null;
  try {
    payloadStat = lstatOrNull(payloadDir);
  } catch (error) {
    add('payload', `cannot inspect payload directory: ${error.message}`);
  }
  if (!payloadStat) {
    add('payload', 'payload directory is missing');
  } else if (payloadStat.isSymbolicLink()) {
    add('payload', 'payload directory must not be a symlink or junction');
  } else if (!payloadStat.isDirectory()) {
    add('payload', 'payload path is not a directory');
  } else {
    const foldedPayload = new Map();
    const visitPayload = (absDir, relDir) => {
      let names;
      try {
        names = fs.readdirSync(absDir);
      } catch (error) {
        add('payload', `cannot read payload directory ${relDir || 'payload'}: ${error.message}`);
        return;
      }
      names.sort();
      for (const name of names) {
        const absPath = path.join(absDir, name);
        const rel = relDir ? `${relDir}/${name}` : name;
        let stat;
        try {
          stat = fs.lstatSync(absPath);
        } catch (error) {
          add('payload', `cannot inspect payload/${rel}: ${error.message}`);
          continue;
        }
        if (stat.isSymbolicLink()) {
          add('payload', `payload must not contain symlinks or junctions: payload/${rel}`);
          continue;
        }
        if (stat.isDirectory()) {
          visitPayload(absPath, rel);
          continue;
        }
        if (!stat.isFile()) {
          add('payload', `payload contains an unsupported file type: payload/${rel}`);
          continue;
        }
        const info = classifyDestination(rel);
        if (!info.ok) {
          add('payload', `payload contains a file outside the allowed kit destinations: payload/${rel} (${info.error})`);
        } else if (info.kind === 'agent' && !REQUIRED_AGENTS.includes(info.id)) {
          add('payload', `payload contains an unexpected agent: payload/${rel}`);
        } else if (info.kind === 'skill' && !REQUIRED_SKILLS.includes(info.id)) {
          add('payload', `payload contains an unexpected skill: payload/${rel}`);
        }
        const foldedKey = rel.toLowerCase();
        if (foldedPayload.has(foldedKey)) {
          add('payload', `payload has a case-fold collision: payload/${foldedPayload.get(foldedKey)} and payload/${rel}`);
        } else {
          foldedPayload.set(foldedKey, rel);
        }
        payloadFiles.set(rel, absPath);
      }
    };
    visitPayload(payloadDir, '');
  }

  for (const [destination, absPath] of payloadFiles) {
    let bytes;
    try {
      bytes = fs.readFileSync(absPath);
    } catch (error) {
      add('payload', `cannot read payload/${destination}: ${error.message}`);
      continue;
    }
    if (bytes.includes(0x0d)) {
      add('payload', `payload file must use LF line endings: payload/${destination}`);
    }
  }

  for (const destination of manifestDestinations.keys()) {
    if (!payloadFiles.has(destination)) {
      add('manifest', `manifest lists file missing from payload: payload/${destination}`);
    }
  }
  for (const destination of payloadFiles.keys()) {
    if (!manifestDestinations.has(destination)) {
      add('manifest', `payload contains file not listed in install manifest: payload/${destination}`);
    }
  }
  for (const [destination, item] of manifestDestinations) {
    const absPath = payloadFiles.get(destination);
    if (!absPath) continue;
    let bytes;
    try {
      bytes = fs.readFileSync(absPath);
    } catch (error) {
      add('payload', `cannot read payload/${destination}: ${error.message}`);
      continue;
    }
    const actualHash = sha256(bytes);
    if (item.sha256 !== null && item.sha256 !== actualHash) {
      add('manifest', `hash mismatch for payload/${destination}: manifest ${item.sha256}, actual ${actualHash}`);
    }
    if (item.bytes !== null && item.bytes !== bytes.length) {
      add('manifest', `size mismatch for payload/${destination}: manifest ${item.bytes}, actual ${bytes.length}`);
    }
  }

  const textCache = new Map();
  const readPayloadText = (destination) => {
    if (!payloadFiles.has(destination)) return null;
    if (textCache.has(destination)) return textCache.get(destination);
    let text = null;
    try {
      text = fs.readFileSync(payloadFiles.get(destination)).toString('utf8');
    } catch (error) {
      add('payload', `cannot read payload/${destination}: ${error.message}`);
    }
    textCache.set(destination, text);
    return text;
  };

  for (const id of REQUIRED_AGENTS) {
    const destination = `agents/${id}.md`;
    if (!payloadFiles.has(destination) && !manifestDestinations.has(destination)) {
      add('require', `required agent is missing: ${id} (expected payload/${destination} and ${destination})`);
    } else if (!payloadFiles.has(destination)) {
      add('require', `required agent payload is missing: payload/${destination}`);
    } else if (!manifestDestinations.has(destination)) {
      add('require', `required agent is missing from install manifest: ${destination}`);
    }
    const text = readPayloadText(destination);
    if (text !== null) {
      validateFrontmatter(text, `payload/${destination}`, id, add, { readOnly: READONLY_AGENTS.includes(id) });
    }
  }
  for (const id of REQUIRED_SKILLS) {
    const destination = `skills/${id}/SKILL.md`;
    if (!payloadFiles.has(destination) && !manifestDestinations.has(destination)) {
      add('require', `required skill is missing: ${id} (expected payload/${destination} and ${destination})`);
    } else if (!payloadFiles.has(destination)) {
      add('require', `required skill payload is missing: payload/${destination}`);
    } else if (!manifestDestinations.has(destination)) {
      add('require', `required skill is missing from install manifest: ${destination}`);
    }
    const text = readPayloadText(destination);
    if (text !== null) validateFrontmatter(text, `payload/${destination}`, id, add);
  }

  const referenceRe = /\bkit-[a-z0-9]+(?:-[a-z0-9]+)*\b/g;
  for (const destination of payloadFiles.keys()) {
    const text = readPayloadText(destination);
    if (text === null) continue;
    referenceRe.lastIndex = 0;
    let match;
    while ((match = referenceRe.exec(text)) !== null) {
      if (!ALLOWED_IDS.has(match[0])) {
        add('references', `unresolved kit-* reference "${match[0]}" in payload/${destination}:${lineOf(text, match.index)}`);
      }
    }
  }
  for (const [relPath, parsed] of parsedExamples) {
    if (!isPlainObject(parsed.agents)) continue;
    for (const key of Object.keys(parsed.agents)) {
      if (key.startsWith('kit-') && !REQUIRED_AGENTS.includes(key)) {
        add('references', `unresolved kit-* agent "${key}" in ${relPath}`);
      }
    }
  }

  const scanFiles = new Map();
  const rootScanFiles = [
    'README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'package.json',
    MANIFEST_NAME,
    '.gitattributes',
    '.gitignore',
  ];
  for (const rel of rootScanFiles) {
    if (fileBytes.has(rel)) {
      scanFiles.set(rel, path.join(root, rel));
      continue;
    }
    const absPath = path.join(root, rel);
    try {
      const stat = lstatOrNull(absPath);
      if (!stat) continue;
      if (stat.isSymbolicLink()) {
        if (rel === '.gitignore') add('hygiene', `root file must not be a symlink or junction: ${rel}`);
      } else if (stat.isFile()) {
        scanFiles.set(rel, absPath);
      }
    } catch (error) {
      add('hygiene', `cannot inspect ${rel}: ${error.message}`);
    }
  }
  for (const [rel, absPath] of exampleFiles) scanFiles.set(rel, absPath);
  for (const [rel, absPath] of payloadFiles) scanFiles.set(`payload/${rel}`, absPath);

  const addTreeToScan = (dirRel, label) => {
    const absDir = path.join(root, ...dirRel.split('/'));
    let stat;
    try {
      stat = lstatOrNull(absDir);
    } catch (error) {
      add('hygiene', `cannot inspect ${label} directory ${dirRel}: ${error.message}`);
      return;
    }
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      add('hygiene', `${label} directory must not be a symlink or junction: ${dirRel}`);
      return;
    }
    if (!stat.isDirectory()) {
      add('hygiene', `${label} path is not a directory: ${dirRel}`);
      return;
    }
    const visit = (absDirPath, relDir) => {
      let names;
      try {
        names = fs.readdirSync(absDirPath);
      } catch (error) {
        add('hygiene', `cannot read ${label} directory ${relDir || dirRel}: ${error.message}`);
        return;
      }
      names.sort();
      for (const name of names) {
        const absPath = path.join(absDirPath, name);
        const rel = relDir ? `${relDir}/${name}` : name;
        let entryStat;
        try {
          entryStat = fs.lstatSync(absPath);
        } catch (error) {
          add('hygiene', `cannot inspect ${dirRel}/${rel}: ${error.message}`);
          continue;
        }
        if (entryStat.isSymbolicLink()) {
          add('hygiene', `${dirRel} must not contain symlinks or junctions: ${dirRel}/${rel}`);
          continue;
        }
        if (entryStat.isDirectory()) {
          visit(absPath, rel);
          continue;
        }
        if (entryStat.isFile()) scanFiles.set(`${dirRel}/${rel}`, absPath);
      }
    };
    visit(absDir, '');
  };

  addTreeToScan('scripts', 'scripts');
  addTreeToScan('tests', 'tests');
  addTreeToScan('.github', '.github');

  for (const [rel, absPath] of scanFiles) {
    let bytes;
    try {
      bytes = fs.readFileSync(absPath);
    } catch (error) {
      add('hygiene', `cannot read ${rel}: ${error.message}`);
      continue;
    }
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      add('hygiene', `UTF-8 BOM present in ${rel}`);
    }
    const text = bytes.toString('utf8');
    const replacementIndex = text.indexOf(REPLACEMENT_CHAR);
    if (replacementIndex !== -1) {
      add('hygiene', `replacement character (U+FFFD) present in ${rel}:${lineOf(text, replacementIndex)}`);
    }
    for (const pattern of HOME_PATH_PATTERNS) {
      pattern.re.lastIndex = 0;
      let match;
      while ((match = pattern.re.exec(text)) !== null) {
        add('hygiene', `${pattern.label} "${match[0].trim()}" in ${rel}:${lineOf(text, match.index)}`);
        break;
      }
    }
    if (privateIdentityRe) {
      privateIdentityRe.lastIndex = 0;
      let identityMatch;
      while ((identityMatch = privateIdentityRe.exec(text)) !== null) {
        add('hygiene', `possible personal name or private identifier in ${rel}:${lineOf(text, identityMatch.index)}`);
      }
    }
    EMAIL_RE.lastIndex = 0;
    let emailMatch;
    while ((emailMatch = EMAIL_RE.exec(text)) !== null) {
      if (!isAllowedPublicEmail(emailMatch[0])) {
        add('hygiene', `possible email address in ${rel}:${lineOf(text, emailMatch.index)}`);
      }
    }
    for (const pattern of SECRET_PATTERNS) {
      pattern.re.lastIndex = 0;
      const match = pattern.re.exec(text);
      if (match) {
        add('hygiene', `possible ${pattern.label} in ${rel}:${lineOf(text, match.index)}`);
      }
    }
  }

  return findings;
}

function runMain(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`verify-package: ${error.message}`);
    return 1;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  let findings;
  try {
    findings = verifyPackage(args.root);
  } catch (error) {
    console.error(`FAIL [internal] verification aborted: ${error && error.message ? error.message : String(error)}`);
    return 1;
  }
  if (findings.length === 0) {
    console.log(`verify-package: OK (${args.root})`);
    return 0;
  }
  for (const finding of findings) {
    console.error(`FAIL [${finding.area}] ${finding.message}`);
  }
  console.error(`verify-package: ${findings.length} finding${findings.length === 1 ? '' : 's'}; package is not releasable`);
  return 1;
}

process.exitCode = runMain(process.argv.slice(2));
