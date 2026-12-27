/* =========================================================
   GÉRER MES PHOTOS
   Lit et modifie data/projects.json et images/photos/ directement
   dans le dépôt GitHub. Chaque clic sur « Publier » = un seul commit.
========================================================= */
(() => {
  'use strict';

  /* ---------- Réglages ---------- */
  const OWNER  = 'philemon967';
  const REPO   = 'portfolio';
  const BRANCH = 'main';
  const LIST   = 'data/projects.json';

  // Photos ajoutées : plus grand côté en pixels, qualité JPEG
  const FULL = { size: 3000, quality: 0.9 };

  // Version légère utilisée pour les vignettes, si elle existe. Les versions légères
  // sont fabriquées par une action GitHub : cette page n'écrit jamais dans images/web/.
  const thumbPath = (path) => path.replace(/^images\//, 'images/web/') + '-480.webp';

  const TOKEN_KEY = 'philemon-admin-cle';
  const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
  const RAW = `https://raw.githubusercontent.com/${OWNER}/${REPO}`;
  const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
    name: 'Gérer mes photos', description: 'Page de gestion du site', expires_in: '366', contents: 'write'
  });

  const $ = (id) => document.getElementById(id);
  const app = $('app');

  let token = '';
  let state = null;       // { commit, tree, listSha, listText, doc, projects }
  let openKey = null;     // projet ouvert (null = liste)
  let busy = false;
  let notice = '';        // message affiché dans la barre du bas
  let noticeIsError = false;
  const previews = new Map();   // sha git -> image locale, pour les photos pas encore en ligne

  /* ---------- Petits outils ---------- */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(c => c !== null && c !== undefined));
    return node;
  }

  function ask(text, yes) {
    const box = $('confirm');
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yes;
    return new Promise(resolve => {
      const done = (answer) => { box.onclose = null; box.close(); resolve(answer); };
      $('confirm-yes').onclick = () => done(true);
      $('confirm-no').onclick  = () => done(false);
      box.onclose = () => resolve(false);
      box.showModal();
    });
  }

  class Problem extends Error {}   // erreur dont le texte peut être montré tel quel

  /* ---------- GitHub ---------- */
  async function api(path, method = 'GET', body) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28'
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw new Problem('La connexion à GitHub a échoué. Vérifie ton réseau puis réessaie.');
    }
    if (res.ok) return res.json();
    const err = res.status === 401
      ? new Problem('Cette clé n’est pas valable ou a expiré. Crée-en une nouvelle.')
      : res.status === 403 || res.status === 404
        ? new Problem('GitHub refuse l’accès. Vérifie que la clé concerne bien le dépôt « portfolio », avec « Contents » en lecture et écriture.')
        : new Problem(`GitHub a répondu par une erreur (${res.status}). Réessaie dans un instant.`);
    err.status = res.status;
    throw err;
  }

  const toBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload  = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
    r.onerror = () => reject(new Problem('Impossible de lire la photo.'));
    r.readAsDataURL(blob);
  });

  const fromBase64 = (text) =>
    new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, '')), c => c.charCodeAt(0)));

  async function readHead() {
    const ref  = await api(`/git/ref/heads/${BRANCH}`);
    const tree = await api(`/git/trees/${ref.object.sha}?recursive=1`);
    if (tree.truncated) throw new Problem('Le dépôt contient trop de fichiers pour être lu en entier.');
    return {
      commit: ref.object.sha,
      treeSha: tree.sha,
      files: new Map(tree.tree.filter(f => f.type === 'blob').map(f => [f.path, f.sha]))
    };
  }

  /* ---------- Lecture des projets ---------- */
  async function load() {
    const head = await readHead();
    const listSha = head.files.get(LIST);
    if (!listSha) throw new Problem('La liste des projets est introuvable dans le dépôt.');
    const listText = fromBase64((await api(`/git/blobs/${listSha}`)).content);
    const doc = JSON.parse(listText);
    state = { ...head, listSha, listText, doc, projects: doc.projects.map(p => readProject(p, head.files)) };
    state.saved = snapshot();
  }

  function readProject(data, files) {
    const [title, ...rest] = (data.meta || '').split('\n');
    const photos = (data.images || []).map(name => ({ name, sha: files.get(data.base + name) }));
    const coverSha = files.get(data.base + 'cover.jpg');
    return {
      key: data.id, data, title, text: rest.join('\n').replace(/^\n+/, ''),
      featured: data.featured === true,
      photos,
      // la couverture est une copie d'une des photos : on la reconnaît à son empreinte
      cover: photos.find(ph => ph.sha && ph.sha === coverSha) || null,
      coverSha
    };
  }

  /* ---------- Écriture des projets ---------- */
  function writeProject(p) {
    const old = p.data;
    const before = readProject(old, new Map());
    const out = { ...old };
    if (p.title !== before.title || p.text !== before.text) {
      out.meta = p.title.trim() + (p.text.trim() ? '\n\n\n' + p.text.trim() : '');
    }
    out.images = p.photos.map(ph => ph.name);
    if (p.featured) out.featured = true; else delete out.featured;
    return out;
  }

  function listToText() {
    const doc = { ...state.doc, projects: state.projects.map(writeProject) };
    // même présentation que le fichier d'origine : photos sur une seule ligne
    return JSON.stringify(doc, null, 2)
      .replace(/"images": \[[^\]]*\]/g, m => m.replace(/\n\s*/g, '')) + '\n';
  }

  // Couverture à changer ? (les photos ajoutées n'ont pas encore d'empreinte)
  const coverChanged = (p) => !!p.cover && (!p.cover.sha || p.cover.sha !== p.coverSha);

  const snapshot = () => listToText() + state.projects.map(p => coverChanged(p) ? `${p.key}:${p.cover.name}` : '').join('|');
  const isDirty  = () => !!state && snapshot() !== state.saved;

  // Fichiers à écrire (chemin -> {blob} ou {sha}) ou à supprimer (chemin -> null)
  function fileChanges(files) {
    const out = new Map();
    const kept = new Set();
    for (const p of state.projects) {
      for (const ph of p.photos) {
        const path = p.data.base + ph.name;
        kept.add(path);
        if (ph.full) out.set(path, ph.full);
      }
      if (coverChanged(p)) out.set(p.data.base + 'cover.jpg', p.cover.full || { sha: p.cover.sha });
    }
    // Photos retirées et projets supprimés
    const bases = new Set(state.projects.map(p => p.data.base));
    const remove = (path) => {
      if (!kept.has(path) && files.has(path)) out.set(path, null);
    };
    for (const old of state.doc.projects) {
      if (bases.has(old.base)) (old.images || []).forEach(name => remove(old.base + name));
      else for (const path of files.keys()) if (path.startsWith(old.base)) remove(path);
    }
    return out;
  }

  function checkBeforePublish() {
    for (const p of state.projects) {
      const label = p.title.trim() ? `« ${p.title.trim()} »` : 'Un projet';
      if (!p.title.trim()) return [p, `${label} n’a pas de titre. Ajoute-le avant de publier.`];
      if (!p.photos.length) return [p, `${label} n’a aucune photo. Ajoutes-en une ou supprime le projet.`];
    }
    return null;
  }

  async function publish() {
    const issue = checkBeforePublish();
    if (issue) { openKey = issue[0].key; say(issue[1], true); render(); return; }

    setBusy(true);
    try {
      for (let attempt = 1; ; attempt++) {
        say('Vérification…');
        const head = await readHead();
        if (head.files.get(LIST) !== state.listSha) {
          throw new Problem('La liste des projets a été modifiée ailleurs entre-temps. Rien n’a été publié. Recharge la page, puis refais tes changements.');
        }

        // 1. Envoi des photos (une photo déjà envoyée n'est pas renvoyée si on réessaie)
        const changes = fileChanges(head.files);
        const uploads = [...new Set([...changes.values()].filter(f => f && !f.sha))];
        let sent = 0;
        const queue = uploads.slice();
        const worker = async () => {
          for (let f; (f = queue.shift());) {
            f.sha = (await api('/git/blobs', 'POST', { content: await toBase64(f.blob), encoding: 'base64' })).sha;
            say(`Envoi des photos : ${Math.round(++sent / uploads.length * 100)} %`);
          }
        };
        if (uploads.length) say('Envoi des photos : 0 %');
        await Promise.all([worker(), worker(), worker()]);

        // 2. Un seul enregistrement avec la liste et les photos
        say('Enregistrement…');
        const text = listToText();
        const entry = (path, sha) => ({ path, mode: '100644', type: 'blob', sha });
        const tree = await api('/git/trees', 'POST', {
          base_tree: head.treeSha,
          tree: [
            { path: LIST, mode: '100644', type: 'blob', content: text },
            ...[...changes].map(([path, f]) => entry(path, f && f.sha))
          ]
        });
        const commit = await api('/git/commits', 'POST', {
          message: 'Mise à jour des projets photo depuis la page de gestion',
          tree: tree.sha, parents: [head.commit]
        });
        try {
          await api(`/git/refs/heads/${BRANCH}`, 'PATCH', { sha: commit.sha, force: false });
        } catch (e) {
          // quelqu'un a enregistré pendant l'envoi : on repart de la dernière version
          if (attempt < 3 && (e.status === 422 || e.status === 409)) continue;
          throw e;
        }

        for (const p of state.projects) for (const ph of p.photos) if (ph.full) previews.set(ph.full.sha, ph.url);
        const listChanged = text !== state.listText;
        const openId = openKey;
        // Dès ici, tout est enregistré : une relecture ratée ne doit pas passer pour un échec
        try { await load(); } catch { location.reload(); return; }
        openKey = state.projects.some(p => p.key === openId) ? openId : null;
        say('Publié. Le site se met à jour, cela prend en général une à deux minutes.');
        if (listChanged) watchLive(text);
        break;
      }
    } catch (e) {
      if (!(e instanceof Problem)) console.error(e);
      say(e instanceof Problem ? e.message : 'Un problème inattendu est survenu. Rien n’a été publié, tu peux réessayer.', true);
    } finally {
      setBusy(false);
      render();
    }
  }

  // Attend que le site en ligne affiche la nouvelle liste
  async function watchLive(text) {
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 10000));
      if (!state || state.listText !== text) return;
      try {
        const res = await fetch(`../${LIST}?t=${Date.now()}`, { cache: 'no-store' });
        if (res.ok && await res.text() === text) {
          if (!isDirty() && !busy) say('C’est en ligne.');
          return;
        }
      } catch { /* on réessaie */ }
    }
  }

  /* ---------- Préparation des photos ---------- */
  function toJpeg(source, w, h, quality) {
    const canvas = el('canvas', { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';                 // fond des PNG transparents
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return new Promise((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('toBlob')), 'image/jpeg', quality));
  }

  let nameCount = 0;
  function newName() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    return `${stamp}-${++nameCount}.jpg`;
  }

  async function preparePhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight;
      const k = Math.min(1, FULL.size / Math.max(w, h));
      const blob = await toJpeg(img, Math.round(w * k), Math.round(h * k), FULL.quality);
      return { name: newName(), full: { blob }, url: URL.createObjectURL(blob) };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function addPhotos(p, fileList) {
    const files = [...fileList];
    if (!files.length || busy) return;
    const failed = [];
    setBusy(true);
    for (const [i, file] of files.entries()) {
      say(`Préparation des photos : ${i + 1} sur ${files.length}`);
      try {
        const ph = await preparePhoto(file);
        p.photos.push(ph);
        if (!p.cover && !p.coverSha) p.cover = ph;
      } catch (e) {
        console.error(e);
        failed.push(file.name);
      }
    }
    say(failed.length
      ? `Ces fichiers n’ont pas pu être lus : ${failed.join(', ')}. Exporte-les en JPEG puis ajoute-les à nouveau.`
      : '', failed.length > 0);
    setBusy(false);
    render();
  }

  /* ---------- Barre du bas ---------- */
  function say(text, isError = false) { notice = text; noticeIsError = isError; renderBar(); }
  function setBusy(on) { busy = on; app.inert = on; renderBar(); }

  function renderBar() {
    const dirty = isDirty();
    $('bar').hidden = !(dirty || notice);
    $('bar-text').textContent = notice || 'Tes modifications ne sont pas encore en ligne.';
    $('bar-text').className = noticeIsError ? 'error' : '';
    $('publish').hidden = $('discard').hidden = !dirty;
    $('publish').disabled = $('discard').disabled = busy;
    $('logout').disabled = busy;
  }

  // À appeler après chaque modification
  function changed(redraw = true) {
    notice = ''; noticeIsError = false;
    if (redraw) render(); else renderBar();
  }

  /* ---------- Affichage ---------- */
  // Essaie chaque adresse l'une après l'autre (site, puis dépôt), sinon affiche un texte
  function thumb(sources, missing) {
    const box = el('span', { className: 'thumb' });
    const left = sources.filter(Boolean);
    const next = () => {
      const src = left.shift();
      if (!src) { box.replaceChildren(el('span', { className: 'none' }, missing)); return; }
      const img = el('img', { alt: '', loading: 'lazy', draggable: false });
      img.addEventListener('error', next);
      img.src = src;
      box.replaceChildren(img);
    };
    next();
    return box;
  }

  function photoSources(p, ph) {
    if (ph.url) return [ph.url];
    if (!ph.sha) return [];
    if (previews.has(ph.sha)) return [previews.get(ph.sha)];
    return fileSources(p.data.base + ph.name);
  }

  function fileSources(path) {
    const best = state.files.has(thumbPath(path)) ? thumbPath(path) : path;
    return [`../${best}`, `${RAW}/${state.commit}/${best}`];
  }

  const coverSources = (p) =>
    p.cover ? photoSources(p, p.cover) : p.coverSha ? fileSources(p.data.base + 'cover.jpg') : [];

  const move = (list, from, to) => { list.splice(to, 0, list.splice(from, 1)[0]); changed(); };

  // Glisser-déposer pour changer l'ordre (à la souris)
  let dragged = null;
  function sortable(card, list, index) {
    card.draggable = true;
    card.addEventListener('dragstart', e => {
      dragged = { list, index };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', '');
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => { dragged = null; card.classList.remove('dragging'); });
    card.addEventListener('dragover', e => {
      if (!dragged || dragged.list !== list) return;
      e.preventDefault();
      card.classList.add('over');
    });
    card.addEventListener('dragleave', () => card.classList.remove('over'));
    card.addEventListener('drop', e => {
      if (!dragged || dragged.list !== list) return;
      e.preventDefault();
      card.classList.remove('over');
      if (dragged.index !== index) move(list, dragged.index, index);
    });
    return card;
  }

  function render() {
    $('logout').hidden = !state;
    if (!state) return;
    const p = state.projects.find(x => x.key === openKey);
    app.replaceChildren(...(p ? projectView(p) : listView()));
    renderBar();
  }

  function go(key) { openKey = key; if (!busy) { notice = ''; noticeIsError = false; } render(); window.scrollTo(0, 0); }

  function listView() {
    const list = state.projects;
    return [
      el('div', { className: 'row' },
        el('h1', {}, 'Mes projets photo'),
        el('button', { type: 'button', className: 'btn primary', onclick: newProject }, 'Nouveau projet')),
      el('p', { className: 'muted' },
        'Clique sur un projet pour le modifier. Pour changer l’ordre, fais glisser les projets ou choisis leur place dans leur fiche. L’étoile marque un projet du moment, environ cinq suffisent.'),
      el('ul', { className: 'grid' }, ...list.map((p, i) => {
        const title = p.title || 'Sans titre';
        const n = p.photos.length;
        return sortable(el('li', { className: 'card' },
          el('button', { type: 'button', className: 'open', onclick: () => go(p.key) },
            thumb(coverSources(p), 'Pas de couverture'),
            el('span', { className: 'name' }, title),
            el('span', { className: 'count' }, `${n} photo${n > 1 ? 's' : ''}`)),
          el('button', {
            type: 'button', className: 'star', title: 'Projet du moment',
            'aria-label': `Projet du moment : ${title}`, 'aria-pressed': String(p.featured),
            onclick: () => { p.featured = !p.featured; changed(); }
          }, p.featured ? '★' : '☆')
        ), list, i);
      }))
    ];
  }

  function projectView(p) {
    const list = state.projects;
    const picker = el('input', {
      type: 'file', accept: 'image/*', multiple: true, hidden: true,
      onchange: e => addPhotos(p, e.target.files)
    });
    const drop = el('div', { className: 'drop' },
      el('button', { type: 'button', className: 'btn', onclick: () => picker.click() }, 'Ajouter des photos'),
      picker,
      el('p', { className: 'muted' }, 'Ou dépose-les ici. Elles sont allégées et renommées automatiquement.'));
    const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
    drop.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); drop.classList.add('over'); } });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { if (hasFiles(e)) { e.preventDefault(); drop.classList.remove('over'); addPhotos(p, e.dataTransfer.files); } });

    return [
      el('button', { type: 'button', className: 'link', onclick: () => go(null) }, '← Tous les projets'),
      el('h1', {}, p.isNew ? 'Nouveau projet' : p.title || 'Sans titre'),
      el('label', { className: 'field' }, el('span', {}, 'Titre'),
        el('input', { type: 'text', value: p.title, oninput: e => { p.title = e.target.value; changed(false); } })),
      el('label', { className: 'field' }, el('span', {}, 'Texte et crédits'),
        el('textarea', { value: p.text, oninput: e => { p.text = e.target.value; changed(false); } })),
      el('label', { className: 'field' }, el('span', {}, 'Place dans la liste'),
        el('select', { onchange: e => move(list, list.indexOf(p), Number(e.target.value)) },
          ...list.map((_, i) => el('option', { value: String(i), selected: list[i] === p }, String(i + 1))))),
      el('label', { className: 'check' },
        el('input', { type: 'checkbox', checked: p.featured, onchange: e => { p.featured = e.target.checked; changed(false); } }),
        'Projet du moment'),

      el('h2', {}, 'Photos'),
      el('ul', { className: 'grid photos' }, ...p.photos.map((ph, i) => sortable(
        el('li', { className: 'card' },
          thumb(photoSources(p, ph), 'Photo introuvable'),
          el('div', { className: 'tools' },
            el('button', { type: 'button', 'aria-label': `Avancer la photo ${i + 1}`, disabled: i === 0, onclick: () => move(p.photos, i, i - 1) }, '←'),
            el('button', { type: 'button', 'aria-label': `Reculer la photo ${i + 1}`, disabled: i === p.photos.length - 1, onclick: () => move(p.photos, i, i + 1) }, '→'),
            el('button', { type: 'button', 'aria-label': `Retirer la photo ${i + 1}`, onclick: () => removePhoto(p, i) }, '✕')),
          el('button', {
            type: 'button', className: 'cover-btn', 'aria-pressed': String(p.cover === ph),
            disabled: p.cover === ph || !(ph.sha || ph.full),
            onclick: () => { p.cover = ph; changed(); }
          }, p.cover === ph ? 'Couverture' : 'Mettre en couverture')),
        p.photos, i))),
      drop,

      el('div', { className: 'remove-zone' },
        el('button', { type: 'button', className: 'btn danger', onclick: () => removeProject(p) }, 'Supprimer ce projet'))
    ];
  }

  function newProject() {
    const ids = [...state.doc.projects.map(p => p.id), ...state.projects.map(p => p.key)].map(Number).filter(Number.isFinite);
    const id = String(Math.max(0, ...ids) + 1).padStart(2, '0');
    // dossier jamais utilisé, même par des photos hors de la liste
    const taken = (base) => [...state.files.keys()].some(f => f.startsWith(base));
    let base = `images/photos/p${id}/`;
    for (let n = 2; taken(base); n++) base = `images/photos/p${id}-${n}/`;
    state.projects.unshift({
      key: id, isNew: true, data: { id, meta: '', base, images: [] },
      title: '', text: '', featured: false, photos: [], cover: null, coverSha: undefined
    });
    go(id);
  }

  function removePhoto(p, i) {
    const [gone] = p.photos.splice(i, 1);
    if (p.cover === gone) p.cover = p.photos.find(ph => ph.sha || ph.full) || null;
    changed();
  }

  async function removeProject(p) {
    const name = p.title.trim() ? `« ${p.title.trim()} »` : 'ce projet';
    if (!await ask(`Supprimer ${name} et ses photos ? Il disparaîtra du site quand tu cliqueras sur « Publier ».`, 'Supprimer')) return;
    state.projects.splice(state.projects.indexOf(p), 1);
    go(null);
  }

  /* ---------- Connexion ---------- */
  function loginView(error = '') {
    state = null; notice = ''; renderBar(); $('logout').hidden = true;
    const input = el('input', { type: 'password', autocomplete: 'off', spellcheck: false });
    const remember = el('input', { type: 'checkbox', checked: true });
    const message = el('p', { className: 'error', role: 'alert' }, error);
    const button = el('button', { type: 'button', className: 'btn primary', onclick: submit }, 'Se connecter');
    input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });

    async function submit() {
      token = input.value.trim();
      if (!token) { message.textContent = 'Colle d’abord ta clé.'; return; }
      message.textContent = '';
      button.disabled = true; button.textContent = 'Connexion…';
      try {
        // Petit essai d'écriture, sans effet sur le site, pour repérer tout de suite une clé en lecture seule
        await api('/git/blobs', 'POST', { content: 'ok', encoding: 'utf-8' });
        await load();
        (remember.checked ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
        go(null);
      } catch (e) {
        if (!(e instanceof Problem)) console.error(e);
        message.textContent = e instanceof Problem ? e.message : 'Un problème inattendu est survenu. Réessaie.';
        button.disabled = false; button.textContent = 'Se connecter';
      }
    }

    app.replaceChildren(el('div', { className: 'login' },
      el('h1', {}, 'Gérer mes photos'),
      el('p', { className: 'muted' }, 'La première fois, il faut une clé GitHub. Elle est gratuite et permet à cette page de modifier ton site.'),
      el('ol', {},
        el('li', {}, el('a', { href: TOKEN_URL, target: '_blank', rel: 'noopener' }, 'Ouvre la page de création de clé'), ' et connecte-toi à GitHub.'),
        el('li', {}, 'Dans « Repository access », choisis « Only select repositories », puis « portfolio ».'),
        el('li', {}, 'Dans « Permissions », vérifie que « Contents » est sur « Read and write ».'),
        el('li', {}, 'Clique sur « Generate token », copie la clé et colle-la ici.')),
      el('label', { className: 'field' }, el('span', {}, 'Clé GitHub'), input),
      el('label', { className: 'check' }, remember, 'Rester connecté sur cet appareil'),
      message, button,
      el('p', { className: 'muted' }, 'Ne partage cette clé avec personne. Elle reste dans ce navigateur et n’est envoyée qu’à GitHub.')));
  }

  function forget() { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY); token = ''; }

  /* ---------- Démarrage ---------- */
  $('publish').addEventListener('click', publish);
  $('discard').addEventListener('click', async () => {
    if (!await ask('Annuler toutes les modifications non publiées ?', 'Tout annuler')) return;
    state.projects = state.doc.projects.map(p => readProject(p, state.files));
    changed();
  });
  $('logout').addEventListener('click', async () => {
    if (isDirty() && !await ask('Tes modifications non publiées seront perdues.', 'Déconnecter')) return;
    forget(); loginView();
  });
  window.addEventListener('beforeunload', e => { if (isDirty() || busy) e.preventDefault(); });

  // Un fichier lâché à côté de la zone prévue ne doit pas remplacer la page
  for (const type of ['dragover', 'drop']) window.addEventListener(type, e => e.preventDefault());

  (async () => {
    token = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
    if (!token) return loginView();
    try { await load(); render(); }
    catch (e) {
      if (e.status === 401) { forget(); return loginView(e.message); }
      if (!(e instanceof Problem)) console.error(e);
      app.replaceChildren(
        el('p', { className: 'error' }, e instanceof Problem ? e.message : 'La liste des projets n’a pas pu être lue.'),
        el('button', { type: 'button', className: 'btn', onclick: () => location.reload() }, 'Réessayer'));
      $('logout').hidden = false;
    }
  })();
})();
