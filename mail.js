/**
 * OUIDROP Mailer - Onglet "Préparation & Envoi Mail".
 */
(function () {
  'use strict';

  var App = window.App;
  var $ = App.$, $$ = App.$$, esc = App.esc, state = App.state;

  var SLOTS = ['Email 1', 'Email 2', 'Email 3'];
  var IMPACTS = ['Station bloquée', 'Côté bloqué', 'Température Fresh', 'Température Freeze'];
  var FIELD_KEYS = ['site', 'stationBloquee', 'coteBloque', 'cote', 'heureReprise', 'duree', 'clientsImpactes'];
  var EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

  var draft = null;     // saisie en cours pour le ticket affiché
  var busy = false;     // sauvegarde ou envoi en cours
  var editing = false;  // mode retouche
  var observer = null;
  var renderTimer = null;
  var filter = { search: '', famille: '' };

  /* ===================== OUTILS ===================== */

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function unique(list) {
    return list.filter(function (v, i) { return v && list.indexOf(v) === i; });
  }

  function fieldsFromTicket(t) {
    return {
      site: t.siteId || '', stationBloquee: t.stationBloquee || '', coteBloque: t.coteBloque || '',
      cote: (t.cote || []).slice(), heureReprise: t.heureReprise || '', duree: t.duree || '',
      clientsImpactes: t.clientsImpactes || ''
    };
  }

  function same(key, a, b) {
    if (key === 'cote') return a.slice().sort().join('|') === b.slice().sort().join('|');
    if (key === 'site') return a === b || App.sameId(a, b);
    return String(a).trim() === String(b).trim();
  }

  /** Seuls les champs modifiés sont écrits, pour ne pas écraser une saisie faite dans Notion. */
  function changedFields() {
    var out = {};
    if (!draft || !state.ticket) return out;
    var base = fieldsFromTicket(state.ticket);
    FIELD_KEYS.forEach(function (k) {
      if (!same(k, draft.fields[k], base[k])) out[k] = k === 'cote' ? draft.fields[k].slice() : draft.fields[k];
    });
    return out;
  }

  function isDirty() { return Object.keys(changedFields()).length > 0; }

  function panne() {
    if (!draft) return null;
    return state.ref.pannes.filter(function (p) { return p.id === draft.panneId; })[0] || null;
  }

  function tempZone() {
    var p = panne();
    var impact = norm(p && p.impact);
    if (impact.indexOf('temp') === -1) return '';
    return impact.indexOf('freeze') !== -1 ? 'freeze' : 'fresh';
  }

  function isTestSite() {
    return App.sameId(draft.fields.site, state.config.testMachineId);
  }

  function isTest() { return isTestSite() || draft.testManual; }

  /* ===================== DESTINATAIRES ===================== */

  function autoRecipients(kind) {
    var flag = draft.slot === 'Email 2' ? 'email2' : 'email1';
    if (draft.slot === 'Email 3' && state.ref.annuaire.some(function (c) { return c.hasEmail3; })) flag = 'email3';
    return unique(state.ref.annuaire.filter(function (c) {
      if (!EMAIL_RE.test(c.email || '')) return false;
      if (kind === 'cc') return c.ccInterne;
      return c[flag] && c.droppers.some(function (id) { return App.sameId(id, draft.fields.site); });
    }).map(function (c) { return c.email.toLowerCase(); }));
  }

  /** (automatiques + ajouts manuels) - suppressions manuelles */
  function recipients() {
    var build = function (kind) {
      var m = draft.manual[kind];
      return unique(autoRecipients(kind).concat(m.add)).filter(function (e) { return m.remove.indexOf(e) === -1; });
    };
    var to = build('to');
    return { to: to, cc: build('cc').filter(function (e) { return to.indexOf(e) === -1; }) };
  }

  function resetManual() {
    draft.manual = { to: { add: [], remove: [] }, cc: { add: [], remove: [] } };
  }

  function addRecipients(kind, input) {
    if (!draft) return;
    var rejected = [];
    input.value.split(/[\s,;]+/).filter(Boolean).forEach(function (raw) {
      var email = raw.toLowerCase();
      if (!EMAIL_RE.test(email)) return rejected.push(raw);
      var m = draft.manual[kind];
      m.remove = m.remove.filter(function (e) { return e !== email; });
      if (m.add.indexOf(email) === -1) m.add.push(email);
    });
    input.value = rejected.join(' ');
    if (rejected.length) App.toast('Adresse invalide : ' + rejected.join(', '), 'error');
    renderRecipients();
    renderValidation();
  }

  function removeRecipient(kind, email) {
    var m = draft.manual[kind];
    m.add = m.add.filter(function (e) { return e !== email; });
    if (m.remove.indexOf(email) === -1) m.remove.push(email);
    renderRecipients();
    renderValidation();
  }

  /* ===================== MODÈLES D'E-MAIL ===================== */

  var FONT = 'font-family:Arial,Helvetica,sans-serif;';
  var TEXT = FONT + 'font-size:15px;line-height:1.6;color:#20294E;';
  var PHONE = '<a href="tel:0970702223" style="color:#20294E;font-weight:bold;">09 70 70 22 23</a>';

  function p(html, extra) {
    return '<p style="margin:0 0 16px;' + TEXT + (extra || '') + '">' + html + '</p>';
  }

  function box(html, background, border, extra) {
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">' +
      '<tr><td bgcolor="' + background + '" style="background-color:' + background + ';border-left:4px solid ' + border +
      ';padding:14px 16px;' + TEXT + (extra || '') + '">' + html + '</td></tr></table>';
  }

  function strong(v) { return '<strong>' + esc(v).replace(/\n/g, '<br>') + '</strong>'; }

  function values() {
    var f = draft.fields;
    return {
      site: App.machineName(f.site),
      id: state.ticket.number,
      cote: f.cote.join(' et '),
      heure: f.heureReprise.trim(),
      duree: f.duree.trim(),
      clients: f.clientsImpactes.trim()
    };
  }

  /** Construit le texte standard OUIDROP du cas courant. */
  function standard(v) {
    var slot = draft.slot, zone = tempZone();
    var station = draft.fields.stationBloquee === 'OUI';
    var side = draft.fields.coteBloque === 'OUI';
    var site = strong(v.site || '[Site]');
    var greeting = p('Bonjour,');
    var sign = p('Cordialement,<br>L’équipe OUIDROP', 'margin-bottom:0;');
    var impacted = function (background, border) {
      return v.clients ? box('Pour information, les clients avec les numéros de commande suivants ont été impactés : ' +
        strong(v.clients), background, border) : '';
    };
    var r = { color: station ? '#EC7C7C' : side ? '#E67E22' : '#20294E' };
    var name = v.site || '[Site]';
    var idPart = v.id ? ' | ID : ' + v.id : '';
    var body;

    if (zone) {
      var fresh = zone === 'fresh';
      var zoneBadge = '<span style="background-color:' + (fresh ? '#7ceca9' : '#7cc5ec') +
        ';padding:2px 8px;border-radius:4px;font-weight:bold;">' + (fresh ? 'frais' : 'surgelée') + '</span>';
      var zoneName = fresh ? 'Zone du frais' : 'Zone surgelée';
      r.color = '#EC7C7C';

      if (slot === 'Email 1') {
        r.subject = 'Incident température sur le ' + name + ' - Service ralenti';
        r.banner = '⚠️ Alerte température — ' + zoneName;
        body = greeting +
          p('Nous constatons un problème de température sur le ' + site + ' sur la zone ' + (fresh ? 'du ' : '') + zoneBadge + '.') +
          box('<strong>Seuils d’alerte :</strong><br>' + (fresh
            ? '• Supérieur à 7°C pendant plus de 90 min<br>• Supérieur à 10°C pendant plus de 45 min'
            : '• Supérieur à -15°C pendant plus de 90 min<br>• Supérieur à -10°C pendant plus de 45 min'),
          '#FBE2EF', '#EC7C7C') +
          p('Au-delà de ces seuils, la chaîne du froid n’est plus conforme et la qualité des produits stockés dans la zone concernée ne peut plus être garantie.') +
          p('Nous vous remercions de nous indiquer par retour de mail votre position : maintien ou coupure de l’accès à la zone concernée.') +
          box('⏱ Sans retour de votre part dans un délai de 30 minutes à compter de l’envoi de ce message, nous serons contraints de couper l’accès à la zone concernée jusqu’au rétablissement de températures conformes.',
            '#20294E', '#EC7C7C', 'color:#ffffff;font-weight:bold;') +
          p('Pour toute question, vous pouvez nous joindre au ' + PHONE + '.');
      } else if (slot === 'Email 2') {
        r.subject = 'Incident T° Blocage ' + zone.toUpperCase() + ' - ' + name;
        r.banner = 'Blocage préventif — ' + zoneName;
        body = greeting +
          p('Nous vous informons du <strong>blocage préventif des caissons ' + (fresh ? 'frais' : 'surgelés') + '</strong> du ' + site + '.') +
          p('Les retraits des clients et les chargements des livreurs sont suspendus sur cette zone.') +
          p('Un déblocage reste possible sur réponse écrite et claire de votre part à ce mail.') +
          p('Sans cette réponse, le blocage sera maintenu jusqu’au retour à la normale des températures.') +
          (v.clients ? box('Les clients suivants sont impactés par le blocage de la zone : ' + strong(v.clients) +
            '<br>Ces clients possédaient au moins un casier dans la zone bloquée.', '#FBE2EF', '#EC7C7C') : '');
      } else {
        r.subject = 'Suivi incident température sur le ' + name + idPart;
        r.banner = 'Suivi température — ' + zoneName;
        body = greeting + p('Nous revenons vers vous au sujet de l’incident de température survenu sur la zone ' +
          (fresh ? 'du ' : '') + zoneBadge + ' du ' + site + '.') + p('Nous restons à votre disposition pour tout complément.');
      }
    } else if (slot === 'Email 1' && side) {
      r.subject = 'Incident sur le ' + name + ' - Service ralenti' + idPart;
      r.banner = 'Service ralenti';
      body = greeting +
        p('Nous vous informons que le service est actuellement ralenti sur le ' + site + '.') +
        p('Actuellement, seule la borne de ' + strong(v.cote || '[Côté]') + ' est temporairement indisponible. Le chargement et les retraits peuvent être réalisés normalement sur l’autre côté de la borne.') +
        (v.clients ? impacted('#fff1e2', '#E67E22')
          : p('<strong>Aucun utilisateur n’est impacté par l’incident.</strong>', 'color:#27AE60;')) +
        p(v.heure ? 'Nous avons communiqué une reprise à ' + strong(v.heure) + ' sur la borne concernée.'
          : 'Nos équipes sont mobilisées afin de rétablir le service dans les meilleurs délais. Nous revenons vers vous pour vous indiquer une heure de reprise.') +
        p('Nous vous tiendrons informés de l’évolution de la situation.');
    } else if (slot === 'Email 1') {
      r.subject = 'Incident sur le ' + name + ' - Service interrompu' + idPart;
      r.banner = 'Service interrompu';
      body = greeting +
        p('Nous vous informons qu’un incident est actuellement en cours sur le ' + site + '.') +
        impacted('#f2f4f6', '#20294E') +
        p('Les utilisateurs présents sur place ont été invités à revenir ultérieurement. Nos équipes sont mobilisées et une intervention est en cours afin de rétablir le service dans les meilleurs délais.') +
        p(v.heure ? 'Nous avons communiqué une reprise à ' + strong(v.heure) + ' sur les bornes. Nous vous tiendrons informés de l’évolution de la situation.'
          : 'Nous revenons vers vous dans les plus brefs délais pour vous indiquer une heure de reprise.');
    } else if (slot === 'Email 2') {
      r.subject = 'Incident sur le ' + name + ' - Service rétabli' + idPart;
      r.banner = 'Service rétabli';
      r.color = '#27AE60';
      body = greeting +
        p(side
          ? 'L’incident est désormais résolu, la borne impactée a été remise en fonctionnement et le service est pleinement opérationnel. La durée totale du ralentissement a été de ' + strong(v.duree || '[Durée]') + '.'
          : 'L’incident est désormais résolu et le service est pleinement opérationnel. La durée totale de l’interruption a été de ' + strong(v.duree || '[Durée]') + '.') +
        (v.heure ? p('La reprise du service a eu lieu à ' + strong(v.heure) + '.') : '') +
        p('Nous poursuivons l’analyse pour identifier les causes exactes et prévenir toute récurrence.') +
        (v.clients ? box('Pour information, seul(s) le(s) client(s) avec l’/les identifiant(s) suivant(s) a/ont été impacté(s) : ' +
          strong(v.clients), '#f2f4f6', '#20294E') : '');
    } else {
      r.subject = 'Incident sur le ' + name + ' - Suivi' + idPart;
      r.banner = 'Suivi d’incident';
      body = greeting +
        p('Nous revenons vers vous au sujet de l’incident survenu sur le ' + site + '.') +
        (v.heure ? p('Heure de reprise communiquée : ' + strong(v.heure) + '.') : '') +
        impacted('#f2f4f6', '#20294E') +
        p('Nous restons à votre disposition pour tout complément.');
    }
    r.body = body + sign;
    return r;
  }

  var VARIABLES = {
    'site': 'site', 'id': 'id', 'cote': 'cote', 'heure de reprise prevue': 'heure',
    'temps ralentissement/interruption': 'duree', 'clients impactes': 'clients'
  };

  /**
   * Modèle saisi dans Notion : {{variables}}, **gras**, ligne vide = nouveau paragraphe.
   * Une ligne dont une variable est vide est masquée.
   */
  function customBody(template, v, notes) {
    return template.replace(/\r/g, '').split(/\n\s*\n/).map(function (block) {
      var lines = block.split('\n').map(function (line) {
        var drop = false;
        var html = esc(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/\{\{\s*([^}]+?)\s*\}\}/g, function (match, name) {
            var key = VARIABLES[norm(name)];
            if (!key) { notes.unknown.push(match); return match; }
            if (!v[key]) { drop = true; notes.hidden.push(name); return ''; }
            return strong(v[key]);
          });
        return drop ? null : html;
      }).filter(function (l) { return l !== null && l.trim(); });
      return lines.length ? p(lines.join('<br>')) : '';
    }).join('');
  }

  function customSubject(template, v, notes) {
    return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, function (match, name) {
      var key = VARIABLES[norm(name)];
      if (!key) { notes.unknown.push(match); return match; }
      return v[key];
    }).replace(/\s*\|\s*ID\s*:\s*$/i, '').trim();
  }

  function wrap(subject, color, banner, body) {
    return '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(subject) + '</title>' +
      '<style>@media only screen and (max-width:599px){.od-card{width:100%!important}' +
      '.od-pad{padding-left:18px!important;padding-right:18px!important}.od-outer{padding:0!important}}</style></head>' +
      '<body style="margin:0;padding:0;background-color:#f2f4f6;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f2f4f6" style="background-color:#f2f4f6;">' +
      '<tr><td align="center" class="od-outer" style="padding:20px 0;">' +
      '<table role="presentation" class="od-card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;background-color:#ffffff;border-radius:6px;box-shadow:0 2px 8px rgba(32,41,78,0.12);">' +
      '<tr><td class="od-pad" bgcolor="' + color + '" style="background-color:' + color + ';border-radius:6px 6px 0 0;padding:16px 32px;' + FONT +
      'font-size:16px;font-weight:bold;text-transform:uppercase;color:#ffffff;text-align:center;">' + esc(banner) + '</td></tr>' +
      '<tr><td id="od-body" class="od-pad" style="padding:28px 32px;' + TEXT + '">' + body + '</td></tr>' +
      '<tr><td class="od-pad" style="padding:16px 32px 22px;border-top:1px solid #e5e8ee;' + FONT +
      'font-size:13px;line-height:1.6;color:#20294E;text-align:center;"><strong>OUIDROP</strong><br>Contact : ' + PHONE + '</td></tr>' +
      '</table></td></tr></table></body></html>';
  }

  /** E-mail complet à partir de la saisie (retouches comprises). */
  function buildEmail() {
    var v = values();
    var r = standard(v);
    var notes = { unknown: [], hidden: [], custom: false };
    var model = panne();
    var n = draft.slot === 'Email 1' ? '1' : draft.slot === 'Email 2' ? '2' : '';
    if (model && n) {
      if (model['objet' + n].trim()) r.subject = customSubject(model['objet' + n], v, notes);
      if (model['corps' + n].trim()) {
        r.body = customBody(model['corps' + n], v, notes);
        notes.custom = true;
        notes.clientsMissing = !!v.clients && !/\{\{\s*clients impact/i.test(model['corps' + n]);
      }
    }
    var subject = draft.subject !== null ? draft.subject : r.subject;
    var body = draft.body !== null ? draft.body : r.body;
    return { subject: subject, html: wrap(subject, r.color, r.banner, body), notes: notes };
  }

  /* ===================== APERÇU ET RETOUCHE ===================== */

  function stopObserving() {
    if (observer) observer.disconnect();
    observer = null;
  }

  function sizeFrame() {
    var frame = $('#preview-frame');
    var doc = frame.contentDocument;
    if (!doc || !doc.body) return;
    frame.style.height = '300px';
    frame.style.height = Math.max(300, doc.documentElement.scrollHeight + 4) + 'px';
  }

  function onFrameLoad() {
    if (!draft) return;
    var doc = $('#preview-frame').contentDocument;
    var cell = doc && doc.getElementById('od-body');
    if (!cell) return;
    sizeFrame();
    stopObserving();
    if (!editing) return;
    cell.contentEditable = 'true';
    cell.style.outline = '2px dashed #2f6fed';
    var context = draft;
    observer = new MutationObserver(function () {
      if (context !== draft) return;
      var first = draft.body === null;
      draft.body = cell.innerHTML;
      sizeFrame();
      if (first) renderValidation();
    });
    observer.observe(cell, { childList: true, subtree: true, characterData: true });
    // Collage en texte brut pour ne pas importer de mise en forme étrangère.
    cell.addEventListener('paste', function (e) {
      e.preventDefault();
      doc.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    cell.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  function renderPreview() {
    stopObserving();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(function () {
      if (!draft) return;
      var mail = buildEmail();
      $('#preview-frame').srcdoc = mail.html;
    }, 120);
    var subject = $('#subject');
    if (document.activeElement !== subject) subject.value = buildEmail().subject;
  }

  function hasOverrides() { return draft.body !== null || draft.subject !== null; }

  function resetOverrides() {
    stopObserving();
    draft.body = null;
    draft.subject = null;
  }

  function confirmDiscard() {
    return !hasOverrides() || window.confirm('Vos retouches de texte seront perdues. Continuer ?');
  }

  /* ===================== RENDU DU FORMULAIRE ===================== */

  function fillSelect(select, items, value) {
    select.innerHTML = '<option value="">—</option>' + items.map(function (i) {
      return '<option value="' + esc(i.value) + '">' + esc(i.label) + '</option>';
    }).join('');
    select.value = value;
  }

  function renderForm() {
    var t = state.ticket, f = draft.fields, options = t.options || {};
    $('#f-number').textContent = t.number ? 'ID ' + t.number : '';

    var machines = state.ref.machines.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'fr'); });
    var match = machines.filter(function (m) { return App.sameId(m.id, f.site); })[0];
    var sites = machines.map(function (m) { return { value: m.id, label: m.name }; });
    if (f.site && !match) sites.push({ value: f.site, label: 'Site absent du cache' });
    fillSelect($('#f-site'), sites, match ? match.id : f.site);

    $$('#f-station button').forEach(function (b) { b.classList.toggle('active', b.dataset.value === f.stationBloquee); });
    $$('#f-cote-bloque button').forEach(function (b) { b.classList.toggle('active', b.dataset.value === f.coteBloque); });

    var sides = options.cote && options.cote.length ? options.cote : ['Gauche', 'Droite'];
    $('#f-cote').innerHTML = unique(sides.concat(f.cote)).map(function (s) {
      return '<button type="button" class="pill" data-side="' + esc(s) + '" aria-pressed="' + (f.cote.indexOf(s) !== -1) + '">' + esc(s) + '</button>';
    }).join('');

    if (document.activeElement !== $('#f-heure')) $('#f-heure').value = f.heureReprise;
    if (document.activeElement !== $('#f-clients')) $('#f-clients').value = f.clientsImpactes;
    fillSelect($('#f-duree'), unique((options.duree || []).concat(f.duree)).map(function (d) {
      return { value: d, label: d };
    }), f.duree);

    $('#f-codes').innerHTML = (t.codesErreur || []).map(function (c) {
      return '<span class="badge">' + esc(c) + '</span>';
    }).join('') || '<span class="muted">Aucun</span>';
  }

  function renderSlot() {
    $$('#slot-selector button').forEach(function (b) { b.classList.toggle('active', b.dataset.slot === draft.slot); });
    var status = state.ticket.statuses[draft.slot];
    var html = '<div class="muted">Statut Notion : <span class="badge">' + esc(status || '—') + '</span></div>';
    if (status === 'Envoyé') {
      html += '<div class="alert alert-orange"><strong>⚠️ Cet e-mail est déjà marqué comme Envoyé sur Notion</strong></div>';
    } else if (status === 'Erreur d\'envoi') {
      html += '<div class="alert alert-red"><span class="badge badge-red">Erreur d\'envoi</span> Vérifiez les destinataires puis réessayez.</div>';
    } else if (draft.transmitted[draft.slot]) {
      html += '<div class="alert alert-blue">Transmis à Make, en attente de confirmation dans Notion.</div>';
    }
    $('#slot-alert').innerHTML = html;
  }

  function renderPannes() {
    var pannes = state.ref.pannes.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'fr'); });
    var families = unique(pannes.map(function (x) { return x.famille; })).sort();
    if (families.indexOf(filter.famille) === -1) filter.famille = '';
    $('#panne-familles').innerHTML = [''].concat(families).map(function (f) {
      return '<button type="button" class="pill" data-famille="' + esc(f) + '" aria-pressed="' + (f === filter.famille) + '">' + esc(f || 'Toutes') + '</button>';
    }).join('');

    var query = norm(filter.search);
    var list = pannes.filter(function (x) {
      return (!filter.famille || x.famille === filter.famille) && (!query || norm(x.name + ' ' + x.famille).indexOf(query) !== -1);
    });
    $('#panne-list').innerHTML = list.map(function (x) {
      var here = draft && x.sites.some(function (id) { return App.sameId(id, draft.fields.site); });
      return '<button type="button" class="panne-item' + (draft && x.id === draft.panneId ? ' active' : '') + '" data-id="' + esc(x.id) + '">' +
        '<span>' + esc(x.name) + (here ? ' <span class="badge badge-orange">Ce site</span>' : '') + '</span>' +
        '<span class="muted">' + esc(x.famille) + '</span></button>';
    }).join('') || '<p class="muted">Aucune panne trouvée.</p>';

    var selected = panne();
    var note = $('#panne-consigne');
    note.hidden = !(selected && selected.consignes.trim());
    note.textContent = note.hidden ? '' : '💡 Consigne interne : ' + selected.consignes;
  }

  function renderRecipients() {
    var list = recipients();
    var test = isTest(), auto = isTestSite();
    var toggle = $('#test-toggle');
    toggle.checked = test;
    toggle.disabled = auto;

    var tags = function (kind, emails) {
      return emails.map(function (e) {
        return '<span class="pill">' + esc(e) + (test ? '' : ' <button type="button" data-kind="' + kind + '" data-remove="' + esc(e) + '" aria-label="Retirer ' + esc(e) + '">✕</button>') + '</span>';
      }).join('') || '<span class="muted">Aucun destinataire</span>';
    };
    var effective = test ? { to: [state.config.testEmail], cc: [state.config.testEmail] } : list;
    $('#to-tags').innerHTML = tags('to', effective.to);
    $('#cc-tags').innerHTML = tags('cc', effective.cc);
    $('#to-input').disabled = $('#cc-input').disabled = test;

    $('#test-banner').hidden = !test;
    $('#test-banner').textContent = test ? '🧪 MODE TEST' + (auto ? ' (machine de test)' : '') +
      ' : le mail part uniquement vers ' + state.config.testEmail + '. Le statut Notion de l’e-mail ne change pas.' : '';
    $('#prod-recipients').hidden = !test;
    $('#prod-recipients').textContent = test ? 'En production — À : ' + (list.to.join(', ') || 'personne') +
      ' | CC : ' + (list.cc.join(', ') || 'personne') : '';
  }

  function validate(mail) {
    var f = draft.fields, errors = [];
    if (!f.site) errors.push('Site à renseigner');
    else if (!App.machineName(f.site)) errors.push('Site absent du cache : actualisez les données');
    if (!tempZone()) {
      var yn = ['OUI', 'NON'];
      if (yn.indexOf(f.stationBloquee) === -1) errors.push('Station bloquée à renseigner');
      if (yn.indexOf(f.coteBloque) === -1) errors.push('Côté bloqué à renseigner');
      if (yn.indexOf(f.stationBloquee) !== -1 && f.stationBloquee === f.coteBloque) {
        errors.push('Station bloquée et Côté bloqué ne peuvent pas avoir la même valeur');
      }
      if (f.coteBloque === 'OUI' && !f.cote.length) errors.push('Côté obligatoire');
      if (draft.slot === 'Email 2' && ['', 'non defini', 'o'].indexOf(norm(f.duree)) !== -1) {
        errors.push('Temps ralentissement/interruption obligatoire');
      }
    }
    if (isTest()) {
      if (!state.config.testEmail) errors.push('Adresse de test non chargée : actualisez la page');
    } else if (!recipients().to.length) {
      errors.push('Aucun destinataire À');
    }
    if (!mail.subject.trim()) errors.push('Objet vide');
    if (draft.body === null && draft.subject === null && mail.notes.unknown.length) {
      errors.push('Variable inconnue dans le modèle : ' + unique(mail.notes.unknown).join(', '));
    }
    return errors;
  }

  function renderValidation() {
    if (!draft) return;
    var mail = buildEmail();
    var errors = validate(mail);
    $('#validation-list').innerHTML = errors.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('');

    var warnings = [];
    if (draft.body !== null) warnings.push('Texte retouché : les changements du formulaire ne sont plus répercutés dans le corps (« Réinitialiser le modèle » pour revenir au texte automatique).');
    else if (mail.notes.custom) {
      if (mail.notes.hidden.length) warnings.push('Lignes du modèle masquées (valeur vide : ' + unique(mail.notes.hidden).join(', ') + ').');
      if (mail.notes.clientsMissing) warnings.push('Le modèle de cette panne ne mentionne pas les clients impactés.');
    }
    $('#send-warnings').innerHTML = warnings.map(function (w) { return '<div class="alert alert-orange">' + esc(w) + '</div>'; }).join('');

    $('#btn-send').disabled = busy || errors.length > 0;
    $('#btn-save').disabled = busy || !isDirty();
    $('#btn-send').textContent = busy ? 'Patientez…' : isTest() ? '🧪 Envoyer le mail de test' : '🚀 Envoyer le mail';
    $('#btn-edit').setAttribute('aria-pressed', editing);
  }

  function renderAll() {
    if (!draft || !state.ticket) { renderPannes(); return; }
    renderSlot();
    renderPannes();
    renderForm();
    renderRecipients();
    renderPreview();
    renderValidation();
  }

  /* ===================== ACTIONS ===================== */

  function setSite(value) {
    draft.fields.site = value;
    resetManual();
    renderAll();
  }

  /** Station et côté bloqués sont toujours opposés (hors température). */
  function setBlocked(key, value) {
    draft.fields[key] = value;
    if (!tempZone()) {
      draft.fields[key === 'stationBloquee' ? 'coteBloque' : 'stationBloquee'] = value === 'OUI' ? 'NON' : 'OUI';
    }
    renderAll();
  }

  function selectPanne(id) {
    if (!draft || !confirmDiscard()) return;
    resetOverrides();
    draft.panneId = draft.panneId === id ? '' : id;
    var selected = panne();
    if (selected) {
      var impact = norm(selected.impact);
      if (impact === 'station bloquee') { draft.fields.stationBloquee = 'OUI'; draft.fields.coteBloque = 'NON'; }
      if (impact === 'cote bloque') { draft.fields.stationBloquee = 'NON'; draft.fields.coteBloque = 'OUI'; }
    }
    renderAll();
  }

  function setBusy(value) {
    busy = value;
    renderValidation();
  }

  /** Aligne la référence locale sur les valeurs écrites dans Notion. */
  function markSaved(ticket, sent) {
    FIELD_KEYS.forEach(function (k) {
      if (k in sent) ticket[k === 'site' ? 'siteId' : k] = sent[k];
    });
    App.setTicket(ticket);
  }

  async function save() {
    var context = draft, ticket = state.ticket, sent = changedFields();
    if (busy || !Object.keys(sent).length) return;
    var before = JSON.parse(JSON.stringify(context.fields));
    setBusy(true);
    try {
      var fresh = await App.api('updateTicket', { ticketId: ticket.id, fields: sent });
      if (context !== draft) return;
      var server = fieldsFromTicket(fresh);
      FIELD_KEYS.forEach(function (k) {
        if (same(k, draft.fields[k], before[k])) draft.fields[k] = server[k]; // non retouché depuis l'envoi
      });
      App.setTicket(fresh);
      App.toast('Ticket enregistré sur Notion.', 'success');
    } catch (err) {
      App.toast('Enregistrement impossible : ' + err.message, 'error');
    } finally {
      busy = false;
      renderAll();
    }
  }

  /** Make écrit le statut de façon asynchrone : on le relit quelques fois. */
  function watchStatus(context, ticketId, slot, delays) {
    if (!delays.length) return;
    setTimeout(async function () {
      if (context !== draft) return;
      try {
        var fresh = await App.api('fetchTicket', { ticketId: ticketId });
        if (context !== draft) return;
        var status = fresh.statuses[slot];
        state.ticket.statuses = fresh.statuses;
        App.setTicket(state.ticket);
        renderSlot();
        if (status === 'Envoyé') return App.toast(slot + ' confirmé « Envoyé ».', 'success');
        if (status === 'Erreur d\'envoi') {
          delete context.transmitted[slot];
          renderSlot();
          return App.toast(slot + ' : erreur d\'envoi signalée par Make.', 'error');
        }
      } catch (err) {
        console.warn(err);
      }
      watchStatus(context, ticketId, slot, delays.slice(1));
    }, delays[0]);
  }

  async function send() {
    if (busy || !draft) return;
    var context = draft, ticket = state.ticket, slot = draft.slot;
    var mail = buildEmail();
    if (validate(mail).length) return renderValidation();

    var test = isTest(), list = recipients();
    var status = ticket.statuses[slot];
    var resend = !test && (status === 'Envoyé' || !!draft.transmitted[slot]);
    var message = (resend ? '⚠️ ' + slot + ' a DÉJÀ été envoyé. Renvoyer quand même ?\n\n' : 'Confirmer l\'envoi de ' + slot + ' ?\n\n') +
      'Objet : ' + mail.subject + '\n' +
      (test ? '🧪 TEST vers ' + state.config.testEmail
        : 'À (' + list.to.length + ') : ' + list.to.join(', ') + '\nCC (' + list.cc.length + ') : ' + (list.cc.join(', ') || '—')) +
      (draft.body !== null ? '\n\n✏️ Le texte a été retouché manuellement.' : '');
    if (!window.confirm(message)) return;

    var selected = panne();
    var sent = changedFields();
    setBusy(true);
    try {
      var result = await App.api('sendEmail', {
        ticketId: ticket.id,
        emailSlot: slot,
        fields: sent,
        impact: selected ? selected.impact : '',
        to: list.to,
        cc: list.cc,
        subject: mail.subject.trim(),
        htmlBody: mail.html,
        isTest: test,
        forceResend: resend || status === 'Erreur d\'envoi'
      });
      App.toast(result.isTest ? 'Mail de test transmis à Make.' : 'Mail transmis à Make.', 'success');
      if (context !== draft) return;
      markSaved(ticket, sent);
      if (!result.isTest) {
        draft.transmitted[slot] = true;
        watchStatus(context, ticket.id, slot, [5000, 10000, 30000]);
      }
    } catch (err) {
      App.toast('Envoi : ' + err.message, 'error');
    } finally {
      busy = false;
      renderAll();
    }
  }

  /* ===================== MODALE NOUVELLE PANNE ===================== */

  function openPanneDialog() {
    var families = unique((state.options.familles || []).concat(state.ref.pannes.map(function (x) { return x.famille; })));
    $('#dl-familles').innerHTML = families.map(function (f) { return '<option value="' + esc(f) + '">'; }).join('');
    var impacts = state.options.impacts && state.options.impacts.length ? state.options.impacts : IMPACTS;
    $('#panne-form [name=impact]').innerHTML = '<option value="">—</option>' + impacts.map(function (i) {
      return '<option>' + esc(i) + '</option>';
    }).join('');
    $('#dlg-panne').showModal();
  }

  async function createPanne() {
    var form = $('#panne-form');
    var button = $('[type=submit]', form);
    var data = Object.fromEntries(new FormData(form));
    Object.keys(data).forEach(function (k) { data[k] = data[k].trim(); });
    if (!data.nom || !data.famille || !data.impact) return App.toast('Panne, famille et impact sont obligatoires.', 'error');
    button.disabled = true;
    try {
      var created = await App.api('createPanne', { panne: data });
      filter = { search: created.name, famille: '' };
      $('#panne-search').value = created.name;
      App.upsert('pannes', created);
      form.reset();
      $('#dlg-panne').close();
      App.toast('Panne créée. Cliquez dessus pour l’appliquer.', 'success');
    } catch (err) {
      App.toast('Création impossible : ' + err.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  /* ===================== BRANCHEMENTS ===================== */

  function bind() {
    var click = function (container, selector, handler) {
      $(container).addEventListener('click', function (e) {
        var el = e.target.closest(selector);
        if (el && !el.disabled) handler(el);
      });
    };

    click('#slot-selector', '[data-slot]', function (b) {
      if (!draft || b.dataset.slot === draft.slot || SLOTS.indexOf(b.dataset.slot) === -1 || !confirmDiscard()) return;
      resetOverrides();
      draft.slot = b.dataset.slot;
      renderAll();
    });
    click('#panne-familles', '[data-famille]', function (b) { filter.famille = b.dataset.famille; renderPannes(); });
    click('#panne-list', '[data-id]', function (b) { selectPanne(b.dataset.id); });
    $('#panne-search').addEventListener('input', function (e) { filter.search = e.target.value; renderPannes(); });

    $('#f-site').addEventListener('change', function (e) { setSite(e.target.value); });
    click('#f-station', '[data-value]', function (b) { setBlocked('stationBloquee', b.dataset.value); });
    click('#f-cote-bloque', '[data-value]', function (b) { setBlocked('coteBloque', b.dataset.value); });
    click('#f-cote', '[data-side]', function (b) {
      var side = b.dataset.side, current = draft.fields.cote;
      if (current.indexOf(side) !== -1) draft.fields.cote = current.filter(function (s) { return s !== side; });
      else draft.fields.cote = state.ticket.coteMultiple ? current.concat(side) : [side];
      renderAll();
    });
    [['#f-heure', 'heureReprise', 'input'], ['#f-clients', 'clientsImpactes', 'input'], ['#f-duree', 'duree', 'change']]
      .forEach(function (b) {
        $(b[0]).addEventListener(b[2], function (e) {
          draft.fields[b[1]] = e.target.value;
          renderPreview();
          renderValidation();
        });
      });

    $('#test-toggle').addEventListener('change', function (e) {
      draft.testManual = e.target.checked;
      renderRecipients();
      renderValidation();
    });
    ['to', 'cc'].forEach(function (kind) {
      var input = $('#' + kind + '-input');
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addRecipients(kind, input); }
      });
      input.addEventListener('change', function () { addRecipients(kind, input); });
      click('#' + kind + '-tags', '[data-remove]', function (b) { removeRecipient(kind, b.dataset.remove); });
    });

    $('#subject').addEventListener('input', function (e) {
      draft.subject = e.target.value;
      renderPreview();
      renderValidation();
    });
    click('#device-selector', '[data-width]', function (b) {
      $$('#device-selector button').forEach(function (x) { x.classList.toggle('active', x === b); });
      $('#preview-frame').width = b.dataset.width;
      setTimeout(sizeFrame, 50);
    });
    $('#preview-frame').addEventListener('load', onFrameLoad);
    $('#btn-edit').addEventListener('click', function () {
      editing = !editing;
      renderPreview();
      renderValidation();
    });
    $('#btn-reset').addEventListener('click', function () {
      if (!draft || !confirmDiscard()) return;
      resetOverrides();
      editing = false;
      renderAll();
    });

    $('#btn-save').addEventListener('click', save);
    $('#btn-send').addEventListener('click', send);
    $('#btn-new-panne').addEventListener('click', openPanneDialog);
    $('#panne-form').addEventListener('submit', createPanne);

    // Protection des saisies non enregistrées (rechargement ou changement de ticket).
    var guard = function (e) {
      var reload = e.type === 'click' && e.target.closest('#ticket-reload');
      var search = e.type === 'submit' && e.target.id === 'ticket-search';
      if ((reload || search) && draft && state.ticket && (isDirty() || hasOverrides()) &&
          !window.confirm('Les modifications non enregistrées seront perdues. Continuer ?')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('click', guard, true);
    document.addEventListener('submit', guard, true);
    window.addEventListener('beforeunload', function (e) {
      if (draft && state.ticket && (isDirty() || hasOverrides())) e.preventDefault();
    });
  }

  App.on('ready', bind);
  App.on('ticket:loading', function () {
    stopObserving();
    draft = null;
    editing = false;
    busy = false;
  });
  App.on('ticket:loaded', function (ticket) {
    draft = { slot: 'Email 1', fields: fieldsFromTicket(ticket), panneId: '', testManual: false,
      subject: null, body: null, transmitted: {} };
    resetManual();
    filter = { search: '', famille: '' };
    $('#panne-search').value = '';
    renderAll();
  });
  // Nouvelles données de référence : la saisie (draft) est conservée.
  App.on('reference:updated', renderAll);
  App.on('tab', function (tab) { if (tab === 'mail' && draft) setTimeout(sizeFrame, 150); });
})();
