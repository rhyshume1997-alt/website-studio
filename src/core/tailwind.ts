// Tailwind support for slice C2: find out whether a project uses Tailwind, and decide whether a
// class Studio is asked to add is a Tailwind utility it knows. Studio never writes CSS for Tailwind
// elements: it only swaps whole class names inside a plain class or className string.
import type { ProjectFiles } from './project.ts';

export interface TailwindInfo {
  /** The installed version, from node_modules/tailwindcss/package.json, or null if not readable. */
  version: string | null;
  /** The project CSS file that imports Tailwind. */
  cssFile: string;
}

const IMPORTS_TAILWIND = /@import\s+["']tailwindcss(\/[a-z-]+\.css)?["']|@tailwind\s+(base|components|utilities)\b/;

/**
 * Tailwind counts as present only when package.json lists `tailwindcss` and a CSS file in the
 * project imports it (from an .astro file's frontmatter). Anything less (a stray class name that looks like a utility) is not enough.
 */
export function detectTailwind(files: ProjectFiles): TailwindInfo | null {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try { pkg = JSON.parse(files.read('package.json').content); } catch { return null; }
  if (!pkg || typeof pkg !== 'object') return null;
  const listed = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).includes('tailwindcss');
  if (!listed) return null;
  const cssFile = files.globalCss().find((rel) => { try { return IMPORTS_TAILWIND.test(files.read(rel).content); } catch { return false; } });
  if (!cssFile) return null;
  let version: string | null = null;
  try {
    const v = JSON.parse(files.read('node_modules/tailwindcss/package.json').content).version;
    version = typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v) ? v : null;
  } catch { version = null; }
  return { version, cssFile };
}

// ---------------------------------------------------------------------------------------------
// The utilities Studio may add. Removing any class is allowed; adding is limited to these families.

const COLOURS = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const SHADES = '50|100|200|300|400|500|600|700|800|900|950';
/** Arbitrary values Studio accepts inside [...]: a colour or a plain length. */
const ARBITRARY = String.raw`\[(?:#[0-9a-fA-F]{3,8}|-?\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh|ch)|rgba?\(\d{1,3},\d{1,3},\d{1,3}(?:,(?:0|1|0?\.\d+))?\))\]`;
const SPACE = String.raw`(?:\d{1,2}(?:\.5)?|px|${ARBITRARY})`;
const SIZE = String.raw`(?:\d{1,2}(?:\.5)?|px|full|screen|auto|min|max|fit|\d{1,2}\/\d{1,2}|3xs|2xs|xs|sm|md|lg|xl|[2-7]xl|prose|${ARBITRARY})`;
const COLOUR = String.raw`(?:(?:${COLOURS})-(?:${SHADES})|black|white|transparent|current|inherit|${ARBITRARY})(?:\/\d{1,3})?`;

const FAMILIES: RegExp[] = [
  new RegExp(String.raw`^-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y)-(?:${SPACE}|auto)$`),
  new RegExp(String.raw`^(?:w|h|min-w|min-h|max-w|max-h|size)-${SIZE}$`),
  new RegExp(String.raw`^rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?(?:-(?:none|xs|sm|md|lg|xl|2xl|3xl|4xl|full|${ARBITRARY}))?$`),
  /^text-(?:xs|sm|base|lg|xl|[2-9]xl|left|center|right|justify)$/,
  /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/,
  new RegExp(String.raw`^(?:bg|text|border|ring|from|via|to|fill|stroke|outline|decoration|shadow)-${COLOUR}$`),
  /^border(?:-[trblxy])?(?:-(?:0|2|4|8))?$/,
  /^(?:leading-(?:none|tight|snug|normal|relaxed|loose|\d{1,2})|tracking-(?:tighter|tight|normal|wide|wider|widest))$/,
  /^shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|none|inner))?$/,
  /^opacity-(?:\d{1,3})$/,
  /^(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|hidden|contents)$/,
  /^(?:items|justify|content|self)-(?:start|end|center|between|around|evenly|stretch|baseline)$/,
  /^(?:flex-(?:row|col|wrap|nowrap|1|auto|none)|grow|shrink-0|uppercase|lowercase|capitalize|italic|underline|no-underline)$/,
];

/** Variant prefixes Studio accepts in front of a utility, e.g. md:px-6 or hover:bg-sky-700. */
const VARIANT = /^(?:(?:sm|md|lg|xl|2xl|hover|focus|focus-visible|active|disabled|dark|group-hover):)*/;

export function isKnownUtility(cls: string): boolean {
  if (cls.length > 100) return false;
  const base = cls.replace(VARIANT, '');
  return base.length > 0 && FAMILIES.some((re) => re.test(base));
}

/** Splits a class string into class names, as the browser does. */
export function classTokens(value: string): string[] {
  return value.split(/\s+/).filter(Boolean);
}
