/**
 * OUIDROP Mailer - Annuaire : sous-onglet "Ménage".
 * Repère les contacts inactifs, incomplets ou erronés et permet de les corriger sur place.
 */
(function () {
  'use strict';

  var App = window.App;
  var $ = App.$, $$ = App.$$, esc = App.esc, icon = App.icon, state = App.state;

  var IGNORE_KEY = 'ouidrop_cleanup_ignored';
  var MONTH = 30.44 * 24 * 3600 * 1000;
  var EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
  var ISSUES = [
    { id: 'stale', label: 'Inactif', tone: 'orange' },
    { id: 'noemail', label: 'Sans e-mail', tone: 'red' },
    { id: 'bademail', label: 'E-mail invalide', tone: 'red' },
    { id: 'nophone', label: 'Sans téléphone', tone: 'orange' },
    { id: 'badphone', label: 'Téléphone invalide', tone: 'red' },
    { id: 'incoherent', label: 'Envoi coché sans e-mail', tone: 'red' },
    { id: 'duplicate', label: 'Doublon', tone: 'orange' },
    { id: 'nomachine', label: 'Sans machine', tone: 'orange' },
    { id: 'unused', label: 'Jamais destinataire', tone: 'orange' },
    { id: 'nofunction', label: 'Sans fonction', tone: 'orange' }
  ];

  var selected = [];
  var view = 'list';

  /* ---------- Outils ---------- */

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function readIgnored() {
    try { return JSON.parse(localStorage.getItem(IGNORE_KEY)) || {}; } catch (e) { return {}; }
  }

  function writeIgnored(map) {
    try { localStorage.setItem(IGNORE_KEY, JSON.stringify(map)); } catch (e) { /* indisponible */ }
  }

  /** 'ok' | 'empty' | 'bad' : numéros français (10 chiffres, +33) ou internationaux. */
  function phoneStatus(raw) {
    var s = String(raw || '').trim();
    if (!s) return 'empty';
    var d = s.replace(/[\s.\-()\/]/g, '');
    if (!/^(\+|00)?\d+$/.test(d)) return 'bad';
    if (/^0[1-9]\d{8}$/.test(d) || /^(\+|00)33[1-9]\d{8}$/.test(d)) return 'ok';
    if (/^0\d/.test(d) || /^(\+|00)33/.test(d)) return 'bad';
    return /^(\+|00)\d{8,15}$/.test(d) ? 'ok' : 'bad';
  }

  function age(c) {
    var t = Date.parse(c.lastEdited);
    return isNaN(t) ? null : Date.now() - t;
  }

  function relative(c) {
    var ms = age(c);
    if (ms === null) return '—';
    var months = Math.floor(ms / MONTH);
    var when = new Date(c.lastEdited).toLocaleDateString('fr-FR');
    if (months < 1) return 'ce mois-ci (' + when + ')';
    if (months < 24) return 'il y a ' + months + ' mois (' + when + ')';
    return 'il y a ' + Math.floor(months / 12) + ' ans (' + when + ')';
  }

  /* ---------- Analyse ---------- */

  function analyze() {
    var months = Number($('#cl-age').value) || 12;
    var ignored = readIgnored();
    var byEmail = {}, byName = {};
    state.ref.annuaire.forEach(function (c) {
      var e = c.email.toLowerCase(), n = norm(c.name);
      if (e) (byEmail[e] = byEmail[e] || []).push(c.id);
      if (n) (byName[n] = byName[n] || []).push(c.id);
    });

    return state.ref.annuaire.map(function (c) {
      var found = [];
      var ms = age(c);
      var keptAt = ignored[c.id];
      var kept = keptAt && Date.now() - keptAt < 12 * MONTH && keptAt > Date.parse(c.lastEdited || 0);
      if (ms !== null && ms > months * MONTH && !kept) found.push('stale');
      if (!c.email) found.push('noemail');
      else if (!EMAIL_RE.test(c.email)) found.push('bademail');
      var phone = phoneStatus(c.telephone);
      if (phone === 'empty') found.push('nophone');
      if (phone === 'bad') found.push('badphone');
      if (!c.email && (c.email1 || c.email2 || c.email3 || c.ccInterne)) found.push('incoherent');
      if ((c.email && byEmail[c.email.toLowerCase()].length > 1) || (norm(c.name) && byName[norm(c.name)].length > 1)) found.push('duplicate');
      if (!c.droppers.length && !c.ccInterne) found.push('nomachine');
      if (c.email && !c.email1 && !c.email2 && !c.email3 && !c.ccInterne) found.push('unused');
      if (!String(c.fonction).trim()) found.push('nofunction');
      return { contact: c, issues: found };
    }).filter(function (x) { return x.issues.length; });
  }

  /* ---------- Rendu ---------- */

  function render() {
    if (!$('#cl-body')) return;
    var all = analyze();
    var counts = {};
    all.forEach(function (x) { x.issues.forEach(function (i) { counts[i] = (counts[i] || 0) + 1; }); });

    var badge = $('#clean-count');
    badge.hidden = !all.length;
    badge.textContent = all.length;

    $('#cl-issues').innerHTML = ISSUES.map(function (i) {
      return '<button type="button" class="pill" data-issue="' + i.id + '" aria-pressed="' + (selected.indexOf(i.id) !== -1) + '">' +
        esc(i.label) + ' (' + (counts[i.id] || 0) + ')</button>';
    }).join('');

    var list = all.filter(function (x) {
      return !selected.length || x.issues.some(function (i) { return selected.indexOf(i) !== -1; });
    }).sort(function (a, b) { return b.issues.length - a.issues.length || a.contact.name.localeCompare(b.contact.name, 'fr'); });

    $('#cl-summary').textContent = list.length + ' contact(s) à examiner sur ' + state.ref.annuaire.length + '.';
    $('#cl-body').innerHTML = list.map(row).join('') ||
      '<tr><td colspan="6" class="muted">Rien à nettoyer avec ces critères.</td></tr>';
  }

  function row(x) {
    var c = x.contact;
    var tags = x.issues.map(function (id) {
      var i = ISSUES.filter(function (k) { return k.id === id; })[0];
      return '<span class="badge badge-' + i.tone + '">' + esc(i.label) + '</span>';
    }).join('');
    var badEmail = x.issues.indexOf('bademail') !== -1, badPhone = x.issues.indexOf('badphone') !== -1;
    return '<tr data-id="' + esc(c.id) + '">' +
      '<td><strong>' + esc(c.name) + '</strong><div class="muted">' + esc(c.fonction) + '</div></td>' +
      '<td><div class="pills">' + tags + '</div></td>' +
      '<td><input type="email" data-save="email" aria-label="E-mail de ' + esc(c.name) + '" value="' + esc(c.email) + '" placeholder="adresse@domaine.fr"' + (badEmail ? ' class="invalid"' : '') + '></td>' +
      '<td><input type="tel" data-save="telephone" aria-label="Téléphone de ' + esc(c.name) + '" value="' + esc(c.telephone) + '" placeholder="06 12 34 56 78"' + (badPhone ? ' class="invalid"' : '') + '></td>' +
      '<td>' + esc(relative(c)) + '</td>' +
      '<td><div class="row-actions">' +
        '<button type="button" class="btn btn-sm" data-act="edit">' + icon('pencil') + ' Modifier</button>' +
        (x.issues.indexOf('stale') !== -1 ? '<button type="button" class="btn btn-sm" data-act="keep" title="Masquer pour 12 mois sur cet appareil">' + icon('eye-off') + ' Conserver</button>' : '') +
        '<button type="button" class="btn btn-sm btn-danger" data-act="archive">' + icon('archive') + ' Archiver</button>' +
      '</div></td></tr>';
  }

  function showView(name) {
    view = name;
    $$('.subtabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === name); });
    $('#dir-view-list').hidden = name !== 'list';
    $('#dir-view-clean').hidden = name !== 'clean';
    if (name === 'clean') render();
  }

  /* ---------- Actions ---------- */

  function contact(id) {
    return state.ref.annuaire.filter(function (c) { return c.id === id; })[0];
  }

  async function saveInline(input) {
    var id = input.closest('tr').dataset.id, kind = input.dataset.save, c = contact(id);
    var value = input.value.trim();
    if (!c || value === String(c[kind] || '')) return;
    if (kind === 'email' && value && !EMAIL_RE.test(value)) {
      input.classList.add('invalid');
      return App.toast('Adresse e-mail invalide.', 'error');
    }
    if (kind === 'telephone' && phoneStatus(value) === 'bad') {
      input.classList.add('invalid');
      return App.toast('Numéro invalide : 10 chiffres (06 12 34 56 78) ou format international (+33 6 12 34 56 78).', 'error');
    }
    var fields = {};
    fields[kind] = value;
    if (kind === 'email' && !value) {
      ['email1', 'email2', 'email3', 'ccInterne'].forEach(function (k) { if (c[k]) fields[k] = false; });
    }
    input.disabled = true;
    try {
      var saved = await App.api('updateContact', { contactId: id, fields: fields });
      App.upsert('annuaire', saved);
      App.toast(c.name + ' : ' + (kind === 'email' ? 'e-mail' : 'téléphone') + ' enregistré.', 'success');
    } catch (err) {
      input.disabled = false;
      input.value = c[kind] || '';
      App.toast('Enregistrement impossible : ' + err.message, 'error');
    }
  }

  async function archive(id) {
    var c = contact(id);
    if (!c || !window.confirm('Archiver « ' + c.name + ' » ?\n\nLe contact part dans la corbeille de Notion (récupérable) et disparaît de l\'annuaire.')) return;
    try {
      await App.api('archiveContact', { contactId: id });
      App.remove('annuaire', id);
      App.toast(c.name + ' archivé.', 'success');
    } catch (err) {
      App.toast('Archivage impossible : ' + err.message, 'error');
    }
  }

  function bind() {
    $('.subtabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-view]');
      if (b) showView(b.dataset.view);
    });
    $('#cl-age').addEventListener('change', render);
    $('#cl-reset').addEventListener('click', function () { selected = []; render(); });
    $('#cl-issues').addEventListener('click', function (e) {
      var pill = e.target.closest('[data-issue]');
      if (!pill) return;
      var i = selected.indexOf(pill.dataset.issue);
      if (i === -1) selected.push(pill.dataset.issue); else selected.splice(i, 1);
      render();
    });
    $('#cl-body').addEventListener('change', function (e) {
      var input = e.target.closest('[data-save]');
      if (input) saveInline(input);
    });
    $('#cl-body').addEventListener('click', function (e) {
      var button = e.target.closest('[data-act]');
      if (!button) return;
      var id = button.closest('tr').dataset.id, c = contact(id);
      if (!c) return;
      if (button.dataset.act === 'edit') App.openContact(c);
      if (button.dataset.act === 'archive') archive(id);
      if (button.dataset.act === 'keep') {
        var map = readIgnored();
        map[id] = Date.now();
        writeIgnored(map);
        render();
      }
    });
  }

  App.on('ready', bind);
  App.on('reference:updated', function () { render(); });
})();
