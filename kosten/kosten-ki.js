/*
 * Kostenverfolgung Hochbau – KI-Rechnungsprüfung (05 Rechnungen › 02 Rechnungsprüfung)
 *
 * Wird beim Bauen wie kosten-sync.js am Ende von Kostenverfolgung.html eingebunden und hängt sich
 * an die vorhandene Rechnungsprüfung an. Ist die KI auf dem Server aktiviert (Einstellungen → KI):
 *
 *  1. Beim Einlesen von Rechnungsunterlagen (PDF, Scan/Foto) liest die KI die Rechnung mit:
 *     Rechnungskopf, Positionen und formale Merkmale (§ 11 UStG, Reverse Charge).
 *     Das Ergebnis wird mit der bisherigen Textauswertung abgeglichen: Fehlendes wird ergänzt,
 *     bei Scans gilt der KI-Wert, bei PDFs mit Textebene die Textauswertung. Abweichungen werden angezeigt.
 *  2. Nach der rechnerischen Prüfung (bleibt unverändert im Browser) bewertet die KI die
 *     Abweichungen und formuliert einen Prüfvermerk vor (übernommen beim Buchen).
 *
 * Ohne Anmeldung, ohne Verbindung oder bei deaktivierter KI läuft alles wie bisher.
 */
(function () {
  'use strict';
  if (typeof RPI === 'undefined' || typeof RPUI === 'undefined' || typeof RPM === 'undefined' || typeof rpParseInvPages !== 'function') return;

  const LS_TOKEN = 'pw.token';
  const LS_OFF = 'KVT_KI_OFF';
  const POLL_MS = 3000;
  const MAX_WAIT = 12 * 60_000;
  const MAX_FILE = 25 * 1024 * 1024;
  const MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

  const token = () => { try { return localStorage.getItem(LS_TOKEN); } catch (e) { return null; } };
  const h = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? undefined : Number(v));

  async function api(path, body) {
    const t = token();
    const headers = { 'Content-Type': 'application/json' };
    if (t) headers.Authorization = 'Bearer ' + t;
    const res = await fetch(path, body === undefined ? { headers, cache: 'no-store' } : { method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store' });
    let j = null; try { j = await res.json(); } catch (e) { }
    if (!res.ok) throw new Error((j && j.error) || res.statusText || ('Fehler ' + res.status));
    return j;
  }
  /** KI-Auftrag starten und auf das Ergebnis warten (der Server arbeitet im Hintergrund) */
  async function job(path, body, prog) {
    const { job: id } = await api(path, body);
    const t0 = Date.now();
    for (;;) {
      await sleep(POLL_MS);
      const j = await api('/api/ai/rechnung/job/' + encodeURIComponent(id));
      if (j.status === 'fertig') return { result: j.result, model: j.model, provider: j.provider };
      if (j.status === 'fehler') throw new Error(j.error || 'KI-Fehler');
      if (Date.now() - t0 > MAX_WAIT) throw new Error('KI antwortet nicht (Zeitüberschreitung)');
      if (prog) prog(Math.round((Date.now() - t0) / 1000));
    }
  }
  function b64(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''));
      r.onerror = () => rej(r.error);
      r.readAsDataURL(file);
    });
  }

  /* ---------------- Zustand ---------------- */
  const KI = {
    status: null,        // { enabled, provider, model } vom Server
    off: (() => { try { return localStorage.getItem(LS_OFF) === '1'; } catch (e) { return false; } })(),
    force: false,        // „Mit KI neu lesen“: auch Beilagen und bekannte Dateien lesen
    ctx: null,           // laufendes Einlesen: { list, side, ctxs }
    running: {},         // inv.id → laufende Hinweis-Anfrage
    active() { return !!(this.status && this.status.enabled && !this.off && token()); },
    async refresh() {
      if (!token()) { this.status = null; return; }
      try { this.status = await api('/api/ai/status'); } catch (e) { this.status = null; }
    },
    setOff(v) { this.off = !!v; try { v ? localStorage.setItem(LS_OFF, '1') : localStorage.removeItem(LS_OFF); } catch (e) { } UI.renderTab(); },
  };
  window.KI = KI;

  /* ---------------- 1. Rechnung lesen ---------------- */
  async function lesen(f, r, prog) {
    const ext = RPI.ext(f.name);
    const text = (r.pages || []).map((p) => `--- Seite ${p.n} ---\n` + (p.lines || []).join('\n')).join('\n');
    const dateiOk = MIME[ext] && f.size <= MAX_FILE && !['mistral', 'custom'].includes(KI.status.provider);
    const body = { name: f.name, mime: MIME[ext] || '', text };
    if (dateiOk) body.data = await b64(f);
    if (!body.data && !text.trim()) return null;
    const res = await job('/api/ai/rechnung/lesen', body, (s) => prog && prog(`KI liest die Rechnung … ${s} s`));
    return Object.assign(res.result || {}, { _model: res.model, _at: new Date().toISOString() });
  }

  /** Seite der Einlesung (Auftrag „A“ / Rechnung „R“) für eine Datei bestimmen */
  function sideOf(f) {
    const c = KI.ctx; if (!c) return null;
    const i = (c.list || []).findIndex((it) => it.file === f);
    const ctx = (c.ctxs && c.ctxs[i]) || {};
    return ctx.side || c.side;
  }

  const origFiles = RPI.files;
  RPI.files = async function (list, side, auId, ctxs) {
    if (RPI.busy) return origFiles.apply(this, arguments);
    await KI.refresh();
    KI.ctx = { list, side, ctxs };
    try { return await origFiles.apply(this, arguments); } finally { KI.ctx = null; KI.force = false; }
  };

  const origRead = RPI.read;
  RPI.read = async function (f, prog) {
    const r = await origRead.apply(this, arguments);
    try {
      if (!KI.active() || !r || !r.pages || r.xml || sideOf(f) !== 'R') return r;
      const ext = RPI.ext(f.name);
      if (!MIME[ext] && !(r.pages || []).some((p) => p.ocr)) return r;
      // reine Beilagen (Aufmaß, Regieberichte, Lieferscheine …) liest die Textauswertung
      const beil = r.pages.length && r.pages.every((pg) => RPU.beilTyp((pg.lines || []).slice(0, 7).join(' ')));
      if (beil && !KI.force) return r;
      const ki = await lesen(f, r, prog);
      if (ki) r.pages.ki = ki;
    } catch (e) {
      console.warn('KI-Lesen', e);
      r.pages.kiErr = e.message || String(e);
      toast(`KI konnte ${f.name} nicht lesen: ${e.message || e} – es gilt die normale Auswertung.`, 8000);
    }
    return r;
  };

  /** KI-Ergebnis in die Auswertung von rpParseInvPages einarbeiten */
  function merge(pi, ki, ocr) {
    const abw = [];
    const K = ki.kopf || {};
    const hdr = pi.hdr = pi.hdr || {};
    const kiHdr = {
      rnr: K.rechnungsnummer || undefined,
      datum: K.rechnungsdatum ? deToIso(K.rechnungsdatum) : undefined,
      trNr: K.teilrechnungNr ? String(K.teilrechnungNr) : undefined,
      art: K.art === 'Schlussrechnung' ? 'SR' : undefined,
      akonto: K.art === 'Akontorechnung' ? true : undefined,
      lzText: K.leistungszeitraum || undefined,
      summeNetto: num(K.summeNetto),
      nachlassPct: num(K.nachlassProzent),
      nachlass: num(K.nachlassBetrag) !== undefined ? Math.abs(num(K.nachlassBetrag)) : undefined,
      ustPct: num(K.ustProzent),
      ust: num(K.ustBetrag),
      rc: K.reverseCharge ? true : undefined,
      endsumme: num(K.endsumme),
    };
    const LBL = { rnr: 'Rechnungsnummer', datum: 'Rechnungsdatum', trNr: 'Teilrechnung Nr.', summeNetto: 'Summe netto', nachlassPct: 'Nachlass %', nachlass: 'Nachlass', ustPct: 'USt %', ust: 'USt', endsumme: 'Endsumme' };
    Object.keys(kiHdr).forEach((k) => {
      const v = kiHdr[k]; if (v === undefined) return;
      const o = hdr[k];
      if (o === undefined || o === null || o === '') { hdr[k] = v; return; }
      const diff = typeof v === 'number' ? Math.abs(Number(o) - v) > 0.005 : String(o).trim() !== String(v).trim();
      if (!diff) return;
      if (LBL[k]) abw.push({ was: LBL[k], text: typeof o === 'number' ? fmt(o) : String(o), ki: typeof v === 'number' ? fmt(v) : String(v), gilt: ocr ? 'KI' : 'Text' });
      if (ocr) hdr[k] = v;
    });
    if ((!hdr.vorr || !hdr.vorr.length) && (K.vorrechnungen || []).length) hdr.vorr = K.vorrechnungen.map((v) => ({ nr: String(v.nr || ''), betrag: Math.abs(Number(v.betrag) || 0) }));

    // Positionen
    let zaN = 0;
    const kiPos = (ki.positionen || []).map((p, i) => {
      let k = p.oz ? RPU.oz(p.oz) : '';
      if (!k && p.nachtrag) k = `${RPU.zaOf(p.nachtrag) || 'ZA' + String(p.nachtrag).replace(/\W+/g, '')}/${++zaN}`;
      if (!k) k = `KI/${i + 1}`;
      const o = { k, t: String(p.kurztext || '').slice(0, 160), e: p.einheit || '', m: num(p.menge) !== undefined ? r3(num(p.menge)) : 0, p: num(p.ep) ?? 0, gp: num(p.gp) ?? null };
      if (p.lv) o.lv = RPU.pad2 ? RPU.pad2(String(p.lv)) : String(p.lv);
      if (p.seite) o.pg = p.seite;
      if (p.nachtrag) o.g = String(p.nachtrag);
      return o;
    });
    const orig = pi.pos || [];
    if (!kiPos.length) return abw;
    const om = new Map(orig.map((p) => [p.k, p]));
    const km = new Map(kiPos.map((p) => [p.k, p]));
    const cmp = (a, b, tol) => a !== undefined && a !== null && b !== undefined && b !== null && Math.abs(Number(a) - Number(b)) > tol;
    kiPos.forEach((q) => {
      const o = om.get(q.k);
      if (!o) { abw.push({ was: 'Pos. ' + RPU.ozShow(q.k), text: '–', ki: `${fmtQ(q.m)} ${q.e} × ${fmt(q.p)} = ${fmt(q.gp ?? r2(q.m * q.p))}`, gilt: 'KI' }); return; }
      const d = [];
      if (cmp(o.m, q.m, 0.0005)) d.push(['Menge', fmtQ(o.m), fmtQ(q.m)]);
      if (cmp(o.p, q.p, 0.005)) d.push(['EP', fmt(o.p), fmt(q.p)]);
      if (cmp(o.gp, q.gp, 0.005)) d.push(['GP', fmt(o.gp), fmt(q.gp)]);
      d.forEach(([w, a, b]) => abw.push({ was: `Pos. ${RPU.ozShow(q.k)} ${w}`, text: a, ki: b, gilt: ocr ? 'KI' : 'Text' }));
      if (ocr && d.length) { o.m = q.m; o.p = q.p; if (q.gp !== null) o.gp = q.gp; }
      if (!o.e && q.e) o.e = q.e;
      if ((!o.t || o.t.length < 4) && q.t) o.t = q.t;
    });
    orig.filter((o) => !km.has(o.k)).forEach((o) => abw.push({ was: 'Pos. ' + RPU.ozShow(o.k), text: `${fmtQ(o.m)} ${o.e || ''} × ${fmt(o.p)}`, ki: '–', gilt: 'Text' }));
    if (!orig.length || ocr) {
      // KI-Reihenfolge, Fundstellen (Seite/Zeile) aus der Textauswertung übernehmen
      pi.pos = kiPos.map((q) => { const o = om.get(q.k); return o ? Object.assign({}, q, o, ocr ? { m: q.m, p: q.p, gp: q.gp } : {}) : q; })
        .concat(orig.filter((o) => !km.has(o.k)));
    } else {
      kiPos.filter((q) => !om.has(q.k)).forEach((q) => orig.push(q));
    }
    return abw;
  }

  const origParse = window.rpParseInvPages;
  window.rpParseInvPages = function (pages, fileName) {
    const pi = origParse.apply(this, arguments);
    if (pages && pages.ki) {
      try { pages.ki._abw = merge(pi, pages.ki, pages.some((p) => p.ocr)); }
      catch (e) { console.warn('KI-Abgleich', e); }
    }
    return pi;
  };

  const origAddInv = RPI.addInv;
  RPI.addInv = function (r, it, auId, ctx) {
    const id = origAddInv.apply(this, arguments);
    const ki = r && r.pages && r.pages.ki;
    if (id && (ki || (r.pages && r.pages.kiErr))) {
      const inv = RPD.inv(id);
      const doc = inv && (inv.docs || []).find((d) => d.name === it.file.name);
      if (doc) {
        doc.ki = ki
          ? { at: ki._at, model: ki._model, formal: ki.formal || [], unsicher: ki.unsicher || [], abw: ki._abw || [], n: (ki.positionen || []).length }
          : { at: new Date().toISOString(), error: r.pages.kiErr };
        // Originaldatei aufheben, damit „Mit KI neu lesen“ ohne erneutes Einlesen geht
        if (ki && RPS.ok && MIME[RPI.ext(it.file.name)]) RPS.set('file:' + doc.id, it.file);
      }
      if (inv) delete inv.ki;   // Hinweise neu erstellen
    }
    return id;
  };

  /* ---------------- 2. Hinweise und Prüfvermerk ---------------- */
  // neue Hinweise nur bei geänderten Unterlagen (Korrekturen von Hand lösen keine neue KI-Anfrage aus → „Hinweise neu“)
  const sig = (inv) => (inv.docs || []).map((d) => d.id).join(',');

  function daten(inv, C) {
    const a = auById(inv.auftragId) || {};
    const h = RPM.hdr(inv);
    const row = (r) => ({
      oz: RPU.ozShow(r.k), kurztext: r.t, eh: r.e, menge: r.m, ep: r.epR, gp: r.gpR, gpGeprueft: r.gpA, status: r.lvl,
      meldungen: (r.msgs || []).map((m) => m.t),
      auftrag: r.ord ? { kurztext: r.ord.t, eh: r.ord.e, menge: r.ord.m, ep: r.ord.p, nachtrag: r.ord.za || null } : null,
    });
    const auff = C.rows.filter((r) => ['warn', 'err'].includes(r.lvl) || Math.abs(r.gpA - r.gpR) > 0.005);
    return {
      auftrag: { anr: a.anr, titel: a.titel, auftragnehmer: a.firma || '', uidAuftragnehmer: a.uid || '', vertragsart: a.vertragsart, nachlassProzent: a.nachlass },
      rechnung: { bezeichnung: inv.bez, art: inv.art, nummerAN: inv.extNr || h.rnr || '', datum: inv.datum || h.datum || '', reverseCharge: !!h.rc, ustProzent: h.ustPct, endsumme: h.endsumme },
      summen: { gestelltNetto: C.T.gestellt, geprueftNetto: C.T.geprueft, kuerzungNetto: C.T.kuerz, nachlassRechnung: C.T.nlRe, nachlassVertrag: C.T.nlVt, positionen: C.rows.length, fehler: C.st.err, hinweise: C.st.warn },
      konditionen: (C.kond || []).filter((k) => ['warn', 'err'].includes(k.lvl)).map((k) => ({ was: k.lbl, rechnung: k.re, vertrag: k.vt, stufe: k.lvl, text: k.t })),
      formaleBefunde: (inv.docs || []).flatMap((d) => (d.ki && d.ki.formal) || []).filter((f) => f.stufe !== 'ok'),
      auffaelligePositionen: auff.slice(0, 250).map(row),
      allePositionen: C.rows.length <= 600 ? C.rows.map((r) => ({ oz: RPU.ozShow(r.k), kurztext: r.t, gp: r.gpR, nachtrag: r.za || null })) : undefined,
      nachtraege: (P.nachtraege || []).filter((n) => n.auftragId === inv.auftragId).map((n) => ({ nr: n.nr, titel: n.titel, typ: n.typ, status: n.status, beauftragt: n.beauftragt, prognose: n.prognose })),
    };
  }

  async function hinweise(inv, C) {
    const s = sig(inv);
    if (KI.running[inv.id]) return;
    KI.running[inv.id] = true;
    inv.ki = { sig: s, status: 'laeuft', at: new Date().toISOString() };
    try {
      const res = await job('/api/ai/rechnung/hinweise', { daten: daten(inv, C) });
      const r = res.result || {};
      const cur = RPD.inv(inv.id); if (!cur) return;
      cur.ki = { sig: s, status: 'fertig', at: new Date().toISOString(), model: res.model, hinweise: r.hinweise || [], vermerk: String(r.pruefvermerk || '').trim(), useVermerk: true, done: {} };
      RPD.touch(`KI-Hinweise zu ${cur.bez}`, true);
    } catch (e) {
      const cur = RPD.inv(inv.id); if (cur) cur.ki = { sig: s, status: 'fehler', error: e.message || String(e), at: new Date().toISOString() };
    } finally {
      delete KI.running[inv.id];
      if (typeof UI !== 'undefined' && UI.tab === 'rp') UI.renderTab();
    }
  }

  /* ---------------- Anzeige ---------------- */
  const LV = { fehler: 'bad', warnung: 'warn', hinweis: 'info', ok: 'ok' };
  const ICO = { fehler: 'circle-xmark', warnung: 'triangle-exclamation', hinweis: 'circle-info', ok: 'circle-check' };

  function card(inv, C) {
    const locked = inv.status === 'gebucht';
    const docs = (inv.docs || []).filter((d) => d.ki);
    const st = KI.status;
    if (!st || !st.enabled || !token()) {
      if (!docs.length && !inv.ki) return '';
    }
    const k = inv.ki;
    const head = `<div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5 mb-3">
      <h2 class="text-sm font-bold uppercase tracking-wide text-skop-600 flex items-center gap-2">${ico('wand-magic-sparkles')} KI-Prüfung</h2>
      <div class="flex flex-wrap gap-2 no-print">
        ${!locked && KI.active() ? `<button class="${CL.GRY}" onclick="KI.neuLesen('${inv.id}')">${ico('rotate')} Mit KI neu lesen</button>` : ''}
        ${!locked && KI.active() && k && k.status !== 'laeuft' ? `<button class="${CL.GRY}" onclick="KI.neuHinweise('${inv.id}')">${ico('arrows-rotate')} Hinweise neu</button>` : ''}
        ${st && st.enabled && token() ? `<label class="text-xs text-slate-600 flex items-center gap-1.5"><input type="checkbox" ${KI.off ? '' : 'checked'} onchange="KI.setOff(!this.checked)"> KI in diesem Browser verwenden</label>` : ''}
      </div></div>`;
    let body = '';
    // Lesen
    docs.forEach((d) => {
      const x = d.ki;
      if (x.error) { body += `<div class="al warn"><span class="ic">${ico('triangle-exclamation')}</span><span><b>${h(d.name)}</b>: KI-Lesen fehlgeschlagen (${h(x.error)}) – normale Auswertung.</span></div>`; return; }
      const f = (x.formal || []);
      const abw = x.abw || [];
      body += `<div class="text-xs text-slate-700 mt-2"><b>${h(d.name)}</b> · von der KI gelesen (${x.n} Position(en)${x.model ? ', ' + h(x.model) : ''})${abw.length ? ` · <b>${abw.length} Abweichung(en) zur Textauswertung</b>` : ' · deckt sich mit der Textauswertung'}</div>`;
      f.forEach((b) => { body += `<div class="al ${LV[b.stufe] || 'info'}"><span class="ic">${ico(ICO[b.stufe] || 'circle-info')}</span><span>§ 11 UStG / Form: ${h(b.text)}</span></div>`; });
      (x.unsicher || []).forEach((u) => { body += `<div class="al info"><span class="ic">${ico('eye')}</span><span>Schlecht lesbar: ${h(u)}</span></div>`; });
      if (abw.length) {
        body += `<details class="text-xs mt-1"><summary class="cursor-pointer text-skop-700">Abweichungen KI ↔ Textauswertung anzeigen</summary><table class="w-full text-xs mt-1"><tr class="${CL.THR}"><th class="${CL.TH}">Angabe</th><th class="${CL.THN}">Textauswertung</th><th class="${CL.THN}">KI</th><th class="${CL.TH}">übernommen</th></tr>
          ${abw.map((a) => `<tr class="border-b border-slate-100"><td class="px-2 py-1">${h(a.was)}</td><td class="px-2 py-1 text-right">${h(a.text)}</td><td class="px-2 py-1 text-right">${h(a.ki)}</td><td class="px-2 py-1">${a.gilt === 'KI' ? 'KI' : 'Text'}</td></tr>`).join('')}</table></details>`;
      }
    });
    // Hinweise
    if (k && k.status === 'laeuft') body += `<div class="al info mt-2"><span class="ic">${ico('spinner', 'fa-spin')}</span><span>Die KI bewertet die Prüfergebnisse …</span></div>`;
    else if (k && k.status === 'fehler') body += `<div class="al warn mt-2"><span class="ic">${ico('triangle-exclamation')}</span><span>KI-Hinweise nicht möglich: ${h(k.error)}</span></div>`;
    else if (k && k.status === 'fertig') {
      const list = k.hinweise || [];
      body += `<div class="text-xs font-bold text-slate-700 mt-3 mb-1">Fachliche Hinweise der KI (${list.length})${k.model ? ` <span class="font-normal text-slate-500">· ${h(k.model)}</span>` : ''}</div>`;
      if (!list.length) body += `<div class="al ok"><span class="ic">${ico('circle-check')}</span><span>Keine zusätzlichen Auffälligkeiten.</span></div>`;
      list.forEach((x, i) => {
        const done = k.done && k.done[i];
        body += `<div class="al ${done ? 'ok' : (LV[x.stufe] || 'info')}" style="${done ? 'opacity:.6' : ''}"><span class="ic">${ico(done ? 'circle-check' : (ICO[x.stufe] || 'circle-info'))}</span><span class="flex-1">${x.oz ? `<b>${h(x.oz)}</b> · ` : ''}${h(x.text)}</span>
          ${locked ? '' : `<label class="no-print text-[11px] whitespace-nowrap ml-2"><input type="checkbox" ${done ? 'checked' : ''} onchange="KI.erledigt('${inv.id}',${i},this.checked)"> erledigt</label>`}</div>`;
      });
      if (k.vermerk) {
        body += `<div class="text-xs font-bold text-slate-700 mt-3 mb-1">Prüfvermerk (Vorschlag der KI)</div>
          <div class="text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg p-2.5 whitespace-pre-wrap">${h(k.vermerk)}</div>
          ${locked ? '' : `<label class="no-print text-xs text-slate-600 flex items-center gap-1.5 mt-1.5"><input type="checkbox" ${k.useVermerk !== false ? 'checked' : ''} onchange="KI.useVermerk('${inv.id}',this.checked)"> beim Buchen als Bemerkung übernehmen (sonst automatischer Kurzvermerk)</label>`}`;
      }
    } else if (!locked && KI.active()) body += `<div class="text-xs text-slate-500 mt-2">${ico('spinner', 'fa-spin')} KI-Hinweise werden vorbereitet …</div>`;
    if (!body) body = `<div class="text-xs text-slate-500">Die KI ist ${KI.off ? 'in diesem Browser ausgeschaltet' : 'nicht aktiv'}.</div>`;
    return `<div class="${CL.CARD} mb-4" id="kiCard">${head}${body}<div class="text-[11px] text-slate-400 mt-3">KI-Ergebnisse sind Vorschläge und vor der Freigabe zu kontrollieren. Die rechnerische Prüfung darunter ist davon unabhängig.</div></div>`;
  }

  const origResult = RPUI.result;
  RPUI.result = function (inv) {
    const html = origResult.apply(this, arguments);
    try {
      const C = RPM.check(inv);
      const locked = inv.status === 'gebucht';
      const k = inv.ki;
      const stale = k && k.status === 'laeuft' && !KI.running[inv.id];   // nach Neuladen der Seite
      if (!locked && KI.active() && C.rows.length && !KI.running[inv.id] && (!k || k.sig !== sig(inv) || stale)) setTimeout(() => hinweise(inv, C), 0);
      return card(inv, C) + html;
    } catch (e) { console.warn('KI-Anzeige', e); return html; }
  };

  // Prüfvermerk beim Buchen / Rechnungsbuch
  const origVermerk = RPA.vermerk;
  RPA.vermerk = function (C, inv) {
    const k = inv && inv.ki;
    if (k && k.status === 'fertig' && k.vermerk && k.useVermerk !== false && k.sig === sig(inv)) return k.vermerk;
    return origVermerk.apply(this, arguments);
  };

  /* ---------------- Aktionen ---------------- */
  KI.erledigt = function (invId, i, v) { const inv = RPD.inv(invId); if (!inv || !inv.ki) return; inv.ki.done = inv.ki.done || {}; if (v) inv.ki.done[i] = true; else delete inv.ki.done[i]; RPD.touch('', true); UI.renderTab(); };
  KI.useVermerk = function (invId, v) { const inv = RPD.inv(invId); if (!inv || !inv.ki) return; inv.ki.useVermerk = !!v; RPD.touch('', true); };
  KI.neuHinweise = function (invId) { const inv = RPD.inv(invId); if (!inv) return; delete inv.ki; UI.renderTab(); };
  KI.neuLesen = async function (invId) {
    const inv = RPD.inv(invId); if (!inv) return;
    await KI.refresh();
    if (!KI.active()) { toast('Die KI ist nicht aktiv (Einstellungen → KI).'); return; }
    const docs = (inv.docs || []).filter((d) => MIME[RPI.ext(d.name)] && d.kind !== 'BEIL');
    if (!docs.length) { toast('Keine Rechnungs-PDF in dieser Prüfung.'); return; }
    const list = [], miss = [];
    for (const d of docs) {
      let f = null; try { f = RPS.ok ? await RPS.get('file:' + d.id) : null; } catch (e) { }
      if (f) list.push({ file: f instanceof File ? f : new File([f], d.name, { type: MIME[RPI.ext(d.name)] }), path: d.path || d.name }); else miss.push(d.name);
    }
    if (miss.length) toast(`Originaldatei nicht gespeichert: ${miss.join(', ')} – bitte diese Datei(en) erneut einlesen.`, 8000);
    if (!list.length) return;
    KI.force = true;
    await RPI.files(list, 'R', inv.auftragId, list.map(() => ({ invId: inv.id })));
    UI.renderTab();
  };

  KI.refresh().then(() => { if (KI.status && typeof UI !== 'undefined' && UI.tab === 'rp') UI.renderTab(); });
})();
