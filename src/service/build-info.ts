// Which copy of Studio is running: its folder, branch and commit. Shown at start and in the
// interface, so the owner can check that a desktop shortcut opens the checkout they expect and
// not an older one. git runs with a fixed argument list, no shell, and a short timeout.
import { spawnSync } from 'node:child_process';

export interface BuildInfo { folder: string; branch: string; commit: string; changedFiles: number | null }

export function buildInfo(repoRoot: string, git = 'git'): BuildInfo {
  const run = (args: string[]): string | null => {
    try {
      const r = spawnSync(git, ['-C', repoRoot, ...args], { encoding: 'utf8', shell: false, timeout: 3000, windowsHide: true });
      return r.status === 0 ? r.stdout.trim() : null;
    } catch { return null; }
  };
  const commit = run(['rev-parse', '--short=10', 'HEAD']);
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = run(['status', '--porcelain', '--untracked-files=no']);
  return {
    folder: repoRoot,
    branch: branch === null ? 'unknown' : branch === 'HEAD' ? 'detached' : branch,
    commit: commit ?? 'unknown (not a git checkout, or git not found)',
    changedFiles: status === null ? null : status.split('\n').filter(Boolean).length,
  };
}

export function describeBuild(b: BuildInfo): string {
  const changed = b.changedFiles ? `, ${b.changedFiles} file(s) changed locally` : '';
  return `${b.folder} (branch ${b.branch}, commit ${b.commit}${changed})`;
}
