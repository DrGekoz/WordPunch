/* WordPunch — Google Fonts loader.
 * Downloads the woff2 itself and registers it with the CSS Font Loading API, so a face is ready
 * in memory before the first cue paints and the page's CSP never decides whether it works.
 * Falls back to a <link> stylesheet if a transfer fails.
 */
(function () {
  const CSS_BASE = 'https://fonts.googleapis.com/css2?family=';
  const loaded = new Map();      // family -> Promise<result>
  const ready = new Set();       // families whose faces are in document.fonts
  let listCache = null;

  function slug(family) {
    return String(family).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  }

  function cssUrl(family, weights) {
    const fam = String(family).trim().replace(/\s+/g, '+');
    const list = weights && weights.length ? weights.slice().sort(function (a, b) { return a - b; }) : [400];
    const uniq = Array.from(new Set(list));
    return CSS_BASE + fam + ':wght@' + uniq.join(';') + '&display=swap';
  }

  /** Parse the googleapis stylesheet into face records, keeping only latin-subset faces. */
  function parseCss(cssText) {
    const faces = [];
    const blocks = String(cssText || '').split('@font-face').slice(1);
    for (const raw of blocks) {
      const body = raw.slice(raw.indexOf('{') + 1, raw.lastIndexOf('}'));
      const urlMatch = body.match(/url\((https:\/\/[^)]+)\)/);
      if (!urlMatch) continue;
      const weightMatch = body.match(/font-weight:\s*([0-9]+(?:\s+[0-9]+)?)/);
      const styleMatch = body.match(/font-style:\s*([a-z]+)/);
      const rangeMatch = body.match(/unicode-range:\s*([^;]+);/);
      const range = rangeMatch ? rangeMatch[1].trim() : '';
      const isLatin = !range || /U\+0000-00FF|U\+0000-00[0-9A-F]{2}/i.test(range);
      if (!isLatin) continue;
      faces.push({
        url: urlMatch[1],
        weight: weightMatch ? weightMatch[1].split(/\s+/)[0] : '400',
        style: styleMatch ? styleMatch[1] : 'normal'
      });
      if (faces.length >= 6) break;
    }
    return faces;
  }

  function injectedLink(family, weights) {
    const id = 'wp-font-' + slug(family);
    let link = document.getElementById(id);
    if (!link) {
      link = document.createElement('link');
      link.id = id;
      link.rel = 'stylesheet';
      link.href = cssUrl(family, weights);
      (document.head || document.documentElement).appendChild(link);
    }
    return new Promise(function (resolve) {
      const done = function () { resolve({ family: family, via: 'link' }); };
      link.addEventListener('load', function () {
        const probes = (weights && weights.length ? weights : [400]).map(function (w) {
          return document.fonts.load(w + ' 48px "' + family + '"');
        });
        Promise.all(probes).then(done, done);
      });
      link.addEventListener('error', function () { resolve({ family: family, via: 'link-failed' }); });
    });
  }

  async function loadFamily(family, weights) {
    if (!family) return { family: family, via: 'none' };
    if (loaded.has(family)) return loaded.get(family);
    const task = (async function () {
      try {
        const res = await fetch(cssUrl(family, weights), { credentials: 'omit' });
        if (!res.ok) throw new Error('css ' + res.status);
        const css = await res.text();
        const faces = parseCss(css);
        if (!faces.length) throw new Error('no latin faces');
        await Promise.all(faces.map(async function (f) {
          try {
            const buf = await (await fetch(f.url, { credentials: 'omit' })).arrayBuffer();
            const face = new FontFace(family, buf, { weight: f.weight, style: f.style });
            await face.load();
            document.fonts.add(face);
          } catch (e) { /* one subset failing is fine */ }
        }));
        await document.fonts.ready;
        if (!document.fonts.check('900 48px "' + family + '"')) {
          throw new Error('faces not registered');
        }
        ready.add(family);
        return { family: family, via: 'fontface', faces: faces.length };
      } catch (e) {
        return injectedLink(family, weights);
      }
    })();
    loaded.set(family, task);
    return task;
  }

  async function list() {
    if (listCache) return listCache;
    const url = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL)
      ? chrome.runtime.getURL('data/google-fonts.json')
      : '../data/google-fonts.json';
    listCache = await (await fetch(url)).json();
    return listCache;
  }

  function search(query, favourites, limit) {
    const q = String(query || '').trim().toLowerCase();
    const fav = new Set(favourites || []);
    return (listCache || [])
      .filter(function (f) { return !q || f.f.toLowerCase().indexOf(q) !== -1; })
      .sort(function (a, b) {
        const fa = fav.has(a.f) ? 0 : 1, fb = fav.has(b.f) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return a.p - b.p;
      })
      .slice(0, limit || 60)
      .map(function (f) { return { family: f.f, category: f.c, weights: f.w, favourite: fav.has(f.f) }; });
  }

  function weightsForFamily(family, wanted, catalogue) {
    const cat = catalogue || listCache;
    if (!cat) return wanted;
    const rec = cat.find(function (f) { return f.f === family; });
    if (!rec) return wanted;
    const out = wanted.filter(function (w) { return rec.w.indexOf(w) !== -1; });
    if (!out.length) {
      out.push(rec.w.reduce(function (a, b) {
        return Math.abs(b - wanted[0]) < Math.abs(a - wanted[0]) ? b : a;
      }, rec.w[0]));
    }
    if (rec.w.indexOf(400) !== -1 && out.indexOf(400) === -1) out.push(400);
    return out;
  }

  async function ensure(family, weight) {
    await list().catch(function () {});
    const weights = weightsForFamily(family, [weight || 400, 700]);
    return loadFamily(family, weights);
  }

  function isReady(family) {
    return ready.has(family);
  }

  globalThis.WordPunchFonts = {
    ensure: ensure,
    list: list,
    search: search,
    isReady: isReady,
    parseCss: parseCss,
    cssUrl: cssUrl,
    weightsForFamily: weightsForFamily
  };
})();
