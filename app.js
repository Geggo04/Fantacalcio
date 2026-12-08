/* Fantacalcio – Oberfläche */
(function () {
  'use strict';

  /* ---------------- Speicher ---------------- */
  const store = {
    get(k, def) { try { const v = localStorage.getItem('fc.' + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem('fc.' + k, JSON.stringify(v)); } catch (e) { /* voll/gesperrt */ } },
    del(k) { try { localStorage.removeItem('fc.' + k); } catch (e) { /* egal */ } }
  };

  /* Mitgelieferte Daten nehmen, wenn sie neuer sind als eine früher importierte Datei */
  function pickData(stored, def) {
    if (!stored) return def;
    if (!def) return stored;
    return FC.lastDoneMatchday(def) > FC.lastDoneMatchday(stored) ? def : stored;
  }

  const S = {
    data: pickData(store.get('data', null), window.DEFAULT_DATA),
    me: store.get('me', null),
    info: null,          // Live-Seite: matchweek, fixtures
    md: null,            // angezeigter Spieltag
    grades: { official: {}, live: {} },
    officialTeams: 0,
    extra: {},           // berechnete Spieltage {md: [results]}
    loading: false,
    error: null,
    updated: null,
    tableLive: false,
    unavList: null,      // Ausfälle von fantacalcio.it (roh)
    unav: { byId: {}, entries: [] },
    profiles: {},        // Spielerprofile (Saisonstatistik) – pro Sitzung zwischengespeichert
    pagelle: {},         // {matchId: {t, data}}
    sheet: null,         // geöffnete Infokarte (Spieler-ID)
    vmd: null,           // Spieltag der gerade angezeigten Gegenüberstellung
    mdGrades: {}         // Noten früherer Spieltage {md: {g, loading, error}}
  };
  if (S.me && !S.data.teams.some(t => t.name === S.me)) S.me = null;
  S.unavList = store.get('unav', null);
  S.prob = store.get('prob', null);
  if (S.unavList) S.unav = FC.matchUnavailable(S.data, S.unavList);

  /* Zwischenspeicher für berechnete Spieltage – je Saison getrennt */
  const resKey = md => 'res.' + FC.season() + '.' + md;

  /* ---------------- Hilfen ---------------- */
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => (n == null || !isFinite(n)) ? '–' : (Math.round(n * 10) / 10).toLocaleString('de-DE', { minimumFractionDigits: n % 1 ? 1 : 0, maximumFractionDigits: 1 });
  const fmtPts = n => (n == null || !isFinite(n)) ? '–' : (Math.round(n * 2) / 2).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const maxMd = () => Math.max(...Object.keys(S.data.schedule).map(Number));
  let toastTimer;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms || 2600);
  }

  /* angezeigter Spieltag (Gegenüberstellung) und seine Noten */
  const curMd = () => S.vmd || S.md;
  const isCur = () => !S.vmd || S.vmd === S.md;
  const gradesFor = md => md === S.md ? S.grades : ((S.mdGrades[md] && S.mdGrades[md].g) || { official: {}, live: {} });
  async function ensureMdGrades(md) {
    if (S.mdGrades[md]) return;
    S.mdGrades[md] = { loading: true };
    try { const off = await FC.fetchOfficial(md); S.mdGrades[md] = { g: { official: off.grades, live: {} }, teams: off.teams, matches: off.matches }; }
    catch (e) { S.mdGrades[md] = { error: true }; }
    render();
  }

  /* Paarung (Serie A) zu einem Verein */
  function fixtureFor(club) {
    if (!isCur()) return null;
    if (!S.info || !club) return null;
    const c = club.toLowerCase();
    return S.info.fixtures.find(f => f.home.toLowerCase() === c || f.away.toLowerCase() === c) || null;
  }
  const short = n => (n || '').slice(0, 3).toUpperCase();
  function fixtureText(club) {
    const f = fixtureFor(club);
    if (!f) return esc(club);
    const home = f.home.toLowerCase() === club.toLowerCase();
    const opp = home ? f.away : f.home;
    let when = '';
    const lm = S.liveMatches && S.liveMatches.find(m => (m.teamHome || '').toLowerCase().startsWith(f.home.toLowerCase().slice(0, 3)) && (m.teamAway || '').toLowerCase().startsWith(f.away.toLowerCase().slice(0, 3)));
    if (f.status >= 1 && f.status <= 3) when = '<span class="live-dot"></span>' + (lm ? (lm.goalHome || 0) + ':' + (lm.goalAway || 0) : 'live');
    else if (f.status === 4) when = lm ? (lm.goalHome || 0) + ':' + (lm.goalAway || 0) : 'Ende';
    else if (f.status === 6) when = 'verschoben';
    else if (f.date) {
      const d = new Date(f.date);
      when = d.toLocaleDateString('de-AT', { weekday: 'short' }).replace('.', '') + ' ' + d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
    }
    return '<span class="vs">' + esc(short(club)) + ' ' + (home ? 'vs' : '@') + ' ' + esc(short(opp)) + '</span>' + (when ? ' · ' + when : '');
  }

  /* Status des Spieltags */
  function mdState() {
    const fx = (S.info && S.info.matchweek === S.md) ? S.info.fixtures : [];
    const anyLive = fx.some(f => f.status >= 1 && f.status <= 3) || Object.values(S.grades.live).some(l => l.status >= 1 && l.status <= 3);
    const allDone = (fx.length && fx.every(f => f.status >= 4)) || S.officialTeams >= 20;
    const anyGrades = Object.keys(S.grades.official).length > 0 || Object.keys(S.grades.live).length > 0;
    if (anyLive) return { key: 'live', label: 'Spieltag ' + S.md + ' · LIVE' };
    if (allDone && anyGrades) return { key: 'done', label: 'Spieltag ' + S.md + ' · beendet' };
    if (anyGrades) return { key: 'running', label: 'Spieltag ' + S.md + ' · läuft' };
    return { key: 'next', label: 'Nächster Spieltag (' + S.md + ')' };
  }

  function computeGame(md, g, grades) {
    const H = FC.computeTeam(S.data, g.h, grades, true, md);
    const A = FC.computeTeam(S.data, g.a, grades, false, md);
    return { h: g.h, a: g.a, hp: H.total, ap: A.total, hg: FC.pointsToGoals(H.total), ag: FC.pointsToGoals(A.total), H, A };
  }

  /* ---------------- Daten laden ---------------- */
  async function ensureResult(md) {
    const cached = store.get(resKey(md), null);
    if (cached) { S.extra[md] = cached; return; }
    try {
      const off = await FC.fetchOfficial(md);
      if (off.teams < 20) return;
      const res = (S.data.schedule[md] || []).map(g => {
        const r = computeGame(md, g, { official: off.grades, live: {} });
        return { h: r.h, a: r.a, hp: r.hp, ap: r.ap, hg: r.hg, ag: r.ag };
      });
      S.extra[md] = res; store.set(resKey(md), res);
    } catch (e) { /* später erneut */ }
  }

  let refreshing = null;
  function refresh(silent) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      S.loading = true; S.error = null;
      if (!silent) render();
      const last = FC.lastDoneMatchday(S.data);
      try {
        S.info = await FC.fetchLiveInfo();
        FC.setSeason(S.info.seasonSlug, S.info.seasonId);   // Saison automatisch (z. B. ab Sommer 2027-28)
      } catch (e) {
        S.error = 'fantacalcio.it nicht erreichbar – bitte Internetverbindung prüfen.';
      }
      if (!S.error) {
        try { S.unavList = await FC.fetchUnavailable(); store.set('unav', S.unavList); }
        catch (e) { S.unavList = S.unavList || store.get('unav', null); }
      }
      if (S.unavList) S.unav = FC.matchUnavailable(S.data, S.unavList);
      if (!S.error && (!S.prob || Date.now() - S.prob.t > 20 * 60000)) {
        try { S.prob = { t: Date.now(), p: await FC.fetchProbabili() }; store.set('prob', S.prob); }
        catch (e) { S.prob = S.prob || store.get('prob', null); }
      }
      let md = (S.info && S.info.matchweek && S.data.schedule[S.info.matchweek]) ? S.info.matchweek : Math.min(last + 1, maxMd());
      if (md !== S.md) { S.grades = { official: {}, live: {} }; S.officialTeams = 0; S.liveMatches = []; }
      S.md = md;
      if (!S.error) {
        try {
          const off = await FC.fetchOfficial(md);
          S.grades.official = off.grades; S.officialTeams = off.teams;
        } catch (e) { S.error = 'Noten konnten nicht geladen werden.'; }
        const fx = S.info ? S.info.fixtures : [];
        const started = fx.some(f => f.status >= 1) || fx.some(f => f.date && f.date - 15 * 60000 < Date.now());
        if (started && S.officialTeams < 20) {
          try {
            const lm = await FC.fetchLive(S.info.seasonId, md);
            S.liveMatches = lm || [];
            S.grades.live = lm ? FC.liveToGrades(lm) : {};
          } catch (e) { /* Live derzeit nicht verfügbar */ }
        } else { S.grades.live = {}; S.liveMatches = []; }
        for (let k = last + 1; k < md; k++) await ensureResult(k);
        if (S.officialTeams >= 20 && fx.length && fx.every(f => f.status >= 4)) {
          const res = (S.data.schedule[md] || []).map(g => { const r = computeGame(md, g, S.grades); return { h: r.h, a: r.a, hp: r.hp, ap: r.ap, hg: r.hg, ag: r.ag }; });
          S.extra[md] = res; store.set(resKey(md), res);
        }
      }
      // gespeicherte Ergebnisse laden, die noch nicht in der Excel-Datei stehen
      for (let k = last + 1; k <= maxMd(); k++) if (!S.extra[k]) { const c = store.get(resKey(k), null); if (c) S.extra[k] = c; }
      S.loading = false; S.updated = new Date();
      render();
      scheduleAuto();
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  let autoTimer;
  function scheduleAuto() {
    clearTimeout(autoTimer);
    const st = S.md ? mdState().key : 'next';
    const delay = st === 'live' ? 60000 : (st === 'running' ? 5 * 60000 : 0);
    if (delay) autoTimer = setTimeout(() => { if (!document.hidden) refresh(true); else scheduleAuto(); }, delay);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.updated && Date.now() - S.updated.getTime() > 60000) refresh(true);
  });

  /* ---------------- Routing ---------------- */
  function route() {
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
    const [name, ...rest] = h.split('/');
    return { name: name || 'home', arg: rest.join('/') };
  }
  window.addEventListener('hashchange', () => { closeSheet(); render(); });
  /* navDepth zählt, wie viele Schritte wir seit dem Startbildschirm gegangen sind */
  const go = (path, replace) => {
    if (path === 'home') {
      if (S.navDepth > 0) { const d = S.navDepth; S.navDepth = 0; history.go(-d); }
      else location.replace('#/home');
      return;
    }
    if (replace) { location.replace('#/' + path); return; }
    S.navDepth = (S.navDepth || 0) + 1;
    location.hash = '#/' + path;
  };
  window.addEventListener('popstate', () => { if (S.navDepth > 0) S.navDepth--; if (route().name === 'home') S.navDepth = 0; });

  /* ---------------- Ansichten ---------------- */
  function render() {
    const r = S.me ? route() : { name: 'setup' };
    const view = $('#view');
    $('#btn-back').hidden = r.name === 'home' || r.name === 'setup' && !S.me;
    $('#btn-refresh').hidden = r.name === 'setup' || r.name === 'settings';
    $('#btn-home').hidden = r.name === 'home' || r.name === 'setup';
    $('#btn-refresh').classList.toggle('spin', S.loading);
    const titles = { home: 'Fantacalcio', spieltage: 'Meine Spieltage', match: 'Gegenüberstellung', table: 'Tabelle', settings: 'Einstellungen', setup: 'Wer bist du?', medica: 'Cartella medica', pizza: 'Pizzawette' };
    $('#title').textContent = titles[r.name] || 'Fantacalcio';
    let html = '';
    S.vmd = null;
    switch (r.name) {
      case 'setup': html = viewSetup(); break;
      case 'match': html = viewMatch(r.arg); break;
      case 'table': html = viewTable(); break;
      case 'settings': html = viewSettings(); break;
      case 'medica': html = viewMedica(); break;
      case 'spieltage': html = viewSpieltage(); break;
      case 'pizza': html = viewPizza(); break;
      default: html = viewHome();
    }
    view.innerHTML = html;
    view.dataset.view = r.name;
    if (S.sheet) renderSheet();
  }

  function viewSetup() {
    const teams = S.data.teams.map(t => t.name).sort((a, b) => a.localeCompare(b, 'de'));
    return `<section class="setup">
      <p class="lead">Wähle deinen Namen. Danach zeigt dir die App deine Mannschaft, deinen Gegner und die Tabelle.</p>
      <div class="name-grid">${teams.map(n => `<button class="name-btn${n === S.me ? ' active' : ''}" data-act="pick" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    </section>`;
  }

  function errorBox() {
    return S.error ? `<div class="notice warn">${esc(S.error)}</div>` : '';
  }

  function viewHome() {
    if (!S.md) return `<div class="loading-block"><div class="spinner"></div><p>Lade Spieltag…</p></div>`;
    const m = FC.findMatch(S.data, S.md, S.me);
    const st = mdState();
    const table = FC.standings(S.data, S.extra);
    const myPos = table.findIndex(r => r.name === S.me);
    const mine = table[myPos];
    let card = '';
    if (m) {
      const g = computeGame(S.md, m, S.grades);
      const showScore = st.key !== 'next';
      const left = m.home ? g.H : g.A, right = m.home ? g.A : g.H;
      card = `<button class="match-card ${st.key}" data-act="open-match" data-home="${esc(m.h)}">
        <div class="mc-label">${st.key === 'live' ? '<span class="live-dot"></span>' : ''}${esc(st.label)}</div>
        <div class="mc-teams">
          <div class="mc-team me"><span class="mc-name">${esc(S.me)}</span>${m.home ? '<span class="tag">Heim</span>' : ''}</div>
          <div class="mc-vs">${showScore ? `<span class="mc-goals">${FC.pointsToGoals(left.total)}<i>:</i>${FC.pointsToGoals(right.total)}</span>` : 'gegen'}</div>
          <div class="mc-team"><span class="mc-name">${esc(m.opp)}</span>${!m.home ? '<span class="tag">Heim</span>' : ''}</div>
        </div>
        ${showScore ? `<div class="mc-points"><span>${fmtPts(left.total)}</span><span class="muted">Punkte</span><span>${fmtPts(right.total)}</span></div>` : `<div class="mc-hint">Tippen für die Gegenüberstellung</div>`}
      </button>`;
    } else {
      card = `<div class="notice">Für Spieltag ${S.md} ist für ${esc(S.me)} kein Spiel eingetragen.</div>`;
    }
    const others = (S.data.schedule[S.md] || []).filter(g => g.h !== S.me && g.a !== S.me).map(g => {
      const r = computeGame(S.md, g, S.grades);
      const sc = st.key !== 'next' ? `${r.hg}:${r.ag}` : '–:–';
      return `<button class="row-btn game" data-act="open-match" data-home="${esc(g.h)}"><span class="g-h">${esc(g.h)}</span><span class="g-s">${sc}</span><span class="g-a">${esc(g.a)}</span></button>`;
    }).join('');
    return `${errorBox()}${card}
      <button class="row-btn table-link" data-act="go" data-to="table">
        <span class="tl-main">Tabelle</span>
        <span class="tl-sub">${mine ? `Platz ${myPos + 1} · ${mine.pkt} Punkte · Tore ${mine.tf}:${mine.tg}` : ''}</span>
        <svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      </button>
      ${homeExtras(m)}
      <h2 class="section-title">Weitere Spiele · Spieltag ${S.md}</h2>
      <div class="list">${others}</div>
      ${legend()}
      <p class="foot">${S.updated ? 'Aktualisiert ' + S.updated.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' }) : ''}${st.key === 'live' ? ' · aktualisiert sich jede Minute' : ''}</p>`;
  }

  function legend() {
    return `<div class="legend"><span><i class="b live"></i>Live-Note</span><span><i class="b final"></i>Endgültige Note</span><span><i class="b none"></i>noch keine Note</span></div>`;
  }

  function badge(p) {
    const g = p.grade;
    let cls = g.state, txt;
    if (!p.counts) { cls = 'none'; txt = '·'; }
    else if (g.state === 'final' && g.sv) { cls = 'final sv'; txt = p.captain ? fmtPts(p.pts) : 's.v.'; }
    else if (g.state === 'final' || g.state === 'live') txt = fmtPts(p.pts);
    else if (p.captain && p.pts) { cls = 'none'; txt = fmtPts(p.pts); }
    else { cls = g.state === 'pending' ? 'pending' : 'none'; txt = '–'; }
    return `<span class="b ${cls}">${txt}</span>`;
  }

  function eventIcons(p) {
    const g = p.grade, out = [];
    if (!g.info) return '';
    let goals = 0, assists = 0, yellow = 0, red = 0, ps = 0, pm = 0, og = 0, gs = 0;
    if (g.state === 'final') { const o = g.info; goals = o.goals; assists = o.assists; yellow = o.yellow ? 1 : 0; red = o.red ? 1 : 0; ps = o.ps; pm = o.pm; og = o.og; gs = o.gs; }
    else if (g.state === 'live' || g.state === 'pending') {
      const ev = g.info.events || [], c = id => ev.filter(e => e === id).length;
      goals = c(3) + c(9); assists = c(21) + c(22) + c(23); yellow = c(1); red = c(2); ps = c(7); pm = c(8); og = c(10); gs = c(4);
    }
    for (let i = 0; i < goals; i++) out.push('<i class="ev goal" title="Tor">⚽</i>');
    if (assists) out.push(`<i class="ev assist" title="Assist">A${assists > 1 ? assists : ''}</i>`);
    if (yellow) out.push('<i class="ev yc" title="Gelb"></i>');
    if (red) out.push('<i class="ev rc" title="Rot"></i>');
    if (ps) out.push('<i class="ev ps" title="Elfmeter gehalten">EG</i>');
    if (pm) out.push('<i class="ev pm" title="Elfmeter verschossen">EV</i>');
    if (og) out.push('<i class="ev og" title="Eigentor">ET</i>');
    if (p.role === 'P' && gs) out.push(`<i class="ev gs" title="Gegentore">−${gs}</i>`);
    if (p.role === 'P' && !gs && (g.state === 'final' || g.state === 'live') && !g.sv) out.push('<i class="ev cs" title="Weiße Weste +1">W</i>');
    return out.join('');
  }

  /* Einsatzwahrscheinlichkeit (Probabili formazioni) – nur vor dem Anpfiff des aktuellen Spieltags */
  function probOf(id) { return S.prob && S.prob.p ? (id in S.prob.p ? S.prob.p[id] : null) : undefined; }
  function showProb(club) {
    if (!isCur() || !S.prob) return false;
    const f = fixtureFor(club);
    return !f || f.status === 0;
  }
  function probClass(v) { return v == null ? 'none' : v >= 75 ? 'hi' : v >= 50 ? 'mid' : 'lo'; }
  function probBadge(p) {
    if (!showProb(p.club)) return '';
    const v = probOf(p.id);
    if (v === undefined) return '';
    return `<i class="prob ${probClass(v)}" title="Einsatzwahrscheinlichkeit">${v == null ? '–' : v + '%'}</i>`;
  }

  function playerRow(p) {
    return `<div class="pl${p.inTop ? ' top' : ''}${p.counts ? '' : ' nocount'}" data-act="player" data-id="${p.id}" role="button">
      <div class="pl-main">
        <div class="pl-name">${statusIcons(p.id)}${probBadge(p)}${esc(p.name)}${p.captain ? '<span class="cap" title="Kapitän">K</span>' : ''}<span class="evs">${eventIcons(p)}</span></div>
        <div class="pl-sub">${fixtureText(p.club)}</div>
      </div>
      ${badge(p)}
    </div>`;
  }

  function viewMatch(arg) {
    if (!S.md) return `<div class="loading-block"><div class="spinner"></div></div>`;
    const parts = (arg || '').split('/');
    let md = S.md, homeName = arg;
    if (/^\d+$/.test(parts[0])) { md = +parts[0]; homeName = parts.slice(1).join('/'); }
    S.vmd = md;
    const games = S.data.schedule[md] || [];
    let g = games.find(x => x.h === homeName) || games.find(x => x.h === S.me || x.a === S.me);
    if (!g) return `<div class="notice">Kein Spiel gefunden.</div>`;
    const cur = md === S.md;
    const past = !cur && (md < S.md || g.done);
    if (past && !S.mdGrades[md]) ensureMdGrades(md);
    const mg = S.mdGrades[md];
    if (past && mg && mg.loading) return `<div class="loading-block"><div class="spinner"></div><p>Lade Noten von Spieltag ${md}…</p></div>`;
    const r = computeGame(md, g, gradesFor(md));
    const meIsAway = g.a === S.me;
    const L = meIsAway ? r.A : r.H, R = meIsAway ? r.H : r.A;
    const st = cur ? mdState() : past ? { key: 'done', label: 'Spieltag ' + md + ' · beendet' } : { key: 'next', label: 'Spieltag ' + md + ' · Vorschau' };
    let pastNote = '';
    if (past) {
      const ex = g.done ? g : (S.extra[md] || []).find(x => x.h === g.h);
      if (ex) {   // offizielles Ergebnis (Excel bzw. gespeichert) anzeigen
        const lh = !meIsAway;
        L.total = lh ? ex.hp : ex.ap; R.total = lh ? ex.ap : ex.hp;
        L.base = L.total - (L.home ? 0.5 : 0); R.base = R.total - (R.home ? 0.5 : 0);
        pastNote = `<div class="notice small">Ergebnis ${g.done ? 'aus der Excel-Datei' : 'von der App berechnet'}. Die Spielerliste zeigt den heutigen Kader mit den Noten von Spieltag ${md} – nach Wechseln kann sie von damals abweichen.</div>`;
      }
      if (mg && mg.error) pastNote += '<div class="notice warn">Noten dieses Spieltags konnten nicht geladen werden.</div>';
    }
    // Vor dem Anpfiff: nach Einsatzwahrscheinlichkeit sortieren, voraussichtliche Startelf hervorheben
    if (st.key === 'next' && cur && S.prob) {
      for (const T of [L, R]) for (const role of FC.ROLE_ORDER) {
        const g = T.groups[role];
        const pv = x => { const v = probOf(x.id); return v == null ? -1 : v; };
        g.players.sort((a, b) => pv(b) - pv(a) || a.name.localeCompare(b.name));
        g.players.forEach((x, i) => { x.inTop = i < FC.ROLE_COUNT[role] && pv(x) > 0; });
      }
    }
    const sections = FC.ROLE_ORDER.map(role => {
      const l = L.groups[role], rr = R.groups[role];
      const n = FC.ROLE_COUNT[role];
      return `<section class="grp">
        <div class="grp-head"><span class="gh-sum">${st.key === 'next' ? '–' : fmtPts(l.sum)}</span><span class="gh-title">${FC.ROLE_NAMES[role]} <small>${n === 1 ? 'bester' : n + ' beste'}</small></span><span class="gh-sum">${st.key === 'next' ? '–' : fmtPts(rr.sum)}</span></div>
        <div class="cols"><div class="col">${l.players.map(playerRow).join('')}</div><div class="col">${rr.players.map(playerRow).join('')}</div></div>
      </section>`;
    }).join('');
    const pre = st.key === 'next';
    const lg = pre ? '–' : FC.pointsToGoals(L.total), rg = pre ? '–' : FC.pointsToGoals(R.total);
    if (pre) { L.total = R.total = L.base = R.base = null; }
    return `${errorBox()}${pastNote}${pre && !cur ? `<div class="notice">Vorschau: Spieltag ${md} gegen ${esc(meIsAway ? g.h : g.a)}${meIsAway ? ' (auswärts)' : ' (Heimspiel, +0,5)'}.</div>` : ''}${pre && cur ? '<div class="notice">Der Spieltag hat noch nicht begonnen. Sobald die Spiele laufen, erscheinen hier die Live-Noten (grün) und später die endgültigen Noten (blau).</div>' : ''}
      ${spNav(md, g)}
      <div class="vs-head ${st.key}">
        <div class="vh-label">${st.key === 'live' ? '<span class="live-dot"></span>' : ''}${esc(st.label)}</div>
        <div class="vh-row">
          <div class="vh-team"><b>${esc(L.name)}</b>${L.home ? '<span class="tag">Heim +0,5</span>' : ''}</div>
          <div class="vh-score">${lg}<i>:</i>${rg}</div>
          <div class="vh-team right"><b>${esc(R.name)}</b>${R.home ? '<span class="tag">Heim +0,5</span>' : ''}</div>
        </div>
        <div class="vh-pts"><span>${fmtPts(L.total)}</span><small>Punkte</small><span>${fmtPts(R.total)}</span></div>
      </div>
      ${sections}
      <section class="totals">
        <div class="tt-row"><span>${fmtPts(L.base)}</span><span class="tt-l">Beste 11</span><span>${fmtPts(R.base)}</span></div>
        <div class="tt-row"><span>${L.home ? '+0,5' : '–'}</span><span class="tt-l">Heimvorteil</span><span>${R.home ? '+0,5' : '–'}</span></div>
        <div class="tt-row big"><span>${fmtPts(L.total)}</span><span class="tt-l">Gesamt</span><span>${fmtPts(R.total)}</span></div>
        <div class="tt-row goals"><span>${lg}</span><span class="tt-l">Tore</span><span>${rg}</span></div>
      </section>
      ${legend()}
      ${S.prob && isCur() && st.key !== 'done' ? '<div class="legend"><span><i class="prob hi">90%</i>Startelf wahrscheinlich</span><span><i class="prob mid">60%</i>unsicher</span><span><i class="prob lo">20%</i>eher Bank</span></div>' : ''}
      <p class="foot">Gezählt werden 1 Torwart, 4 Verteidiger, 4 Mittelfeldspieler und 2 Stürmer (hervorgehoben). Kapitän (K) +0,5, Torwart mit weißer Weste +1.</p>`;
  }

  function viewTable() {
    const st = S.md ? mdState() : { key: 'next' };
    const canLive = st.key !== 'next' && st.key !== 'done' && S.md;
    let extra = { ...S.extra };
    if (S.tableLive && canLive && !extra[S.md]) {
      extra[S.md] = (S.data.schedule[S.md] || []).map(g => computeGame(S.md, g, S.grades));
    }
    const rows = FC.standings(S.data, extra);
    const last = FC.lastDoneMatchday(S.data);
    const extraMds = Object.keys(extra).map(Number).filter(k => k > last).sort((a, b) => a - b);
    const note = `Stand Excel-Datei: Spieltag ${last}` + (extraMds.length ? ` · dazu berechnet: ${extraMds.map(k => k + (S.tableLive && k === S.md && !S.extra[k] ? ' (live)' : '')).join(', ')}` : '');
    return `${errorBox()}
      ${canLive ? `<div class="seg"><button class="${S.tableLive ? '' : 'on'}" data-act="tlive" data-v="0">Aktuell</button><button class="${S.tableLive ? 'on' : ''}" data-act="tlive" data-v="1">Mit Spieltag ${S.md} live</button></div>` : ''}
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>#</th><th class="l">Team</th><th>Sp</th><th>S</th><th>U</th><th>N</th><th>Tore</th><th>+/−</th><th>Pkt</th></tr></thead>
        <tbody>${rows.map((r, i) => `<tr class="${r.name === S.me ? 'me' : ''}${i >= rows.length - 4 ? ' down' : ''}${i < 4 ? ' up' : ''}">
          <td>${i + 1}</td><td class="l">${esc(r.name)}</td><td>${r.sp}</td><td>${r.g}</td><td>${r.u}</td><td>${r.v}</td><td>${r.tf}:${r.tg}</td><td>${r.tf - r.tg > 0 ? '+' : ''}${r.tf - r.tg}</td><td class="pk">${r.pkt}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="foot">${esc(note)}. Bei Punktgleichheit: Tordifferenz, dann erzielte Tore. Plätze 1–4 Geldpreise, 17–20 Absteiger.</p>`;
  }



  /* ---------------- Meine Spieltage ---------------- */
  function myResult(md, g) {
    const home = g.h === S.me;
    let ex = g.done ? g : (S.extra[md] || []).find(x => x.h === g.h);
    let live = false;
    if (!ex && md === S.md && S.md && mdState().key !== 'next') { ex = computeGame(md, g, S.grades); live = mdState().key !== 'done'; }
    if (!ex) return null;
    const mp = home ? ex.hp : ex.ap, op = home ? ex.ap : ex.hp, mg = home ? ex.hg : ex.ag, og = home ? ex.ag : ex.hg;
    return { mp, op, mg, og, live, res: mg > og ? 'S' : mg < og ? 'N' : 'U' };
  }

  function spNav(md, g) {
    if (g.h !== S.me && g.a !== S.me) return '';
    const mds = Object.keys(S.data.schedule).map(Number).sort((a, b) => a - b);
    const i = mds.indexOf(md), prev = mds[i - 1], next = mds[i + 1];
    const link = (k, txt) => { const gg = FC.findMatch(S.data, k, S.me); return gg ? `<button class="btn ghost" data-act="open-match" data-replace="1" data-md="${k}" data-home="${esc(gg.h)}">${txt}</button>` : '<span></span>'; };
    return `<div class="sp-nav">${prev ? link(prev, '‹ Spieltag ' + prev) : '<span></span>'}<button class="btn ghost" data-act="go" data-to="spieltage">Alle</button>${next ? link(next, 'Spieltag ' + next + ' ›') : '<span></span>'}</div>`;
  }

  function viewSpieltage() {
    const mds = Object.keys(S.data.schedule).map(Number).sort((a, b) => a - b);
    let s = 0, u = 0, n = 0, tf = 0, tg = 0, pts = 0;
    const rows = mds.map(md => {
      const g = FC.findMatch(S.data, md, S.me);
      if (!g) return '';
      const r = myResult(md, g);
      if (r && !r.live) { if (r.res === 'S') s++; else if (r.res === 'U') u++; else n++; tf += r.mg; tg += r.og; pts += r.mp - (g.home ? 0.5 : 0); }
      const cur = md === S.md;
      const cls = r ? (r.live ? 'live' : 'r' + r.res) : 'future';
      return `<button class="sp-row ${cls}${cur ? ' cur' : ''}" data-act="open-match" data-md="${md}" data-home="${esc(g.h)}" ${cur ? 'id="sp-cur"' : ''}>
        <span class="sp-md">${md}</span>
        <span class="sp-opp"><b>${esc(g.opp)}</b><small>${g.home ? 'Heim' : 'Auswärts'}${cur ? ' · aktuell' : ''}</small></span>
        ${r ? `<span class="sp-res"><b>${r.mg}:${r.og}</b><small>${fmtPts(r.mp)} : ${fmtPts(r.op)}</small></span><span class="sp-badge">${r.live ? '<span class="live-dot"></span>' : r.res}</span>`
          : `<span class="sp-res muted"><b>–:–</b></span><span class="sp-badge">›</span>`}
      </button>`;
    });
    const played = s + u + n;
    const firstFuture = mds.find(md => { const g = FC.findMatch(S.data, md, S.me); return g && !myResult(md, g); });
    const out = [];
    mds.forEach((md, i) => {
      if (md === firstFuture) out.push('<h2 class="section-title">Kommende Spieltage</h2>');
      out.push(rows[i]);
    });
    setTimeout(() => { const c = document.getElementById('sp-cur'); if (c && route().name === 'spieltage') c.scrollIntoView({ block: 'center' }); }, 30);
    return `<div class="sp-sum">
        <div class="tile"><b>${played}</b><span>Spiele</span></div>
        <div class="tile s"><b>${s}</b><span>Siege</span></div>
        <div class="tile u"><b>${u}</b><span>Unent.</span></div>
        <div class="tile n"><b>${n}</b><span>Niederl.</span></div>
        <div class="tile"><b>${tf}:${tg}</b><span>Tore</span></div>
        <div class="tile"><b>${played ? fmt(pts / played) : '–'}</b><span>Ø Punkte</span></div>
      </div>
      <h2 class="section-title">Gespielt</h2>
      <div class="sp-list">${out.join('')}</div>
      <p class="foot">Ergebnisse aus der Excel-Datei, fehlende Spieltage von der App berechnet. Antippen öffnet die Gegenüberstellung.</p>`;
  }

  /* ---------------- Ausfälle ---------------- */
  const UNAV = {
    inj: { label: 'Verletzt', icon: '<i class="st inj" title="Verletzt">✚</i>' },
    sq: { label: 'Gesperrt', icon: '<i class="st sq" title="Gesperrt"></i>' },
    diff: { label: 'Diffidato – bei der nächsten Gelben gesperrt', icon: '<i class="st diff" title="Diffidato">D</i>' }
  };
  const unavOf = id => (S.unav && S.unav.byId[id]) || [];
  function statusIcons(id) {
    const st = unavOf(id);
    return ['inj', 'sq', 'diff'].filter(t => st.some(x => x.type === t)).map(t => UNAV[t].icon).join('');
  }
  const ownersOf = id => S.data.teams.filter(t => t.roster.includes(id)).map(t => t.name);

  function homeExtras(m) {
    const mine = S.data.teams.find(t => t.name === S.me);
    const myOut = mine ? mine.roster.filter(id => unavOf(id).some(x => x.type !== 'diff')).length : 0;
    const pz = FC.pizzaTable(S.data, S.extra);
    const lastP = pz ? pz[pz.length - 1] : null;
    const myRank = pz ? pz.findIndex(r => r.name === S.me) + 1 : 0;
    const mdsAll = Object.keys(S.data.schedule).map(Number);
    let sw = 0, sd = 0, sl = 0;
    mdsAll.forEach(k => { const gg = FC.findMatch(S.data, k, S.me); const r = gg && myResult(k, gg); if (r && !r.live) { if (r.res === 'S') sw++; else if (r.res === 'U') sd++; else sl++; } });
    return `<button class="row-btn table-link" data-act="go" data-to="spieltage">
        <span class="tl-ico">📅</span><span class="tl-main">Meine Spieltage</span>
        <span class="tl-sub">S ${sw} · U ${sd} · N ${sl}</span>
        <svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      </button>
      <button class="row-btn table-link" data-act="go" data-to="pizza">
        <span class="tl-ico">🍕</span><span class="tl-main">Pizzawette</span>
        <span class="tl-sub">${pz ? (lastP.name === S.me ? 'Du zahlst gerade!' : `Zahlt: ${esc(lastP.name)} · du Platz ${myRank}`) : 'Excel neu laden'}</span>
        <svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      </button>
      <button class="row-btn table-link" data-act="go" data-to="medica">
        <span class="tl-ico med">✚</span><span class="tl-main">Cartella medica</span>
        <span class="tl-sub">${S.unavList ? (myOut ? `${myOut} ${myOut === 1 ? 'Ausfall' : 'Ausfälle'} bei dir` : 'Bei dir fällt keiner aus') : ''}</span>
        <svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      </button>`;
  }

  function unavRow(e) {
    const p = e.id ? S.data.players[e.id] : null;
    const owners = e.id ? ownersOf(e.id) : [];
    const attrs = e.id ? ` data-act="player" data-id="${e.id}" role="button"` : '';
    return `<div class="un-row"${attrs}>
      <div class="un-head">${UNAV[e.type].icon}<b>${esc(p ? p.n : e.name)}</b><span class="muted small">${esc(e.club)}${p ? ' · ' + FC.ROLE_NAMES[p.r] : ''}</span></div>
      ${e.desc ? `<div class="un-desc" lang="it">${esc(e.desc)}</div>` : ''}
      ${owners.length ? `<div class="un-own">${owners.map(o => `<span class="tag${o === S.me ? ' me' : ''}">${esc(o)}</span>`).join('')}</div>` : ''}
    </div>`;
  }

  function teamUnav(name) {
    const t = S.data.teams.find(x => x.name === name);
    if (!t) return [];
    return S.unav.entries.filter(e => e.id && t.roster.includes(e.id));
  }

  function viewMedica() {
    if (!S.unavList) return `${errorBox()}<div class="loading-block">${S.loading ? '<div class="spinner"></div><p>Lade Ausfälle…</p>' : '<p>Ausfälle konnten nicht geladen werden.</p>'}</div>`;
    const m = S.md ? FC.findMatch(S.data, S.md, S.me) : null;
    const block = (title, list) => `<h2 class="section-title">${title}</h2>` +
      (list.length ? `<div class="un-list">${list.map(unavRow).join('')}</div>` : '<div class="notice small">Keine Ausfälle gemeldet.</div>');
    const order = { sq: 0, inj: 1, diff: 2 };
    const sort = l => l.slice().sort((a, b) => order[a.type] - order[b.type]);
    const clubs = [...new Set(S.unav.entries.map(e => e.club))];
    const all = clubs.map(c => `<details class="club"><summary>${esc(c)} <span class="muted small">${S.unav.entries.filter(e => e.club === c && e.type !== 'diff').length} out</span></summary>
        <div class="un-list">${sort(S.unav.entries.filter(e => e.club === c)).map(unavRow).join('')}</div></details>`).join('');
    return `${errorBox()}
      <div class="legend left"><span>${UNAV.inj.icon} Verletzt</span><span>${UNAV.sq.icon} Gesperrt</span><span>${UNAV.diff.icon} Diffidato</span></div>
      ${block('Deine Ausfälle · ' + esc(S.me), sort(teamUnav(S.me)))}
      ${m ? block('Gegner · ' + esc(m.opp), sort(teamUnav(m.opp))) : ''}
      <h2 class="section-title">Ganze Serie A</h2>
      <div class="clubs">${all}</div>
      <p class="foot">Quelle: fantacalcio.it – Indisponibili Serie A (für den nächsten Spieltag).</p>`;
  }

  /* ---------------- Pizzawette ---------------- */
  function viewPizza() {
    const pz = FC.pizzaTable(S.data, S.extra);
    if (!pz) return `<div class="notice">Für die Pizzawette fehlen die Gesamtpunkte. Bitte die aktuelle Excel-Datei unter Einstellungen neu laden.</div>`;
    const last = FC.lastDoneMatchday(S.data);
    const calcMds = [...new Set(pz.flatMap(r => r.calc))].sort((a, b) => a - b);
    const upTo = Math.max(last, ...calcMds, 0);
    const mds = []; for (let k = 1; k <= upTo; k++) mds.push(k);
    const best = {}, worst = {};
    mds.forEach(k => { const v = pz.map(r => r.days[k - 1]); best[k] = Math.max(...v); worst[k] = Math.min(...v); });
    const n = pz.length;
    const gap = n > 1 ? pz[n - 2].sum - pz[n - 1].sum : 0;
    const ranking = pz.map((r, i) => `<div class="pz-row${r.name === S.me ? ' me' : ''}${i === n - 1 ? ' pays' : ''}">
        <span class="pz-rank">${i + 1}</span><span class="pz-name">${esc(r.name)}${i === n - 1 ? ' <span class="pz-tag">🍕 zahlt</span>' : ''}</span>
        <span class="pz-sum">${fmtPts(r.sum)}</span></div>`).join('');
    const grid = `<div class="tbl-wrap pz-grid"><table class="tbl">
        <thead><tr><th class="l sticky">Teilnehmer</th><th>Summe</th>${mds.map(k => `<th>${k}.${calcMds.includes(k) ? '*' : ''}</th>`).join('')}</tr></thead>
        <tbody>${pz.map(r => `<tr class="${r.name === S.me ? 'me' : ''}"><td class="l sticky">${esc(r.name)}</td><td class="pk">${fmtPts(r.sum)}</td>${mds.map(k => {
          const v = r.days[k - 1];
          return `<td class="${v === best[k] ? 'hi' : ''}${v === worst[k] ? 'lo' : ''}">${fmtPts(v)}</td>`;
        }).join('')}</tr>`).join('')}</tbody></table></div>`;
    return `<div class="pz-hero">
        <div class="pz-emoji">🍕</div>
        <div><b>${esc(pz[n - 1].name)}</b> zahlt gerade die Pizza<br><span class="muted small">${fmtPts(gap)} Punkte hinter ${esc(pz[n - 2].name)}</span></div>
      </div>
      <div class="pz-list">${ranking}</div>
      <h2 class="section-title">Punkte pro Spieltag</h2>
      ${grid}
      <p class="foot">Summe wie in der Excel-Datei (Spalte SUMME, ohne Heimvorteil). Grün = bester, Rot = schlechtester Wert des Spieltags.${calcMds.length ? ' * = von der App berechnet, noch nicht in der Excel-Datei.' : ''}</p>`;
  }

  /* ---------------- Infokarte ---------------- */
  function openSheet(id) {
    S.sheet = id;
    renderSheet();
    loadSheetData(id);
  }
  function closeSheet() { S.sheet = null; const sh = $('#sheet'); if (sh) sh.hidden = true; document.body.classList.remove('noscroll'); }

  /* Partie für die Pagella: aktueller Spieltag (beendet) oder ein vergangener Spieltag */
  function pagellaMatch(club) {
    const md = curMd();
    if (isCur()) {
      const f = fixtureFor(club);
      if (!f || f.status < 4 || !f.id) return null;
      const slug = FC.normName(f.home).replace(/[^a-z0-9]+/g, '') + '-' + FC.normName(f.away).replace(/[^a-z0-9]+/g, '');
      return { md, id: f.id, slug: slug || 'x-y' };
    }
    if (md > S.md) return null;
    const mg = S.mdGrades[md];
    const m = mg && FC.matchForClub(mg.matches, club);
    return m ? { md, id: m.id, slug: m.slug } : null;
  }

  /* Quotazioni (iniziale/attuale) – einmal am Tag für alle Spieler laden */
  let quotLoading = null;
  function ensureQuot() {
    const c = S.quot || store.get('quot', null);
    const today = new Date().toISOString().slice(0, 10);
    if (c) S.quot = c;
    if ((c && c.day === today) || quotLoading) return quotLoading;
    quotLoading = FC.fetchQuotazioni().then(q => { S.quot = { day: today, q }; store.set('quot', S.quot); })
      .catch(() => {}).finally(() => { quotLoading = null; if (S.sheet) renderSheet(); });
    return quotLoading;
  }

  async function loadSheetData(id) {
    ensureQuot();
    const p = S.data.players[id];
    if (!S.profiles[id]) {
      S.profiles[id] = { loading: true };
      try { S.profiles[id] = await FC.fetchPlayer(id); }
      catch (e) { S.profiles[id] = { error: true }; }
      if (S.sheet === id) renderSheet();
    }
    const pm = p && pagellaMatch(p.c);
    if (pm) {
      const c = S.pagelle[pm.id];
      if (!c || (!c.data[id] && Date.now() - c.t > 10 * 60000)) {
        S.pagelle[pm.id] = { t: Date.now(), data: (c && c.data) || {}, loading: true };
        try { S.pagelle[pm.id] = { t: Date.now(), data: await FC.fetchPagelle(pm.md, pm.id, pm.slug) }; }
        catch (e) { S.pagelle[pm.id] = { t: Date.now(), data: {}, error: true }; }
        if (S.sheet === id) renderSheet();
      }
    }
  }

  function gradeBreakdown(id, p, g) {
    const rows = [];
    if (g.state === 'final') {
      const o = g.info;
      if (g.sv) { rows.push(['Ohne Note (s.v.)', o.red ? 3 : 0]); }
      else {
        rows.push(['Note', o.v]);
        const add = (lbl, n, v) => { if (n) rows.push([lbl + (n > 1 ? ' ×' + n : ''), v * n]); };
        add('Tor', o.goals, 3); add('Assist', o.assists, 1); add('Gelbe Karte', o.yellow ? 1 : 0, -0.5); add('Rote Karte', o.red ? 1 : 0, -1);
        add('Elfmeter gehalten', o.ps, 3); add('Elfmeter verschossen', o.pm, -3); add('Eigentor', o.og, -2);
        if (p.r === 'P') add('Gegentor', o.gs, -1);
        rows.push(['Fantavoto (fantacalcio.it)', o.fv]);
        if (p.r === 'P' && o.gs === 0) rows.push(['Weiße Weste', 1]);
      }
    } else if (g.state === 'live') {
      const ev = g.info.events || [], c = k => ev.filter(e => e === k).length;
      rows.push(['Live-Note', g.info.vote]);
      const add = (lbl, n, v) => { if (n) rows.push([lbl + (n > 1 ? ' ×' + n : ''), v * n]); };
      add('Tor', c(3) + c(9), 3); add('Assist', c(21) + c(22) + c(23), 1); add('Gelbe Karte', c(1), -0.5); add('Rote Karte', c(2), -1);
      add('Elfmeter gehalten', c(7), 3); add('Elfmeter verschossen', c(8), -3); add('Eigentor', c(10), -2);
      if (p.r === 'P') { add('Gegentor', c(4), -1); if (!c(4)) rows.push(['Weiße Weste', 1]); }
    }
    return rows;
  }

  function quotTile(id, prof) {
    const q = S.quot && S.quot.q && S.quot.q[id];
    if (!q || q.qi == null) return `<div class="tile"><b>${esc(prof.quot || '–')}</b><span>Quotazione</span></div>`;
    const d = (q.qa || 0) - q.qi;
    return `<div class="tile"><b>${q.qi}<small class="arr">→</small>${q.qa}</b><span>Quot. <em class="${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '+' : ''}${d}</em></span></div>`;
  }

  function usageBar(u) {
    if (!u || !Object.keys(u).length) return '';
    const items = [['titolare', 'Titolare', 'tit'], ['entrato', 'Eingewechselt', 'ent'], ['infortunato', 'Verletzt', 'inf'],
      ['squalificato', 'Gesperrt', 'squ'], ['inutilizzato', 'Nicht eingesetzt', 'inu']];
    const total = items.reduce((a, [k]) => a + (u[k] || 0), 0) || 1;
    return `<div class="usage">
        <div class="usage-bar">${items.map(([k, , c]) => u[k] ? `<i class="${c}" style="flex:${u[k]}"></i>` : '').join('')}</div>
        <div class="usage-legend">${items.map(([k, l, c]) => `<span><i class="${c}"></i>${l} <b>${u[k] || 0}</b></span>`).join('')}</div>
        <p class="muted small">Von ${total} Spieltagen: ${u.titolare || 0}× Titolare, ${u.infortunato || 0}× wegen Verletzung verpasst.</p>
      </div>`;
  }

  function renderSheet() {
    let sh = $('#sheet');
    if (!sh) {
      sh = document.createElement('div'); sh.id = 'sheet'; sh.className = 'sheet';
      document.body.appendChild(sh);
    }
    const id = S.sheet;
    const p = S.data.players[id];
    if (!p) { closeSheet(); return; }
    const owners = ownersOf(id);
    const capOf = S.data.teams.filter(t => t.captain === id).map(t => t.name);
    const st = unavOf(id);
    const prof = S.profiles[id] || { loading: true };
    const g = FC.playerGrade(id, p.r, gradesFor(curMd()));
    const f = fixtureFor(p.c);

    const status = st.length ? `<section class="sh-sec">
        ${st.map(x => `<div class="sh-status ${x.type}">${UNAV[x.type].icon}<b>${UNAV[x.type].label}</b></div>${x.desc ? `<p class="sh-it" lang="it">${esc(x.desc)}</p>` : ''}`).join('')}
      </section>` : '';

    let stats;
    if (prof.loading) stats = '<div class="sh-load"><div class="spinner sm"></div> Lade Statistik…</div>';
    else if (prof.error) stats = '<p class="muted small">Statistik konnte nicht geladen werden.</p>';
    else {
      const s = prof.stats || {};
      const yc = s['Ammonizioni'], rc = s['Espulsioni'];
      const tile = (v, l) => `<div class="tile"><b>${esc(v == null || v === '' ? '–' : v)}</b><span>${l}</span></div>`;
      stats = `<div class="tiles">
          ${tile(s['Partite a voto'], 'Spiele')}
          ${p.r === 'P' ? tile(s['Gol subiti'], 'Gegentore') : tile(s['Gol'], 'Tore')}
          ${tile(s['Assist'], 'Assists')}
          ${tile((yc || '0') + ' / ' + (rc || '0'), 'Gelb / Rot')}
          ${tile(prof.mv, 'Notenschnitt')}
          ${tile(prof.fm, 'Fantamedia')}
          ${quotTile(id, prof)}
          ${tile(prof.fvm, 'FVM')}
        </div>
        ${usageBar(prof.usage)}
        ${s['Rigori segnati/totali'] ? `<p class="muted small">Elfmeter ${esc(s['Rigori segnati/totali'])} · ${p.r === 'P' ? 'Gegentore' : 'Tore'} Heim/Auswärts ${esc((p.r === 'P' ? s['Gol subiti casa/trasferta'] : s['Gol casa/trasferta']) || '–')}${p.r === 'P' && s['Rigori parati'] ? ' · Elfmeter gehalten ' + esc(s['Rigori parati']) : ''}</p>` : ''}`;
    }

    const bd = gradeBreakdown(id, p, g);
    let md = '';
    if (g.state === 'final' || g.state === 'live') {
      const plain = l => l === 'Note' || l === 'Live-Note' || /Fantavoto|s\.v\./.test(l);
      md = `<table class="bd">${bd.map(([l, v]) => `<tr><td>${esc(l)}</td><td>${v == null ? '' : (v > 0 && !plain(l) ? '+' : '') + fmt(v)}</td></tr>`).join('')}
        <tr class="sum"><td>Punkte${g.state === 'live' ? ' (live)' : ''}</td><td>${fmtPts(g.pts)}</td></tr></table>
        ${capOf.length ? `<p class="muted small">Kapitän bei ${capOf.map(esc).join(', ')}: dort +0,5.</p>` : ''}`;
    } else if (curMd() > S.md || (f && f.status === 0)) {
      const v = isCur() ? probOf(id) : undefined;
      md = v === undefined ? '<p class="muted small">Spiel noch nicht begonnen.</p>'
        : `<div class="prob-line"><span>Einsatzchance laut Probabili formazioni</span><b class="prob ${probClass(v)}">${v == null ? 'nicht im Kader' : v + '%'}</b></div>
           <div class="prob-bar"><i class="${probClass(v)}" style="width:${v || 0}%"></i></div>
           <p class="muted small">${v == null ? 'fantacalcio.it führt ihn für diesen Spieltag nicht in der voraussichtlichen Aufstellung.' : v >= 75 ? 'Voraussichtlich in der Startelf.' : v >= 50 ? 'Ballottaggio – Startelf unsicher.' : 'Eher auf der Bank.'}</p>`;
    }
    else md = '<p class="muted small">Noch keine Note.</p>';

    let pag = '';
    const pm = pagellaMatch(p.c);
    if (pm) {
      const c = S.pagelle[pm.id];
      const d = c && c.data[id];
      if (d) pag = `<div class="pagella"><div class="pg-head">${d.adj ? `<b>${esc(d.adj)}</b>` : ''}${d.grade ? `<span class="b final">${esc(d.grade)}</span>` : ''}</div><p lang="it">${esc(d.text)}</p></div>`;
      else if (c && c.loading) pag = '<div class="sh-load"><div class="spinner sm"></div> Lade Pagella…</div>';
      else pag = '<p class="muted small">Pagella noch nicht verfügbar – fantacalcio.it veröffentlicht sie einige Zeit nach Abpfiff.</p>';
    }

    const gradeBadge = (g.state === 'final' || g.state === 'live') ? `<span class="b ${g.state}">${fmtPts(g.pts)}</span>` : '';
    sh.innerHTML = `<div class="sheet-bg" data-act="close-sheet"></div>
      <div class="sheet-panel" role="dialog" aria-label="${esc(p.n)}">
        <div class="sheet-grip"></div>
        <header class="sh-head">
          <div><h2>${statusIcons(id)}${esc(prof.fullName || p.n)}</h2>
            <div class="muted small">${FC.ROLE_NAMES[p.r]} · ${esc(p.c)}${owners.length ? ' · bei ' + owners.map(esc).join(', ') : ''}</div></div>
          <button class="icon-btn dark" data-act="close-sheet" aria-label="Schließen"><svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
        </header>
        ${status}
        <section class="sh-sec"><h3>Saison ${esc(prof.season || FC.season().replace('-', '/'))}</h3>${stats}</section>
        <section class="sh-sec"><h3>Spieltag ${curMd() || ''}${f ? ' · ' + fixtureText(p.c) : ''} ${gradeBadge}</h3>${md}${pag}</section>
      </div>`;
    sh.hidden = false;
    document.body.classList.add('noscroll');
  }

  function viewSettings() {
    const d = S.data;
    const last = FC.lastDoneMatchday(d);
    const imported = d.importedAt ? new Date(d.importedAt).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
    return `<section class="card">
        <h3>Dein Team</h3>
        <div class="kv"><span>${esc(S.me)}</span><button class="btn ghost" data-act="go" data-to="setup">Ändern</button></div>
      </section>
      <section class="card">
        <h3>Teams &amp; Spieler</h3>
        <p class="muted small">Datei: ${esc(d.fileName || 'mitgeliefert')}<br>Geladen: ${esc(imported)}<br>${d.teams.length} Teilnehmer · Ergebnisse bis Spieltag ${last}</p>
        <button class="btn primary" data-act="import">Excel-Datei aktualisieren</button>
        <p class="muted small">Wähle die aktuelle Auswertung (.xls) – z. B. nach Spielerwechseln, neuen Ergebnissen oder für eine neue Saison. Teams, Kapitäne, Spielplan und Tabelle werden daraus neu übernommen.</p>
      </section>
      <section class="card">
        <h3>Zwischenspeicher</h3>
        <p class="muted small">Berechnete Spieltage, die noch nicht in der Excel-Datei stehen, werden gespeichert. Hier kannst du sie löschen und neu berechnen lassen.</p>
        <button class="btn ghost" data-act="clear-cache">Berechnete Ergebnisse löschen</button>
      </section>
      <p class="foot">Noten: fantacalcio.it (Redazione Fantacalcio) · Saison ${FC.season().replace('-', '/')}</p>`;
  }

  /* ---------------- Excel-Import ---------------- */
  function importFile(file) {
    if (!file) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = '<div class="spinner"></div><p>Lese ' + esc(file.name) + '…<br><small>Das kann ein paar Sekunden dauern.</small></p>';
    document.body.appendChild(overlay);
    const reader = new FileReader();
    reader.onerror = () => { overlay.remove(); toast('Datei konnte nicht gelesen werden'); };
    reader.onload = () => {
      setTimeout(() => {
        try {
          const wb = XLSX.read(new Uint8Array(reader.result), { type: 'array', sheets: ['SPIELER- und PUNKTEINGABE', 'MANNSCHAFTEN + DETAILS', 'SPIELPLAN + ERGEBNISSE'] });
          const data = FC.parseWorkbook(XLSX, wb, file.name);
          S.data = data; store.set('data', data);
          if (S.unavList) S.unav = FC.matchUnavailable(S.data, S.unavList);
          S.profiles = {};
          // gespeicherte berechnete Ergebnisse, die jetzt in der Excel stehen, sind überflüssig
          const last = FC.lastDoneMatchday(data);
          for (let k = 1; k <= last; k++) { store.del(resKey(k)); delete S.extra[k]; }
          overlay.remove();
          if (!data.teams.some(t => t.name === S.me)) { S.me = null; store.del('me'); toast('Datei geladen – bitte wähle dein Team'); }
          else toast(`Aktualisiert: ${data.teams.length} Teams, Ergebnisse bis Spieltag ${last}`, 3500);
          S.md = null; render(); refresh();
        } catch (e) {
          overlay.remove();
          toast('Fehler: ' + (e.message || e), 5000);
        }
      }, 60);
    };
    reader.readAsArrayBuffer(file);
  }

  /* ---------------- Ereignisse ---------------- */
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'pick') {
      S.me = el.dataset.name; store.set('me', S.me);
      go('home'); render();
      if (!S.md) refresh();
    } else if (act === 'open-match') go('match/' + (el.dataset.md ? el.dataset.md + '/' : '') + encodeURIComponent(el.dataset.home), !!el.dataset.replace);
    else if (act === 'go') go(el.dataset.to);
    else if (act === 'player') openSheet(+el.dataset.id);
    else if (act === 'close-sheet') closeSheet();
    else if (act === 'tlive') { S.tableLive = el.dataset.v === '1'; render(); }
    else if (act === 'import') $('#file-input').click();
    else if (act === 'clear-cache') {
      for (let k = 1; k <= maxMd(); k++) store.del(resKey(k));
      S.extra = {}; toast('Gelöscht – wird neu berechnet'); refresh();
    }
  });
  $('#file-input').addEventListener('change', e => { importFile(e.target.files[0]); e.target.value = ''; });
  $('#btn-back').addEventListener('click', () => { if (history.length > 1) history.back(); else go('home'); });
  $('#btn-refresh').addEventListener('click', () => refresh());
  $('#btn-settings').addEventListener('click', () => go('settings'));
  /* Haus: direkt zum Startbildschirm, ohne sich durch den Verlauf zurückzuklicken */
  $('#btn-home').addEventListener('click', () => {
    closeSheet();
    go('home');
  });

  /* Android-Zurück-Taste: true = in der App behandelt */
  window.fcBack = function () {
    if (S.sheet) { closeSheet(); return true; }
    const r = route();
    if (!S.me || r.name === 'home') return false;
    history.back();
    return true;
  };

  render();
  refresh();
})();
