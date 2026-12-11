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
  const USE = 'ws-use:';
  const USE_END = '/ws-use:';
  const COMPUTED = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'padding', 'margin', 'gap', 'border-radius', 'display', 'width', 'max-width', 'height', 'box-shadow'];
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
    '.t{position:fixed;z-index:2147483647;pointer-events:none;font:11px/1.4 system-ui,sans-serif;background:#2563eb;color:#fff;padding:1px 5px;display:none}' +
    '.g{position:fixed;z-index:2147483647;display:none;background:#2563eb;border:2px solid #fff;border-radius:4px;box-sizing:border-box;touch-action:none}' +
    '.gw{width:10px;height:28px;cursor:ew-resize}.gp{width:28px;height:10px;cursor:ns-resize}</style>' +
    '<div class="b h"></div><div class="b s"></div><div class="t"></div><div class="g gw" title="Drag to change the width"></div><div class="g gp" title="Drag to change the top and bottom padding"></div>';
  const [hoverBox, selBox, tagBox, widthGrip, padGrip] = shadow.querySelectorAll('div');
  const attachOverlay = () => { if (!host.isConnected) document.documentElement.appendChild(host); };

  function place(box, el) {
    if (box === selBox) placeGrips(el);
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

  // A component usage rendered on the server is wrapped in <!--ws-use:ID--> ... <!--/ws-use:ID-->.
  // Its first rendered element is the one directly after the start marker; the end marker must
  // follow, so a component that rendered no element never claims the next element on the page.
  function usageMarker(el) {
    let id = null;
    for (let n = el.previousSibling; n; n = n.previousSibling) {
      if (n.nodeType === Node.COMMENT_NODE) { if (n.data.startsWith(USE)) id = n.data.slice(USE.length); break; }
      if (skippable(n)) continue;
      break;
    }
    if (!id) return null;
    let steps = 0;
    for (let n = el.nextSibling; n && steps < 5000; n = n.nextSibling, steps++) {
      if (n.nodeType === Node.COMMENT_NODE && n.data === USE_END + id) return id;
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
    // The nearest tagged element or marked component usage, whichever comes first going up.
    for (let n = node; n && n !== document.documentElement; n = n.parentElement) {
      if (n.hasAttribute(ID_ATTR)) return { id: n.getAttribute(ID_ATTR), el: n, kind: 'element' };
      const uid = usageMarker(n);
      if (uid) return { id: uid, el: n, kind: 'component' };
    }
    return { id: null, el: node, kind: 'unmapped' };
  }

  function kindOf(el) {
    return el.tagName === 'ASTRO-ISLAND' ? 'island' : el.hasAttribute(ID_ATTR) ? 'element' : 'component';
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
      } else if (c.data === USE + id) {
        let n = c.nextSibling;
        while (n && skippable(n)) n = n.nextSibling;
        if (n && n.nodeType === Node.ELEMENT_NODE && usageMarker(n) === id) out.push(n);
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

  // ---------------------------------------------------------------- drag handles (width, padding)
  // Studio says which handles the selected element may have (only properties it can edit there).
  // Dragging changes the element in the preview only; on release the bridge reports the new value
  // and Studio turns it into an ordinary temporary style edit, with the usual checks.
  let grips = null; // { id, el, props: [] }
  let dragging = null;
  const GRIP_PROPS = ['width', 'padding'];
  function placeGrips(el) {
    const show = grips && mode === 'edit' && el && el === grips.el && el.isConnected;
    const r = show ? el.getBoundingClientRect() : null;
    const put = (g, on, x, y) => { g.style.display = on ? 'block' : 'none'; if (on) Object.assign(g.style, { left: x + 'px', top: y + 'px' }); };
    put(widthGrip, !!(show && grips.props.includes('width')), r && r.right - 5, r && r.top + r.height / 2 - 14);
    put(padGrip, !!(show && grips.props.includes('padding')), r && r.left + r.width / 2 - 14, r && r.bottom - 5);
  }
  const px = (n) => String(Math.round(n * 100) / 100) + 'px';
  function startDrag(kind, e) {
    if (!grips || mode !== 'edit' || !grips.el.isConnected) return;
    e.preventDefault(); e.stopPropagation();
    const el = grips.el;
    const cs = getComputedStyle(el);
    const n = (p) => parseFloat(cs.getPropertyValue(p)) || 0;
    const prop = kind === 'width' ? 'width' : 'padding';
    dragging = {
      kind, el, prop, x: e.clientX, y: e.clientY, value: null,
      w: el.getBoundingClientRect().width,
      inner: cs.boxSizing === 'border-box' ? 0 : n('padding-left') + n('padding-right') + n('border-left-width') + n('border-right-width'),
      padT: n('padding-top'), padB: n('padding-bottom'), padL: n('padding-left'), padR: n('padding-right'),
      inline: el.style.getPropertyValue(prop), inlinePri: el.style.getPropertyPriority(prop),
    };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not all pointers can be captured */ }
  }
  function moveDrag(e) {
    if (!dragging) return;
    e.preventDefault(); e.stopPropagation();
    const d = dragging;
    if (d.kind === 'width') {
      const outer = Math.max(16, Math.round(d.w + e.clientX - d.x));
      d.value = px(outer - d.inner);
    } else {
      // Dragging the bottom edge grows the top and bottom padding equally.
      const v = Math.max(0, Math.round(d.padT + (e.clientY - d.y) / 2));
      const b = Math.max(0, Math.round(d.padB + (e.clientY - d.y) / 2));
      d.value = d.padL !== d.padR ? [px(v), px(d.padR), px(b), px(d.padL)].join(' ')
        : v !== b ? [px(v), px(d.padL), px(b)].join(' ') : px(v) + ' ' + px(d.padL);
    }
    d.el.style.setProperty(d.prop, d.value, 'important');
    place(selBox, d.el);
    const r = d.el.getBoundingClientRect();
    tagBox.textContent = d.prop + ' ' + d.value;
    Object.assign(tagBox.style, { display: 'block', left: r.left + 'px', top: Math.max(0, r.top - 18) + 'px' });
  }
  function endDrag(e) {
    if (!dragging) return;
    e.preventDefault(); e.stopPropagation();
    const d = dragging;
    dragging = null;
    if (d.inline) d.el.style.setProperty(d.prop, d.inline, d.inlinePri); else d.el.style.removeProperty(d.prop);
    tagBox.style.display = 'none';
    place(selBox, d.el);
    if (d.value && grips && grips.el === d.el) post('resized', { id: grips.id, domPath: domPath(d.el), property: d.prop, value: d.value });
  }
  for (const [g, kind] of [[widthGrip, 'width'], [padGrip, 'padding']]) {
    g.addEventListener('pointerdown', (e) => startDrag(kind, e));
    g.addEventListener('pointermove', moveDrag);
    g.addEventListener('pointerup', endDrag);
    g.addEventListener('pointercancel', endDrag);
  }

  function selectedEl() {
    return grips && grips.el.isConnected ? grips.el : elementsFor(selectedId)[0];
  }

  function select(t) {
    if (!grips || grips.el !== t.el) grips = null;
    selectedId = t.id;
    place(selBox, t.el);
    post('selected', describe(t));
  }

  // ---------------------------------------------------------------- edit mode input capture
  function onMove(e) {
    if (mode !== 'edit' || dragging) return;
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
    // Events on Studio's own overlay (the drag handles) are handled there.
    if (e.target === host) { if (e.type === 'click') { e.preventDefault(); e.stopPropagation(); } return; }
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.type === 'click') { const t = targetOf(e.target); if (t) select(t); }
  }
  addEventListener('pointermove', onMove, true);
  for (const type of ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'submit', 'auxclick', 'dblclick']) addEventListener(type, swallow, true);
  addEventListener('scroll', () => { if (selectedId) place(selBox, selectedEl()); }, true);
  addEventListener('resize', () => { if (selectedId) place(selBox, selectedEl()); });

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
    // Only tagged elements: setting the text of a component's or island's root would wipe what it rendered.
    const textTargets = (id) => elementsFor(id).filter((el) => el.hasAttribute(ID_ATTR));
    for (const [id, orig] of originalText) {
      if (!wanted.has(id)) { for (const el of textTargets(id)) el.textContent = orig; originalText.delete(id); }
    }
    for (const [id, text] of wanted) {
      for (const el of textTargets(id)) {
        if (!originalText.has(id)) originalText.set(id, el.textContent);
        el.textContent = text;
      }
    }
    if (selectedId) place(selBox, selectedEl());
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

  // In dev, Astro inlines each stylesheet into the HTML and then loads the same sheet again through
  // a module script, which replaces the inline copy. This bridge is an earlier module script, so it
  // can say "ready" before those run, while the inline copy may still be the old one. Checks wait
  // for the page's load event (at most 5 s) so they measure the stylesheets the page ends up with.
  function pageSettled() {
    return new Promise((resolve) => {
      const done = () => setTimeout(resolve, 0);
      if (document.readyState === 'complete') { done(); return; }
      const t = setTimeout(done, 5000);
      addEventListener('load', () => { clearTimeout(t); done(); }, { once: true });
    });
  }

  async function verify(checks) {
    await pageSettled();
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
      } else if (c.kind === 'component-prop' && el && typeof c.value === 'string') {
        // A server-rendered component keeps no props in the page: check that what it rendered
        // now contains the new value (in an attribute, a style or its text).
        const html = el.outerHTML.toLowerCase();
        r.expected = c.value;
        r.ok = html.includes(c.value.toLowerCase());
        r.actual = r.ok ? 'present in the rendered HTML' : 'not found in the rendered HTML';
      } else if (c.kind === 'component-text' && el && typeof c.text === 'string') {
        r.actual = textOf(el).slice(0, 500);
        r.expected = c.text.trim();
        r.ok = textOf(el).includes(c.text.trim().replace(/\s+/g, ' '));
      } else if (c.kind === 'classes' && el && Array.isArray(c.add) && Array.isArray(c.remove) && c.add.length + c.remove.length <= 100) {
        // Tailwind class edit: the saved classes are on the element (or the component's root).
        const has = (x) => typeof x === 'string' && el.classList.contains(x);
        r.expected = { add: c.add, remove: c.remove };
        r.actual = Array.from(el.classList).slice(0, 60);
        r.ok = c.add.every(has) && !c.remove.some(has);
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
        const uid = child.tagName === 'ASTRO-ISLAND' || child.hasAttribute(ID_ATTR) ? null : usageMarker(child);
        const t = child.tagName === 'ASTRO-ISLAND' ? { id: islandMarker(child), kind: 'island' } : child.hasAttribute(ID_ATTR) ? { id: child.getAttribute(ID_ATTR), kind: 'element' } : uid ? { id: uid, kind: 'component' } : null;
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
    'line-height': ['font'], 'padding': [], 'margin': [], 'gap': [], 'display': [], 'width': [], 'max-width': [], 'border-radius': [], 'box-shadow': [],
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
    // Rules that only match because of the pointer or focus (:hover, :focus...) are flagged as
    // state, like the source analysis does; the winning-declaration probe still sees them.
    const STATE = /:(hover|focus|focus-visible|focus-within|active)\b/;
    const add = (file, selector, media, style) => {
      for (const x of sets(style)) if (rules[x.p].length < 200) rules[x.p].push({ file: file ? String(file).slice(0, 600) : null, selector: String(selector).slice(0, 600), media: media ? String(media).slice(0, 200) : null, prop: x.q, value: x.v, important: x.important, state: STATE.test(String(selector)) });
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

  // ---------------------------------------------------------------- winning-declaration probe
  // Confirms that the exact declaration Studio plans to change is the one that decides the
  // element's value here. It sets a test value in that declaration (or inserts the planned rule),
  // reads the element's computed value, and restores everything at once. Studio's own preview
  // styles and the element's transitions are switched off during the check so they can't mask it.
  const PROBE = {
    'color': ['rgb(1, 2, 3)', 'rgb(4, 5, 6)'], 'background-color': ['rgb(1, 2, 3)', 'rgb(4, 5, 6)'],
    'font-size': ['13.37px', '14.73px'], 'font-weight': ['123', '321'], 'line-height': ['12.5px', '13.5px'],
    'font-family': ['ws-probe-a', 'ws-probe-b'], 'padding': ['1.5px 2.5px 3.5px 4.5px', '4.5px 3.5px 2.5px 1.5px'],
    'margin': ['1.5px 2.5px 3.5px 4.5px', '4.5px 3.5px 2.5px 1.5px'], 'gap': ['3.5px', '4.5px'], 'border-radius': ['3.5px', '4.5px'],
    'width': ['123.5px', '132.5px'], 'max-width': ['123.5px', '132.5px'], 'display': ['flow-root', 'table-caption'],
    'box-shadow': ['rgb(1, 2, 3) 1px 2px 3px 0px', 'rgb(4, 5, 6) 4px 5px 6px 0px'],
  };
  const canonSel = (sel) => String(sel)
    .replace(/\[data-astro-cid-[\w-]+\]/g, '').replace(/:where\(\.astro-[\w-]+\)/g, '')
    .replace(/\[\s*([\w-]+)\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*(i|s)?\s*\]/g, (_m, n, op, a, b, c, f) => '[' + n + op + '"' + (a ?? b ?? c) + '"' + (f ? ' ' + f : '') + ']')
    .replace(/(^|[^:]):(before|after|first-line|first-letter)\b/g, '$1::$2')
    .replace(/\s+/g, ' ').replace(/\s*([>+~,])\s*/g, '$1').trim();
  const canonMedia = (m) => String(m).replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s*:\s*/g, ': ').trim();
  const scratch = document.createElement('div').style;
  const normVal = (prop, v) => { scratch.cssText = ''; scratch.setProperty(prop, v); return (scratch.getPropertyValue(prop) || v).replace(/\s+/g, ' ').trim(); };
  const sheetFile = (sheet) => {
    const owner = sheet.ownerNode;
    let f = (owner && owner.dataset && owner.dataset.viteDevId) || (sheet.href ? new URL(sheet.href).pathname : '');
    const index = /[?&]index=(\d+)/.exec(f);
    f = f.split('?')[0].replace(/\\/g, '/');
    try { f = decodeURIComponent(f); } catch { /* keep */ }
    if (f.startsWith('/@fs/')) f = f.slice(4);
    if (/^\/[A-Za-z]:\//.test(f)) f = f.slice(1);
    return { file: f, index: index ? Number(index[1]) : null };
  };
  function validTarget(t) {
    return t && typeof t === 'object' && typeof t.key === 'string' && /^[0-9a-f]{64}$/.test(t.key)
      && typeof t.fileAbs === 'string' && t.fileAbs.length <= 600 && (t.styleIndex === null || (Number.isInteger(t.styleIndex) && t.styleIndex >= 0 && t.styleIndex < 100))
      && ['set', 'add', 'new-rule'].includes(t.action) && typeof t.selector === 'string' && t.selector.length <= 600 && !/[{};@]/.test(t.selector)
      && (t.media === null || (typeof t.media === 'string' && t.media.length <= 200 && !/[{};]/.test(t.media))) && Number.isInteger(t.ordinal) && t.ordinal >= 0 && t.ordinal < 10000
      && SAFE_PROP.test(t.prop) && Object.prototype.hasOwnProperty.call(PROBE, t.property) && (t.expected === null || (typeof t.expected === 'string' && t.expected.length <= 2000)) && typeof t.scoped === 'boolean' && typeof t.afterShorthand === 'boolean';
  }
  function probe(el, t) {
    const same = (a, b) => (/^[A-Za-z]:\//.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
    const want = t.fileAbs.replace(/\\/g, '/');
    const sheets = Array.from(document.styleSheets).filter((sh) => sh.ownerNode !== styleEl).filter((sh) => { const f = sheetFile(sh); return same(f.file, want) && (t.styleIndex === null || f.index === t.styleIndex); });
    if (sheets.length !== 1) return { result: 'not-found', detail: sheets.length ? 'more than one stylesheet matches' : 'the stylesheet is not loaded in this page' };
    const sheet = sheets[0];
    let list;
    try { list = sheet.cssRules; } catch { return { result: 'not-found', detail: 'the stylesheet cannot be read' }; }
    // Rules with this selector at the top level, or directly inside a top-level @media with these params.
    const found = [];
    let lastMedia = null;
    for (const r of Array.from(list)) {
      if (t.media === null && r instanceof CSSStyleRule && canonSel(r.selectorText) === t.selector) found.push(r);
      if (t.media !== null && r instanceof CSSMediaRule && canonMedia(r.media.mediaText) === t.media) {
        lastMedia = r;
        for (const x of Array.from(r.cssRules)) if (x instanceof CSSStyleRule && canonSel(x.selectorText) === t.selector) found.push(x);
      }
    }
    if (t.action === 'new-rule' ? found.length !== t.ordinal : !found[t.ordinal]) return { result: 'stale', detail: 'the rules in the browser differ from the file (reload the preview)' };
    const rule = found[t.ordinal];
    if (t.action === 'set' && t.expected !== null && normVal(t.prop, rule.style.getPropertyValue(t.prop)) !== normVal(t.prop, t.expected)) return { result: 'stale', detail: 'the browser has a different value for ' + t.prop + ' than the file' };
    if (t.action === 'add' && !t.afterShorthand && rule.style.getPropertyValue(t.prop)) return { result: 'stale', detail: 'the rule already sets ' + t.prop + ' in the browser' };
    let selector = t.selector;
    if (t.action === 'new-rule' && t.scoped) {
      const cids = new Set();
      for (const r of Array.from(list)) { const m = r.selectorText && /\[data-astro-cid-([\w-]+)\]/.exec(r.selectorText); if (m) cids.add(m[1]); }
      if (!cids.size) for (const a of Array.from(el.attributes)) { const m = /^data-astro-cid-([\w-]+)$/.exec(a.name); if (m) cids.add(m[1]); }
      if (cids.size !== 1) return { result: 'not-found', detail: 'the component scope could not be identified' };
      const attr = '[data-astro-cid-' + Array.from(cids)[0] + ']';
      selector = selector.split(/(\s*[>+~]\s*|\s+)/).map((part, i) => (i % 2 === 0 && part ? part + attr : part)).join('');
    }
    const cs = getComputedStyle(el);
    const before = cs.getPropertyValue(t.property);
    const sentinel = PROBE[t.property].find((v) => v !== before) || PROBE[t.property][0];
    const prevT = [el.style.getPropertyValue('transition'), el.style.getPropertyPriority('transition')];
    const previewSheet = styleEl.sheet;
    let after = null;
    let undo = null;
    try {
      el.style.setProperty('transition', 'none', 'important');
      if (previewSheet) previewSheet.disabled = true;
      void getComputedStyle(el).getPropertyValue(t.property);
      if (t.action === 'new-rule') {
        const body = selector + ' { ' + t.prop + ': ' + sentinel + ' }';
        if (t.media !== null && lastMedia) { const i = lastMedia.insertRule(body, lastMedia.cssRules.length); undo = () => lastMedia.deleteRule(i); }
        else if (t.media !== null) { const i = sheet.insertRule('@media ' + t.media + ' { ' + body + ' }', sheet.cssRules.length); undo = () => sheet.deleteRule(i); }
        else { const i = sheet.insertRule(body, sheet.cssRules.length); undo = () => sheet.deleteRule(i); }
      } else {
        const saved = rule.style.cssText;
        rule.style.setProperty(t.prop, sentinel, t.action === 'set' ? rule.style.getPropertyPriority(t.prop) : '');
        undo = () => { rule.style.cssText = saved; };
      }
      after = getComputedStyle(el).getPropertyValue(t.property);
    } catch (e) {
      return { result: 'error', detail: String(e && e.message || e).slice(0, 200) };
    } finally {
      try { if (undo) undo(); } catch { /* the page will be reloaded after any save */ }
      void getComputedStyle(el).getPropertyValue(t.property);
      if (previewSheet) previewSheet.disabled = false;
      if (prevT[0]) el.style.setProperty('transition', prevT[0], prevT[1]); else el.style.removeProperty('transition');
    }
    if (after === sentinel) return { result: 'wins', detail: '' };
    let state = false;
    try { state = el.matches(':hover') || el.matches(':active') || el.matches(':focus'); } catch { state = false; }
    if (state) return { result: 'loses', detail: 'the pointer or keyboard focus is on this element, so its hover or focus style is showing. Move the pointer away from the preview and try again' };
    return { result: 'loses', detail: 'at this preview width another declaration decides ' + t.property + ' for this element (a more specific, later, !important or breakpoint rule)' };
  }

  // ---------------------------------------------------------------- readiness after a save (D-028)
  // Read-only. Does this page already show what Studio just saved? For CSS: the saved declaration is
  // in the loaded stylesheet for that file. For .astro markup: the elements from that file carry the
  // saved file's content hash in data-ws-id. Studio checks values only once this says yes.
  function readyCheck(c) {
    if (c.kind === 'markup') {
      const prefix = c.fileRel + ':';
      const els = Array.from(document.querySelectorAll('[' + ID_ATTR + ']')).filter((e) => e.getAttribute(ID_ATTR).startsWith(prefix));
      if (!els.length) return { ready: false, detail: 'no element from ' + c.fileRel + ' on this page' };
      const stale = els.filter((e) => !e.getAttribute(ID_ATTR).endsWith(':' + c.hash8)).length;
      return stale ? { ready: false, detail: stale + ' element(s) still come from the previous version of ' + c.fileRel } : { ready: true, detail: '' };
    }
    const want = c.fileAbs.replace(/\\/g, '/');
    const same = (a, b) => (/^[A-Za-z]:\//.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
    const sheets = Array.from(document.styleSheets).filter((sh) => sh.ownerNode !== styleEl).filter((sh) => { const f = sheetFile(sh); return same(f.file, want) && (c.styleIndex === null || f.index === c.styleIndex); });
    if (!sheets.length) return { ready: false, detail: 'the stylesheet is not loaded in this page' };
    const wantValue = normVal(c.prop, c.value);
    for (const sheet of sheets) {
      let list;
      try { list = sheet.cssRules; } catch { continue; }
      for (const r of Array.from(list)) {
        const inner = c.media === null ? (r instanceof CSSStyleRule ? [r] : []) : (r instanceof CSSMediaRule && canonMedia(r.media.mediaText) === c.media ? Array.from(r.cssRules) : []);
        for (const x of inner) if (x instanceof CSSStyleRule && canonSel(x.selectorText) === c.selector && normVal(c.prop, x.style.getPropertyValue(c.prop)) === wantValue) return { ready: true, detail: '' };
      }
    }
    return { ready: false, detail: 'the page still has the previous ' + c.prop + ' for ' + c.selector };
  }
  function validReadyCheck(c) {
    if (!c || typeof c !== 'object') return false;
    if (c.kind === 'markup') return typeof c.fileRel === 'string' && c.fileRel.length <= 600 && typeof c.hash8 === 'string' && /^[0-9a-f]{8}$/.test(c.hash8);
    return c.kind === 'css' && typeof c.fileAbs === 'string' && c.fileAbs.length <= 600 && (c.styleIndex === null || (Number.isInteger(c.styleIndex) && c.styleIndex >= 0 && c.styleIndex < 100))
      && typeof c.selector === 'string' && c.selector.length <= 600 && (c.media === null || (typeof c.media === 'string' && c.media.length <= 200)) && SAFE_PROP.test(c.prop) && typeof c.value === 'string' && c.value.length <= 2000;
  }

  // ---------------------------------------------------------------- incoming messages
  const TYPES = new Set(['mode', 'overrides', 'select', 'verify', 'token-users', 'tree', 'query', 'find', 'match-rules', 'probe', 'grips', 'ready-check']);
  addEventListener('message', async (e) => {
    if (e.source !== window.parent || e.origin !== ORIGIN) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || m.ws !== 1 || m.nonce !== NONCE || !TYPES.has(m.type)) return;
    const reply = (type, payload) => post(type, Object.assign({ requestId: typeof m.requestId === 'string' ? m.requestId.slice(0, 64) : null }, payload));
    switch (m.type) {
      case 'mode':
        if (m.mode === 'edit' || m.mode === 'browse') { mode = m.mode; if (mode === 'browse') { place(hoverBox, null); tagBox.style.display = 'none'; } placeGrips(grips && grips.el); }
        break;
      case 'grips': {
        // Which drag handles the selected copy may have. Only tagged elements, only known properties.
        const okPath = Array.isArray(m.domPath) && m.domPath.length <= 60 && m.domPath.every((x) => Number.isInteger(x) && x >= 0 && x < 10000);
        const props = Array.isArray(m.props) && m.props.length <= 2 && m.props.every((p) => GRIP_PROPS.includes(p)) ? m.props : null;
        const el = okPath && typeof m.id === 'string' && props ? byPath(m.domPath) : null;
        grips = el && el.getAttribute(ID_ATTR) === m.id && props.length ? { id: m.id, el, props } : null;
        if (grips) { selectedId = m.id; place(selBox, el); } else placeGrips(null);
        break;
      }
      case 'overrides':
        if (validOverrides(m.overrides)) { applyOverrides(m.overrides); reply('overrides-applied', {}); }
        break;
      case 'select': {
        const el = typeof m.id === 'string' ? elementsFor(m.id)[0] : null;
        if (el) { el.scrollIntoView({ block: 'center' }); select({ id: m.id, el, kind: kindOf(el) }); }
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
      case 'probe': {
        const okPath = Array.isArray(m.domPath) && m.domPath.length <= 60 && m.domPath.every((x) => Number.isInteger(x) && x >= 0 && x < 10000);
        const el = okPath && typeof m.id === 'string' ? byPath(m.domPath) : null;
        if (!el || el.getAttribute(ID_ATTR) !== m.id) { reply('probe-result', { key: null, result: 'not-found', detail: 'the selected element is no longer in the page' }); break; }
        if (!validTarget(m.target)) { reply('probe-result', { key: null, result: 'error', detail: 'malformed target' }); break; }
        const r = probe(el, m.target);
        reply('probe-result', { key: m.target.key, result: r.result, detail: String(r.detail || '').slice(0, 300) });
        break;
      }
      case 'ready-check': {
        const ok = Array.isArray(m.checks) && m.checks.length >= 1 && m.checks.length <= 50 && m.checks.every(validReadyCheck);
        // Same wait as the value checks: judge the stylesheets the page ends up with, not the inline
        // copies Astro's module scripts are about to replace (see pageSettled).
        if (ok) await pageSettled();
        reply('ready-check-result', { results: ok ? m.checks.map((c) => readyCheck(c)) : null });
        break;
      }
      case 'query': {
        const el = typeof m.id === 'string' ? elementsFor(m.id)[0] : null;
        reply('query-result', { item: el ? describe({ id: m.id, el, kind: kindOf(el) }) : null });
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

  // The dev server's own error box (Vite and Astro both use this element). Reported so Studio can
  // tell when the preview is showing a build error rather than the page, e.g. a moment after a
  // revert removes a file the previous version of the page still imported.
  const DEV_OVERLAY = 'vite-error-overlay';
  const reportDevError = (el) => {
    let text = '';
    try { text = String((el.shadowRoot || el).textContent || '').replace(/\s+/g, ' ').trim(); } catch { /* ignore */ }
    post('browser-error', { message: ('The dev server showed an error in the preview: ' + (text || '(no details)')).slice(0, 500), source: 'dev-server error box', line: 0 });
  };
  const watchDevErrors = () => {
    const existing = document.querySelector(DEV_OVERLAY);
    if (existing) reportDevError(existing);
    if (!document.body) return;
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && n.localName === DEV_OVERLAY) reportDevError(n);
    }).observe(document.body, { childList: true });
  };

  const ready = () => { attachOverlay(); watchDevErrors(); post('ready', { path: location.pathname, title: document.title }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
