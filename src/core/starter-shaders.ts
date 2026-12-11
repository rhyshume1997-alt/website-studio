// Stage 3c (D-039): Studio's own shader starters. Original work, written for Studio, no third-party code.
// Each is a static piece (markup, scoped CSS, declared parameters) plus a GLSL fragment shader body that
// Studio's fixed WebGL2 runner draws into the piece's <canvas>. The CSS gives a still gradient underneath,
// so the piece still looks right when WebGL2 is unavailable. Every parameter is used by the CSS or read by
// the shader as a uniform (--speed becomes u_speed).
import type { StarterPiece } from './starter-pieces.ts';
import type { Param } from './studio-piece.ts';

const len = (name: string, label: string, group: Param['group'], d: number, min: number, max: number, step = 1): Param => ({ name, label, type: 'length', group, default: `${d}px`, min, max, step });
const col = (name: string, label: string, d: string): Param => ({ name, label, type: 'colour', group: 'colour', default: d });
const num = (name: string, label: string, group: Param['group'], d: number, min: number, max: number, step = 0.01): Param => ({ name, label, type: 'number', group, default: String(d), min, max, step });
const time = (name: string, label: string, d: number, min: number, max: number, step = 100): Param => ({ name, label, type: 'time', group: 'motion', default: `${d}ms`, min, max, step });

/** Shared layout: the canvas fills the piece; the text sits on top. */
const frame = (root: string) => `.${root} { position: relative; box-sizing: border-box; min-height: var(--height); padding: var(--padding); display: grid; place-content: center; text-align: center;
  color: var(--text); border-radius: var(--radius); overflow: hidden; isolation: isolate; }
.${root}__canvas { position: absolute; inset: 0; z-index: -1; width: 100%; height: 100%; display: block; }
.${root}__title { margin: 0; font-size: 2em; }
.${root}__body { margin: 0.4em 0 0; opacity: 0.9; }`;

const layout = (): Param[] => [
  len('--height', 'Height', 'size', 320, 160, 640, 4),
  len('--padding', 'Padding', 'spacing', 32, 8, 80),
  len('--radius', 'Corner radius', 'radius', 16, 0, 48),
  col('--text', 'Text', '#ffffff'),
];

export const STARTER_SHADERS: StarterPiece[] = [
  {
    name: 'Colour drift',
    category: 'shaders',
    tags: ['studio', 'shader', 'gradient', 'background'],
    html: '<section class="ws-drift">\n  <canvas class="ws-drift__canvas" aria-hidden="true"></canvas>\n  <h2 class="ws-drift__title">Slow, soft colour</h2>\n  <p class="ws-drift__body">Two colours drift across a calm base.</p>\n</section>',
    css: `${frame('ws-drift')}
.ws-drift { background: linear-gradient(135deg, var(--colour-a), var(--colour-b)); }`,
    params: [
      ...layout(),
      col('--colour-a', 'First colour', '#7c3aed'),
      col('--colour-b', 'Second colour', '#0ea5e9'),
      col('--base', 'Base', '#0f172a'),
      num('--speed', 'Speed', 'motion', 0.4, 0, 2),
      num('--softness', 'Softness', 'shader', 3, 1, 8, 0.1),
    ],
    shader: {
      fragment: `void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float t = u_time * u_speed;
  vec2 a = vec2(0.3 + 0.2 * sin(t), 0.4 + 0.2 * cos(t * 0.8));
  vec2 b = vec2(0.7 + 0.2 * cos(t * 0.9), 0.6 + 0.2 * sin(t * 1.1));
  float da = exp(-u_softness * distance(uv, a));
  float db = exp(-u_softness * distance(uv, b));
  vec3 col = u_base;
  col = mix(col, u_colour_a, clamp(da, 0.0, 1.0));
  col = mix(col, u_colour_b, clamp(db * 0.9, 0.0, 1.0));
  fragColor = vec4(col, 1.0);
}`,
    },
  },
  {
    name: 'Wave lines',
    category: 'shaders',
    tags: ['studio', 'shader', 'lines', 'background'],
    html: '<section class="ws-waves">\n  <canvas class="ws-waves__canvas" aria-hidden="true"></canvas>\n  <h2 class="ws-waves__title">Lines that move</h2>\n  <p class="ws-waves__body">Gentle waves behind a heading.</p>\n</section>',
    css: `${frame('ws-waves')}
.ws-waves { background: repeating-linear-gradient(180deg, var(--base) 0 18px, var(--line) 18px 20px); }`,
    params: [
      ...layout(),
      col('--base', 'Background', '#111827'),
      col('--line', 'Lines', '#38bdf8'),
      num('--lines', 'Number of lines', 'size', 10, 4, 30, 1),
      num('--frequency', 'Waves across', 'shader', 1.5, 0.5, 6, 0.1),
      num('--amplitude', 'Wave height', 'shader', 0.25, 0, 1),
      num('--thickness', 'Line thickness', 'size', 0.08, 0.02, 0.45),
      num('--speed', 'Speed', 'motion', 0.6, 0, 3),
    ],
    shader: {
      fragment: `void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float wave = sin(uv.x * 6.2832 * u_frequency + u_time * u_speed) * u_amplitude;
  float d = abs(fract(uv.y * u_lines + wave) - 0.5);
  float line = 1.0 - smoothstep(u_thickness * 0.5, u_thickness, d);
  fragColor = vec4(mix(u_base, u_line, line), 1.0);
}`,
    },
  },
  {
    name: 'Glow and grain',
    category: 'shaders',
    tags: ['studio', 'shader', 'glow', 'noise', 'background'],
    html: '<section class="ws-glow">\n  <canvas class="ws-glow__canvas" aria-hidden="true"></canvas>\n  <h2 class="ws-glow__title">A warm glow</h2>\n  <p class="ws-glow__body">A soft light with a little film grain.</p>\n</section>',
    css: `${frame('ws-glow')}
.ws-glow { background: radial-gradient(circle at 50% 50%, var(--glow), var(--base) 70%); }`,
    params: [
      ...layout(),
      col('--glow', 'Glow', '#f97316'),
      col('--base', 'Background', '#1c1917'),
      num('--size', 'Glow size', 'size', 0.35, 0.1, 1),
      num('--grain', 'Grain', 'shader', 0.06, 0, 0.3),
      num('--speed', 'Drift speed', 'motion', 0.5, 0, 2),
      time('--pulse', 'Pulse length', 3000, 500, 8000),
    ],
    shader: {
      fragment: `float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 c = vec2(0.5 + 0.15 * sin(u_time * u_speed), 0.5);
  vec2 d = (uv - c) * vec2(u_resolution.x / u_resolution.y, 1.0);
  float glow = exp(-dot(d, d) / (u_size * u_size));
  float pulse = 0.85 + 0.15 * sin(6.2832 * u_time / max(u_pulse, 0.1));
  vec3 col = mix(u_base, u_glow, clamp(glow * pulse, 0.0, 1.0));
  col += (hash(floor(gl_FragCoord.xy) + floor(u_time * 24.0)) - 0.5) * u_grain;
  fragColor = vec4(col, 1.0);
}`,
    },
  },
];
