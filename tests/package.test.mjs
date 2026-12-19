import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERIFY_SCRIPT = path.join(KIT_ROOT, 'scripts', 'verify-package.mjs');

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Best-effort cleanup in temp space.
  }
}

function runVerify(root, options = {}) {
  const args = [VERIFY_SCRIPT];
  if (root) args.push(root);
  const result = spawnSync(process.execPath, args, {
    cwd: KIT_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...(options.env || {}) },
  });
  if (result.error) throw result.error;
  return { ...result, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function copyKit(tmp, name = 'kit') {
  const dest = path.join(tmp, name);
  const skip = new Set(['.git', 'node_modules']);
  fs.cpSync(KIT_ROOT, dest, {
    recursive: true,
    filter: (source) => {
      // Node 20 on Windows passes \\?\-prefixed paths to cpSync filters.
      const rel = path.relative(path.toNamespacedPath(KIT_ROOT), path.toNamespacedPath(source));
      if (!rel) return true;
      const first = rel.split(path.sep)[0];
      return !skip.has(first);
    },
  });
  return dest;
}

function manifestPath(root) {
  return path.join(root, 'install-manifest.json');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function loadManifest(root) {
  return JSON.parse(fs.readFileSync(manifestPath(root), 'utf8'));
}

function saveManifest(root, manifest) {
  fs.writeFileSync(manifestPath(root), `${JSON.stringify(manifest, null, 2)}\n`);
}

function resyncManifest(root) {
  const manifest = loadManifest(root);
  for (const item of manifest.files) {
    if (typeof item.source !== 'string' || typeof item.destination !== 'string') continue;
    if (item.source !== `payload/${item.destination}`) continue;
    const abs = path.join(root, ...item.source.split('/'));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const bytes = fs.readFileSync(abs);
    item.sha256 = sha256(bytes);
    item.bytes = bytes.length;
  }
  saveManifest(root, manifest);
}

test('verify-package passes on the repository', () => {
  const result = runVerify();
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /verify-package: OK/);
  assert.equal(result.stderr, '');
});

test('verify-package fails on missing and extra payload files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    fs.rmSync(path.join(root, 'payload', 'agents', 'worker.md'));
    fs.rmSync(path.join(root, 'payload', 'skills', 'analytics-design', 'SKILL.md'));
    fs.writeFileSync(path.join(root, 'payload', 'skills', 'ui-feature', 'references', 'extra.md'), '# Extra\n');
    const result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /manifest lists file missing from payload: payload\/agents\/worker\.md/);
    assert.match(result.output, /manifest lists file missing from payload: payload\/skills\/analytics-design\/SKILL\.md/);
    assert.match(result.output, /required skill payload is missing: payload\/skills\/analytics-design\/SKILL\.md/);
    assert.match(result.output, /payload contains file not listed in install manifest: payload\/skills\/ui-feature\/references\/extra\.md/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package fails on manifest hash mismatch', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    const manifest = loadManifest(root);
    const entry = manifest.files.find((item) => item.destination === 'agents/worker.md');
    assert.ok(entry);
    entry.sha256 = `${entry.sha256[0] === '0' ? '1' : '0'}${entry.sha256.slice(1)}`;
    saveManifest(root, manifest);
    const result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /hash mismatch for payload\/agents\/worker\.md: manifest/);
    assert.doesNotMatch(result.output, /size mismatch/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package fails on manifest size mismatch', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    const manifest = loadManifest(root);
    const entry = manifest.files.find((item) => item.destination === 'agents/worker.md');
    assert.ok(entry);
    entry.bytes += 1;
    saveManifest(root, manifest);
    const result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /size mismatch for payload\/agents\/worker\.md: manifest/);
    assert.doesNotMatch(result.output, /hash mismatch/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package rejects unsafe manifest paths and provider destinations', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    const manifest = loadManifest(root);
    const escapeEntry = manifest.files.find((item) => item.destination === 'agents/big-orchestrator.md');
    assert.ok(escapeEntry);
    escapeEntry.destination = '../big-orchestrator.md';
    escapeEntry.source = 'payload/../big-orchestrator.md';
    const providerEntry = manifest.files.find((item) => item.destination === 'agents/orchestrator.md');
    assert.ok(providerEntry);
    providerEntry.destination = 'opencode.json';
    providerEntry.source = 'payload/opencode.json';
    saveManifest(root, manifest);
    const result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /unsafe or disallowed manifest destination "\.\.\/big-orchestrator\.md"/);
    assert.match(result.output, /contains unsafe path segment "\.\."/);
    assert.match(result.output, /unsafe or disallowed manifest destination "opencode\.json"/);
    assert.match(result.output, /outside the allowed kit locations \(agents\/ or skills\/\); provider and config files are out of scope/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package catches bad frontmatter, model pinning, and unresolved kit references', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    const agentPath = path.join(root, 'payload', 'agents', 'planner.md');
    const agentText = fs.readFileSync(agentPath, 'utf8');
    fs.writeFileSync(
      agentPath,
      agentText.replace('name: planner', 'name: not-planner\nmodel: openai/gpt-5'),
    );
    const uiSkillPath = path.join(root, 'payload', 'skills', 'ui-feature', 'SKILL.md');
    const uiSkillText = fs.readFileSync(uiSkillPath, 'utf8');
    fs.writeFileSync(
      uiSkillPath,
      uiSkillText.replace('name: ui-feature\n', 'name: ui-feature\nprovider: anthropic\n'),
    );
    const cacheSkillPath = path.join(root, 'payload', 'skills', 'cache-design', 'SKILL.md');
    fs.appendFileSync(cacheSkillPath, '\nLoad `missing-skill`.\n');
    resyncManifest(root);
    const result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /frontmatter name "not-planner" does not match expected "planner" in payload\/agents\/planner\.md/);
    assert.match(result.output, /non-portable frontmatter key "model" in payload\/agents\/planner\.md/);
    assert.match(result.output, /non-portable frontmatter key "provider" in payload\/skills\/ui-feature\/SKILL\.md/);
    assert.match(result.output, /unresolved skill reference "missing-skill" in payload\/skills\/cache-design\/SKILL\.md:\d+/);
    assert.doesNotMatch(result.output, /hash mismatch/);
    assert.doesNotMatch(result.output, /size mismatch/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package enforces read-only agent permission rules', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const plannerRel = ['payload', 'agents', 'planner.md'];
    const reviewerRel = ['payload', 'agents', 'reviewer.md'];
    const cases = [
      {
        name: 'default-deny must be first',
        file: plannerRel,
        mutate: (text) => text.replace(
          '  - action: "*"\n    resource: "*"\n    effect: deny',
          '  - action: "*"\n    resource: "*"\n    effect: allow',
        ),
        expected: [/first permission rule must be default deny/],
      },
      {
        name: 'disallowed write action',
        file: plannerRel,
        mutate: (text) => text.replace(
          '  - action: skill\n    resource: "*"\n    effect: allow\n---',
          '  - action: skill\n    resource: "*"\n    effect: allow\n  - action: edit\n    resource: "*"\n    effect: allow\n---',
        ),
        expected: [/disallowed permission action "edit"/],
      },
      {
        name: 'broad external directory',
        file: plannerRel,
        mutate: (text) => text.replace(
          'resource: "~/.config/opencode/skills/*/*"',
          'resource: "*"',
        ),
        expected: [
          /external_directory must be narrowly limited to "~\/\.config\/opencode\/skills\/\*\/\*"/,
          /missing narrow external_directory allow rule/,
        ],
      },
      {
        name: 'env ask before broad read allow',
        file: plannerRel,
        mutate: (text) => text.replace(
          '  - action: read\n    resource: "*"\n    effect: allow\n  - action: read\n    resource: "*.env"\n    effect: ask',
          '  - action: read\n    resource: "*.env"\n    effect: ask\n  - action: read\n    resource: "*"\n    effect: allow',
        ),
        expected: [/read permission for "\*\.env" must come after the broad read allow rule/],
      },
      {
        name: 'missing env ask rule',
        file: plannerRel,
        mutate: (text) => text.replace('  - action: read\n    resource: "*.env"\n    effect: ask\n', ''),
        expected: [/missing read ask rule for "\*\.env"/],
      },
      {
        name: 'env example must remain allowed',
        file: reviewerRel,
        mutate: (text) => text.replace(
          '  - action: read\n    resource: "*.env.example"\n    effect: allow',
          '  - action: read\n    resource: "*.env.example"\n    effect: ask',
        ),
        expected: [
          /read permission rule read "\*\.env\.example" -> ask is not part of the read-only policy/,
          /missing read allow rule for "\*\.env\.example"/,
        ],
      },
    ];

    cases.forEach((scenario, index) => {
      const root = copyKit(tmp, `case-${index}`);
      const target = path.join(root, ...scenario.file);
      const before = fs.readFileSync(target, 'utf8');
      const after = scenario.mutate(before);
      assert.notEqual(after, before, `${scenario.name} mutation must change the file`);
      fs.writeFileSync(target, after);
      resyncManifest(root);
      const result = runVerify(root);
      assert.notEqual(result.status, 0, `${scenario.name}: ${result.output}`);
      for (const pattern of scenario.expected) {
        assert.match(result.output, pattern, `${scenario.name}: ${result.output}`);
      }
      assert.doesNotMatch(result.output, /hash mismatch/, scenario.name);
      assert.doesNotMatch(result.output, /size mismatch/, scenario.name);
    });
  } finally {
    cleanup(tmp);
  }
});

test('verify-package flags BOM, replacement characters, private paths, emails, and secrets', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    const readmePath = path.join(root, 'README.md');
    const fakeEmail = `${'example-user'}${'@'}${'example.com'}`;
    const fakeWindowsPath = ['C:', 'Users', 'example-user', 'project'].join(String.fromCharCode(92));
    const fakePosixPath = `${'/home'}/${'example-user'}/project`;
    const fakeApiKey = `${'sk-'}${'proj-'}${'A'.repeat(24)}`;
    const fakeGithubToken = `${'ghp'}_${'B'.repeat(24)}`;
    const fakeAssignment = `${'OPENAI_API_KEY'}=${'a'.repeat(24)}`;
    const privateFixture = 'private-person';
    const addition = [
      '',
      '',
      `Contact: ${fakeEmail}`,
      `Windows copy: ${fakeWindowsPath}`,
      `POSIX copy: ${fakePosixPath}`,
      `Token: ${fakeApiKey}`,
      fakeAssignment,
      `Encoding: ${String.fromCharCode(0xfffd)}`,
      '',
    ].join('\n');
    const content = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`${fs.readFileSync(readmePath, 'utf8')}${addition}`, 'utf8'),
    ]);
    fs.writeFileSync(readmePath, content);

    fs.writeFileSync(path.join(root, 'tests', 'leak-fixture.txt'), `Owner: ${privateFixture}\n`);
    fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.github', 'workflows', 'leak-fixture.yml'),
      `name: leak\nvalue: ${fakeApiKey}\n`,
    );
    fs.writeFileSync(
      path.join(root, 'scripts', 'leak-fixture.mjs'),
      `export const token = '${fakeGithubToken}';\n`,
    );

    const result = runVerify(root, {
      env: {
        KIT_VERIFY_PRIVATE_TERMS: `${privateFixture}, secret-owner; example-corp`,
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /UTF-8 BOM present in README\.md/);
    assert.match(result.output, /replacement character \(U\+FFFD\) present in README\.md:\d+/);
    assert.match(result.output, /absolute Windows user profile path/);
    assert.match(result.output, /absolute POSIX home directory path/);
    assert.match(result.output, /possible email address in README\.md:\d+/);
    assert.match(result.output, /possible OpenAI\/Anthropic-style API key in README\.md:\d+/);
    assert.match(result.output, /possible hard-coded credential assignment in README\.md:\d+/);
    assert.match(result.output, /possible personal name or private identifier in tests\/leak-fixture\.txt:\d+/);
    assert.match(result.output, /possible OpenAI\/Anthropic-style API key in \.github\/workflows\/leak-fixture\.yml:\d+/);
    assert.match(result.output, /possible GitHub token in scripts\/leak-fixture\.mjs:\d+/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package rejects unexpected root entries and ignores .git metadata', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(
      path.join(root, '.git', 'HEAD'),
      `ref: refs/heads/main\n${'sk-'}${'proj-'}${'C'.repeat(24)}\n`,
    );
    let result = runVerify(root);
    assert.equal(result.status, 0, result.output);

    fs.writeFileSync(path.join(root, 'unexpected.txt'), 'unexpected root file\n');
    fs.mkdirSync(path.join(root, 'scratch'));
    fs.writeFileSync(path.join(root, 'scratch', 'notes.md'), '# Notes\n');

    result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /unexpected root entry: unexpected\.txt/);
    assert.match(result.output, /unexpected root entry: scratch/);
    assert.doesNotMatch(result.output, /unexpected root entry: \.git/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package allows public GitHub attribution and generic provider/model wording', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    const readmePath = path.join(root, 'README.md');
    fs.appendFileSync(
      readmePath,
      [
        '',
        'Repository: https://github.com/FlyingGrasss/opencode-orchestrator-kit',
        'Git remote: git@github.com:FlyingGrasss/opencode-orchestrator-kit.git',
        'Attribution: FlyingGrasss. Generic provider, model, key, and token words are policy documentation.',
        '',
      ].join('\n'),
    );
    fs.mkdirSync(path.join(root, '.github', 'notes'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.github', 'notes', 'attribution.txt'),
      'Copyright (c) 2026 FlyingGrasss\nhttps://github.com/FlyingGrasss/opencode-orchestrator-kit\n',
    );
    const result = runVerify(root);
    assert.equal(result.status, 0, result.output);
  } finally {
    cleanup(tmp);
  }
});

test('repository enforces LF line endings for payload files and manifest hashes', () => {
  const gitattributesPath = path.join(KIT_ROOT, '.gitattributes');
  assert.equal(fs.existsSync(gitattributesPath), true, '.gitattributes must exist');
  const gitattributesBytes = fs.readFileSync(gitattributesPath);
  assert.equal(gitattributesBytes.includes(0x0d), false, '.gitattributes must use LF');
  const rules = gitattributesBytes
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  assert.ok(rules.some((line) => /^\*\s+.*\beol=lf\b/.test(line)), 'global eol=lf rule required');
  assert.ok(rules.some((line) => /^payload\/\*\*\s+.*\beol=lf\b/.test(line)), 'payload/** LF rule required');

  const manifest = loadManifest(KIT_ROOT);
  assert.equal(manifest.files.length, 25);
  for (const item of manifest.files) {
    const bytes = fs.readFileSync(path.join(KIT_ROOT, ...item.source.split('/')));
    assert.equal(bytes.includes(0x0d), false, `${item.source} must be LF-only`);
    assert.equal(sha256(bytes), item.sha256, `${item.source} sha256 matches manifest`);
    assert.equal(bytes.length, item.bytes, `${item.source} bytes match manifest`);
  }
  let result = runVerify();
  assert.equal(result.status, 0, result.output);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    fs.rmSync(path.join(root, '.gitattributes'));
    result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /missing required file: \.gitattributes/);

    fs.writeFileSync(path.join(root, '.gitattributes'), gitattributesBytes);
    const target = path.join(root, 'payload', 'agents', 'worker.md');
    const crlf = fs.readFileSync(target, 'utf8').replace(/\n/g, '\r\n');
    fs.writeFileSync(target, crlf);
    resyncManifest(root);
    result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /payload file must use LF line endings: payload\/agents\/worker\.md/);
    assert.doesNotMatch(result.output, /hash mismatch/);
    assert.doesNotMatch(result.output, /size mismatch/);
  } finally {
    cleanup(tmp);
  }
});

test('verify-package rejects malformed JSON/JSONC and missing required files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-verify-'));
  try {
    const root = copyKit(tmp);
    fs.rmSync(path.join(root, 'LICENSE'));
    fs.rmSync(path.join(root, 'THIRD_PARTY_NOTICES.md'));
    fs.rmSync(path.join(root, '.gitattributes'));
    fs.writeFileSync(path.join(root, 'package.json'), '{ "name": ');
    fs.writeFileSync(
      path.join(root, 'examples', 'agent-models.opencode.jsonc'),
      '{\n  // broken example\n  "agents": { "orchestrator": }\n}\n',
    );
    let result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /missing required file: LICENSE/);
    assert.match(result.output, /missing required file: THIRD_PARTY_NOTICES\.md/);
    assert.match(result.output, /missing required file: \.gitattributes/);
    assert.match(result.output, /invalid JSON in package\.json/);
    assert.match(result.output, /invalid JSONC in examples\/agent-models\.opencode\.jsonc/);

    fs.writeFileSync(manifestPath(root), '{ "schemaVersion": 1, ');
    result = runVerify(root);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /invalid JSON in install-manifest\.json/);
  } finally {
    cleanup(tmp);
  }
});
