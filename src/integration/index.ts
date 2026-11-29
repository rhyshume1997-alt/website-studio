// Dev-only Astro integration. It is never added to the client's own astro.config: Studio
// generates a wrapper config outside the client repo and runs `astro dev --config <wrapper>`.
// In `astro build` the client's normal config is used, so none of this is present.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tagAstroSource } from '../core/astro-source.ts';
import { isInside, toRel } from '../core/paths.ts';

export interface StudioIntegrationOptions {
  projectRoot: string;
  studioOrigin: string;
  nonce: string;
}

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
        params.updateConfig({ vite: { plugins: [tagSourcePlugin(opts.projectRoot)] } });
        params.injectScript('page', bridgeScript(opts));
      },
    },
  };
}
