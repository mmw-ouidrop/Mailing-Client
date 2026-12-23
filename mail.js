/**
 * OUIDROP Mailer - Onglet "Préparation & Envoi Mail".
 */
(function () {
  'use strict';

  var App = window.App;
  var $ = App.$, $$ = App.$$, esc = App.esc, icon = App.icon, state = App.state;

  var CUSTOM = 'Personnalisé';
  var SLOTS = ['Email 1', 'Email 2', 'Email 3', CUSTOM];
  var IMPACTS = ['Station bloquée', 'Côté bloqué', 'Température Fresh', 'Température Freeze'];
  var FIELD_KEYS = ['site', 'stationBloquee', 'coteBloque', 'cote', 'date', 'heurePrise', 'heureReprise', 'duree', 'clientsImpactes'];
  var EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

  var draft = null;     // saisie en cours pour le ticket affiché
  var busy = false;     // sauvegarde ou envoi en cours
  var editing = false;  // mode retouche (toujours actif pour un mail libre)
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

  function isCustom() { return !!draft && draft.slot === CUSTOM; }
  function editMode() { return editing || isCustom(); }

  /** Heure de début : champ texte, sinon l'heure portée par la date Notion (date + heure). */
  function startTime(t) {
    if (t.heurePrise) return t.heurePrise;
    var m = /T(\d{2}):(\d{2})/.exec(t.date || '');
    return m ? m[1] + 'h' + m[2] : '';
  }

  function fieldsFromTicket(t) {
    return {
      date: String(t.date || '').slice(0, 10), heurePrise: startTime(t),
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
    if (!draft || isCustom()) return null;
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

  function validDuration(value) { return ['', 'non defini', 'o'].indexOf(norm(value)) === -1; }

  function textOf(html) {
    var box = document.createElement('div');
    box.innerHTML = html;
    return box.textContent;
  }

  /* ===================== DESTINATAIRES ===================== */

  function autoRecipients(kind) {
    var anyFlag = isCustom();
    var flag = draft.slot === 'Email 2' ? 'email2' : 'email1';
    if (draft.slot === 'Email 3' && state.ref.annuaire.some(function (c) { return c.hasEmail3; })) flag = 'email3';
    return unique(state.ref.annuaire.filter(function (c) {
      if (!EMAIL_RE.test(c.email || '')) return false;
      if (kind === 'cc') return c.ccInterne;
      var wanted = anyFlag ? (c.email1 || c.email2) : c[flag];
      return wanted && c.droppers.some(function (id) { return App.sameId(id, draft.fields.site); });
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
  var PHONE = '<a href="tel:+33970702223" style="color:#20294E;font-weight:bold;">09 70 70 22 23</a>';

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
      clients: f.clientsImpactes.trim(),
      date: f.date, heurePrise: f.heurePrise.trim(), dureeCalc: (state.ticket && state.ticket.dureeCalc) || ''
    };
  }

  /* ---- Rendu des modèles (données dans mail-templates.js) ---- */

  var NAVY = '#0D2E5B', LIGHT = '#E5EAF5', LABEL = '#5b6784';
  var BORNE_RED = 'rouge', BORNE_OK = 'vert';

  function templates() { return window.OUIDROP_TEMPLATES || { colors: {}, cases: {} }; }

  function assetUrl(name) {
    var base = (window.OUIDROP_CONFIG || {}).assetBase;
    try { return (base ? base.replace(/\/?$/, '/') : new URL('assets/', window.location.href).href) + name; }
    catch (e) { return 'assets/' + name; }
  }

  /** Texte de modèle -> HTML : {variables} (déjà échappées), **gras**, \n. */
  function fill(text, vars) {
    return esc(text).replace(/\{(\w+)\}/g, function (m, k) { return k in vars ? vars[k] : m; })
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  }

  var TONES = {
    alert: { bg: '#FBE2EF', border: '#EC7C7C', extra: '' },
    dark: { bg: '#20294E', border: '#EC7C7C', extra: 'color:#ffffff;font-weight:bold;' }
  };

  function renderParagraphs(items, vars) {
    return items.map(function (it) {
      if (typeof it === 'string') return p(fill(it, vars));
      var on = !it.when || vars.raw[it.when];
      if (it.unless && vars.raw[it.unless]) on = false;
      var text = on ? (it.text !== undefined ? it.text : it.box) : it.else;
      if (!text) return '';
      if (it.box !== undefined || it.tone) {
        var tone = TONES[it.tone] || TONES.alert;
        return box(fill(text, vars), tone.bg, tone.border, tone.extra);
      }
      return p(fill(text, vars));
    }).join('');
  }

  /** Sépare le champ « Clients impactés » : numéros de commande (chiffres), avec ou sans précision, et texte libre.
   *  « 10426738 - retrait impossible » -> commande + précision ; « 1042, 1043 » -> pastilles ; autre ligne -> texte. */
  function parseClients(raw) {
    var orders = [], notes = [];
    var add = function (n, note) {
      var known = orders.filter(function (o) { return o.n === n; })[0];
      if (known) { if (note && !known.note) known.note = note; } else orders.push({ n: n, note: note || '' });
    };
    String(raw || '').replace(/\r/g, '').split('\n').forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var m = /^(\d{4,}(?:[\s,;]+\d{4,})*)[\s,;]*(.*)$/.exec(line);
      if (!m) { notes.push(line); return; }
      var nums = m[1].split(/[\s,;]+/).filter(Boolean);
      var rest = m[2].replace(/^[-–—:|]\s*/, '').trim();
      if (/^\(.*\)$/.test(rest)) rest = rest.slice(1, -1).trim();
      if (nums.length === 1) add(nums[0], rest);
      else { nums.forEach(function (n) { add(n, ''); }); if (rest) notes.push(rest); }
    });
    return { orders: orders, notes: notes };
  }

  function chip(n) {
    return '<span style="display:inline-block;background-color:#ffffff;border:1px solid #c3cde6;border-radius:12px;padding:3px 10px;margin:0 6px 6px 0;white-space:nowrap;' +
      FONT + 'font-size:13px;font-weight:bold;letter-spacing:.2px;color:' + NAVY + ';">' + esc(n) + '</span>';
  }

  /** Pastilles pour les commandes sans précision, lignes « pastille + précision » pour les autres. */
  function orderList(orders) {
    var plain = orders.filter(function (o) { return !o.note; }), noted = orders.filter(function (o) { return o.note; });
    return (plain.length ? '<div>' + plain.map(function (o) { return chip(o.n); }).join('') + '</div>' : '') +
      (noted.length ? '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">' + noted.map(function (o) {
        return '<tr><td width="1" valign="top" style="width:1px;padding:0 10px 6px 0;white-space:nowrap;">' + chip(o.n) + '</td>' +
          '<td valign="top" style="padding:2px 0 6px;' + FONT + 'font-size:13px;line-height:1.45;color:#20294E;word-break:break-word;">' + esc(o.note) + '</td></tr>';
      }).join('') + '</table>' : '');
  }

  function renderClients(def, raw, accent) {
    if (def === false || !def) return '';
    var c = parseClients(raw);
    var inner;
    if (!c.orders.length && !c.notes.length) {
      if (!def.empty) return '';
      inner = '<div style="' + FONT + 'font-size:14px;font-weight:bold;color:#27AE60;">' + esc(def.empty) + '</div>';
    } else {
      inner = '<div style="' + FONT + 'font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:' + LABEL + ';font-weight:bold;padding-bottom:6px;">' +
        esc(def.label || 'Clients impactés') + (c.orders.length ? ' (' + c.orders.length + ')' : '') + '</div>' +
        (c.orders.length ? orderList(c.orders) : '') +
        c.notes.map(function (n) {
          return '<div style="' + FONT + 'font-size:13px;line-height:1.5;color:#20294E;padding-top:2px;word-break:break-word;">' + esc(n) + '</div>';
        }).join('') +
        (def.note ? '<div style="' + FONT + 'font-size:12px;color:' + LABEL + ';padding-top:6px;">' + esc(def.note) + '</div>' : '');
    }
    return '<tr><td colspan="2" style="padding:12px 14px 8px;border-top:1px solid #cdd6ec;">' + inner + '</td></tr>';
  }

  function renderCard(def, vars, rawClients, accent) {
    var cells = def.card.filter(function (c) { return c.empty || !c.when || vars.raw[c.when]; }).map(function (c) {
      var has = (!c.when || vars.raw[c.when]) && textOf(fill(c.value, vars)).trim();
      return { label: fill(c.label, vars), value: has ? fill(c.value, vars) : '<span style="font-weight:normal;color:' + LABEL + ';">' + esc(c.empty) + '</span>' };
    });
    var td = function (c, w, span) {
      return '<td class="od-cell" ' + (span ? 'colspan="2" ' : 'width="' + w + '" ') + 'valign="top" style="padding:10px 14px;' + FONT + '">' +
        '<div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:' + LABEL + ';font-weight:bold;">' + c.label + '</div>' +
        '<div style="font-size:16px;line-height:1.35;font-weight:bold;color:' + NAVY + ';padding-top:2px;">' + c.value + '</div></td>';
    };
    var rows = '';
    for (var i = 0; i < cells.length; i += 2) {
      var a = cells[i], b = cells[i + 1];
      rows += '<tr>' + (b ? td(a, '60%') + td(b, '40%') : td(a, '', true)) + '</tr>';
    }
    return '<table role="presentation" class="od-summary" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + LIGHT +
      '" style="background-color:' + LIGHT + ';border-radius:6px;margin:0 0 20px;">' + rows + renderClients(def.clients, rawClients, accent) + '</table>';
  }

  /** Icône bornes (gauche, droite) : null = non affichée. */
  function bornes(key) {
    if (draft.slot === CUSTOM || key === 'suivi' || key === 'diagnostic') return null;
    var f = draft.fields, side = norm(f.cote.join(' '));
    var L = BORNE_OK, R = BORNE_OK, text;
    if (key === 'email2-retabli') text = 'Bornes gauche et droite opérationnelles';
    else if (f.stationBloquee === 'OUI') { L = R = BORNE_RED; text = 'Bornes gauche et droite bloquées'; }
    else if (f.coteBloque === 'OUI' && side) {
      var g = side.indexOf('gauche') !== -1, d = side.indexOf('droite') !== -1;
      if (g) L = BORNE_RED;
      if (d) R = BORNE_RED;
      if (!g && !d) return null;
      text = g && d ? 'Bornes gauche et droite bloquées' : 'Borne ' + (g ? 'gauche' : 'droite') + ' bloquée, l’autre opérationnelle';
    } else return null;
    return { file: 'bornes-gauche-' + L + '-droite-' + R + '.png', text: text };
  }

  function caseKey() {
    var zone = tempZone(), slot = draft.slot, side = draft.fields.coteBloque === 'OUI';
    if (zone) return 'temp-' + (slot === 'Email 1' ? '1' : slot === 'Email 2' ? '2' : '3');
    if (slot === 'Email 1') return side ? 'email1-ralenti' : 'email1-interrompu';
    if (slot === 'Email 2') return draft.variant === 'ralenti' ? 'email2-ralenti' : 'email2-retabli';
    return 'diagnostic';
  }

  function templateVars(v) {
    var zone = tempZone(), fresh = zone === 'fresh';
    var f = draft.fields, side = f.coteBloque === 'OUI';
    var raw = {
      site: v.site, id: v.id ? String(v.id) : '', cote: v.cote, heure: v.heure, duree: v.duree,
      dureeOk: validDuration(v.duree) ? v.duree : '', side: side ? '1' : ''
    };
    var vars = {
      raw: raw,
      site: esc(v.site || '[Site]'), id: esc(raw.id), idPart: raw.id ? ' | ID : ' + esc(raw.id) : '',
      cote: esc(v.cote || '[Côté]'), heure: esc(v.heure), duree: esc(v.duree || '[Durée]'), dureeOk: esc(raw.dureeOk),
      dureeLabel: side ? 'Durée du ralentissement' : 'Durée de l’interruption',
      zone: zone ? (fresh ? 'FRESH' : 'FREEZE') : '', zoneName: fresh ? 'Zone du frais' : 'Zone surgelée',
      zoneDu: fresh ? 'du ' : '', zoneNoun: fresh ? 'frais' : 'surgelés',
      zoneBadge: '<span style="background-color:' + (fresh ? '#7ceca9' : '#7cc5ec') + ';padding:2px 8px;border-radius:4px;font-weight:bold;">' +
        (fresh ? 'frais' : 'surgelée') + '</span>',
      seuils: fresh ? '• Supérieur à 7°C pendant plus de 90 min\n• Supérieur à 10°C pendant plus de 45 min'
        : '• Supérieur à -15°C pendant plus de 90 min\n• Supérieur à -10°C pendant plus de 45 min'
    };
    return vars;
  }

  /* ---- Email 3 : suivi / diagnostic d'incident ---- */

  var DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];

  function parseTime(str) {
    var m = /(\d{1,2})\s*(?:h|:)\s*(\d{2})?/i.exec(str || '');
    if (!m) return null;
    var h = +m[1], mi = m[2] ? +m[2] : 0;
    return h > 23 || mi > 59 ? null : { h: h, m: mi };
  }

  function parseDay(str, ref) {
    var m = /(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?/.exec(str || '');
    if (!m) return null;
    var y = m[3] ? +m[3] : ref.getFullYear();
    if (y < 100) y += 2000;
    var d = new Date(y, +m[2] - 1, +m[1]);
    return d.getMonth() === +m[2] - 1 ? d : null;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dm(d) { return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1); }
  function hm(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function dayStart(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

  function formatDuration(min) {
    var d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
    if (d) return d + ' j' + (h ? ' ' + h + ' h' : '');
    if (h) return h + ' h' + (m ? ' ' + pad2(m) + ' min' : '');
    return m + ' min';
  }

  /** Début = Date + Heure de prise en charge ; reprise = « Heure de reprise prévue » (heure, ou date + heure si l'incident dépasse la journée). */
  function chrono(v) {
    var out = { start: null, end: null, minutes: 0, multi: false };
    var d0 = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.date || ''), t0 = parseTime(v.heurePrise);
    if (d0 && t0) out.start = new Date(+d0[1], +d0[2] - 1, +d0[3], t0.h, t0.m);
    var t1 = parseTime(v.heure);
    if (out.start && t1) {
      var d1 = parseDay(v.heure, out.start);
      var end = d1 || dayStart(out.start);
      end = new Date(end.getFullYear(), end.getMonth(), end.getDate(), t1.h, t1.m);
      if (!d1 && end <= out.start) end = new Date(end.getTime() + 86400000);
      if (end > out.start) {
        out.end = end;
        out.minutes = Math.round((end - out.start) / 60000);
        out.multi = dayStart(end).getTime() !== dayStart(out.start).getTime();
      }
    }
    return out;
  }

  var BAR = 'height:10px;font-size:0;line-height:0;';
  function seg(pct, color, radius) {
    return pct > 0 ? '<td width="' + pct.toFixed(1) + '%" bgcolor="' + color + '" style="' + BAR + 'background-color:' + color + ';' + (radius || '') + '">&nbsp;</td>' : '';
  }

  /** Frise : barre grise (service normal), rouge (indisponible), verte (rétabli) ; une cellule par jour si l'incident dure plusieurs jours. */
  function timeline(c, labels) {
    var GREY = '#d5dcec', RED = '#EC7C7C', GREEN = '#27AE60';
    var bar, days = '';
    if (!c.end) {
      bar = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' + seg(30, GREY, 'border-radius:5px 0 0 5px;') +
        seg(70, RED, 'border-radius:0 5px 5px 0;') + '</tr></table>';
    } else if (!c.multi) {
      var pad = Math.max(20, c.minutes * 0.25), total = c.minutes + 2 * pad;
      bar = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' + seg(pad / total * 100, GREY, 'border-radius:5px 0 0 5px;') +
        seg(c.minutes / total * 100, RED) + seg(pad / total * 100, GREEN, 'border-radius:0 5px 5px 0;') + '</tr></table>';
    } else {
      var n = Math.round((dayStart(c.end) - dayStart(c.start)) / 86400000) + 1, cells = '';
      if (n <= 8) {
        for (var i = 0; i < n; i++) {
          var day = new Date(c.start.getFullYear(), c.start.getMonth(), c.start.getDate() + i);
          var from = i === 0 ? (c.start.getHours() * 60 + c.start.getMinutes()) / 1440 * 100 : 0;
          var to = i === n - 1 ? (c.end.getHours() * 60 + c.end.getMinutes()) / 1440 * 100 : 100;
          var inner = seg(from, GREY) + seg(to - from, RED) + seg(100 - to, GREEN);
          cells += '<td width="' + (100 / n).toFixed(2) + '%" valign="top" style="padding:0 1px;">' +
            '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius:3px;overflow:hidden;"><tr>' + inner + '</tr></table>' +
            '<div style="' + FONT + 'font-size:11px;color:' + LABEL + ';text-align:center;padding-top:4px;">' + DAYS[day.getDay()] + ' ' + dm(day) + '</div></td>';
        }
        bar = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' + cells + '</tr></table>';
      } else {
        bar = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' + seg(10, GREY, 'border-radius:5px 0 0 5px;') + seg(80, RED) + seg(10, GREEN, 'border-radius:0 5px 5px 0;') + '</tr></table>';
      }
    }
    var when = function (d) { return d ? '<strong>' + dm(d) + ' · ' + hm(d) + '</strong>' : '<strong>—</strong>'; };
    var small = function (t, color) { return '<br><span style="font-size:12px;color:' + (color || LABEL) + ';">' + esc(t) + '</span>'; };
    var dur = c.end ? formatDuration(c.minutes) : '';
    return '<div style="padding:14px 0 6px;">' + bar + '</div>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
      '<td align="left" valign="top" style="' + FONT + 'font-size:13px;color:' + NAVY + ';">' + when(c.start) + small(labels.start) + '</td>' +
      '<td align="center" valign="top" style="' + FONT + 'font-size:13px;color:#B03A3A;">' +
        (dur ? '<strong style="font-size:15px;">' + esc(dur) + '</strong>' + small(labels.duration, '#B03A3A') : '') + '</td>' +
      '<td align="right" valign="top" style="' + FONT + 'font-size:13px;color:#1b7a43;">' + when(c.end) + small(labels.end, '#1b7a43') + '</td></tr></table>';
  }

  function sectionLabel(sec) {
    return '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
      (sec.icon ? '<td valign="middle" style="padding:0 7px 0 0;"><img src="' + esc(assetUrl('ic-' + sec.icon + '.png')) + '" width="16" height="16" alt="" style="display:block;border:0;"></td>' : '') +
      '<td valign="middle" style="' + FONT + 'font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:' + LABEL + ';font-weight:bold;">' + esc(sec.label) + '</td></tr></table>';
  }

  /** Encadré de synthèse du diagnostic : une ligne par section du modèle. */
  function diagnosticCard(def, vars, rawClients) {
    var rows = def.sections.filter(function (sec) { return !sec.when || vars.raw[sec.when]; }).map(function (sec, i) {
      var body = '';
      if (sec.clients) {
        var c = parseClients(rawClients);
        body = c.orders.length || c.notes.length
          ? (c.orders.length ? orderList(c.orders) : '') + c.notes.map(function (n) {
              return '<div style="' + FONT + 'font-size:13px;line-height:1.5;color:#20294E;word-break:break-word;">' + esc(n) + '</div>'; }).join('')
          : '<div style="' + FONT + 'font-size:14px;color:' + LABEL + ';">' + esc(sec.clients.empty || 'Aucune commande impactée.') + '</div>';
        sec = Object.assign({}, sec, { label: sec.label + (c.orders.length ? ' (' + c.orders.length + ')' : '') });
      } else {
        if (sec.title) { var t = fill(sec.title, vars); if (textOf(t).trim()) body += '<div style="' + FONT + 'font-size:16px;font-weight:bold;color:' + NAVY + ';line-height:1.35;">' + t + '</div>'; }
        if (sec.text) { var x = fill(sec.text, vars); if (textOf(x).trim()) body += '<div style="' + FONT + 'font-size:14px;line-height:1.5;color:#20294E;' + (sec.bold ? 'font-weight:bold;' : 'padding-top:3px;') + '">' + x + '</div>'; }
      }
      if (!body) return '';
      return '<tr><td style="padding:12px 16px;' + ';' + 'border-top:1px solid #cdd6ec;">' +
        sectionLabel(sec) + '<div style="padding-top:6px;">' + body + '</div></td></tr>';
    });
    return '<table role="presentation" class="od-summary" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + LIGHT +
      '" style="background-color:' + LIGHT + ';border-radius:6px;margin:0 0 20px;">' + rows.join('').replace('border-top:1px solid #cdd6ec;', '') + '</table>';
  }

  function diagnostic(def, vars, v, notes) {
    var m3 = draft.m3, pn = panne();
    var f = draft.fields, cote = v.cote || '';
    var derived = f.stationBloquee === 'OUI' ? 'Station indisponible pendant toute la durée de l’incident.'
      : f.coteBloque === 'OUI' ? 'Borne de ' + (cote || '[Côté]') + ' indisponible, l’autre côté de la borne est resté utilisable.' : '';
    var titre = pn ? (pn.titreClient || pn.name) : '[Panne à sélectionner]';
    if (pn && !pn.titreClient) notes.warn.push('Panne « ' + pn.name + ' » : pas de titre client dans la base Pannes (le titre interne est utilisé).');
    if (pn && !pn.descClient && !m3.desc.trim()) notes.warn.push('Panne « ' + pn.name + ' » : pas de description client dans la base Pannes.');
    var more = {
      panneTitre: esc(titre), panneDesc: esc(m3.desc.trim() || (pn && pn.descClient) || ''),
      impactService: esc((pn && pn.impactClient) || derived), intervention: esc(m3.intervention.trim())
    };
    Object.keys(more).forEach(function (k) { vars[k] = more[k]; });
    vars.raw.intervention = m3.intervention.trim();
    var c = chrono(v);
    var head = '<div style="' + FONT + 'font-size:22px;font-weight:bold;color:' + NAVY + ';line-height:1.25;">' + vars.site + '</div>' +
      '<div style="' + FONT + 'font-size:13px;color:' + LABEL + ';padding-top:2px;">' + (v.id ? 'Ticket ' + esc(v.id) : '') +
      (c.start ? (v.id ? ' · ' : '') + 'Incident du ' + dm(c.start) : '') + '</div>' + timeline(c, def.timeline);
    return { head: head, chrono: c };
  }

  /** Cas courant -> { subject, banner, color, body, cardHtml, bornes }. Données : mail-templates.js. */
  function standard(v) {
    var key = caseKey(), t = templates(), def = t.cases[key];
    var vars = templateVars(v);
    var color = t.colors[def.color] || NAVY;
    var subject = textOf(fill(def.subject, vars));
    if (def.layout === 'diagnostic') {
      var notes = { warn: [] }, d = diagnostic(def, vars, v, notes);
      subject = textOf(fill(def.subject, vars));
      return { key: key, color: color, banner: def.status, subject: subject, body: renderParagraphs(def.text, vars),
        headHtml: d.head, cardHtml: diagnosticCard(def, vars, v.clients), cardAfter: true, bornes: null, warn: notes.warn };
    }
    return {
      key: key, color: color, banner: def.status,
      subject: subject,
      body: renderParagraphs(def.text, vars),
      cardHtml: renderCard(def, vars, v.clients, color),
      bornes: bornes(key)
    };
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

  /** Prénom = premier mot du nom (une seule personne dans la signature). */
  function firstName(full) {
    var m = String(full || '').trim().match(/^\S+/);
    return m ? m[0] : '';
  }

  /** Formule de politesse et signature : classique, ou avec le prénom de la personne. */
  /** Signature : bloc OUIDROP (logo, filet, nom, coordonnées) + bandeau de pied de page. */
  function signature() {
    var navy = '#0d2e5b', cfg = window.OUIDROP_CONFIG || {};
    var name = firstName(draft.person) || 'Maintenance';
    var logo = cfg.signatureLogo || assetUrl('logo-o.png');
    var title = 'font-family:\'Saira Condensed\',Arial,sans-serif;font-weight:bold;text-transform:uppercase;';
    var inter = 'font-family:\'Inter\',Arial,sans-serif;';
    var card =
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
      '<td width="38" valign="middle" style="width:38px;vertical-align:middle;"><img src="' + esc(logo) + '" alt="OUIDROP" width="38" height="70" style="display:block;width:38px;height:auto;border:0;"></td>' +
      '<td width="20" style="width:20px;font-size:0;line-height:0;">&nbsp;</td>' +
      '<td width="2" valign="middle" style="width:2px;vertical-align:middle;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
        '<td height="77" style="height:77px;font-size:0;line-height:0;border-left:2px solid ' + navy + ';">&nbsp;</td></tr></table></td>' +
      '<td width="20" style="width:20px;font-size:0;line-height:0;">&nbsp;</td>' +
      '<td valign="middle" style="vertical-align:middle;text-align:left;"><p style="font-size:14px;mso-line-height-rule:exactly;color:' + navy + ';line-height:21px;margin:0;padding:0;">' +
        '<span style="font-size:14px;' + title + '">' + esc(name) + '</span><br>' +
        '<span style="font-size:12px;' + title + '">Support technique</span><br>' +
        '<span style="font-size:15px;line-height:23px;' + inter + '">(+33) 9 70 70 22 23 &bull; <a href="mailto:maintenance@ouidrop.fr" style="color:' + navy + ';text-decoration:none;">maintenance@ouidrop.fr</a></span><br>' +
        '<span style="font-size:16px;line-height:24px;' + inter + '"><a href="https://ouidrop.fr" style="color:' + navy + ';text-decoration:none;">ouidrop.fr</a></span>' +
      '</p></td></tr></table>';
    return p('Nous restons disponibles et joignables au ' + PHONE + '.') +
      p('Cordialement,', 'margin-bottom:12px;') + card +
      '';
  }

  /** Bandeau pleine largeur en bas du mail (config.signatureBanner, sinon assets/banniere-bas.png). */
  function footerBanner() {
    return (window.OUIDROP_CONFIG || {}).signatureBanner || assetUrl('banniere-bas.png');
  }

  function wrap(subject, color, banner, body, cardHtml, borneInfo, headHtml, cardAfter) {
    var borneChip = borneInfo
      ? '<td class="od-bornes" align="right" valign="middle" style="padding-left:12px;white-space:nowrap;">' +
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="right"><tr><td bgcolor="#ffffff" style="background-color:#ffffff;border-radius:8px;padding:6px 8px;">' +
        '<img class="od-borne-img" src="' + esc(assetUrl(borneInfo.file)) + '" height="44" alt="' + esc(borneInfo.text) + '" title="' + esc(borneInfo.text) +
        '" style="display:block;border:0;height:44px;width:auto;"></td></tr></table></td>' : '';
    return '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(subject) + '</title>' +
      '<style>@media only screen and (max-width:599px){.od-card{width:100%!important;border-radius:0!important}' +
      '.od-pad{padding-left:16px!important;padding-right:16px!important}.od-outer{padding:0!important}' +
      '.od-head{padding:12px 16px!important;border-radius:0!important}.od-title{font-size:15px!important;letter-spacing:.02em!important}' +
      '.od-logo-img{width:16px!important;height:auto!important}.od-logo{width:24px!important}' +
      '.od-borne-img{height:34px!important}.od-bornes{padding-left:8px!important}' +
      '.od-cell{display:block!important;width:100%!important;box-sizing:border-box!important;padding:8px 14px!important}}</style></head>' +
      '<body style="margin:0;padding:0;background-color:#f2f4f6;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f2f4f6" style="background-color:#f2f4f6;">' +
      '<tr><td align="center" class="od-outer" style="padding:20px 0;">' +
      '<table role="presentation" class="od-card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;background-color:#ffffff;border-radius:6px;box-shadow:0 2px 8px rgba(32,41,78,0.12);">' +
      '<tr><td class="od-head" bgcolor="' + color + '" style="background-color:' + color + ';border-radius:6px 6px 0 0;padding:16px 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
      '<td class="od-logo" width="34" valign="middle" style="width:34px;"><img class="od-logo-img" src="' + esc(assetUrl('logo-o-white.png')) +
      '" width="20" height="38" alt="OUIDROP" style="display:block;border:0;"></td>' +
      '<td class="od-title" valign="middle" style="' + FONT + 'font-size:18px;font-weight:bold;text-transform:uppercase;letter-spacing:.03em;color:#ffffff;text-align:left;">' + esc(banner) + '</td>' +
      borneChip + '</tr></table></td></tr>' +
      (headHtml ? '<tr><td id="od-head" class="od-pad" style="padding:24px 32px 0;' + TEXT + '">' + headHtml + '</td></tr>' : '') +
      (cardHtml && !cardAfter ? '<tr><td id="od-card" class="od-pad" style="padding:24px 32px 0;' + TEXT + '">' + cardHtml + '</td></tr>' : '') +
      '<tr><td id="od-body" class="od-pad" style="padding:' + (cardHtml && !cardAfter ? '4px' : headHtml ? '20px' : '24px') + ' 32px ' + (cardAfter ? '12px' : '4px') + ';' + TEXT + '">' + body + '</td></tr>' +
      (cardHtml && cardAfter ? '<tr><td id="od-card" class="od-pad" style="padding:0 32px;' + TEXT + '">' + cardHtml + '</td></tr>' : '') +
      '<tr><td id="od-signature" class="od-pad" style="padding:0 32px 20px;' + TEXT + '">' + signature() + '</td></tr>' +
      '<tr><td id="od-footer" style="padding:0;font-size:0;line-height:0;border-radius:0 0 6px 6px;"><img src="' + esc(footerBanner()) +
      '" alt="OUIDROP" width="600" style="display:block;width:100%;max-width:100%;height:auto;border:0;"></td></tr>' +
      '</table></td></tr></table></body></html>';
  }

  /** E-mail complet à partir de la saisie (retouches comprises). */
  function buildEmail() {
    var v = values();
    var notes = { unknown: [], hidden: [], custom: false, warn: [] };
    var r;
    if (isCustom()) {
      r = { color: draft.banner.color, banner: draft.banner.text || 'Information', subject: '', body: p('Bonjour,') + p('<br>') };
    } else {
      r = standard(v);
      var model = panne();
      var n = draft.slot === 'Email 1' ? '1' : draft.slot === 'Email 2' && draft.variant !== 'ralenti' ? '2' : '';
      if (model && n) {
        if (model['objet' + n].trim()) r.subject = customSubject(model['objet' + n], v, notes);
        if (model['corps' + n].trim()) {
          r.body = customBody(model['corps' + n], v, notes);
          notes.custom = true;
          notes.clientsMissing = false; // les clients sont toujours affichés dans la carte de synthèse
        }
      }
    }
    if (r.warn) notes.warn = notes.warn.concat(r.warn);
    var subject = draft.subject !== null ? draft.subject : r.subject;
    var body = draft.body !== null ? draft.body : r.body;
    return { subject: subject, html: wrap(subject, r.color, r.banner, body, r.cardHtml, r.bornes, r.headHtml, r.cardAfter), notes: notes };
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
    if (!editMode()) return;
    cell.contentEditable = 'true';
    cell.style.outline = '2px dashed #3B82F6';
    var context = draft;
    observer = new MutationObserver(function () {
      if (context !== draft) return;
      var first = draft.body === null;
      draft.body = cell.innerHTML;
      sizeFrame();
      if (first) renderValidation();
      else renderValidationSoon();
    });
    observer.observe(cell, { childList: true, subtree: true, characterData: true });
    // Collage en texte brut pour ne pas importer de mise en forme étrangère.
    cell.addEventListener('paste', function (e) {
      e.preventDefault();
      doc.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    cell.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  var validationTimer = null;
  function renderValidationSoon() {
    clearTimeout(validationTimer);
    validationTimer = setTimeout(renderValidation, 250);
  }

  function renderPreview() {
    stopObserving();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(function () {
      if (!draft) return;
      $('#preview-frame').srcdoc = buildEmail().html;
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
    $('#f-number').textContent = t.shortId || (t.number ? 'ID ' + t.number : '');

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

    if (document.activeElement !== $('#f-date')) $('#f-date').value = f.date;
    if (document.activeElement !== $('#f-prise')) $('#f-prise').value = f.heurePrise;
    if (document.activeElement !== $('#f-heure')) $('#f-heure').value = f.heureReprise;
    if (document.activeElement !== $('#f-clients')) $('#f-clients').value = f.clientsImpactes;
    fillSelect($('#f-duree'), unique((options.duree || []).concat(f.duree)).map(function (d) {
      return { value: d, label: d };
    }), f.duree);
  }

  function renderFault() {
    var t = state.ticket, codes = t.codesErreur || [], where = t.emplacements || [], what = t.descriptions || [];
    var out = $('#fault-info');
    if (!codes.length && !where.length && !what.length) {
      out.innerHTML = '<p class="muted">Aucun code erreur renseigné sur ce ticket.</p>';
      return;
    }
    var aligned = codes.length && [where, what].every(function (l) { return !l.length || l.length === codes.length; });
    if (aligned) {
      out.innerHTML = codes.map(function (c, i) {
        return '<div class="fault"><div class="fault-code">' + esc(c) + '</div>' +
          '<div class="fault-loc">' + (where[i] ? icon('pin') + esc(where[i]) : '') + '</div>' +
          '<div class="fault-desc">' + esc(what[i] || '') + '</div></div>';
      }).join('');
      return;
    }
    var list = function (items) {
      return '<ul class="fault-list">' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
    };
    out.innerHTML = (codes.length ? '<div class="pills">' + codes.map(function (c) { return '<span class="fault-code">' + esc(c) + '</span>'; }).join('') + '</div>' : '') +
      (where.length ? '<div class="fault-loc">' + icon('pin') + 'Emplacement</div>' + list(where) : '') +
      (what.length ? '<div class="fault-loc">Description</div>' + list(what) : '');
  }

  function renderSignature() {
    var people = state.ticket.personnes || [];
    $('#dl-people').innerHTML = people.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('');
    if (document.activeElement !== $('#f-person')) $('#f-person').value = draft.person;
    var name = firstName(draft.person);
    $('#person-hint').textContent = name ? 'Signé « ' + name + ' », Support Technique Ouidrop.' :
      'Signature maintenance classique (Support Technique Ouidrop).';
  }

  function renderSlot() {
    $$('#slot-selector button').forEach(function (b) { b.classList.toggle('active', b.dataset.slot === draft.slot); });
    $('#variant-box').hidden = draft.slot !== 'Email 2' || !!tempZone();
    $$('#variant-selector button').forEach(function (b) { b.classList.toggle('active', b.dataset.variant === draft.variant); });
    $('#card-panne').hidden = isCustom();
    var m3 = draft.slot === 'Email 3' && !tempZone();
    $('#m3-panel').hidden = !m3;
    if (m3) {
      if (document.activeElement !== $('#m3-inter')) $('#m3-inter').value = draft.m3.intervention;
      if (document.activeElement !== $('#m3-desc')) $('#m3-desc').value = draft.m3.desc;
      var ch = chrono(values());
      $('#m3-chrono').textContent = ch.end ? 'Durée calculée : ' + formatDuration(ch.minutes) + (ch.multi ? ' (sur plusieurs jours)' : '') :
        (state.ticket.dureeCalc ? 'Durée Notion : ' + state.ticket.dureeCalc : 'Durée non calculable : renseignez la date, l’heure de prise en charge et la reprise.');
    }
    $('#custom-panel').hidden = !isCustom();
    if (isCustom()) {
      if (document.activeElement !== $('#custom-banner')) $('#custom-banner').value = draft.banner.text;
      $('#custom-color').value = draft.banner.color;
    }

    var status = state.ticket.statuses[draft.slot];
    var html;
    if (isCustom()) {
      html = '<div class="alert alert-blue">' + icon('info') + '<span>Mail libre : les statuts Email 1, 2 et 3 du ticket ne sont pas modifiés.</span></div>';
    } else {
      html = '<div class="muted">Statut Notion : <span class="badge">' + esc(status || '—') + '</span></div>';
      if (status === 'Envoyé') {
        html += '<div class="alert alert-orange">' + icon('alert') + '<strong>Cet e-mail est déjà marqué comme Envoyé sur Notion</strong></div>';
      } else if (status === 'Erreur d\'envoi') {
        html += '<div class="alert alert-red">' + icon('alert') + '<span><span class="badge badge-red">Erreur d\'envoi</span> Vérifiez les destinataires puis réessayez.</span></div>';
      } else if (draft.transmitted[draft.slot]) {
        html += '<div class="alert alert-blue">' + icon('info') + '<span>Transmis à Make, en attente de confirmation dans Notion.</span></div>';
      }
    }
    $('#slot-alert').innerHTML = html;
  }

  function renderPannes() {
    var pannes = state.ref.pannes.slice();
    var site = draft ? draft.fields.site : '';
    var here = function (x) { return !!site && x.sites.some(function (id) { return App.sameId(id, site); }); };
    pannes.sort(function (a, b) { return (here(b) - here(a)) || a.name.localeCompare(b.name, 'fr'); });
    var families = unique(pannes.map(function (x) { return x.famille; })).sort();
    if (families.indexOf(filter.famille) === -1) filter.famille = '';
    $('#panne-familles').hidden = !families.length;
    var famLabel = $('#lbl-famille');
    if (famLabel) famLabel.hidden = !families.length && !(state.options.familles || []).length;
    $('#panne-familles').innerHTML = (families.length ? [''] : []).concat(families).map(function (f) {
      return '<button type="button" class="pill" data-famille="' + esc(f) + '" aria-pressed="' + (f === filter.famille) + '">' + esc(f || 'Toutes') + '</button>';
    }).join('');

    var query = norm(filter.search);
    var list = pannes.filter(function (x) {
      return (!filter.famille || x.famille === filter.famille) && (!query || norm(x.name + ' ' + x.famille).indexOf(query) !== -1);
    });
    $('#panne-list').innerHTML = list.map(function (x) {
      return '<button type="button" class="panne-item' + (draft && x.id === draft.panneId ? ' active' : '') + '" data-id="' + esc(x.id) + '">' +
        '<span>' + esc(x.name) + (here(x) ? ' <span class="badge badge-orange">Ce site</span>' : '') + '</span>' +
        (x.famille ? '<span class="muted">' + esc(x.famille) + '</span>' : '') + '</button>';
    }).join('') || '<p class="muted">Aucune panne trouvée.</p>';

    var selected = panne();
    var note = $('#panne-consigne');
    note.hidden = !(selected && selected.consignes.trim());
    note.innerHTML = note.hidden ? '' : icon('bulb') + '<span><strong>Consigne interne :</strong> ' + esc(selected.consignes) + '</span>';
  }

  function renderRecipients() {
    var list = recipients();
    var test = isTest(), auto = isTestSite();
    var toggle = $('#test-toggle');
    toggle.checked = test;
    toggle.disabled = auto;

    var tags = function (kind, emails) {
      return emails.map(function (e) {
        return '<span class="pill">' + esc(e) + (test ? '' : ' <button type="button" data-kind="' + kind + '" data-remove="' + esc(e) + '" aria-label="Retirer ' + esc(e) + '">' + icon('x') + '</button>') + '</span>';
      }).join('') || '<span class="muted">Aucun destinataire</span>';
    };
    var effective = test ? { to: [state.config.testEmail], cc: [state.config.testEmail] } : list;
    $('#to-tags').innerHTML = tags('to', effective.to);
    $('#cc-tags').innerHTML = tags('cc', effective.cc);
    $('#to-input').disabled = $('#cc-input').disabled = test;

    $('#test-banner').hidden = !test;
    $('#test-banner').innerHTML = test ? icon('flask') + '<span><strong>MODE TEST' + (auto ? ' (machine de test)' : '') +
      '</strong> : le mail part uniquement vers ' + esc(state.config.testEmail) + '. Le statut Notion de l’e-mail ne change pas.</span>' : '';
    $('#prod-recipients').hidden = !test;
    $('#prod-recipients').textContent = test ? 'En production — À : ' + (list.to.join(', ') || 'personne') +
      ' | CC : ' + (list.cc.join(', ') || 'personne') : '';
  }

  function validate(mail) {
    var f = draft.fields, errors = [];
    if (!f.site) errors.push('Site à renseigner');
    else if (!App.machineName(f.site)) errors.push('Site absent du cache : actualisez les données');
    if (isCustom()) {
      if (draft.body === null || !textOf(draft.body).trim()) errors.push('Rédigez le message dans l’aperçu');
    } else if (!tempZone()) {
      var yn = ['OUI', 'NON'];
      if (yn.indexOf(f.stationBloquee) === -1) errors.push('Station bloquée à renseigner');
      if (yn.indexOf(f.coteBloque) === -1) errors.push('Côté bloqué à renseigner');
      if (yn.indexOf(f.stationBloquee) !== -1 && f.stationBloquee === f.coteBloque) {
        errors.push('Station bloquée et Côté bloqué ne peuvent pas avoir la même valeur');
      }
      if (f.coteBloque === 'OUI' && !f.cote.length) errors.push('Côté obligatoire');
      if (draft.slot === 'Email 3') {
        var ch = chrono(values());
        if (!draft.panneId) errors.push('Email 3 : sélectionnez la panne');
        if (!ch.start) errors.push('Email 3 : date et heure de prise en charge à renseigner');
        else if (!ch.end) errors.push('Email 3 : heure de reprise à renseigner (JJ/MM HHhMM si l’incident dépasse la journée)');
      }
      if (draft.slot === 'Email 2' && draft.variant === 'ralenti') {
        if (f.coteBloque !== 'OUI') errors.push('Service ralenti : Côté bloqué doit être OUI');
      } else if (draft.slot === 'Email 2' && !validDuration(f.duree)) {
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
    if (draft.body !== null && !isCustom()) warnings.push('Texte retouché : les changements du formulaire ne sont plus répercutés dans le corps (« Réinitialiser le modèle » pour revenir au texte automatique).');
    else if (mail.notes.custom) {
      if (mail.notes.hidden.length) warnings.push('Lignes du modèle masquées (valeur vide : ' + unique(mail.notes.hidden).join(', ') + ').');
      if (mail.notes.clientsMissing) warnings.push('Le modèle de cette panne ne mentionne pas les clients impactés.');
    }
    (mail.notes.warn || []).forEach(function (w) { warnings.push(w); });
    $('#send-warnings').innerHTML = warnings.map(function (w) { return '<div class="alert alert-orange">' + icon('alert') + '<span>' + esc(w) + '</span></div>'; }).join('');

    $('#btn-send').disabled = busy || errors.length > 0;
    $('#btn-save').disabled = busy || !isDirty();
    $('#btn-send').innerHTML = busy ? 'Patientez…' : isTest() ? icon('flask') + ' Envoyer le mail de test' : icon('send') + ' Envoyer le mail';
    $('#btn-edit').setAttribute('aria-pressed', editMode());
    $('#btn-edit').disabled = isCustom();
    $('#btn-copy').disabled = !draft;
  }

  function renderAll() {
    if (!draft || !state.ticket) { renderPannes(); return; }
    renderSlot();
    renderFault();
    renderPannes();
    renderForm();
    renderSignature();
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
      var station = impact.indexOf('station') !== -1, side = impact.indexOf('cote') !== -1;
      if (impact.indexOf('temp') === -1) {
        if (station && !side) { draft.fields.stationBloquee = 'OUI'; draft.fields.coteBloque = 'NON'; }
        if (side && !station) { draft.fields.stationBloquee = 'NON'; draft.fields.coteBloque = 'OUI'; }
      }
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

    var test = isTest(), list = recipients(), custom = isCustom();
    var status = ticket.statuses[slot];
    var resend = !test && !custom && (status === 'Envoyé' || !!draft.transmitted[slot]);
    var label = custom ? 'ce mail libre' : slot;
    var message = (resend ? 'Attention : ' + slot + ' a DÉJÀ été envoyé. Renvoyer quand même ?\n\n' : 'Confirmer l\'envoi de ' + label + ' ?\n\n') +
      'Objet : ' + mail.subject + '\n' +
      (test ? 'TEST vers ' + state.config.testEmail
        : 'À (' + list.to.length + ') : ' + list.to.join(', ') + '\nCC (' + list.cc.length + ') : ' + (list.cc.join(', ') || '—')) +
      (draft.body !== null && !custom ? '\n\nLe texte a été retouché manuellement.' : '');
    if (!window.confirm(message)) return;

    var selected = panne();
    var sent = changedFields();
    setBusy(true);
    try {
      var result = await App.api('sendEmail', {
        ticketId: ticket.id,
        emailSlot: slot,
        variant: draft.variant,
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
      if (!result.isTest && !custom) {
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

  /* ===================== COPIE VERS GMAIL ===================== */

  /** Copie du contenu mis en forme, sans passer par l'envoi. */
  async function copyMail() {
    if (!draft) return;
    var parsed = new DOMParser().parseFromString(buildEmail().html, 'text/html');
    var html = parsed.body.innerHTML;
    var frameDoc = $('#preview-frame').contentDocument;
    var text = frameDoc && frameDoc.body ? frameDoc.body.innerText : parsed.body.textContent;
    try {
      if (!(navigator.clipboard && window.ClipboardItem)) throw new Error('clipboard');
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' })
      })]);
    } catch (e) {
      // Repli : sélection d'une copie invisible puis commande de copie.
      var holder = document.createElement('div');
      holder.innerHTML = html;
      holder.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(holder);
      var range = document.createRange();
      range.selectNodeContents(holder);
      var selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      var ok = document.execCommand('copy');
      selection.removeAllRanges();
      holder.remove();
      if (!ok) return App.toast('Copie impossible : sélectionnez l\'aperçu et copiez-le à la main.', 'error');
    }
    App.toast('Mail copié : collez-le dans Gmail (Ctrl+V). N\'oubliez pas l\'objet.', 'success');
  }

  async function copySubject() {
    if (!draft) return;
    var subject = buildEmail().subject;
    try {
      await navigator.clipboard.writeText(subject);
    } catch (e) {
      var input = document.createElement('textarea');
      input.value = subject;
      input.style.cssText = 'position:fixed;left:-9999px;';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    App.toast('Objet copié.', 'success');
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
    if (!data.nom || !data.impact) return App.toast('Panne et impact sont obligatoires.', 'error');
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
      editing = false;
      renderAll();
    });
    click('#variant-selector', '[data-variant]', function (b) {
      if (!draft || b.dataset.variant === draft.variant || !confirmDiscard()) return;
      resetOverrides();
      draft.variant = b.dataset.variant;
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
    [['#f-date', 'date', 'change'], ['#f-prise', 'heurePrise', 'input'], ['#m3-inter', 'm3.intervention', 'input'], ['#m3-desc', 'm3.desc', 'input'],
      ['#f-heure', 'heureReprise', 'input'], ['#f-clients', 'clientsImpactes', 'input'], ['#f-duree', 'duree', 'change']]
      .forEach(function (b) {
        $(b[0]).addEventListener(b[2], function (e) {
          if (b[1].indexOf('m3.') === 0) draft.m3[b[1].slice(3)] = e.target.value;
          else draft.fields[b[1]] = e.target.value;
          if (b[0] === '#f-date' || b[0] === '#f-prise' || b[0] === '#f-heure') renderSlot();
          renderPreview();
          renderValidation();
        });
      });
    $('#f-person').addEventListener('input', function (e) {
      draft.person = e.target.value;
      renderSignature();
      renderPreview();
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
    $('#custom-banner').addEventListener('input', function (e) {
      draft.banner.text = e.target.value;
      renderPreview();
    });
    $('#custom-color').addEventListener('change', function (e) {
      draft.banner.color = e.target.value;
      renderPreview();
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
    $('#btn-copy').addEventListener('click', copyMail);
    $('#btn-copy-subject').addEventListener('click', copySubject);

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
    draft = { slot: 'Email 1', variant: 'retabli', fields: fieldsFromTicket(ticket), panneId: '', testManual: false,
      m3: { intervention: '', desc: '' }, subject: null, body: null, transmitted: {}, person: (ticket.personnes || [])[0] || '',
      banner: { text: 'Information', color: '#20294E' } };
    var linked = (ticket.panneIds || []).map(function (id) {
      return state.ref.pannes.filter(function (p) { return App.sameId(p.id, id); })[0];
    }).filter(Boolean)[0];
    if (linked) draft.panneId = linked.id;
    resetManual();
    filter = { search: '', famille: '' };
    $('#panne-search').value = '';
    renderAll();
  });
  // Nouvelles données de référence : la saisie (draft) est conservée.
  App.on('reference:updated', renderAll);
  App.on('tab', function (tab) { if (tab === 'mail' && draft) setTimeout(sizeFrame, 150); });
})();
