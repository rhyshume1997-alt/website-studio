export interface ProjectName { id: string; name: string; root: string }

/** Copies of the same site often share a name (several agents can open one link): add the folder to tell them apart. */
export function projectLabel(p: ProjectName, all: ProjectName[]): string {
  if (!all.some((q) => q.id !== p.id && q.name === p.name)) return p.name;
  const parts = p.root.split(/[\\/]+/).filter(Boolean);
  const where = parts.slice(-3).join('/');
  return `${p.name} (${where})`;
}
