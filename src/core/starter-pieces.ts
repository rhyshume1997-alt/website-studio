// Studio's own starter pieces (Stage 3a, D-036): original work, written for Studio, no third-party code.
// Each is static HTML, scoped CSS and declared parameters; every parameter is used by the CSS.
// Stage 2b (D-038) adds the rest of the collection from starter-collection.ts: three per category,
// except React. Stage 3c (D-039) adds three shader pieces from starter-shaders.ts.
import type { Category } from './library-search.ts';
import type { Param } from './studio-piece.ts';
import { STARTER_COLLECTION } from './starter-collection.ts';
import { STARTER_SHADERS } from './starter-shaders.ts';

export interface StarterPiece { name: string; category: Category; tags: string[]; html: string; css: string; params: Param[]; shader?: { fragment: string } }

const motion = (d = 180): Param[] => [
  { name: '--duration', label: 'Duration', type: 'time', group: 'motion', default: `${d}ms`, min: 0, max: 1200, step: 10 },
  { name: '--easing', label: 'Easing', type: 'easing', group: 'motion', default: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
];

export const STARTER_PIECES: StarterPiece[] = [
  {
    name: 'Soft card',
    category: 'cards',
    tags: ['studio', 'soft', 'hover lift'],
    html: '<article class="ws-soft-card">\n  <h3 class="ws-soft-card__title">Morning sessions</h3>\n  <p class="ws-soft-card__body">Small groups, early starts, and a calm place to begin the day.</p>\n  <a class="ws-soft-card__link" href="#book">Book a place</a>\n</article>',
    css: `.ws-soft-card { box-sizing: border-box; width: var(--width); padding: var(--padding); display: grid; gap: var(--gap);
  background: var(--bg); color: var(--text); border: var(--border-width) solid var(--border-colour); border-radius: var(--radius);
  box-shadow: var(--shadow); font-size: var(--font-size);
  transition: transform var(--duration) var(--easing), box-shadow var(--duration) var(--easing); }
.ws-soft-card:hover { transform: translateY(calc(-1 * var(--hover-lift))); box-shadow: var(--hover-shadow); }
.ws-soft-card:active { transform: scale(var(--press-scale)); }
.ws-soft-card__title { margin: 0; font-size: 1.25em; font-weight: var(--title-weight); }
.ws-soft-card__body { margin: 0; opacity: 0.8; line-height: 1.5; }
.ws-soft-card__link { color: var(--accent); font-weight: 600; text-decoration: none; }
@media (prefers-reduced-motion: reduce) { .ws-soft-card { transition: none; } .ws-soft-card:hover, .ws-soft-card:active { transform: none; } }`,
    params: [
      { name: '--radius', label: 'Corner radius', type: 'length', group: 'radius', default: '16px', min: 0, max: 48, step: 1 },
      { name: '--padding', label: 'Padding', type: 'length', group: 'spacing', default: '24px', min: 0, max: 64, step: 1 },
      { name: '--gap', label: 'Gap between lines', type: 'length', group: 'spacing', default: '10px', min: 0, max: 40, step: 1 },
      { name: '--width', label: 'Width', type: 'length', group: 'size', default: '320px', min: 180, max: 640, step: 4 },
      { name: '--bg', label: 'Background', type: 'colour', group: 'colour', default: '#ffffff' },
      { name: '--text', label: 'Text', type: 'colour', group: 'colour', default: '#1f2937' },
      { name: '--accent', label: 'Link', type: 'colour', group: 'colour', default: '#2563eb' },
      { name: '--border-width', label: 'Border width', type: 'length', group: 'border', default: '1px', min: 0, max: 8, step: 1 },
      { name: '--border-colour', label: 'Border colour', type: 'colour', group: 'border', default: '#e5e7eb' },
      { name: '--shadow', label: 'Shadow', type: 'shadow', group: 'shadow', default: '0 2px 8px rgb(0 0 0 / 0.08)' },
      { name: '--font-size', label: 'Text size', type: 'length', group: 'typography', default: '16px', min: 12, max: 24, step: 1 },
      { name: '--title-weight', label: 'Title weight', type: 'select', group: 'typography', default: '700', options: ['400', '500', '600', '700', '800'] },
      { name: '--hover-lift', label: 'Hover lift', type: 'length', group: 'states', default: '4px', min: 0, max: 16, step: 1 },
      { name: '--hover-shadow', label: 'Hover shadow', type: 'shadow', group: 'states', default: '0 12px 28px rgb(0 0 0 / 0.14)' },
      { name: '--press-scale', label: 'Press scale', type: 'number', group: 'states', default: '0.98', min: 0.85, max: 1, step: 0.01 },
      ...motion(),
    ],
  },
  {
    name: 'Pill button',
    category: 'buttons',
    tags: ['studio', 'tactile', 'call to action'],
    html: '<a class="ws-pill" href="#start">Get started</a>',
    css: `.ws-pill { display: inline-block; padding: var(--pad-y) var(--pad-x); border-radius: var(--radius);
  background: var(--bg); color: var(--text); font-weight: var(--weight); font-size: var(--font-size); letter-spacing: var(--tracking);
  text-decoration: none; border: var(--border-width) solid var(--border-colour); box-shadow: var(--shadow); opacity: var(--opacity);
  transition: transform var(--duration) var(--easing), background-color var(--duration) var(--easing), box-shadow var(--duration) var(--easing); }
.ws-pill:hover { background: var(--hover-bg); transform: translateY(calc(-1 * var(--hover-lift))); }
.ws-pill:active { transform: scale(var(--press-scale)); box-shadow: none; }
.ws-pill:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
@media (prefers-reduced-motion: reduce) { .ws-pill { transition: none; } .ws-pill:hover, .ws-pill:active { transform: none; } }`,
    params: [
      { name: '--radius', label: 'Corner radius', type: 'length', group: 'radius', default: '999px', min: 0, max: 999, step: 1 },
      { name: '--pad-y', label: 'Padding top and bottom', type: 'length', group: 'spacing', default: '12px', min: 4, max: 32, step: 1 },
      { name: '--pad-x', label: 'Padding left and right', type: 'length', group: 'spacing', default: '24px', min: 8, max: 64, step: 1 },
      { name: '--bg', label: 'Background', type: 'colour', group: 'colour', default: '#111827' },
      { name: '--text', label: 'Text', type: 'colour', group: 'colour', default: '#ffffff' },
      { name: '--hover-bg', label: 'Hover background', type: 'colour', group: 'states', default: '#1f2937' },
      { name: '--focus', label: 'Focus ring', type: 'colour', group: 'states', default: '#60a5fa' },
      { name: '--border-width', label: 'Border width', type: 'length', group: 'border', default: '2px', min: 0, max: 6, step: 1 },
      { name: '--border-colour', label: 'Border colour', type: 'colour', group: 'border', default: '#111827' },
      { name: '--shadow', label: 'Shadow', type: 'shadow', group: 'shadow', default: '0 6px 16px rgb(17 24 39 / 0.25)' },
      { name: '--font-size', label: 'Text size', type: 'length', group: 'typography', default: '16px', min: 12, max: 24, step: 1 },
      { name: '--weight', label: 'Weight', type: 'select', group: 'typography', default: '600', options: ['400', '500', '600', '700', '800'] },
      { name: '--tracking', label: 'Letter spacing', type: 'length', group: 'typography', default: '0px', min: -1, max: 4, step: 0.5 },
      { name: '--opacity', label: 'Opacity', type: 'number', group: 'opacity', default: '1', min: 0.2, max: 1, step: 0.05 },
      { name: '--hover-lift', label: 'Hover lift', type: 'length', group: 'states', default: '2px', min: 0, max: 10, step: 1 },
      { name: '--press-scale', label: 'Press scale', type: 'number', group: 'states', default: '0.96', min: 0.85, max: 1, step: 0.01 },
      ...motion(160),
    ],
  },
  {
    name: 'Simple nav bar',
    category: 'nav',
    tags: ['studio', 'header', 'links'],
    html: '<nav class="ws-nav" aria-label="Main">\n  <a class="ws-nav__brand" href="#home">Brand</a>\n  <ul class="ws-nav__links">\n    <li><a href="#services">Services</a></li>\n    <li><a href="#about">About</a></li>\n    <li><a class="ws-nav__cta" href="#contact">Contact</a></li>\n  </ul>\n</nav>',
    css: `.ws-nav { box-sizing: border-box; width: min(100%, var(--max-width)); display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: var(--gap); padding: var(--pad-y) var(--pad-x); background: var(--bg); color: var(--text); border-radius: var(--radius);
  border-bottom: var(--border-width) solid var(--border-colour); box-shadow: var(--shadow); font-size: var(--font-size); }
.ws-nav a { color: inherit; text-decoration: none; transition: color var(--duration) var(--easing); }
.ws-nav a:hover { color: var(--hover-text); }
.ws-nav__brand { font-weight: 800; }
.ws-nav__links { list-style: none; display: flex; flex-wrap: wrap; gap: var(--gap); margin: 0; padding: 0; }
.ws-nav__cta { padding: 6px 14px; border-radius: 999px; background: var(--accent); color: var(--accent-text) !important; }
@media (prefers-reduced-motion: reduce) { .ws-nav a { transition: none; } }`,
    params: [
      { name: '--radius', label: 'Corner radius', type: 'length', group: 'radius', default: '12px', min: 0, max: 32, step: 1 },
      { name: '--pad-y', label: 'Padding top and bottom', type: 'length', group: 'spacing', default: '14px', min: 4, max: 40, step: 1 },
      { name: '--pad-x', label: 'Padding left and right', type: 'length', group: 'spacing', default: '24px', min: 8, max: 64, step: 1 },
      { name: '--gap', label: 'Gap between links', type: 'length', group: 'spacing', default: '20px', min: 4, max: 48, step: 1 },
      { name: '--max-width', label: 'Maximum width', type: 'length', group: 'size', default: '960px', min: 320, max: 1440, step: 8 },
      { name: '--bg', label: 'Background', type: 'colour', group: 'colour', default: '#ffffff' },
      { name: '--text', label: 'Text', type: 'colour', group: 'colour', default: '#111827' },
      { name: '--hover-text', label: 'Link hover', type: 'colour', group: 'states', default: '#2563eb' },
      { name: '--accent', label: 'Button background', type: 'colour', group: 'colour', default: '#2563eb' },
      { name: '--accent-text', label: 'Button text', type: 'colour', group: 'colour', default: '#ffffff' },
      { name: '--border-width', label: 'Bottom border', type: 'length', group: 'border', default: '1px', min: 0, max: 6, step: 1 },
      { name: '--border-colour', label: 'Border colour', type: 'colour', group: 'border', default: '#e5e7eb' },
      { name: '--shadow', label: 'Shadow', type: 'shadow', group: 'shadow', default: 'none' },
      { name: '--font-size', label: 'Text size', type: 'length', group: 'typography', default: '15px', min: 12, max: 22, step: 1 },
      ...motion(150),
    ],
  },
  {
    name: 'Pulse badge',
    category: 'animations',
    tags: ['studio', 'pulse', 'attention'],
    html: '<span class="ws-pulse"><span class="ws-pulse__dot"></span> New classes this week</span>',
    css: `.ws-pulse { display: inline-flex; align-items: center; gap: 10px; padding: 8px 14px; border-radius: var(--radius);
  background: var(--bg); color: var(--text); font-size: 14px; font-weight: 600; }
.ws-pulse__dot { width: 10px; height: 10px; border-radius: 50%; background: var(--dot); position: relative; }
.ws-pulse__dot::after { content: ""; position: absolute; inset: 0; border-radius: 50%; background: var(--dot);
  animation: ws-pulse-ring var(--speed) var(--easing) var(--delay) var(--iterations); }
@keyframes ws-pulse-ring { from { transform: scale(1); opacity: 0.7; } to { transform: scale(var(--distance)); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .ws-pulse__dot::after { animation: none; } }`,
    params: [
      { name: '--radius', label: 'Corner radius', type: 'length', group: 'radius', default: '999px', min: 0, max: 999, step: 1 },
      { name: '--bg', label: 'Background', type: 'colour', group: 'colour', default: '#ecfdf5' },
      { name: '--text', label: 'Text', type: 'colour', group: 'colour', default: '#065f46' },
      { name: '--dot', label: 'Dot', type: 'colour', group: 'colour', default: '#10b981' },
      { name: '--speed', label: 'Speed (one pulse)', type: 'time', group: 'animation', default: '1400ms', min: 200, max: 5000, step: 50 },
      { name: '--distance', label: 'Pulse size', type: 'number', group: 'animation', default: '2.6', min: 1, max: 5, step: 0.1 },
      { name: '--delay', label: 'Delay', type: 'time', group: 'animation', default: '0ms', min: 0, max: 3000, step: 50 },
      { name: '--iterations', label: 'Repeats', type: 'select', group: 'animation', default: 'infinite', options: ['1', '2', '3', '5', 'infinite'] },
      { name: '--easing', label: 'Easing', type: 'easing', group: 'motion', default: 'ease-out' },
    ],
  },
  ...STARTER_COLLECTION,
  ...STARTER_SHADERS,
];
