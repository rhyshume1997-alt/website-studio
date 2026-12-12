// Stage 2b (D-038): the rest of Studio's starter collection. Original work, written for Studio, no
// third-party code. Same rules as the first four (D-036): static HTML, scoped CSS, declared parameters,
// every parameter used by the CSS, and motion that respects prefers-reduced-motion. React and shader
// pieces need scripts, so they come with Stage 3c.
import type { StarterPiece } from './starter-pieces.ts';
import type { Param } from './studio-piece.ts';

const motion = (d = 180): Param[] => [
  { name: '--duration', label: 'Duration', type: 'time', group: 'motion', default: `${d}ms`, min: 0, max: 1200, step: 10 },
  { name: '--easing', label: 'Easing', type: 'easing', group: 'motion', default: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
];
const len = (name: string, label: string, group: Param['group'], d: number, min: number, max: number, step = 1, unit = 'px'): Param => ({ name, label, type: 'length', group, default: `${d}${unit}`, min, max, step });
const col = (name: string, label: string, d: string, group: Param['group'] = 'colour'): Param => ({ name, label, type: 'colour', group, default: d });
const num = (name: string, label: string, group: Param['group'], d: number, min: number, max: number, step = 0.01): Param => ({ name, label, type: 'number', group, default: String(d), min, max, step });
const sel = (name: string, label: string, group: Param['group'], d: string, options: string[]): Param => ({ name, label, type: 'select', group, default: d, options });
const shadow = (name: string, label: string, d: string, group: Param['group'] = 'shadow'): Param => ({ name, label, type: 'shadow', group, default: d });
const time = (name: string, label: string, group: Param['group'], d: number, min: number, max: number, step = 10): Param => ({ name, label, type: 'time', group, default: `${d}ms`, min, max, step });
const WEIGHTS = ['400', '500', '600', '700', '800'];
const FAMILIES = ['system-ui', 'serif', 'sans-serif', 'monospace'];
const calm = (s: string) => `@media (prefers-reduced-motion: reduce) { ${s} { transition: none; animation: none; } }`;

export const STARTER_COLLECTION: StarterPiece[] = [
  // ---------------------------------------------------------------- cards
  {
    name: 'Feature card',
    category: 'cards',
    tags: ['studio', 'icon', 'accent bar'],
    html: '<article class="ws-feature">\n  <span class="ws-feature__icon" aria-hidden="true">★</span>\n  <h3 class="ws-feature__title">Friendly coaches</h3>\n  <p class="ws-feature__body">Every session is led by someone who knows your name.</p>\n  <a class="ws-feature__link" href="#more">Find out more →</a>\n</article>',
    css: `.ws-feature { box-sizing: border-box; width: var(--width); padding: var(--padding); display: grid; gap: var(--gap);
  background: var(--bg); color: var(--text); border-radius: var(--radius); border-top: var(--accent-bar) solid var(--accent); box-shadow: var(--shadow);
  transition: box-shadow var(--duration) var(--easing), transform var(--duration) var(--easing); }
.ws-feature:hover { box-shadow: var(--hover-shadow); transform: translateY(calc(-1 * var(--hover-lift))); }
.ws-feature__icon { display: inline-grid; place-items: center; width: var(--icon-size); height: var(--icon-size); border-radius: var(--icon-radius);
  background: var(--icon-bg); color: var(--accent); font-size: calc(var(--icon-size) * 0.5); }
.ws-feature__title { margin: 0; font-size: 1.2em; }
.ws-feature__body { margin: 0; line-height: 1.55; opacity: 0.85; }
.ws-feature__link { color: var(--accent); font-weight: 600; text-decoration: none; }
${calm('.ws-feature')} @media (prefers-reduced-motion: reduce) { .ws-feature:hover { transform: none; } }`,
    params: [
      len('--radius', 'Corner radius', 'radius', 14, 0, 40),
      len('--padding', 'Padding', 'spacing', 24, 8, 56),
      len('--gap', 'Gap between lines', 'spacing', 12, 0, 32),
      len('--width', 'Width', 'size', 300, 200, 560, 4),
      len('--icon-size', 'Icon size', 'size', 44, 24, 72),
      len('--icon-radius', 'Icon corners', 'radius', 12, 0, 36),
      col('--bg', 'Background', '#ffffff'),
      col('--text', 'Text', '#1f2937'),
      col('--accent', 'Accent', '#0f766e'),
      col('--icon-bg', 'Icon background', '#ccfbf1'),
      len('--accent-bar', 'Accent bar', 'border', 4, 0, 12),
      shadow('--shadow', 'Shadow', '0 2px 10px rgb(0 0 0 / 0.08)'),
      shadow('--hover-shadow', 'Hover shadow', '0 14px 30px rgb(0 0 0 / 0.14)', 'states'),
      len('--hover-lift', 'Hover lift', 'states', 3, 0, 16),
      ...motion(),
    ],
  },
  {
    name: 'Stat card',
    category: 'cards',
    tags: ['studio', 'number', 'highlight'],
    html: '<div class="ws-stat">\n  <p class="ws-stat__number">12</p>\n  <p class="ws-stat__label">classes every week</p>\n  <p class="ws-stat__note">Mornings, evenings and weekends</p>\n</div>',
    css: `.ws-stat { box-sizing: border-box; width: var(--width); padding: var(--padding); background: var(--bg); color: var(--text);
  border-radius: var(--radius); border: var(--border-width) solid var(--border-colour); text-align: var(--align); }
.ws-stat__number { margin: 0; font-size: var(--number-size); font-weight: var(--number-weight); line-height: 1; color: var(--number-colour); letter-spacing: var(--tracking); }
.ws-stat__label { margin: var(--gap) 0 0; font-weight: 600; }
.ws-stat__note { margin: 4px 0 0; font-size: 0.875em; opacity: var(--note-opacity); }`,
    params: [
      len('--radius', 'Corner radius', 'radius', 16, 0, 40),
      len('--padding', 'Padding', 'spacing', 24, 8, 56),
      len('--gap', 'Gap under the number', 'spacing', 8, 0, 24),
      len('--width', 'Width', 'size', 240, 160, 480, 4),
      col('--bg', 'Background', '#f8fafc'),
      col('--text', 'Text', '#0f172a'),
      col('--number-colour', 'Number colour', '#4338ca'),
      len('--border-width', 'Border width', 'border', 1, 0, 6),
      col('--border-colour', 'Border colour', '#e2e8f0', 'border'),
      sel('--align', 'Alignment', 'typography', 'left', ['left', 'center', 'right']),
      len('--number-size', 'Number size', 'typography', 56, 24, 96),
      sel('--number-weight', 'Number weight', 'typography', '800', WEIGHTS),
      len('--tracking', 'Number letter spacing', 'typography', -1, -4, 2, 0.5),
      num('--note-opacity', 'Note opacity', 'opacity', 0.7, 0.3, 1, 0.05),
    ],
  },
  // ---------------------------------------------------------------- buttons
  {
    name: 'Ghost button',
    category: 'buttons',
    tags: ['studio', 'outline', 'fills on hover'],
    html: '<a class="ws-ghost" href="#learn">Learn more</a>',
    css: `.ws-ghost { display: inline-block; padding: var(--pad-y) var(--pad-x); border: var(--border-width) solid var(--colour); border-radius: var(--radius);
  color: var(--colour); background: transparent; font-family: var(--font); font-weight: var(--weight); font-size: var(--font-size); text-decoration: none;
  transition: background-color var(--duration) var(--easing), color var(--duration) var(--easing), transform var(--duration) var(--easing); }
.ws-ghost:hover { background: var(--colour); color: var(--hover-text); }
.ws-ghost:active { transform: scale(var(--press-scale)); }
.ws-ghost:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
${calm('.ws-ghost')} @media (prefers-reduced-motion: reduce) { .ws-ghost:active { transform: none; } }`,
    params: [
      len('--radius', 'Corner radius', 'radius', 10, 0, 999),
      len('--pad-y', 'Padding top and bottom', 'spacing', 11, 4, 32),
      len('--pad-x', 'Padding left and right', 'spacing', 22, 8, 64),
      col('--colour', 'Colour', '#1d4ed8'),
      col('--hover-text', 'Hover text', '#ffffff', 'states'),
      col('--focus', 'Focus ring', '#93c5fd', 'states'),
      len('--border-width', 'Border width', 'border', 2, 1, 6),
      len('--font-size', 'Text size', 'typography', 16, 12, 24),
      sel('--font', 'Font', 'typography', 'system-ui', FAMILIES),
      sel('--weight', 'Weight', 'typography', '600', WEIGHTS),
      num('--press-scale', 'Press scale', 'states', 0.97, 0.85, 1),
      ...motion(160),
    ],
  },
  {
    name: 'Arrow link',
    category: 'buttons',
    tags: ['studio', 'text link', 'arrow'],
    html: '<a class="ws-arrow" href="#next">See the timetable</a>',
    css: `.ws-arrow { display: inline-flex; align-items: center; gap: var(--gap); color: var(--colour); font-size: var(--font-size); font-weight: var(--weight);
  text-decoration: underline; text-decoration-color: var(--underline); text-decoration-thickness: var(--thickness); text-underline-offset: var(--offset);
  transition: color var(--duration) var(--easing); }
.ws-arrow::after { content: "→"; transition: transform var(--duration) var(--easing); }
.ws-arrow:hover { color: var(--hover-colour); }
.ws-arrow:hover::after { transform: translateX(var(--nudge)); }
${calm('.ws-arrow, .ws-arrow::after')}`,
    params: [
      col('--colour', 'Colour', '#111827'),
      col('--hover-colour', 'Hover colour', '#2563eb', 'states'),
      col('--underline', 'Underline', '#93c5fd', 'border'),
      len('--thickness', 'Underline thickness', 'border', 2, 1, 6),
      len('--offset', 'Underline gap', 'spacing', 4, 0, 12),
      len('--gap', 'Gap before the arrow', 'spacing', 6, 0, 16),
      len('--font-size', 'Text size', 'typography', 17, 12, 28),
      sel('--weight', 'Weight', 'typography', '600', WEIGHTS),
      len('--nudge', 'Arrow nudge on hover', 'states', 4, 0, 16),
      ...motion(200),
    ],
  },
  // ---------------------------------------------------------------- navigation bars
  {
    name: 'Underline nav',
    category: 'nav',
    tags: ['studio', 'header', 'animated underline'],
    html: '<nav class="ws-unav" aria-label="Main">\n  <a class="ws-unav__brand" href="#home">Studio</a>\n  <div class="ws-unav__links">\n    <a href="#classes">Classes</a>\n    <a href="#team">Team</a>\n    <a href="#visit">Visit</a>\n  </div>\n</nav>',
    css: `.ws-unav { box-sizing: border-box; width: min(100%, var(--max-width)); display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: var(--gap); padding: var(--pad-y) var(--pad-x); background: var(--bg); color: var(--text); font-size: var(--font-size); }
.ws-unav__brand { font-weight: var(--brand-weight); }
.ws-unav__links { display: flex; flex-wrap: wrap; gap: var(--gap); }
.ws-unav a { position: relative; color: inherit; text-decoration: none; padding-bottom: 4px; }
.ws-unav a::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: var(--line); background: var(--accent);
  transform: scaleX(0); transform-origin: left; transition: transform var(--duration) var(--easing); }
.ws-unav a:hover::after, .ws-unav a:focus-visible::after { transform: scaleX(1); }
${calm('.ws-unav a::after')}`,
    params: [
      len('--pad-y', 'Padding top and bottom', 'spacing', 16, 4, 40),
      len('--pad-x', 'Padding left and right', 'spacing', 24, 8, 64),
      len('--gap', 'Gap between links', 'spacing', 24, 4, 48),
      len('--max-width', 'Maximum width', 'size', 960, 320, 1440, 8),
      col('--bg', 'Background', '#fffdf7'),
      col('--text', 'Text', '#1c1917'),
      col('--accent', 'Underline', '#ea580c'),
      len('--line', 'Underline thickness', 'border', 2, 1, 6),
      len('--font-size', 'Text size', 'typography', 15, 12, 22),
      sel('--brand-weight', 'Brand weight', 'typography', '800', WEIGHTS),
      ...motion(220),
    ],
  },
  {
    name: 'Floating nav',
    category: 'nav',
    tags: ['studio', 'pill', 'floating'],
    html: '<nav class="ws-float" aria-label="Main">\n  <a class="ws-float__brand" href="#home">Harbour</a>\n  <a href="#menu">Menu</a>\n  <a href="#book">Book</a>\n  <a class="ws-float__cta" href="#call">Call us</a>\n</nav>',
    css: `.ws-float { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--gap); padding: var(--pad); background: var(--bg); color: var(--text);
  border-radius: var(--radius); box-shadow: var(--shadow); border: var(--border-width) solid var(--border-colour); font-size: var(--font-size); }
.ws-float a { color: inherit; text-decoration: none; padding: 8px 12px; border-radius: max(0px, calc(var(--radius) - 4px)); transition: background-color var(--duration) var(--easing); }
.ws-float a:hover { background: var(--hover-bg); }
.ws-float__brand { font-weight: 800; }
.ws-float__cta { background: var(--accent); color: var(--accent-text) !important; }
${calm('.ws-float a')}`,
    params: [
      len('--radius', 'Corner radius', 'radius', 999, 0, 999),
      len('--pad', 'Padding', 'spacing', 6, 2, 24),
      len('--gap', 'Gap between links', 'spacing', 4, 0, 24),
      col('--bg', 'Background', '#ffffff'),
      col('--text', 'Text', '#0f172a'),
      col('--hover-bg', 'Link hover', '#f1f5f9', 'states'),
      col('--accent', 'Button background', '#0f172a'),
      col('--accent-text', 'Button text', '#ffffff'),
      len('--border-width', 'Border width', 'border', 1, 0, 4),
      col('--border-colour', 'Border colour', '#e2e8f0', 'border'),
      shadow('--shadow', 'Shadow', '0 8px 24px rgb(15 23 42 / 0.12)'),
      len('--font-size', 'Text size', 'typography', 15, 12, 20),
      ...motion(150),
    ],
  },
  // ---------------------------------------------------------------- menus
  {
    name: 'Hover dropdown',
    category: 'menus',
    tags: ['studio', 'dropdown', 'no script'],
    html: '<div class="ws-hmenu">\n  <a class="ws-hmenu__trigger" href="#services">Services ▾</a>\n  <ul class="ws-hmenu__list">\n    <li><a href="#swim">Swimming</a></li>\n    <li><a href="#gym">Gym</a></li>\n    <li><a href="#yoga">Yoga</a></li>\n  </ul>\n</div>',
    css: `.ws-hmenu { position: relative; display: inline-block; font-size: var(--font-size); }
.ws-hmenu__trigger { display: inline-block; padding: 10px 16px; border-radius: var(--radius); background: var(--bg); color: var(--text); text-decoration: none;
  font-weight: 600; border: var(--border-width) solid var(--border-colour); transition: background-color var(--duration) var(--easing); }
.ws-hmenu:hover .ws-hmenu__trigger, .ws-hmenu:focus-within .ws-hmenu__trigger { background: var(--hover-bg); }
.ws-hmenu__list { position: absolute; z-index: 1; top: calc(100% + var(--offset)); left: 0; min-width: var(--width); margin: 0; padding: 6px; list-style: none;
  background: var(--panel-bg); border-radius: var(--radius); box-shadow: var(--shadow); opacity: 0; visibility: hidden; transform: translateY(-4px);
  transition: opacity var(--duration) var(--easing), transform var(--duration) var(--easing), visibility var(--duration); }
.ws-hmenu:hover .ws-hmenu__list, .ws-hmenu:focus-within .ws-hmenu__list { opacity: 1; visibility: visible; transform: none; }
.ws-hmenu__list a { display: block; padding: 8px 12px; border-radius: 8px; color: var(--text); text-decoration: none; }
.ws-hmenu__list a:hover { background: var(--hover-bg); }
${calm('.ws-hmenu__trigger, .ws-hmenu__list')}`,
    params: [
      len('--radius', 'Corner radius', 'radius', 10, 0, 24),
      len('--offset', 'Gap below the button', 'spacing', 6, 0, 16),
      len('--width', 'Menu width', 'size', 200, 140, 320, 4),
      col('--bg', 'Button background', '#ffffff'),
      col('--text', 'Text', '#111827'),
      col('--panel-bg', 'Menu background', '#ffffff'),
      col('--hover-bg', 'Hover background', '#eef2ff', 'states'),
      len('--border-width', 'Border width', 'border', 1, 0, 4),
      col('--border-colour', 'Border colour', '#d1d5db', 'border'),
      shadow('--shadow', 'Shadow', '0 12px 28px rgb(0 0 0 / 0.14)'),
      len('--font-size', 'Text size', 'typography', 15, 12, 20),
      ...motion(160),
    ],
  },
  {
    name: 'Side menu',
    category: 'menus',
    tags: ['studio', 'sidebar', 'current page'],
    html: '<nav class="ws-side" aria-label="Section">\n  <a class="ws-side__item ws-side__item--current" href="#overview" aria-current="page">Overview</a>\n  <a class="ws-side__item" href="#classes">Classes</a>\n  <a class="ws-side__item" href="#membership">Membership</a>\n  <a class="ws-side__item" href="#questions">Questions</a>\n</nav>',
    css: `.ws-side { box-sizing: border-box; width: var(--width); display: grid; gap: var(--gap); padding: var(--pad); background: var(--bg); border-radius: var(--radius); font-size: var(--font-size); }
.ws-side__item { padding: 10px 14px; border-radius: 8px; color: var(--text); text-decoration: none; border-left: var(--marker) solid transparent;
  transition: background-color var(--duration) var(--easing); }
.ws-side__item:hover { background: var(--hover-bg); }
.ws-side__item--current { background: var(--current-bg); color: var(--current-text); border-left-color: var(--accent); font-weight: 600; }
${calm('.ws-side__item')}`,
    params: [
      len('--width', 'Width', 'size', 220, 160, 320, 4),
      len('--gap', 'Gap between items', 'spacing', 4, 0, 12),
      len('--pad', 'Padding', 'spacing', 8, 0, 24),
      len('--radius', 'Corner radius', 'radius', 12, 0, 24),
      col('--bg', 'Background', '#f8fafc'),
      col('--text', 'Text', '#334155'),
      col('--hover-bg', 'Hover background', '#e2e8f0', 'states'),
      col('--current-bg', 'Current page background', '#ffffff'),
      col('--current-text', 'Current page text', '#0f172a'),
      col('--accent', 'Current page marker', '#7c3aed', 'border'),
      len('--marker', 'Marker width', 'border', 3, 0, 6),
      len('--font-size', 'Text size', 'typography', 15, 12, 20),
      ...motion(140),
    ],
  },
  {
    name: 'Tab bar',
    category: 'menus',
    tags: ['studio', 'tabs', 'segmented'],
    html: '<nav class="ws-tabs" aria-label="Days">\n  <a class="ws-tabs__tab ws-tabs__tab--current" href="#mon" aria-current="true">Monday</a>\n  <a class="ws-tabs__tab" href="#tue">Tuesday</a>\n  <a class="ws-tabs__tab" href="#wed">Wednesday</a>\n</nav>',
    css: `.ws-tabs { display: inline-flex; flex-wrap: wrap; gap: var(--gap); padding: var(--pad); background: var(--track); border-radius: var(--radius); font-size: var(--font-size); }
.ws-tabs__tab { padding: 8px 16px; border-radius: max(0px, calc(var(--radius) - var(--pad))); color: var(--text); text-decoration: none; font-weight: 600;
  transition: background-color var(--duration) var(--easing), color var(--duration) var(--easing); }
.ws-tabs__tab:hover { color: var(--hover-text); }
.ws-tabs__tab--current { background: var(--current-bg); color: var(--current-text); box-shadow: var(--shadow); }
${calm('.ws-tabs__tab')}`,
    params: [
      len('--gap', 'Gap between tabs', 'spacing', 4, 0, 12),
      len('--pad', 'Padding', 'spacing', 4, 2, 10),
      len('--radius', 'Corner radius', 'radius', 12, 0, 999),
      col('--track', 'Track', '#f1f5f9'),
      col('--text', 'Text', '#475569'),
      col('--hover-text', 'Hover text', '#0f172a', 'states'),
      col('--current-bg', 'Current tab', '#ffffff'),
      col('--current-text', 'Current tab text', '#0f172a'),
      shadow('--shadow', 'Current tab shadow', '0 1px 3px rgb(0 0 0 / 0.12)'),
      len('--font-size', 'Text size', 'typography', 14, 12, 20),
      ...motion(140),
    ],
  },
  // ---------------------------------------------------------------- headers and heroes
  {
    name: 'Centred hero',
    category: 'heroes',
    tags: ['studio', 'hero', 'call to action'],
    html: '<section class="ws-chero">\n  <p class="ws-chero__eyebrow">New this autumn</p>\n  <h1 class="ws-chero__title">Learn to swim with people who care</h1>\n  <p class="ws-chero__lede">Small classes for every age, in a warm pool, with coaches who stay with you.</p>\n  <a class="ws-chero__cta" href="#join">Join a class</a>\n</section>',
    css: `.ws-chero { box-sizing: border-box; width: min(100%, var(--max-width)); padding: var(--pad-y) var(--pad-x); text-align: center; background: var(--bg); color: var(--text);
  border-radius: var(--radius); display: grid; justify-items: center; gap: var(--gap); }
.ws-chero__eyebrow { margin: 0; font-size: 0.8em; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent); }
.ws-chero__title { margin: 0; font-size: var(--title-size); line-height: 1.1; font-weight: var(--title-weight); max-width: 18ch; }
.ws-chero__lede { margin: 0; max-width: 46ch; opacity: 0.85; font-size: var(--lede-size); }
.ws-chero__cta { margin-top: 8px; padding: 12px 22px; border-radius: 999px; background: var(--accent); color: var(--cta-text); text-decoration: none; font-weight: 600;
  transition: transform var(--duration) var(--easing); }
.ws-chero__cta:hover { transform: translateY(-2px); }
${calm('.ws-chero__cta')} @media (prefers-reduced-motion: reduce) { .ws-chero__cta:hover { transform: none; } }`,
    params: [
      len('--max-width', 'Maximum width', 'size', 760, 480, 1200, 8),
      len('--pad-y', 'Padding top and bottom', 'spacing', 56, 16, 120),
      len('--pad-x', 'Padding left and right', 'spacing', 32, 16, 80),
      len('--gap', 'Gap between lines', 'spacing', 14, 4, 40),
      len('--radius', 'Corner radius', 'radius', 24, 0, 48),
      col('--bg', 'Background', '#eff6ff'),
      col('--text', 'Text', '#0f172a'),
      col('--accent', 'Accent', '#2563eb'),
      col('--cta-text', 'Button text', '#ffffff'),
      len('--title-size', 'Heading size', 'typography', 44, 24, 72),
      sel('--title-weight', 'Heading weight', 'typography', '800', WEIGHTS),
      len('--lede-size', 'Intro size', 'typography', 18, 14, 24),
      ...motion(180),
    ],
  },
  {
    name: 'Split hero',
    category: 'heroes',
    tags: ['studio', 'hero', 'two columns'],
    html: '<section class="ws-split">\n  <div class="ws-split__text">\n    <h1 class="ws-split__title">Fresh bread, baked before you wake</h1>\n    <p class="ws-split__lede">Order by 8pm and collect warm loaves from 7am.</p>\n    <div class="ws-split__actions">\n      <a class="ws-split__primary" href="#order">Order now</a>\n      <a class="ws-split__secondary" href="#menu">See the menu</a>\n    </div>\n  </div>\n  <div class="ws-split__panel" aria-hidden="true"></div>\n</section>',
    css: `.ws-split { box-sizing: border-box; width: min(100%, var(--max-width)); display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--gap);
  align-items: center; padding: var(--pad); background: var(--bg); color: var(--text); border-radius: var(--radius); }
.ws-split__text { display: grid; gap: 14px; }
.ws-split__title { margin: 0; font-size: var(--title-size); line-height: 1.1; }
.ws-split__lede { margin: 0; opacity: 0.85; }
.ws-split__actions { display: flex; flex-wrap: wrap; gap: 10px; }
.ws-split__primary, .ws-split__secondary { padding: 11px 20px; border-radius: var(--button-radius); text-decoration: none; font-weight: 600; transition: filter var(--duration) var(--easing); }
.ws-split__primary { background: var(--accent); color: var(--accent-text); }
.ws-split__secondary { color: var(--text); border: 2px solid currentColor; }
.ws-split__primary:hover, .ws-split__secondary:hover { filter: brightness(var(--hover-brightness)); }
.ws-split__panel { min-height: var(--panel-height); border-radius: calc(var(--radius) * 0.75); background: linear-gradient(var(--panel-angle), var(--panel-from), var(--panel-to)); }
${calm('.ws-split__primary, .ws-split__secondary')}`,
    params: [
      len('--max-width', 'Maximum width', 'size', 960, 480, 1280, 8),
      len('--pad', 'Padding', 'spacing', 40, 16, 80),
      len('--gap', 'Gap between columns', 'spacing', 40, 16, 80),
      len('--radius', 'Corner radius', 'radius', 20, 0, 48),
      col('--bg', 'Background', '#fffbeb'),
      col('--text', 'Text', '#292524'),
      col('--accent', 'Main button', '#b45309'),
      col('--accent-text', 'Main button text', '#ffffff'),
      len('--title-size', 'Heading size', 'typography', 40, 24, 64),
      len('--button-radius', 'Button corners', 'radius', 10, 0, 999),
      num('--hover-brightness', 'Hover brightness', 'states', 1.08, 0.8, 1.2),
      len('--panel-height', 'Picture panel height', 'size', 260, 120, 480, 4),
      sel('--panel-angle', 'Panel gradient angle', 'colour', '135deg', ['90deg', '135deg', '180deg', '225deg']),
      col('--panel-from', 'Panel colour 1', '#fcd34d'),
      col('--panel-to', 'Panel colour 2', '#f97316'),
      ...motion(160),
    ],
  },
  {
    name: 'Page banner',
    category: 'heroes',
    tags: ['studio', 'page header', 'breadcrumb'],
    html: '<header class="ws-banner">\n  <p class="ws-banner__crumbs"><a href="#home">Home</a> / <span>Classes</span></p>\n  <h1 class="ws-banner__title">Classes</h1>\n  <p class="ws-banner__lede">Find the right session for you.</p>\n</header>',
    css: `.ws-banner { box-sizing: border-box; width: 100%; padding: var(--pad-y) var(--pad-x); background: var(--bg); color: var(--text);
  border-bottom: var(--border-width) solid var(--border-colour); text-align: var(--align); }
.ws-banner__crumbs { margin: 0 0 var(--gap); font-size: 0.875em; opacity: var(--crumb-opacity); }
.ws-banner__crumbs a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
.ws-banner__crumbs a:hover { color: var(--accent); }
.ws-banner__title { margin: 0; font-size: var(--title-size); font-weight: var(--title-weight); letter-spacing: var(--tracking); }
.ws-banner__lede { margin: var(--gap) 0 0; opacity: 0.85; }`,
    params: [
      len('--pad-y', 'Padding top and bottom', 'spacing', 40, 12, 120),
      len('--pad-x', 'Padding left and right', 'spacing', 32, 12, 80),
      len('--gap', 'Gap between lines', 'spacing', 10, 0, 32),
      col('--bg', 'Background', '#f0fdf4'),
      col('--text', 'Text', '#14532d'),
      col('--accent', 'Link hover', '#16a34a', 'states'),
      len('--border-width', 'Bottom border', 'border', 1, 0, 8),
      col('--border-colour', 'Border colour', '#bbf7d0', 'border'),
      sel('--align', 'Alignment', 'typography', 'left', ['left', 'center', 'right']),
      num('--crumb-opacity', 'Breadcrumb opacity', 'opacity', 0.75, 0.3, 1, 0.05),
      len('--title-size', 'Heading size', 'typography', 40, 24, 72),
      sel('--title-weight', 'Heading weight', 'typography', '800', WEIGHTS),
      len('--tracking', 'Heading letter spacing', 'typography', -1, -4, 4, 0.5),
    ],
  },
  // ---------------------------------------------------------------- footers
  {
    name: 'Simple footer',
    category: 'footers',
    tags: ['studio', 'footer', 'links'],
    html: '<footer class="ws-sfoot">\n  <p class="ws-sfoot__copy">© 2026 Riverside Studio</p>\n  <nav class="ws-sfoot__links" aria-label="Footer">\n    <a href="#privacy">Privacy</a>\n    <a href="#terms">Terms</a>\n    <a href="#contact">Contact</a>\n  </nav>\n</footer>',
    css: `.ws-sfoot { box-sizing: border-box; width: min(100%, var(--max-width)); display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
  gap: var(--gap); padding: var(--pad-y) var(--pad-x); background: var(--bg); color: var(--text); border-top: var(--border-width) solid var(--border-colour); font-size: var(--font-size); }
.ws-sfoot__copy { margin: 0; opacity: var(--muted); }
.ws-sfoot__links { display: flex; flex-wrap: wrap; gap: var(--gap); }
.ws-sfoot__links a { color: inherit; text-decoration: none; transition: color var(--duration) var(--easing); }
.ws-sfoot__links a:hover { color: var(--hover-text); }
${calm('.ws-sfoot__links a')}`,
    params: [
      len('--max-width', 'Maximum width', 'size', 960, 320, 1440, 8),
      len('--pad-y', 'Padding top and bottom', 'spacing', 20, 8, 64),
      len('--pad-x', 'Padding left and right', 'spacing', 24, 8, 64),
      len('--gap', 'Gap', 'spacing', 20, 4, 48),
      col('--bg', 'Background', '#ffffff'),
      col('--text', 'Text', '#374151'),
      col('--hover-text', 'Link hover', '#111827', 'states'),
      len('--border-width', 'Top border', 'border', 1, 0, 6),
      col('--border-colour', 'Border colour', '#e5e7eb', 'border'),
      num('--muted', 'Copyright opacity', 'opacity', 0.7, 0.3, 1, 0.05),
      len('--font-size', 'Text size', 'typography', 14, 12, 18),
      ...motion(140),
    ],
  },
  {
    name: 'Column footer',
    category: 'footers',
    tags: ['studio', 'footer', 'columns'],
    html: '<footer class="ws-cfoot">\n  <div class="ws-cfoot__brand"><strong>Riverside Studio</strong><p>Classes for every body, since 2012.</p></div>\n  <div>\n    <h4 class="ws-cfoot__head">Visit</h4>\n    <ul class="ws-cfoot__list"><li><a href="#find">Find us</a></li><li><a href="#times">Opening times</a></li></ul>\n  </div>\n  <div>\n    <h4 class="ws-cfoot__head">Learn</h4>\n    <ul class="ws-cfoot__list"><li><a href="#classes">Classes</a></li><li><a href="#team">Coaches</a></li></ul>\n  </div>\n</footer>',
    css: `.ws-cfoot { box-sizing: border-box; width: min(100%, var(--max-width)); display: grid; grid-template-columns: repeat(auto-fit, minmax(var(--column-min), 1fr));
  gap: var(--gap); padding: var(--pad); background: var(--bg); color: var(--text); font-size: var(--font-size); border-radius: var(--radius); }
.ws-cfoot__brand p { margin: 6px 0 0; opacity: 0.75; }
.ws-cfoot__head { margin: 0 0 8px; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.08em; color: var(--heading); }
.ws-cfoot__list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--link-gap); }
.ws-cfoot__list a { color: inherit; text-decoration: none; opacity: 0.85; transition: opacity var(--duration) var(--easing), color var(--duration) var(--easing); }
.ws-cfoot__list a:hover { opacity: 1; color: var(--hover-text); }
${calm('.ws-cfoot__list a')}`,
    params: [
      len('--max-width', 'Maximum width', 'size', 960, 320, 1440, 8),
      len('--column-min', 'Narrowest column', 'size', 160, 120, 280, 4),
      len('--gap', 'Gap between columns', 'spacing', 32, 8, 64),
      len('--link-gap', 'Gap between links', 'spacing', 8, 2, 20),
      len('--pad', 'Padding', 'spacing', 32, 8, 64),
      len('--radius', 'Corner radius', 'radius', 0, 0, 32),
      col('--bg', 'Background', '#111827'),
      col('--text', 'Text', '#e5e7eb'),
      col('--heading', 'Column headings', '#9ca3af'),
      col('--hover-text', 'Link hover', '#ffffff', 'states'),
      len('--font-size', 'Text size', 'typography', 14, 12, 18),
      ...motion(140),
    ],
  },
  {
    name: 'Sign-off band',
    category: 'footers',
    tags: ['studio', 'footer', 'call to action'],
    html: '<footer class="ws-band">\n  <p class="ws-band__text">Ready to start? Your first class is on us.</p>\n  <a class="ws-band__cta" href="#book">Book a free class</a>\n</footer>',
    css: `.ws-band { box-sizing: border-box; width: min(100%, var(--max-width)); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: var(--gap); padding: var(--pad-y) var(--pad-x); background: var(--bg); color: var(--text); border-radius: var(--radius); }
.ws-band__text { margin: 0; font-size: var(--text-size); font-weight: var(--text-weight); }
.ws-band__cta { padding: 12px 22px; border-radius: var(--button-radius); background: var(--button-bg); color: var(--button-text); text-decoration: none; font-weight: 700;
  transition: transform var(--duration) var(--easing), box-shadow var(--duration) var(--easing); }
.ws-band__cta:hover { transform: translateY(-2px); box-shadow: var(--hover-shadow); }
${calm('.ws-band__cta')} @media (prefers-reduced-motion: reduce) { .ws-band__cta:hover { transform: none; } }`,
    params: [
      len('--max-width', 'Maximum width', 'size', 960, 320, 1440, 8),
      len('--pad-y', 'Padding top and bottom', 'spacing', 28, 8, 80),
      len('--pad-x', 'Padding left and right', 'spacing', 32, 8, 80),
      len('--gap', 'Gap', 'spacing', 16, 4, 48),
      len('--radius', 'Corner radius', 'radius', 20, 0, 48),
      col('--bg', 'Background', '#312e81'),
      col('--text', 'Text', '#ffffff'),
      len('--text-size', 'Text size', 'typography', 22, 14, 36),
      sel('--text-weight', 'Text weight', 'typography', '700', WEIGHTS),
      len('--button-radius', 'Button corners', 'radius', 999, 0, 999),
      col('--button-bg', 'Button background', '#facc15'),
      col('--button-text', 'Button text', '#1e1b4b'),
      shadow('--hover-shadow', 'Hover shadow', '0 10px 24px rgb(0 0 0 / 0.25)', 'states'),
      ...motion(160),
    ],
  },
  // ---------------------------------------------------------------- forms
  {
    name: 'Contact form',
    category: 'forms',
    tags: ['studio', 'form', 'contact'],
    html: '<form class="ws-form">\n  <label class="ws-form__field">Your name<input class="ws-form__input" type="text" name="name" autocomplete="name"></label>\n  <label class="ws-form__field">Email<input class="ws-form__input" type="email" name="email" autocomplete="email"></label>\n  <label class="ws-form__field">Message<textarea class="ws-form__input" name="message" rows="4"></textarea></label>\n  <button class="ws-form__button" type="submit">Send message</button>\n</form>',
    css: `.ws-form { box-sizing: border-box; width: var(--width); display: grid; gap: var(--gap); padding: var(--pad); background: var(--bg); color: var(--text);
  border-radius: var(--radius); font-size: var(--font-size); }
.ws-form__field { display: grid; gap: 6px; font-weight: 600; }
.ws-form__input { font: inherit; font-weight: 400; padding: 10px 12px; border: var(--border-width) solid var(--border-colour); border-radius: var(--input-radius);
  background: var(--input-bg); color: inherit; caret-color: var(--accent); }
.ws-form__input:focus { outline: 3px solid var(--accent); outline-offset: 1px; }
.ws-form__button { justify-self: start; padding: 11px 20px; border: 0; border-radius: var(--input-radius); background: var(--accent); color: var(--button-text);
  font: inherit; font-weight: 700; cursor: pointer; transition: filter var(--duration) var(--easing); }
.ws-form__button:hover { filter: brightness(1.1); }
${calm('.ws-form__button')}`,
    params: [
      len('--width', 'Width', 'size', 360, 240, 560, 4),
      len('--gap', 'Gap between fields', 'spacing', 14, 4, 32),
      len('--pad', 'Padding', 'spacing', 24, 0, 48),
      len('--radius', 'Corner radius', 'radius', 16, 0, 32),
      len('--input-radius', 'Field corners', 'radius', 8, 0, 24),
      col('--bg', 'Background', '#ffffff'),
      col('--text', 'Text', '#111827'),
      col('--input-bg', 'Field background', '#f9fafb'),
      col('--accent', 'Accent', '#0d9488'),
      col('--button-text', 'Button text', '#ffffff'),
      len('--border-width', 'Field border', 'border', 1, 0, 4),
      col('--border-colour', 'Field border colour', '#d1d5db', 'border'),
      len('--font-size', 'Text size', 'typography', 15, 12, 20),
      ...motion(140),
    ],
  },
  {
    name: 'Newsletter sign-up',
    category: 'forms',
    tags: ['studio', 'form', 'email'],
    html: '<form class="ws-news">\n  <label class="ws-news__label" for="ws-news-email">Get our monthly news</label>\n  <div class="ws-news__row">\n    <input class="ws-news__input" id="ws-news-email" type="email" name="email" placeholder="you@example.com" autocomplete="email">\n    <button class="ws-news__button" type="submit">Sign up</button>\n  </div>\n  <p class="ws-news__note">One email a month. Leave any time.</p>\n</form>',
    css: `.ws-news { box-sizing: border-box; width: var(--width); display: grid; gap: var(--gap); padding: var(--pad); background: var(--bg); color: var(--text); border-radius: var(--radius); }
.ws-news__label { font-weight: 700; font-size: var(--label-size); }
.ws-news__row { display: flex; gap: 8px; padding: 4px; background: var(--field-bg); border: var(--border-width) solid var(--border-colour); border-radius: var(--field-radius); }
.ws-news__row:focus-within { border-color: var(--accent); }
.ws-news__input { flex: 1; min-width: 0; border: 0; background: transparent; padding: 8px 10px; font: inherit; color: inherit; caret-color: var(--accent); outline: none; }
.ws-news__button { border: 0; padding: 8px 16px; border-radius: max(0px, calc(var(--field-radius) - 4px)); background: var(--accent); color: var(--button-text);
  font: inherit; font-weight: 700; cursor: pointer; transition: transform var(--duration) var(--easing); }
.ws-news__button:active { transform: scale(var(--press-scale)); }
.ws-news__note { margin: 0; font-size: 0.8em; opacity: var(--note-opacity); }
${calm('.ws-news__button')} @media (prefers-reduced-motion: reduce) { .ws-news__button:active { transform: none; } }`,
    params: [
      len('--width', 'Width', 'size', 380, 240, 560, 4),
      len('--gap', 'Gap', 'spacing', 10, 4, 24),
      len('--pad', 'Padding', 'spacing', 24, 0, 48),
      len('--radius', 'Corner radius', 'radius', 18, 0, 32),
      len('--field-radius', 'Field corners', 'radius', 999, 4, 999),
      col('--bg', 'Background', '#fdf4ff'),
      col('--text', 'Text', '#3b0764'),
      col('--field-bg', 'Field background', '#ffffff'),
      col('--accent', 'Accent', '#9333ea'),
      col('--button-text', 'Button text', '#ffffff'),
      len('--border-width', 'Field border', 'border', 1, 0, 4),
      col('--border-colour', 'Field border colour', '#e9d5ff', 'border'),
      len('--label-size', 'Heading size', 'typography', 18, 14, 28),
      num('--note-opacity', 'Note opacity', 'opacity', 0.7, 0.3, 1, 0.05),
      num('--press-scale', 'Press scale', 'states', 0.96, 0.85, 1),
      ...motion(120),
    ],
  },
  {
    name: 'Search field',
    category: 'forms',
    tags: ['studio', 'form', 'search'],
    html: '<form class="ws-search" role="search">\n  <label class="ws-search__label" for="ws-search-q">Search</label>\n  <input class="ws-search__input" id="ws-search-q" type="search" name="q" placeholder="Search classes">\n  <button class="ws-search__button" type="submit">Go</button>\n</form>',
    css: `.ws-search { display: inline-flex; align-items: center; gap: var(--gap); padding: var(--pad); background: var(--bg); border: var(--border-width) solid var(--border-colour);
  border-radius: var(--radius); box-shadow: var(--shadow); font-size: var(--font-size); }
.ws-search:focus-within { box-shadow: 0 0 0 3px var(--focus); }
.ws-search__label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.ws-search__input { width: var(--input-width); border: 0; background: transparent; font: inherit; color: var(--text); padding: 6px 8px; outline: none; caret-color: var(--focus); }
.ws-search__button { border: 0; padding: 8px 14px; border-radius: max(0px, calc(var(--radius) - var(--pad))); background: var(--button-bg); color: var(--button-text);
  font: inherit; font-weight: 700; cursor: pointer; }
.ws-search__button:hover { background: var(--button-hover); }`,
    params: [
      len('--radius', 'Corner radius', 'radius', 999, 0, 999),
      len('--pad', 'Padding', 'spacing', 4, 2, 12),
      len('--gap', 'Gap', 'spacing', 4, 0, 16),
      len('--input-width', 'Field width', 'size', 220, 120, 360, 4),
      col('--bg', 'Background', '#ffffff'),
      col('--text', 'Text', '#111827'),
      col('--focus', 'Focus ring', '#a5b4fc', 'states'),
      col('--button-bg', 'Button background', '#4f46e5'),
      col('--button-text', 'Button text', '#ffffff'),
      col('--button-hover', 'Button hover', '#4338ca', 'states'),
      len('--border-width', 'Border width', 'border', 1, 0, 4),
      col('--border-colour', 'Border colour', '#d1d5db', 'border'),
      shadow('--shadow', 'Shadow', '0 2px 8px rgb(0 0 0 / 0.06)'),
      len('--font-size', 'Text size', 'typography', 15, 12, 20),
    ],
  },
  // ---------------------------------------------------------------- carousels (no script: scroll snapping and CSS motion)
  {
    name: 'Snap card row',
    category: 'carousels',
    tags: ['studio', 'scroll snap', 'no script'],
    html: '<section class="ws-snap" aria-label="Classes" tabindex="0">\n  <article class="ws-snap__card"><h3>Swim</h3><p>Lengths and lessons.</p></article>\n  <article class="ws-snap__card"><h3>Lift</h3><p>Strength for every level.</p></article>\n  <article class="ws-snap__card"><h3>Stretch</h3><p>Slow, steady, calm.</p></article>\n  <article class="ws-snap__card"><h3>Cycle</h3><p>Music and hills.</p></article>\n</section>',
    css: `.ws-snap { box-sizing: border-box; width: min(100%, var(--width)); display: grid; grid-auto-flow: column; grid-auto-columns: var(--card-width); gap: var(--gap);
  overflow-x: auto; scroll-snap-type: x mandatory; padding: var(--pad); background: var(--bg); border-radius: var(--radius); scrollbar-color: var(--bar) transparent; }
.ws-snap:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.ws-snap__card { scroll-snap-align: var(--align); padding: 18px; background: var(--card-bg); color: var(--text); border-radius: calc(var(--radius) * 0.75); box-shadow: var(--shadow); }
.ws-snap__card h3 { margin: 0 0 6px; }
.ws-snap__card p { margin: 0; opacity: 0.8; }`,
    params: [
      len('--width', 'Row width', 'size', 560, 280, 960, 8),
      len('--card-width', 'Card width', 'size', 220, 140, 360, 4),
      len('--gap', 'Gap between cards', 'spacing', 14, 4, 40),
      len('--pad', 'Padding', 'spacing', 14, 0, 40),
      len('--radius', 'Corner radius', 'radius', 18, 0, 40),
      col('--bg', 'Background', '#f1f5f9'),
      col('--card-bg', 'Card background', '#ffffff'),
      col('--text', 'Text', '#0f172a'),
      col('--bar', 'Scroll bar', '#94a3b8'),
      col('--focus', 'Focus ring', '#38bdf8', 'states'),
      sel('--align', 'Snap to', 'spacing', 'start', ['start', 'center', 'end']),
      shadow('--shadow', 'Card shadow', '0 2px 8px rgb(0 0 0 / 0.08)'),
    ],
  },
  {
    name: 'Name strip',
    category: 'carousels',
    tags: ['studio', 'marquee', 'no script'],
    html: '<div class="ws-strip" aria-label="Partners">\n  <div class="ws-strip__track">\n    <span>Acorn</span><span>Harbour</span><span>Meadow</span><span>Summit</span><span>Willow</span>\n    <span aria-hidden="true">Acorn</span><span aria-hidden="true">Harbour</span><span aria-hidden="true">Meadow</span><span aria-hidden="true">Summit</span><span aria-hidden="true">Willow</span>\n  </div>\n</div>',
    css: `.ws-strip { box-sizing: border-box; width: min(100%, var(--width)); overflow: hidden; padding: var(--pad-y) 0; background: var(--bg); border-radius: var(--radius);
  mask-image: linear-gradient(90deg, transparent, #000 var(--fade), #000 calc(100% - var(--fade)), transparent); }
.ws-strip__track { display: flex; gap: var(--gap); width: max-content; animation: ws-strip-move var(--speed) linear infinite; }
.ws-strip:hover .ws-strip__track { animation-play-state: var(--hover-pause); }
.ws-strip__track span { font-weight: 800; font-size: var(--font-size); color: var(--text); white-space: nowrap; }
@keyframes ws-strip-move { to { transform: translateX(-50%); } }
${calm('.ws-strip__track')}`,
    params: [
      len('--width', 'Width', 'size', 560, 280, 1200, 8),
      len('--pad-y', 'Padding top and bottom', 'spacing', 18, 0, 48),
      len('--gap', 'Gap between names', 'spacing', 40, 8, 96),
      len('--fade', 'Edge fade', 'size', 48, 0, 120),
      len('--radius', 'Corner radius', 'radius', 14, 0, 40),
      col('--bg', 'Background', '#fafaf9'),
      col('--text', 'Text', '#57534e'),
      len('--font-size', 'Text size', 'typography', 20, 12, 36),
      time('--speed', 'Time for one loop', 'animation', 20000, 4000, 60000, 500),
      sel('--hover-pause', 'On hover', 'states', 'paused', ['paused', 'running']),
    ],
  },
  {
    name: 'Quote slider',
    category: 'carousels',
    tags: ['studio', 'testimonials', 'scroll snap'],
    html: '<section class="ws-quotes" aria-label="What people say" tabindex="0">\n  <figure class="ws-quotes__item"><blockquote>“The friendliest pool in town.”</blockquote><figcaption>Sam, member since 2021</figcaption></figure>\n  <figure class="ws-quotes__item"><blockquote>“I finally look forward to Mondays.”</blockquote><figcaption>Priya, evening classes</figcaption></figure>\n  <figure class="ws-quotes__item"><blockquote>“Patient, kind and properly expert.”</blockquote><figcaption>Tom, beginner course</figcaption></figure>\n</section>',
    css: `.ws-quotes { box-sizing: border-box; width: min(100%, var(--width)); display: flex; gap: var(--gap); overflow-x: auto; scroll-snap-type: x mandatory;
  scroll-padding: var(--pad); padding: var(--pad); background: var(--bg); border-radius: var(--radius); }
.ws-quotes:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.ws-quotes__item { flex: 0 0 100%; box-sizing: border-box; margin: 0; scroll-snap-align: start; padding: var(--item-pad); background: var(--card-bg);
  border-left: var(--bar) solid var(--accent); border-radius: calc(var(--radius) * 0.6); }
.ws-quotes__item blockquote { margin: 0; font-size: var(--quote-size); line-height: 1.4; color: var(--text); font-style: var(--quote-style); }
.ws-quotes__item figcaption { margin-top: 10px; font-size: 0.875em; opacity: 0.75; color: var(--text); }`,
    params: [
      len('--width', 'Width', 'size', 480, 280, 960, 8),
      len('--gap', 'Gap between quotes', 'spacing', 16, 0, 40),
      len('--pad', 'Padding', 'spacing', 16, 0, 40),
      len('--item-pad', 'Quote padding', 'spacing', 22, 8, 48),
      len('--radius', 'Corner radius', 'radius', 18, 0, 40),
      col('--bg', 'Background', '#fff7ed'),
      col('--card-bg', 'Quote background', '#ffffff'),
      col('--text', 'Text', '#431407'),
      col('--accent', 'Accent', '#ea580c'),
      len('--bar', 'Accent bar', 'border', 4, 0, 12),
      len('--quote-size', 'Quote size', 'typography', 20, 14, 32),
      sel('--quote-style', 'Quote style', 'typography', 'normal', ['normal', 'italic']),
    ],
  },
  // ---------------------------------------------------------------- typography
  {
    name: 'Display heading',
    category: 'typography',
    tags: ['studio', 'heading', 'eyebrow'],
    html: '<div class="ws-display">\n  <p class="ws-display__eyebrow">Our story</p>\n  <h2 class="ws-display__title">Made slowly, on purpose</h2>\n  <span class="ws-display__rule" aria-hidden="true"></span>\n</div>',
    css: `.ws-display { display: grid; justify-items: var(--align); text-align: var(--align); gap: var(--gap); color: var(--text);
  font-family: var(--font); font-size: var(--size); font-weight: var(--weight); line-height: var(--line-height); }
.ws-display__eyebrow { margin: 0; font-size: var(--eyebrow-size); letter-spacing: var(--eyebrow-tracking); text-transform: uppercase; font-weight: 700; color: var(--accent); }
.ws-display__title { margin: 0; font-size: var(--size); line-height: var(--line-height); font-weight: var(--weight); letter-spacing: var(--tracking); max-width: 16ch; }
.ws-display__rule { width: var(--rule-width); height: var(--rule-height); background: var(--accent); border-radius: 999px; }`,
    params: [
      sel('--font', 'Font', 'typography', 'serif', FAMILIES),
      sel('--align', 'Alignment', 'typography', 'start', ['start', 'center', 'end']),
      len('--gap', 'Gap between lines', 'spacing', 12, 0, 40),
      col('--text', 'Heading colour', '#1e293b'),
      col('--accent', 'Accent', '#db2777'),
      len('--eyebrow-size', 'Small label size', 'typography', 13, 10, 20),
      len('--eyebrow-tracking', 'Small label letter spacing', 'typography', 2, 0, 6, 0.5),
      len('--size', 'Heading size', 'typography', 56, 28, 96),
      num('--line-height', 'Line height', 'typography', 1.05, 0.9, 1.6, 0.05),
      sel('--weight', 'Heading weight', 'typography', '800', WEIGHTS),
      len('--tracking', 'Heading letter spacing', 'typography', -1, -4, 2, 0.5),
      len('--rule-width', 'Rule width', 'size', 64, 0, 160),
      len('--rule-height', 'Rule thickness', 'border', 4, 1, 12),
    ],
  },
  {
    name: 'Pull quote',
    category: 'typography',
    tags: ['studio', 'quote', 'editorial'],
    html: '<figure class="ws-pull">\n  <blockquote class="ws-pull__quote">Good teaching feels like being noticed.</blockquote>\n  <figcaption class="ws-pull__by">From a member\'s note</figcaption>\n</figure>',
    css: `.ws-pull { box-sizing: border-box; width: min(100%, var(--width)); margin: 0; padding: var(--pad); border-left: var(--bar) solid var(--accent); background: var(--bg); border-radius: var(--radius); }
.ws-pull__quote { margin: 0; font-family: var(--font); font-size: var(--size); line-height: 1.3; font-style: var(--style); color: var(--text); }
.ws-pull__quote::before { content: "“"; color: var(--accent); margin-right: 2px; }
.ws-pull__by { margin-top: var(--gap); font-size: 0.875em; color: var(--text); opacity: var(--by-opacity); }`,
    params: [
      len('--width', 'Width', 'size', 520, 240, 900, 8),
      len('--pad', 'Padding', 'spacing', 24, 0, 56),
      len('--gap', 'Gap under the quote', 'spacing', 12, 0, 32),
      len('--radius', 'Corner radius', 'radius', 4, 0, 24),
      len('--bar', 'Accent bar', 'border', 4, 0, 12),
      col('--bg', 'Background', '#f8fafc'),
      col('--text', 'Text', '#0f172a'),
      col('--accent', 'Accent', '#0891b2'),
      sel('--font', 'Font', 'typography', 'serif', FAMILIES),
      len('--size', 'Quote size', 'typography', 28, 16, 48),
      sel('--style', 'Style', 'typography', 'italic', ['italic', 'normal']),
      num('--by-opacity', 'Credit opacity', 'opacity', 0.7, 0.3, 1, 0.05),
    ],
  },
  {
    name: 'Article text',
    category: 'typography',
    tags: ['studio', 'body text', 'readable'],
    html: '<article class="ws-prose">\n  <h2>Before your first class</h2>\n  <p>Arrive ten minutes early so we can say hello and show you around. Bring water and something comfortable to move in.</p>\n  <ul>\n    <li>Lockers take a coin</li>\n    <li>Towels are free</li>\n  </ul>\n  <p>Questions? <a href="#ask">Ask us anything</a>.</p>\n</article>',
    css: `.ws-prose { box-sizing: border-box; max-width: var(--measure); color: var(--text); font-size: var(--size); line-height: var(--line-height); font-family: var(--font); }
.ws-prose h2 { margin: 0 0 var(--space); font-size: var(--heading-size); line-height: 1.2; color: var(--heading); }
.ws-prose p, .ws-prose ul { margin: 0 0 var(--space); }
.ws-prose li::marker { color: var(--accent); }
.ws-prose a { color: var(--accent); text-decoration-thickness: var(--underline); text-underline-offset: 3px; }
.ws-prose a:hover { color: var(--heading); }`,
    params: [
      len('--measure', 'Line length', 'size', 640, 320, 900, 8),
      len('--size', 'Text size', 'typography', 17, 13, 22),
      num('--line-height', 'Line height', 'typography', 1.65, 1.2, 2, 0.05),
      sel('--font', 'Font', 'typography', 'system-ui', FAMILIES),
      len('--heading-size', 'Heading size', 'typography', 26, 18, 40),
      len('--space', 'Space between paragraphs', 'spacing', 16, 4, 32),
      col('--text', 'Text', '#334155'),
      col('--heading', 'Heading', '#0f172a'),
      col('--accent', 'Links and bullets', '#2563eb'),
      len('--underline', 'Link underline', 'border', 1, 1, 4),
    ],
  },
  // ---------------------------------------------------------------- animations
  {
    name: 'Fade-up lines',
    category: 'animations',
    tags: ['studio', 'entrance', 'stagger'],
    html: '<div class="ws-reveal">\n  <p class="ws-reveal__line">Fresh.</p>\n  <p class="ws-reveal__line">Local.</p>\n  <p class="ws-reveal__line">Every morning.</p>\n</div>',
    css: `.ws-reveal { display: grid; gap: var(--gap); color: var(--text); font-size: var(--size); font-weight: 800; }
.ws-reveal__line { margin: 0; animation: ws-reveal-up var(--duration) var(--easing) both; }
.ws-reveal__line:nth-child(2) { animation-delay: var(--stagger); }
.ws-reveal__line:nth-child(3) { animation-delay: calc(var(--stagger) * 2); }
@keyframes ws-reveal-up { from { opacity: 0; transform: translateY(var(--distance)); } }
${calm('.ws-reveal__line')}`,
    params: [
      len('--gap', 'Gap between lines', 'spacing', 4, 0, 24),
      col('--text', 'Text', '#14532d'),
      len('--size', 'Text size', 'typography', 40, 16, 72),
      time('--duration', 'Duration of each line', 'animation', 1200, 200, 3000),
      time('--stagger', 'Delay between lines', 'animation', 150, 0, 800),
      len('--distance', 'Rise distance', 'animation', 24, 0, 80),
      { name: '--easing', label: 'Easing', type: 'easing', group: 'motion', default: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    ],
  },
  {
    name: 'Shimmer placeholder',
    category: 'animations',
    tags: ['studio', 'loading', 'skeleton'],
    html: '<div class="ws-shimmer" role="status" aria-label="Loading">\n  <span class="ws-shimmer__line"></span>\n  <span class="ws-shimmer__line"></span>\n  <span class="ws-shimmer__line ws-shimmer__line--short"></span>\n</div>',
    css: `.ws-shimmer { box-sizing: border-box; width: var(--width); display: grid; gap: var(--gap); padding: var(--pad); background: var(--bg); border-radius: var(--radius); }
.ws-shimmer__line { display: block; height: var(--line-height); border-radius: var(--line-radius);
  background: linear-gradient(90deg, var(--base) 0%, var(--shine) 50%, var(--base) 100%); background-size: 200% 100%;
  animation: ws-shimmer var(--speed) var(--easing) infinite; }
.ws-shimmer__line--short { width: 60%; }
@keyframes ws-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
${calm('.ws-shimmer__line')}`,
    params: [
      len('--width', 'Width', 'size', 320, 160, 560, 4),
      len('--gap', 'Gap between lines', 'spacing', 10, 2, 24),
      len('--pad', 'Padding', 'spacing', 20, 0, 40),
      len('--radius', 'Corner radius', 'radius', 14, 0, 32),
      len('--line-height', 'Line height', 'size', 14, 6, 28),
      len('--line-radius', 'Line corners', 'radius', 6, 0, 14),
      col('--bg', 'Background', '#ffffff'),
      col('--base', 'Line colour', '#e5e7eb'),
      col('--shine', 'Shine colour', '#f9fafb'),
      time('--speed', 'Time for one sweep', 'animation', 1400, 400, 4000, 50),
      { name: '--easing', label: 'Easing', type: 'easing', group: 'motion', default: 'ease-in-out' },
    ],
  },
];
