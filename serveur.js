// Cap Comète : sert les fichiers du jeu, relie deux joueurs pour un duel et tient les comptes (comptes.js).
// Des duels, rien n'est enregistré : les salons vivent en mémoire et disparaissent quand les joueurs partent.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 3000;
const DOSSIER = path.resolve(process.env.DOSSIER || path.join(__dirname, 'jeu'));
const PROXY = process.env.PROXY !== '0';                       // derrière Traefik, Nginx… : l'adresse du joueur est dans X-Forwarded-For
const ORIGINES = (process.env.ORIGINES || '').split(',').map(s => s.trim()).filter(Boolean); // autres sites autorisés à ouvrir un duel
const MAX_SALONS = 2000, MAX_PAR_IP = 24, ATTENTE = 15 * 60e3, SILENCE = 60e3;

// ---------- fichiers ----------
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', webmanifest: 'application/manifest+json', css: 'text/css', webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', mp3: 'audio/mpeg', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' };
// La liste est dressée au démarrage : une adresse qui n'y est pas n'existe pas, donc aucun fichier hors du dossier n'est lisible
const FICHIERS = new Map();
(function lister(d, base) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    if (f.name.startsWith('.') || f.name === '_headers') continue;
    const p = path.join(d, f.name), url = base + f.name;
    if (f.isDirectory()) lister(p, url + '/');
    else if (f.isFile()) { const b = fs.readFileSync(p), ext = path.extname(f.name).slice(1); FICHIERS.set(url, { p, taille: b.length, type: TYPES[ext] || 'application/octet-stream', etag: '"' + crypto.createHash('sha1').update(b).digest('hex').slice(0, 16) + '"', compresse: /^(html|js|json|webmanifest|css|txt)$/.test(ext), gz: null }); }
  }
})(DOSSIER, '/');
if (!FICHIERS.has('/index.html')) { console.error('index.html introuvable dans ' + DOSSIER); process.exit(1); }

const adresse = req => PROXY && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress;
// Sans base, le jeu et les duels marchent quand même : seuls les comptes et le classement manquent
const COMPTES = process.env.PGHOST ? require('./comptes').comptes({ adresse, proxy: PROXY }) : null;

const serveur = http.createServer((req, res) => {
  let u, url; try { url = new URL(req.url, 'http://x'); u = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
  if (u.startsWith('/compte/')) { if (COMPTES) COMPTES.repondre(req, res, url); else res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end('{"m":"Les comptes sont indisponibles pour le moment."}'); return; }
  if (u === '/duel/etat') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: true, salons: SALONS.size })); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  const f = FICHIERS.get(u === '/' ? '/index.html' : u);
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Introuvable'); return; }
  const h = { 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, h).end(); return; }
  if (f.compresse && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const donner = b => { h['Content-Encoding'] = 'gzip'; h['Content-Length'] = b.length; res.writeHead(200, h).end(req.method === 'HEAD' ? undefined : b); };
    if (f.gz) return donner(f.gz);
    fs.readFile(f.p, (e, b) => { if (e) { res.writeHead(500).end(); return; } zlib.gzip(b, { level: 7 }, (e2, z) => { if (e2) { res.writeHead(500).end(); return; } f.gz = z; donner(z); }); });
    return;
  }
  h['Content-Length'] = f.taille; res.writeHead(200, h);
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(f.p).on('error', () => res.destroy()).pipe(res);
});

// ---------- salons ----------
// Un salon relie deux joueurs. Le serveur choisit le code, prévient des arrivées et des départs, et transmet le reste sans le lire.
const LETTRES = 'ABCDEFGHJKLMNPQRSTUVWXYZ', SALONS = new Map(), PAR_IP = new Map();
const nouveauCode = () => { for (let i = 0; i < 50; i++) { let c = ''; for (let k = 0; k < 4; k++) c += LETTRES[crypto.randomInt(LETTRES.length)]; if (!SALONS.has(c)) return c; } return null; };
const dire = (w, m) => { if (w && w.readyState === 1) w.send(JSON.stringify(m)); };
const entier = (v, max) => Number.isInteger(v) && v >= 0 && v <= max ? v : 0;
const texte = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';

function quitter(w) {
  const s = w.salon; if (!s) return; w.salon = null;
  const autre = s.j[0] === w ? s.j[1] : s.j[0]; SALONS.delete(s.code);
  if (autre) { autre.salon = null; dire(autre, { a: 'parti' }); }
}
function ordre(w, m) {
  if (m.a === 'creer') {
    quitter(w); if (SALONS.size >= MAX_SALONS) return dire(w, { a: 'err', m: 'complet' });
    const code = nouveauCode(); if (!code) return dire(w, { a: 'err', m: 'complet' });
    w.robot = entier(m.s, 7); SALONS.set(code, w.salon = { code, v: texte(m.v, 24), j: [w, null], t: Date.now() });
    return dire(w, { a: 'cree', c: code });
  }
  if (m.a === 'rejoindre') {
    quitter(w); const s = SALONS.get(texte(m.c, 8).toUpperCase());
    if (!s) { if (++w.rates > 8) return w.close(1008, 'trop d’essais'); return dire(w, { a: 'err', m: 'inconnu' }); }
    if (s.j[1]) return dire(w, { a: 'err', m: 'plein' });
    if (s.v !== texte(m.v, 24)) return dire(w, { a: 'err', m: 'version' });
    w.robot = entier(m.s, 7); w.salon = s; s.j[1] = w; s.t = Date.now();
    dire(s.j[0], { a: 'complet', hote: true, s: w.robot }); return dire(w, { a: 'complet', hote: false, s: s.j[0].robot });
  }
  if (m.a === 'quitter') quitter(w);
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
serveur.on('upgrade', (req, socket, tete) => {
  const non = c => { socket.write('HTTP/1.1 ' + c + '\r\nConnection: close\r\n\r\n'); socket.destroy(); };
  socket.on('error', () => socket.destroy());
  if (req.url.split('?')[0] !== '/duel') return non('404 Not Found');
  // Seules les pages servies par ce serveur (ou autorisées) peuvent ouvrir un duel
  const o = req.headers.origin; let h = ''; try { h = o ? new URL(o).host : ''; } catch { }
  if (o && h !== req.headers.host && h !== req.headers['x-forwarded-host'] && !ORIGINES.includes(o)) return non('403 Forbidden');
  const ip = adresse(req), n = PAR_IP.get(ip) || 0; if (n >= MAX_PAR_IP) return non('429 Too Many Requests');
  wss.handleUpgrade(req, socket, tete, w => { w.ip = ip; PAR_IP.set(ip, n + 1); wss.emit('connection', w); });
});
wss.on('connection', w => {
  w.vivant = true; w.rates = 0; w.jetons = 120; w.tj = Date.now(); w.salon = null; w.dernier = Date.now();
  w.on('pong', () => { w.vivant = true; });
  w.on('error', () => { });
  w.on('close', () => { quitter(w); const n = (PAR_IP.get(w.ip) || 1) - 1; if (n > 0) PAR_IP.set(w.ip, n); else PAR_IP.delete(w.ip); });
  w.on('message', (d, binaire) => {
    // Au plus 60 messages par seconde, avec un peu de réserve
    const t = Date.now(); w.jetons = Math.min(120, w.jetons + (t - w.tj) * .06); w.tj = t; w.dernier = t;
    if (--w.jetons < 0) return w.close(1008, 'trop de messages');
    if (binaire) return;
    const s = d.toString();
    if (s[0] === '>') { const l = w.salon; if (!l || !l.j[1]) return; const autre = l.j[0] === w ? l.j[1] : l.j[0]; if (autre.readyState === 1 && autre.bufferedAmount < 65536) autre.send(s); return; }
    let m; try { m = JSON.parse(s); } catch { return; }
    if (m && typeof m === 'object') ordre(w, m);
  });
});
// Repère les téléphones partis sans prévenir et ferme les salons oubliés
const ronde = setInterval(() => {
  const t = Date.now();
  for (const w of wss.clients) { if (!w.vivant || !w.salon && t - w.dernier > SILENCE * 5) { w.terminate(); continue; } w.vivant = false; w.ping(); }
  for (const s of SALONS.values()) if (!s.j[1] && t - s.t > ATTENTE) { const w = s.j[0]; w.salon = null; SALONS.delete(s.code); dire(w, { a: 'err', m: 'expire' }); }
}, +process.env.RONDE || 8000);

serveur.listen(PORT, () => console.log(`Cap Comète : ${FICHIERS.size} fichiers, port ${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { clearInterval(ronde); for (const w of wss.clients) w.close(1001, 'redémarrage'); const fin = () => Promise.resolve(COMPTES?.fermer()).catch(() => { }).finally(() => process.exit(0)); serveur.close(fin); setTimeout(fin, 1500).unref(); setTimeout(() => process.exit(0), 3500).unref(); });
