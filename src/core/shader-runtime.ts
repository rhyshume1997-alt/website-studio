// Stage 3c (D-039): the WebGL2 shader runner for Studio's own shader pieces (D4: plain WebGL2, no
// dependency). A piece supplies only a GLSL fragment shader; this fixed runner is the only JavaScript.
// It draws into every <canvas> inside the piece's outer element, reads its uniform values from the
// piece's CSS custom properties (so the same controls and variants work), makes no requests, and
// shows one still frame when the visitor prefers reduced motion. When WebGL2 is unavailable the
// piece's own CSS (its fallback background) stays visible.
//
// The same text is used in Studio's sandboxed previews and, after the owner approves, in the
// component Studio writes into a project, so what is previewed is what is added.

/** A uniform the runner sets from a declared parameter. */
export interface ShaderUniform { param: string; uniform: string; kind: 'float' | 'colour' | 'seconds' }

/** GLSL name for a parameter: --wave-speed becomes u_wave_speed. */
export const uniformName = (param: string) => `u_${param.slice(2).replace(/-/g, '_')}`;

const RUNNER = String.raw`(function (rootSelector, fragmentBody, uniforms, still) {
  var VERT = '#version 300 es\nin vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }';
  var HEAD = '#version 300 es\nprecision highp float;\nuniform float u_time;\nuniform vec2 u_resolution;\n' +
    uniforms.map(function (u) { return 'uniform ' + (u.kind === 'colour' ? 'vec3 ' : 'float ') + u.uniform + ';'; }).join('\n') + '\nout vec4 fragColor;\n';
  var probe = document.createElement('canvas').getContext('2d');
  function colour(v) {
    if (!probe) return [0, 0, 0];
    probe.fillStyle = '#000'; probe.fillStyle = v.trim();
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(probe.fillStyle);
    if (m) return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
    var n = (/rgba?\(([^)]*)\)/.exec(probe.fillStyle) || [0, '0,0,0'])[1].split(/[ ,\/]+/).map(Number);
    return [n[0] / 255, n[1] / 255, n[2] / 255];
  }
  function value(style, u) {
    var raw = style.getPropertyValue(u.param).trim();
    if (u.kind === 'colour') return colour(raw);
    var n = parseFloat(raw) || 0;
    if (u.kind === 'seconds') return /ms$/.test(raw) ? n / 1000 : n;
    return n;
  }
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var mark = typeof Symbol === 'function' ? Symbol.for('shader-runner') : '__shaderRunner';
  document.querySelectorAll(rootSelector + ' canvas').forEach(function (canvas) {
    // The same piece used twice on a page runs this twice; each canvas is set up once.
    if (canvas[mark]) return;
    canvas[mark] = true;
    var gl = canvas.getContext('webgl2', { preserveDrawingBuffer: !!still, antialias: false });
    if (!gl) { canvas.setAttribute('hidden', ''); return; }
    function compile(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, HEAD + fragmentBody));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.setAttribute('hidden', ''); return; }
    gl.useProgram(prog);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    var at = {};
    ['u_time', 'u_resolution'].concat(uniforms.map(function (u) { return u.uniform; })).forEach(function (n) { at[n] = gl.getUniformLocation(prog, n); });
    var start = performance.now();
    function draw(t) {
      var w = Math.max(1, Math.round(canvas.clientWidth * (window.devicePixelRatio || 1)));
      var h = Math.max(1, Math.round(canvas.clientHeight * (window.devicePixelRatio || 1)));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      var style = getComputedStyle(canvas);
      gl.uniform1f(at.u_time, t);
      gl.uniform2f(at.u_resolution, w, h);
      uniforms.forEach(function (u) { var v = value(style, u); if (u.kind === 'colour') gl.uniform3f(at[u.uniform], v[0], v[1], v[2]); else gl.uniform1f(at[u.uniform], v); });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (still) { still(canvas, draw); return; }
    if (reduce) { draw(0); return; }
    (function loop(now) { draw((now - start) / 1000); requestAnimationFrame(loop); })(start);
  });
})`;

/** The runner, called for one piece. `still` is only for Studio's own previews (a frozen frame for checks). */
export function shaderScript(rootClass: string, fragment: string, uniforms: ShaderUniform[], opts: { previewHook?: boolean } = {}): string {
  const hook = opts.previewHook
    ? 'function (canvas, draw) { window.wsShaderStill = window.wsShaderStill || []; window.wsShaderStill.push(draw); draw(0.7); }'
    : 'null';
  // JSON.stringify keeps the fragment and names as plain data; "<" is escaped so the text cannot end a <script>.
  const data = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  return `${RUNNER}(${data(`.${rootClass}`)}, ${data(fragment)}, ${data(uniforms)}, ${hook});`;
}
