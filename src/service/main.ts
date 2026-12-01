// Starts the Website Studio service. Usage:
//   npm start                      (port 4317, data in ./.studio-data)
//   npm start -- --port 4400 --data-dir D:\studio-data
import './netguard.mjs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from './server.ts';

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const args = process.argv.slice(2);
const arg = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

const port = Number(arg('--port') ?? process.env.WS_PORT ?? 4317);
const dataDir = resolve(arg('--data-dir') ?? process.env.WS_DATA_DIR ?? join(repoRoot, '.studio-data'));
const libraryDirArg = arg('--library-dir') ?? process.env.WS_LIBRARY_DIR;
const libraryDir = libraryDirArg && libraryDirArg.trim() ? libraryDirArg.trim() : undefined;

const studio = await startStudio({ port, dataDir, libraryDir, repoRoot, uiDir: join(repoRoot, 'ui', 'dist'), testAdapters: process.env.WS_TEST_ADAPTERS === '1' });
console.log('');
console.log('Website Studio is running on this computer only.');
console.log(`Open: ${studio.url}`);
console.log('(The part after # is your session key. It changes every time Studio starts. Do not share it.)');
console.log(`Data folder: ${studio.dataDir}`);
console.log(`Library folder: ${studio.libraryDir}`);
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
