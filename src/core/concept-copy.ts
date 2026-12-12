// Names skipped when a design concept is copied into StudioWork. The copy is a separate folder.
// Packages are not copied: they are installed in the original project, and copying them would
// duplicate a large folder. The original project is not modified.

export const CONCEPT_SKIP = new Set(['node_modules', 'dist', '.astro', '.git']);

export function conceptSkipped(name: string): boolean {
  return CONCEPT_SKIP.has(name);
}
