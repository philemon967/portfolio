/* =========================================================
   PHOTOS : aperçu flou immédiat, puis qualité selon le réseau

   Utilisation, dans une page ou dans app.js :
     await Photos.ready;
     el.innerHTML = Photos.html('images/photos/p01/cover.jpg', 'Texte alternatif');
     Photos.watch(el);

   Les versions légères et data/photos.json sont créés par
   outils/optimiser_photos.py (lancé tout seul par GitHub).
   Si une photo n'a pas encore de fiche, l'original est affiché.
========================================================= */
window.Photos = (() => {
  const SLOW_MBPS = 1.5;            // en dessous : on s'arrête à la version moyenne
  const MIN_SAMPLE_BYTES = 60000;   // pas de mesure fiable avec moins de données

  let catalogue = {};
  const ready = fetch('data/photos.json', { cache: 'no-cache' })
    .then(res => { if (!res.ok) throw new Error(res.status); return res.json(); })
    .then(data => { catalogue = data; })
    .catch(e => console.error('[photos.json] load error:', e));

  /* ---------- Adresses ---------- */
  const encode = (path) => path.split('/').map(encodeURIComponent).join('/');
  const widthsOf = (photo) => Object.keys(photo.files).map(Number).sort((a, b) => a - b);
  const urlOf = (path, photo, width) =>
    `${encode(path.replace(/^images\//, 'images/web/'))}-${width}.webp?v=${photo.v}`;

  /* ---------- Réseau ---------- */
  const connection = navigator.connection;
  let inFlight = 0, startedAt = 0, bytes = 0, busyMs = 0;

  function measuredMbps() {
    return bytes >= MIN_SAMPLE_BYTES ? (bytes * 8) / (busyMs * 1000) : null;
  }

  // Plus grande largeur raisonnable pour le réseau actuel
  function networkLimit() {
    if (connection) {
      if (connection.saveData || /2g/.test(connection.effectiveType || '')) return 480;
    }
    const mbps = measuredMbps() ?? connection?.downlink ?? Infinity;
    return mbps < SLOW_MBPS ? 1080 : Infinity;
  }

  /* ---------- Téléchargement (chaque version une seule fois) ---------- */
  const downloads = new Map();
  function download(path, photo, width) {
    const url = urlOf(path, photo, width);
    if (!downloads.has(url)) {
      if (inFlight++ === 0) startedAt = performance.now();
      const img = new Image();
      img.src = url;
      const done = img.decode().then(() => {
        bytes += photo.files[width];
        return url;
      }).catch((e) => {
        downloads.delete(url);      // on pourra réessayer plus tard
        throw e;
      }).finally(() => {
        if (--inFlight === 0) busyMs += performance.now() - startedAt;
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
  function pickWidth(photo, needed) {
    const widths = widthsOf(photo);
    const allowed = widths.filter(w => w <= networkLimit());
    const usable = allowed.length ? allowed : [widths[0]];
    // 10 % d'agrandissement ne se voit pas et évite de prendre la version au-dessus
    return usable.find(w => w * 1.1 >= needed) || usable[usable.length - 1];
  }

  /* ---------- Affichage progressif ----------
     1) aperçu flou, 2) petite version, 3) version adaptée à l'écran et au réseau */
  const shown = new WeakMap();      // élément -> { path, width }

  async function improve(el, path, measure, apply) {
    const photo = catalogue[path];
    if (!photo) return;
    if (shown.get(el)?.path !== path) shown.set(el, { path, width: 0 });

    const step = async (width) => {
      const state = shown.get(el);
      if (state.path !== path || width <= state.width) return;
      const url = await download(path, photo, width);
      const now = shown.get(el);    // l'élément a pu changer de photo entre-temps
      if (now.path !== path || width <= now.width) return;
      now.width = width;
      apply(url);
    };

    try {
      await step(widthsOf(photo)[0]);
      await step(pickWidth(photo, measure(photo)));
    } catch {
      // Version légère introuvable : l'original en secours
      const state = shown.get(el);
      if (state.path === path && state.width === 0) apply(encode(path));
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
    shown.set(media, { path, width: 0 });
    media.style.width = photo ? `min(98vw, calc(96vh * ${photo.w / photo.h}))` : '';
    media.style.aspectRatio = photo ? `${photo.w}/${photo.h}` : '';
    media.src = photo ? photo.preview : encode(path);
    improve(media, path, (p) => neededWidth(viewportBox(p), p, false), (url) => { media.src = url; });
  }

  function preload(path) {
    const photo = catalogue[path];
    if (!photo) { new Image().src = encode(path); return; }
    download(path, photo, pickWidth(photo, neededWidth(viewportBox(photo), photo, false))).catch(() => {});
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

  return { ready, html, watch, show, preload };
})();
