// Which existing style destination an Apply action may use. The editing engine still decides
// whether that destination is real; this only picks among the levels it already offers.
import type { LevelKey } from './styles.ts';

export type ApplyScope = 'element' | 'page' | 'site';

export interface ScopeLevel { key: LevelKey; label: string }

/**
 * This element: a variant, a new rule, or a rule Studio already describes as only this element.
 * Matching on the page: a shared rule, or a rule whose label names more than one element.
 * Across the site: the design token, which is the only level that is global.
 * Returns null when that scope is not one of the levels Studio found, so the caller can say so
 * instead of writing a wider change.
 */
export function pickLevel<T extends ScopeLevel>(levels: T[], scope: ApplyScope): T | null {
  if (scope === 'site') return levels.find((l) => l.key === 'token') ?? null;
  if (scope === 'page') {
    return levels.find((l) => l.key === 'shared')
      ?? levels.find((l) => l.key === 'rule' && /\d+ elements/.test(l.label) && !/only this element/.test(l.label))
      ?? levels.find((l) => l.key === 'rule' && /This rule /.test(l.label))
      ?? null;
  }
  return levels.find((l) => l.key === 'variant')
    ?? levels.find((l) => l.key === 'new-rule')
    ?? levels.find((l) => l.key === 'rule' && /only this element/.test(l.label))
    ?? levels.find((l) => l.key === 'rule' && /This rule /.test(l.label))
    ?? null;
}

export const APPLY_SCOPE_LABEL: Record<ApplyScope, string> = {
  element: 'This element',
  page: 'Matching elements on this page',
  site: 'Shared style across the site',
};
