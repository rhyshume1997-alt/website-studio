// Website Studio preview bridge. Injected into pages by the dev-only integration; never in builds.
// It talks ONLY to the Studio page (window.parent) with postMessage. It never calls the Studio
// service and never sees the service token. Every incoming message must come from the parent
// window, from the exact Studio origin, carry this session's nonce and match a known shape.
/* global __WS_CONFIG__ */
(() => {
  const CFG = typeof __WS_CONFIG__ === 'object' ? __WS_CONFIG__ : null;
  if (!CFG || window.parent === window || window.__wsBridge) return;
  window.__wsBridge = true;
  const ORIGIN = CFG.studioOrigin;
  const NONCE = CFG.nonce;
  const ID_ATTR = 'data-ws-id';
  const MARK = 'ws-island:';
  const COMPUTED = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'padding', 'margin', 'gap', 'border-radius', 'display', 'width', 'max-width', 'height'];
  const SAFE_VALUE = /^[^;{}<>\\]{1,200}$/;
  const SAFE_PROP = /^(--[a-zA-Z0-9-]{1,60}|[a-z-]{1,40})$/;
  const SAFE_MEDIA = /^\((max|min)-width: \d{3,4}px\)$/;
  let mode = 'browse';
  let selectedId = null;

  function post(type, payload) {
    window.parent.postMessage(Object.assign({ ws: 1, nonce: NONCE, type }, payload || {}), ORIGIN);
  }

  // ---------------------------------------------------------------- overlay (shadow DOM)
  const host = document.createElement('ws-studio-overlay');
  host.setAttribute('aria-hidden', 'true');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = '<style>.b{position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;display:none}' +
    '.h{outline:1px dashed #2563eb;outline-offset:-1px}.s{outline:2px solid #2563eb;outline-offset:-2px}' +
    '.t{position:fixed;z-index:2147483647;pointer-events:none;font:11px/1.4 system-ui,sans-serif;background:#2563eb;color:#fff;padding:1px 5px;display:none}</style>' +
    '<div class="b h"></div><div class="b s"></div><div class="t"></div>';
  const [hoverBox, selBox, tagBox] = shadow.querySelectorAll('div');
  const attachOverlay = () => { if (!host.isConnected) document.documentElement.appendChild(host); };

  function place(box, el) {
    if (!el || !el.isConnected) { box.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }

  // Astro inserts its hydration <style>/<script> before the first island on a page, so those
  // (and whitespace) are skipped when pairing a marker comment with its island.
  const skippable = (n) => (n.nodeType === Node.TEXT_NODE && !n.data.trim()) || n.nodeName === 'STYLE' || n.nodeName === 'SCRIPT';

  function islandMarker(island) {
    for (let n = island.previousSibling; n; n = n.previousSibling) {
      if (n.nodeType === Node.COMMENT_NODE) return n.data.startsWith(MARK) ? n.data.slice(MARK.length) : null;
      if (skippable(n)) continue;
      return null;
    }
    return null;
  }

  function targetOf(node) {
    if (!(node instanceof Element)) node = node && node.parentElement;
    if (!node || host.contains(node)) return null;
    const island = node.closest('astro-island');
    if (island) {
      const id = islandMarker(island);
      return id ? { id, el: island, kind: 'island' } : { id: null, el: island, kind: 'unmapped' };
    }
    const el = node.closest('[' + ID_ATTR + ']');
    return el ? { id: el.getAttribute(ID_ATTR), el, kind: 'element' } : { id: null, el: node, kind: 'unmapped' };
  }

  function elementsFor(id) {
    if (!id) return [];
    const tagged = document.querySelectorAll('[' + ID_ATTR + '="' + CSS.escape(id) + '"]');
    if (tagged.length) return Array.from(tagged);
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT);
    for (let c = walker.nextNode(); c; c = walker.nextNode()) {
      if (c.data === MARK + id) {
        let n = c.nextSibling;
        while (n && skippable(n)) n = n.nextSibling;
        if (n && n.nodeName === 'ASTRO-ISLAND') out.push(n);
      }
    }
    return out;
  }

  function describe(t) {
    const cs = getComputedStyle(t.el);
    const computed = {};
    for (const p of COMPUTED) computed[p] = cs.getPropertyValue(p);
    const r = t.el.getBoundingClientRect();
    let islandProps = null;
    if (t.kind === 'island') {
      try { islandProps = JSON.parse(t.el.getAttribute('props') || '{}'); } catch { islandProps = null; }
    }
    return {
      id: t.id, kind: t.kind, tag: t.el.tagName.toLowerCase(), count: t.id ? elementsFor(t.id).length : 1, domPath: domPath(t.el),
      text: textOf(t.el).slice(0, 500), computed, islandProps,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      outerHTML: t.el.outerHTML.slice(0, 1500),
    };
  }

  // Position of an element in the page structure (child indexes from <body>). Text, style and
  // prop edits never change it, so it finds the same element again after a reload.
  function domPath(el) {
    const path = [];
    for (let n = el; n && n !== document.body && n.parentElement; n = n.parentElement) path.unshift(Array.prototype.indexOf.call(n.parentElement.children, n));
    return path.length > 60 ? [] : path;
  }

  function byPath(path) {
    let n = document.body;
    for (const i of path) { n = n && n.children[i]; if (!n) return null; }
    return n === document.body ? null : n;
  }

  function select(t) {
    selectedId = t.id;
    place(selBox, t.el);
    post('selected', describe(t));
  }

  // ---------------------------------------------------------------- edit mode input capture
  function onMove(e) {
    if (mode !== 'edit') return;
    const t = targetOf(e.target);
    place(hoverBox, t && t.el);
    if (t && t.el) {
      const r = t.el.getBoundingClientRect();
      tagBox.textContent = t.el.tagName.toLowerCase() + (t.id ? '' : ' (no source)');
      Object.assign(tagBox.style, { display: 'block', left: r.left + 'px', top: Math.max(0, r.top - 18) + 'px' });
    }
  }
  function swallow(e) {
    if (mode !== 'edit') return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.type === 'click') { const t = targetOf(e.target); if (t) select(t); }
  }
  addEventListener('pointermove', onMove, true);
  for (const type of ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'submit', 'auxclick', 'dblclick']) addEventListener(type, swallow, true);
  addEventListener('scroll', () => { if (selectedId) place(selBox, elementsFor(selectedId)[0]); }, true);
  addEventListener('resize', () => { if (selectedId) place(selBox, elementsFor(selectedId)[0]); });

  // ---------------------------------------------------------------- temporary overrides
  const styleEl = document.createElement('style');
  styleEl.id = 'ws-studio-overrides';
  const originalText = new Map();

  function applyOverrides(o) {
    const css = [];
    for (const t of o.tokens || []) css.push(':root{' + t.name + ':' + t.value + ' !important}');
    for (const r of o.rules || []) {
      // has/not limit the preview to the copies of a looped element the rule really reaches.
      const filter = (r.has || []).map((c) => '.' + CSS.escape(c)).join('') + (r.not || []).map((c) => ':not(.' + CSS.escape(c) + ')').join('');
      const rule = '[' + ID_ATTR + '="' + CSS.escape(r.id) + '"]' + filter + '{' + r.prop + ':' + r.value + ' !important}';
      css.push(r.media ? '@media ' + r.media + '{' + rule + '}' : rule);
    }
    styleEl.textContent = css.join('\n');
    if (!styleEl.isConnected) document.head.appendChild(styleEl);
    const wanted = new Map((o.texts || []).map((t) => [t.id, t.text]));
    for (const [id, orig] of originalText) {
      if (!wanted.has(id)) { for (const el of elementsFor(id)) el.textContent = orig; originalText.delete(id); }
    }
    for (const [id, text] of wanted) {
      for (const el of elementsFor(id)) {
        if (!originalText.has(id)) originalText.set(id, el.textContent);
        el.textContent = text;
      }
    }
    if (selectedId) place(selBox, elementsFor(selectedId)[0]);
  }

  function validOverrides(o) {
    if (!o || typeof o !== 'object') return false;
    const arr = (x) => x === undefined || (Array.isArray(x) && x.length <= 200);
    if (!arr(o.tokens) || !arr(o.rules) || !arr(o.texts)) return false;
    for (const t of o.tokens || []) if (!t || !/^--[a-zA-Z0-9-]{1,60}$/.test(t.name) || !SAFE_VALUE.test(t.value)) return false;
    const classList = (x) => x === undefined || (Array.isArray(x) && x.length <= 32 && x.every((c) => typeof c === 'string' && /^[A-Za-z_][\w-]{0,99}$/.test(c)));
    for (const r of o.rules || []) if (!r || typeof r.id !== 'string' || r.id.length > 600 || !SAFE_PROP.test(r.prop) || !SAFE_VALUE.test(r.value) || (r.media != null && !SAFE_MEDIA.test(r.media)) || !classList(r.has) || !classList(r.not)) return false;
    for (const t of o.texts || []) if (!t || typeof t.id !== 'string' || typeof t.text !== 'string' || t.text.length > 2000) return false;
    return true;
  }

  // ---------------------------------------------------------------- queries and verification
  function normalised(el, prop, value) {
    const probe = document.createElement(el.tagName === 'ASTRO-ISLAND' ? 'div' : el.tagName);
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
    probe.style.setProperty(prop, value);
    (el.parentElement || document.body).appendChild(probe);
    const v = getComputedStyle(probe).getPropertyValue(prop);
    probe.remove();
    return v;
  }

  async function verify(checks) {
    await document.fonts.ready;
    const results = [];
    for (const c of checks) {
      // A loop renders one source element many times: check the exact copy that was edited.
      const okPath = Array.isArray(c.domPath) && c.domPath.length <= 60 && c.domPath.every((x) => Number.isInteger(x) && x >= 0 && x < 10000);
      const atPath = okPath ? byPath(c.domPath) : null;
      const els = c.id ? elementsFor(c.id) : [];
      const el = atPath && atPath.getAttribute(ID_ATTR) === c.id ? atPath : els[0];
      const r = { check: c, ok: false, actual: null, expected: null };
      if (c.kind === 'style' && el) {
        r.actual = getComputedStyle(el).getPropertyValue(c.prop);
        r.expected = normalised(el, c.prop, c.value);
        r.ok = r.actual === r.expected;
      } else if (c.kind === 'text' && el) {
        r.actual = (el.textContent || '').trim();
        r.expected = c.text.trim();
        r.ok = r.actual === r.expected;
      } else if (c.kind === 'island-prop' && el) {
        let props = {};
        try { props = JSON.parse(el.getAttribute('props') || '{}'); } catch { props = {}; }
        const v = props[c.prop];
        r.actual = Array.isArray(v) ? v[1] : null;
        r.expected = c.value;
        r.ok = r.actual === c.value && (el.textContent || '').includes(c.value);
      } else if (c.kind === 'font') {
        const fam = c.family.replace(/^["']|["']$/g, '');
        const loaded = Array.from(document.fonts).filter((f) => f.family.replace(/^["']|["']$/g, '') === fam && f.status === 'loaded');
        const first = el ? getComputedStyle(el).fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '') : null;
        r.actual = { loadedFaces: loaded.length, elementFirstFamily: first, check: document.fonts.check('700 16px "' + fam + '"') };
        r.expected = fam;
        r.ok = loaded.length > 0 && (!el || first === fam);
      } else {
        r.actual = 'element not found';
      }
      results.push(r);
    }
    return results;
  }

  function tokenUsers(token) {
    const selectors = new Set();
    const names = new Set([token]);
    const rules = [];
    const collect = (list) => {
      for (const rule of Array.from(list)) {
        if (rule.cssRules && !(rule instanceof CSSStyleRule)) collect(rule.cssRules);
        else if (rule instanceof CSSStyleRule) rules.push(rule);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) { try { collect(sheet.cssRules); } catch { /* cross-origin sheet */ } }
    // Tokens defined from this token count too.
    for (let changed = true; changed;) {
      changed = false;
      for (const r of rules) for (let i = 0; i < r.style.length; i++) {
        const p = r.style[i];
        if (p.startsWith('--') && !names.has(p) && [...names].some((n) => r.style.getPropertyValue(p).includes('var(' + n))) { names.add(p); changed = true; }
      }
    }
    const users = [];
    for (const r of rules) {
      if (r.selectorText && r.selectorText.startsWith('[' + ID_ATTR)) continue; // Studio's own override
      let uses = false;
      for (let i = 0; i < r.style.length; i++) {
        const v = r.style.getPropertyValue(r.style[i]);
        if ([...names].some((n) => v.includes('var(' + n))) uses = true;
      }
      if (uses) selectors.add(r.selectorText);
    }
    for (const sel of selectors) {
      let els = [];
      try { els = Array.from(document.querySelectorAll(sel)); } catch { els = []; }
      for (const el of els) {
        if (host.contains(el)) continue;
        const t = targetOf(el);
        users.push({ selector: sel, tag: el.tagName.toLowerCase(), id: t && t.el === el ? t.id : el.getAttribute(ID_ATTR), text: (el.textContent || '').trim().slice(0, 60) });
      }
    }
    return { token, relatedTokens: [...names], users };
  }

  // Visible-ish text for labels: skips <style>/<script> (Astro injects some) and separates blocks.
  function textOf(el) {
    const parts = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === Node.TEXT_NODE) parts.push(c.data);
        else if (c.nodeType === Node.ELEMENT_NODE && c.tagName !== 'STYLE' && c.tagName !== 'SCRIPT' && c !== host) { parts.push(' '); walk(c); parts.push(' '); }
      }
    };
    walk(el);
    return parts.join('').replace(/\s+/g, ' ').trim();
  }

  function tree() {
    const out = [];
    const walk = (el, depth) => {
      for (const child of Array.from(el.children)) {
        if (child === host || child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue;
        const t = child.tagName === 'ASTRO-ISLAND' ? { id: islandMarker(child), kind: 'island' } : child.hasAttribute(ID_ATTR) ? { id: child.getAttribute(ID_ATTR), kind: 'element' } : null;
        if (t && t.id) {
          out.push({ id: t.id, kind: t.kind, tag: child.tagName.toLowerCase(), depth, text: textOf(child).slice(0, 40), cls: child.getAttribute('class') || '' });
          if (t.kind !== 'island') walk(child, depth + 1);
        } else walk(child, depth);
        if (out.length > 1500) return;
      }
    };
    walk(document.body, 0);
    return out;
  }

  // ---------------------------------------------------------------- matched rules (browser confirmation)
  // For one element, the stylesheet rules the browser actually applies, per inspected property, so
  // the service can check its source-side answer. Studio's own preview styles are skipped. Rules the
  // service cannot compare (inside @supports/@layer/@container, unreadable sheets, inline styles)
  // are still reported, so a disagreement makes the service refuse rather than guess.
  const MATCH_PROPS = {
    'color': [], 'background-color': ['background'], 'font-family': ['font'], 'font-size': ['font'], 'font-weight': ['font'],
    'line-height': ['font'], 'padding': [], 'margin': [], 'gap': [], 'display': [], 'width': [], 'max-width': [], 'border-radius': [],
  };
  function matchRules(el) {
    const rules = {};
    for (const p of Object.keys(MATCH_PROPS)) rules[p] = [];
    const sets = (style) => {
      const out = [];
      for (const p of Object.keys(MATCH_PROPS)) {
        for (const q of [p].concat(MATCH_PROPS[p])) {
          const v = style.getPropertyValue(q);
          if (v) { out.push({ p, q, v: v.slice(0, 300), important: style.getPropertyPriority(q) === 'important' }); break; }
        }
      }
      return out;
    };
    const add = (file, selector, media, style) => {
      for (const x of sets(style)) if (rules[x.p].length < 200) rules[x.p].push({ file: file ? String(file).slice(0, 600) : null, selector: String(selector).slice(0, 600), media: media ? String(media).slice(0, 200) : null, prop: x.q, value: x.v, important: x.important });
    };
    const walk = (list, file, media, wrap) => {
      for (const r of Array.from(list)) {
        if (r instanceof CSSStyleRule) {
          let hit = false;
          try { hit = el.matches(r.selectorText); } catch { hit = false; }
          if (hit) add(file, wrap ? wrap + ' ' + r.selectorText : r.selectorText, media, r.style);
        } else if (r instanceof CSSMediaRule) {
          const top = !media && !wrap;
          walk(r.cssRules, file, top ? r.media.mediaText : media, top ? wrap : wrap + '@media ' + r.media.mediaText);
        } else if (r instanceof CSSImportRule) {
          if (r.styleSheet) walkSheet(r.styleSheet, r.href ? new URL(r.href, location.href).pathname : file);
        } else if (r.cssRules) {
          walk(r.cssRules, file, media, (wrap ? wrap + ' ' : '') + String(r.cssText).split('{')[0].trim().slice(0, 100));
        }
      }
    };
    let unreadable = 0;
    const walkSheet = (sheet, file) => {
      let list = null;
      try { list = sheet.cssRules; } catch { list = null; }
      if (!list) { unreadable++; return; }
      walk(list, file, null, '');
    };
    for (const sheet of Array.from(document.styleSheets)) {
      const owner = sheet.ownerNode;
      if (owner === styleEl) continue;
      const file = (owner && owner.dataset && owner.dataset.viteDevId) || (sheet.href ? new URL(sheet.href).pathname : null);
      walkSheet(sheet, file);
    }
    if (el.style && el.style.length) add(null, 'style attribute', null, el.style);
    const classes = Array.from(el.classList).filter((c) => !/^astro-/.test(c)).slice(0, 100).map((c) => c.slice(0, 100));
    return { classes, rules, unreadable };
  }

  // ---------------------------------------------------------------- incoming messages
  const TYPES = new Set(['mode', 'overrides', 'select', 'verify', 'token-users', 'tree', 'query', 'find', 'match-rules']);
  addEventListener('message', async (e) => {
    if (e.source !== window.parent || e.origin !== ORIGIN) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || m.ws !== 1 || m.nonce !== NONCE || !TYPES.has(m.type)) return;
    const reply = (type, payload) => post(type, Object.assign({ requestId: typeof m.requestId === 'string' ? m.requestId.slice(0, 64) : null }, payload));
    switch (m.type) {
      case 'mode':
        if (m.mode === 'edit' || m.mode === 'browse') { mode = m.mode; if (mode === 'browse') { place(hoverBox, null); tagBox.style.display = 'none'; } }
        break;
      case 'overrides':
        if (validOverrides(m.overrides)) { applyOverrides(m.overrides); reply('overrides-applied', {}); }
        break;
      case 'select': {
        const el = typeof m.id === 'string' ? elementsFor(m.id)[0] : null;
        if (el) { el.scrollIntoView({ block: 'center' }); select({ id: m.id, el, kind: el.tagName === 'ASTRO-ISLAND' ? 'island' : 'element' }); }
        break;
      }
      case 'verify':
        if (Array.isArray(m.checks) && m.checks.length <= 50) reply('verify-result', { results: await verify(m.checks) });
        break;
      case 'token-users':
        if (typeof m.token === 'string' && /^--[a-zA-Z0-9-]{1,60}$/.test(m.token)) reply('token-users-result', tokenUsers(m.token));
        break;
      case 'tree':
        reply('tree-result', { items: tree() });
        break;
      case 'find': {
        const ok = Array.isArray(m.domPath) && m.domPath.length <= 60 && m.domPath.every((x) => Number.isInteger(x) && x >= 0 && x < 10000);
        const el = ok ? byPath(m.domPath) : null;
        const t = el ? targetOf(el) : null;
        reply('find-result', { item: t && t.el === el && t.id ? describe(t) : null });
        break;
      }
      case 'match-rules': {
        // The exact copy the user selected (loops render one source element many times).
        const okPath = Array.isArray(m.domPath) && m.domPath.length <= 60 && m.domPath.every((x) => Number.isInteger(x) && x >= 0 && x < 10000);
        const el = okPath && typeof m.id === 'string' ? byPath(m.domPath) : null;
        reply('match-rules-result', { observed: el && el.getAttribute(ID_ATTR) === m.id ? matchRules(el) : null });
        break;
      }
      case 'query': {
        const el = typeof m.id === 'string' ? elementsFor(m.id)[0] : null;
        reply('query-result', { item: el ? describe({ id: m.id, el, kind: el.tagName === 'ASTRO-ISLAND' ? 'island' : 'element' }) : null });
        break;
      }
    }
  });

  // ---------------------------------------------------------------- outside navigation in Browse mode
  // Form posts and links to other sites are cancelled here and reported, so the preview stays on
  // the page. (The browser policy would refuse them anyway, but would leave an error page.)
  const outside = (u) => { try { return new URL(u, location.href).origin !== location.origin; } catch { return false; } };
  addEventListener('submit', (e) => {
    const form = e.target;
    const action = (e.submitter && e.submitter.getAttribute('formaction')) || (form && form.getAttribute('action')) || '';
    if (action && outside(action)) { e.preventDefault(); post('blocked-request', { url: new URL(action, location.href).href.slice(0, 300), directive: 'form-action' }); }
  }, true);
  addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (mode === 'browse' && a && outside(a.getAttribute('href'))) { e.preventDefault(); post('blocked-request', { url: a.href.slice(0, 300), directive: 'navigation' }); }
  }, true);

  // ---------------------------------------------------------------- blocked outside requests
  // The preview's Content-Security-Policy refuses anything not on this machine. Each refusal is
  // reported to Studio so you can see what the site tried to load or send.
  const reported = new Set();
  document.addEventListener('securitypolicyviolation', (e) => {
    const key = e.effectiveDirective + ' ' + e.blockedURI;
    if (reported.has(key) || reported.size > 200) return;
    reported.add(key);
    post('blocked-request', { url: String(e.blockedURI || '').slice(0, 300), directive: String(e.effectiveDirective || '').slice(0, 60) });
  });

  // ---------------------------------------------------------------- browser errors
  addEventListener('error', (e) => post('browser-error', { message: String(e.message || 'Error').slice(0, 500), source: String(e.filename || '').slice(0, 200), line: e.lineno || 0 }));
  addEventListener('unhandledrejection', (e) => post('browser-error', { message: ('Unhandled promise rejection: ' + String(e.reason && e.reason.message || e.reason)).slice(0, 500), source: '', line: 0 }));
  const origError = console.error;
  console.error = function (...args) {
    try { post('browser-error', { message: args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ').slice(0, 500), source: 'console.error', line: 0 }); } catch { /* ignore */ }
    return origError.apply(this, args);
  };

  const ready = () => { attachOverlay(); post('ready', { path: location.pathname, title: document.title }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
