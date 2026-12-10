// Library categories and search (Stage 2a, D-035). Plain functions with no Node or browser APIs, so the
// service and the interface use the same code.

/** The twelve library categories (Stage 2, D-035). A piece may also have none (colours, for example). */
export const CATEGORIES = [
  { id: 'cards', label: 'Cards and boxes' }, { id: 'buttons', label: 'Buttons' }, { id: 'nav', label: 'Navigation bars' },
  { id: 'menus', label: 'Menus' }, { id: 'heroes', label: 'Headers and heroes' }, { id: 'footers', label: 'Footers' },
  { id: 'forms', label: 'Forms' }, { id: 'react', label: 'React components' }, { id: 'carousels', label: 'Carousels' },
  { id: 'typography', label: 'Typography' }, { id: 'animations', label: 'Animations' }, { id: 'shaders', label: 'Shaders and backgrounds' },
] as const;
export type Category = (typeof CATEGORIES)[number]['id'];
/** Where a piece goes when nobody chose a category. */
export function defaultCategory(kind: 'colour' | 'font' | 'header' | 'component' | 'animation' | 'shader' | 'piece'): Category | null {
  return kind === 'font' || kind === 'header' ? 'typography' : kind === 'animation' ? 'animations' : kind === 'shader' ? 'shaders' : null;
}

/** The fields search reads. */
export interface Searchable { name: string; kind: string; category: Category | null; tags: string[]; madeFrom: string | null; licence: string; favourite: boolean }

/**
 * Library search (Stage 2a): every word must match the name, category, kind, tags, source or licence.
 * Optional filters: one category ('none' for pieces without one) and favourites only.
 */
export function searchPieces<T extends Searchable>(pieces: T[], query: string, filters: { category?: Category | 'none' | null; favourites?: boolean } = {}): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return pieces.filter((p) => {
    if (filters.favourites && !p.favourite) return false;
    if (filters.category === 'none' ? p.category !== null : filters.category && p.category !== filters.category) return false;
    if (!words.length) return true;
    const label = CATEGORIES.find((c) => c.id === p.category)?.label ?? '';
    const hay = [p.name, p.kind, p.category ?? '', label, ...p.tags, p.madeFrom ?? '', p.licence].join(' \n ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

