// Desktop app support (D-029): finding Chrome or Edge, opening Studio in an app window, and
// writing a desktop launcher. Everything that touches the machine is passed in, so the unit tests
// can check each platform with fake paths.
import { spawn, type ChildProcess } from 'node:child_process';
import { posix, win32 } from 'node:path';

export type Platform = 'win32' | 'darwin' | 'linux' | string;

export interface FindBrowserDeps {
  platform: Platform;
  env: Record<string, string | undefined>;
  home: string;
  exists: (path: string) => boolean;
}

/** Where Chrome and Edge are normally installed, in the order Studio tries them. */
export function browserCandidates({ platform, env, home }: Omit<FindBrowserDeps, 'exists'>): string[] {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((r): r is string => !!r);
    return [
      ...roots.map((r) => win32.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...roots.map((r) => win32.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ];
  }
  if (platform === 'darwin') {
    const apps = ['/Applications', posix.join(home, 'Applications')];
    return [
      ...apps.map((a) => posix.join(a, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')),
      ...apps.map((a) => posix.join(a, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')),
    ];
  }
  const dirs = (env.PATH ?? '').split(':').filter((d) => d.startsWith('/'));
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
  return names.flatMap((n) => dirs.map((d) => posix.join(d, n)));
}

/**
 * The browser to open the app window with. WS_BROWSER, if set, wins (it must be the full path of
 * an executable). Returns null if nothing is found, and Studio then prints the address as before.
 */
export function findBrowser(deps: FindBrowserDeps): string | null {
  const override = deps.env.WS_BROWSER?.trim();
  if (override) return deps.exists(override) ? override : null;
  return browserCandidates(deps).find((p) => deps.exists(p)) ?? null;
}

/** Arguments for the app window. Only the one-time launch address goes on the command line. */
export function appWindowArgs(launchUrl: string): string[] {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}\/#launch=[A-Za-z0-9_-]{43}$/.test(launchUrl)) throw new Error('Not a Studio launch address');
  return [`--app=${launchUrl}`];
}

/** Opens the app window without a shell, detached, so Studio does not wait for the browser. */
export function openAppWindow(browser: string, launchUrl: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  return new Promise((done) => {
    let child: ChildProcess;
    try {
      child = spawn(browser, appWindowArgs(launchUrl), { shell: false, detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      done({ ok: false, reason: (e as Error).message });
      return;
    }
    child.once('error', (e) => done({ ok: false, reason: e.message }));
    child.once('spawn', () => { child.unref(); done({ ok: true }); });
  });
}

// ------------------------------------------------------------------ launcher files

export interface Launcher { fileName: string; content: string; mode: number }

export interface LauncherInput {
  platform: Platform;
  /** The Node executable to run (process.execPath). */
  node: string;
  /** Studio's repository folder. */
  repoRoot: string;
  /** Also start Studio with agent access (D-033). */
  agents?: boolean;
}

/** Windows batch files: `%` must be doubled, even inside quotes. Paths can't contain `"`. */
export function cmdQuote(path: string): string {
  if (/["\r\n]/.test(path)) throw new Error('Path cannot be used in a Windows launcher');
  return `"${path.replace(/%/g, '%%')}"`;
}

/** POSIX shell single quotes: everything is literal except `'`, written as '\''. */
export function shQuote(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error('Path cannot be used in a launcher');
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * One argument of a desktop entry's Exec key, following the Desktop Entry Specification: quote
 * it, escape `"`, backtick, `$` and `\` inside the quotes, then apply the string escape for `\`
 * (so a literal backslash becomes four), and double `%` so it isn't read as a field code.
 */
export function desktopExecArg(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error('Path cannot be used in a launcher');
  const quoted = `"${value.replace(/[\\"`$]/g, (c) => `\\${c}`)}"`;
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}

/** A desktop entry string value (not Exec): only `\` and line breaks need escaping. */
export function desktopString(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error('Path cannot be used in a launcher');
  return value.replace(/\\/g, '\\\\');
}

export function launcherFor({ platform, node, repoRoot, agents }: LauncherInput): Launcher {
  const flags = agents ? '--app --agents' : '--app';
  if (platform === 'win32') {
    const main = win32.join(repoRoot, 'src', 'service', 'main.ts');
    const lines = [
      '@echo off',
      'chcp 65001 >nul',
      'title Website Studio',
      'rem Starts Website Studio and opens it in its own window. Keep this window open while you',
      'rem use Studio: closing it stops Studio and any dev server it started.',
      `cd /d ${cmdQuote(repoRoot)}`,
      `${cmdQuote(node)} ${cmdQuote(main)} ${flags}`,
      'echo.',
      'echo Website Studio has stopped. You can close this window.',
      'pause >nul',
      '',
    ];
    return { fileName: 'Website Studio.cmd', content: lines.join('\r\n'), mode: 0o644 };
  }
  const main = posix.join(repoRoot, 'src', 'service', 'main.ts');
  if (platform === 'darwin') {
    const lines = [
      '#!/bin/bash',
      '# Starts Website Studio and opens it in its own window. Keep this Terminal window open while',
      '# you use Studio: closing it stops Studio and any dev server it started.',
      `cd ${shQuote(repoRoot)} || exit 1`,
      `exec ${shQuote(node)} ${shQuote(main)} ${flags}`,
      '',
    ];
    return { fileName: 'Website Studio.command', content: lines.join('\n'), mode: 0o755 };
  }
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Website Studio',
    'Comment=Local visual editor for Astro sites. Keep the terminal open while you use it.',
    `Exec=${desktopExecArg(node)} ${desktopExecArg(main)} ${flags}`,
    `Path=${desktopString(repoRoot)}`,
    `Icon=${desktopString(posix.join(repoRoot, 'ui', 'public', 'icon-512.png'))}`,
    'Terminal=true',
    'Categories=Development;',
    '',
  ];
  return { fileName: 'website-studio.desktop', content: lines.join('\n'), mode: 0o755 };
}

// ------------------------------------------------------------------ the Desktop folder

/** Expands %NAME% the way Windows does for REG_EXPAND_SZ values. Unknown names are left as they are. */
export function expandWindowsEnv(value: string, env: Record<string, string | undefined>): string {
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
  return value.replace(/%([^%]+)%/g, (all, name: string) => lower.get(name.toLowerCase()) ?? all);
}

/** Reads the Desktop value from `reg query ... /v Desktop` output. */
export function parseRegDesktop(output: string): string | null {
  const m = /^\s*Desktop\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(output);
  return m ? m[1] : null;
}

/** Reads XDG_DESKTOP_DIR from ~/.config/user-dirs.dirs. */
export function parseXdgDesktop(text: string, home: string): string | null {
  const m = /^\s*XDG_DESKTOP_DIR\s*=\s*"([^"]*)"\s*$/m.exec(text);
  if (!m) return null;
  const v = m[1].replace(/^\$HOME(?=\/|$)/, home);
  return v.startsWith('/') ? v : null;
}

export interface DesktopDeps {
  platform: Platform;
  env: Record<string, string | undefined>;
  home: string;
  isDir: (path: string) => boolean;
  /** Output of `reg query "HKCU\...\User Shell Folders" /v Desktop`, or null if it failed. */
  regQuery?: () => string | null;
  /** Contents of ~/.config/user-dirs.dirs, or null. */
  readXdg?: () => string | null;
}

/**
 * Finds the user's Desktop folder. On Windows this follows the registry's User Shell Folders,
 * which is where a OneDrive-redirected Desktop is recorded, then falls back to OneDrive\Desktop
 * and %USERPROFILE%\Desktop. Returns null if no candidate exists.
 */
export function resolveDesktop(deps: DesktopDeps): string | null {
  const candidates: string[] = [];
  if (deps.platform === 'win32') {
    const fromReg = deps.regQuery?.();
    const value = fromReg ? parseRegDesktop(fromReg) : null;
    if (value) candidates.push(expandWindowsEnv(value, deps.env));
    for (const od of [deps.env.OneDrive, deps.env.OneDriveConsumer, deps.env.OneDriveCommercial]) if (od) candidates.push(win32.join(od, 'Desktop'));
    candidates.push(win32.join(deps.env.USERPROFILE ?? deps.home, 'Desktop'));
    return candidates.find((c) => win32.isAbsolute(c) && !c.includes('%') && deps.isDir(c)) ?? null;
  }
  if (deps.platform !== 'darwin') {
    const xdg = deps.readXdg?.();
    const v = xdg ? parseXdgDesktop(xdg, deps.home) : null;
    if (v) candidates.push(v);
  }
  candidates.push(posix.join(deps.home, 'Desktop'));
  return candidates.find((c) => deps.isDir(c)) ?? null;
}
