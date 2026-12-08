/*
 * Weiterleitung zu fantacalcio.it (Vercel Serverless Function).
 * Safari darf fantacalcio.it nicht direkt abfragen (CORS) – diese Funktion holt die Seiten
 * und reicht sie an die App weiter. Erlaubt sind NUR Adressen von fantacalcio.it.
 *
 *   /api/proxy?url=https://www.fantacalcio.it/...   → Seite (Text)
 *   /api/proxy?live=21/8                             → Live-Daten (Binär, Protobuf), 204 wenn kein Live
 */
const ALLOWED = new Set(['www.fantacalcio.it', 'api.fantacalcio.it']);
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'it-IT,it;q=0.9,de;q=0.8' };

function cacheSeconds(path) {
  if (path.startsWith('/live-serie-a') || path.startsWith('/voti-fantacalcio-serie-a')) return 30;
  if (path.startsWith('/quotazioni-fantacalcio')) return 3600;
  if (path.includes('/pagelle')) return 300;
  return 600;
}

async function live(res, spec) {
  const m = /^(\d{1,3})\/(\d{1,2})$/.exec(spec || '');
  if (!m) return res.status(400).send('bad live');
  const resource = `https://api.fantacalcio.it/v1/st/${m[1]}/matches/live/${m[2]}.dat`;
  const r = await fetch('https://www.fantacalcio.it/api/v1/SignedUri', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json', Origin: 'https://www.fantacalcio.it', Referer: 'https://www.fantacalcio.it/live-serie-a' },
    body: JSON.stringify({ resourcesUri: [resource] })
  });
  if (!r.ok) return res.status(204).end();
  const j = await r.json().catch(() => null);
  const entry = j && (j[resource] || Object.values(j)[0]);
  const uri = entry && entry.resources && entry.resources[0] && entry.resources[0].signedUri;
  if (!uri) { res.setHeader('Cache-Control', 's-maxage=30'); return res.status(204).end(); }
  const d = await fetch(uri, { headers: HEADERS });
  if (!d.ok) return res.status(204).end();
  const buf = Buffer.from(await d.arrayBuffer());
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 's-maxage=15');
  return res.status(200).send(buf);
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'GET') return res.status(405).send('GET only');
    if (req.query.live) return await live(res, String(req.query.live));
    let target;
    try { target = new URL(String(req.query.url || '')); } catch (e) { return res.status(400).send('bad url'); }
    if (target.protocol !== 'https:' || !ALLOWED.has(target.hostname)) return res.status(403).send('not allowed');
    const r = await fetch(target.toString(), { headers: HEADERS, redirect: 'follow' });
    const body = await r.text();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', `s-maxage=${cacheSeconds(target.pathname)}, stale-while-revalidate=60`);
    return res.status(r.status).send(body);
  } catch (e) {
    return res.status(502).send('upstream error');
  }
};
