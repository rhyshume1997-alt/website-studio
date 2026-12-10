// Desktop app (D-029): one-time launch codes, finding the browser, launcher files and escaping,
// and finding the Desktop folder. Machine access is faked, so every platform is checked here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchCodes, LAUNCH_CODE_TTL_MS } from '../../src/service/launch.ts';
import { startStudio } from '../../src/service/server.ts';
import {
  findBrowser, browserCandidates, appWindowArgs, launcherFor, cmdQuote, shQuote, desktopExecArg, desktopString,
  resolveDesktop, parseRegDesktop, parseXdgDesktop, expandWindowsEnv,
} from '../../src/service/desktop.ts';

// ------------------------------------------------------------------ launch codes

test('launch code: works once, then refuses reuse', () => {
  const codes = new LaunchCodes();
  const code = codes.issue();
  assert.match(code, /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url');
  assert.equal(codes.redeem(code), 'ok');
  assert.equal(codes.redeem(code), 'used');
  assert.equal(codes.redeem(code), 'used');
});

test('launch code: expires after 60 seconds', () => {
  assert.equal(LAUNCH_CODE_TTL_MS, 60_000);
  let now = 1_000_000;
  const late = new LaunchCodes(LAUNCH_CODE_TTL_MS, () => now);
  const lateCode = late.issue();
  now += 60_001;
  assert.equal(late.redeem(lateCode), 'expired');
  assert.equal(late.redeem(lateCode), 'expired', 'still refused afterwards');

  let t = 0;
  const inTime = new LaunchCodes(LAUNCH_CODE_TTL_MS, () => t);
  const code = inTime.issue();
  t = 59_999;
  assert.equal(inTime.redeem(code), 'ok');
});

test('launch code: refuses a wrong code, and a wrong code does not use up the real one', () => {
  const codes = new LaunchCodes();
  const code = codes.issue();
  const oneCharOff = code.slice(0, 42) + (code[42] === 'A' ? 'B' : 'A');
  for (const bad of [new LaunchCodes().issue(), oneCharOff, '', 'short', code + 'x', code.slice(1), 42, null, undefined, { code }]) {
    assert.equal(codes.redeem(bad), 'wrong', String(bad));
  }
  assert.equal(codes.redeem(code), 'ok');
});

test('launch code: a new code replaces the old one', () => {
  const codes = new LaunchCodes();
  const first = codes.issue();
  const second = codes.issue();
  assert.equal(codes.redeem(first), 'wrong');
  assert.equal(codes.redeem(second), 'ok');
});

test('POST /api/launch swaps the code for the session key once, and logs refusals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-launch-'));
  const studio = await startStudio({ port: 0, dataDir: dir, uiDir: join(dir, 'no-ui') });
  try {
    assert.doesNotMatch(studio.launchUrl, /token=/);
    assert.ok(!studio.launchUrl.includes(studio.token), 'the launch address never contains the session key');
    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${studio.origin}/api/launch`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    const wrong = await post({ code: 'A'.repeat(43) });
    assert.equal(wrong.status, 403);
    const crossOrigin = await post({ code: studio.launchCode }, { Origin: 'http://evil.example' });
    assert.equal(crossOrigin.status, 403);
    const crossSite = await post({ code: studio.launchCode }, { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(crossSite.status, 403);
    const badHost = await new Promise<number>((done, fail) => {
      const r = request({ host: '127.0.0.1', port: studio.port, path: '/api/launch', method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'evil.example' } }, (res) => { res.resume(); done(res.statusCode ?? 0); });
      r.on('error', fail);
      r.end(JSON.stringify({ code: studio.launchCode }));
    });
    assert.equal(badHost, 421, 'DNS-rebinding check still applies');
    const get = await fetch(`${studio.origin}/api/launch`);
    assert.equal(get.status, 405);

    const ok = await post({ code: studio.launchCode }, { Origin: studio.origin });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { token: studio.token });
    const reused = await post({ code: studio.launchCode }, { Origin: studio.origin });
    assert.equal(reused.status, 410);
    assert.equal((await reused.json()).code, 'launch_used');

    const log = readFileSync(join(studio.dataDir, 'security.jsonl'), 'utf8');
    assert.match(log, /"launch-code-wrong"/);
    assert.match(log, /"launch-code-used"/);
    assert.match(log, /"bad-origin"/);
    assert.ok(!log.includes(studio.launchCode) && !log.includes(studio.token), 'no secrets in the security log');
  } finally {
    await studio.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the web app manifest is served with its own type', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-manifest-'));
  const ui = join(dir, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'manifest.webmanifest'), '{"name":"Website Studio"}');
  const studio = await startStudio({ port: 0, dataDir: join(dir, 'data'), uiDir: ui });
  try {
    const r = await fetch(`${studio.origin}/manifest.webmanifest`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/manifest+json');
  } finally {
    await studio.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ finding the browser

const fakeFs = (files: string[]) => (p: string) => files.includes(p);

test('browser: Windows looks in Program Files, Program Files (x86) and LocalAppData, Chrome before Edge', () => {
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\a b\\AppData\\Local' };
  const c = browserCandidates({ platform: 'win32', env, home: 'C:\\Users\\a b' });
  assert.deepEqual(c, [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\a b\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Users\\a b\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
  ]);
  assert.equal(findBrowser({ platform: 'win32', env, home: '', exists: fakeFs([c[4]]) }), c[4], 'Edge only');
  assert.equal(findBrowser({ platform: 'win32', env, home: '', exists: fakeFs([c[2], c[4]]) }), c[2], 'Chrome per-user wins over Edge');
  assert.equal(findBrowser({ platform: 'win32', env, home: '', exists: fakeFs([]) }), null);
});

test('browser: macOS looks in /Applications and ~/Applications', () => {
  const c = browserCandidates({ platform: 'darwin', env: {}, home: '/Users/sam' });
  assert.deepEqual(c, [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Users/sam/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Users/sam/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ]);
  assert.equal(findBrowser({ platform: 'darwin', env: {}, home: '/Users/sam', exists: fakeFs([c[3]]) }), c[3]);
});

test('browser: Linux searches PATH for google-chrome, chromium and microsoft-edge', () => {
  const env = { PATH: '/usr/local/bin:/usr/bin:relative/bin:/snap/bin' };
  assert.equal(findBrowser({ platform: 'linux', env, home: '/home/sam', exists: fakeFs(['/snap/bin/chromium']) }), '/snap/bin/chromium');
  assert.equal(findBrowser({ platform: 'linux', env, home: '/home/sam', exists: fakeFs(['/usr/bin/microsoft-edge', '/usr/bin/google-chrome']) }), '/usr/bin/google-chrome');
  assert.equal(findBrowser({ platform: 'linux', env, home: '/home/sam', exists: fakeFs(['relative/bin/chromium']) }), null, 'relative PATH entries are ignored');
  assert.equal(findBrowser({ platform: 'linux', env: {}, home: '/home/sam', exists: fakeFs(['/usr/bin/chromium']) }), null, 'no PATH');
});

test('browser: WS_BROWSER overrides the search, and must exist', () => {
  const env = { WS_BROWSER: '/opt/my browser/chrome', PATH: '/usr/bin' };
  assert.equal(findBrowser({ platform: 'linux', env, home: '', exists: fakeFs(['/opt/my browser/chrome', '/usr/bin/chromium']) }), '/opt/my browser/chrome');
  assert.equal(findBrowser({ platform: 'linux', env, home: '', exists: fakeFs(['/usr/bin/chromium']) }), null, 'a missing override is not silently replaced');
});

test('app window arguments carry only the launch address', () => {
  const url = `http://127.0.0.1:4317/#launch=${'a'.repeat(43)}`;
  assert.deepEqual(appWindowArgs(url), [`--app=${url}`]);
  assert.throws(() => appWindowArgs(`http://127.0.0.1:4317/#token=${'a'.repeat(43)}`), /launch address/);
  assert.throws(() => appWindowArgs('https://example.com/#launch=x'), /launch address/);
});

// ------------------------------------------------------------------ launcher files

const NASTY_WIN = 'C:\\Users\\Jo O\'Neil\\100% $site\\website-studio';
const NASTY_POSIX = '/home/jo o\'neil/100% $site/website studio';

test('Windows launcher: runs this Node on main.ts with --app, escapes %, keeps the window open', () => {
  const l = launcherFor({ platform: 'win32', node: 'C:\\Program Files\\nodejs\\node.exe', repoRoot: NASTY_WIN });
  assert.equal(l.fileName, 'Website Studio.cmd');
  assert.ok(l.content.includes('\r\n'), 'CRLF line endings');
  assert.ok(!/[^\r]\n/.test(l.content), 'no bare LF');
  const lines = l.content.split('\r\n');
  assert.ok(lines.includes('cd /d "C:\\Users\\Jo O\'Neil\\100%% $site\\website-studio"'));
  assert.ok(lines.includes('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Jo O\'Neil\\100%% $site\\website-studio\\src\\service\\main.ts" --app'));
  assert.ok(lines.includes('pause >nul'), 'the window stays open after Studio stops');
  assert.ok(!/token|launch=/.test(l.content), 'no session key or code in the file');
  assert.equal(cmdQuote('C:\\a%PATH%b'), '"C:\\a%%PATH%%b"');
  assert.throws(() => cmdQuote('C:\\a"b'));
});

test('macOS launcher: executable .command, single-quoted paths', () => {
  const l = launcherFor({ platform: 'darwin', node: '/usr/local/bin/node', repoRoot: NASTY_POSIX });
  assert.equal(l.fileName, 'Website Studio.command');
  assert.equal(l.mode, 0o755);
  assert.ok(l.content.startsWith('#!/bin/bash\n'));
  assert.ok(l.content.includes(`cd '/home/jo o'\\''neil/100% $site/website studio' || exit 1\n`));
  assert.ok(l.content.includes(`exec '/usr/local/bin/node' '/home/jo o'\\''neil/100% $site/website studio/src/service/main.ts' --app\n`));
  assert.equal(shQuote("it's $HOME"), `'it'\\''s $HOME'`);
});

test('Linux launcher: .desktop entry, Terminal=true, Exec escaped to the specification', () => {
  const l = launcherFor({ platform: 'linux', node: '/usr/bin/node', repoRoot: NASTY_POSIX });
  assert.equal(l.fileName, 'website-studio.desktop');
  assert.equal(l.mode, 0o755);
  const lines = l.content.split('\n');
  assert.equal(lines[0], '[Desktop Entry]');
  assert.ok(lines.includes('Terminal=true'));
  assert.ok(lines.includes('Type=Application'));
  // Inside quotes $ becomes \$, then the string escape doubles the backslash: \\$. % becomes %%.
  assert.ok(lines.includes(`Exec="/usr/bin/node" "/home/jo o'neil/100%% \\\\$site/website studio/src/service/main.ts" --app`), l.content);
  assert.ok(lines.includes(`Path=/home/jo o'neil/100% $site/website studio`));
  // A literal backslash needs four, a quote and a backtick are escaped.
  assert.equal(desktopExecArg('a\\b'), '"a\\\\\\\\b"');
  assert.equal(desktopExecArg('a"b`c'), '"a\\\\"b\\\\`c"');
  assert.equal(desktopString('a\\b'), 'a\\\\b');
  assert.throws(() => desktopExecArg('a\nb'));
});

// ------------------------------------------------------------------ the Desktop folder

const REG_ONEDRIVE = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders
    Desktop    REG_EXPAND_SZ    %USERPROFILE%\\OneDrive\\Desktop

`;

test('Desktop: Windows follows the registry, including a OneDrive Desktop', () => {
  assert.equal(parseRegDesktop(REG_ONEDRIVE), '%USERPROFILE%\\OneDrive\\Desktop');
  assert.equal(expandWindowsEnv('%userprofile%\\OneDrive\\Desktop', { USERPROFILE: 'C:\\Users\\Jo' }), 'C:\\Users\\Jo\\OneDrive\\Desktop');
  assert.equal(expandWindowsEnv('%NOPE%\\x', {}), '%NOPE%\\x');
  const env = { USERPROFILE: 'C:\\Users\\Jo', OneDrive: 'C:\\Users\\Jo\\OneDrive' };
  const dirs = ['C:\\Users\\Jo\\OneDrive\\Desktop', 'C:\\Users\\Jo\\Desktop'];
  assert.equal(resolveDesktop({ platform: 'win32', env, home: 'C:\\Users\\Jo', isDir: fakeFs(dirs), regQuery: () => REG_ONEDRIVE }), 'C:\\Users\\Jo\\OneDrive\\Desktop');
  // A plain Desktop in the registry wins over OneDrive's.
  const plain = REG_ONEDRIVE.replace('%USERPROFILE%\\OneDrive\\Desktop', 'D:\\Desk top');
  assert.equal(resolveDesktop({ platform: 'win32', env, home: 'C:\\Users\\Jo', isDir: fakeFs([...dirs, 'D:\\Desk top']), regQuery: () => plain }), 'D:\\Desk top');
  // Registry unreadable: OneDrive Desktop if it exists, then the profile's Desktop.
  assert.equal(resolveDesktop({ platform: 'win32', env, home: 'C:\\Users\\Jo', isDir: fakeFs(dirs), regQuery: () => null }), 'C:\\Users\\Jo\\OneDrive\\Desktop');
  assert.equal(resolveDesktop({ platform: 'win32', env, home: 'C:\\Users\\Jo', isDir: fakeFs(['C:\\Users\\Jo\\Desktop']), regQuery: () => null }), 'C:\\Users\\Jo\\Desktop');
  // Unexpanded variables are never used as a folder.
  assert.equal(resolveDesktop({ platform: 'win32', env: {}, home: 'C:\\Users\\Jo', isDir: () => true, regQuery: () => REG_ONEDRIVE }), 'C:\\Users\\Jo\\Desktop');
  assert.equal(resolveDesktop({ platform: 'win32', env, home: 'C:\\Users\\Jo', isDir: () => false, regQuery: () => REG_ONEDRIVE }), null);
});

test('Desktop: Linux follows XDG_DESKTOP_DIR, macOS uses ~/Desktop', () => {
  assert.equal(parseXdgDesktop('XDG_DESKTOP_DIR="$HOME/Schreibtisch"\n', '/home/jo'), '/home/jo/Schreibtisch');
  assert.equal(parseXdgDesktop('# nothing\n', '/home/jo'), null);
  assert.equal(resolveDesktop({ platform: 'linux', env: {}, home: '/home/jo', isDir: fakeFs(['/home/jo/Schreibtisch', '/home/jo/Desktop']), readXdg: () => 'XDG_DESKTOP_DIR="$HOME/Schreibtisch"' }), '/home/jo/Schreibtisch');
  assert.equal(resolveDesktop({ platform: 'linux', env: {}, home: '/home/jo', isDir: fakeFs(['/home/jo/Desktop']), readXdg: () => null }), '/home/jo/Desktop');
  assert.equal(resolveDesktop({ platform: 'darwin', env: {}, home: '/Users/jo', isDir: fakeFs(['/Users/jo/Desktop']) }), '/Users/jo/Desktop');
  assert.equal(resolveDesktop({ platform: 'darwin', env: {}, home: '/Users/jo', isDir: () => false }), null);
});
