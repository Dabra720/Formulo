'use strict';

/* ============================================================
   Formulo — formulieren maken, invullen en delen als PDF.
   Alles blijft lokaal op het toestel (IndexedDB), geen backend.
   ============================================================ */

const APP_VERSION = '1.0.0';

// ---------- helpers ----------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (o) => JSON.parse(JSON.stringify(o));

const fmtDate = (ts) => new Date(ts).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = (ts) => new Date(ts).toLocaleString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtIsoDate = (v) => {
  if (!v) return '';
  const [y, m, d] = v.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
};
const fmtNum = (v) => String(v).replace('.', ',');
const slug = (s) => (s || 'formulier').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'formulier';

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2400);
}

const ICONS = {
  text: '<path d="M5 6h14M12 6v12" />',
  textarea: '<path d="M4 6h16M4 10h16M4 14h16M4 18h10" />',
  number: '<path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16" />',
  date: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4" />',
  select: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M9 11l3 3 3-3" />',
  checkbox: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6" />',
  signature: '<path d="M3 17c3-1 4-9 6-9s0 9 3 9 3-5 5-5 2 3 4 3" /><path d="M3 21h18" />',
  photo: '<rect x="3" y="6" width="18" height="14" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M8 6l1.5-2h5L16 6" />',
  heading: '<path d="M6 4v16M18 4v16M6 12h12" />',
  up: '<path d="M6 15l6-6 6 6" />',
  down: '<path d="M6 9l6 6 6-6" />',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />',
  more: '<circle cx="12" cy="5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="19" r="1.6" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14" />',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />',
};
const icon = (name, size = 20) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

const FIELD_TYPES = {
  text: 'Tekst',
  textarea: 'Lange tekst',
  number: 'Getal',
  date: 'Datum',
  select: 'Keuzelijst',
  checkbox: 'Vinkje',
  signature: 'Handtekening',
  photo: 'Foto',
  heading: 'Kopje',
};

// ---------- storage (IndexedDB) ----------
const db = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('formulo', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('forms')) d.createObjectStore('forms', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('entries')) {
          const s = d.createObjectStore('entries', { keyPath: 'id' });
          s.createIndex('formId', 'formId');
        }
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },
  async tx(store, mode, fn) {
    const d = await this.open();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      const r = fn(s);
      t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', (s) => s.getAll()); },
  get(store, id) { return this.tx(store, 'readonly', (s) => s.get(id)); },
  put(store, obj) { return this.tx(store, 'readwrite', (s) => s.put(obj)); },
  del(store, id) { return this.tx(store, 'readwrite', (s) => s.delete(id)); },
};

// Vraag de browser om de opslag niet op te ruimen
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ---------- router ----------
const app = $('#app');
let cleanup = null;
let dirty = false;

function setHeader(title, { back = null, actions = '' } = {}) {
  $('#title').textContent = title;
  document.title = title === 'Formulo' ? 'Formulo' : `${title} · Formulo`;
  const b = $('#back');
  b.hidden = !back;
  b.onclick = back ? () => {
    if (dirty && !confirm('Je wijzigingen zijn nog niet opgeslagen. Toch teruggaan?')) return;
    go(back);
  } : null;
  $('#actions').innerHTML = actions;
}

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

async function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  dirty = false;
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (parts[0] === 'form' && parts[1] === 'new') return await viewBuilder(null);
    if (parts[0] === 'form' && parts[2] === 'edit') return await viewBuilder(parts[1]);
    if (parts[0] === 'form' && parts[2] === 'fill') return await viewFill(parts[1], null);
    if (parts[0] === 'form' && parts[1]) return await viewForm(parts[1]);
    if (parts[0] === 'entry' && parts[2] === 'edit') return await viewFill(null, parts[1]);
    if (parts[0] === 'entry' && parts[1]) return await viewEntry(parts[1]);
    return await viewHome();
  } catch (err) {
    console.error(err);
    setHeader('Formulo', { back: '#/' });
    app.innerHTML = `<div class="empty"><strong>Er ging iets mis</strong>${esc(err.message || err)}</div>`;
  }
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

// Sluit open menu's bij klik buiten
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-wrap')) $$('.menu').forEach((m) => m.remove());
});

function openMenu(anchor, items) {
  $$('.menu').forEach((m) => m.remove());
  const wrap = anchor.closest('.menu-wrap');
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  items.forEach(([label, fn, cls]) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = (e) => { e.stopPropagation(); menu.remove(); fn(); };
    menu.appendChild(b);
  });
  wrap.appendChild(menu);
}

// ---------- home ----------
async function viewHome() {
  setHeader('Formulo', {
    actions: `<div class="menu-wrap"><button class="icon-btn" id="home-menu" aria-label="Meer">${icon('more', 22)}</button></div>`,
  });
  const [forms, entries] = await Promise.all([db.all('forms'), db.all('entries')]);
  forms.sort((a, b) => a.title.localeCompare(b.title, 'nl'));
  entries.sort((a, b) => b.updatedAt - a.updatedAt);
  const countFor = (id) => entries.filter((e) => e.formId === id).length;

  app.innerHTML = `
    <h2>Formulieren</h2>
    ${forms.length ? `<div class="list">${forms.map((f) => `
      <div class="card row">
        <div class="row-main" data-open="${f.id}">
          <div class="row-title">${esc(f.title)}</div>
          <div class="row-sub">${f.fields.filter((x) => x.type !== 'heading').length} velden · ${countFor(f.id)} ingevuld</div>
        </div>
        <button class="btn small primary" data-fill="${f.id}">Invullen</button>
      </div>`).join('')}</div>`
    : `<div class="empty"><strong>Nog geen formulieren</strong>Tik op "Nieuw formulier" om je eerste formulier te maken.</div>`}

    <h2>Recent ingevuld</h2>
    ${entries.length ? `<div class="list">${entries.slice(0, 30).map((e) => `
      <div class="card row">
        <div class="row-main" data-entry="${e.id}">
          <div class="row-title">${esc(entryTitle(e))}</div>
          <div class="row-sub">${esc(e.form.title)} · ${fmtDateTime(e.updatedAt)}</div>
        </div>
      </div>`).join('')}</div>`
    : `<div class="empty">Ingevulde formulieren verschijnen hier.</div>`}

    <button class="fab" id="new-form">${icon('plus')} Nieuw formulier</button>
    <input type="file" id="import-file" accept="application/json,.json" hidden>
  `;

  app.onclick = (e) => {
    const t = e.target.closest('[data-open],[data-fill],[data-entry]');
    if (!t) return;
    if (t.dataset.fill) go(`#/form/${t.dataset.fill}/fill`);
    else if (t.dataset.open) go(`#/form/${t.dataset.open}`);
    else if (t.dataset.entry) go(`#/entry/${t.dataset.entry}`);
  };
  $('#new-form').onclick = () => go('#/form/new');
  $('#home-menu').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      ['Formulieren exporteren', () => exportForms(forms)],
      ['Formulieren importeren', () => $('#import-file').click()],
      [`Over Formulo (v${APP_VERSION})`, () => toast('Alles wordt alleen op dit toestel bewaard.')],
    ]);
  };
  $('#import-file').onchange = (e) => importForms(e.target.files[0]);
}

function entryTitle(e) {
  // Gebruik het eerste ingevulde tekstveld als titel, anders de formuliernaam
  const f = e.form.fields.find((x) => (x.type === 'text') && e.values[x.id]);
  return f ? e.values[f.id] : e.form.title;
}

// ---------- form detail ----------
async function viewForm(id) {
  const form = await db.get('forms', id);
  if (!form) return go('#/');
  const entries = (await db.all('entries')).filter((e) => e.formId === id).sort((a, b) => b.updatedAt - a.updatedAt);
  setHeader(form.title, {
    back: '#/',
    actions: `<div class="menu-wrap"><button class="icon-btn" id="form-menu" aria-label="Meer">${icon('more', 22)}</button></div>`,
  });
  app.innerHTML = `
    ${form.description ? `<p class="form-intro">${esc(form.description)}</p>` : ''}
    <div class="btn-row" style="margin-top:0">
      <button class="btn primary" id="fill">Invullen</button>
      <button class="btn" id="edit">Bewerken</button>
    </div>
    <h2>Ingevuld (${entries.length})</h2>
    ${entries.length ? `<div class="list">${entries.map((e) => `
      <div class="card row"><div class="row-main" data-entry="${e.id}">
        <div class="row-title">${esc(entryTitle(e))}</div>
        <div class="row-sub">${fmtDateTime(e.updatedAt)}</div>
      </div></div>`).join('')}</div>`
    : `<div class="empty">Dit formulier is nog niet ingevuld.</div>`}
  `;
  $('#fill').onclick = () => go(`#/form/${id}/fill`);
  $('#edit').onclick = () => go(`#/form/${id}/edit`);
  app.onclick = (e) => { const t = e.target.closest('[data-entry]'); if (t) go(`#/entry/${t.dataset.entry}`); };
  $('#form-menu').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      ['Dupliceren', async () => {
        const copy = { ...clone(form), id: uid(), title: `${form.title} (kopie)`, createdAt: Date.now(), updatedAt: Date.now() };
        await db.put('forms', copy);
        toast('Kopie gemaakt');
        go(`#/form/${copy.id}/edit`);
      }],
      ['Exporteren', () => exportForms([form])],
      ['Verwijderen', async () => {
        const extra = entries.length ? ` De ${entries.length} ingevulde versie(s) blijven bewaard.` : '';
        if (!confirm(`Formulier "${form.title}" verwijderen?${extra}`)) return;
        await db.del('forms', id);
        toast('Formulier verwijderd');
        go('#/');
      }, 'danger'],
    ]);
  };
}

// ---------- builder ----------
async function viewBuilder(id) {
  const existing = id ? await db.get('forms', id) : null;
  if (id && !existing) return go('#/');
  const form = existing ? clone(existing) : { id: uid(), title: '', description: '', fields: [], createdAt: Date.now() };

  setHeader(existing ? 'Formulier bewerken' : 'Nieuw formulier', {
    back: existing ? `#/form/${id}` : '#/',
    actions: `<button class="text-btn" id="save">Opslaan</button>`,
  });

  const markDirty = () => { dirty = true; };

  function fieldEditor(f, i) {
    const n = form.fields.length;
    const needsOptions = f.type === 'select';
    const canRequire = f.type !== 'heading' && f.type !== 'checkbox';
    return `
      <div class="card builder-field" data-i="${i}">
        <div class="bf-head">
          <span class="bf-type">${FIELD_TYPES[f.type]}</span>
          <span class="spacer"></span>
          <div class="bf-tools">
            <button class="tool" data-act="up" aria-label="Omhoog" ${i === 0 ? 'disabled' : ''}>${icon('up', 18)}</button>
            <button class="tool" data-act="down" aria-label="Omlaag" ${i === n - 1 ? 'disabled' : ''}>${icon('down', 18)}</button>
            <button class="tool" data-act="dup" aria-label="Dupliceren">${icon('copy', 18)}</button>
            <button class="tool del" data-act="del" aria-label="Verwijderen">${icon('trash', 18)}</button>
          </div>
        </div>
        <div class="bf-grid">
          <input class="input" data-k="label" value="${esc(f.label)}" placeholder="${f.type === 'heading' ? 'Tekst van het kopje' : 'Vraag of label'}" aria-label="Label">
          ${f.type === 'text' || f.type === 'textarea' || f.type === 'number'
            ? `<input class="input" data-k="placeholder" value="${esc(f.placeholder || '')}" placeholder="Voorbeeldtekst in het veld (optioneel)" aria-label="Voorbeeldtekst">` : ''}
          ${needsOptions ? `
            <textarea class="textarea" data-k="options" placeholder="Eén keuze per regel" aria-label="Keuzes" style="min-height:110px">${esc((f.options || []).join('\n'))}</textarea>
            <span class="hint">Eén keuze per regel.</span>` : ''}
          ${f.type === 'heading' ? `<span class="hint">Een kopje deelt je formulier op in onderdelen.</span>` : ''}
          ${canRequire ? `<label class="check"><input type="checkbox" data-k="required" ${f.required ? 'checked' : ''}> Verplicht</label>` : ''}
        </div>
      </div>`;
  }

  function render() {
    app.innerHTML = `
      <div class="card sheet">
        <div class="field"><label for="f-title">Naam van het formulier<span class="req">*</span></label>
          <input class="input" id="f-title" value="${esc(form.title)}" placeholder="Bijv. Werkbon, Inspectie, Aanmelding"></div>
        <div class="field" style="margin-bottom:0"><label for="f-desc">Toelichting</label>
          <textarea class="textarea" id="f-desc" placeholder="Optioneel. Komt bovenaan het formulier en de PDF.">${esc(form.description)}</textarea></div>
      </div>
      <h2>Velden</h2>
      <div class="list" id="fields">
        ${form.fields.length ? form.fields.map(fieldEditor).join('') : `<div class="empty">Voeg hieronder je eerste veld toe.</div>`}
      </div>
      <h2>Veld toevoegen</h2>
      <div class="type-picker">
        ${Object.entries(FIELD_TYPES).map(([t, label]) => `<button data-add="${t}">${icon(t)} ${label}</button>`).join('')}
      </div>
    `;

    $('#f-title').oninput = (e) => { form.title = e.target.value; markDirty(); };
    $('#f-desc').oninput = (e) => { form.description = e.target.value; markDirty(); };

    $('#fields').oninput = (e) => {
      const card = e.target.closest('[data-i]');
      if (!card) return;
      const f = form.fields[+card.dataset.i];
      const k = e.target.dataset.k;
      if (k === 'required') f.required = e.target.checked;
      else if (k === 'options') f.options = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
      else if (k) f[k] = e.target.value;
      markDirty();
    };
    $('#fields').onchange = $('#fields').oninput;

    $('#fields').onclick = (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const i = +btn.closest('[data-i]').dataset.i;
      const act = btn.dataset.act;
      if (act === 'up' && i > 0) [form.fields[i - 1], form.fields[i]] = [form.fields[i], form.fields[i - 1]];
      if (act === 'down' && i < form.fields.length - 1) [form.fields[i + 1], form.fields[i]] = [form.fields[i], form.fields[i + 1]];
      if (act === 'dup') form.fields.splice(i + 1, 0, { ...clone(form.fields[i]), id: uid() });
      if (act === 'del') form.fields.splice(i, 1);
      markDirty();
      render();
      const target = $(`[data-i="${act === 'dup' ? i + 1 : Math.max(0, act === 'up' ? i - 1 : act === 'down' ? i + 1 : i)}"]`);
      if (target && act !== 'del') target.scrollIntoView({ block: 'nearest' });
    };

    $$('[data-add]').forEach((b) => {
      b.onclick = () => {
        const type = b.dataset.add;
        const f = { id: uid(), type, label: '', required: false };
        if (type === 'select') f.options = [];
        form.fields.push(f);
        markDirty();
        render();
        const last = $(`[data-i="${form.fields.length - 1}"]`);
        last.scrollIntoView({ behavior: 'smooth', block: 'center' });
        $('[data-k="label"]', last).focus({ preventScroll: true });
      };
    });
  }

  render();
  if (!existing) $('#f-title').focus();

  $('#save').onclick = async () => {
    form.title = form.title.trim();
    if (!form.title) { toast('Geef het formulier een naam'); $('#f-title').focus(); return; }
    if (!form.fields.some((f) => f.type !== 'heading')) { toast('Voeg minstens één veld toe'); return; }
    const unnamed = form.fields.findIndex((f) => !f.label.trim());
    if (unnamed >= 0) {
      toast('Elk veld heeft een label nodig');
      const c = $(`[data-i="${unnamed}"]`);
      c.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('[data-k="label"]', c).focus({ preventScroll: true });
      return;
    }
    const emptySelect = form.fields.findIndex((f) => f.type === 'select' && !(f.options || []).length);
    if (emptySelect >= 0) {
      toast('Een keuzelijst heeft minstens één keuze nodig');
      $(`[data-i="${emptySelect}"]`).scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    form.fields.forEach((f) => { f.label = f.label.trim(); });
    form.updatedAt = Date.now();
    await db.put('forms', form);
    dirty = false;
    toast('Formulier opgeslagen');
    go(`#/form/${form.id}`);
  };
}

// ---------- fill ----------
async function viewFill(formId, entryId) {
  let entry, form;
  if (entryId) {
    entry = await db.get('entries', entryId);
    if (!entry) return go('#/');
    form = entry.form; // de versie van het formulier op het moment van invullen
  } else {
    form = await db.get('forms', formId);
    if (!form) return go('#/');
    entry = { id: uid(), formId: form.id, form: clone(form), values: {}, createdAt: Date.now() };
  }
  const values = clone(entry.values);

  setHeader(form.title, { back: entryId ? `#/entry/${entryId}` : `#/form/${formId}` });

  app.innerHTML = `
    ${form.description ? `<p class="form-intro">${esc(form.description)}</p>` : ''}
    <form class="card sheet" id="fill-form" novalidate>
      ${form.fields.map((f) => renderInput(f, values[f.id])).join('')}
      <div class="btn-row">
        <button type="button" class="btn" id="save-only">Opslaan</button>
        <button type="submit" class="btn primary">Opslaan en PDF delen</button>
      </div>
    </form>
  `;

  const sigPads = {};
  form.fields.filter((f) => f.type === 'signature').forEach((f) => {
    sigPads[f.id] = setupSignature($(`[data-sig="${f.id}"]`), values[f.id], (v) => { values[f.id] = v; dirty = true; clearError(f.id); });
  });

  const formEl = $('#fill-form');
  formEl.addEventListener('input', (e) => {
    const id = e.target.name;
    if (!id) return;
    const f = form.fields.find((x) => x.id === id);
    if (!f || f.type === 'photo') return;
    values[id] = f.type === 'checkbox' ? e.target.checked : e.target.value;
    dirty = true;
    clearError(id);
  });

  formEl.addEventListener('change', async (e) => {
    if (e.target.type !== 'file') return;
    const id = e.target.name;
    const file = e.target.files[0];
    if (!file) return;
    const box = $(`[data-photo="${id}"]`);
    box.querySelector('.hint').textContent = 'Foto verwerken…';
    try {
      values[id] = await resizeImage(file, 1600, 0.82);
      dirty = true;
      clearError(id);
      refreshPhoto(box, values[id]);
    } catch {
      box.querySelector('.hint').textContent = 'Deze foto kon niet worden gelezen.';
    }
    e.target.value = '';
  });

  formEl.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-photo-remove]');
    if (rm) {
      const id = rm.dataset.photoRemove;
      delete values[id];
      dirty = true;
      refreshPhoto($(`[data-photo="${id}"]`), null);
    }
  });

  function clearError(id) {
    const w = $(`[data-field="${id}"]`);
    if (w && w.classList.contains('invalid')) { w.classList.remove('invalid'); const m = $('.error-msg', w); if (m) m.remove(); }
  }

  function validate() {
    let first = null;
    form.fields.forEach((f) => {
      if (!f.required) return;
      const v = values[f.id];
      const empty = v === undefined || v === null || (typeof v === 'string' && !v.trim());
      if (empty) {
        const w = $(`[data-field="${f.id}"]`);
        if (!w.classList.contains('invalid')) {
          w.classList.add('invalid');
          w.insertAdjacentHTML('beforeend', '<span class="error-msg">Dit veld is verplicht.</span>');
        }
        first = first || w;
      }
    });
    if (first) {
      first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('Vul de verplichte velden in');
      return false;
    }
    return true;
  }

  async function save() {
    entry.values = values;
    entry.updatedAt = Date.now();
    await db.put('entries', entry);
    dirty = false;
  }

  $('#save-only').onclick = async () => {
    if (!validate()) return;
    await save();
    toast('Opgeslagen');
    go(`#/entry/${entry.id}`);
  };

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    if (!validate()) return;
    await save();
    // Deel direct vanuit de klik zodat de browser het deelmenu toestaat
    await sharePdf(entry);
    go(`#/entry/${entry.id}`);
  };

  cleanup = () => Object.values(sigPads).forEach((p) => p.destroy());
}

function renderInput(f, v) {
  const req = f.required ? '<span class="req" aria-hidden="true">*</span>' : '';
  const name = `name="${f.id}" id="in-${f.id}"`;
  const ph = f.placeholder ? `placeholder="${esc(f.placeholder)}"` : '';
  const label = `<label for="in-${f.id}">${esc(f.label)}${req}</label>`;
  switch (f.type) {
    case 'heading':
      return `<h2 style="margin:20px 0 12px;font-size:.95rem">${esc(f.label)}</h2>`;
    case 'text':
      return `<div class="field" data-field="${f.id}">${label}<input class="input" ${name} ${ph} value="${esc(v || '')}" autocomplete="off"></div>`;
    case 'textarea':
      return `<div class="field" data-field="${f.id}">${label}<textarea class="textarea" ${name} ${ph}>${esc(v || '')}</textarea></div>`;
    case 'number':
      return `<div class="field" data-field="${f.id}">${label}<input class="input" type="number" inputmode="decimal" step="any" ${name} ${ph} value="${esc(v ?? '')}"></div>`;
    case 'date':
      return `<div class="field" data-field="${f.id}">${label}<input class="input" type="date" ${name} value="${esc(v || '')}"></div>`;
    case 'select':
      return `<div class="field" data-field="${f.id}">${label}<select class="select" ${name}>
        <option value="">Kies…</option>
        ${(f.options || []).map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}
      </select></div>`;
    case 'checkbox':
      return `<div class="field" data-field="${f.id}"><label class="check"><input type="checkbox" ${name} ${v ? 'checked' : ''}> ${esc(f.label)}</label></div>`;
    case 'signature':
      return `<div class="field" data-field="${f.id}"><span class="label">${esc(f.label)}${req}</span>
        <div class="sig-pad" data-sig="${f.id}"><canvas></canvas><div class="sig-line"></div><div class="sig-hint">Teken hier</div></div>
        <div class="sig-actions"><button type="button" class="btn small" data-sig-clear="${f.id}">Wissen</button></div></div>`;
    case 'photo':
      return `<div class="field" data-field="${f.id}"><span class="label">${esc(f.label)}${req}</span>
        <div class="photo-box" data-photo="${f.id}">${photoInner(f.id, v)}</div></div>`;
    default:
      return '';
  }
}

function photoInner(id, v) {
  return `
    ${v ? `<img src="${v}" alt="">` : ''}
    <span class="hint">${v ? '' : 'Nog geen foto'}</span>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <label class="btn small">${v ? 'Andere foto' : 'Foto maken of kiezen'}
        <input type="file" accept="image/*" name="${id}" hidden></label>
      ${v ? `<button type="button" class="btn small danger" data-photo-remove="${id}">Verwijderen</button>` : ''}
    </div>`;
}
function refreshPhoto(box, v) { box.innerHTML = photoInner(box.dataset.photo, v); }

function resizeImage(file, max, quality) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('img')); };
    img.src = url;
  });
}

function setupSignature(pad, initial, onChange) {
  const canvas = $('canvas', pad);
  const ctx = canvas.getContext('2d');
  let drawing = false, last = null, hasInk = !!initial;
  const hint = $('.sig-hint', pad);

  function size() {
    const r = pad.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const prev = hasInk ? canvas.toDataURL() : initial;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
    if (prev) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, r.width, r.height);
      img.src = prev;
    }
  }
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); hint.hidden = true; ctx.beginPath(); ctx.arc(last.x, last.y, 1.1, 0, Math.PI * 2); ctx.fillStyle = '#111'; ctx.fill(); };
  const move = (e) => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p;
  };
  const up = () => {
    if (!drawing) return;
    drawing = false; hasInk = true;
    onChange(exportTrimmed());
  };
  function exportTrimmed() {
    // Witte achtergrond zodat de handtekening goed in de PDF staat
    const out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const o = out.getContext('2d');
    o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
    o.drawImage(canvas, 0, 0);
    return out.toDataURL('image/png');
  }

  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  const clearBtn = $(`[data-sig-clear="${pad.dataset.sig}"]`);
  clearBtn.onclick = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasInk = false; initial = null; hint.hidden = false;
    onChange(undefined);
  };
  if (initial) hint.hidden = true;
  size();
  const ro = new ResizeObserver(() => { if (canvas.width !== Math.round(pad.clientWidth * (window.devicePixelRatio || 1))) size(); });
  ro.observe(pad);
  return { destroy: () => ro.disconnect() };
}

// ---------- entry view ----------
async function viewEntry(id) {
  const entry = await db.get('entries', id);
  if (!entry) return go('#/');
  const form = entry.form;
  setHeader(form.title, {
    back: (await db.get('forms', entry.formId)) ? `#/form/${entry.formId}` : '#/',
    actions: `<div class="menu-wrap"><button class="icon-btn" id="entry-menu" aria-label="Meer">${icon('more', 22)}</button></div>`,
  });

  app.innerHTML = `
    <p class="form-intro">Ingevuld op ${fmtDateTime(entry.createdAt)}${entry.updatedAt - entry.createdAt > 60000 ? ` · gewijzigd ${fmtDateTime(entry.updatedAt)}` : ''}</p>
    <div class="card kv">
      ${form.fields.map((f) => f.type === 'heading'
        ? `<h2 style="margin:16px 0 0">${esc(f.label)}</h2>`
        : `<div class="kv-item"><div class="kv-label">${esc(f.label)}</div><div class="kv-value">${displayValue(f, entry.values[f.id])}</div></div>`).join('')}
    </div>
    <div class="btn-row">
      <button class="btn primary" id="share">PDF delen</button>
      <button class="btn" id="download">PDF downloaden</button>
    </div>
    <div class="btn-row" style="margin-top:8px">
      <button class="btn" id="edit">Wijzigen</button>
    </div>
  `;
  let ready = null;
  buildPdf(entry).then((b) => { ready = b; }).catch((e) => console.error(e));
  $('#share').onclick = () => sharePdf(entry, ready);
  $('#download').onclick = () => (ready ? saveBlob(ready, pdfName(entry)) : downloadPdf(entry));
  $('#edit').onclick = () => go(`#/entry/${id}/edit`);
  $('#entry-menu').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      ['Opnieuw invullen met deze gegevens', async () => {
        const live = await db.get('forms', entry.formId);
        const copy = { id: uid(), formId: entry.formId, form: clone(live || form), values: clone(entry.values), createdAt: Date.now() };
        // Waarden van velden die niet meer bestaan laten we weg
        const ids = new Set(copy.form.fields.map((f) => f.id));
        Object.keys(copy.values).forEach((k) => { if (!ids.has(k)) delete copy.values[k]; });
        copy.updatedAt = Date.now();
        await db.put('entries', copy);
        go(`#/entry/${copy.id}/edit`);
      }],
      ['Verwijderen', async () => {
        if (!confirm('Dit ingevulde formulier verwijderen?')) return;
        await db.del('entries', id);
        toast('Verwijderd');
        go((await db.get('forms', entry.formId)) ? `#/form/${entry.formId}` : '#/');
      }, 'danger'],
    ]);
  };
}

function displayValue(f, v) {
  const none = '<span class="hint">—</span>';
  switch (f.type) {
    case 'checkbox': return v ? 'Ja' : 'Nee';
    case 'date': return v ? esc(fmtIsoDate(v)) : none;
    case 'number': return v !== undefined && v !== '' ? esc(fmtNum(v)) : none;
    case 'signature':
    case 'photo': return v ? `<img src="${v}" alt="${esc(f.label)}">` : none;
    default: return v !== undefined && v !== '' ? esc(v) : none;
  }
}

// ---------- PDF ----------
function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

async function buildPdf(entry) {
  if (!window.jspdf) throw new Error('PDF-bibliotheek niet geladen');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const form = entry.form;
  const W = 210, H = 297, M = 18, CW = W - M * 2;
  let y = M;
  const accent = [47, 93, 80];

  const ensure = (h) => { if (y + h > H - M - 8) { doc.addPage(); y = M; } };

  // Titel
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(20, 28, 24);
  const titleLines = doc.splitTextToSize(form.title, CW);
  doc.text(titleLines, M, y + 6);
  y += 6 + (titleLines.length - 1) * 8 + 4;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(110, 116, 112);
  doc.text(`Ingevuld op ${fmtDateTime(entry.createdAt)}`, M, y + 2);
  y += 5;
  if (form.description) {
    doc.setFontSize(10.5); doc.setTextColor(70, 76, 72);
    const lines = doc.splitTextToSize(form.description, CW);
    y += 3;
    lines.forEach((l) => { ensure(5.2); doc.text(l, M, y + 4); y += 5.2; });
  }
  y += 3;
  doc.setDrawColor(...accent); doc.setLineWidth(0.6); doc.line(M, y, W - M, y);
  y += 7;

  for (const f of form.fields) {
    const v = entry.values[f.id];
    if (f.type === 'heading') {
      ensure(14);
      y += 2;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.setTextColor(...accent);
      doc.text(doc.splitTextToSize(f.label, CW), M, y + 4);
      y += 6;
      doc.setDrawColor(220, 216, 207); doc.setLineWidth(0.3); doc.line(M, y, W - M, y);
      y += 5;
      continue;
    }

    // Label
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(110, 116, 112);
    const labelLines = doc.splitTextToSize(f.label, CW);

    if ((f.type === 'signature' || f.type === 'photo') && v) {
      const img = await loadImg(v);
      const maxW = f.type === 'signature' ? 80 : CW;
      const maxH = f.type === 'signature' ? 35 : 110;
      const r = Math.min(maxW / img.width, maxH / img.height);
      const iw = img.width * r, ih = img.height * r;
      ensure(labelLines.length * 4 + ih + 8);
      doc.text(labelLines, M, y + 3);
      y += labelLines.length * 4 + 2;
      doc.addImage(v, f.type === 'signature' ? 'PNG' : 'JPEG', M, y, iw, ih, undefined, 'FAST');
      if (f.type === 'signature') { doc.setDrawColor(180, 176, 168); doc.setLineWidth(0.2); doc.line(M, y + ih, M + iw, y + ih); }
      y += ih + 7;
      continue;
    }

    let text;
    if (f.type === 'checkbox') text = v ? 'Ja' : 'Nee';
    else if (f.type === 'date') text = v ? fmtIsoDate(v) : '';
    else if (f.type === 'number') text = v !== undefined && v !== '' ? fmtNum(v) : '';
    else text = v !== undefined && v !== null ? String(v) : '';
    const empty = !text.trim();

    doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
    const valueLines = empty ? ['—'] : doc.splitTextToSize(text, CW);
    const lh = 5.2;
    ensure(labelLines.length * 4 + Math.min(valueLines.length, 3) * lh + 4);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(110, 116, 112);
    doc.text(labelLines, M, y + 3);
    y += labelLines.length * 4 + 1.5;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
    doc.setTextColor(...(empty ? [160, 160, 160] : [25, 30, 28]));
    for (const l of valueLines) { ensure(lh); doc.text(l, M, y + 4); y += lh; }
    y += 4.5;
  }

  // Voettekst met paginanummers
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(150, 150, 150);
    doc.text(form.title, M, H - 10);
    doc.text(`Pagina ${p} van ${pages}`, W - M, H - 10, { align: 'right' });
  }
  return doc.output('blob');
}

function pdfName(entry) {
  const d = new Date(entry.createdAt);
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${slug(entry.form.title)}-${stamp}.pdf`;
}

// `ready` is een vooraf gemaakte PDF. Zo kan het deelmenu direct openen
// na een tik, wat sommige browsers (Safari) vereisen.
async function sharePdf(entry, ready = null) {
  let blob = ready;
  if (!blob) {
    try { blob = await buildPdf(entry); } catch (e) { console.error(e); toast('PDF maken mislukt'); return; }
  }
  const name = pdfName(entry);
  const file = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: entry.form.title });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return; // gebruiker sloot het deelmenu
      if (e.name === 'NotAllowedError') { toast('PDF staat klaar, tik op "PDF delen"'); return; }
    }
  }
  saveBlob(blob, name);
  toast('Delen wordt hier niet ondersteund, PDF is gedownload');
}

async function downloadPdf(entry) {
  try { saveBlob(await buildPdf(entry), pdfName(entry)); } catch (e) { console.error(e); toast('PDF maken mislukt'); }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------- import / export ----------
async function exportForms(forms) {
  if (!forms.length) { toast('Er zijn nog geen formulieren'); return; }
  const data = { app: 'formulo', version: 1, exportedAt: new Date().toISOString(), forms };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const name = forms.length === 1 ? `${slug(forms[0].title)}.formulo.json` : `formulo-formulieren.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Formulo formulieren' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  saveBlob(blob, name);
}

async function importForms(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : data.forms;
    if (!Array.isArray(list)) throw new Error('format');
    const existing = new Set((await db.all('forms')).map((f) => f.id));
    let n = 0;
    for (const f of list) {
      if (!f || typeof f.title !== 'string' || !Array.isArray(f.fields)) continue;
      const fields = f.fields
        .filter((x) => x && FIELD_TYPES[x.type])
        .map((x) => ({ id: String(x.id || uid()), type: x.type, label: String(x.label || ''), required: !!x.required,
          ...(x.placeholder ? { placeholder: String(x.placeholder) } : {}),
          ...(x.type === 'select' ? { options: (x.options || []).map(String) } : {}) }));
      const form = { id: existing.has(f.id) || !f.id ? uid() : String(f.id), title: f.title, description: String(f.description || ''),
        fields, createdAt: Date.now(), updatedAt: Date.now() };
      if (existing.has(f.id)) form.title += ' (import)';
      await db.put('forms', form);
      n++;
    }
    toast(n ? `${n} formulier${n === 1 ? '' : 'en'} geïmporteerd` : 'Geen formulieren gevonden in dit bestand');
    route();
  } catch {
    toast('Dit bestand kon niet worden gelezen');
  }
}

// ---------- start ----------
async function seedIfEmpty() {
  // Eerste keer: zet één voorbeeldformulier klaar
  try {
    if (localStorage.getItem('formulo-seeded')) return;
    localStorage.setItem('formulo-seeded', '1');
  } catch { return; }
  const forms = await db.all('forms');
  if (forms.length) return;
  await db.put('forms', {
    id: uid(), title: 'Werkbon', description: 'Voorbeeldformulier. Pas het aan of verwijder het.',
    createdAt: Date.now(), updatedAt: Date.now(),
    fields: [
      { id: uid(), type: 'heading', label: 'Klant' },
      { id: uid(), type: 'text', label: 'Naam klant', required: true },
      { id: uid(), type: 'text', label: 'Adres' },
      { id: uid(), type: 'date', label: 'Datum', required: true },
      { id: uid(), type: 'heading', label: 'Werkzaamheden' },
      { id: uid(), type: 'select', label: 'Soort werk', options: ['Onderhoud', 'Reparatie', 'Installatie', 'Inspectie'] },
      { id: uid(), type: 'textarea', label: 'Omschrijving', placeholder: 'Wat is er gedaan?' },
      { id: uid(), type: 'number', label: 'Aantal uren' },
      { id: uid(), type: 'photo', label: 'Foto' },
      { id: uid(), type: 'checkbox', label: 'Werk is afgerond' },
      { id: uid(), type: 'signature', label: 'Handtekening klant' },
    ],
  });
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

seedIfEmpty().finally(route);
