#!/usr/bin/env node
// scripts/next-version.mjs
//
// Reports the version release-please would release next, in a repository that
// uses release-please as a version *calculator* only: no release PRs, no
// manifest-bumping bot commit. Tags are the sole version record.
//
// Why not `release-please release-pr --dry-run`: it wants a branch that already
// carries the previous manifest state, and its dry-run output is prose. This
// calls the same library the action bundles (pinned in devDependencies) with a
// Scm adapter that answers file reads from the working tree, commits/tags from
// `git`, and feeds the manifest a value synthesized from the newest vX.Y.Z tag.
// The computed version therefore always derives from the tag ladder plus the
// conventional commits landed since the last release.
//
// Usage:
//   node scripts/next-version.mjs                      # prints the version when a release is due
//   node scripts/next-version.mjs --json
//   node scripts/next-version.mjs --github-output      # version/current/release/reason
//   node scripts/next-version.mjs --notes-file out.md  # release notes for the computed version
//
// Exit codes: 0 = computed (a release may or may not be due), 1 = unexpected
// failure. "No release-worthy commits" is not a failure.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Manifest } = require('release-please/build/src/manifest.js');
const { FileNotFoundError, ConfigurationError } = require('release-please/build/src/errors/index.js');
const { setLogger } = require('release-please');

const CONFIG_FILE = 'release-please-config.json';
const MANIFEST_FILE = '.release-please-manifest.json';
const PKG_FILE = 'package.json';
const DEFAULT_INITIAL_VERSION = '0.1.0';

const argv = new Set(process.argv.slice(2));
const asJson = argv.has('--json');
const toGithubOutput = argv.has('--github-output');
const verbose = argv.has('--verbose');
const notesFileArg = process.argv.indexOf('--notes-file');
const notesFile = notesFileArg === -1 ? null : process.argv[notesFileArg + 1];

if (!verbose) {
  const silent = {
    info() {}, warn() {}, debug() {}, trace() {},
    error: (...args) => console.error(...args),
    child() { return silent; },
  };
  setLogger(silent);
}

function git(args, { quiet = false } = {}) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // Probes (e.g. "is there an origin remote?") must not print git's own
    // complaint to stderr; stdout must stay machine-readable.
    stdio: quiet ? ['ignore', 'pipe', 'ignore'] : ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Semantic-ish comparison good enough for release tags: numeric triplets, with
// a prerelease suffix sorting below its release.
function compareVersions(a, b) {
  const [ac, ap = ''] = String(a).split(/-(.*)/s);
  const [bc, bp = ''] = String(b).split(/-(.*)/s);
  const pa = ac.split('.').map(Number);
  const pb = bc.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (ap === bp) return 0;
  if (!ap) return 1;
  if (!bp) return -1;
  return ap > bp ? 1 : -1;
}

// release-please needs only a handful of Scm methods for a single-package,
// non-glob manifest. Everything is answered from the local checkout.
class LocalScm {
  constructor(cwd, { owner, repo, branch, manifest }) {
    this.cwd = cwd;
    this.manifest = manifest;
    this.repository = { owner, repo, defaultBranch: branch };
  }

  async getFileContentsOnBranch(file) {
    const rel = path.normalize(file);
    // The manifest is synthesized from tags; it is intentionally not tracked.
    if (rel === MANIFEST_FILE) {
      const text = `${JSON.stringify(this.manifest, null, 2)}\n`;
      return { content: Buffer.from(text).toString('base64'), parsedContent: text, sha: 'synthetic', mode: '100644' };
    }
    const abs = path.join(this.cwd, rel);
    if (!existsSync(abs)) throw new FileNotFoundError(rel);
    const text = readFileSync(abs, 'utf8');
    return { content: Buffer.from(text).toString('base64'), parsedContent: text, sha: git(['hash-object', '--', rel]), mode: '100644' };
  }
  async getFileContents(file) { return this.getFileContentsOnBranch(file); }
  async getFileJson(file) { return JSON.parse((await this.getFileContentsOnBranch(file)).parsedContent); }
  async findFilesByGlob() { return []; }
  async findFilesByGlobAndRef() { return []; }
  async findFilesByExtension() { return []; }
  async findFilesByExtensionAndRef() { return []; }
  async findFilesByFilename() { return []; }
  async findFilesByFilenameAndRef() { return []; }

  async *tagIterator() {
    for (const name of git(['tag', '--list']).split('\n').filter(Boolean)) {
      yield { name, sha: git(['rev-list', '-n', '1', name]) };
    }
  }

  async *releaseIterator() {
    // Manifest filters tags by component/path itself; only skip names that
    // cannot be a version tag at all (sliding vX / vX.Y aliases included).
    for await (const tag of this.tagIterator()) {
      if (!/^v\d+\.\d+\.\d+/.test(tag.name)) continue;
      yield { id: 0, tagName: tag.name, name: tag.name, sha: tag.sha, notes: '', url: '' };
    }
  }

  async *mergeCommitIterator(_branch, options = {}) {
    const sep = '\x1f';
    const rec = '\x1e';
    // --topo-order is required: Manifest stops iterating as soon as it reaches
    // the release commit, so no ancestor may be listed before a descendant.
    // Git's default commit-date ordering can put a same-second commit (or the
    // second parent of a merge) after the release commit, dropping it silently.
    const args = ['log', 'HEAD', '--topo-order', `--format=%H${sep}%an${sep}%ae${sep}%B${rec}`];
    if (options.maxResults) args.push('-n', String(options.maxResults));
    let out = '';
    try { out = git(args); } catch { return; }
    for (const block of out.split(rec)) {
      const text = block.trim();
      if (!text) continue;
      const [sha, name, email, ...rest] = text.split(sep);
      if (!sha) continue;
      yield { sha, message: rest.join(sep).trim(), files: [], pullRequest: undefined, author: { name, email } };
    }
  }
}

function targetBranch() {
  if (process.env.GITHUB_BASE_REF) return process.env.GITHUB_BASE_REF;            // pull_request
  if (process.env.GITHUB_REF_TYPE === 'branch') return process.env.GITHUB_REF_NAME; // push
  return 'main';
}

function repoSlug() {
  if (process.env.GITHUB_REPOSITORY) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
    return { owner, repo };
  }
  try {
    const url = git(['remote', 'get-url', 'origin'], { quiet: true });
    const m = url.match(/[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/);
    if (m) return { owner: m[1], repo: m[2] };
  } catch { /* no remote in a scratch clone */ }
  const base = path.basename(process.cwd());
  return { owner: 'rosteroni', repo: base };
}

function packageVersion() {
  try { return readJson(PKG_FILE).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

// Only full releases count: sliding aliases (v1, v1.4) are moved by the release
// workflow and must never be read as a release version.
function versionTags() {
  let tags = [];
  try { tags = git(['tag', '--list', 'v*']).split('\n').filter(Boolean); } catch { return []; }
  return tags
    .map((tag) => tag.replace(/^v/, ''))
    .filter((version) => /^\d+\.\d+\.\d+([-+].*)?$/.test(version));
}

function latestReleasedVersion() {
  const versions = versionTags();
  if (versions.length === 0) return null;
  return versions.sort(compareVersions).at(-1);
}

function initialVersion() {
  try {
    const config = readJson(CONFIG_FILE);
    return config.packages?.['.']?.['initial-version'] ?? config['initial-version'] ?? DEFAULT_INITIAL_VERSION;
  } catch { return DEFAULT_INITIAL_VERSION; }
}

function emit(result) {
  if (notesFile && result.notes) writeFileSync(notesFile, `${result.notes.trim()}\n`);
  if (toGithubOutput && process.env.GITHUB_OUTPUT) {
    const lines = [
      `version=${result.version}`,
      `current=${result.current}`,
      `release=${result.release}`,
      `preview=${result.preview}`,
      `reason=${String(result.reason).replace(/\r?\n/g, ' ')}`,
    ];
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ...result, notes: undefined }, null, 2)}\n`);
  } else if (result.release) {
    process.stdout.write(`${result.version}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = [
      '## Next version',
      '',
      `- computed version: \`${result.version}\``,
      `- last released: \`${result.current}\``,
      `- release due: ${result.release ? 'yes' : 'no'}`,
      `- source: ${result.reason}`,
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${rows.join('\n')}\n\n`);
  }
}

const current = packageVersion();

if (!existsSync(CONFIG_FILE)) {
  emit({
    version: current,
    current,
    release: false,
    preview: false,
    reason: 'release-please is not configured in this tree',
  });
  process.exit(0);
}

const bootstrapVersion = initialVersion();
const released = latestReleasedVersion();

// First release: ship the configured initial version as-is. Asking
// release-please here returns a bump of the initial version (it treats an
// untagged version as a bootstrap commit range), which would publish 0.1.1.
if (!released) {
  emit({
    version: bootstrapVersion,
    current: bootstrapVersion,
    release: true,
    preview: true,
    reason: `bootstrap: no vX.Y.Z tag yet, releasing initial-version ${bootstrapVersion}`,
    notes: `## ${bootstrapVersion}\n\nInitial release.\n`,
  });
  process.exit(0);
}

const branch = targetBranch();
const { owner, repo } = repoSlug();
const scm = new LocalScm(process.cwd(), { owner, repo, branch, manifest: { '.': released } });

try {
  const manifest = await Manifest.fromManifest(scm, branch);
  const prs = await manifest.buildPullRequests();
  const pr = prs.find((candidate) => candidate.version);

  if (!pr) {
    emit({
      version: released,
      current: released,
      release: false,
      preview: true,
      reason: 'no release-worthy commits since the last release',
    });
  } else {
    let notes = '';
    try {
      notes = pr.body?.notes?.() ?? '';
      notes = notes.trim();
    } catch { /* notes are best-effort */ }
    emit({
      version: pr.version.toString(),
      current: released,
      release: true,
      preview: true,
      reason: pr.title.toString(),
      notes: notes || `## ${pr.version.toString()}\n`,
    });
  }
} catch (err) {
  const unconfigured =
    err instanceof FileNotFoundError ||
    (err instanceof ConfigurationError && /manifest/i.test(err.message));
  if (!unconfigured) throw err;
  emit({
    version: current,
    current,
    release: false,
    preview: false,
    reason: `release-please configuration incomplete: ${err.message}`,
  });
}
