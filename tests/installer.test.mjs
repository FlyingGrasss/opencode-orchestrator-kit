import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER = path.join(KIT_ROOT, 'scripts', 'install.mjs');
const MANIFEST_PATH = path.join(KIT_ROOT, 'install-manifest.json');
const MANIFEST_BYTES = fs.readFileSync(MANIFEST_PATH);
const MANIFEST = JSON.parse(MANIFEST_BYTES.toString('utf8'));
const MANIFEST_FILES = MANIFEST.files;
const MANIFEST_BY_DEST = new Map(MANIFEST_FILES.map((item) => [item.destination, item]));
const EXPECTED_DESTINATIONS = MANIFEST_FILES.map((item) => item.destination).sort();
const RECEIPT_REL = path.join('.opencode-receipts', 'install-receipt.json');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function runInstaller(args, options = {}) {
  const nodeArgs = options.nodeArgs || [];
  const result = spawnSync(process.execPath, [...nodeArgs, INSTALLER, ...args], {
    cwd: options.cwd || KIT_ROOT,
    encoding: 'utf8',
    env: options.env || process.env,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return { ...result, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function makeWritable(target) {
  if (!fs.existsSync(target)) return;
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      fs.chmodSync(target, 0o755);
    } catch {
      // Best effort.
    }
    let names = [];
    try {
      names = fs.readdirSync(target);
    } catch {
      names = [];
    }
    for (const name of names) makeWritable(path.join(target, name));
  } else if (stat.isFile()) {
    try {
      fs.chmodSync(target, 0o644);
    } catch {
      // Best effort.
    }
  }
}

function cleanup(dir) {
  if (!dir) return;
  try {
    makeWritable(dir);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Best-effort cleanup in temp space.
  }
}

function walkFiles(dir, relDir = '') {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const abs = path.join(dir, name);
    const rel = relDir ? `${relDir}/${name}` : name;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) {
      out.push({ rel, abs, symlink: true });
    } else if (stat.isDirectory()) {
      out.push(...walkFiles(abs, rel));
    } else if (stat.isFile()) {
      out.push({ rel, abs, symlink: false });
    }
  }
  return out;
}

function treeSnapshot(dir) {
  const snapshot = new Map();
  for (const file of walkFiles(dir)) {
    if (file.symlink) {
      snapshot.set(file.rel, 'symlink');
      continue;
    }
    const bytes = fs.readFileSync(file.abs);
    const stat = fs.lstatSync(file.abs);
    snapshot.set(file.rel, `${sha256(bytes)}:${bytes.length}:${stat.mtimeMs}`);
  }
  return snapshot;
}

function receiptPath(project) {
  return path.join(project, RECEIPT_REL);
}

// Writes an ESM preload that records the target-scoped installer lock path
// when the exclusive lock create happens.
function writeLockProbePreload(tmp) {
  const preloadPath = path.join(tmp, 'lock-probe-preload.mjs');
  const recordPath = path.join(tmp, 'observed-lock-path.txt');
  fs.writeFileSync(preloadPath, [
    "import fs from 'node:fs';",
    "const record = process.env.KIT_LOCK_RECORD;",
    "const originalOpenSync = fs.openSync;",
    "fs.openSync = function patchedOpenSync(file, flags, ...rest) {",
    "  if (typeof file === 'string' && flags === 'wx' && file.endsWith('.install.lock')) {",
    "    fs.writeFileSync(record, file);",
    "  }",
    "  return originalOpenSync.call(this, file, flags, ...rest);",
    "};",
    '',
  ].join('\n'));
  return { preload: pathToFileURL(preloadPath).href, recordPath };
}

// Writes an ESM preload that patches fs.openSync for the first exclusive
// create ('wx') whose basename matches KIT_RACE_TRIGGER. In "revalidate" mode
// it creates KIT_RACE_TARGET first, simulating a path that appears after
// planning; in "exclusive" mode it creates the very path about to be opened,
// simulating a clobber attempt between revalidation and the exclusive create.
function writeRacePreload(tmp) {
  const preloadPath = path.join(tmp, 'race-preload.mjs');
  fs.writeFileSync(preloadPath, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const trigger = process.env.KIT_RACE_TRIGGER;",
    "const target = process.env.KIT_RACE_TARGET;",
    "const mode = process.env.KIT_RACE_MODE;",
    "let done = false;",
    "const originalOpenSync = fs.openSync;",
    "fs.openSync = function patchedOpenSync(file, flags, ...rest) {",
    "  if (!done && typeof file === 'string' && path.basename(file) === trigger && flags === 'wx') {",
    "    done = true;",
    "    if (mode === 'revalidate') {",
    "      fs.mkdirSync(path.dirname(target), { recursive: true });",
    "      fs.writeFileSync(target, 'unplanned file\\n');",
    "    } else if (mode === 'exclusive') {",
    "      fs.mkdirSync(path.dirname(file), { recursive: true });",
    "      fs.writeFileSync(file, 'unplanned first destination\\n');",
    "    }",
    "  }",
    "  return originalOpenSync.call(this, file, flags, ...rest);",
    "};",
    '',
  ].join('\n'));
  return pathToFileURL(preloadPath).href;
}

test('installer dry-run reports planned actions and writes nothing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'notes.txt'), 'keep me\n');
    const before = treeSnapshot(project);
    const result = runInstaller(['--project', project, '--dry-run']);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Mode: install \(dry-run\)/);
    assert.match(result.stdout, /create\s+agents\/kit-orchestrator\.md/);
    assert.match(result.stdout, /Summary: 25 create, 0 overwrite, 0 unchanged, 0 backup, 0 conflict/);
    assert.match(result.stdout, /Result: dry run complete; no files were changed\./);
    for (const rel of ['.opencode', '.opencode-backups', '.opencode-receipts']) {
      assert.equal(fs.existsSync(path.join(project, rel)), false, `${rel} must not be created by dry-run`);
    }
    assert.deepEqual([...treeSnapshot(project)], [...before]);
  } finally {
    cleanup(tmp);
  }
});

test('project install creates exactly 25 managed files and a repeat install is unchanged', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    assert.equal(MANIFEST_FILES.length, 25);

    let result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Summary: 25 create, 0 overwrite, 0 unchanged, 0 backup, 0 conflict/);
    assert.match(result.stdout, /Result: install complete\./);

    const installDir = path.join(project, '.opencode');
    const files = walkFiles(installDir);
    assert.equal(files.length, 25);
    assert.deepEqual(files.map((file) => file.rel).sort(), EXPECTED_DESTINATIONS);
    assert.equal(files.some((file) => file.symlink || file.rel.includes('.kit-tmp-')), false);
    for (const file of files) {
      const payloadBytes = fs.readFileSync(path.join(KIT_ROOT, 'payload', ...file.rel.split('/')));
      const installedBytes = fs.readFileSync(file.abs);
      assert.deepEqual(installedBytes, payloadBytes, `${file.rel} matches payload`);
      assert.equal(sha256(installedBytes), MANIFEST_BY_DEST.get(file.rel).sha256);
    }

    const receiptFile = receiptPath(project);
    assert.ok(fs.existsSync(receiptFile));
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    assert.equal(receipt.schemaVersion, 1);
    assert.equal(receipt.kit, 'opencode-orchestrator-kit');
    assert.equal(receipt.scope, 'project');
    assert.equal(receipt.version, MANIFEST.version);
    assert.equal(receipt.manifestSha256, sha256(MANIFEST_BYTES));
    assert.deepEqual(Object.keys(receipt.files).sort(), EXPECTED_DESTINATIONS);
    for (const dest of EXPECTED_DESTINATIONS) {
      const entry = receipt.files[dest];
      assert.equal(entry.source, `payload/${dest}`);
      assert.equal(entry.sha256, MANIFEST_BY_DEST.get(dest).sha256);
      assert.equal(entry.backup, null);
      assert.equal(entry.backupSha256, null);
      assert.equal(entry.backupMode, null);
      assert.deepEqual(entry.backups, []);
    }
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);

    const before = treeSnapshot(project);
    result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Summary: 0 create, 0 overwrite, 25 unchanged, 0 backup, 0 conflict/);
    assert.match(result.stdout, /Result: already up to date; no files were changed\./);
    assert.doesNotMatch(result.stdout, /receipt\s+write/);
    assert.deepEqual([...treeSnapshot(project)], [...before]);
  } finally {
    cleanup(tmp);
  }
});

test('installer uses a target-scoped lock file, releases it, and refuses a stale corrupt lock', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    const { preload, recordPath } = writeLockProbePreload(tmp);

    let result = runInstaller(['--project', project], {
      nodeArgs: [`--import=${preload}`],
      env: { ...process.env, KIT_LOCK_RECORD: recordPath },
    });
    assert.equal(result.status, 0, result.output);
    const lockPath = fs.readFileSync(recordPath, 'utf8').trim();
    assert.equal(path.dirname(lockPath), fs.realpathSync(project));
    assert.match(path.basename(lockPath), /^\.opencode-kit-[a-f0-9]{32}\.install\.lock$/);
    assert.equal(fs.existsSync(lockPath), false, 'lock file must be released after install');

    fs.writeFileSync(lockPath, 'not a lock payload\n');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, past, past);
    const before = treeSnapshot(project);
    result = runInstaller(['--project', project]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /installer lock is ambiguous or corrupt/);
    assert.match(result.output, /refusing to reclaim it/);
    assert.equal(fs.existsSync(lockPath), true, 'ambiguous lock must not be reclaimed');
    assert.deepEqual([...treeSnapshot(project)], [...before]);
  } finally {
    cleanup(tmp);
  }
});

test('installer refuses unmanaged destination collisions without writing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    const existing = path.join(project, '.opencode', 'agents', 'kit-worker.md');
    fs.mkdirSync(path.dirname(existing), { recursive: true });
    fs.writeFileSync(existing, '# custom agent\n');
    const before = treeSnapshot(project);

    const result = runInstaller(['--project', project]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.stdout, /conflict\s+agents\/kit-worker\.md \(existing unmanaged file; refusing to overwrite\)/);
    assert.match(result.stdout, /Summary: 24 create, 0 overwrite, 0 unchanged, 0 backup, 1 conflict/);
    assert.match(result.stdout, /Result: conflicts detected; nothing was written\./);
    assert.deepEqual([...treeSnapshot(project)], [...before]);
    assert.equal(fs.readFileSync(existing, 'utf8'), '# custom agent\n');
    assert.equal(fs.existsSync(receiptPath(project)), false);
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);
    assert.deepEqual(
      walkFiles(path.join(project, '.opencode')).map((file) => file.rel),
      ['agents/kit-worker.md'],
    );
  } finally {
    cleanup(tmp);
  }
});

test('reinstall backs up a modified managed file and uninstall restores it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    let result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);

    const installedWorker = path.join(project, '.opencode', 'agents', 'kit-worker.md');
    const original = fs.readFileSync(installedWorker);
    const localEdit = `${original.toString('utf8')}\n<!-- local customization -->\n`;
    fs.writeFileSync(installedWorker, localEdit);

    result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /backup\s+agents\/kit-worker\.md ->/);
    assert.match(result.stdout, /overwrite\s+agents\/kit-worker\.md/);
    assert.match(result.stdout, /Summary: 0 create, 1 overwrite, 24 unchanged, 1 backup, 0 conflict/);
    assert.match(result.stdout, /Result: install complete\./);
    assert.deepEqual(fs.readFileSync(installedWorker), original);

    const backupPath = path.join(project, '.opencode-backups', 'agents', 'kit-worker.md');
    assert.equal(fs.readFileSync(backupPath, 'utf8'), localEdit);
    const receipt = JSON.parse(fs.readFileSync(receiptPath(project), 'utf8'));
    const entry = receipt.files['agents/kit-worker.md'];
    assert.equal(entry.sha256, MANIFEST_BY_DEST.get('agents/kit-worker.md').sha256);
    assert.equal(entry.backup, 'agents/kit-worker.md');
    assert.equal(entry.backupSha256, sha256(Buffer.from(localEdit, 'utf8')));
    assert.equal(Number.isInteger(entry.backupMode), true);
    assert.deepEqual(entry.backups, [{
      path: 'agents/kit-worker.md',
      sha256: entry.backupSha256,
      mode: entry.backupMode,
    }]);
    assert.equal(receipt.files['agents/kit-planner.md'].backup, null);
    assert.deepEqual(receipt.files['agents/kit-planner.md'].backups, []);
    assert.equal(receipt.files['agents/kit-planner.md'].backupMode, null);

    result = runInstaller(['--project', project, '--uninstall']);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /restore\s+agents\/kit-worker\.md \(from /);
    assert.match(result.stdout, /Summary: 1 restore, 24 remove, 0 missing, 0 conflict/);
    assert.match(result.stdout, /Result: uninstall complete\./);
    assert.equal(fs.readFileSync(installedWorker, 'utf8'), localEdit);
    assert.deepEqual(
      walkFiles(path.join(project, '.opencode')).map((file) => file.rel),
      ['agents/kit-worker.md'],
    );
    assert.equal(fs.readFileSync(backupPath, 'utf8'), localEdit, 'uninstall retains backup history');
    assert.deepEqual(
      walkFiles(path.join(project, '.opencode-backups')).map((file) => file.rel),
      ['agents/kit-worker.md'],
    );
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), true);
    assert.equal(fs.existsSync(path.join(project, '.opencode-receipts')), false);
  } finally {
    cleanup(tmp);
  }
});

test('two updates preserve the first customization backup and uninstall restores the latest', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    let result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);

    const installedWorker = path.join(project, '.opencode', 'agents', 'kit-worker.md');
    const installedPayload = fs.readFileSync(installedWorker);
    const firstCustomization = `${installedPayload.toString('utf8')}\n<!-- first customization -->\n`;
    fs.writeFileSync(installedWorker, firstCustomization);

    result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /backup\s+agents\/kit-worker\.md -> /);
    assert.match(result.stdout, /Summary: 0 create, 1 overwrite, 24 unchanged, 1 backup, 0 conflict/);
    assert.deepEqual(fs.readFileSync(installedWorker), installedPayload);

    const backupPath = path.join(project, '.opencode-backups', 'agents', 'kit-worker.md');
    assert.equal(fs.readFileSync(backupPath, 'utf8'), firstCustomization);
    let receipt = JSON.parse(fs.readFileSync(receiptPath(project), 'utf8'));
    let entry = receipt.files['agents/kit-worker.md'];
    assert.deepEqual(entry.backups.map((item) => item.path), ['agents/kit-worker.md']);
    assert.equal(entry.backups[0].sha256, sha256(Buffer.from(firstCustomization, 'utf8')));
    assert.equal(entry.backup, 'agents/kit-worker.md');
    assert.equal(entry.backupSha256, entry.backups[0].sha256);
    assert.equal(entry.backupMode, entry.backups[0].mode);

    const secondCustomization = `${installedPayload.toString('utf8')}\n<!-- second customization is latest -->\n`;
    fs.writeFileSync(installedWorker, secondCustomization);
    result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /backup\s+agents\/kit-worker\.md -> .*kit-worker\.md\.kit-backup-2/);
    assert.match(result.stdout, /overwrite\s+agents\/kit-worker\.md/);
    assert.match(result.stdout, /Summary: 0 create, 1 overwrite, 24 unchanged, 1 backup, 0 conflict/);
    assert.deepEqual(fs.readFileSync(installedWorker), installedPayload);

    assert.equal(fs.readFileSync(backupPath, 'utf8'), firstCustomization, 'original backup must not be overwritten');
    const secondBackupPath = path.join(
      project,
      '.opencode-backups',
      'agents',
      'kit-worker.md.kit-backup-2',
    );
    assert.equal(fs.readFileSync(secondBackupPath, 'utf8'), secondCustomization);

    receipt = JSON.parse(fs.readFileSync(receiptPath(project), 'utf8'));
    entry = receipt.files['agents/kit-worker.md'];
    assert.deepEqual(entry.backups.map((item) => item.path), [
      'agents/kit-worker.md',
      'agents/kit-worker.md.kit-backup-2',
    ]);
    assert.equal(entry.backups[0].sha256, sha256(Buffer.from(firstCustomization, 'utf8')));
    assert.equal(entry.backups[1].sha256, sha256(Buffer.from(secondCustomization, 'utf8')));
    assert.equal(entry.backup, 'agents/kit-worker.md.kit-backup-2');
    assert.equal(entry.backupSha256, entry.backups[1].sha256);
    assert.equal(entry.backupMode, entry.backups[1].mode);
    assert.equal(Number.isInteger(entry.backupMode), true);

    result = runInstaller(['--project', project, '--uninstall']);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /restore\s+agents\/kit-worker\.md \(from .*kit-worker\.md\.kit-backup-2\)/);
    assert.match(result.stdout, /Summary: 1 restore, 24 remove, 0 missing, 0 conflict/);
    assert.match(result.stdout, /Result: uninstall complete\./);
    assert.equal(fs.readFileSync(installedWorker, 'utf8'), secondCustomization);
    assert.deepEqual(
      walkFiles(path.join(project, '.opencode')).map((file) => file.rel),
      ['agents/kit-worker.md'],
    );
    assert.equal(fs.readFileSync(backupPath, 'utf8'), firstCustomization, 'older backup is retained');
    assert.equal(fs.readFileSync(secondBackupPath, 'utf8'), secondCustomization, 'latest backup is retained');
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), true);
    assert.equal(fs.existsSync(path.join(project, '.opencode-receipts')), false);
  } finally {
    cleanup(tmp);
  }
});

test('legacy receipt without backup history restores with restrictive fallback mode', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    let result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);

    const installedWorker = path.join(project, '.opencode', 'agents', 'kit-worker.md');
    const installedPayload = fs.readFileSync(installedWorker);
    const customization = `${installedPayload.toString('utf8')}\n<!-- legacy receipt customization -->\n`;
    fs.writeFileSync(installedWorker, customization);
    result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);
    const backupPath = path.join(project, '.opencode-backups', 'agents', 'kit-worker.md');
    assert.equal(fs.readFileSync(backupPath, 'utf8'), customization);

    const receiptFile = receiptPath(project);
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    const current = receipt.files['agents/kit-worker.md'];
    receipt.files['agents/kit-worker.md'] = {
      source: current.source,
      sha256: current.sha256,
      backup: current.backup,
      backupSha256: current.backupSha256,
    };
    fs.writeFileSync(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);

    result = runInstaller(['--project', project, '--uninstall']);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /restore\s+agents\/kit-worker\.md \(from /);
    assert.match(result.stdout, /Summary: 1 restore, 24 remove, 0 missing, 0 conflict/);
    assert.equal(fs.readFileSync(installedWorker, 'utf8'), customization);
    if (process.platform !== 'win32') {
      const mode = fs.lstatSync(installedWorker).mode & 0o777;
      assert.equal(mode, 0o600, 'legacy receipt restores with the 0600 fallback mode');
    }
    assert.equal(fs.readFileSync(backupPath, 'utf8'), customization, 'uninstall retains backup history');
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), true);
    assert.equal(fs.existsSync(path.join(project, '.opencode-receipts')), false);
  } finally {
    cleanup(tmp);
  }
});

test('uninstall refuses to remove a locally modified managed file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    let result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);

    const skillPath = path.join(project, '.opencode', 'skills', 'kit-ui-feature', 'SKILL.md');
    fs.appendFileSync(skillPath, '\nlocal edit\n');
    const before = treeSnapshot(project);

    result = runInstaller(['--project', project, '--uninstall']);
    assert.equal(result.status, 1, result.output);
    assert.match(
      result.stdout,
      /conflict\s+skills\/kit-ui-feature\/SKILL\.md \(locally modified since install; refusing to remove or restore over it\)/,
    );
    assert.match(result.stdout, /Summary: 0 restore, 24 remove, 0 missing, 1 conflict/);
    assert.match(result.stdout, /Result: conflicts detected; nothing was changed\./);
    assert.deepEqual([...treeSnapshot(project)], [...before]);
    assert.match(fs.readFileSync(skillPath, 'utf8'), /local edit/);
    assert.ok(fs.existsSync(receiptPath(project)));
  } finally {
    cleanup(tmp);
  }
});

test('project installs work with absolute, relative, and spaced paths', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const absProject = path.join(tmp, 'Absolute Project With Spaces');
    fs.mkdirSync(absProject, { recursive: true });
    let result = runInstaller(['--project', absProject]);
    assert.equal(result.status, 0, result.output);
    assert.equal(walkFiles(path.join(absProject, '.opencode')).length, 25);
    assert.ok(fs.existsSync(receiptPath(absProject)));

    const parent = path.join(tmp, 'relative parent');
    const relName = 'Relative Project With Spaces';
    fs.mkdirSync(path.join(parent, relName), { recursive: true });
    result = runInstaller(['--project', `./${relName}`], { cwd: parent });
    assert.equal(result.status, 0, result.output);
    const relProject = path.join(parent, relName);
    assert.equal(walkFiles(path.join(relProject, '.opencode')).length, 25);
    assert.ok(fs.existsSync(receiptPath(relProject)));
    const receipt = JSON.parse(fs.readFileSync(receiptPath(relProject), 'utf8'));
    assert.equal(receipt.scope, 'project');
    assert.equal(Object.keys(receipt.files).length, 25);
  } finally {
    cleanup(tmp);
  }
});

test('global install honors isolated XDG_CONFIG_HOME without touching home', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const xdg = path.join(tmp, 'xdg config home');
    const home = path.join(tmp, 'isolated home');
    fs.mkdirSync(home);
    const env = { ...process.env, XDG_CONFIG_HOME: xdg, HOME: home, USERPROFILE: home };

    let result = runInstaller(['--global', '--dry-run'], { env });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Scope: global/);
    assert.match(result.stdout, /Summary: 25 create, 0 overwrite, 0 unchanged, 0 backup, 0 conflict/);
    assert.match(result.stdout, /Result: dry run complete; no files were changed\./);
    assert.equal(fs.existsSync(xdg), false);
    assert.deepEqual(walkFiles(home), []);

    result = runInstaller(['--global'], { env });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Summary: 25 create, 0 overwrite, 0 unchanged, 0 backup, 0 conflict/);
    assert.equal(walkFiles(path.join(xdg, 'opencode')).length, 25);
    const receiptFile = path.join(xdg, 'opencode-receipts', 'install-receipt.json');
    assert.ok(fs.existsSync(receiptFile));
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    assert.equal(receipt.scope, 'global');
    assert.equal(Object.keys(receipt.files).length, 25);
    assert.deepEqual(walkFiles(home), []);
    assert.equal(fs.existsSync(path.join(xdg, 'opencode-backups')), false);

    result = runInstaller(['--global'], { env });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Summary: 0 create, 0 overwrite, 25 unchanged, 0 backup, 0 conflict/);

    result = runInstaller(['--global', '--uninstall'], { env });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Summary: 0 restore, 25 remove, 0 missing, 0 conflict/);
    assert.equal(fs.existsSync(path.join(xdg, 'opencode')), false);
    assert.equal(fs.existsSync(path.join(xdg, 'opencode-receipts')), false);
    assert.deepEqual(walkFiles(home), []);
  } finally {
    cleanup(tmp);
  }
});

test('installer rejects symlink or junction paths without following them', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    const external = path.join(tmp, 'external');
    fs.mkdirSync(project);
    fs.mkdirSync(external);
    const opencode = path.join(project, '.opencode');
    fs.mkdirSync(opencode);
    const linkPath = path.join(opencode, 'skills');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      fs.symlinkSync(external, linkPath, linkType);
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL', 'UNKNOWN'].includes(error.code)) {
        t.skip(`cannot create a directory link on this platform: ${error.code}`);
        return;
      }
      throw error;
    }

    const result = runInstaller(['--project', project]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /refusing symlink or junction/);
    assert.match(result.output, /skills/);
    assert.deepEqual(walkFiles(external), []);
    assert.equal(fs.existsSync(path.join(opencode, 'agents')), false);
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);
    assert.equal(fs.existsSync(path.join(project, '.opencode-receipts')), false);
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
  } finally {
    cleanup(tmp);
  }
});

test('installer rolls back a backup when replacing a read-only managed file fails', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const probeDir = path.join(tmp, 'rename probe');
    fs.mkdirSync(probeDir);
    const probeTarget = path.join(probeDir, 'target');
    const probeTmp = path.join(probeDir, 'tmp');
    fs.writeFileSync(probeTarget, 'old');
    fs.writeFileSync(probeTmp, 'new');
    fs.chmodSync(probeTarget, 0o444);
    let renameBlocked = false;
    try {
      fs.renameSync(probeTmp, probeTarget);
    } catch {
      renameBlocked = true;
    }
    fs.chmodSync(probeTarget, 0o644);
    if (!renameBlocked) {
      t.skip('this filesystem allows replacing a read-only file by rename');
      return;
    }

    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    let result = runInstaller(['--project', project]);
    assert.equal(result.status, 0, result.output);

    const installedWorker = path.join(project, '.opencode', 'agents', 'kit-worker.md');
    const original = fs.readFileSync(installedWorker);
    const localEdit = `${original.toString('utf8')}\n<!-- local edit before rollback -->\n`;
    fs.writeFileSync(installedWorker, localEdit);
    fs.chmodSync(installedWorker, 0o444);
    const before = treeSnapshot(project);

    result = runInstaller(['--project', project]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.stdout, /Summary: 0 create, 1 overwrite, 24 unchanged, 1 backup, 0 conflict/);
    assert.match(result.output, /rollback completed/);
    assert.match(result.output, /write failed/);
    assert.equal(fs.readFileSync(installedWorker, 'utf8'), localEdit);
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);
    assert.equal(fs.existsSync(receiptPath(project)), true);
    assert.equal(walkFiles(project).some((file) => file.rel.includes('.kit-tmp-')), false);
    assert.deepEqual([...treeSnapshot(project)], [...before]);
    fs.chmodSync(installedWorker, 0o644);
  } finally {
    cleanup(tmp);
  }
});

test('installer rolls back completed writes when a later write fails', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    const readOnlyDir = path.join(project, '.opencode', 'skills', 'kit-acceptance-check');
    fs.mkdirSync(readOnlyDir, { recursive: true });
    fs.chmodSync(readOnlyDir, 0o555);

    let enforced = false;
    try {
      const probe = path.join(readOnlyDir, '.write-probe');
      fs.writeFileSync(probe, 'probe');
      fs.unlinkSync(probe);
    } catch {
      enforced = true;
    }
    if (!enforced) {
      fs.chmodSync(readOnlyDir, 0o755);
      t.skip('filesystem does not enforce read-only directory permissions for this user');
      return;
    }

    const result = runInstaller(['--project', project]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /rollback completed/);
    assert.match(result.output, /write failed|EACCES|EPERM|permission denied/i);
    assert.equal(fs.existsSync(path.join(project, '.opencode', 'agents')), false);
    assert.deepEqual(walkFiles(path.join(project, '.opencode')), []);
    assert.equal(fs.existsSync(readOnlyDir), true);
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);
    assert.equal(fs.existsSync(path.join(project, '.opencode-receipts')), false);
    assert.equal(walkFiles(project).some((file) => file.rel.includes('.kit-tmp-')), false);
  } finally {
    cleanup(tmp);
  }
});

test('installer refuses a destination that appeared after planning and rolls back', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);

    // Ops run in sorted manifest-destination order. The trigger fires on an
    // early exclusive create and injects a later destination, so the later op
    // must fail revalidation and roll back every write before it.
    const triggerDest = 'agents/kit-worker.md';
    const targetDest = 'skills/kit-ui-feature/references/ui-patterns.md';
    const triggerIndex = EXPECTED_DESTINATIONS.indexOf(triggerDest);
    const targetIndex = EXPECTED_DESTINATIONS.indexOf(targetDest);
    assert.ok(triggerIndex !== -1 && targetIndex !== -1);
    assert.ok(triggerIndex < targetIndex, 'trigger destination must be planned before the target');

    const targetPath = path.join(project, '.opencode', ...targetDest.split('/'));
    const preload = writeRacePreload(tmp);
    const env = {
      ...process.env,
      KIT_RACE_TRIGGER: path.basename(triggerDest),
      KIT_RACE_TARGET: targetPath,
      KIT_RACE_MODE: 'revalidate',
    };
    const result = runInstaller(['--project', project], {
      nodeArgs: [`--import=${preload}`],
      env,
    });

    assert.equal(result.status, 1, result.output);
    assert.match(
      result.output,
      /refusing to overwrite skills\/kit-ui-feature\/references\/ui-patterns\.md: a path appeared after planning/,
    );
    assert.match(result.output, /rollback completed/);
    assert.doesNotMatch(result.output, /installer lock/);
    assert.equal(fs.readFileSync(targetPath, 'utf8'), 'unplanned file\n');
    assert.deepEqual(
      walkFiles(path.join(project, '.opencode')).map((file) => file.rel),
      [targetDest],
    );
    assert.equal(fs.existsSync(receiptPath(project)), false);
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);
    assert.equal(walkFiles(project).some((file) => file.rel.includes('.kit-tmp-')), false);
  } finally {
    cleanup(tmp);
  }
});

test('installer preserves a destination created exclusively during the write', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-install-'));
  try {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(project);

    // The preload creates the exact path the installer is about to open with
    // 'wx'. The exclusive create must fail without clobbering the new file,
    // and the failure must roll back the directories it created.
    const triggerDest = 'agents/kit-big-orchestrator.md';
    assert.equal(EXPECTED_DESTINATIONS[0], triggerDest, 'trigger must be the first planned write');
    const triggerPath = path.join(project, '.opencode', ...triggerDest.split('/'));
    const preload = writeRacePreload(tmp);
    const env = {
      ...process.env,
      KIT_RACE_TRIGGER: path.basename(triggerDest),
      KIT_RACE_MODE: 'exclusive',
    };
    const result = runInstaller(['--project', project], {
      nodeArgs: [`--import=${preload}`],
      env,
    });

    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /write failed: refusing to overwrite existing path: .*kit-big-orchestrator\.md/);
    assert.match(result.output, /rollback completed/);
    assert.doesNotMatch(result.output, /installer lock/);
    assert.equal(fs.readFileSync(triggerPath, 'utf8'), 'unplanned first destination\n');
    assert.deepEqual(
      walkFiles(path.join(project, '.opencode')).map((file) => file.rel),
      [triggerDest],
    );
    assert.equal(fs.existsSync(receiptPath(project)), false);
    assert.equal(fs.existsSync(path.join(project, '.opencode-backups')), false);
    assert.equal(walkFiles(project).some((file) => file.rel.includes('.kit-tmp-')), false);
  } finally {
    cleanup(tmp);
  }
});
