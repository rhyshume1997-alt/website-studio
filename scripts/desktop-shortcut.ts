// Writes a launcher that starts Website Studio in its own window (D-029).
//   npm run desktop-shortcut                     (to your Desktop)
//   npm run desktop-shortcut -- --dir <folder>   (somewhere else)
//   npm run desktop-shortcut -- --agents         (the launcher also lets AI agents in, D-033)
// Windows: "Website Studio.cmd". macOS: "Website Studio.command". Linux: website-studio.desktop.
// The launcher runs this Node (process.execPath) on src/service/main.ts with --app. It never
// writes anything into a client project: it refuses a folder that looks like a website project.
import { existsSync, readFileSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launcherFor, resolveDesktop } from '../src/service/desktop.ts';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const i = args.indexOf('--dir');
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

let target: string | null;
if (i >= 0) {
  if (!args[i + 1]) { console.error('--dir needs a folder.'); process.exit(1); }
  target = resolve(args[i + 1]);
  if (!isDir(target)) { console.error(`Not a folder: ${target}`); process.exit(1); }
} else {
  target = resolveDesktop({
    platform: process.platform,
    env: process.env,
    home: homedir(),
    isDir,
    regQuery: () => {
      try {
        // No shell: reg.exe with an argument list.
        return execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', 'Desktop'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch { return null; }
    },
    readXdg: () => { try { return readFileSync(join(homedir(), '.config', 'user-dirs.dirs'), 'utf8'); } catch { return null; } },
  });
  if (!target) { console.error('Could not find your Desktop folder. Choose one with: npm run desktop-shortcut -- --dir <folder>'); process.exit(1); }
}

// Never write into a client project (or any project): a launcher belongs on the Desktop or a
// plain folder of the owner's choosing.
const projectMarkers = ['package.json', 'astro.config.mjs', 'astro.config.ts', 'astro.config.js', '.git'];
const marker = projectMarkers.find((m) => existsSync(join(target, m)));
if (marker) {
  console.error(`Refused: ${target} looks like a project folder (it has ${marker}). Choose your Desktop or another plain folder.`);
  process.exit(1);
}

const launcher = launcherFor({ platform: process.platform, node: process.execPath, repoRoot, agents: args.includes('--agents') });
const file = join(target, launcher.fileName);
writeFileSync(file, launcher.content, { encoding: 'utf8', mode: launcher.mode });
if (process.platform !== 'win32') chmodSync(file, launcher.mode);

console.log(`Wrote ${file}`);
console.log('Double-click it to start Website Studio in its own window. Keep open the terminal window it starts in: closing that window stops Studio.');
if (!existsSync(join(repoRoot, 'ui', 'dist', 'index.html'))) console.log('Note: the interface is not built yet. Run: npm run build:ui');
if (process.platform === 'linux') console.log('On some desktops you need to right-click the icon once and choose "Allow Launching".');
