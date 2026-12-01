// Dev-only Astro integration. It is never added to the client's own astro.config: Studio
// generates a wrapper config outside the client repo and runs `astro dev --config <wrapper>`.
// In `astro build` the client's normal config is used, so none of this is present.
import { readFileSync, realpathSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tagAstroSource } from '../core/astro-source.ts';
import { isInside, toRel } from '../core/paths.ts';

export interface StudioIntegrationOptions {
  projectRoot: string;
  studioOrigin: string;
  nonce: string;
  /** JSON-lines file where the browser's blocked-request reports are recorded for Studio. */
  reportFile?: string;
}

export const CSP_REPORT_PATH = '/__website_studio/csp-report';

interface VitePluginLike {
  name: string;
  enforce: 'pre';
  apply: 'serve';
  load(id: string): { code: string; map: unknown } | null;
}

export function tagSourcePlugin(projectRoot: string): VitePluginLike {
  const root = realpathSync.native(projectRoot);
  return {
    name: 'website-studio:tag-source',
    enforce: 'pre',
    apply: 'serve',
    // `load` runs before Astro's own transform compiles the file, so the tags go into the
    // markup that Astro compiles. Offsets inside the IDs refer to the file on disk.
    load(id: string) {
      if (!id.endsWith('.astro') || id.includes('?') || id.startsWith('\0')) return null;
      let abs: string;
      try { abs = realpathSync.native(id.startsWith('file:') ? fileURLToPath(id) : id); } catch { return null; }
      if (!isInside(root, abs) || /[\\/]node_modules[\\/]/.test(abs)) return null;
      const source = readFileSync(abs, 'utf8');
      try {
        const { code, map } = tagAstroSource(source, toRel(root, abs));
        return { code, map };
      } catch (err) {
        // Fail closed: untagged elements are simply not selectable.
        console.warn(`[website-studio] could not tag ${toRel(root, abs)}: ${(err as Error).message}`);
        return null;
      }
    },
  };
}

// Browser-side isolation for the preview: only this machine's addresses can be loaded or called.
// Outside scripts, fonts, images, API calls and form posts are refused by the browser and reported
// to Studio. 'unsafe-inline'/'unsafe-eval' are needed by Astro and Vite in dev; they don't widen
// where requests can go.
export const PREVIEW_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
  "frame-src 'self' http://127.0.0.1:* http://localhost:*",
  "worker-src 'self' blob:",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  // Violations are reported back to this dev server, including ones that happen while the page is
  // still loading, before Studio's bridge script runs.
  `report-uri ${CSP_REPORT_PATH}`,
].join('; ');

interface Req { method?: string; url?: string; on(ev: 'data', cb: (c: Buffer) => void): void; on(ev: 'end', cb: () => void): void }
interface Res { setHeader(n: string, v: string): void; statusCode: number; end(): void }
interface MiddlewareServer { middlewares: { use(fn: (req: Req, res: Res, next: () => void) => void): void }; watcher?: { on(ev: 'all', fn: (event: string, path: string) => void): void } }

export function previewIsolationPlugin(reportFile?: string) {
  return {
    name: 'website-studio:preview-isolation',
    apply: 'serve' as const,
    configureServer(server: MiddlewareServer) {
      // TEMPORARY INVESTIGATION (Step 3): log the dev server's raw file-watcher events.
      server.watcher?.on('all', (event, path) => { if (/[\\/]src[\\/]/.test(path)) console.log(`[ws-watch] ${event} ${path.replace(/^.*?[\\/](src[\\/])/, '$1').replace(/\\/g, '/')}`); });
      server.middlewares.use((req, res, next) => {
        if (req.method === 'POST' && req.url === CSP_REPORT_PATH) {
          const chunks: Buffer[] = [];
          let size = 0;
          req.on('data', (c) => { size += c.length; if (size <= 64_000) chunks.push(c); });
          req.on('end', () => {
            try {
              const r = JSON.parse(Buffer.concat(chunks).toString('utf8'))['csp-report'] ?? {};
              const line = { time: new Date().toISOString(), url: String(r['blocked-uri'] ?? '').slice(0, 300), directive: String(r['effective-directive'] ?? r['violated-directive'] ?? '').slice(0, 60), page: String(r['document-uri'] ?? '').slice(0, 300) };
              if (reportFile) appendFileSync(reportFile, JSON.stringify(line) + '\n');
            } catch { /* malformed report: ignore */ }
            res.statusCode = 204;
            res.end();
          });
          return;
        }
        res.setHeader('Content-Security-Policy', PREVIEW_CSP);
        next();
      });
    },
  };
}

function bridgeScript(opts: StudioIntegrationOptions): string {
  const bridge = readFileSync(new URL('./bridge.js', import.meta.url), 'utf8');
  const config = JSON.stringify({ studioOrigin: opts.studioOrigin, nonce: opts.nonce });
  return `const __WS_CONFIG__ = ${config};\n${bridge}`;
}

export function studioIntegration(opts: StudioIntegrationOptions) {
  return {
    name: 'website-studio-dev',
    hooks: {
      'astro:config:setup': (params: {
        command: string;
        injectScript: (stage: 'page', code: string) => void;
        updateConfig: (c: unknown) => void;
      }) => {
        if (params.command !== 'dev') return; // never in build or preview
        params.updateConfig({ vite: { plugins: [tagSourcePlugin(opts.projectRoot), previewIsolationPlugin(opts.reportFile)] } });
        params.injectScript('page', bridgeScript(opts));
      },
    },
  };
}
