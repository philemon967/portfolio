/* =========================================================
   ACCUEIL : deux carrousels façon « Cover Flow »

   Les vidéos viennent de data/films.json, les projets photo de
   data/projects.json (page de gestion). L'ordre des listes est
   l'ordre d'affichage. Les photos passent par photos.js.
========================================================= */
(async () => {
  const page   = document.querySelector('.cf-page');
  const card   = document.querySelector('.cf-card');
  const front  = card.querySelector('.cf-front');
  const layout = card.querySelector('.cf-layout');
  const strip  = card.querySelector('.cf-strip');
  const textBox = card.querySelector('.cf-text');
  const closeBtn = card.querySelector('.cf-close');
  const calm   = matchMedia('(prefers-reduced-motion: reduce)');
  const phone  = matchMedia('(max-width: 720px), (pointer: coarse) and (max-height: 500px)');
  const FLIP_MS = 700;                 // même durée que dans accueil.css

  /* ---------- Données ---------- */
  const lines = (text = '') => text.split('\n').map(l => l.trim());

  // Titre : première ligne de « meta » ; le reste est la description
  function photoItem(p) {
    const [first, ...rest] = lines(p.meta);
    return {
      title: p.title || first || `Projet ${p.id}`,
      sub: rest.find(l => l.startsWith('Shot in')) || '',
      text: rest.join('\n').trim(),
      cover: `${p.base}cover.jpg`,
      photos: (p.images || []).map(name => p.base + name)
    };
  }

  function filmItem(f) {
    const id = (String(f.videoId || f.url || '').match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/|^)([\w-]{11})(?![\w-])/) || [])[1];
    return {
      title: f.title || '', sub: '', text: (f.credits || '').trim(),
      cover: f.cover || f.poster || '',
      film: true, youtube: id, embed: !!id && !f.noEmbed
    };
  }

  /* ---------- Images ---------- */
  function picture(item) {
    const box = document.createElement('div');
    if (item.cover) box.innerHTML = Photos.html(item.cover, '');
    else if (item.youtube) {
      const img = new Image();
      img.alt = '';
      img.src = `https://i.ytimg.com/vi/${item.youtube}/hqdefault.jpg`;
      box.append(img);
    } else {
      const name = document.createElement('span');
      name.className = 'cf-name';
      name.textContent = item.title;
      box.append(name);
    }
    const el = box.firstElementChild;
    el.draggable = false;
    return el;
  }

  /* ---------- Un carrousel, qui tourne en boucle ---------- */
  let active = null;                   // carrousel piloté par les flèches du clavier

  function carousel(box, items) {
    if (!items.length) { box.remove(); return null; }
    const n = items.length;
    const edge = Math.min(5, (n - 1) / 2);         // carrés visibles de chaque côté
    let pos = 0, goal = 0, raf = 0, current = -1;
    let drag = null, moved = false, wheelSum = 0, wheelAt = 0;

    const mod = (i) => ((i % n) + n) % n;
    const offset = (i) => { const d = mod(i - pos); return d > n / 2 ? d - n : d; };

    box.innerHTML = `
      <div class="cf-bar">
        <button class="cf-arrow cf-prev" aria-label="Précédent"></button>
        <p class="cf-title" aria-live="polite"><span></span><small></small></p>
        <button class="cf-arrow cf-next" aria-label="Suivant"></button>
      </div>`;
    const title = box.querySelector('.cf-title span');
    const sub   = box.querySelector('.cf-title small');

    const squares = items.map((item, i) => {
      const b = document.createElement('button');
      b.className = 'cf-item';
      b.setAttribute('aria-label', item.title);
      b.addEventListener('click', () => {
        if (moved) return;                         // fin d'un glissement, pas un clic
        const d = offset(i);
        if (Math.abs(d) < .5) openCard(item, b); else go(Math.round(pos + d));
      });
      b.addEventListener('focus', () => {
        if (b.matches(':focus-visible') && Math.abs(offset(i)) > .5) go(Math.round(pos + offset(i)));
      });
      return b;
    });
    box.prepend(...squares);

    // Les images d'un carré ne sont créées que lorsqu'il approche de l'écran
    function fill(i) {
      const b = squares[i];
      if (b.childElementCount) return;
      const reflet = picture(items[i]);
      reflet.classList.add('cf-reflet');
      b.append(picture(items[i]), reflet);
      Photos.watch(b);
    }

    function draw() {
      const size = squares[0].offsetWidth;
      squares.forEach((b, i) => {
        const d = offset(i), away = Math.abs(d);
        const side = Math.max(-1, Math.min(1, d));
        const x = side * size * .78 + (d - side) * size * .3;
        b.style.transform = `translate3d(${x}px,0,${-Math.abs(side) * size * .42}px) rotateY(${-side * 62}deg)`;
        b.style.zIndex = 100 - Math.round(away * 10);
        b.style.opacity = Math.max(0, Math.min(1, edge + .5 - away));
        b.classList.toggle('is-out', away >= edge + .5);
        if (away < edge + 2) fill(i);
      });
      const c = mod(Math.round(pos));
      if (c !== current) {
        current = c;
        title.textContent = items[c].title;
        sub.textContent = items[c].sub;
      }
    }

    function step() {
      pos += (goal - pos) * .16;
      if (Math.abs(goal - pos) < .002) { pos = goal; raf = 0; } else raf = requestAnimationFrame(step);
      draw();
    }
    function go(target) {
      goal = target;
      if (calm.matches) { pos = goal; draw(); } else if (!raf) raf = requestAnimationFrame(step);
    }
    const me = { by: (k) => go(Math.round(goal) + k) };

    box.querySelector('.cf-prev').addEventListener('click', () => me.by(-1));
    box.querySelector('.cf-next').addEventListener('click', () => me.by(1));

    const use = () => { active = me; };
    box.addEventListener('pointerenter', use);
    box.addEventListener('focusin', use);

    // Glisser au doigt ou à la souris
    box.addEventListener('pointerdown', (e) => {
      use();
      moved = false;
      if (e.button || !e.isPrimary || e.target.closest('.cf-arrow')) return;
      drag = { x: e.clientX, from: pos, lastX: e.clientX, lastT: e.timeStamp, speed: 0 };
    });
    window.addEventListener('pointermove', (e) => {
      if (!drag || !e.isPrimary) return;
      const dx = e.clientX - drag.x;
      if (!moved && Math.abs(dx) < 7) return;
      moved = true;
      box.classList.add('is-dragging');
      const dt = e.timeStamp - drag.lastT;
      if (dt > 0) drag.speed = (e.clientX - drag.lastX) / dt;
      drag.lastX = e.clientX; drag.lastT = e.timeStamp;
      cancelAnimationFrame(raf); raf = 0;
      pos = goal = drag.from - dx / (squares[0].offsetWidth * .55);
      draw();
    });
    const drop = () => {
      if (!drag) return;
      const { speed } = drag;
      drag = null;
      box.classList.remove('is-dragging');
      if (moved) go(Math.round(pos - Math.max(-3, Math.min(3, speed * 1.4))));
    };
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', drop);

    // Pavé tactile : le geste horizontal fait défiler, le vertical reste à la page
    box.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (e.timeStamp - wheelAt > 250) wheelSum = 0;
      wheelAt = e.timeStamp;
      wheelSum += e.deltaX;
      if (Math.abs(wheelSum) > 60) { me.by(Math.sign(wheelSum)); wheelSum = 0; }
    }, { passive: false });

    window.addEventListener('resize', draw);
    draw();
    return me;
  }

  /* ---------- Retourner un carré ---------- */
  let opened = null;                   // carré ouvert
  let closing = false;

  const place = (r) => ['left', 'top', 'width', 'height'].forEach(k => { card.style[k] = `${r[k]}px`; });
  function fullRect() {
    const W = innerWidth, H = innerHeight, narrow = W <= 720;
    const width  = narrow ? W - 24 : Math.min(1120, W - 96);
    const height = narrow ? H - 32 : Math.min(700, H - (H < 500 ? 24 : 96));
    return { left: (W - width) / 2, top: (H - height) / 2, width, height };
  }
  function sizeLayout(r) {
    layout.style.width = `${r.width}px`;
    layout.style.height = `${r.height}px`;
  }

  function filmView(item) {
    const view = document.createElement('div');
    view.className = 'cf-film';
    if (item.cover || item.youtube) view.append(picture(item));
    if (item.youtube) {
      const play = document.createElement(item.embed ? 'button' : 'a');
      play.className = 'cf-play';
      play.setAttribute('aria-label', item.embed ? `Lire ${item.title}` : `Regarder ${item.title} sur YouTube`);
      if (item.embed) {
        play.addEventListener('click', () => {
          const player = document.createElement('iframe');
          player.src = `https://www.youtube.com/embed/${item.youtube}?autoplay=1&rel=0&playsinline=1`;
          player.title = item.title;
          player.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
          player.allowFullscreen = true;
          player.referrerPolicy = 'strict-origin-when-cross-origin';
          view.replaceChildren(player);
          closeBtn.focus();
        });
      } else {
        play.href = `https://www.youtube.com/watch?v=${item.youtube}`;
        play.target = '_blank';
        play.rel = 'noopener';
      }
      view.append(play);
    }
    return view;
  }

  function openCard(item, square) {
    if (opened) return;
    opened = square;
    card.querySelector('h2').textContent = item.title;
    card.querySelector('.cf-text p').textContent = item.text;
    front.replaceChildren(picture(item));

    if (item.film) strip.replaceChildren(filmView(item));
    else {
      strip.replaceChildren(...item.photos.map((path, i) => {
        const b = document.createElement(phone.matches ? 'div' : 'button');
        b.className = 'cf-photo';
        b.innerHTML = Photos.html(path, `${item.title} — photo ${i + 1}`);
        const img = b.firstElementChild;
        if (img.hasAttribute('width')) b.style.setProperty('--cf-ratio', img.getAttribute('width') / img.getAttribute('height'));
        else img.addEventListener('load', () => b.style.setProperty('--cf-ratio', img.naturalWidth / img.naturalHeight), { once: true });
        // Sur téléphone la photo est déjà en grand : pas de plein écran en plus
        if (!phone.matches) {
          b.setAttribute('aria-label', `Agrandir la photo ${i + 1}`);
          b.addEventListener('click', () => viewer.open(item, i));
        }
        return b;
      }));
      Photos.prefetch(item.photos);
    }

    place(square.getBoundingClientRect());
    card.style.display = 'block';
    strip.scrollLeft = 0;
    square.style.visibility = 'hidden';
    page.inert = true;
    const full = fullRect();
    sizeLayout(full);
    textBox.classList.toggle('is-long', textBox.scrollHeight > textBox.clientHeight + 1);
    Photos.watch(card);
    card.getBoundingClientRect();      // fixe le point de départ de l'animation
    document.body.classList.add('cf-open');
    card.classList.add('is-turned');
    place(full);
    closeBtn.focus({ preventScroll: true });
    history.pushState({ cf: true }, '');   // le bouton Retour referme le carré
  }

  function turnBack() {
    if (!opened || closing) return;
    closing = true;
    const square = opened;
    viewer.hide();
    card.classList.remove('is-held', 'is-turned');
    card.style.transform = '';
    document.body.classList.remove('cf-open');
    place(square.getBoundingClientRect());
    setTimeout(() => {
      card.style.display = 'none';
      strip.replaceChildren();         // arrête aussi la vidéo
      square.style.visibility = '';
      page.inert = false;
      opened = null; closing = false;
      square.focus({ preventScroll: true });
    }, calm.matches ? 0 : FLIP_MS + 10);
  }
  const closeCard = () => { if (opened && !closing) history.back(); };
  window.addEventListener('popstate', turnBack);

  closeBtn.addEventListener('click', closeCard);
  document.querySelector('.cf-veil').addEventListener('click', closeCard);
  window.addEventListener('resize', () => {
    if (!opened || closing) return;
    const full = fullRect();
    sizeLayout(full);
    place(full);
  });

  /* ---------- Téléphone : glisser vers le haut ou le bas pour refermer ----------
     Le carré suit le doigt, puis se retourne pour revenir à sa place */
  let hold = null;
  card.addEventListener('pointerdown', (e) => {
    if (!phone.matches || !e.isPrimary || !opened || closing) return;
    if (e.target.closest('.cf-text.is-long')) return;
    hold = { x: e.clientX, y: e.clientY, dy: 0, lastY: e.clientY, lastT: e.timeStamp, speed: 0, moving: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!hold || !e.isPrimary) return;
    const dx = e.clientX - hold.x;
    hold.dy = e.clientY - hold.y;
    if (!hold.moving) {
      if (Math.abs(hold.dy) < 8) return;
      if (Math.abs(dx) > Math.abs(hold.dy)) { hold = null; return; }   // geste horizontal
      hold.moving = true;
      card.classList.add('is-held');
    }
    const dt = e.timeStamp - hold.lastT;
    if (dt > 0) hold.speed = (e.clientY - hold.lastY) / dt;
    hold.lastY = e.clientY; hold.lastT = e.timeStamp;
    const shrink = 1 - Math.min(Math.abs(hold.dy) / innerHeight, 1) * .25;
    card.style.transform = `translateY(${hold.dy}px) scale(${shrink})`;
  });
  function release(e) {
    if (!hold || !e.isPrimary) return;
    const { moving, dy, speed } = hold;
    hold = null;
    if (!moving) return;
    card.classList.remove('is-held');
    const flick = Math.abs(speed) > .4 && Math.sign(speed) === Math.sign(dy);
    if (e.type === 'pointerup' && (Math.abs(dy) > 90 || (flick && Math.abs(dy) > 24))) closeCard();
    else card.style.transform = '';
  }
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  /* ---------- Photo en plein écran ---------- */
  const viewer = (() => {
    const box = document.querySelector('.lightbox');
    const media = box.querySelector('.lb-media');
    let item = null, index = 0, from = null, startX = null;
    const isOpen = () => box.classList.contains('open');

    function show(i) {
      const n = item.photos.length;
      index = (i + n) % n;
      Photos.show(media, item.photos[index]);
      media.alt = `${item.title} — photo ${index + 1}`;
      if (n > 1) Photos.preload(item.photos[(index + 1) % n]);
    }
    function open(which, i) {
      item = which; from = document.activeElement;
      box.querySelectorAll('.lb-prev, .lb-next').forEach(b => { b.hidden = item.photos.length < 2; });
      show(i);
      box.classList.add('open');
      box.setAttribute('aria-hidden', 'false');
      box.querySelector('.lb-close').focus();
    }
    function hide() {
      if (!isOpen()) return;
      box.classList.remove('open');
      box.setAttribute('aria-hidden', 'true');
      from?.focus({ preventScroll: true });
    }
    const by = (k) => { if (item.photos.length > 1) show(index + k); };
    box.querySelector('.lb-prev').addEventListener('click', () => by(-1));
    box.querySelector('.lb-next').addEventListener('click', () => by(1));
    box.querySelector('.lb-close').addEventListener('click', hide);
    box.addEventListener('click', (e) => { if (e.target === box) hide(); });
    box.addEventListener('touchstart', (e) => { startX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    box.addEventListener('touchend', (e) => {
      if (startX === null) return;
      const dx = e.changedTouches[0].clientX - startX;
      startX = null;
      if (Math.abs(dx) > 40) by(dx < 0 ? 1 : -1);
    });
    return { open, hide, by, isOpen, box };
  })();

  /* ---------- Clavier ---------- */
  function keepFocus(e, root) {
    const list = [...root.querySelectorAll('button, a[href], iframe')].filter(el => el.offsetParent !== null);
    const i = list.indexOf(document.activeElement);
    if (i < 0 || (e.shiftKey ? i === 0 : i === list.length - 1)) {
      e.preventDefault();
      list[e.shiftKey ? list.length - 1 : 0]?.focus();
    }
  }
  window.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (viewer.isOpen()) {
      if (e.key === 'Escape') viewer.hide();
      else if (move) viewer.by(move);
      else if (e.key === 'Tab') keepFocus(e, viewer.box);
    } else if (opened) {
      if (e.key === 'Escape') closeCard();
      else if (e.key === 'Tab') keepFocus(e, card);
    } else if (move && active && location.hash !== '#contact-modal') {
      e.preventDefault();
      active.by(move);
    }
  });

  /* ---------- Départ ---------- */
  const read = async (name) => {
    try {
      const res = await (window.siteData?.[name] || fetch(`data/${name}.json`, { cache: 'no-cache' }));
      return (await res.json())[name] || [];
    } catch (e) {
      console.error(`[${name}.json] load error:`, e);
      return [];
    }
  };
  const [films, projects] = await Promise.all([read('films'), read('projects'), Photos.ready]);
  const top = carousel(document.getElementById('films'), films.map(filmItem));
  active = carousel(document.getElementById('photos'), projects.map(photoItem)) || top;
})();
