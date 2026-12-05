// Temporary edits. They live only in the browser (as CSS overrides and text swaps in the
// preview) until you approve a source diff. Undo and redo move edits between two stacks.
import type { Overrides } from './preview-client.ts';

// domPath lets Studio find the same element again after a reload, to verify the saved change.
export type TempEdit =
  | { kind: 'text'; id: string; text: string; label: string; domPath?: number[]; component?: boolean }
  | { kind: 'style'; id: string; property: string; value: string; media: string | null; token: string | null; label: string; domPath?: number[]; previewIds?: string[];
      /** Copies of a looped element the rule reaches, by class (others are not previewed). */
      previewFilters?: Record<string, { has: string[]; not: string[] }[]>;
      /** Where the edit goes (token, variant, rule, new-rule); undefined = Studio's default. */
      level?: string;
      /** For a variant edit: the custom property previewed on the affected elements. */
      previewProp?: string;
      /** The browser's matched rules for the selected copy, sent so the service can confirm. */
      observed?: unknown;
      /** The browser's confirmation that the planned declaration decides the value (see probe). */
      confirm?: { key: string; result: string; detail?: string } }
  | { kind: 'prop'; id: string; prop: string; value: string; label: string; domPath?: number[]; component?: boolean }
  /** Tailwind class string (C2). `before` is the source value, to work out what to check after reload. */
  | { kind: 'classes'; id: string; value: string; before: string; label: string; domPath?: number[] };

export class EditSession {
  edits: TempEdit[] = [];
  undone: TempEdit[] = [];

  add(e: TempEdit) { this.edits.push(e); this.undone = []; }
  undo(): boolean { const e = this.edits.pop(); if (!e) return false; this.undone.push(e); return true; }
  redo(): boolean { const e = this.undone.pop(); if (!e) return false; this.edits.push(e); return true; }
  clear() { this.edits = []; this.undone = []; }

  /** Last edit per target wins, matching what Apply would write. */
  effective(): TempEdit[] {
    const map = new Map<string, TempEdit>();
    for (const e of this.edits) {
      const key = e.kind === 'text' ? `t|${e.id}` : e.kind === 'prop' ? `p|${e.id}|${e.prop}` : e.kind === 'classes' ? `c|${e.id}` : e.token && !e.media ? `k|${e.token}` : `s|${e.id}|${e.property}|${e.media ?? ''}`;
      map.delete(key);
      map.set(key, e);
    }
    return [...map.values()];
  }

  overrides(): Overrides {
    const o: Overrides = { tokens: [], rules: [], texts: [] };
    for (const e of this.effective()) {
      // Text passed to a component is rendered by the component: it shows after Apply.
      if (e.kind === 'text') { if (!e.component) o.texts.push({ id: e.id, text: e.text }); }
      else if (e.kind === 'style') {
        if (e.token && !e.media) o.tokens.push({ name: e.token, value: e.value });
        // A rule edit is previewed on every element the rule is known to affect (D-012).
        else {
          for (const target of new Set([e.id, ...(e.previewIds ?? [])])) {
            const filters = e.previewFilters?.[target];
            if (filters?.length) for (const f of filters) o.rules.push({ id: target, prop: e.previewProp ?? e.property, value: e.value, media: e.media, has: f.has, not: f.not });
            else o.rules.push({ id: target, prop: e.previewProp ?? e.property, value: e.value, media: e.media });
          }
        }
      }
      // Prop and class edits cannot be previewed: the component must re-render, and Tailwind only
      // generates CSS for classes it finds in the saved files. They show after Apply.
    }
    return o;
  }

  toRequests(): unknown[] {
    return this.effective().map((e) =>
      e.kind === 'text' ? { kind: 'text', id: e.id, text: e.text }
        : e.kind === 'prop' ? { kind: 'prop', id: e.id, prop: e.prop, value: e.value }
        : e.kind === 'classes' ? { kind: 'classes', id: e.id, value: e.value }
          : { kind: 'style', id: e.id, property: e.property, value: e.value, media: e.media, ...(e.level && !e.media ? { level: e.level } : {}), ...(e.observed ? { observed: e.observed } : {}), ...(e.confirm ? { confirm: e.confirm } : {}) });
  }
}
