// Safety gates that exist before the features behind them do:
//  - adapters must declare a cost model; paid ones need an exact price confirmation, unknown
//    cost can never be enabled;
//  - imported prompts are stored as inert data and never executed or interpreted;
//  - untrusted import preview is disabled until an isolation sandbox is proven.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type CostModel = 'free' | 'limited' | 'paid' | 'unknown';

export interface Adapter {
  id: string;
  name: string;
  capability: string;
  costModel: CostModel;
  /** For paid adapters: the exact price text (amount, currency, tax, billing period) that must be confirmed. */
  price: string | null;
  network: string[];
  enabled: boolean;
  testOnly?: boolean;
}

export class GateRefused extends Error {}

export class AdapterRegistry {
  readonly adapters: Adapter[];
  constructor(includeTestAdapters: boolean) {
    this.adapters = [
      { id: 'manual-handoff', name: 'Manual copy-and-paste handoff', capability: 'agent-handoff', costModel: 'free', price: null, network: [], enabled: true },
    ];
    if (includeTestAdapters) {
      // Test fixtures for the cost gate only. They contain no integration and make no calls.
      this.adapters.push(
        { id: 'test-paid-adapter', name: 'TEST ONLY: paid adapter (no integration)', capability: 'none', costModel: 'paid', price: 'SYNTHETIC TEST PRICE: 0.00 XXX per month (not a real price; XXX is the ISO code for no currency)', network: [], enabled: false, testOnly: true },
        { id: 'test-unknown-cost-adapter', name: 'TEST ONLY: unknown-cost adapter (no integration)', capability: 'none', costModel: 'unknown', price: null, network: [], enabled: false, testOnly: true },
      );
    }
  }

  enable(id: string, confirmation?: { acceptedPrice?: unknown }): Adapter {
    const a = this.adapters.find((x) => x.id === id);
    if (!a) throw new GateRefused('Unknown adapter');
    if (a.costModel === 'unknown') throw new GateRefused('Cost is unknown, so this cannot be enabled. Find the exact price first.');
    if (a.costModel === 'paid' || a.costModel === 'limited') {
      if (!confirmation || confirmation.acceptedPrice !== a.price) {
        throw new GateRefused(`Price confirmation required before enabling: ${a.price ?? 'price not stated'}`);
      }
    }
    a.enabled = true;
    return a;
  }
}

export interface ImportedPrompt {
  id: string;
  name: string;
  body: string;
  importedAt: string;
  provenance: string;
  /** Always true: imported prompts are data. Studio never executes or follows them. */
  inert: true;
}

export class PromptStore {
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; mkdirSync(dir, { recursive: true }); }

  import(name: unknown, body: unknown, provenance: unknown): ImportedPrompt {
    if (typeof name !== 'string' || !name.trim() || name.length > 200) throw new GateRefused('Prompt name must be 1 to 200 characters');
    if (typeof body !== 'string' || body.length > 200_000) throw new GateRefused('Prompt body must be text under 200 KB');
    const p: ImportedPrompt = { id: randomUUID(), name: name.trim(), body, importedAt: new Date().toISOString(), provenance: typeof provenance === 'string' ? provenance.slice(0, 500) : 'pasted', inert: true };
    // Stored byte-for-byte. Nothing parses, templates or evaluates the body.
    writeFileSync(join(this.dir, `${p.id}.json`), JSON.stringify(p, null, 2), { encoding: 'utf8', flag: 'wx' });
    return p;
  }

  get(id: string): ImportedPrompt | null {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const f = join(this.dir, `${id}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  }

  list(): ImportedPrompt[] {
    return readdirSync(this.dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(this.dir, f), 'utf8')));
  }
}

export const SANDBOX_STATUS = {
  available: false,
  reason: 'No isolation sandbox has been proven on this machine. Untrusted imports cannot be previewed or run until one is (Phase 2). An iframe alone is not isolation for server-side code.',
} as const;
