// Starts the Website Studio service. Usage:
//   npm start                      (port 4317, data in ./.studio-data)
//   npm start -- --port 4400 --data-dir D:\studio-data
//   npm start -- --app             (also opens Studio in its own Chrome or Edge window; npm run app)
//   npm start -- --agents          (also lets AI agents in: see docs/AGENTS.md, D-033)
import './netguard.mjs';
import { resolve, join } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startStudio } from './server.ts';
import { buildInfo, describeBuild } from './build-info.ts';
import { findBrowser, openAppWindow } from './desktop.ts';

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const build = buildInfo(repoRoot);
const args = process.argv.slice(2);
const arg = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

const port = Number(arg('--port') ?? process.env.WS_PORT ?? 4317);
const dataDir = resolve(arg('--data-dir') ?? process.env.WS_DATA_DIR ?? join(repoRoot, '.studio-data'));
const libraryDirArg = arg('--library-dir') ?? process.env.WS_LIBRARY_DIR;
const libraryDir = libraryDirArg && libraryDirArg.trim() ? libraryDirArg.trim() : undefined;
const appWindow = args.includes('--app');
const agents = args.includes('--agents');

let studio: Awaited<ReturnType<typeof startStudio>>;
try {
  studio = await startStudio({ port, dataDir, uiDir: join(repoRoot, 'ui', 'dist'), libraryDir, repoRoot, build, testAdapters: process.env.WS_TEST_ADAPTERS === '1', agents });
} catch (e) {
  if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Website Studio may already be running: use its window, or close it first.`);
    process.exit(1);
  }
  throw e;
}
console.log('');
console.log('Website Studio is running on this computer only.');

let opened = false;
if (appWindow) {
  const isFile = (p: string) => { try { return existsSync(p) && statSync(p).isFile(); } catch { return false; } };
  const browser = findBrowser({ platform: process.platform, env: process.env, home: homedir(), exists: isFile });
  if (!browser) {
    console.log(process.env.WS_BROWSER ? `WS_BROWSER is set but is not a file: ${process.env.WS_BROWSER}` : 'Chrome or Edge was not found, so Studio cannot open its own window.');
  } else {
    // The browser gets the one-time launch code, never the session key.
    const r = await openAppWindow(browser, studio.launchUrl);
    if (r.ok) {
      opened = true;
      console.log(`Opened Studio in its own window (${browser}).`);
      console.log('Keep this window open while you use Studio: closing it stops Studio.');
    } else {
      console.log(`Could not open the browser (${r.reason}).`);
    }
  }
}
console.log(opened ? `If you close the Studio window, open this address in your browser: ${studio.url}` : `Open: ${studio.url}`);
console.log('(The part after # is your session key. It changes every time Studio starts. Do not share it.)');
console.log(`Studio code: ${describeBuild(build)}`);
console.log(`Data folder: ${studio.dataDir}`);
if (studio.agentFile) console.log(`Agent access is on. Agents read their own session key from ${studio.agentFile} and can only work on copies in your StudioWork folder.`);
console.log(`Prompt library folder: ${studio.libraryDir}`);
console.log('Stop: press Ctrl+C here. This also stops any dev server Studio started.');

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping Website Studio...');
  await studio.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// Closing the terminal window (including the desktop launcher's window on Windows) sends SIGHUP.
process.on('SIGHUP', stop);
