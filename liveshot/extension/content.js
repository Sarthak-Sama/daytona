// Liveshot "Step inside": swap a Liveshot screenshot for its live copy, right where it sits.
(() => {
  const P = 'lsx-ext'; // class/attribute prefix: never collides with host styles
  const DEFAULT_ORIGINS = ['http://localhost:4000'];
  let origins = DEFAULT_ORIGINS;
  const norm = o => { try { return new URL(o).origin; } catch { return null; } };

  // Which Liveshot capture (origin + id) does this URL point at, if any?
  function parse(url, kind) {
    let u; try { u = new URL(url, location.href); } catch { return null; }
    if (!origins.includes(u.origin)) return null;
    const m = kind === 'img' ? u.pathname.match(/^\/api\/captures\/([\w-]+)\/still\/?$/) : u.pathname.match(/^\/s\/([\w-]+)\/?$/);
    return m ? { origin: u.origin, id: m[1] } : null;
  }

  function scan(root) {
    if (!root.querySelectorAll) return;
    for (const img of root.querySelectorAll(`img:not([data-${P}])`)) {
      img.setAttribute(`data-${P}`, '1');
      const link = img.closest('a[href]');
      // GitHub proxies images through camo, so the wrapping /s/<id> link is the reliable signal.
      const hit = (link && parse(link.href, 'link')) || parse(img.currentSrc || img.src, 'img');
      if (hit) attach(img, link, hit);
    }
  }

  function attach(img, link, { origin, id }) {
    const host = link && !link.textContent.trim() ? link : img; // swap the whole image-link, or just the image
    const pill = document.createElement('button');
    pill.type = 'button'; pill.className = `${P}-pill`; pill.textContent = '⚡ Step inside';
    const place = () => { const r = img.getBoundingClientRect(); pill.style.top = `${r.top + 8}px`; pill.style.left = `${r.left + 8}px`; };
    let hide; const show = () => { clearTimeout(hide); place(); document.body.appendChild(pill); };
    const later = () => { hide = setTimeout(() => pill.remove(), 250); };
    img.addEventListener('mouseenter', show); img.addEventListener('mouseleave', later); addEventListener('scroll', () => pill.remove(), { passive: true });
    pill.addEventListener('mouseenter', () => clearTimeout(hide)); pill.addEventListener('mouseleave', later);
    pill.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); pill.remove(); stepInside(img, host, origin, id); });
  }

  function stepInside(img, host, origin, id) {
    const r = img.getBoundingClientRect(), cs = getComputedStyle(img);
    const wrap = document.createElement('span'); wrap.className = `${P}-wrap`;
    wrap.style.width = `${r.width}px`; wrap.style.height = `${r.height}px`; wrap.style.borderRadius = cs.borderRadius;
    const frame = document.createElement('iframe');
    frame.className = `${P}-frame`; frame.src = `${origin}/embed/${id}?wake=1`; frame.title = 'Liveshot live copy';
    frame.allow = 'clipboard-write; fullscreen';
    const back = document.createElement('button'); back.type = 'button'; back.className = `${P}-back`; back.textContent = '✕ Back to image';
    wrap.append(frame, back);
    host.replaceWith(wrap);
    const restore = () => { document.removeEventListener('securitypolicyviolation', onCsp); clearTimeout(timer); if (wrap.isConnected) wrap.replaceWith(host); };
    back.addEventListener('click', e => { e.preventDefault(); restore(); });
    // Host CSP (frame-src) may block us: fall back to the full Bug Room in a new tab.
    let done = false; const blocked = () => { if (done) return; done = true; restore(); const url = `${origin}/s/${id}`; const w = window.open(url, '_blank'); if (w) w.opener = null; tip(img, w === null ? 'This site blocks embeds. Open the live Bug Room ↗' : 'This site blocks embeds: opened Liveshot in a new tab', url); };
    const onCsp = e => { if (/frame-src|child-src|default-src/.test(e.effectiveDirective || e.violatedDirective) && e.blockedURI && e.blockedURI.startsWith(origin)) blocked(); };
    document.addEventListener('securitypolicyviolation', onCsp);
    const timer = setTimeout(blocked, 15000); // no load at all (first dev compile can be slow)
    frame.addEventListener('load', () => { clearTimeout(timer); setTimeout(() => document.removeEventListener('securitypolicyviolation', onCsp), 3000); });
  }

  function tip(near, text, href) {
    const t = document.createElement('a'); t.className = `${P}-tip`; t.textContent = text; t.href = href; t.target = '_blank'; t.rel = 'noopener';
    const r = near.getBoundingClientRect(); t.style.top = `${Math.max(8, r.top + 8)}px`; t.style.left = `${Math.max(8, r.left + 8)}px`;
    document.body.appendChild(t); setTimeout(() => t.remove(), 6000);
  }

  function start() {
    scan(document);
    new MutationObserver(muts => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n.tagName === 'IMG' ? n.parentNode || n : n); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }

  try {
    chrome.storage.sync.get({ origins: DEFAULT_ORIGINS }, v => { origins = (v.origins || DEFAULT_ORIGINS).map(norm).filter(Boolean); start(); });
  } catch { start(); }
})();
