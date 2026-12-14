// Prepara i dati dell'app: catalogo delle carte da CardTrader e prezzi dal listino pubblico Cardmarket.
// Gira ogni giorno su GitHub (vedi .github/workflows/aggiorna.yml) e scrive tutto nella cartella "site",
// che viene pubblicata come sito. I dati sono compressi e cifrati con il codice dell'app (segreto APP_CODE).
import { webcrypto as crypto } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clean = (u) => String(u).replace(/\/+$/, '');
const CT = clean(process.env.CT_BASE || 'https://api.cardtrader.com/api/v2');
const CM = clean(process.env.CM_BASE || 'https://downloads.s3.cardmarket.com/productCatalog');
const TCGDEX = clean(process.env.TCGDEX_BASE || 'https://api.tcgdex.net/v2');
// il token incollato può avere attorno virgolette, spazi, a capo o la parola "Bearer": si tiene solo il token
function cleanToken(raw) {
  const t = String(raw || '').replace(/\s+/g, '');
  const jwt = t.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  if (jwt) return jwt[0];
  return t.replace(/^authorization:?/i, '').replace(/^bearer/i, '').replace(/^["'`<\[]+|["'`>\]]+$/g, '');
}
const TOKEN = cleanToken(process.env.CARDTRADER_TOKEN);
const TOKEN_SHAPE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(TOKEN);
const CODE = (process.env.APP_CODE || '').trim();
const GAMES = (process.env.GAMES || '').trim() || 'pokemon, one piece, dragon ball, yu-gi-oh, lorcana';
const OUT = path.resolve(ROOT, process.env.OUT_DIR || 'site');
const CACHE = path.resolve(ROOT, process.env.CACHE_DIR || '.cache');
const SALT_SEED = process.env.SALT_SEED || 'valutatore-carte';
const MAX_CARDS = Number(process.env.MAX_CARDS || 160000);
const ITER = 210000;
const DAY = 86400000;

class Fatal extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const squash = (s) => norm(s).replace(/ /g, '');
const asArray = (r) => (Array.isArray(r) ? r : r && Array.isArray(r.array) ? r.array : r && typeof r === 'object' ? Object.values(r).find(Array.isArray) || [] : []);
function numKey(s) {
  const runs = String(s || '').toUpperCase().match(/[A-Z]+|\d+/g);
  return runs ? runs.map((r) => (/^\d+$/.test(r) ? String(parseInt(r, 10)) : r)).join('.') : '';
}
const totalOf = (num) => { const i = String(num).indexOf('/'); return i < 0 ? '' : numKey(String(num).slice(i + 1)); };

// giochi nel listino pubblico Cardmarket: numero del file
const CM_GAMES = [['pokemon', 6], ['onepiece', 18], ['dragonball', 13], ['magic', 1], ['yugioh', 3], ['lorcana', 19], ['fleshandblood', 16], ['digimon', 17],
  ['starwarsunlimited', 21], ['riftbound', 22], ['vanguard', 8], ['finalfantasy', 9], ['weiss', 10], ['battlespirits', 20]];
const cmGameFor = (game) => { const k = squash(game.name + ' ' + game.display_name); const hit = CM_GAMES.find(([key]) => k.includes(key)); return hit ? hit[1] : null; };

async function getJson(url, headers, label) {
  let last = '';
  for (let i = 0; i < 5; i++) {
    let res;
    try { res = await fetch(url, { headers: Object.assign({ Accept: 'application/json', 'User-Agent': 'ValutatoreCarte-builder' }, headers || {}) }); }
    catch (e) { last = e.message; await sleep(1500 * (i + 1)); continue; }
    if (res.status === 429 || res.status >= 500) { last = 'risposta ' + res.status; await sleep(2500 * (i + 1)); continue; }
    if (res.status === 401) throw new Fatal(label + ': accesso rifiutato (401). Controlla il segreto CARDTRADER_TOKEN: ' + (TOKEN_SHAPE ? 'il valore ha la forma di un token, ma CardTrader non lo riconosce (forse è stato rigenerato o copiato a metà).' : 'il valore salvato non ha la forma di un token CardTrader (' + (TOKEN.length < 100 ? 'è troppo corto' : 'non inizia con eyJ') + ').'));
    if (!res.ok) throw new Error(label + ': risposta ' + res.status);
    try { return await res.json(); } catch { throw new Error(label + ': risposta non leggibile'); }
  }
  throw new Error(label + ': nessuna risposta (' + last + ')');
}
const ct = (p) => getJson(CT + p, { Authorization: 'Bearer ' + TOKEN }, 'CardTrader ' + p.split('?')[0]);

// più richieste insieme, ma distanziate: CardTrader accetta circa 20 richieste al secondo
async function pool(items, worker, size = 4, gap = 70) {
  let next = 0, last = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next++];
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      await worker(item);
    }
  };
  await Promise.all(Array.from({ length: size }, run));
}

async function readCache(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } }

async function buildCatalog(game, expansions) {
  const file = path.join(CACHE, 'g' + game.id + '.json');
  const cache = (await readCache(file)) || {};
  // v3: per ogni set si ricordano anche le lingue in cui esiste (servono al filtro «Lingua della carta»)
  const done = cache.v === 3 && cache.done ? cache.done : {};
  let recs = cache.v === 3 && Array.isArray(cache.recs) ? cache.recs : [];
  const elangs = cache.v === 3 && cache.elangs && typeof cache.elangs === 'object' ? cache.elangs : {};
  let langs = Array.isArray(cache.langs) ? cache.langs : [];
  const singles = new Set();
  try {
    const cats = asArray(await ct('/categories?game_id=' + game.id)).filter((c) => c.game_id == null || c.game_id === game.id);
    const named = cats.filter((c) => /single/i.test(c.name || ''));
    for (const c of named) singles.add(c.id);
    for (const c of named.length ? named : cats) {
      const lp = (c.properties || []).find((p) => /(^|_)language$/.test(p.name) && Array.isArray(p.possible_values));
      if (lp) { langs = lp.possible_values.map(String); break; }
    }
  } catch (e) { if (e instanceof Fatal) throw e; console.log('  categorie non disponibili: ' + e.message); }

  const ids = expansions.map((e) => e.id);
  const newest = new Set([...ids].sort((a, b) => b - a).slice(0, 12));
  const now = Date.now();
  const todo = ids.filter((id) => !done[id] || (newest.has(id) && now - done[id] > 3 * DAY)).sort((a, b) => b - a);
  let errors = 0, changed = false;
  const fresh = new Map();
  await pool(todo, async (id) => {
    try {
      const list = asArray(await ct('/blueprints/export?expansion_id=' + id));
      const anyProps = list.some((b) => Array.isArray(b.editable_properties));
      const rows = [];
      let setLangs = null;
      const fixedLangs = new Set();
      for (const b of list) {
        if (!b || b.id == null) continue;
        const props = Array.isArray(b.editable_properties) ? b.editable_properties : [];
        const fp = b.fixed_properties || {};
        const hasCond = props.some((p) => p && p.name === 'condition');
        const number = fp.collector_number != null ? fp.collector_number : b.collector_number != null ? b.collector_number : b.card_number != null ? b.card_number : b.number;
        const single = !anyProps ? (singles.size ? singles.has(b.category_id) : true) : singles.size ? (singles.has(b.category_id) || (hasCond && number != null)) : hasCond;
        if (!single) continue;
        if (!setLangs) {
          const lp = props.find((p) => p && /(^|_)language$/.test(p.name) && Array.isArray(p.possible_values));
          if (lp) setLangs = lp.possible_values.map(String);
          else {
            // set uscito in una lingua sola: la lingua è tra le proprietà fisse della carta
            const fk = Object.keys(fp).find((k) => /(^|_)language$/.test(k));
            for (const v of fk ? [].concat(fp[fk]) : []) if (typeof v === 'string' && v) fixedLangs.add(v);
          }
        }
        const cm = Array.isArray(b.card_market_ids) ? b.card_market_ids.filter(Boolean) : b.card_market_id ? [b.card_market_id] : [];
        rows.push([b.id, String(b.name || ''), String(b.version || ''), id, number == null ? '' : String(number), Number(cm[0]) || 0]);
      }
      fresh.set(id, rows);
      const ls = setLangs || [...fixedLangs];
      if (ls.length) elangs[id] = ls; else delete elangs[id];
    } catch (e) {
      if (e instanceof Fatal) throw e;
      errors++;
      if (errors <= 5) console.log('  set ' + id + ': ' + e.message);
    }
  });
  if (fresh.size) {
    recs = recs.filter((r) => !fresh.has(r[3]));
    for (const [id, rows] of fresh) { recs.push(...rows); done[id] = now; }
    changed = true;
  }
  const known = new Set(ids);
  const before = recs.length;
  recs = recs.filter((r) => known.has(r[3]));
  if (recs.length !== before) changed = true;
  for (const id of Object.keys(elangs)) if (!known.has(Number(id))) delete elangs[id];
  const catalogAt = changed || !cache.catalogAt ? now : cache.catalogAt;
  await mkdir(CACHE, { recursive: true });
  await writeFile(file, JSON.stringify({ v: 3, done, recs, langs, elangs, catalogAt }));
  console.log('  catalogo: ' + recs.length + ' carte, ' + todo.length + ' set scaricati ora' + (errors ? ', ' + errors + ' non riusciti (si riprova domani)' : ''));
  return { recs, langs, elangs, catalogAt };
}

async function tcgdexTotals() {
  const byName = new Map(), byCode = new Map();
  for (const lang of ['en', 'ja']) {
    try {
      for (const s of asArray(await getJson(TCGDEX + '/' + lang + '/sets', null, 'TCGdex'))) {
        if (!s || !s.cardCount || !s.cardCount.official) continue;
        const k = norm(s.name).split(' ').filter((w) => !['pokemon', 'tcg', 'the'].includes(w)).join('');
        if (k && !byName.has(k)) byName.set(k, s.cardCount.official);
        const c = squash(s.id);
        if (c && !byCode.has(c)) byCode.set(c, s.cardCount.official);
      }
    } catch (e) { console.log('  totali dei set (' + lang + ') non disponibili: ' + e.message); }
  }
  return (exp) => byName.get(norm(exp.name).split(' ').filter((w) => !['pokemon', 'tcg', 'the'].includes(w)).join('')) || byCode.get(squash(exp.code)) || '';
}

function pxOf(row) {
  const sp = (b) => row[b + '-holo'] || row[b + '-foil'] || row[b + '-reverse'] || 0;
  const a = [row.low || 0, row.trend || 0, row.avg7 || 0, row.avg30 || 0, sp('low'), sp('trend'), sp('avg7'), sp('avg30')];
  while (a.length && !a[a.length - 1]) a.pop();
  return a.length ? a : 0;
}

async function main() {
  if (!TOKEN) throw new Fatal('Manca il segreto CARDTRADER_TOKEN: aggiungilo nelle impostazioni del repository (Secrets and variables → Actions).');
  if (CODE.length < 6) throw new Fatal('Manca il segreto APP_CODE, oppure è troppo corto: scegli un codice di almeno 6 caratteri.');

  // chiave di cifratura dal codice dell'app
  const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('valutatore-carte:' + SALT_SEED))).slice(0, 16);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(CODE), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const seal = async (text) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ctext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, gzipSync(Buffer.from(text, 'utf8'))));
    const out = new Uint8Array(12 + ctext.length);
    out.set(iv); out.set(ctext, 12);
    return out;
  };

  await rm(OUT, { recursive: true, force: true });
  await mkdir(path.join(OUT, 'data'), { recursive: true });
  await cp(path.join(ROOT, 'app'), OUT, { recursive: true });

  const want = GAMES.split(',').map(squash).filter(Boolean);
  const games = asArray(await ct('/games')).map((g) => ({ id: g.id, name: String(g.name || ''), display_name: String(g.display_name || g.name || '') }))
    .filter((g) => want.some((w) => squash(g.name + ' ' + g.display_name).includes(w)));
  if (!games.length) throw new Fatal('Nessun gioco CardTrader corrisponde a: ' + GAMES);
  const expansions = asArray(await ct('/expansions')).map((e) => ({ id: e.id, game_id: e.game_id, code: String(e.code || ''), name: String(e.name || '') }));
  let totals = null;
  const index = { v: 1, built: new Date().toISOString(), salt: Buffer.from(salt).toString('base64'), iter: ITER, games: {} };
  const enc = new TextEncoder();

  for (const game of games) {
    console.log(game.display_name);
    try {
      const exps = expansions.filter((e) => e.game_id === game.id);
      const { recs, langs, elangs, catalogAt } = await buildCatalog(game, exps);
      if (!recs.length) { console.log('  nessuna carta: salto'); continue; }
      if (recs.length > MAX_CARDS) { console.log('  troppe carte per il telefono (' + recs.length + '): salto'); continue; }
      // totale del set: quello scritto sulle carte (042/128), altrimenti da TCGdex per Pokémon
      const tally = new Map(), count = new Map();
      for (const r of recs) {
        count.set(r[3], (count.get(r[3]) || 0) + 1);
        const t = totalOf(r[4]);
        if (t) { let m = tally.get(r[3]); if (!m) tally.set(r[3], (m = new Map())); m.set(t, (m.get(t) || 0) + 1); }
      }
      if (!totals && squash(game.name + game.display_name).includes('pokemon')) totals = await tcgdexTotals();
      const isPokemon = squash(game.name + game.display_name).includes('pokemon');
      const used = exps.filter((e) => count.get(e.id));
      const expIdx = new Map(used.map((e, i) => [e.id, i]));
      const expRows = used.map((e) => {
        let total = '';
        const m = tally.get(e.id);
        if (m) { let bc = 0; for (const [k, c] of m) if (c > bc) { total = k; bc = c; } }
        if (!total && isPokemon && totals) total = String(totals(e) || '');
        return [e.id, e.name, e.code, total];
      });
      // blocchi di catalogo
      const chunks = [];
      let cur = [], size = 0;
      for (const r of recs) {
        const row = [r[0], r[1], r[2], expIdx.has(r[3]) ? expIdx.get(r[3]) : -1, r[4], r[5]];
        const len = enc.encode(JSON.stringify(row)).length + 1;
        if (size + len > 170000 && cur.length) { chunks.push(cur); cur = []; size = 0; }
        cur.push(row); size += len;
      }
      if (cur.length) chunks.push(cur);
      // prezzi dal listino pubblico Cardmarket
      let pricesDay = '', guide = null;
      const cmId = cmGameFor(game);
      if (cmId) {
        try {
          const j = await getJson(CM + '/priceGuide/price_guide_' + cmId + '.json', null, 'Listino Cardmarket');
          const rows = Array.isArray(j) ? j : j.priceGuides || j.priceGuide || asArray(j);
          guide = new Map();
          for (const row of rows) if (row && row.idProduct != null) guide.set(Number(row.idProduct), row);
          pricesDay = String(j.createdAt || new Date().toISOString()).slice(0, 10);
          console.log('  listino Cardmarket del ' + pricesDay + ': ' + guide.size + ' prodotti');
        } catch (e) { console.log('  listino Cardmarket non disponibile: ' + e.message); }
      } else console.log('  gioco non presente nel listino Cardmarket: solo catalogo');
      const dir = path.join(OUT, 'data', 'g' + game.id);
      await mkdir(dir, { recursive: true });
      for (let i = 0; i < chunks.length; i++) {
        await writeFile(path.join(dir, 'c' + i + '.bin'), await seal(JSON.stringify(chunks[i])));
        if (guide) await writeFile(path.join(dir, 'p' + i + '.bin'), await seal(JSON.stringify(chunks[i].map((row) => { const g = row[5] ? guide.get(row[5]) : null; return g ? pxOf(g) : 0; }))));
      }
      const info = { id: game.id, name: game.name, display_name: game.display_name, count: recs.length, chunks: chunks.length, catalogAt, pricesAt: Date.now(), pricesDay };
      // lingue di ogni set, in forma compatta: elenchi distinti + posizione dell'elenco per ogni set
      const lsets = [], lpos = new Map(), lmap = {};
      for (const e of used) {
        const l = elangs[e.id];
        if (!l || !l.length) continue;
        const k = l.join(',');
        if (!lpos.has(k)) { lpos.set(k, lsets.length); lsets.push(k); }
        lmap[e.id] = lpos.get(k);
      }
      await writeFile(path.join(dir, 'meta.bin'), await seal(JSON.stringify(Object.assign({ v: 1, exps: JSON.stringify(expRows), langs, el: JSON.stringify({ s: lsets, m: lmap }) }, info))));
      index.games['g' + game.id] = info;
      console.log('  pubblicato: ' + chunks.length + ' blocchi');
    } catch (e) {
      if (e instanceof Fatal) throw e;
      console.log('  non riuscito: ' + e.message);
    }
  }
  if (!Object.keys(index.games).length) throw new Fatal('Nessun gioco preparato: il sito non viene aggiornato.');
  await writeFile(path.join(OUT, 'data', 'check.bin'), await seal('valutatore-carte'));
  await writeFile(path.join(OUT, 'data', 'index.json'), JSON.stringify(index));
  console.log('Fatto: ' + Object.values(index.games).map((g) => g.display_name + ' (' + g.count + ')').join(', '));
}

main().catch((e) => {
  console.error((e instanceof Fatal ? 'ERRORE: ' : 'ERRORE imprevisto: ') + e.message);
  process.exit(1);
});
