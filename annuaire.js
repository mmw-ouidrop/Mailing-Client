/**
 * OUIDROP Mailer - Onglet "Annuaire".
 */
(function () {
  'use strict';

  var App = window.App;
  var $ = App.$, $$ = App.$$, esc = App.esc, state = App.state;

  var DEFAULT_SKILLS = ['Informatique', 'Service Client / Responsable', 'Electrique', 'Mécanique'];
  var FLAGS = { email1: 'Email 1', email2: 'Email 2', ccInterne: 'CC Interne' };
  var FIELDS = ['name', 'email', 'telephone', 'fonction', 'niveau', 'confiance',
    'email1', 'email2', 'email3', 'ccInterne', 'droppers', 'skills'];
  var EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

  var filters = { skills: [], noEmail: false };
  var queues = {};    // écritures en série, par contact
  var inFlight = {};  // nombre d'écritures en cours, par contact
  var saving = {};    // interrupteurs en cours d'enregistrement ("id|champ")
  var modal = null;   // { contact, droppers, skills }

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  }

  function unique(list) {
    return list.filter(function (v, i) { return v && list.indexOf(v) === i; });
  }

  function byName(a, b) { return a.name.localeCompare(b.name, 'fr'); }

  function contact(id) {
    return state.ref.annuaire.filter(function (c) { return c.id === id; })[0];
  }

  function allSkills() {
    var used = [];
    state.ref.annuaire.forEach(function (c) { used = used.concat(c.skills); });
    return unique(DEFAULT_SKILLS.concat(state.options.skills || [], used));
  }

  function hasMachine(list, id) {
    return list.some(function (x) { return App.sameId(x, id); });
  }

  /* ===================== LISTE ET FILTRES ===================== */

  function filtered() {
    var query = norm($('#dir-search').value);
    var digits = query.replace(/[\s.()+-]/g, '');
    var phoneQuery = /^\d{3,}$/.test(digits) ? digits : '';
    var machine = $('#dir-machine').value;
    var checks = { email1: $('#dir-email1').value, email2: $('#dir-email2').value, ccInterne: $('#dir-cc').value };

    return state.ref.annuaire.filter(function (c) {
      if (query && norm([c.name, c.email, c.fonction, c.telephone].join(' ')).indexOf(query) === -1 &&
          !(phoneQuery && String(c.telephone).replace(/\D/g, '').indexOf(phoneQuery) !== -1)) return false;
      if (machine === 'none' && c.droppers.length) return false;
      if (machine && machine !== 'none' && !hasMachine(c.droppers, machine)) return false;
      if (filters.noEmail && c.email) return false;
      // Plusieurs skills sélectionnés : au moins un suffit.
      if (filters.skills.length && !filters.skills.some(function (s) { return c.skills.indexOf(s) !== -1; })) return false;
      return Object.keys(checks).every(function (k) { return checks[k] === '' || c[k] === (checks[k] === '1'); });
    }).sort(byName);
  }

  function badges(list) {
    return '<div class="pills">' + (list.map(function (v) { return '<span class="badge">' + esc(v) + '</span>'; }).join('') || '—') + '</div>';
  }

  function toggle(c, key) {
    return '<label class="switch" title="' + FLAGS[key] + '"><input type="checkbox" data-flag="' + key + '" data-id="' + esc(c.id) + '"' +
      ' aria-label="' + esc(FLAGS[key] + ' - ' + c.name) + '"' + (c[key] ? ' checked' : '') +
      (saving[c.id + '|' + key] ? ' disabled' : '') + '><span></span></label>';
  }

  function row(c) {
    var email = c.email
      ? '<a href="mailto:' + esc(c.email) + '">' + esc(c.email) + '</a>'
      : '<button type="button" class="pill badge-orange" data-edit="' + esc(c.id) + '" data-focus="email">' + App.icon('alert') + ' Pas d\'email</button>';
    var phone = c.telephone
      ? '<a href="tel:' + esc(c.telephone.replace(/[^\d+]/g, '')) + '">' + esc(c.telephone) + '</a>' : '';
    var show = function (v) { return v === null || v === undefined || v === '' ? '—' : esc(v); };
    return '<tr><td><strong>' + esc(c.name) + '</strong><div class="muted">' + esc(c.fonction) + '</div></td>' +
      '<td>' + email + '<div>' + phone + '</div></td>' +
      '<td>' + badges(c.droppers.map(function (id) { return App.machineName(id) || 'Machine inconnue'; })) + '</td>' +
      '<td>' + badges(c.skills) + '</td>' +
      '<td>' + show(c.niveau) + ' / ' + show(c.confiance) + '</td>' +
      '<td>' + toggle(c, 'email1') + '</td><td>' + toggle(c, 'email2') + '</td><td>' + toggle(c, 'ccInterne') + '</td>' +
      '<td><button type="button" class="btn btn-sm" data-edit="' + esc(c.id) + '">' + App.icon('pencil') + ' Modifier</button></td></tr>';
  }

  function renderFilters() {
    var select = $('#dir-machine');
    var current = select.value;
    select.innerHTML = '<option value="">Toutes les machines</option><option value="none">Sans machine rattachée</option>' +
      state.ref.machines.slice().sort(byName).map(function (m) {
        return '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>';
      }).join('');
    select.value = current;
    if (select.selectedIndex === -1) select.value = '';

    var skills = allSkills();
    filters.skills = filters.skills.filter(function (s) { return skills.indexOf(s) !== -1; });
    $('#dir-skills').innerHTML = skills.map(function (s) {
      return '<button type="button" class="pill" data-skill="' + esc(s) + '" aria-pressed="' + (filters.skills.indexOf(s) !== -1) + '">' + esc(s) + '</button>';
    }).join('');
    $('#dir-noemail').setAttribute('aria-pressed', filters.noEmail);
  }

  function renderTable() {
    var active = document.activeElement;
    var focused = active && active.dataset && active.dataset.flag ? { id: active.dataset.id, flag: active.dataset.flag } : null;
    var list = filtered();
    $('#dir-body').innerHTML = list.map(row).join('') || '<tr><td colspan="9" class="muted">Aucun contact trouvé.</td></tr>';
    $('#dir-count').textContent = list.length + ' / ' + state.ref.annuaire.length + ' contact(s)';
    if (focused) {
      var again = $$('#dir-body [data-flag="' + focused.flag + '"]').filter(function (el) { return el.dataset.id === focused.id; })[0];
      if (again) again.focus();
    }
  }

  function render() {
    renderFilters();
    renderTable();
  }

  /* ===================== INTERRUPTEURS (mise à jour optimiste) ===================== */

  function setFlag(id, key, value) {
    var current = contact(id);
    if (!current) return;
    if (value && !current.email) {
      renderTable();
      App.toast('Renseignez l\'e-mail : la case « ' + FLAGS[key] + ' » sera activée à l\'enregistrement.', 'error');
      openContact(current, 'email', key);
      return;
    }
    var patch = function (v) {
      var next = Object.assign({}, contact(id));
      next[key] = v;
      App.upsert('annuaire', next); // met à jour mémoire, cache et affichage
    };
    var token = id + '|' + key;
    var fields = {};
    fields[key] = value;
    saving[token] = true;
    inFlight[id] = (inFlight[id] || 0) + 1;
    patch(value);

    queues[id] = (queues[id] || Promise.resolve()).then(async function () {
      try {
        var server = await App.api('updateContact', { contactId: id, fields: fields });
        delete saving[token];
        // La réponse complète n'est appliquée que s'il ne reste aucune écriture en attente.
        if (--inFlight[id] === 0) App.upsert('annuaire', server); else renderTable();
      } catch (err) {
        delete saving[token];
        inFlight[id]--;
        if (contact(id)) patch(!value);
        App.toast(current.name + ' : ' + FLAGS[key] + ' non enregistré. ' + err.message, 'error');
      }
    });
  }

  /* ===================== MODALE CRÉATION / MODIFICATION ===================== */

  function field(name) { return $('#contact-form').elements.namedItem(name); }

  function renderDroppers() {
    var query = norm($('#c-droppers-search').value);
    var known = state.ref.machines.slice().sort(byName).filter(function (m) { return !query || norm(m.name).indexOf(query) !== -1; });
    $('#c-droppers').innerHTML = known.map(function (m) {
      return '<label><input type="checkbox" value="' + esc(m.id) + '"' + (hasMachine(modal.droppers, m.id) ? ' checked' : '') + '> ' + esc(m.name) + '</label>';
    }).join('') || '<span class="muted">Aucune machine.</span>';
  }

  function renderModalSkills() {
    $('#c-skills').innerHTML = unique(allSkills().concat(modal.skills)).map(function (s) {
      return '<button type="button" class="pill" data-skill="' + esc(s) + '" aria-pressed="' + (modal.skills.indexOf(s) !== -1) + '">' + esc(s) + '</button>';
    }).join('');
  }

  function openContact(c, focus, enableFlag) {
    modal = { contact: c || null, droppers: c ? c.droppers.slice() : [], skills: c ? c.skills.slice() : [] };
    $('#contact-form').reset();
    $('#contact-title').textContent = c ? 'Modifier : ' + c.name : 'Nouveau contact';
    ['name', 'email', 'telephone', 'fonction', 'niveau', 'confiance'].forEach(function (k) {
      field(k).value = c && c[k] !== null && c[k] !== undefined ? c[k] : '';
    });
    ['email1', 'email2', 'email3', 'ccInterne'].forEach(function (k) {
      field(k).checked = !!(c && c[k]) || k === enableFlag;
    });
    $('#c-email3').hidden = !state.ref.annuaire.some(function (x) { return x.hasEmail3; });
    var fonctions = unique((state.options.fonctions || []).concat(state.ref.annuaire.map(function (x) { return x.fonction; })));
    $('#dl-fonctions').innerHTML = fonctions.map(function (f) { return '<option value="' + esc(f) + '">'; }).join('');
    $('#c-droppers-search').value = '';
    renderDroppers();
    renderModalSkills();
    $('#dlg-contact').showModal();
    field(focus || 'name').focus();
  }

  function readForm() {
    var text = function (k) { return field(k).value.trim(); };
    var number = function (k) { return text(k) === '' ? null : Number(text(k)); };
    var out = {
      name: text('name'), email: text('email'), telephone: text('telephone'), fonction: text('fonction'),
      niveau: number('niveau'), confiance: number('confiance'),
      droppers: modal.droppers.slice(), skills: modal.skills.slice()
    };
    ['email1', 'email2', 'email3', 'ccInterne'].forEach(function (k) { out[k] = field(k).checked; });
    if ($('#c-email3').hidden) delete out.email3;
    return out;
  }

  function differs(a, b) {
    if (Array.isArray(a)) return a.slice().sort().join('|') !== (b || []).slice().sort().join('|');
    return String(a === null || a === undefined ? '' : a) !== String(b === null || b === undefined ? '' : b);
  }

  async function saveContact() {
    var context = modal, original = context.contact;
    var button = $('#contact-form [type=submit]');
    var values = readForm();
    var wantsFlag = values.email1 || values.email2 || values.email3 || values.ccInterne;

    if (!values.name) return App.toast('Le nom est obligatoire.', 'error');
    if (field('email').validity.badInput || (values.email && !EMAIL_RE.test(values.email))) {
      field('email').focus();
      return App.toast('Adresse e-mail invalide.', 'error');
    }
    if (field('niveau').validity.badInput || field('confiance').validity.badInput) {
      return App.toast('Niveau ou indice de confiance invalide.', 'error');
    }
    if (values.confiance !== null && (values.confiance < 0 || values.confiance > 5)) {
      return App.toast('L\'indice de confiance va de 0 à 5.', 'error');
    }
    if (!values.email && wantsFlag) {
      // Adresse retirée : les cases d'envoi sont désactivées avec elle.
      if (original && original.email) {
        ['email1', 'email2', 'email3', 'ccInterne'].forEach(function (k) { if (k in values) values[k] = false; });
      } else {
        field('email').focus();
        return App.toast('Une adresse e-mail est nécessaire pour activer un envoi.', 'error');
      }
    }

    // Modification : seuls les champs changés sont envoyés.
    var fields = {};
    FIELDS.forEach(function (k) {
      if (k in values && (!original || differs(values[k], original[k]))) fields[k] = values[k];
    });
    if (original && !Object.keys(fields).length) return $('#dlg-contact').close();

    button.disabled = true;
    try {
      var saved = original
        ? await App.api('updateContact', { contactId: original.id, fields: fields })
        : await App.api('createContact', { fields: fields });
      if (modal === context) $('#dlg-contact').close();
      App.upsert('annuaire', saved);
      App.toast(original ? 'Contact mis à jour.' : 'Contact créé.', 'success');
    } catch (err) {
      App.toast('Enregistrement impossible : ' + err.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  /* ===================== BRANCHEMENTS ===================== */

  function bind() {
    $('#dir-search').addEventListener('input', renderTable);
    ['#dir-machine', '#dir-email1', '#dir-email2', '#dir-cc'].forEach(function (s) {
      $(s).addEventListener('change', renderTable);
    });
    $('#dir-noemail').addEventListener('click', function () {
      filters.noEmail = !filters.noEmail;
      render();
    });
    $('#dir-skills').addEventListener('click', function (e) {
      var pill = e.target.closest('[data-skill]');
      if (!pill) return;
      var s = pill.dataset.skill, i = filters.skills.indexOf(s);
      if (i === -1) filters.skills.push(s); else filters.skills.splice(i, 1);
      render();
    });
    $('#dir-reset').addEventListener('click', function () {
      ['#dir-search', '#dir-machine', '#dir-email1', '#dir-email2', '#dir-cc'].forEach(function (s) { $(s).value = ''; });
      filters = { skills: [], noEmail: false };
      render();
    });

    $('#dir-body').addEventListener('change', function (e) {
      var input = e.target.closest('[data-flag]');
      if (input) setFlag(input.dataset.id, input.dataset.flag, input.checked);
    });
    $('#dir-body').addEventListener('click', function (e) {
      var button = e.target.closest('[data-edit]');
      if (!button) return;
      var c = contact(button.dataset.edit);
      if (!c) return;
      if (inFlight[c.id]) return App.toast('Enregistrement en cours, réessayez dans un instant.');
      openContact(c, button.dataset.focus);
    });
    $('#dir-new').addEventListener('click', function () { openContact(null); });

    $('#c-droppers-search').addEventListener('input', renderDroppers);
    $('#c-droppers').addEventListener('change', function (e) {
      var id = e.target.value;
      modal.droppers = modal.droppers.filter(function (x) { return !App.sameId(x, id); });
      if (e.target.checked) modal.droppers.push(id);
    });
    $('#c-skills').addEventListener('click', function (e) {
      var pill = e.target.closest('[data-skill]');
      if (!pill) return;
      var s = pill.dataset.skill, i = modal.skills.indexOf(s);
      if (i === -1) modal.skills.push(s); else modal.skills.splice(i, 1);
      pill.setAttribute('aria-pressed', i === -1);
    });
    $('#contact-form').addEventListener('submit', saveContact);
  }

  // Réutilisé par l'onglet Ménage.
  App.openContact = openContact;

  App.on('ready', bind);
  App.on('reference:updated', render);
})();
