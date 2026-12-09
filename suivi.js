/**
 * OUIDROP Mailer - Onglet "Suivi des envois".
 * Tickets dont au moins un mail a un statut, sur une plage de dates, avec détection des mails manquants :
 * si l'Email 1 est envoyé, l'Email 2 puis l'Email 3 doivent l'être aussi.
 */
(function () {
  'use strict';

  var App = window.App;
  var $ = App.$, esc = App.esc, icon = App.icon, state = App.state;
  var SLOTS = ['Email 1', 'Email 2', 'Email 3'];
  var DAY = 86400000;

  var view = { mode: 'week', anchor: startOfDay(new Date()), from: null, to: null };
  var data = { key: '', tickets: [], truncated: false, loading: false, error: '' };
  var filters = { person: '', site: '', search: '', anomalies: false };
  var requestSeq = 0;

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  }

  function startOfDay(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function endOfDay(d) { var x = new Date(d); x.setHours(23, 59, 59, 999); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function isoDate(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fromIso(s) { var p = String(s).split('-'); return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]) : null; }

  /** Plage [from, to] en heure locale selon le mode. */
  function range() {
    var a = view.anchor, from, to;
    if (view.mode === 'day') { from = startOfDay(a); to = endOfDay(a); }
    else if (view.mode === 'week') {
      var offset = (a.getDay() + 6) % 7; // lundi = 0
      from = startOfDay(addDays(a, -offset)); to = endOfDay(addDays(from, 6));
    } else if (view.mode === 'month') {
      from = new Date(a.getFullYear(), a.getMonth(), 1); to = endOfDay(new Date(a.getFullYear(), a.getMonth() + 1, 0));
    } else {
      from = startOfDay(view.from || a); to = endOfDay(view.to || view.from || a);
      if (to < from) to = endOfDay(from);
    }
    return { from: from, to: to };
  }

  function fmt(d, opts) { return new Intl.DateTimeFormat('fr-FR', opts).format(d); }

  function label() {
    var r = range();
    if (view.mode === 'day') return fmt(r.from, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (view.mode === 'month') return fmt(r.from, { month: 'long', year: 'numeric' });
    return 'Du ' + fmt(r.from, { day: 'numeric', month: 'short' }) + ' au ' + fmt(r.to, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function shift(dir) {
    var a = view.anchor;
    if (view.mode === 'day') view.anchor = addDays(a, dir);
    else if (view.mode === 'week') view.anchor = addDays(a, 7 * dir);
    else if (view.mode === 'month') view.anchor = new Date(a.getFullYear(), a.getMonth() + dir, 1);
    else {
      var r = range(), span = Math.round((startOfDay(r.to) - startOfDay(r.from)) / DAY) + 1;
      view.from = addDays(r.from, dir * span); view.to = addDays(r.to, dir * span);
    }
  }

  /* ---------- Analyse des envois ---------- */

  function statusKind(raw) {
    var s = norm(raw);
    if (!s) return 'none';
    if (s === 'envoye') return 'sent';
    if (s.indexOf('erreur') !== -1) return 'error';
    return 'pending';
  }

  function analyse(t) {
    var k = {};
    SLOTS.forEach(function (s) { k[s] = statusKind(t.statuses[s]); });
    var problems = [];
    var sent1 = k['Email 1'] === 'sent', sent2 = k['Email 2'] === 'sent', sent3 = k['Email 3'] === 'sent';
    if (sent1 && !sent2) problems.push('Email 2 manquant');
    if ((sent1 || sent2) && !sent3) problems.push('Email 3 manquant');
    if (sent2 && !sent1) problems.push('Email 1 non envoyé');
    SLOTS.forEach(function (s, i) { if (k[s] === 'error') problems.push('Erreur d’envoi Email ' + (i + 1)); });
    return { kinds: k, problems: problems, missing: problems.some(function (p) { return /manquant|non envoyé/.test(p); }) };
  }

  /* ---------- Chargement ---------- */

  async function load(force) {
    var r = range();
    var key = r.from.toISOString() + '|' + r.to.toISOString();
    if (!force && key === data.key && !data.error) return render();
    var seq = ++requestSeq;
    data.loading = true; data.error = ''; data.key = key;
    render();
    try {
      var res = await App.api('fetchSentTickets', { from: r.from.toISOString(), to: r.to.toISOString() });
      if (seq !== requestSeq) return;
      data.tickets = (res.tickets || []).map(function (t) { return { t: t, a: analyse(t) }; })
        .sort(function (x, y) { return String(y.t.lastEdited).localeCompare(String(x.t.lastEdited)); });
      data.truncated = !!res.truncated;
    } catch (err) {
      if (seq !== requestSeq) return;
      data.tickets = []; data.error = err.message; data.key = '';
    }
    data.loading = false;
    render();
  }

  /* ---------- Rendu ---------- */

  function people() {
    var set = {};
    data.tickets.forEach(function (x) { x.t.personnes.forEach(function (p) { set[p] = true; }); });
    return Object.keys(set).sort(function (a, b) { return a.localeCompare(b, 'fr'); });
  }

  function sites() {
    var set = {};
    data.tickets.forEach(function (x) { if (x.t.siteId) set[x.t.siteId] = App.machineName(x.t.siteId) || x.t.siteId; });
    return Object.keys(set).map(function (id) { return { id: id, name: set[id] }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'fr'); });
  }

  function fillFilters() {
    var ps = people(), p = $('#sv-person');
    p.innerHTML = '<option value="">Toutes les personnes</option><option value="__none">Sans personne</option>' +
      ps.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + '</option>'; }).join('');
    if (filters.person && filters.person !== '__none' && ps.indexOf(filters.person) === -1) filters.person = '';
    p.value = filters.person;
    var ss = sites(), s = $('#sv-site');
    s.innerHTML = '<option value="">Tous les sites</option>' + ss.map(function (x) {
      return '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>';
    }).join('');
    if (filters.site && !ss.some(function (x) { return x.id === filters.site; })) filters.site = '';
    s.value = filters.site;
  }

  function visible() {
    var q = norm(filters.search);
    return data.tickets.filter(function (x) {
      var t = x.t;
      if (filters.person === '__none' ? t.personnes.length : filters.person && t.personnes.indexOf(filters.person) === -1) return false;
      if (filters.site && t.siteId !== filters.site) return false;
      if (filters.anomalies && !x.a.problems.length) return false;
      if (q && norm([t.shortId, t.number, App.machineName(t.siteId), t.personnes.join(' ')].join(' ')).indexOf(q) === -1) return false;
      return true;
    });
  }

  var KIND_LABEL = { sent: 'Envoyé', error: 'Erreur', pending: '', none: '—' };

  function slotBadge(kind, raw) {
    var text = kind === 'pending' ? String(raw) : KIND_LABEL[kind];
    return '<span class="sv-st sv-' + kind + '">' + (kind === 'sent' ? icon('check') : kind === 'error' ? icon('alert') : '') + esc(text) + '</span>';
  }

  function render() {
    var r = range();
    $('#sv-label').textContent = label();
    $('#sv-custom').hidden = view.mode !== 'custom';
    $('#sv-from').value = isoDate(r.from); $('#sv-to').value = isoDate(r.to);
    Array.prototype.forEach.call(document.querySelectorAll('#sv-range [data-range]'), function (b) {
      b.classList.toggle('active', b.dataset.range === view.mode);
    });
    var list = $('#sv-list');
    if (data.loading) { $('#sv-summary').textContent = 'Chargement…'; list.innerHTML = '<p class="muted">Chargement depuis Notion…</p>'; return; }
    if (data.error) {
      $('#sv-summary').textContent = '';
      list.innerHTML = '<div class="alert alert-red">' + icon('alert') + '<span>Chargement impossible : ' + esc(data.error) + '</span></div>';
      return;
    }
    fillFilters();
    var rows = visible();
    var missing = data.tickets.filter(function (x) { return x.a.problems.length; }).length;
    var badge = $('#suivi-count');
    badge.hidden = !missing; badge.textContent = missing;
    $('#sv-summary').innerHTML = rows.length + ' ticket' + (rows.length > 1 ? 's' : '') + ' affiché' + (rows.length > 1 ? 's' : '') + ' sur ' + data.tickets.length +
      ' · <strong>' + missing + '</strong> avec mail manquant ou en erreur' +
      (data.truncated ? ' · <span class="sv-warn">liste tronquée : réduisez la plage</span>' : '');
    if (!rows.length) { list.innerHTML = '<p class="muted">Aucun ticket avec mail envoyé sur cette période.</p>'; return; }
    list.innerHTML = '<div class="table-wrap"><table class="sv-table"><thead><tr><th>Ticket</th><th>Site</th><th>Personne</th>' +
      '<th>Email 1</th><th>Email 2</th><th>Email 3</th><th>Dernière modif.</th><th>Contrôle</th></tr></thead><tbody>' +
      rows.map(function (x) {
        var t = x.t, a = x.a;
        return '<tr class="' + (a.problems.length ? 'sv-bad' : '') + '">' +
          '<td data-label="Ticket"><button type="button" class="link" data-open="' + esc(t.id) + '">' + esc(t.shortId || t.number || 'Ticket') + '</button></td>' +
          '<td data-label="Site">' + esc(App.machineName(t.siteId) || '—') + '</td>' +
          '<td data-label="Personne">' + (t.personnes.map(function (n) { return '<span class="badge">' + esc(n) + '</span>'; }).join(' ') || '<span class="muted">—</span>') + '</td>' +
          SLOTS.map(function (s) { return '<td data-label="' + s + '">' + slotBadge(a.kinds[s], t.statuses[s]) + '</td>'; }).join('') +
          '<td data-label="Dernière modif.">' + esc(fmt(new Date(t.lastEdited), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })) + '</td>' +
          '<td data-label="Contrôle">' + (a.problems.length
            ? a.problems.map(function (p) { return '<span class="badge badge-red">' + esc(p) + '</span>'; }).join(' ')
            : '<span class="sv-ok">' + icon('check') + 'Complet</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* ---------- Événements ---------- */

  function init() {
    $('#sv-range').addEventListener('click', function (e) {
      var b = e.target.closest('[data-range]');
      if (!b) return;
      var r = range();
      view.mode = b.dataset.range;
      if (view.mode === 'custom') { view.from = r.from; view.to = r.to; }
      load();
    });
    $('#sv-prev').addEventListener('click', function () { shift(-1); load(); });
    $('#sv-next').addEventListener('click', function () { shift(1); load(); });
    $('#sv-today').addEventListener('click', function () { view.anchor = startOfDay(new Date()); if (view.mode === 'custom') view.mode = 'week'; load(); });
    $('#sv-refresh').addEventListener('click', function () { load(true); });
    var custom = function () {
      var f = fromIso($('#sv-from').value), t = fromIso($('#sv-to').value);
      if (!f || !t) return;
      view.mode = 'custom'; view.from = f; view.to = t < f ? f : t;
      load();
    };
    $('#sv-from').addEventListener('change', custom);
    $('#sv-to').addEventListener('change', custom);
    $('#sv-person').addEventListener('change', function (e) { filters.person = e.target.value; render(); });
    $('#sv-site').addEventListener('change', function (e) { filters.site = e.target.value; render(); });
    $('#sv-search').addEventListener('input', function (e) { filters.search = e.target.value; render(); });
    $('#sv-anomalies').addEventListener('change', function (e) { filters.anomalies = e.target.checked; render(); });
    $('#sv-list').addEventListener('click', function (e) {
      var b = e.target.closest('[data-open]');
      if (!b) return;
      App.showTab('mail');
      App.loadTicket(b.dataset.open);
    });
    App.on('tab', function (name) { if (name === 'suivi') load(); });
    App.on('reference:updated', function () { if (state.tab === 'suivi' && !data.loading && data.key) render(); });
    render();
  }

  App.on('ready', init);
})();
