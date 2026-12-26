const T = window.__TAURI__;
const call = (name, args) => T.core.invoke(name, args);
const on = (name, fn) => T.event.listen(name, (e) => fn(e.payload));
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const two = (n) => String(n).padStart(2, '0');
const clock = (s) => `${two(Math.floor(s / 60))}:${two(Math.floor(s % 60))}`;
const kills = (n) => `${n} ${n === 1 ? 'Kill' : 'Kills'}`;
const NAMES = { bild: 'Bild', montage: 'Montage', aufnahme: 'Aufnahme' };
let info, open = false, recFrom = 0, timer, arranging = false;

function say(text, bad) {
  $('msg').textContent = text;
  $('msg').className = bad ? 'bad' : '';
  $('msg').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { $('msg').hidden = true; }, 3000);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { say(String(e), true); } };
const sub = (id, text) => { $(id).querySelector('small').textContent = text; };

function drawTime() {
  if (open && recFrom) sub('record', clock((Date.now() - recFrom) / 1000));
}
const drawStatus = guard(async () => {
  const s = await call('status'), rec = s.recording != null, c = info.config;
  recFrom = rec ? Date.now() - s.recording * 1000 : 0;
  $('state').className = `state ${rec ? 'rec' : s.buffer ? 'ok' : ''}`;
  $('state').querySelector('span').textContent = rec ? 'Aufnahme läuft' : s.buffer ? `Puffer läuft · ${s.width}×${s.height}` : s.waiting ? 'Wartet auf FiveM' : 'Puffer aus';
  $('clip').disabled = !s.buffer;
  $('record').classList.toggle('rec', rec);
  $('record').querySelector('b').textContent = rec ? 'Aufnahme beenden' : 'Aufnahme starten';
  $('record').querySelector('i').className = `fa-solid ${rec ? 'fa-stop' : 'fa-circle'}`;
  sub('clip', c.replay_s < 60 ? `Letzte ${c.replay_s} Sekunden` : `Letzte ${c.replay_s / 60} min`);
  sub('record', 'Bis du sie beendest');
  drawTime();
});
// --- Verschieben: Plätze sind Anteile 0..1 des freien Platzes, wie in main.rs `place` ---
const GHOSTS = { badge: [136, 39], toast: [320, 64] };
function put(e, xy) {
  e.classList.toggle('free', !!xy);
  e.style.left = xy ? `${xy[0] * 100}%` : '';
  e.style.top = xy ? `${xy[1] * 100}%` : '';
  e.style.translate = xy ? `${-xy[0] * 100}% ${-xy[1] * 100}%` : '';
}
function spotXY(name) {
  const c = info.config, k = info.scale / devicePixelRatio, [w, h] = GHOSTS[name], pos = c[`${name}_pos`];
  if (c[`${name}_xy`]) return c[`${name}_xy`];
  const shift = name === 'toast' && c.badge && !c.badge_xy && c.badge_pos === pos ? 40 : 0;
  const at = (cell, full, part, extra) => {
    const room = full - part * k, edge = (16 + extra) * k;
    return Math.min(1, Math.max(0, (cell === 0 ? edge : cell === 1 ? room / 2 + extra * k : room - edge) / room));
  };
  return [at(pos % 3, innerWidth, w, 0), at(Math.floor(pos / 3), innerHeight, h, shift)];
}
function drawArrange() {
  document.body.classList.toggle('arrange', arranging);
  $('bar').hidden = !arranging;
  const c = info.config, k = info.scale / devicePixelRatio;
  for (const [name, [w, h]] of Object.entries(GHOSTS)) {
    const g = $(`g-${name}`);
    g.hidden = !arranging;
    g.style.width = `${w}px`; g.style.height = `${h}px`; g.style.zoom = k;
    g.classList.toggle('off', !c[name]);
    put(g, spotXY(name));
  }
  if (!arranging) return;
  const sw = (label, key) => { const b = el('button', c[key] ? 'an' : '', label); b.append(el('b', '', c[key] ? 'An' : 'Aus')); b.onclick = savePatch({ [key]: !c[key] }); return b; };
  const size = { 80: 100, 100: 120 }[c.overlay_size] ?? 80, big = el('button', 'an', 'Overlay-Größe');
  big.append(el('b', '', `${c.overlay_size} %`)); big.onclick = savePatch({ overlay_size: size });
  const reset = el('button', '', 'Zurücksetzen'), done = el('button', 'main', 'Fertig');
  reset.onclick = savePatch({ badge_pos: 0, toast_pos: 2, overlay_pos: 1, badge_xy: null, toast_xy: null, overlay_xy: null });
  done.onclick = () => setArrange(false);
  $('bar').replaceChildren(el('p', '', 'Mit der Maus ziehen'), sw('Aufnahmeanzeige', 'badge'), sw('Meldungen', 'toast'), sw('Abdunkeln', 'overlay_dim'), big, reset, done);
}
const savePatch = (patch) => guard(async () => { await call('set_config', { config: { ...info.config, ...patch } }); });
function setArrange(v) { arranging = v; drawArrange(); }
function drag(e, key) {
  e.addEventListener('pointerdown', (d) => {
    if (!arranging || d.button !== 0) return;
    d.preventDefault();
    const r = e.getBoundingClientRect(), dx = d.clientX - r.left, dy = d.clientY - r.top;
    let xy = null;
    const free = (v, full, part) => (full > part ? Math.min(1, Math.max(0, v / (full - part))) : 0);
    const move = (m) => { xy = [free(m.clientX - dx, innerWidth, r.width), free(m.clientY - dy, innerHeight, r.height)]; put(e, xy); };
    const end = () => {
      e.removeEventListener('pointermove', move);
      e.removeEventListener('pointerup', end);
      e.removeEventListener('pointercancel', end);
      if (xy) savePatch({ [key]: xy })();
    };
    e.setPointerCapture(d.pointerId);
    e.addEventListener('pointermove', move);
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
  });
}
function drawOptions() {
  const c = info.config, side = ['start', 'center', 'end'];
  document.body.classList.toggle('dim', c.overlay_dim);
  $('panel').style.justifySelf = side[c.overlay_pos % 3];
  $('panel').style.alignSelf = side[Math.floor(c.overlay_pos / 3)];
  put($('panel'), c.overlay_xy);
  $('panel').style.zoom = c.overlay_size / 100;
  const row = (label, value, active, patch) => { const b = el('button', active ? 'an' : '', label); b.append(el('b', '', value)); b.onclick = savePatch(patch); return b; };
  const sw = (label, key) => row(label, c[key] ? 'An' : 'Aus', c[key], { [key]: !c[key] });
  const next = { 0: 720, 720: 1080, 1080: 1440, 1440: 0 }[c.height] ?? 0;
  $('opts').replaceChildren(sw('Puffer', 'replay_on'), sw('Auto-Kills', 'auto_clip'), sw('Mikrofon', 'mic_on'), row('Qualität', { 0: 'Bildschirm', 720: '720p', 1080: '1080p', 1440: '1440p' }[c.height], true, { height: next }));
  for (const [id, key] of [['clip', 'key_clip'], ['record', 'key_record'], ['shot', 'key_shot']]) $(id).querySelector('kbd').textContent = c[key].replace('Ctrl', 'Strg').replace('Shift', 'Umschalt');
}
const refresh = guard(async () => { info = await call('overview'); drawOptions(); drawArrange(); await drawStatus(); });

function card(it) {
  const box = el('div', 'it'), pic = el('button', 'pic'), img = el('img');
  img.alt = '';
  call('thumb', { path: it.path }).then((p) => { img.src = T.core.convertFileSrc(p); }).catch(() => {});
  pic.append(img);
  pic.title = NAMES[it.kind] || 'Clip';
  const k = it.meta.kills;
  if (k.length) pic.append(el('span', '', kills(k.length)));
  if (it.meta.duration) for (const t of k) { const u = el('u'); u.style.left = `${t / it.meta.duration * 100}%`; pic.append(u); }
  pic.onclick = () => {
    if (it.kind === 'bild') return;
    const v = $('play').querySelector('video');
    v.src = T.core.convertFileSrc(it.path);
    v.volume = 0.6;
    $('play').hidden = false;
    v.play().catch(() => {});
  };
  const file = el('button', 'link main', 'Für Discord kopieren');
  file.onclick = guard(async () => {
    file.disabled = true; file.textContent = 'Wird vorbereitet …';
    try { await call('copy_file', { path: it.path }); say('Kopiert. In Discord Strg+V drücken.'); } finally { file.disabled = false; file.textContent = 'Für Discord kopieren'; }
  });
  box.append(pic, file);
  return box;
}
const drawLast = guard(async () => {
  if (!open) return;
  const l = await call('list');
  $('count').textContent = l.length;
  $('last').replaceChildren(...(l.length ? l.slice(0, 4).map(card) : [el('p', '', 'Noch keine Clips')]));
});

function stopVideo() {
  const v = $('play').querySelector('video');
  v.pause();
  v.removeAttribute('src');
  v.load();
  $('play').hidden = true;
}
const close = () => call('close_overlay');
$('esc').onclick = close;
$('move').onclick = () => setArrange(true);
drag($('panel'), 'overlay_xy');
drag($('g-badge'), 'badge_xy');
drag($('g-toast'), 'toast_xy');
$('app').onclick = () => call('open_app');
$('clip').onclick = guard(() => call('clip_now'));
$('record').onclick = guard(() => call('toggle_record'));
$('shot').onclick = guard(() => call('screenshot'));
$('play').onclick = (e) => { if (e.target === $('play')) stopVideo(); };
document.body.onpointerdown = (e) => { if (e.target === document.body && !arranging) close(); };
addEventListener('keydown', (e) => { if (e.key === 'Escape') arranging ? setArrange(false) : $('play').hidden ? close() : stopVideo(); });
addEventListener('contextmenu', (e) => e.preventDefault());

on('overlay', (state) => {
  open = !!state;
  arranging = state === 'arrange';
  if (!open) { document.body.classList.remove('on'); stopVideo(); return; }
  refresh().then(() => document.body.classList.toggle('on', open));
  drawLast();
});
on('status', () => { if (open) drawStatus(); });
on('config', () => { if (open) refresh(); });
on('library', drawLast);
setInterval(drawTime, 1000);
