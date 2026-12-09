/**
 * OUIDROP Mailer - Moteur : authentification, API, cache, synchronisation, navigation.
 * Les modules d'onglets utilisent window.App :
 *   App.on('ready' | 'reference:updated' | 'ticket:loading' | 'ticket:loaded' | 'tab', fn)
 *   App.api(action, payload), App.state, App.upsert(base, item), App.setTicket(ticket)
 */
(function () {
  'use strict';

  var AUTH_KEY = 'ouidrop_auth';
  var AUTH_TTL = 180 * 24 * 60 * 60 * 1000;
  var BASES = {
    machines: { key: 'ouidrop_cache_machines', label: 'Machines' },
    annuaire: { key: 'ouidrop_cache_annuaire', label: 'Annuaire' },
    pannes: { key: 'ouidrop_cache_pannes', label: 'Pannes' }
  };
  var OPTIONS_KEY = 'ouidrop_cache_options';
  var CONFIG_KEY = 'ouidrop_config';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------- Stockage (tolère un localStorage indisponible ou plein) ---------- */

  var memory = {};
  var store = {
    get: function (key) {
      try {
        var raw = localStorage.getItem(key);
        if (raw !== null) return JSON.parse(raw);
      } catch (e) { /* repli mémoire */ }
      return key in memory ? memory[key] : null;
    },
    set: function (key, value) {
      memory[key] = value;
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (e) {
        try { localStorage.removeItem(key); } catch (e2) { /* indisponible */ }
        console.warn('localStorage indisponible pour ' + key, e);
      }
    },
    del: function (key) {
      delete memory[key];
      try { localStorage.removeItem(key); } catch (e) { /* indisponible */ }
    }
  };

  var state = {
    ref: { machines: [], annuaire: [], pannes: [] },
    options: { skills: [], fonctions: [], familles: [], impacts: [] },
    config: { testMachineId: '', testEmail: '' },
    ticket: null,
    tab: 'mail'
  };

  /* ---------- Événements ---------- */

  var listeners = {};
  function on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); }
  function emit(name, data) {
    (listeners[name] || []).forEach(function (fn) {
      try { fn(data); } catch (e) { console.error(name, e); toast('Erreur d\'affichage : ' + e.message, 'error'); }
    });
  }

  /* ---------- Utilitaires UI ---------- */

  function esc(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** Icône du sprite défini dans index.html. */
  function icon(name, extra) {
    return '<svg class="ic' + (extra ? ' ' + extra : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  }

  function toast(message, type) {
    var el = document.createElement('div');
    el.className = 'toast' + (type ? ' toast-' + type : '');
    el.textContent = message;
    var box = $('#toasts');
    var host = $('dialog[open]') || document.body; // visible au-dessus d'une modale
    if (box.parentNode !== host) host.appendChild(box);
    box.appendChild(el);
    setTimeout(function () { el.remove(); }, type === 'error' ? 8000 : 4000);
  }

  function sameId(a, b) {
    var clean = function (v) { return String(v || '').replace(/-/g, '').toLowerCase(); };
    return !!a && clean(a) === clean(b);
  }

  function machineName(id) {
    var m = state.ref.machines.filter(function (x) { return sameId(x.id, id); })[0];
    return m ? m.name : '';
  }

  /* ---------- Authentification ---------- */

  function getAuth() {
    var auth = store.get(AUTH_KEY);
    if (auth && auth.password && auth.expiresAt > Date.now()) return auth;
    if (auth) store.del(AUTH_KEY);
    return null;
  }

  function showLogin(message) {
    $('#app').hidden = true;
    $$('dialog[open]').forEach(function (d) { d.close(); });
    $('#login-screen').hidden = false;
    $('#login-error').textContent = message || '';
    $('#login-error').hidden = !message;
    $('#login-password').value = '';
    $('#login-password').focus();
  }

  function logout(message) {
    store.del(AUTH_KEY);
    showLogin(message);
  }

  function login(event) {
    event.preventDefault();
    var password = $('#login-password').value;
    var button = $('#login-submit');
    button.disabled = true;
    button.textContent = 'Vérification…';
    $('#login-error').hidden = true;
    api('verifyAuth', {}, password).then(function (data) {
      store.set(AUTH_KEY, { password: password, expiresAt: Date.now() + AUTH_TTL });
      applyConfig(data.config);
      startSession();
    }).catch(function (err) {
      showLogin(err.code === 401 ? 'Mot de passe incorrect.' : err.message);
    }).then(function () {
      button.disabled = false;
      button.textContent = 'Se connecter';
    });
  }

  /* ---------- API Apps Script ---------- */

  /**
   * Requête "simple" (POST + text/plain) : le navigateur n'émet pas de preflight OPTIONS.
   * loginPassword n'est utilisé que par l'écran de connexion.
   */
  async function api(action, payload, loginPassword) {
    var url = (window.OUIDROP_CONFIG || {}).gasUrl;
    if (!url) throw new Error('URL Apps Script absente : renseignez gasUrl dans config.js.');
    var password = loginPassword;
    if (password === undefined) {
      var auth = getAuth();
      if (!auth) {
        logout('Session expirée, reconnectez-vous.');
        throw Object.assign(new Error('Session expirée'), { code: 401 });
      }
      password = auth.password;
    }
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 120000);
    var json;
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({}, payload, { action: action, authPassword: password })),
        signal: controller.signal
      });
      var text = await res.text();
      try { json = JSON.parse(text); } catch (e) {
        throw new Error('Réponse invalide d\'Apps Script : vérifiez l\'URL et l\'accès « Tout le monde ».');
      }
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Délai dépassé. Vérifiez dans Notion avant de recommencer.');
      if (e instanceof TypeError) throw new Error('Apps Script injoignable (réseau ou déploiement).');
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (!json.ok) {
      if (json.code === 401 && loginPassword === undefined) logout('Mot de passe modifié : reconnectez-vous.');
      throw Object.assign(new Error(json.error || 'Erreur inconnue'), { code: json.code });
    }
    return json.data;
  }

  /* ---------- Cache et désynchronisation ---------- */

  var pending = null;   // données fraîches en attente de validation
  var revision = 0;     // incrémentée à chaque écriture locale
  var syncing = null;

  /** Empreinte déterministe du contenu : indépendante de l'ordre et de lastEdited. */
  function fingerprint(list) {
    var normalize = function (v) {
      if (Array.isArray(v)) return v.map(normalize).sort();
      if (v && typeof v === 'object') {
        return Object.keys(v).sort().filter(function (k) { return k !== 'lastEdited'; })
          .map(function (k) { return [k, normalize(v[k])]; });
      }
      return v;
    };
    return JSON.stringify((list || []).slice()
      .sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; })
      .map(normalize));
  }

  function loadCache() {
    Object.keys(BASES).forEach(function (name) { state.ref[name] = store.get(BASES[name].key) || []; });
    Object.assign(state.options, store.get(OPTIONS_KEY) || {});
    Object.assign(state.config, store.get(CONFIG_KEY) || {});
  }

  function applyConfig(config) {
    Object.assign(state.config, config);
    store.set(CONFIG_KEY, state.config);
  }

  function saveBase(name, list) {
    state.ref[name] = list;
    store.set(BASES[name].key, list);
  }

  function setSync(status, label) {
    var el = $('#sync-status');
    el.dataset.state = status;
    el.textContent = label;
  }

  function renderDesync(changed) {
    $('#desync-banner').hidden = !changed.length;
    if (changed.length) {
      $('#desync-text').textContent = 'Désynchronisation détectée : des données ont été modifiées dans Notion (' +
        changed.map(function (n) { return BASES[n].label; }).join(' / ') + ').';
      setSync('stale', 'Mise à jour disponible');
    } else {
      setSync('ok', 'Synchronisé à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
    }
  }

  /** force = true : applique directement les données fraîches. */
  function syncReference(force) {
    if (syncing) {
      return force ? syncing.then(function () { return syncReference(true); }) : syncing;
    }
    setSync('loading', 'Synchronisation…');
    $('#btn-refresh').disabled = true;
    syncing = (async function () {
      var data, start;
      do {
        start = revision;
        data = await api('fetchReferenceData');
      } while (start !== revision); // une écriture locale a eu lieu pendant la lecture

      var changed = [], updated = false;
      Object.keys(BASES).forEach(function (name) {
        var cached = store.get(BASES[name].key);
        if (!force && cached !== null && fingerprint(cached) !== fingerprint(data[name])) {
          changed.push(name);
          return;
        }
        if (fingerprint(state.ref[name]) !== fingerprint(data[name])) updated = true;
        saveBase(name, data[name]);
      });
      if (JSON.stringify(state.options) !== JSON.stringify(data.options)) updated = true;
      state.options = data.options;
      store.set(OPTIONS_KEY, data.options);

      pending = changed.length ? { data: data, changed: changed } : null;
      renderDesync(changed);
      if (updated) emit('reference:updated');
    })().catch(function (err) {
      setSync('error', 'Synchro en échec');
      if (err.code !== 401) toast('Synchronisation : ' + err.message, 'error');
    }).finally(function () {
      syncing = null;
      $('#btn-refresh').disabled = false;
    });
    return syncing;
  }

  /** Bouton du bandeau orange. Le formulaire ticket n'est pas rechargé. */
  function applyPending() {
    if (!pending) return;
    pending.changed.forEach(function (name) { saveBase(name, pending.data[name]); });
    pending = null;
    renderDesync([]);
    emit('reference:updated');
    toast('Données mises à jour.', 'success');
  }

  /** Retire un élément (archivage) de la mémoire et du cache. */
  function remove(name, id) {
    revision++;
    var without = function (list) { return list.filter(function (x) { return !sameId(x.id, id); }); };
    saveBase(name, without(state.ref[name]));
    if (pending) pending.data[name] = without(pending.data[name]);
    emit('reference:updated');
  }

  /** Après une création ou modification réussie : met à jour mémoire et cache. */
  function upsert(name, item) {
    revision++;
    var merge = function (list) {
      var found = false;
      var next = list.map(function (x) {
        if (!sameId(x.id, item.id)) return x;
        found = true;
        return item;
      });
      if (!found) next.push(item);
      return next;
    };
    saveBase(name, merge(state.ref[name]));
    if (pending) pending.data[name] = merge(pending.data[name]);
    emit('reference:updated');
  }

  /* ---------- Ticket actif (toujours lu en direct) ---------- */

  var ticketSeq = 0;
  var requestedTicket = '';

  function setUrlTicket(id) {
    var url = new URL(location.href);
    url.searchParams.set('ticketId', id);
    history.replaceState(null, '', url);
  }

  function renderTicketSummary() {
    var t = state.ticket;
    $('#ticket-reload').hidden = !t;
    $('#ticket-open').hidden = !(t && t.url);
    $('#mail-workspace').hidden = !t;
    if (!t) return;
    if (t.url) $('#ticket-open').href = t.url;
    var badges = Object.keys(t.statuses).map(function (slot) {
      var s = t.statuses[slot];
      var color = s === 'Envoyé' ? ' badge-green' : s === 'Erreur d\'envoi' ? ' badge-red' : '';
      return '<span class="badge' + color + '">' + esc(slot) + ' : ' + esc(s || '—') + '</span>';
    }).join(' ');
    $('#ticket-summary').innerHTML = '<strong>Ticket ' + esc(t.shortId || t.number || '(sans ID)') + '</strong> · ' +
      esc(machineName(t.siteId) || (t.siteId ? 'Site absent du cache' : 'Aucun site')) + ' · ' + badges;
  }

  /** À appeler après une sauvegarde : met à jour le ticket sans recharger le formulaire. */
  function setTicket(ticket) {
    state.ticket = ticket;
    renderTicketSummary();
  }

  async function loadTicket(raw) {
    var value = String(raw || '').trim();
    if (!value) return;
    var seq = ++ticketSeq;
    requestedTicket = value;
    setTicket(null);
    $('#ticket-input').value = value;
    $('#ticket-summary').textContent = 'Chargement du ticket…';
    emit('ticket:loading');
    try {
      var ticket = await api('fetchTicket', { ticketId: value });
      if (seq !== ticketSeq) return;
      requestedTicket = ticket.id;
      setUrlTicket(ticket.id);
      $('#ticket-input').value = ticket.shortId || ticket.id;
      setTicket(ticket);
      emit('ticket:loaded', ticket);
    } catch (err) {
      if (seq !== ticketSeq) return;
      $('#ticket-summary').textContent = 'Impossible de charger le ticket : ' + err.message;
    }
  }

  /* ---------- Navigation et démarrage ---------- */

  function showTab(name) {
    state.tab = name === 'annuaire' || name === 'suivi' ? name : 'mail';
    $$('.tabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === state.tab); });
    $('#tab-mail').hidden = state.tab !== 'mail';
    $('#tab-suivi').hidden = state.tab !== 'suivi';
    $('#tab-annuaire').hidden = state.tab !== 'annuaire';
    emit('tab', state.tab);
  }

  var ready = false;

  function startSession() {
    $('#login-screen').hidden = true;
    $('#app').hidden = false;
    loadCache(); // affichage immédiat
    if (!ready) { ready = true; emit('ready'); }
    emit('reference:updated');
    showTab(location.hash.slice(1));

    var id = requestedTicket || new URLSearchParams(location.search).get('ticketId');
    if (id && !state.ticket) loadTicket(id);
    syncReference(false);
    api('verifyAuth').then(function (data) { applyConfig(data.config); })
      .catch(function (err) { console.warn(err); });
  }

  function init() {
    // Aucun formulaire ne doit recharger la page.
    document.addEventListener('submit', function (e) { e.preventDefault(); });
    document.addEventListener('click', function (e) {
      var close = e.target.closest('[data-close]');
      if (close) close.closest('dialog').close();
    });
    $('#login-form').addEventListener('submit', login);
    $('#btn-logout').addEventListener('click', function () { logout(); });
    $('#btn-refresh').addEventListener('click', function () { syncReference(true); });
    $('#btn-apply-sync').addEventListener('click', applyPending);
    $('#ticket-search').addEventListener('submit', function () { loadTicket($('#ticket-input').value); });
    $('#ticket-reload').addEventListener('click', function () { loadTicket(state.ticket.id); });
    $$('.tabs button').forEach(function (b) {
      b.addEventListener('click', function () { location.hash = b.dataset.tab; });
    });
    window.addEventListener('hashchange', function () { showTab(location.hash.slice(1)); });
    on('reference:updated', renderTicketSummary);

    if (getAuth()) startSession(); else showLogin();
  }

  window.App = {
    $: $, $$: $$, esc: esc, toast: toast, sameId: sameId, machineName: machineName,
    state: state, on: on, emit: emit, api: api,
    upsert: upsert, remove: remove, icon: icon, syncReference: syncReference, loadTicket: loadTicket, setTicket: setTicket,
    showTab: function (name) { location.hash = name; }
  };

  // Les scripts "defer" des onglets s'enregistrent avant DOMContentLoaded.
  document.addEventListener('DOMContentLoaded', init);
})();
