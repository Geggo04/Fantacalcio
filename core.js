/* Fantacalcio – Kernlogik: Excel lesen, Noten holen, Punkte berechnen.
   Läuft im Browser/WebView und (für Tests) in Node. */
(function (root) {
  'use strict';

  // Saison: wird beim Laden automatisch von der Live-Seite übernommen (setSeason); das hier ist nur der Startwert
  let SEASON_ID = 21;              // fantacalcio.it interne Saison-ID
  let SEASON_SLUG = '2026-27';     // für die Noten-URL, z. B. „2026-27“
  function setSeason(slug, id) {
    if (slug && /^\d{4}-\d{2}$/.test(slug)) SEASON_SLUG = slug;
    if (id && isFinite(id)) SEASON_ID = +id;
  }
  const season = () => SEASON_SLUG;
  const BASE = 'https://www.fantacalcio.it';
  const ROLE_ORDER = ['P', 'D', 'C', 'A'];
  const ROLE_NAMES = { P: 'Tor', D: 'Abwehr', C: 'Mittelfeld', A: 'Sturm' };
  const ROLE_COUNT = { P: 1, D: 4, C: 4, A: 2 };

  /* ------------------------------------------------------------------ */
  /* Excel-Datei einlesen                                                */
  /* ------------------------------------------------------------------ */
  const SHEET_PLAYERS = 'SPIELER- und PUNKTEINGABE';
  const SHEET_TEAMS = 'MANNSCHAFTEN + DETAILS';
  const SHEET_SCHEDULE = 'SPIELPLAN + ERGEBNISSE';

  const str = v => (v === null || v === undefined) ? '' : String(v).trim();
  /* Teilnehmernamen ohne Zusätze wie *, ** oder (Au), (M) */
  const teamName = v => str(v).replace(/\*+/g, '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const num = v => (typeof v === 'number') ? v : (v === '' || v === null || v === undefined ? NaN : parseFloat(String(v).replace(',', '.')));

  function findSheet(wb, wanted) {
    const norm = s => s.toUpperCase().replace(/\s+/g, ' ').trim();
    return wb.SheetNames.find(n => norm(n) === norm(wanted)) ||
      wb.SheetNames.find(n => norm(n).startsWith(norm(wanted).split(' ')[0]));
  }

  function parseWorkbook(XLSX, wb, fileName) {
    const rows = name => {
      const sn = findSheet(wb, name);
      if (!sn) throw new Error('Tabellenblatt „' + name + '“ nicht gefunden');
      return XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', blankrows: true });
    };

    /* 1) Spielerliste: Code | Position | Spieler | Mannschaft | Preis */
    const pr = rows(SHEET_PLAYERS);
    const players = {};
    for (const r of pr) {
      const id = num(r[0]);
      const role = str(r[1]).toUpperCase();
      if (!isFinite(id) || !ROLE_ORDER.includes(role)) continue;
      players[id] = { n: str(r[2]), r: role, c: str(r[3]) };
    }

    /* 2) Teilnehmer und ihre Spieler */
    const tr = rows(SHEET_TEAMS);
    let hdr = tr.findIndex(r => str(r[0]) === 'T.Nr.' && str(r[1]).startsWith('Teilnehmer'));
    if (hdr < 0) throw new Error('Teilnehmerliste nicht gefunden');
    const teams = [];
    for (let i = hdr + 1; i < tr.length; i++) {
      const r = tr[i];
      if (!isFinite(num(r[0])) || !str(r[1])) break;
      const roster = [];
      for (let c = 6; c < r.length; c++) {
        const id = num(r[c]);
        if (isFinite(id) && id > 0 && players[id] && !roster.includes(id)) roster.push(id);
      }
      teams.push({ name: teamName(r[1]), roster, captain: null, from: {} });
    }

    /* Detailblöcke: Kapitän (bekommt in jeder Spalte +0,5) und „Tag“ (ab welchem Spieltag) */
    for (let i = 0; i < tr.length; i++) {
      const team = str(tr[i][0]) ? teams.find(t => t.name === teamName(tr[i][0])) : null;
      if (!team) continue;
      let j = i + 1;
      while (j < tr.length && j < i + 5 && str(tr[j][0]) !== 'Code') j++;
      if (j >= tr.length || str(tr[j][0]) !== 'Code') continue;
      let best = null, bestCnt = 0;
      for (let k = j + 1; k < tr.length && k < j + 45; k++) {
        const r = tr[k];
        if (str(r[0]) === '◄╝' || (str(r[0]) && !isFinite(num(r[0])) && str(r[0]).startsWith('GESAMT'))) break;
        const id = num(r[0]);
        if (!isFinite(id) || !team.roster.includes(id)) continue;
        const day = num(r[4]);
        if (isFinite(day) && day > 1) team.from[id] = day;
        let cnt = 0;
        for (let c = 6; c < 44; c++) if (num(r[c]) === 0.5) cnt++;
        if (cnt > bestCnt) { bestCnt = cnt; best = id; }
      }
      if (best && bestCnt >= 1 && players[best].r !== 'P') team.captain = best;
    }

    /* 3) Spielplan + Ergebnisse */
    const sr = rows(SHEET_SCHEDULE);
    const schedule = {};
    let md = null;
    for (const r of sr) {
      const m = str(r[0]).match(/^(\d+)\.\s*SPIELTAG/i);
      if (m) { md = parseInt(m[1], 10); schedule[md] = []; continue; }
      if (!md) continue;
      const h = teamName(r[1]), a = teamName(r[9]);
      if (!h || !a || !teams.some(t => t.name === h) || !teams.some(t => t.name === a)) continue;
      if (schedule[md].some(g => g.h === h || g.a === h)) continue;
      const hp = num(r[2]), ap = num(r[12]);
      const done = isFinite(hp) && isFinite(ap) && hp > 20 && ap > 20;
      schedule[md].push({ h, a, hp: done ? hp : null, ap: done ? ap : null,
        hg: done ? num(r[3]) : null, ag: done ? num(r[13]) : null, done });
    }
    for (const k of Object.keys(schedule)) if (!schedule[k].length) delete schedule[k];

    /* 4) GESAMTPUNKTE pro TEILNEHMER und SPIELTAG (Pizzawette) */
    const pizza = {};
    const pg = tr.findIndex(r => /GESAMTPUNKTE\s+pro\s+TEILNEHMER/i.test(str(r[0])));
    if (pg >= 0) {
      let hr = pg + 1;
      while (hr < pg + 4 && !tr[hr].some(v => str(v).toUpperCase() === 'SUMME')) hr++;
      const c1 = tr[hr].findIndex(v => str(v) === '1.');
      const sc = c1 - 1;               // „SUMME“ ist eine verbundene Zelle – der Wert steht direkt vor Spieltag 1
      if (sc >= 0 && c1 >= 0) {
        for (let i = hr + 1; i < hr + 40 && i < tr.length; i++) {
          const r = tr[i];
          const name = teamName(r[sc - 1]) || teamName(r[1]);
          const t = teams.find(x => x.name === name);
          if (!t) { if (str(r[0]) === '◄╝') break; continue; }
          const days = [];
          for (let d = 0; d < 38; d++) { const v = num(r[c1 + d]); days.push(isFinite(v) ? v : 0); }
          pizza[name] = { sum: num(r[sc]), days };
        }
      }
    }

    if (!teams.length || !Object.keys(schedule).length) throw new Error('Datei enthält keine Teams oder keinen Spielplan');
    return { fileName: fileName || '', importedAt: new Date().toISOString(), players, teams, schedule, pizza };
  }

  /* ------------------------------------------------------------------ */
  /* Regeln                                                              */
  /* ------------------------------------------------------------------ */
  function pointsToGoals(p) {
    if (p == null || !isFinite(p) || p < 68) return 0;
    if (p < 74) return 1;
    if (p < 79) return 2;
    if (p < 83) return 3;
    return 4 + Math.floor((p - 83) / 4);
  }

  /* Live-Events von fantacalcio.it (Event-IDs) */
  const EV = { YELLOW: 1, RED: 2, GOAL: 3, CONCEDED: 4, PEN_SAVED: 7, PEN_MISSED: 8, PEN_SCORED: 9, OWN_GOAL: 10,
    ASSIST_SOFT: 21, ASSIST: 22, ASSIST_GOLD: 23 };

  function liveFantavoto(vote, events, role) {
    const cnt = id => events.filter(e => e === id).length;
    const conceded = cnt(EV.CONCEDED);
    let fv = vote
      + 3 * cnt(EV.GOAL) + 3 * cnt(EV.PEN_SCORED) - 3 * cnt(EV.PEN_MISSED) + 3 * cnt(EV.PEN_SAVED)
      - 2 * cnt(EV.OWN_GOAL) + 1 * (cnt(EV.ASSIST) + cnt(EV.ASSIST_SOFT) + cnt(EV.ASSIST_GOLD))
      - 0.5 * cnt(EV.YELLOW) - 1 * cnt(EV.RED) - 1 * conceded;
    if (role === 'P' && conceded === 0) fv += 1;   // weiße Weste
    return fv;
  }

  /* Note eines Spielers für einen Spieltag ermitteln.
     grades: { official: {id: {...}}, live: {id: {...}} } */
  function playerGrade(id, role, grades) {
    const o = grades && grades.official && grades.official[id];
    if (o) {
      if (o.sv) return { pts: o.red ? 3 : 0, state: 'final', sv: true, vote: null, info: o };
      let pts = o.fv;
      if (role === 'P' && o.gs === 0) pts += 1;    // weiße Weste: +1 (eure Regel)
      return { pts, state: 'final', sv: false, vote: o.v, info: o };
    }
    const l = grades && grades.live && grades.live[id];
    if (l && l.vote > 0 && l.vote <= 10) {
      return { pts: liveFantavoto(l.vote, l.events, role), state: 'live', sv: false, vote: l.vote, info: l };
    }
    if (l) return { pts: 0, state: 'pending', sv: false, vote: null, info: l };
    return { pts: 0, state: 'none', sv: false, vote: null, info: null };
  }

  /* Aufstellung + Punkte einer Mannschaft berechnen */
  function computeTeam(data, teamName, grades, isHome, matchday) {
    const team = data.teams.find(t => t.name === teamName);
    if (!team) return null;
    const list = team.roster.map(id => {
      const p = data.players[id];
      const g = playerGrade(id, p.r, grades);
      let pts = g.pts;
      const isCaptain = team.captain === id;
      const counts = !(matchday && team.from[id] && matchday < team.from[id]);
      if (!counts) pts = 0;
      // Kapitän: +0,5 – wie in der Excel-Auswertung immer, zählt aber nur, wenn er unter den besten 11 landet
      if (isCaptain && counts) pts += 0.5;
      return { id, name: p.n, role: p.r, club: p.c, pts, grade: g, captain: isCaptain, counts, inTop: false };
    });
    const groups = {};
    let total = 0;
    for (const role of ROLE_ORDER) {
      const g = list.filter(x => x.role === role).sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name));
      g.slice(0, ROLE_COUNT[role]).forEach(x => { x.inTop = true; });
      const sum = g.filter(x => x.inTop).reduce((s, x) => s + x.pts, 0);
      groups[role] = { players: g, sum };
      total += sum;
    }
    const home = isHome ? 0.5 : 0;
    const anyGrade = list.some(x => x.grade.state === 'final' || x.grade.state === 'live');
    return { name: teamName, groups, players: list, base: total, home, total: total + home, anyGrade,
      liveCount: list.filter(x => x.grade.state === 'live').length,
      finalCount: list.filter(x => x.grade.state === 'final').length };
  }

  /* ------------------------------------------------------------------ */
  /* Spielplan / Tabelle                                                 */
  /* ------------------------------------------------------------------ */
  function lastDoneMatchday(data) {
    let last = 0;
    for (const k of Object.keys(data.schedule)) {
      const md = +k;
      if (data.schedule[k].length && data.schedule[k].every(g => g.done)) last = Math.max(last, md);
    }
    return last;
  }

  function findMatch(data, md, teamName) {
    const games = data.schedule[md] || [];
    const g = games.find(x => x.h === teamName || x.a === teamName);
    if (!g) return null;
    return { ...g, home: g.h === teamName, me: teamName, opp: g.h === teamName ? g.a : g.h };
  }

  /* results: {md: [{h,a,hp,ap,hg,ag}]} – zusätzlich berechnete Spieltage */
  function standings(data, extraResults) {
    const tab = {};
    data.teams.forEach(t => { tab[t.name] = { name: t.name, sp: 0, g: 0, u: 0, v: 0, tf: 0, tg: 0, pkt: 0, punkte: 0 }; });
    const add = (h, a, hg, ag, hp, ap) => {
      const H = tab[h], A = tab[a];
      if (!H || !A) return;
      H.sp++; A.sp++; H.tf += hg; H.tg += ag; A.tf += ag; A.tg += hg;
      H.punkte += hp || 0; A.punkte += ap || 0;
      if (hg > ag) { H.g++; A.v++; H.pkt += 3; } else if (hg < ag) { A.g++; H.v++; A.pkt += 3; } else { H.u++; A.u++; H.pkt++; A.pkt++; }
    };
    const used = new Set();
    for (const k of Object.keys(data.schedule)) {
      for (const g of data.schedule[k]) if (g.done) { add(g.h, g.a, g.hg, g.ag, g.hp, g.ap); used.add(+k); }
    }
    if (extraResults) {
      for (const k of Object.keys(extraResults)) {
        if (used.has(+k)) continue;
        for (const g of extraResults[k]) add(g.h, g.a, g.hg, g.ag, g.hp, g.ap);
      }
    }
    return Object.values(tab).sort((x, y) => y.pkt - x.pkt || (y.tf - y.tg) - (x.tf - x.tg) || y.tf - x.tf || y.punkte - x.punkte || x.name.localeCompare(y.name));
  }

  /* ------------------------------------------------------------------ */
  /* fantacalcio.it auslesen                                             */
  /* ------------------------------------------------------------------ */
  const dec = v => { const x = parseFloat(String(v).replace(',', '.')); return isFinite(x) ? x : null; };

  /* Notenseite: liefert {grades:{id:{v,fv,gs,sv,red,yellow,...}}, teams: n} */
  function parseGradesHtml(html, DOMParserImpl) {
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const grades = {};
    const tables = doc.querySelectorAll('li.team-table');
    let teamsWithGrades = 0;
    tables.forEach(li => {
      let any = false;
      li.querySelectorAll('table.grades-table tbody tr').forEach(tr => {
        const a = tr.querySelector('a.player-link');
        if (!a) return;
        const id = parseInt(a.getAttribute('href').split('/').pop(), 10);
        const pill = tr.querySelector('.pill');               // 1. Pill = Redazione Fantacalcio
        if (!pill || !isFinite(id)) return;
        const gEl = pill.querySelector('.player-grade');
        const fvEl = pill.querySelector('.player-fanta-grade');
        const rawV = gEl ? gEl.getAttribute('data-value') : '';
        const rawFv = fvEl ? fvEl.getAttribute('data-value') : '';
        const cls = gEl ? gEl.className : '';
        const b = {};
        tr.querySelectorAll('.player-bonus').forEach(x => { b[x.getAttribute('title')] = dec(x.getAttribute('data-value')) || 0; });
        const v = dec(rawV), fv = dec(rawFv);
        const sv = v === null || v > 10;                      // „55“ = senza voto
        grades[id] = {
          v: sv ? null : v, fv: sv ? 0 : fv, sv,
          yellow: /yellow/.test(cls), red: /red/.test(cls),
          gs: b['Gol subiti'] || 0, goals: (b['Gol segnati'] || 0) + (b['Rigori segnati'] || 0),
          assists: b['Assist'] || 0, ps: b['Rigori parati'] || 0, pm: b['Rigori sbagliati'] || 0, og: b['Autoreti'] || 0,
          sub: tr.querySelector('img[title="Subentrato"]') ? 'in' : (tr.querySelector('img[title="Sostituito"]') ? 'out' : '')
        };
        any = true;
      });
      if (any) teamsWithGrades++;
    });
    // Partien des Spieltags (für die Pagelle): /serie-a/calendario/<md>/<saison>/<heim-gast>/<id>
    const matches = [];
    const re = /\/serie-a\/calendario\/(\d+)\/[^/"']+\/([a-z0-9-]+)\/(\d+)/g;
    let m;
    while ((m = re.exec(html))) if (!matches.some(x => x.id === +m[3])) matches.push({ md: +m[1], slug: m[2], id: +m[3] });
    return { grades, teams: teamsWithGrades, matches };
  }

  /* Live-Seite: aktueller Spieltag + Paarungen mit Anstoßzeit */
  function parseLiveHtml(html, DOMParserImpl) {
    const mw = (html.match(/matchweek:\s*(\d+)/) || [])[1];
    const sid = (html.match(/seasonId:\s*(\d+)/) || [])[1];
    const st = (html.match(/statuses:\s*(\[\[[^;]*?\]\])/) || [])[1];
    let statuses = [];
    try { statuses = JSON.parse(st); } catch (e) { /* ignore */ }
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const fixtures = [];
    doc.querySelectorAll('#header-live .match, li.match[data-id]').forEach((li, i) => {
      const names = [...li.querySelectorAll('meta[itemprop="name"]')].map(m => m.getAttribute('content'));
      if (names.length < 2) return;
      const pill = li.querySelector('[data-match-status]');
      const s = statuses[fixtures.length] || [];
      fixtures.push({
        id: li.getAttribute('data-id'), home: names[0], away: names[1],
        status: pill ? +pill.getAttribute('data-match-status') : (s[0] || 0),
        date: s[1] || null,
        day: (li.querySelector('.day') || {}).textContent || '', hours: (li.querySelector('.hours') || {}).textContent || ''
      });
    });
    const sl = (html.match(/\/serie-a\/calendario\/\d+\/(\d{4}-\d{2})\//) || [])[1] || null;
    return { matchweek: mw ? +mw : null, seasonId: sid ? +sid : SEASON_ID, seasonSlug: sl, fixtures };
  }

  /* Minimaler Protobuf-Decoder für LiveMessage (Schema von fantacalcio.it) */
  function decodeLive(bytes) {
    let pos = 0;
    const varint = (buf) => { let r = 0, s = 1, b; do { b = buf.b[buf.p++]; r += (b & 0x7f) * s; s *= 128; } while (b & 0x80); return r; };
    function msg(b, start, end, schema) {
      const buf = { b, p: start };
      const out = {};
      while (buf.p < end) {
        const key = varint(buf);
        const f = Math.floor(key / 8), wt = key & 7;
        const def = schema[f];
        let val;
        if (wt === 0) val = varint(buf);
        else if (wt === 1) { const dv = new DataView(b.buffer, b.byteOffset + buf.p, 8); val = dv.getFloat64(0, true); buf.p += 8; }
        else if (wt === 5) { buf.p += 4; continue; }
        else if (wt === 2) {
          const len = varint(buf);
          const s = buf.p; buf.p += len;
          if (!def) continue;
          if (def[1] === 'string') val = new TextDecoder().decode(b.subarray(s, s + len));
          else if (def[1] === 'packed') {
            const sub = { b, p: s }; const arr = [];
            while (sub.p < s + len) { let v = varint(sub); if (v > 0x7fffffff) v -= 0x100000000; arr.push(v); }
            out[def[0]] = (out[def[0]] || []).concat(arr); continue;
          } else if (typeof def[1] === 'object') val = msg(b, s, s + len, def[1]);
          else continue;
        } else break;
        if (!def) continue;
        if (def[2]) { (out[def[0]] = out[def[0]] || []).push(def[1] === 'packed' ? (val > 0x7fffffff ? val - 0x100000000 : val) : val); }
        else out[def[0]] = val;
      }
      return out;
    }
    const PLAYER = { 1: ['id', 'u'], 2: ['name', 'string'], 3: ['position', 'string'], 4: ['vote', 'double'],
      5: ['events', 'packed', true], 6: ['eventsMinutes', 'packed', true], 7: ['stampId', 'u'], 8: ['index', 'u'], 9: ['substitutionId', 'u'] };
    const MATCH = { 1: ['matchId', 'u'], 2: ['stampMatch', 'u'], 3: ['teamIdHome', 'u'], 4: ['teamIdAway', 'u'], 5: ['goalHome', 'u'],
      6: ['goalAway', 'u'], 7: ['fhDate', 'u'], 8: ['shDate', 'u'], 9: ['matchDate', 'u'], 10: ['status', 'u'], 11: ['trendHome', 'string'],
      12: ['trendAway', 'string'], 13: ['teamHome', 'string'], 14: ['teamAway', 'string'], 15: ['playersHome', PLAYER, true], 16: ['playersAway', PLAYER, true] };
    const ROOT = { 1: ['protoData', MATCH, true] };
    return msg(bytes, pos, bytes.length, ROOT).protoData || [];
  }

  function liveToGrades(matches) {
    const live = {};
    for (const m of matches) {
      for (const p of [...(m.playersHome || []), ...(m.playersAway || [])]) {
        live[p.id] = { vote: p.vote || 0, events: p.events || [], status: m.status || 0,
          match: (m.teamHome || '') + ' ' + (m.goalHome || 0) + ':' + (m.goalAway || 0) + ' ' + (m.teamAway || '') };
      }
    }
    return live;
  }

  /* HTTP: in der App über die native Brücke (kein CORS), sonst fetch */
  let _cbId = 0;
  const _cbs = {};
  root.__fcNativeCb = function (id, status, body) {
    const cb = _cbs[id]; delete _cbs[id];
    if (cb) cb(status, body);
  };
  function http(method, url, body, binary) {
    if (root.AndroidHttp && root.AndroidHttp.request) {
      return new Promise((resolve, reject) => {
        const id = ++_cbId;
        _cbs[id] = (status, text) => {
          if (status <= 0) return reject(new Error(text || 'Netzwerkfehler'));
          if (binary) {
            const bin = atob(text || ''); const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            resolve({ status, body: arr });
          } else resolve({ status, body: text });
        };
        root.AndroidHttp.request(String(id), method, url, body || '', !!binary);
      });
    }
    if (root.__fcMockHttp) return root.__fcMockHttp(method, url, body, binary);
    if (root.FC_PROXY) {   // PWA: über die eigene Weiterleitung (Vercel)
      return fetch(root.FC_PROXY + '?url=' + encodeURIComponent(url))
        .then(async r => ({ status: r.status, body: binary ? new Uint8Array(await r.arrayBuffer()) : await r.text() }));
    }
    return fetch(url, { method, body: body || undefined, headers: body ? { 'Content-Type': 'application/json' } : {} })
      .then(async r => ({ status: r.status, body: binary ? new Uint8Array(await r.arrayBuffer()) : await r.text() }));
  }

  async function fetchLiveInfo() {
    const r = await http('GET', BASE + '/live-serie-a');
    if (r.status !== 200) throw new Error('Live-Seite: HTTP ' + r.status);
    return parseLiveHtml(r.body);
  }

  async function fetchOfficial(matchday) {
    const r = await http('GET', BASE + '/voti-fantacalcio-serie-a/' + SEASON_SLUG + '/' + matchday);
    if (r.status !== 200) throw new Error('Notenseite: HTTP ' + r.status);
    return parseGradesHtml(r.body);
  }

  async function fetchLive(seasonId, matchweek) {
    if (root.FC_PROXY && !root.__fcMockHttp && !(root.AndroidHttp && root.AndroidHttp.request)) {
      const r = await fetch(root.FC_PROXY + '?live=' + seasonId + '/' + matchweek);
      if (r.status !== 200) return null;
      return decodeLive(new Uint8Array(await r.arrayBuffer()));
    }
    const res = 'https://api.fantacalcio.it/v1/st/' + seasonId + '/matches/live/' + matchweek + '.dat';
    const r = await http('POST', BASE + '/api/v1/SignedUri', JSON.stringify({ resourcesUri: [res] }));
    if (r.status !== 200) return null;
    let j; try { j = JSON.parse(r.body); } catch (e) { return null; }
    const entry = j[res] || Object.values(j)[0];
    const uri = entry && entry.resources && entry.resources[0] && entry.resources[0].signedUri;
    if (!uri) return null;                                    // kein Live aktiv
    const d = await http('GET', uri, null, true);
    if (d.status !== 200) return null;
    return decodeLive(d.body);
  }


  /* ------------------------------------------------------------------ */
  /* Ausfälle, Spielerprofil, Pagelle                                    */
  /* ------------------------------------------------------------------ */
  const normName = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9. ]+/g, ' ').replace(/\s+/g, ' ').trim();

  /* Seite „Indisponibili Serie A“: Infortunati / Squalificati / Diffidati je Verein */
  function parseUnavailableHtml(html, DOMParserImpl) {
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const out = [];
    doc.querySelectorAll('.team-card').forEach(card => {
      const club = ((card.querySelector('.team-name') || {}).textContent || '').trim();
      if (!club) return;
      let type = null;
      card.querySelectorAll('header, ul.unstyled').forEach(el => {
        if (el.tagName === 'HEADER') {
          if (el.classList.contains('team-info')) return;
          const t = el.textContent.toLowerCase();
          type = /infortunat/.test(t) ? 'inj' : /squalificat/.test(t) ? 'sq' : /diffidat/.test(t) ? 'diff' : null;
        } else if (type) {
          el.querySelectorAll('li').forEach(li => {
            const name = ((li.querySelector('.item-name') || {}).textContent || '').trim();
            const desc = ((li.querySelector('.item-description') || {}).textContent || '').replace(/\s+/g, ' ').trim();
            if (name) out.push({ club, type, name, desc });
          });
        }
      });
    });
    return out;
  }

  /* Ausfälle den Spielern aus der Excel-Datei zuordnen (Name + Verein) */
  function matchUnavailable(data, list) {
    const byId = {};
    const byClub = {};
    for (const id of Object.keys(data.players)) {
      const p = data.players[id];
      const c = normName(p.c);
      (byClub[c] = byClub[c] || []).push({ id: +id, n: normName(p.n) });
    }
    const entries = list.map(e => {
      const cands = byClub[normName(e.club)] || [];
      const n = normName(e.name);
      let hit = cands.filter(x => x.n === n);
      if (hit.length !== 1) {
        const sur = n.split(' ')[0];
        const h2 = cands.filter(x => x.n.split(' ')[0] === sur);
        if (h2.length === 1) hit = h2;
      }
      const id = hit.length === 1 ? hit[0].id : null;
      if (id) (byId[id] = byId[id] || []).push({ type: e.type, desc: e.desc });
      return { ...e, id };
    });
    return { byId, entries };
  }

  async function fetchUnavailable() {
    const r = await http('GET', BASE + '/indisponibili-serie-a');
    if (r.status !== 200) throw new Error('Indisponibili: HTTP ' + r.status);
    return parseUnavailableHtml(r.body);
  }

  /* Spielerprofil: Saisonstatistik, Schnitte, Quotazione, FVM */
  function parsePlayerHtml(html, DOMParserImpl) {
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const badge = title => { const li = doc.querySelector('li[title="' + title + '"] .badge'); return li ? li.textContent.trim() : null; };
    const stats = {};
    doc.querySelectorAll('#player-summary-stats tr').forEach(tr => {
      const th = tr.querySelector('th'), td = tr.querySelector('td.value') || tr.querySelector('td');
      if (th && td) stats[th.textContent.trim()] = td.textContent.replace(/\s+/g, ' ').trim();
    });
    const season = ((doc.querySelector('#player-summary-stats .section-name') || {}).textContent || '').replace('Statistiche', '').trim();
    // Riepilogo stagione: Titolare / Entrato / Squalificato / Infortunato / Inutilizzato
    const usage = {};
    doc.querySelectorAll('#meta-dataset-status-percent li').forEach(li => {
      const name = ((li.querySelector('[itemprop~="name"]') || {}).textContent || '').trim();
      const val = ((li.querySelector('[itemprop="value"]') || {}).textContent || '').trim();
      const n = parseInt(val, 10);
      if (name && isFinite(n)) usage[name.toLowerCase()] = n;
    });
    return {
      fullName: ((doc.querySelector('h1.player-name') || {}).textContent || '').trim(),
      mv: badge('Media Voto'), fm: badge('Fantamedia'),
      quot: badge('Quotazione classic'), fvm: badge('FantaValore di Mercato (Classic)'),
      stats, season, usage
    };
  }

  async function fetchPlayer(id) {
    const r = await http('GET', BASE + '/serie-a/squadre/x/x/' + id);
    if (r.status !== 200) throw new Error('Spielerseite: HTTP ' + r.status);
    return parsePlayerHtml(r.body);
  }

  /* Quotazioni-Seite: {id: {qi, qa, fvm}} für alle Spieler der Serie A */
  function parseQuotazioniHtml(html, DOMParserImpl) {
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const out = {};
    doc.querySelectorAll('tr.player-row').forEach(tr => {
      const a = tr.querySelector('a.player-link');
      if (!a) return;
      const id = parseInt(a.getAttribute('href').split('/').pop(), 10);
      const v = k => { const td = tr.querySelector('[data-col-key="' + k + '"]'); return td ? parseInt(td.textContent, 10) : null; };
      if (isFinite(id)) out[id] = { qi: v('c_qi'), qa: v('c_qa'), fvm: v('c_fvm') };
    });
    return out;
  }

  async function fetchQuotazioni() {
    const r = await http('GET', BASE + '/quotazioni-fantacalcio');
    if (r.status !== 200) throw new Error('Quotazioni: HTTP ' + r.status);
    return parseQuotazioniHtml(r.body);
  }

  /* Probabili formazioni: {id: Prozent} – Einsatzwahrscheinlichkeit für den nächsten Spieltag */
  function parseProbabiliHtml(html, DOMParserImpl) {
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const out = {};
    doc.querySelectorAll('li.player-item').forEach(li => {
      const a = li.querySelector('a.player-link');
      const bar = li.querySelector('[aria-valuenow]');
      const txt = (li.querySelector('.progress-value') || {}).textContent || '';
      if (!a) return;
      const id = parseInt(a.getAttribute('href').split('/').pop(), 10);
      let v = bar ? parseInt(bar.getAttribute('aria-valuenow'), 10) : parseInt(txt, 10);
      if (isFinite(id) && isFinite(v)) out[id] = v;
    });
    return out;
  }

  async function fetchProbabili() {
    const r = await http('GET', BASE + '/probabili-formazioni-serie-a');
    if (r.status !== 200) throw new Error('Probabili: HTTP ' + r.status);
    return parseProbabiliHtml(r.body);
  }

  /* Partie eines Vereins in der Liste von parseGradesHtml finden */
  function matchForClub(matches, club) {
    const c = normName(club).replace(/[^a-z0-9]+/g, '-');
    return (matches || []).find(m => m.slug === c || m.slug.startsWith(c + '-') || m.slug.endsWith('-' + c)) || null;
  }

  /* Pagelle einer Partie: {id: {adj, text, grade}} */
  function parsePagelleHtml(html, DOMParserImpl) {
    const doc = new (DOMParserImpl || DOMParser)().parseFromString(html, 'text/html');
    const out = {};
    doc.querySelectorAll('article.report[data-id]').forEach(a => {
      const id = parseInt(a.getAttribute('data-id'), 10);
      const adj = ((a.querySelector('.adjective') || {}).textContent || '').trim();
      const ps = [...a.querySelectorAll('p')].map(p => p.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
      const grade = ((a.querySelector('.badge.grade') || {}).textContent || '').trim();
      if (isFinite(id) && (adj || ps.length)) out[id] = { adj, text: ps.join(' '), grade };
    });
    return out;
  }

  async function fetchPagelle(matchday, matchId, home, away) {
    // Die Adresse braucht die Form „heim-gast“ (der genaue Name ist egal, nur der Bindestrich zählt)
    const slug = v => normName(v).replace(/[^a-z0-9]+/g, '') || 'x';
    const path = away === undefined ? home : slug(home) + '-' + slug(away);
    const r = await http('GET', BASE + '/serie-a/calendario/' + matchday + '/' + SEASON_SLUG + '/' + path + '/' + matchId + '/pagelle');
    if (r.status !== 200) throw new Error('Pagelle: HTTP ' + r.status);
    return parsePagelleHtml(r.body);
  }

  /* Pizzawette: SUMME aus der Excel-Datei + selbst berechnete Spieltage (ohne Heimvorteil) */
  function pizzaTable(data, extraResults) {
    if (!data.pizza || !Object.keys(data.pizza).length) return null;
    const last = lastDoneMatchday(data);
    const rows = data.teams.map(t => {
      const p = data.pizza[t.name] || { sum: 0, days: [] };
      const days = p.days.slice(0, 38);
      let sum = p.sum || 0;
      const calc = [];
      for (const k of Object.keys(extraResults || {})) {
        const md = +k;
        if (md <= last) continue;
        const g = extraResults[k].find(x => x.h === t.name || x.a === t.name);
        if (!g) continue;
        const base = g.h === t.name ? g.hp - 0.5 : g.ap;
        sum += base - (days[md - 1] || 0);
        days[md - 1] = base; calc.push(md);
      }
      return { name: t.name, sum, days, calc };
    });
    rows.sort((a, b) => b.sum - a.sum || a.name.localeCompare(b.name));
    return rows;
  }

  root.FC = { setSeason, season, BASE, ROLE_ORDER, ROLE_NAMES, ROLE_COUNT, parseWorkbook, pointsToGoals, liveFantavoto,
    playerGrade, computeTeam, lastDoneMatchday, findMatch, standings, parseGradesHtml, parseLiveHtml, decodeLive, liveToGrades,
    http, fetchLiveInfo, fetchOfficial, fetchLive, normName, parseUnavailableHtml, matchUnavailable, fetchUnavailable,
    parsePlayerHtml, fetchPlayer, parsePagelleHtml, fetchPagelle, matchForClub, parseQuotazioniHtml, fetchQuotazioni, parseProbabiliHtml, fetchProbabili, pizzaTable };
})(typeof window !== 'undefined' ? window : globalThis);
