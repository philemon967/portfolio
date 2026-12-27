/* =========================================================
   PHOTOS : aperçu flou immédiat, puis qualité maximale

   1. aperçu flou (dans data/photos.json)   2. version rapide 480 px
   3. haute qualité, 800 à 2000 px          4. original, en plein écran sur grand écran

   Utilisation, dans une page ou dans app.js :
     await Photos.ready;
     el.innerHTML = Photos.html('images/photos/p01/cover.jpg', 'Texte alternatif');
     Photos.watch(el);

   Les versions légères et data/photos.json sont créés par
   outils/optimiser_photos.py (lancé tout seul par GitHub).
   Si une photo n'a pas encore de fiche, l'original est affiché.
========================================================= */
window.Photos = (() => {
  const SLOW_MBPS = 1.5;            // en dessous : 1200 px au maximum partout
  const ORIGINAL_MBPS = 4;          // en dessous : pas d'original de plusieurs Mo
  const MIN_SAMPLE_BYTES = 60000;   // pas de mesure fiable avec moins de données

  let catalogue = {};
  const ready = (window.siteData?.photos || fetch('data/photos.json', { cache: 'no-cache' }))
    .then(res => { if (!res.ok) throw new Error(res.status); return res.json(); })
    .then(data => { catalogue = data; })
    .catch(e => console.error('[photos.json] load error:', e));

  /* ---------- Adresses ---------- */
  const encode = (path) => path.split('/').map(encodeURIComponent).join('/');
  const webPath = (path) => encode(path.replace(/^images\//, 'images/web/'));

  // Versions d'une photo, de la plus légère à la meilleure
  function versionsOf(path) {
    const photo = catalogue[path];
    // Une couverture identique à une photo du projet partage ses fichiers (et le cache)
    const from = photo.sameAs && catalogue[photo.sameAs] ? photo.sameAs : path;
    const { v, fast, files, size, w } = catalogue[from];
    const web = webPath(from);
    const best = Object.keys(files).map(Number).sort((a, b) => a - b)
      .map(width => ({ url: `${web}-${width}.jpg?v=${v}`, width, bytes: files[width] }));
    const isBackground = from.startsWith('images/textures/');
    if (!isBackground && best.length && w > best[best.length - 1].width) {
      best.push({ url: `${encode(from)}?v=${v}`, width: w, bytes: size, original: true });
    }
    return [{ url: `${web}-480.webp?v=${v}`, width: fast[0], bytes: fast[1], fast: true }, ...best]
      .map((version, rank) => ({ ...version, rank: rank + 1 }));
  }

  /* ---------- Réseau ---------- */
  const connection = navigator.connection;
  let inFlight = 0, startedAt = 0, bytes = 0, busyMs = 0;

  function measuredMbps() {
    return bytes >= MIN_SAMPLE_BYTES ? (bytes * 8) / (busyMs * 1000) : null;
  }

  const savesData = () =>
    !!connection && (connection.saveData || /2g/.test(connection.effectiveType || ''));

  function isAllowed(version) {
    if (version.fast) return true;
    if (savesData()) return false;
    const mbps = measuredMbps() ?? connection?.downlink ?? Infinity;
    return version.original ? mbps >= ORIGINAL_MBPS : mbps >= SLOW_MBPS || version.width <= 1200;
  }

  /* ---------- Téléchargement (chaque version une seule fois) ---------- */
  const downloads = new Map();
  let fastPending = 0;
  let waiting = [];                 // haute qualité : attend que les versions rapides soient là
  const fastDone = () => fastPending ? new Promise(resolve => waiting.push(resolve)) : null;

  function download(version, priority) {
    const { url } = version;
    if (!downloads.has(url)) {
      if (inFlight++ === 0) startedAt = performance.now();
      if (version.fast) fastPending++;
      const img = new Image();
      if (priority) img.fetchPriority = priority;
      img.src = url;
      const done = img.decode().then(() => { bytes += version.bytes; })
        .catch((e) => {
          downloads.delete(url);    // on pourra réessayer plus tard
          throw e;
        }).finally(() => {
          if (--inFlight === 0) busyMs += performance.now() - startedAt;
          if (version.fast && --fastPending === 0) {
            waiting.forEach(resolve => resolve());
            waiting = [];
          }
        });
      downloads.set(url, done);
    }
    return downloads.get(url);
  }

  /* ---------- Choix de la largeur ---------- */
  // Largeur réellement affichée ; une image recadrée (cover) déborde de son cadre
  function neededWidth(box, photo, cover) {
    const ratio = photo.w / photo.h;
    const css = cover ? Math.max(box.width, box.height * ratio) : box.width;
    return css * Math.min(window.devicePixelRatio || 1, 3);
  }
  function pickVersion(path, needed, fullscreen) {
    const usable = versionsOf(path)
      .filter(v => !v.fast && isAllowed(v) && (fullscreen || !v.original));
    // 10 % d'agrandissement ne se voit pas et évite de prendre la version au-dessus
    return usable.find(v => v.width * 1.1 >= needed) || usable[usable.length - 1];
  }

  /* ---------- Affichage progressif ----------
     aperçu flou, version rapide, puis meilleure version utile à l'écran */
  const shown = new WeakMap();      // élément -> { path, rank }

  async function improve(el, path, measure, apply, fullscreen = false) {
    const photo = catalogue[path];
    if (!photo) return;
    if (shown.get(el)?.path !== path) shown.set(el, { path, rank: 0 });

    const step = async (version, priority) => {
      const state = shown.get(el);
      if (!version || state.path !== path || version.rank <= state.rank) return;
      await download(version, priority);
      const now = shown.get(el);    // l'élément a pu changer de photo entre-temps
      if (now.path !== path || version.rank <= now.rank) return;
      now.rank = version.rank;
      apply(version.url);
    };
    const best = () => pickVersion(path, measure(photo), fullscreen);

    try {
      await step(versionsOf(path)[0], 'high');
      await fastDone();
      // L'original est lourd : on montre d'abord la meilleure version préparée
      if (best()?.original) await step(versionsOf(path).filter(v => !v.original).pop());
      await step(best());
    } catch {
      // Version légère introuvable : l'original en secours
      const state = shown.get(el);
      if (state.path === path && state.rank === 0) apply(encode(path));
    }
  }

  /* ---------- Photos dans la page ---------- */
  const escapeAttr = (s) => String(s).replace(/[&<>"]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function html(path, alt = '') {
    const photo = catalogue[path];
    const common = `data-photo="${escapeAttr(path)}" alt="${escapeAttr(alt)}"`;
    if (!photo) return `<img ${common} src="${encode(path)}" loading="lazy" decoding="async">`;
    return `<img ${common} src="${photo.preview}" width="${photo.w}" height="${photo.h}"
                 style="aspect-ratio:${photo.w}/${photo.h}">`;
  }

  const improveImg = (img) => improve(
    img, img.dataset.photo,
    (photo) => neededWidth(img.getBoundingClientRect(), photo, getComputedStyle(img).objectFit === 'cover'),
    (url) => { img.src = url; }
  );

  const visible = new Set();
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(({ target, isIntersecting }) => {
      if (isIntersecting) { visible.add(target); improveImg(target); }
      else visible.delete(target);
    });
  }, { rootMargin: '600px 0px' });

  const watch = (root) =>
    root.querySelectorAll('img[data-photo]').forEach(img => observer.observe(img));

  /* ---------- Plein écran ---------- */
  const viewportBox = (photo) => ({
    width: Math.min(innerWidth * 0.98, innerHeight * 0.96 * photo.w / photo.h)
  });

  function show(media, path) {
    const photo = catalogue[path];
    shown.set(media, { path, rank: 0 });
    media.style.width = photo ? `min(98vw, calc(96vh * ${photo.w / photo.h}))` : '';
    media.style.aspectRatio = photo ? `${photo.w}/${photo.h}` : '';
    media.src = photo ? photo.preview : encode(path);
    improve(media, path, (p) => neededWidth(viewportBox(p), p, false),
      (url) => { media.src = url; }, true);
  }

  function preload(path) {
    const photo = catalogue[path];
    if (!photo) { new Image().src = encode(path); return; }
    const best = pickVersion(path, neededWidth(viewportBox(photo), photo, false), true);
    if (best) download(best, 'low').catch(() => {});
  }

  /* ---------- Prochaine page : versions rapides chargées d'avance ---------- */
  async function prefetch(paths) {
    await ready;
    if (savesData()) return;
    await fastDone();
    paths.filter(path => catalogue[path])
      .forEach(path => download(versionsOf(path)[0], 'low').catch(() => {}));
  }

  /* ---------- Fond d'écran (la petite version est déjà dans style.css) ---------- */
  function improveBackground() {
    const bg = document.querySelector('.bg');
    const { bgDesktop, bgMobile } = document.body.dataset;
    const path = matchMedia('(max-width: 720px)').matches ? bgMobile : bgDesktop;
    if (!bg || !path) return;
    improve(bg, path,
      (photo) => neededWidth({ width: innerWidth, height: innerHeight }, photo, true),
      (url) => { bg.style.backgroundImage = `url("${url}")`; });
  }

  /* ---------- Réseau ou fenêtre qui change : on réévalue ---------- */
  function refresh() {
    improveBackground();
    visible.forEach(img => { if (img.isConnected) improveImg(img); else visible.delete(img); });
  }
  let timer;
  const refreshSoon = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };
  window.addEventListener('resize', refreshSoon);
  connection?.addEventListener?.('change', refreshSoon);

  const domReady = new Promise(resolve => {
    if (document.readyState !== 'loading') resolve();
    else document.addEventListener('DOMContentLoaded', resolve);
  });
  Promise.all([ready, domReady]).then(improveBackground);

  return { ready, html, watch, show, preload, prefetch };
})();
