// Comptes et classement, dans une base Postgres.
// Un mot de passe n'est jamais enregistré, seulement son empreinte scrypt ; pareil pour les sessions.
'use strict';
const { Pool, types } = require('pg');
const crypto = require('crypto');
types.setTypeParser(20, Number); // bigint : toutes nos valeurs tiennent dans un nombre

const MONDES = ['corail', 'givre', 'fournaise', 'sylve', 'abysse', 'rouage', 'praline', 'tempete', 'asteria', 'orbitale', 'nebula', 'galaxie', 'pulsar', 'trounoir', 'coffre'];
// Au-delà, un score ne vient pas d'une vraie course : il reste dans la partie mais n'entre pas au classement
const PLAFOND = 3e6, PLAFOND_TOTAL = 1e9;
const DUREE = 365 * 864e5, MAX_CORPS = 16384, MAX_PARTIE = 8192, TOP = 50;
const N = 16384, R = 8, P = 5; // coût de scrypt : environ 16 Mo et quelques dizaines de millisecondes
class Refus extends Error { constructor(code, m, plus) { super(m); this.code = code; this.plus = plus; } }

// L'adresse et le mot de passe de la base viennent des variables PGHOST, PGUSER, PGPASSWORD et PGDATABASE
const TABLES = `CREATE TABLE IF NOT EXISTS comptes(id text PRIMARY KEY, cle text NOT NULL UNIQUE, pseudo text NOT NULL, mdp text NOT NULL, robot integer NOT NULL DEFAULT 0, look jsonb, partie text, v integer NOT NULL DEFAULT 0, cree timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS sessions(jeton text PRIMARY KEY, compte text NOT NULL REFERENCES comptes(id) ON DELETE CASCADE, fin bigint NOT NULL);
  CREATE INDEX IF NOT EXISTS sessions_compte ON sessions(compte);
  CREATE TABLE IF NOT EXISTS scores(compte text NOT NULL REFERENCES comptes(id) ON DELETE CASCADE, monde text NOT NULL, n bigint NOT NULL, t bigint NOT NULL, PRIMARY KEY(compte, monde));
  CREATE INDEX IF NOT EXISTS scores_rang ON scores(monde, n DESC, t);`;
function ouvrirBase() {
  const db = new Pool({ max: 8, connectionTimeoutMillis: 4000, idleTimeoutMillis: 30e3, statement_timeout: 8000 });
  db.on('error', e => console.error('base :', e.message)); // connexion inactive coupée : la suivante se rouvre toute seule
  return db;
}

// ---------- mots de passe et pseudos ----------
let enCours = 0;
const deriver = (mdp, sel) => new Promise((ok, non) => crypto.scrypt(mdp.normalize('NFKC'), sel, 32, { N, r: R, p: P }, (e, k) => e ? non(e) : ok(k)));
// Peu de calculs à la fois : une rafale de connexions ne doit pas figer les duels ni remplir la mémoire
async function calcul(f) { if (enCours >= 12) throw new Refus(503, 'Beaucoup de monde en ce moment. Réessaie dans un instant.'); enCours++; try { return await f(); } finally { enCours--; } }
const hacher = mdp => calcul(async () => { const sel = crypto.randomBytes(16); return sel.toString('hex') + ':' + (await deriver(mdp, sel)).toString('hex'); });
const BIDON = '00'.repeat(16) + ':' + '00'.repeat(32);
const verifier = (mdp, h) => calcul(async () => { const [s, k] = h.split(':'); return crypto.timingSafeEqual(await deriver(mdp, Buffer.from(s, 'hex')), Buffer.from(k, 'hex')); });
const empreinte = j => crypto.createHash('sha256').update(j).digest('hex');
// « Élodie », « elodie » et « ELODIE » sont le même pseudo : personne ne peut se faire passer pour un autre
const clePseudo = p => p.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
function lirePseudo(v) {
  const p = typeof v === 'string' ? v.normalize('NFKC').trim() : '';
  if (!/^[\p{Script=Latin}\d_-]{3,16}$/u.test(p)) throw new Refus(400, 'Le pseudo fait de 3 à 16 caractères : lettres, chiffres, tiret ou souligné.');
  return p;
}
function lireMdp(v) {
  if (typeof v !== 'string' || v.length < 8) throw new Refus(400, 'Le mot de passe fait au moins 8 caractères.');
  if (v.length > 128) throw new Refus(400, 'Le mot de passe est trop long.');
  return v;
}

// ---------- freins contre les essais en série ----------
const FREINS = new Map();
function frein(cle, max, duree) { const t = Date.now(), f = FREINS.get(cle); if (f && f.fin > t && f.n >= max) throw new Refus(429, 'Trop d’essais. Réessaie un peu plus tard.'); return () => { const g = FREINS.get(cle); if (g && g.fin > t) g.n++; else FREINS.set(cle, { n: 1, fin: t + duree }); }; }

function comptes({ adresse, proxy }) {
  const db = ouvrirBase(), un = async (s, ...v) => (await db.query(s, v)).rows[0], fait = async (s, ...v) => (await db.query(s, v)).rowCount;
  // La base peut démarrer après le jeu : on réessaie jusqu'à ce qu'elle réponde
  let prete = false, ferme = false, relance;
  (async function preparer() { try { await db.query('BEGIN; SELECT pg_advisory_xact_lock(815815); ' + TABLES + ' COMMIT;'); prete = true; console.log('Comptes et classement : base prête'); } catch (e) { if (ferme) return; console.error('Base injoignable, nouvel essai dans 5 s :', e.message || e.code); relance = setTimeout(preparer, 5000); } })();
  const menage = setInterval(() => { const t = Date.now(); for (const [k, f] of FREINS) if (f.fin < t) FREINS.delete(k); if (prete) db.query('DELETE FROM sessions WHERE fin<$1', [t]).catch(() => { }); }, 600e3); menage.unref();

  const parId = id => un('SELECT * FROM comptes WHERE id=$1', id), parCle = cle => /^[\p{L}\d_-]{1,40}$/u.test(cle) ? un('SELECT * FROM comptes WHERE cle=$1', cle) : undefined;
  const jetonDe = req => /(?:^|;\s*)cap=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
  const biscuit = (req, res, j) => res.setHeader('Set-Cookie', `cap=${j}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${j ? DUREE / 1000 : 0}${proxy && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
  async function entrer(req, res, id) { const j = crypto.randomBytes(32).toString('base64url'); await fait('INSERT INTO sessions VALUES($1,$2,$3)', empreinte(j), id, Date.now() + DUREE); biscuit(req, res, j); }
  async function qui(req, res) {
    const j = jetonDe(req), t = Date.now(), c = j && await un('SELECT c.*, s.fin FROM sessions s JOIN comptes c ON c.id=s.compte WHERE s.jeton=$1 AND s.fin>$2', empreinte(j), t); if (!c) return null;
    if (c.fin - t < DUREE * .9) { await fait('UPDATE sessions SET fin=$1 WHERE jeton=$2', t + DUREE, empreinte(j)); biscuit(req, res, j); }
    return c;
  }
  const exiger = async (req, res) => { const c = await qui(req, res); if (!c) throw new Refus(401, 'Reconnecte-toi à ton compte.'); return c; };
  const montrer = c => ({ id: c.id, pseudo: c.pseudo, v: c.v, save: c.partie ? JSON.parse(c.partie) : null });

  async function garder(id, v, s) {
    if (!s || typeof s !== 'object' || Array.isArray(s) || !('best' in s || 'total' in s)) throw new Refus(400, 'Partie illisible.');
    const j = JSON.stringify(s); if (j.length > MAX_PARTIE) throw new Refus(413, 'Partie trop lourde.');
    const wb = s.wb && typeof s.wb === 'object' ? s.wb : {}, robot = Number.isInteger(s.skin) && s.skin >= 0 && s.skin <= 7 ? s.skin : 0, ms = [], ns = [];
    // L'apparence du robot, montrée au classement : quelques petits nombres, ou rien
    const look = Array.isArray(s.look) && s.look.length <= 32 && s.look.every(x => Number.isInteger(x) && x >= 0 && x < 100) && s.look.some(Boolean) ? JSON.stringify(s.look) : null;
    const noter = (m, x, max) => { x = Math.floor(x); if (x > 0 && x <= max) { ms.push(m); ns.push(x); } };
    // Les toutes premières versions du jeu n'avaient qu'un record, celui de Corail
    for (const m of MONDES) noter(m, Object.hasOwn(wb, m) ? +wb[m] : m === 'corail' ? +s.best : 0, PLAFOND);
    noter('total', +s.total, PLAFOND_TOTAL);
    // Une seule requête, donc tout ou rien : les scores ne s'écrivent que si la partie était à jour
    return !!(await un(`WITH p AS (UPDATE comptes SET partie=$1, robot=$2, look=$8, v=v+1 WHERE id=$3 AND v=$4 RETURNING id),
      s AS (INSERT INTO scores SELECT p.id, x.m, x.n, $7 FROM p, unnest($5::text[], $6::bigint[]) AS x(m, n) ON CONFLICT(compte, monde) DO UPDATE SET n=excluded.n, t=excluded.t WHERE excluded.n>scores.n)
      SELECT id FROM p`, j, robot, id, v, ms, ns, Date.now(), look));
  }
  // Vérifie le mot de passe en freinant les essais, par adresse et par compte
  async function controler(req, c, mdp, cle) {
    const a = frein('ip ' + adresse(req), 20, 900e3), b = frein('compte ' + cle, 40, 900e3); a(); b();
    const bon = await verifier(typeof mdp === 'string' ? mdp.slice(0, 128) : '', c ? c.mdp : BIDON);
    if (!c || !bon) return false;
    FREINS.delete('ip ' + adresse(req)); FREINS.delete('compte ' + cle); return true;
  }

  const ROUTES = {
    'GET /compte/moi': async (req, res) => { const c = await qui(req, res); return c ? montrer(c) : { id: null }; },
    'POST /compte/creer': async (req, res, d) => {
      const pseudo = lirePseudo(d.pseudo), mdp = lireMdp(d.mdp), cle = clePseudo(pseudo), pris = () => new Refus(409, 'Ce pseudo est déjà pris.');
      frein('essai ' + adresse(req), 60, 3600e3)(); if (await parCle(cle)) throw pris();
      const compter = frein('creer ' + adresse(req), 10, 3600e3), h = await hacher(mdp), id = crypto.randomBytes(12).toString('hex');
      if (!await fait('INSERT INTO comptes(id,cle,pseudo,mdp) VALUES($1,$2,$3,$4) ON CONFLICT(cle) DO NOTHING', id, cle, pseudo, h)) throw pris();
      compter(); await entrer(req, res, id); return { id, pseudo, v: 0, save: null };
    },
    'POST /compte/entrer': async (req, res, d) => {
      const cle = clePseudo(typeof d.pseudo === 'string' ? d.pseudo.trim().slice(0, 40) : ''), c = await parCle(cle);
      if (!await controler(req, c, d.mdp, cle)) throw new Refus(403, 'Pseudo ou mot de passe incorrect.');
      await entrer(req, res, c.id); return montrer(c);
    },
    'POST /compte/sortir': async (req, res) => { const j = jetonDe(req); if (j) await fait('DELETE FROM sessions WHERE jeton=$1', empreinte(j)); biscuit(req, res, ''); return {}; },
    'POST /compte/partie': async (req, res, d) => {
      const c = await exiger(req, res); if (d.id !== c.id) throw new Refus(401, 'Reconnecte-toi à ton compte.');
      // Un autre appareil a enregistré entre-temps : il faut d'abord réunir les deux parties
      if (!Number.isInteger(d.v) || d.v < 0 || d.v > 2e9 || !await garder(c.id, d.v, d.save)) throw new Refus(409, 'Partie plus récente ailleurs.', montrer(await parId(c.id)));
      return { v: d.v + 1 };
    },
    'POST /compte/mdp': async (req, res, d) => {
      const c = await exiger(req, res), neuf = lireMdp(d.neuf); if (!await controler(req, c, d.mdp, c.cle)) throw new Refus(403, 'Mot de passe actuel incorrect.');
      await fait('UPDATE comptes SET mdp=$1 WHERE id=$2', await hacher(neuf), c.id); await fait('DELETE FROM sessions WHERE compte=$1', c.id); await entrer(req, res, c.id); return {};
    },
    'POST /compte/oter': async (req, res, d) => { const c = await exiger(req, res); if (!await controler(req, c, d.mdp, c.cle)) throw new Refus(403, 'Mot de passe incorrect.'); await fait('DELETE FROM comptes WHERE id=$1', c.id); biscuit(req, res, ''); return {}; },
    'GET /compte/classement': async (req, res, d, u) => {
      const m = u.searchParams.get('monde') || 'total'; if (m !== 'total' && !MONDES.includes(m)) throw new Refus(400, 'Monde inconnu.');
      const c = await qui(req, res), s = c && await un('SELECT n, t FROM scores WHERE monde=$1 AND compte=$2', m, c.id);
      const [k, top, rang] = await Promise.all([un('SELECT count(*) AS k FROM scores WHERE monde=$1', m),
        db.query('SELECT c.id, c.pseudo, c.robot, c.look, s.n FROM scores s JOIN comptes c ON c.id=s.compte WHERE s.monde=$1 ORDER BY s.n DESC, s.t LIMIT ' + TOP, [m]),
        s && un('SELECT count(*) AS k FROM scores WHERE monde=$1 AND (n>$2 OR (n=$2 AND t<$3))', m, s.n, s.t)]);
      return { joueurs: k.k, top: top.rows.map(l => ({ p: l.pseudo, r: l.robot, n: l.n, ...(l.look ? { l: l.look } : {}), ...(c && l.id === c.id ? { moi: true } : {}) })), moi: s ? { rang: rang.k + 1, n: s.n } : null };
    },
  };

  const lire = req => new Promise((ok, non) => {
    let n = 0; const l = []; req.on('data', b => { n += b.length; if (n > MAX_CORPS) { non(new Refus(413, 'Trop lourd.')); req.pause(); } else l.push(b); });
    req.on('end', () => { try { const d = JSON.parse(Buffer.concat(l).toString()); if (!d || typeof d !== 'object') throw 0; ok(d); } catch { non(new Refus(400, 'Demande illisible.')); } }); req.on('error', non);
  });
  async function repondre(req, res, u) {
    const rendre = (code, o) => { if (res.headersSent || res.destroyed) return; if (code === 413) res.setHeader('Connection', 'close'); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(JSON.stringify(o)); };
    try {
      const f = Object.hasOwn(ROUTES, req.method + ' ' + u.pathname) && ROUTES[req.method + ' ' + u.pathname]; if (!f) throw new Refus(404, 'Introuvable');
      if (!prete) throw new Refus(503, 'Les comptes sont indisponibles pour le moment.');
      let d = null;
      if (req.method === 'POST') {
        // Seule la page du jeu peut agir sur un compte : un autre site n'envoie ni cette origine ni ce type
        let h = ''; try { h = new URL(req.headers.origin).host; } catch { }
        if (!h || h !== req.headers.host && h !== req.headers['x-forwarded-host'] || !/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Refus(403, 'Origine refusée.');
        d = await lire(req);
      }
      rendre(200, await f(req, res, d, u));
    } catch (e) { if (e instanceof Refus) rendre(e.code, { m: e.message, ...e.plus }); else { console.error('compte :', e); rendre(500, { m: 'Le serveur a un souci. Réessaie plus tard.' }); } }
  }
  return { repondre, async fermer() { ferme = true; clearTimeout(relance); clearInterval(menage); await db.end(); } };
}
module.exports = { comptes };

// ---------- en ligne de commande, pour l'administrateur ----------
//   node comptes.js mdp PSEUDO        donne un nouveau mot de passe à un joueur qui a perdu le sien
//   node comptes.js supprimer PSEUDO  efface un compte et ses scores
if (require.main === module) (async () => {
  const [, , quoi, pseudo] = process.argv; if (!['mdp', 'supprimer'].includes(quoi) || !pseudo) { console.error('Usage : node comptes.js mdp|supprimer PSEUDO'); process.exit(1); }
  const db = ouvrirBase(), c = (await db.query('SELECT id, pseudo FROM comptes WHERE cle=$1', [clePseudo(pseudo)])).rows[0];
  if (!c) { console.error('Aucun compte à ce nom.'); process.exit(1); }
  if (quoi === 'mdp') { const m = crypto.randomBytes(9).toString('base64url'); await db.query('UPDATE comptes SET mdp=$1 WHERE id=$2', [await hacher(m), c.id]); await db.query('DELETE FROM sessions WHERE compte=$1', [c.id]); console.log(`Nouveau mot de passe de ${c.pseudo} : ${m}`); }
  else { await db.query('DELETE FROM comptes WHERE id=$1', [c.id]); console.log(`Compte ${c.pseudo} supprimé.`); }
  await db.end();
})().catch(e => { console.error(e.message || e.code); process.exit(1); });
