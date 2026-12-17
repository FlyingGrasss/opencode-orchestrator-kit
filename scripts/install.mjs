#!/usr/bin/env node
// opencode-orchestrator-kit installer. Dependency-free ESM for Node 20+.
// Only kit-managed files listed in install-manifest.json are ever written.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const KIT_NAME = 'opencode-orchestrator-kit';
const MANIFEST_NAME = 'install-manifest.json';
const RECEIPT_NAME = 'install-receipt.json';
const MANIFEST_SCHEMA = 1;
const RECEIPT_SCHEMA = 1;
const FALLBACK_BACKUP_MODE = 0o600;
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 5 * 60 * 1000;
const LOCK_POLL_MS = 50;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(SCRIPT_DIR, '..');
const PAYLOAD_DIR = path.join(KIT_ROOT, 'payload');
const MANIFEST_PATH = path.join(KIT_ROOT, MANIFEST_NAME);

class KitError extends Error {}

function fail(message) {
  throw new KitError(message);
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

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

const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const AGENT_FILE_RE = /^kit-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const SKILL_DIR_RE = /^kit-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function validateRelPath(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    fail(`${label} must be a non-empty relative path`);
  }
  if (value.includes('\\') || value.includes('\0')) {
    fail(`${label} contains an unsafe character: ${JSON.stringify(value)}`);
  }
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    fail(`${label} must be relative: ${value}`);
  }
  const segments = value.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      fail(`${label} contains an unsafe path segment: ${value}`);
    }
    if (!SEGMENT_RE.test(segment) || segment.endsWith('.')) {
      fail(`${label} contains an unsupported path segment: ${JSON.stringify(segment)}`);
    }
    if (RESERVED_RE.test(segment)) {
      fail(`${label} contains a reserved device name: ${JSON.stringify(segment)}`);
    }
  }
  return segments;
}

function validateDestination(destination, label = 'destination') {
  const segments = validateRelPath(destination, label);
  if (segments[0] === 'agents') {
    if (segments.length !== 2 || !AGENT_FILE_RE.test(segments[1])) {
      fail(`${label} is not an allowlisted kit agent path: ${destination}`);
    }
    return segments;
  }
  if (segments[0] === 'skills') {
    if (segments.length < 3 || !SKILL_DIR_RE.test(segments[1])) {
      fail(`${label} is not an allowlisted kit skill path: ${destination}`);
    }
    return segments;
  }
  fail(`${label} must be under agents/ or skills/: ${destination}`);
}

function validateSha256(value, label) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    fail(`${label} must be a lowercase SHA-256 hex digest`);
  }
  return value;
}

function isValidMode(value) {
  return Number.isInteger(value) && value >= 0 && value <= 0o777;
}

// Backups live at <backupDir>/<destination> for the first backup and at
// <backupDir>/<destination>.kit-backup-<n> for later, separate customizations.
function isAllowedBackupPath(destination, backupPath) {
  if (typeof backupPath !== 'string') return false;
  if (backupPath === destination) return true;
  const prefix = `${destination}.kit-backup-`;
  if (!backupPath.startsWith(prefix)) return false;
  const suffix = backupPath.slice(prefix.length);
  if (!/^[1-9][0-9]*$/.test(suffix)) return false;
  try {
    validateRelPath(backupPath, 'backup path');
  } catch {
    return false;
  }
  return true;
}

// Returns the backup history oldest -> newest. Legacy receipts (without the
// backups array) restore their single backup with the restrictive fallback
// mode because the original destination mode was not recorded.
function normalizeEntryBackups(destination, entry) {
  if (Array.isArray(entry.backups)) {
    return entry.backups.map((item) => ({
      path: item.path,
      sha256: item.sha256,
      mode: isValidMode(item.mode) ? item.mode : FALLBACK_BACKUP_MODE,
    }));
  }
  if (isAllowedBackupPath(destination, entry.backup)) {
    return [{
      path: entry.backup,
      sha256: entry.backupSha256,
      mode: isValidMode(entry.backupMode) ? entry.backupMode : FALLBACK_BACKUP_MODE,
    }];
  }
  return [];
}

function buildReceiptEntry(source, sha256Digest, history) {
  const backups = history.map((item) => ({
    path: item.path,
    sha256: item.sha256,
    mode: item.mode,
  }));
  const latest = backups.length > 0 ? backups[backups.length - 1] : null;
  return {
    source,
    sha256: sha256Digest,
    backup: latest ? latest.path : null,
    backupSha256: latest ? latest.sha256 : null,
    backupMode: latest ? latest.mode : null,
    backups,
  };
}

// Verifies a recorded backup against what is actually on disk. Returns
// { absPath, bytes, diskMode } on success or { error } on failure.
function inspectBackupOnDisk(layout, dest, item, options = {}) {
  const backupSegs = item.path.split('/');
  const backupResult = inspectTargetPath(layout, [layout.backupSeg, ...backupSegs]);
  assertNoLinkOrCaseCollision(backupResult, `backup for ${dest}`);
  if (backupResult.kind === 'not-directory') {
    return { error: `backup path component is not a directory: ${backupResult.existingPath}` };
  }
  if (backupResult.kind !== 'exists' || !backupResult.stat.isFile()) {
    return { error: `recorded backup is missing or not a regular file: ${backupResult.targetPath}` };
  }
  let bytes;
  try {
    bytes = fs.readFileSync(backupResult.targetPath);
  } catch (error) {
    return { error: `cannot read recorded backup ${backupResult.targetPath}: ${error.message}` };
  }
  if (sha256(bytes) !== item.sha256) {
    return { error: `recorded backup is corrupted (hash mismatch): ${backupResult.targetPath}` };
  }
  const diskMode = backupResult.stat.mode & 0o777;
  if (options.requirePrivateMode && process.platform !== 'win32' && (diskMode & 0o077) !== 0) {
    return {
      error: `recorded backup has unsafe permissions (mode ${diskMode.toString(8)}): ${backupResult.targetPath}`,
    };
  }
  return { absPath: backupResult.targetPath, bytes, diskMode };
}

function collectPayloadFiles() {
  const rootStat = lstatOrNull(PAYLOAD_DIR);
  if (!rootStat) fail(`payload directory is missing: ${PAYLOAD_DIR}`);
  if (rootStat.isSymbolicLink()) fail(`payload directory must not be a symlink or junction: ${PAYLOAD_DIR}`);
  if (!rootStat.isDirectory()) fail(`payload path is not a directory: ${PAYLOAD_DIR}`);
  const files = [];
  const visit = (absDir, relDir) => {
    let names;
    try {
      names = fs.readdirSync(absDir);
    } catch (error) {
      fail(`cannot read payload directory ${absDir}: ${error.message}`);
    }
    names.sort(cmp);
    for (const name of names) {
      const absPath = path.join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) fail(`payload must not contain symlinks or junctions: payload/${rel}`);
      if (stat.isDirectory()) {
        visit(absPath, rel);
        continue;
      }
      if (!stat.isFile()) fail(`payload contains an unsupported file type: payload/${rel}`);
      try {
        validateDestination(rel, 'payload file');
      } catch {
        fail(`payload contains a file outside the allowlist: payload/${rel}`);
      }
      files.push({ destination: rel, source: `payload/${rel}`, absPath });
    }
  };
  visit(PAYLOAD_DIR, '');
  files.sort((a, b) => cmp(a.destination, b.destination));
  const folded = new Map();
  for (const file of files) {
    const key = file.destination.toLowerCase();
    if (folded.has(key)) {
      fail(`payload has a case-fold collision: ${folded.get(key)} and ${file.destination}`);
    }
    folded.set(key, file.destination);
  }
  return files;
}

function loadAndValidateKit() {
  const manifestStat = lstatOrNull(MANIFEST_PATH);
  if (!manifestStat) fail(`manifest is missing: ${MANIFEST_PATH}`);
  if (manifestStat.isSymbolicLink()) fail(`manifest must not be a symlink or junction: ${MANIFEST_PATH}`);
  if (!manifestStat.isFile()) fail(`manifest is not a regular file: ${MANIFEST_PATH}`);
  if (manifestStat.size > 2 * 1024 * 1024) fail(`manifest is unexpectedly large: ${MANIFEST_PATH}`);
  const manifestBytes = fs.readFileSync(MANIFEST_PATH);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch (error) {
    fail(`manifest is not valid JSON: ${error.message}`);
  }
  if (!isPlainObject(manifest)) fail('manifest root must be an object');
  if (manifest.schemaVersion !== MANIFEST_SCHEMA) {
    fail(`manifest schemaVersion must be ${MANIFEST_SCHEMA}`);
  }
  if (manifest.name !== KIT_NAME) fail(`manifest name must be "${KIT_NAME}"`);
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    fail('manifest version must be a non-empty string');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    fail('manifest files must be a non-empty array');
  }

  const payloadFiles = collectPayloadFiles();
  const actual = new Map(payloadFiles.map((file) => [file.destination, file]));
  const manifestByDest = new Map();
  const folded = new Map();
  for (let index = 0; index < manifest.files.length; index += 1) {
    const item = manifest.files[index];
    const label = `manifest files[${index}]`;
    if (!isPlainObject(item)) fail(`${label} must be an object`);
    const destination = item.destination;
    validateDestination(destination, `${label}.destination`);
    const segments = destination.split('/');
    if (item.source !== `payload/${destination}`) {
      fail(`${label}.source must be "payload/${destination}"`);
    }
    validateSha256(item.sha256, `${label}.sha256`);
    if (item.bytes !== undefined && (!Number.isInteger(item.bytes) || item.bytes < 0)) {
      fail(`${label}.bytes must be a non-negative integer`);
    }
    const foldedKey = destination.toLowerCase();
    if (folded.has(foldedKey)) {
      fail(`manifest has a case-fold collision: ${folded.get(foldedKey)} and ${destination}`);
    }
    folded.set(foldedKey, destination);
    if (manifestByDest.has(destination)) fail(`manifest has a duplicate destination: ${destination}`);
    if (!actual.has(destination)) fail(`manifest lists a file missing from payload: ${destination}`);
    if (segments.length === 0) fail(`${label}.destination is empty`);
    manifestByDest.set(destination, item);
  }
  for (const file of payloadFiles) {
    if (!manifestByDest.has(file.destination)) {
      fail(`payload contains a file not listed in the manifest: ${file.source}`);
    }
  }

  const entries = [];
  for (const file of payloadFiles) {
    const item = manifestByDest.get(file.destination);
    let content;
    try {
      content = fs.readFileSync(file.absPath);
    } catch (error) {
      fail(`cannot read payload file ${file.source}: ${error.message}`);
    }
    const digest = sha256(content);
    if (digest !== item.sha256) {
      fail(`SHA-256 mismatch for ${file.source}: manifest ${item.sha256}, actual ${digest}`);
    }
    if (item.bytes !== undefined && item.bytes !== content.length) {
      fail(`size mismatch for ${file.source}: manifest ${item.bytes}, actual ${content.length}`);
    }
    entries.push({
      destination: file.destination,
      source: file.source,
      sha256: digest,
      bytes: content.length,
      content,
    });
  }
  entries.sort((a, b) => cmp(a.destination, b.destination));
  return {
    manifest,
    entries,
    manifestSha256: sha256(manifestBytes),
  };
}
function readKitVersion() {
  try {
    const pkgPath = path.join(KIT_ROOT, 'package.json');
    const stat = lstatOrNull(pkgPath);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) return '0.0.0';
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function buildManifestObject() {
  const payloadFiles = collectPayloadFiles();
  const files = payloadFiles.map((file) => {
    const content = fs.readFileSync(file.absPath);
    return {
      source: file.source,
      destination: file.destination,
      sha256: sha256(content),
      bytes: content.length,
    };
  });
  return {
    schemaVersion: MANIFEST_SCHEMA,
    name: KIT_NAME,
    version: readKitVersion(),
    generatedBy: 'scripts/install.mjs --write-manifest',
    files,
  };
}

// Resolves the canonical path of a directory that may not exist yet by
// resolving its nearest existing ancestor. This keeps the lock identity stable
// between a run started before the directory exists and a concurrent run
// started after creation.
function canonicalizePlannedDir(target) {
  const tail = [];
  let current = target;
  for (;;) {
    const stat = lstatOrNull(current);
    if (stat) {
      let dirStat = stat;
      if (stat.isSymbolicLink()) {
        try {
          dirStat = fs.statSync(current);
        } catch (error) {
          fail(`cannot resolve global config parent ${current}: ${error.message}`);
        }
      }
      if (!dirStat.isDirectory()) fail(`global config parent is not a directory: ${current}`);
      let real;
      try {
        real = fs.realpathSync(current);
      } catch (error) {
        fail(`cannot resolve global config parent ${current}: ${error.message}`);
      }
      return tail.length === 0 ? real : path.join(real, ...tail.reverse());
    }
    const parent = path.dirname(current);
    if (parent === current) fail(`cannot resolve global config parent: ${target}`);
    tail.push(path.basename(current));
    current = parent;
  }
}

function createLayout(scope, projectDir) {
  let baseDir;
  let baseExists;
  let installSeg;
  let backupSeg;
  let receiptSeg;
  if (scope === 'project') {
    const resolved = path.resolve(projectDir);
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch (error) {
      fail(`project directory is not accessible: ${resolved} (${error.code || error.message})`);
    }
    if (!stat.isDirectory()) fail(`project path is not a directory: ${resolved}`);
    baseDir = fs.realpathSync(resolved);
    baseExists = true;
    installSeg = '.opencode';
    backupSeg = '.opencode-backups';
    receiptSeg = '.opencode-receipts';
  } else {
    const home = os.homedir();
    if (!home) fail('cannot determine the home directory for --global');
    const xdg = process.env.XDG_CONFIG_HOME;
    const parent = xdg && path.isAbsolute(xdg) ? path.resolve(xdg) : path.join(home, '.config');
    const parentLink = lstatOrNull(parent);
    if (parentLink) {
      let stat;
      try {
        stat = fs.statSync(parent);
      } catch (error) {
        fail(`global config parent is not accessible: ${parent} (${error.message})`);
      }
      if (!stat.isDirectory()) fail(`global config parent is not a directory: ${parent}`);
      baseDir = fs.realpathSync(parent);
      baseExists = true;
    } else {
      baseDir = canonicalizePlannedDir(parent);
      baseExists = false;
    }
    installSeg = 'opencode';
    backupSeg = 'opencode-backups';
    receiptSeg = 'opencode-receipts';
  }
  return {
    scope,
    baseDir,
    baseExists,
    installSeg,
    backupSeg,
    receiptSeg,
    installDir: path.join(baseDir, installSeg),
    backupDir: path.join(baseDir, backupSeg),
    receiptDir: path.join(baseDir, receiptSeg),
    receiptPath: path.join(baseDir, receiptSeg, RECEIPT_NAME),
  };
}

// Re-reads the target root state. Must run under the target lock (or
// immediately before planning for a dry run) so a run that waited for a
// concurrent install observes directories and receipts created by that run.
function refreshLayout(layout) {
  const stat = lstatOrNull(layout.baseDir);
  if (!stat) {
    if (layout.scope === 'project') {
      fail(`project directory is no longer accessible: ${layout.baseDir}`);
    }
    layout.baseExists = false;
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fail(`target root is not a safe directory: ${layout.baseDir}`);
  }
  let real;
  try {
    real = fs.realpathSync(layout.baseDir);
  } catch (error) {
    fail(`cannot resolve target root ${layout.baseDir}: ${error.message}`);
  }
  const normalize = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  if (normalize(real) !== normalize(layout.baseDir)) {
    fail(`target root identity changed: ${layout.baseDir} resolved to ${real}`);
  }
  layout.baseExists = true;
}

// Inspects a path below layout.baseDir one segment at a time. It reports
// symlinks, case-fold collisions, non-directory parents and the final entry
// without following links. Never writes.
function inspectTargetPath(layout, segments) {
  const targetPath = path.join(layout.baseDir, ...segments);
  if (!layout.baseExists) return { kind: 'missing', targetPath, missingFrom: targetPath };
  let current = layout.baseDir;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    let names;
    try {
      names = fs.readdirSync(current);
    } catch (error) {
      fail(`cannot read directory ${current}: ${error.message}`);
    }
    let variant = null;
    for (const name of names) {
      if (name !== segment && name.toLowerCase() === segment.toLowerCase()) {
        variant = name;
        break;
      }
    }
    if (variant !== null) {
      return {
        kind: 'case-collision',
        targetPath,
        existingPath: path.join(current, variant),
        segment,
      };
    }
    const next = path.join(current, segment);
    const stat = lstatOrNull(next);
    if (!stat) return { kind: 'missing', targetPath, missingFrom: next };
    if (stat.isSymbolicLink()) return { kind: 'link', targetPath, existingPath: next };
    if (index < segments.length - 1) {
      if (!stat.isDirectory()) return { kind: 'not-directory', targetPath, existingPath: next };
      current = next;
    } else {
      return { kind: 'exists', targetPath, existingPath: next, stat };
    }
  }
  return { kind: 'missing', targetPath };
}

function assertNoLinkOrCaseCollision(result, description) {
  if (result.kind === 'link') {
    fail(`refusing symlink or junction at ${result.existingPath} (${description})`);
  }
  if (result.kind === 'case-collision') {
    fail(`refusing case-fold collision: ${result.existingPath} conflicts with "${result.segment}" (${description})`);
  }
}

function validateReceipt(receipt, scope) {
  if (!isPlainObject(receipt)) fail('receipt root must be an object');
  if (receipt.schemaVersion !== RECEIPT_SCHEMA) {
    fail(`receipt schemaVersion must be ${RECEIPT_SCHEMA}`);
  }
  if (receipt.kit !== KIT_NAME) fail(`receipt kit must be "${KIT_NAME}"`);
  if (receipt.scope !== scope) {
    fail(`receipt scope "${String(receipt.scope)}" does not match "${scope}"`);
  }
  if (receipt.version !== undefined && typeof receipt.version !== 'string') {
    fail('receipt version must be a string when present');
  }
  validateSha256(receipt.manifestSha256, 'receipt manifestSha256');
  if (!isPlainObject(receipt.files)) fail('receipt files must be an object');
  const folded = new Map();
  for (const destination of Object.keys(receipt.files)) {
    validateDestination(destination, 'receipt destination');
    const key = destination.toLowerCase();
    if (folded.has(key)) {
      fail(`receipt has a case-fold collision: ${folded.get(key)} and ${destination}`);
    }
    folded.set(key, destination);
    const entry = receipt.files[destination];
    if (!isPlainObject(entry)) fail(`receipt entry for ${destination} must be an object`);
    const entryLabel = `receipt files["${destination}"]`;
    validateSha256(entry.sha256, `${entryLabel}.sha256`);
    if (entry.source !== `payload/${destination}`) {
      fail(`${entryLabel}.source must be "payload/${destination}"`);
    }
    if (entry.backupMode !== undefined && entry.backupMode !== null && !isValidMode(entry.backupMode)) {
      fail(`${entryLabel}.backupMode must be an integer permission mode`);
    }
    if (entry.backups !== undefined) {
      if (!Array.isArray(entry.backups)) fail(`${entryLabel}.backups must be an array`);
      const seenBackupPaths = new Map();
      for (let index = 0; index < entry.backups.length; index += 1) {
        const item = entry.backups[index];
        const itemLabel = `${entryLabel}.backups[${index}]`;
        if (!isPlainObject(item)) fail(`${itemLabel} must be an object`);
        if (!isAllowedBackupPath(destination, item.path)) {
          fail(`${itemLabel}.path is not an allowlisted backup path for ${destination}`);
        }
        validateSha256(item.sha256, `${itemLabel}.sha256`);
        if (!isValidMode(item.mode)) fail(`${itemLabel}.mode must be an integer permission mode`);
        const pathKey = item.path.toLowerCase();
        if (seenBackupPaths.has(pathKey)) {
          fail(`${entryLabel}.backups has a duplicate path: ${item.path}`);
        }
        seenBackupPaths.set(pathKey, item.path);
      }
      if (entry.backups.length === 0) {
        if (entry.backup !== null || entry.backupSha256 !== null) {
          fail(`${entryLabel} must have null backup fields when backups is empty`);
        }
        if (entry.backupMode !== null && entry.backupMode !== undefined) {
          fail(`${entryLabel}.backupMode must be null when backups is empty`);
        }
      } else {
        const latest = entry.backups[entry.backups.length - 1];
        if (entry.backup !== latest.path) {
          fail(`${entryLabel}.backup must match the latest entry in backups`);
        }
        if (entry.backupSha256 !== latest.sha256) {
          fail(`${entryLabel}.backupSha256 must match the latest entry in backups`);
        }
        if (entry.backupMode !== latest.mode) {
          fail(`${entryLabel}.backupMode must match the latest entry in backups`);
        }
      }
    } else if (entry.backup === null || entry.backup === undefined) {
      if (entry.backupSha256 !== null && entry.backupSha256 !== undefined) {
        fail(`${entryLabel}.backupSha256 requires a backup`);
      }
      if (entry.backupMode !== null && entry.backupMode !== undefined) {
        fail(`${entryLabel}.backupMode requires a backup`);
      }
    } else if (isAllowedBackupPath(destination, entry.backup)) {
      validateSha256(entry.backupSha256, `${entryLabel}.backupSha256`);
    } else {
      fail(`${entryLabel}.backup must be null or an allowlisted backup path for ${destination}`);
    }
  }
}

function loadReceipt(layout, scope) {
  const result = inspectTargetPath(layout, [layout.receiptSeg, RECEIPT_NAME]);
  assertNoLinkOrCaseCollision(result, 'install receipt');
  if (result.kind === 'not-directory') {
    fail(`receipt path component is not a directory: ${result.existingPath}`);
  }
  if (result.kind === 'missing') return null;
  if (!result.stat.isFile()) fail(`receipt is not a regular file: ${result.targetPath}`);
  if (result.stat.size > 2 * 1024 * 1024) fail(`receipt is unexpectedly large: ${result.targetPath}`);
  const raw = fs.readFileSync(result.targetPath);
  let receipt;
  try {
    receipt = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    fail(`receipt is not valid JSON (${result.targetPath}): ${error.message}`);
  }
  validateReceipt(receipt, scope);
  return { receipt, raw, path: result.targetPath };
}

function serializeReceipt(receipt) {
  const files = {};
  for (const key of Object.keys(receipt.files).sort(cmp)) files[key] = receipt.files[key];
  const ordered = {
    schemaVersion: receipt.schemaVersion,
    kit: receipt.kit,
    version: receipt.version,
    scope: receipt.scope,
    manifestSha256: receipt.manifestSha256,
    files,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
function checkExistingRoot(layout, segment, label) {
  const result = inspectTargetPath(layout, [segment]);
  assertNoLinkOrCaseCollision(result, label);
  if (result.kind === 'not-directory') fail(`${label} is not a directory: ${result.existingPath}`);
  if (result.kind === 'exists' && !result.stat.isDirectory()) fail(`${label} is not a directory: ${result.targetPath}`);
  return result;
}

function planNewBackupPath(layout, dest, history) {
  const candidates = [];
  if (history.length === 0) {
    candidates.push(dest);
  } else {
    for (let suffix = 2; suffix <= 100; suffix += 1) {
      candidates.push(`${dest}.kit-backup-${suffix}`);
    }
  }
  for (const relPath of candidates) {
    if (history.some((item) => item.path.toLowerCase() === relPath.toLowerCase())) continue;
    const relSegs = relPath.split('/');
    const result = inspectTargetPath(layout, [layout.backupSeg, ...relSegs]);
    assertNoLinkOrCaseCollision(result, `backup path for ${dest}`);
    if (result.kind === 'not-directory') {
      return { error: `backup path component is not a directory: ${result.existingPath}` };
    }
    if (result.kind === 'missing') return { relPath, result };
    if (history.length === 0) {
      if (!result.stat.isFile()) {
        return { error: 'backup path exists and is not a regular file' };
      }
      return { error: 'backup path already exists but is not recorded in the receipt; refusing to overwrite' };
    }
    // A suffixed candidate is occupied (possibly by an unrelated file); try the next suffix.
  }
  return { error: 'could not allocate a separate backup path (tried up to .kit-backup-100)' };
}

function planInstall(layout, scope) {
  const kit = loadAndValidateKit();
  checkExistingRoot(layout, layout.installSeg, 'OpenCode target directory');
  checkExistingRoot(layout, layout.backupSeg, 'backup directory');
  checkExistingRoot(layout, layout.receiptSeg, 'receipt directory');
  const receiptState = loadReceipt(layout, scope);
  const existingFiles = receiptState ? receiptState.receipt.files : {};
  const existingFolded = new Map();
  for (const key of Object.keys(existingFiles)) existingFolded.set(key.toLowerCase(), key);

  const actions = [];
  const ops = [];
  const conflicts = [];
  const counts = { create: 0, overwrite: 0, unchanged: 0, backup: 0, conflict: 0 };
  const newFiles = {};
  const manifestDestinations = new Set(kit.entries.map((entry) => entry.destination));
  for (const key of Object.keys(existingFiles)) {
    if (!manifestDestinations.has(key)) newFiles[key] = existingFiles[key];
  }

  for (const entry of kit.entries) {
    const dest = entry.destination;
    const destSegs = dest.split('/');
    const managedKey = existingFolded.get(dest.toLowerCase()) ?? null;
    if (managedKey !== null && managedKey !== dest) {
      fail(`receipt has a case-fold mismatch for ${dest}: ${managedKey}`);
    }
    const managed = managedKey !== null ? existingFiles[managedKey] : null;
    const destResult = inspectTargetPath(layout, [layout.installSeg, ...destSegs]);
    assertNoLinkOrCaseCollision(destResult, `destination ${dest}`);
    if (destResult.kind === 'not-directory') {
      counts.conflict += 1;
      const detail = `path component is not a directory: ${destResult.existingPath}`;
      conflicts.push(`${dest} (${detail})`);
      actions.push({ type: 'conflict', dest, detail });
      continue;
    }
    if (destResult.kind === 'missing') {
      counts.create += 1;
      actions.push({ type: 'create', dest });
      newFiles[dest] = buildReceiptEntry(entry.source, entry.sha256, managed ? normalizeEntryBackups(dest, managed) : []);
      ops.push({
        type: 'write', role: 'file', dest, absPath: destResult.targetPath, bytes: entry.content,
        existedBefore: false, previousBytes: null, mode: 0o644, previousMode: 0o644, exactMode: false,
      });
      continue;
    }
    if (!destResult.stat.isFile()) {
      counts.conflict += 1;
      const detail = 'existing unmanaged path is not a regular file';
      conflicts.push(`${dest} (${detail})`);
      actions.push({ type: 'conflict', dest, detail });
      continue;
    }
    let currentBytes;
    try {
      currentBytes = fs.readFileSync(destResult.targetPath);
    } catch (error) {
      fail(`cannot read existing file ${destResult.targetPath}: ${error.message}`);
    }
    const currentHash = sha256(currentBytes);
    const currentMode = destResult.stat.mode & 0o777;
    if (!managed) {
      counts.conflict += 1;
      const detail = 'existing unmanaged file; refusing to overwrite';
      conflicts.push(`${dest} (${detail})`);
      actions.push({ type: 'conflict', dest, detail });
      continue;
    }
    const managedHistory = normalizeEntryBackups(dest, managed);
    if (currentHash === entry.sha256) {
      counts.unchanged += 1;
      actions.push({ type: 'unchanged', dest });
      newFiles[dest] = buildReceiptEntry(entry.source, entry.sha256, managedHistory);
      continue;
    }
    // The destination differs from the new payload. Keep every existing
    // customization backup, and only add a new backup when needed.
    const history = managedHistory.map((item) => ({ ...item }));
    const latestBackup = history.length > 0 ? history[history.length - 1] : null;
    let needNewBackup = false;
    let replaceLatestBackup = false;
    if (history.length === 0) {
      needNewBackup = true;
    } else if (currentHash === managed.sha256) {
      // Current file is the unmodified installed kit version: preserve the
      // existing customization backup(s) untouched.
      needNewBackup = false;
    } else if (latestBackup && latestBackup.sha256 === currentHash) {
      // Dedup only after verifying the recorded backup actually exists on
      // disk with the expected hash (and private mode on POSIX). Otherwise
      // take a fresh separate backup rather than trusting the receipt.
      const verified = inspectBackupOnDisk(layout, dest, latestBackup, { requirePrivateMode: true });
      if (!verified.error) {
        history[history.length - 1] = { ...latestBackup, mode: currentMode };
        needNewBackup = false;
      } else {
        needNewBackup = true;
        replaceLatestBackup = true;
      }
    } else {
      // A new customization differs from the latest backup: keep the old
      // backup and create a separate backup for this customization.
      needNewBackup = true;
    }
    if (needNewBackup) {
      const allocation = planNewBackupPath(layout, dest, history);
      if (allocation.error) {
        counts.conflict += 1;
        const detail = allocation.error;
        conflicts.push(`${dest} (${detail})`);
        actions.push({ type: 'conflict', dest, detail });
        continue;
      }
      counts.backup += 1;
      actions.push({ type: 'backup', dest, backupPath: allocation.result.targetPath });
      const freshBackup = { path: allocation.relPath, sha256: currentHash, mode: currentMode };
      if (replaceLatestBackup) history[history.length - 1] = freshBackup;
      else history.push(freshBackup);
      ops.push({
        type: 'write', role: 'backup', dest, absPath: allocation.result.targetPath, bytes: currentBytes,
        existedBefore: false, previousBytes: null, mode: 0o600, previousMode: 0o600, exactMode: false,
      });
    }
    counts.overwrite += 1;
    actions.push({ type: 'overwrite', dest });
    newFiles[dest] = buildReceiptEntry(entry.source, entry.sha256, history);
    ops.push({
      type: 'write', role: 'file', dest, absPath: destResult.targetPath, bytes: entry.content,
      existedBefore: true, previousBytes: currentBytes, mode: currentMode, previousMode: currentMode, exactMode: true,
    });
  }

  const newReceipt = {
    schemaVersion: RECEIPT_SCHEMA,
    kit: KIT_NAME,
    version: kit.manifest.version,
    scope,
    manifestSha256: kit.manifestSha256,
    files: newFiles,
  };
  const receiptBytes = Buffer.from(serializeReceipt(newReceipt), 'utf8');
  let receiptNeedsWrite = true;
  if (receiptState && receiptState.raw.equals(receiptBytes)) receiptNeedsWrite = false;
  if (receiptNeedsWrite) {
    const previousMode = receiptState ? fs.lstatSync(receiptState.path).mode & 0o777 : 0o600;
    ops.push({
      type: 'write', role: 'receipt', dest: RECEIPT_NAME, absPath: layout.receiptPath, bytes: receiptBytes,
      existedBefore: receiptState !== null, previousBytes: receiptState ? receiptState.raw : null,
      mode: receiptState ? previousMode : 0o600, previousMode: receiptState ? previousMode : 0o600, exactMode: true,
    });
  }
  return {
    mode: 'install', layout, scope, counts, actions, conflicts, ops, receiptNeedsWrite,
    receiptExisted: receiptState !== null, newReceipt,
  };
}
function planUninstall(layout, scope) {
  const receiptState = loadReceipt(layout, scope);
  if (!receiptState) {
    return {
      mode: 'uninstall', layout, scope, noReceipt: true,
      counts: { restore: 0, remove: 0, missing: 0, conflict: 0 },
      actions: [], conflicts: [], ops: [], usedBackupDir: false,
    };
  }
  checkExistingRoot(layout, layout.installSeg, 'OpenCode target directory');
  const receipt = receiptState.receipt;
  const actions = [];
  const ops = [];
  const conflicts = [];
  const counts = { restore: 0, remove: 0, missing: 0, conflict: 0 };
  let usedBackupDir = false;
  const destinationKeys = Object.keys(receipt.files).sort(cmp);

  for (const dest of destinationKeys) {
    const entry = receipt.files[dest];
    const segs = dest.split('/');
    const destResult = inspectTargetPath(layout, [layout.installSeg, ...segs]);
    assertNoLinkOrCaseCollision(destResult, `managed file ${dest}`);
    if (destResult.kind === 'not-directory') {
      counts.conflict += 1;
      const detail = `path component is not a directory: ${destResult.existingPath}`;
      conflicts.push(`${dest} (${detail})`);
      actions.push({ type: 'conflict', dest, detail });
      continue;
    }
    let destExists = false;
    let currentBytes = null;
    let currentMode = 0o644;
    if (destResult.kind === 'exists') {
      if (!destResult.stat.isFile()) {
        counts.conflict += 1;
        const detail = 'managed destination is no longer a regular file; refusing to remove';
        conflicts.push(`${dest} (${detail})`);
        actions.push({ type: 'conflict', dest, detail });
        continue;
      }
      destExists = true;
      currentBytes = fs.readFileSync(destResult.targetPath);
      const currentHash = sha256(currentBytes);
      currentMode = destResult.stat.mode & 0o777;
      if (currentHash !== entry.sha256) {
        counts.conflict += 1;
        const detail = 'locally modified since install; refusing to remove or restore over it';
        conflicts.push(`${dest} (${detail})`);
        actions.push({ type: 'conflict', dest, detail });
        continue;
      }
    }
    const history = normalizeEntryBackups(dest, entry);
    let latestBackup = null;
    if (history.length > 0) {
      usedBackupDir = true;
      const latestItem = history[history.length - 1];
      const verified = inspectBackupOnDisk(layout, dest, latestItem);
      if (verified.error) {
        counts.conflict += 1;
        conflicts.push(`${dest} (${verified.error})`);
        actions.push({ type: 'conflict', dest, detail: verified.error });
        continue;
      }
      latestBackup = { item: latestItem, ...verified };
    }
    if (latestBackup !== null) {
      // Restore the latest user customization with its recorded mode (legacy
      // receipts without a mode use the restrictive fallback mode). All backup
      // files, including older distinct customizations, are retained as history.
      counts.restore += 1;
      actions.push({ type: 'restore', dest, backupPath: latestBackup.absPath });
      ops.push({
        type: 'write', role: 'restore', dest, absPath: destResult.targetPath, bytes: latestBackup.bytes,
        existedBefore: destExists, previousBytes: destExists ? currentBytes : null,
        mode: latestBackup.item.mode, previousMode: currentMode, exactMode: true,
      });
    } else if (destExists) {
      counts.remove += 1;
      actions.push({ type: 'remove', dest });
      ops.push({
        type: 'unlink', role: 'file', dest, absPath: destResult.targetPath,
        previousBytes: currentBytes, mode: currentMode, exactMode: true,
      });
    } else {
      counts.missing += 1;
      actions.push({ type: 'missing', dest });
    }
  }

  let receiptMode = 0o600;
  try {
    const stat = fs.lstatSync(receiptState.path);
    receiptMode = stat.mode & 0o777;
  } catch {
    receiptMode = 0o600;
  }
  ops.push({
    type: 'unlink', role: 'receipt', dest: RECEIPT_NAME, absPath: receiptState.path,
    previousBytes: receiptState.raw, mode: receiptMode, exactMode: true,
  });
  return {
    mode: 'uninstall', layout, scope, noReceipt: false,
    counts, actions, conflicts, ops, usedBackupDir, destinationKeys,
  };
}
let tempCounter = 0;

function atomicWriteFile(absPath, bytes, mode, options = {}) {
  const dir = path.dirname(absPath);
  const base = path.basename(absPath);
  const exactMode = options.exactMode === true;
  const noClobber = options.noClobber === true;
  const targetMode = Number.isInteger(mode) && mode >= 0 && mode <= 0o777 ? mode : 0o644;

  if (noClobber) {
    let fd = null;
    let created = false;
    try {
      try {
        fd = fs.openSync(absPath, 'wx', exactMode ? 0o600 : targetMode);
        created = true;
      } catch (error) {
        if (error.code === 'EEXIST') {
          const clobber = new Error(`refusing to overwrite existing path: ${absPath}`);
          clobber.code = 'EEXIST';
          throw clobber;
        }
        throw error;
      }
      fs.writeFileSync(fd, bytes);
      try {
        fs.fsyncSync(fd);
      } catch {
        // fsync is best-effort on filesystems that do not support it.
      }
      let chmodAfterClose = false;
      if (exactMode) {
        try {
          fs.fchmodSync(fd, targetMode);
        } catch (error) {
          if (error.code === 'ENOSYS' || error.code === 'ENOTSUP' || error.code === 'EINVAL') {
            chmodAfterClose = true;
          } else {
            throw error;
          }
        }
      }
      fs.closeSync(fd);
      fd = null;
      if (chmodAfterClose) fs.chmodSync(absPath, targetMode);
      return;
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      if (created) {
        try { fs.unlinkSync(absPath); } catch { /* ignore */ }
      }
      throw error;
    }
  }

  for (let attempt = 0; attempt < 50; attempt += 1) {
    tempCounter += 1;
    const tmpPath = path.join(dir, `.${base}.kit-tmp-${process.pid}-${tempCounter}`);
    let fd = null;
    let created = false;
    try {
      try {
        fd = fs.openSync(tmpPath, 'wx', exactMode ? 0o600 : targetMode);
        created = true;
      } catch (error) {
        if (error.code === 'EEXIST') continue;
        throw error;
      }
      fs.writeFileSync(fd, bytes);
      try {
        fs.fsyncSync(fd);
      } catch {
        // fsync is best-effort on filesystems that do not support it.
      }
      let chmodTempAfterClose = false;
      if (exactMode) {
        try {
          fs.fchmodSync(fd, targetMode);
        } catch (error) {
          if (error.code === 'ENOSYS' || error.code === 'ENOTSUP' || error.code === 'EINVAL') {
            chmodTempAfterClose = true;
          } else {
            throw error;
          }
        }
      }
      fs.closeSync(fd);
      fd = null;
      // Apply any fallback chmod to the temp file before rename so a chmod
      // failure cannot leave a committed replacement outside the undo stack.
      if (chmodTempAfterClose) fs.chmodSync(tmpPath, targetMode);
      if (typeof options.beforeCommit === 'function') options.beforeCommit();
      fs.renameSync(tmpPath, absPath);
      return;
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      throw error;
    } finally {
      if (created) {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      }
    }
  }
  fail(`cannot create a temporary file in ${dir}`);
}

function ensureDirTracked(dirAbs, layout, createdDirs) {
  const rel = path.relative(layout.baseDir, dirAbs);
  if (rel === '') return;
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(`refusing to write outside the target directory: ${dirAbs}`);
  }
  if (!layout.baseExists) {
    const baseStat = lstatOrNull(layout.baseDir);
    if (!baseStat) {
      fs.mkdirSync(layout.baseDir, { mode: 0o755 });
      createdDirs.push(layout.baseDir);
    } else if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
      fail(`refusing unsafe global config directory: ${layout.baseDir}`);
    }
  }
  let current = layout.baseDir;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) {
      fs.mkdirSync(current, { mode: 0o755 });
      createdDirs.push(current);
      continue;
    }
    if (stat.isSymbolicLink()) fail(`refusing symlink or junction at ${current}`);
    if (!stat.isDirectory()) fail(`not a directory: ${current}`);
  }
}

function relativeSegmentsFor(layout, absPath) {
  const rel = path.relative(layout.baseDir, absPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(`refusing path outside target directory: ${absPath}`);
  }
  return rel.split(path.sep);
}

// Revalidates type, path safety and exact content immediately before a write.
function revalidateWriteTarget(op, layout) {
  const result = inspectTargetPath(layout, relativeSegmentsFor(layout, op.absPath));
  assertNoLinkOrCaseCollision(result, `write target ${op.dest}`);
  if (result.kind === 'not-directory') {
    fail(`refusing to write ${op.dest}: path component is not a directory: ${result.existingPath}`);
  }
  if (op.existedBefore) {
    if (result.kind !== 'exists' || !result.stat.isFile()) {
      fail(`refusing to overwrite ${op.dest}: target is no longer the expected regular file`);
    }
    const currentBytes = fs.readFileSync(result.targetPath);
    if (!Buffer.isBuffer(op.previousBytes) || !currentBytes.equals(op.previousBytes)) {
      fail(`refusing to overwrite ${op.dest}: content changed after planning`);
    }
    if (Number.isInteger(op.previousMode) && (result.stat.mode & 0o777) !== op.previousMode) {
      fail(`refusing to overwrite ${op.dest}: mode changed after planning`);
    }
  } else if (result.kind !== 'missing') {
    fail(`refusing to overwrite ${op.dest}: a path appeared after planning`);
  }
}

// Revalidates type, path safety and exact content immediately before a delete.
function revalidateUnlinkTarget(op, layout) {
  const result = inspectTargetPath(layout, relativeSegmentsFor(layout, op.absPath));
  assertNoLinkOrCaseCollision(result, `delete target ${op.dest}`);
  if (result.kind === 'not-directory') {
    fail(`refusing to delete ${op.dest}: path component is not a directory: ${result.existingPath}`);
  }
  if (result.kind !== 'exists' || !result.stat.isFile()) {
    fail(`refusing to delete ${op.dest}: target is no longer the expected regular file`);
  }
  const currentBytes = fs.readFileSync(result.targetPath);
  if (!Buffer.isBuffer(op.previousBytes) || !currentBytes.equals(op.previousBytes)) {
    fail(`refusing to delete ${op.dest}: content changed after planning`);
  }
  if (Number.isInteger(op.mode) && (result.stat.mode & 0o777) !== op.mode) {
    fail(`refusing to delete ${op.dest}: mode changed after planning`);
  }
}

function inspectRollbackPath(undo, layout) {
  const result = inspectTargetPath(layout, relativeSegmentsFor(layout, undo.absPath));
  assertNoLinkOrCaseCollision(result, `rollback target ${undo.dest}`);
  if (result.kind === 'not-directory') {
    throw new Error(`path component is not a directory: ${result.existingPath}`);
  }
  return result;
}

// Confirms the path still holds the exact bytes/mode/type written by this run.
function checkWrittenState(undo, layout) {
  const result = inspectRollbackPath(undo, layout);
  if (result.kind !== 'exists' || !result.stat.isFile()) {
    throw new Error('target is no longer the regular file written by this run');
  }
  if ((result.stat.mode & 0o777) !== undo.writtenMode) {
    throw new Error('mode changed after this run wrote the file');
  }
  const currentBytes = fs.readFileSync(result.targetPath);
  if (!Buffer.isBuffer(undo.writtenBytes) || !currentBytes.equals(undo.writtenBytes)) {
    throw new Error('content changed after this run wrote the file');
  }
  return result;
}

function applyOps(ops, layout) {
  const undoStack = [];
  const createdDirs = [];
  try {
    for (const op of ops) {
      if (op.type === 'write') {
        revalidateWriteTarget(op, layout);
        ensureDirTracked(path.dirname(op.absPath), layout, createdDirs);
        atomicWriteFile(op.absPath, op.bytes, op.mode, {
          noClobber: !op.existedBefore,
          exactMode: op.exactMode === true,
          beforeCommit: op.existedBefore ? () => revalidateWriteTarget(op, layout) : undefined,
        });
        let writtenMode = Number.isInteger(op.mode) ? op.mode & 0o777 : 0o644;
        try {
          const writtenStat = fs.lstatSync(op.absPath);
          if (writtenStat.isFile()) writtenMode = writtenStat.mode & 0o777;
        } catch {
          // Keep the requested mode as a conservative fallback.
        }
        if (op.existedBefore) {
          undoStack.push({
            kind: 'replace', role: op.role, dest: op.dest, absPath: op.absPath,
            writtenBytes: op.bytes, writtenMode,
            previousBytes: op.previousBytes, previousMode: op.previousMode ?? 0o644,
          });
        } else {
          undoStack.push({
            kind: 'removeCreated', role: op.role, dest: op.dest, absPath: op.absPath,
            writtenBytes: op.bytes, writtenMode,
          });
        }
      } else if (op.type === 'unlink') {
        revalidateUnlinkTarget(op, layout);
        fs.unlinkSync(op.absPath);
        undoStack.push({
          kind: 'recreateDeleted', role: op.role, dest: op.dest, absPath: op.absPath,
          bytes: op.previousBytes, mode: op.mode ?? 0o644,
        });
      } else {
        fail(`unknown operation type: ${op.type}`);
      }
    }
  } catch (error) {
    const rollbackProblems = [];
    const failedDests = new Set();
    const pendingBackupUndos = [];
    const retainedBackups = [];
    // Roll back destinations first. Backups created earlier in this run are
    // deferred until every destination undo has been attempted: if a
    // destination cannot be restored (for example because it changed after
    // this run wrote it), its backup is the only remaining copy of the user's
    // customization and must be retained with its recovery path reported.
    for (let index = undoStack.length - 1; index >= 0; index -= 1) {
      const undo = undoStack[index];
      if (undo.kind === 'removeCreated' && undo.role === 'backup') {
        pendingBackupUndos.push(undo);
        continue;
      }
      try {
        if (undo.kind === 'replace') {
          checkWrittenState(undo, layout);
          ensureDirTracked(path.dirname(undo.absPath), layout, []);
          atomicWriteFile(undo.absPath, undo.previousBytes, undo.previousMode, {
            exactMode: true,
            beforeCommit: () => checkWrittenState(undo, layout),
          });
        } else if (undo.kind === 'removeCreated') {
          const result = inspectRollbackPath(undo, layout);
          if (result.kind !== 'missing') {
            checkWrittenState(undo, layout);
            fs.unlinkSync(undo.absPath);
          }
        } else if (undo.kind === 'recreateDeleted') {
          const result = inspectRollbackPath(undo, layout);
          if (result.kind !== 'missing') {
            throw new Error('a file appeared at the deleted path; leaving it in place');
          }
          ensureDirTracked(path.dirname(undo.absPath), layout, []);
          try {
            atomicWriteFile(undo.absPath, undo.bytes, undo.mode, { noClobber: true, exactMode: true });
          } catch (restoreError) {
            if (restoreError && restoreError.code === 'EEXIST') {
              throw new Error('a file appeared at the deleted path; leaving it in place');
            }
            throw restoreError;
          }
        } else {
          throw new Error(`unknown undo kind: ${undo.kind}`);
        }
      } catch (undoError) {
        rollbackProblems.push(`${undo.dest ?? undo.absPath}: ${undoError.message}`);
        if (undo.dest) failedDests.add(undo.dest);
      }
    }
    for (const undo of pendingBackupUndos) {
      if (undo.dest && failedDests.has(undo.dest)) {
        retainedBackups.push({ dest: undo.dest, absPath: undo.absPath });
        continue;
      }
      try {
        const result = inspectRollbackPath(undo, layout);
        if (result.kind !== 'missing') {
          checkWrittenState(undo, layout);
          fs.unlinkSync(undo.absPath);
        }
      } catch (undoError) {
        rollbackProblems.push(`${undo.dest ?? undo.absPath}: ${undoError.message}`);
      }
    }
    for (let index = createdDirs.length - 1; index >= 0; index -= 1) {
      try {
        fs.rmdirSync(createdDirs[index]);
      } catch (dirError) {
        if (dirError.code !== 'ENOENT' && dirError.code !== 'ENOTEMPTY' && dirError.code !== 'EEXIST') {
          rollbackProblems.push(`${createdDirs[index]}: ${dirError.message}`);
        }
      }
    }
    const message = error instanceof KitError ? error.message : `write failed: ${error.message}`;
    const retainedNote = retainedBackups.length === 0
      ? ''
      : `; backup retained for manual recovery: ${retainedBackups.map((item) => `${item.dest} -> ${item.absPath}`).join(', ')}`;
    fail(rollbackProblems.length === 0
      ? `${message}; rollback completed`
      : `${message}; rollback conflicts: ${rollbackProblems.join('; ')}${retainedNote}`);
  }
}

function pruneUpward(startDir, layout) {
  let current = startDir;
  for (;;) {
    const rel = path.relative(layout.baseDir, current);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) break;
    try {
      fs.rmdirSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function pruneAfterUninstall(plan) {
  const { layout, actions } = plan;
  for (const action of actions) {
    if (action.type === 'restore' || action.type === 'remove' || action.type === 'missing') {
      const destSegs = action.dest.split('/');
      pruneUpward(path.dirname(path.join(layout.installDir, ...destSegs)), layout);
    }
  }
  pruneUpward(layout.installDir, layout);
  if (plan.usedBackupDir) {
    for (const action of actions) {
      if (action.type === 'restore') {
        const destSegs = action.dest.split('/');
        pruneUpward(path.dirname(path.join(layout.backupDir, ...destSegs)), layout);
      }
    }
    pruneUpward(layout.backupDir, layout);
  }
  pruneUpward(layout.receiptDir, layout);
}

function printHeader(plan, dryRun) {
  const { layout, mode, scope } = plan;
  console.log(`${KIT_NAME} installer`);
  console.log(`Mode: ${mode}${dryRun ? ' (dry-run)' : ''}`);
  console.log(`Scope: ${scope}`);
  console.log(`Target root: ${layout.baseDir}`);
  if (mode === 'install') console.log(`Install directory: ${layout.installDir}`);
  console.log(`Backup directory: ${layout.backupDir}`);
  console.log(`Receipt: ${layout.receiptPath}`);
  if (dryRun) console.log('Dry run: no files will be created, changed, or removed.');
  console.log('Actions:');
}

function printInstallActions(plan) {
  for (const action of plan.actions) {
    if (action.type === 'backup') {
      console.log(`  backup    ${action.dest} -> ${action.backupPath}`);
    } else if (action.type === 'overwrite') {
      console.log(`  overwrite ${action.dest}`);
    } else if (action.type === 'create') {
      console.log(`  create    ${action.dest}`);
    } else if (action.type === 'unchanged') {
      console.log(`  unchanged ${action.dest}`);
    } else if (action.type === 'conflict') {
      console.log(`  conflict  ${action.dest} (${action.detail})`);
    }
  }
  if (plan.receiptNeedsWrite) console.log(`  receipt   write ${plan.layout.receiptPath}`);
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* busy-wait fallback */ }
  }
}

function lockPathFor(layout) {
  // Target-scoped and independent of temp/backup/receipt directories or scope
  // spelling: the same install target always maps to the same lock file.
  const target = process.platform === 'win32' ? layout.installDir.toLowerCase() : layout.installDir;
  const digest = sha256(Buffer.from(target, 'utf8')).slice(0, 32);
  return path.join(path.dirname(layout.installDir), `.opencode-kit-${digest}.install.lock`);
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function cleanupEmptyDirs(dirs) {
  for (let index = dirs.length - 1; index >= 0; index -= 1) {
    try { fs.rmdirSync(dirs[index]); } catch { /* ignore */ }
  }
}

function ensureLockParent(layout) {
  const created = [];
  const existing = lstatOrNull(layout.baseDir);
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      fail(`lock directory is not a safe directory: ${layout.baseDir}`);
    }
    return created;
  }
  const missing = [];
  let current = layout.baseDir;
  for (;;) {
    const stat = lstatOrNull(current);
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        fail(`lock directory ancestor is not a safe directory: ${current}`);
      }
      break;
    }
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current) fail(`cannot create lock directory for ${layout.baseDir}`);
    current = parent;
  }
  for (let index = missing.length - 1; index >= 0; index -= 1) {
    const dir = missing[index];
    try {
      fs.mkdirSync(dir, { mode: 0o755 });
      created.push(dir);
    } catch (error) {
      if (error.code === 'EEXIST') {
        const stat = lstatOrNull(dir);
        if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
          cleanupEmptyDirs(created);
          fail(`lock directory path is not a safe directory: ${dir}`);
        }
      } else {
        cleanupEmptyDirs(created);
        fail(`cannot create lock directory ${dir}: ${error.message}`);
      }
    }
  }
  return created;
}

function readLockState(lockPath) {
  const stat = lstatOrNull(lockPath);
  if (!stat) return { missing: true };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ambiguous: true, age: Infinity, reason: 'lock path is not a regular file' };
  }
  let raw;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { missing: true };
    return { ambiguous: true, age: Infinity, reason: `cannot read lock: ${error.message}` };
  }
  const age = Math.max(0, Date.now() - stat.mtimeMs);
  let info = null;
  try {
    info = JSON.parse(raw);
  } catch {
    info = null;
  }
  if (!isPlainObject(info) || !Number.isInteger(info.pid) || info.pid <= 0 ||
      typeof info.token !== 'string' || info.token.length === 0) {
    return { ambiguous: true, age, reason: 'lock content is malformed' };
  }
  return { raw, age, info };
}

// An exclusive lock file serializes mutating runs per target across processes.
// Locks are never reclaimed automatically: live owners are waited for briefly,
// while stale, corrupt, ambiguous or foreign locks fail closed so a lock that
// could still have a live owner is never stolen.
function acquireLock(layout) {
  const lockPath = lockPathFor(layout);
  const createdDirs = ensureLockParent(layout);
  const token = crypto.randomBytes(16).toString('hex');
  const payload = `${JSON.stringify({
    pid: process.pid,
    token,
    createdAt: new Date().toISOString(),
    target: layout.installDir,
  })}\n`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  try {
    for (;;) {
      let fd = null;
      try {
        fd = fs.openSync(lockPath, 'wx', 0o600);
      } catch (error) {
        if (error.code !== 'EEXIST') fail(`cannot create installer lock ${lockPath}: ${error.message}`);
        const state = readLockState(lockPath);
        if (state.missing) continue;
        if (state.ambiguous) {
          if (state.age <= 1000 && Date.now() < deadline) {
            sleepSync(LOCK_POLL_MS);
            continue;
          }
          fail(`installer lock is ambiguous or corrupt (${state.reason}); refusing to reclaim it. Verify no installer is running, then remove ${lockPath} manually.`);
        }
        const { info, age } = state;
        if (info.pid === process.pid) {
          fail(`installer lock ${lockPath} is already owned by this process; refusing to proceed.`);
        }
        if (!processIsAlive(info.pid)) {
          fail(`installer lock is stale (owner pid ${info.pid} is not running); refusing to reclaim it. Verify no installer is running, then remove ${lockPath} manually.`);
        }
        if (age > LOCK_STALE_MS) {
          fail(`installer lock is stale or ambiguous (age ${Math.round(age / 1000)}s, owner pid ${info.pid}); refusing to reclaim it. Verify no installer is running, then remove ${lockPath} manually.`);
        }
        if (Date.now() >= deadline) {
          fail(`another installer is already running for this target (pid ${info.pid}); lock file: ${lockPath}`);
        }
        sleepSync(LOCK_POLL_MS);
        continue;
      }
      try {
        fs.writeFileSync(fd, payload);
        fs.closeSync(fd);
        fd = null;
      } catch (error) {
        if (fd !== null) {
          try { fs.closeSync(fd); } catch { /* ignore */ }
        }
        try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
        fail(`cannot write installer lock ${lockPath}: ${error.message}`);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          const stat = lstatOrNull(lockPath);
          if (stat && !stat.isSymbolicLink() && stat.isFile()) {
            const currentRaw = fs.readFileSync(lockPath, 'utf8');
            if (currentRaw === payload) fs.unlinkSync(lockPath);
          }
        } catch {
          // Leave the lock in place if ownership cannot be verified.
        }
        cleanupEmptyDirs(createdDirs);
      };
    }
  } catch (error) {
    cleanupEmptyDirs(createdDirs);
    throw error;
  }
}

function runInstall(layout, scope, dryRun) {
  let releaseLock = null;
  try {
    if (!dryRun) releaseLock = acquireLock(layout);
    refreshLayout(layout);
    const plan = planInstall(layout, scope);
    printHeader(plan, dryRun);
    printInstallActions(plan);
    const { counts } = plan;
    const summary = `${counts.create} create, ${counts.overwrite} overwrite, ${counts.unchanged} unchanged, ${counts.backup} backup, ${counts.conflict} conflict`;
    console.log(`Summary: ${summary}`);
    if (plan.conflicts.length > 0) {
      console.log('Result: conflicts detected; nothing was written.');
      return 1;
    }
    if (dryRun) {
      console.log('Result: dry run complete; no files were changed.');
      return 0;
    }
    applyOps(plan.ops, layout);
    if (counts.create === 0 && counts.overwrite === 0 && !plan.receiptNeedsWrite) {
      console.log('Result: already up to date; no files were changed.');
    } else {
      console.log('Result: install complete.');
    }
    return 0;
  } finally {
    if (releaseLock !== null) releaseLock();
  }
}

function runUninstall(layout, scope, dryRun) {
  let releaseLock = null;
  try {
    if (!dryRun) releaseLock = acquireLock(layout);
    refreshLayout(layout);
    const plan = planUninstall(layout, scope);
    if (plan.noReceipt) {
      console.log(`${KIT_NAME} installer`);
      console.log(`Mode: uninstall${dryRun ? ' (dry-run)' : ''}`);
      console.log(`Scope: ${scope}`);
      console.log(`Receipt: ${layout.receiptPath}`);
      console.log('No install receipt found; nothing to uninstall.');
      return 0;
    }
    printHeader(plan, dryRun);
    for (const action of plan.actions) {
      if (action.type === 'restore') {
        console.log(`  restore   ${action.dest} (from ${action.backupPath})`);
      } else if (action.type === 'remove') {
        console.log(`  remove    ${action.dest}`);
      } else if (action.type === 'missing') {
        console.log(`  missing   ${action.dest}`);
      } else if (action.type === 'conflict') {
        console.log(`  conflict  ${action.dest} (${action.detail})`);
      }
    }
    console.log(`  receipt   remove ${layout.receiptPath}`);
    const { counts } = plan;
    console.log(`Summary: ${counts.restore} restore, ${counts.remove} remove, ${counts.missing} missing, ${counts.conflict} conflict`);
    if (plan.conflicts.length > 0) {
      console.log('Result: conflicts detected; nothing was changed. Resolve the listed files manually and rerun.');
      return 1;
    }
    if (dryRun) {
      console.log('Result: dry run complete; no files were changed.');
      return 0;
    }
    applyOps(plan.ops, layout);
    pruneAfterUninstall(plan);
    console.log('Result: uninstall complete.');
    return 0;
  } finally {
    if (releaseLock !== null) releaseLock();
  }
}
function parseArgs(argv) {
  const options = {
    help: false,
    writeManifest: false,
    scope: null,
    projectDir: null,
    dryRun: false,
    uninstall: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--uninstall') {
      options.uninstall = true;
    } else if (arg === '--write-manifest') {
      options.writeManifest = true;
    } else if (arg === '--global') {
      if (options.scope === 'project') fail('cannot combine --global with --project');
      if (options.scope === 'global') fail('--global specified more than once');
      options.scope = 'global';
    } else if (arg === '--project' || arg.startsWith('--project=')) {
      if (options.scope === 'global') fail('cannot combine --project with --global');
      if (options.scope === 'project') fail('--project specified more than once');
      let value;
      if (arg === '--project') {
        if (index + 1 >= argv.length || argv[index + 1].startsWith('--')) {
          fail('--project requires a directory path');
        }
        index += 1;
        value = argv[index];
      } else {
        value = arg.slice('--project='.length);
      }
      if (!value) fail('--project requires a directory path');
      options.scope = 'project';
      options.projectDir = value;
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function printHelp() {
  console.log(`${KIT_NAME} installer (Node 20+, dependency-free)

Usage:
  node scripts/install.mjs --project <dir> [--dry-run]
  node scripts/install.mjs --project <dir> --uninstall [--dry-run]
  node scripts/install.mjs --global [--dry-run]
  node scripts/install.mjs --global --uninstall [--dry-run]
  node scripts/install.mjs --help

Options:
  --project <dir>   Target project root; installs into <dir>/.opencode (default scope).
                    Relative and absolute paths, including paths with spaces, are supported.
  --global          Use the user-level OpenCode directory (~/.config/opencode).
                    Honors XDG_CONFIG_HOME when it is an absolute path.
  --dry-run         Print planned actions and write nothing.
  --uninstall       Remove kit-managed files, or restore their backups first.
  --help, -h        Show this help.

Managed locations:
  Project: <project>/.opencode/{agents,skills}
           backups in <project>/.opencode-backups, receipt in <project>/.opencode-receipts
  Global:  ~/.config/opencode/{agents,skills}
           backups in ~/.config/opencode-backups, receipt in ~/.config/opencode-receipts

Behavior:
  Only payload files listed in install-manifest.json are installed. Existing
  unmanaged files are reported as conflicts and never overwritten. Kit-managed
  files are backed up before an update replaces them. Uninstall refuses locally
  modified files. Symlinks, junctions, path traversal and case-fold collisions
  are rejected. The installer never edits opencode.json(c), provider settings,
  credentials, plugins, MCP configuration or default agent/model settings.

Maintainer:
  node scripts/install.mjs --write-manifest [--dry-run]
      Regenerate install-manifest.json from payload/ (exact allowlisted files,
      destinations and SHA-256 hashes).`);
}

function runWriteManifest(dryRun) {
  const manifest = buildManifestObject();
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  if (dryRun) {
    process.stdout.write(text);
    console.log('Dry run: install-manifest.json was not written.');
    return 0;
  }
  const stat = lstatOrNull(MANIFEST_PATH);
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    fail(`refusing to replace non-regular manifest path: ${MANIFEST_PATH}`);
  }
  atomicWriteFile(MANIFEST_PATH, Buffer.from(text, 'utf8'), 0o644);
  console.log(`Wrote ${MANIFEST_PATH} (${manifest.files.length} files)`);
  return 0;
}

function runMain(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    console.error('Run with --help for usage.');
    return 1;
  }
  if (options.help) {
    printHelp();
    return 0;
  }
  try {
    if (options.writeManifest) {
      if (options.scope || options.uninstall) {
        fail('--write-manifest cannot be combined with --project, --global, or --uninstall');
      }
      return runWriteManifest(options.dryRun);
    }
    if (!options.scope) {
      fail('missing scope: pass --project <dir> or --global (run with --help for usage)');
    }
    const layout = createLayout(options.scope, options.projectDir);
    if (options.uninstall) return runUninstall(layout, options.scope, options.dryRun);
    return runInstall(layout, options.scope, options.dryRun);
  } catch (error) {
    if (error instanceof KitError) {
      console.error(`Error: ${error.message}`);
      return 1;
    }
    console.error(`Error: ${error && error.message ? error.message : String(error)}`);
    return 1;
  }
}

process.exitCode = runMain(process.argv.slice(2));
