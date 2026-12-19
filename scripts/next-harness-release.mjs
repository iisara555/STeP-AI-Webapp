// Is there a newer published Desktop release (desktop-v* tag of STeP-AI-Harness) than the one the engine is pinned to?
//   node scripts/next-harness-release.mjs                  print what it found
//   node scripts/next-harness-release.mjs --github-output  also write newer/tag/sha/current for a workflow step
// Used by .github/workflows/harness-pin.yml, which opens the pin-bump PR (ADR 0001: only release tags may be pinned).
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** desktop-v0.6.65 → [0, 6, 65]; anything else (a pre-release, a typo) → undefined, never pinned automatically. */
export function versionOf(tag) {
  const m = /^desktop-v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return m ? m.slice(1).map(Number) : undefined;
}

export function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Releases from `git ls-remote --tags <url> 'refs/tags/desktop-v*'`, peeled to their commits, newest first. */
export function releases(lsRemote) {
  const byTag = new Map();
  for (const line of lsRemote.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref) continue;
    const peeled = ref.endsWith('^{}');
    const tag = ref.replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '');
    const version = versionOf(tag);
    if (!version) continue;
    // An annotated tag lists the tag object, then the commit as ^{}; keep the commit.
    if (peeled || !byTag.has(tag)) byTag.set(tag, { tag, sha, version });
  }
  return [...byTag.values()].sort((a, b) => compare(b.version, a.version));
}

/** The release to move to, if the newest one is newer than every release the pinned commit carries. */
export function nextRelease(list, pinnedSha) {
  const latest = list[0];
  const current = list.filter((r) => r.sha === pinnedSha).sort((a, b) => compare(b.version, a.version))[0];
  if (!latest) return { newer: false, current: current?.tag };
  if (current && compare(latest.version, current.version) <= 0) return { newer: false, current: current.tag };
  return { newer: true, current: current?.tag, tag: latest.tag, sha: latest.sha };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const pinned = git('ls-files', '--stage', 'harness').split(/\s+/)[1];
  const url = git('config', '-f', '.gitmodules', 'submodule.harness.url');
  const result = nextRelease(releases(git('ls-remote', '--tags', url, 'refs/tags/desktop-v*')), pinned);
  console.log(
    result.newer
      ? `มี Desktop ใหม่: ${result.tag} (${result.sha.slice(0, 7)}) ตอนนี้ pin ${result.current ?? pinned.slice(0, 7)}`
      : `pin ล่าสุดแล้ว: ${result.current ?? pinned.slice(0, 7)}`,
  );
  if (process.argv.includes('--github-output') && process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `newer=${result.newer}\ntag=${result.tag ?? ''}\nsha=${result.sha ?? ''}\ncurrent=${result.current ?? ''}\n`,
    );
}
