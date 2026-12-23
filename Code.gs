/**
 * OUIDROP Mailer - Backend Google Apps Script
 * Application Web : Exécuter en tant que "Moi", accès "Tout le monde".
 * Requêtes : POST, Content-Type text/plain;charset=utf-8, corps JSON { action, authPassword, ... }
 * Réponses : { ok: true, data } ou { ok: false, code, error }
 * (GAS ne permet pas de fixer le statut HTTP : le front doit tester le champ "code".)
 */

var NOTION_API = 'https://api.notion.com/v1';
var NOTION_VERSION = '2022-06-28';
var DEFAULTS = {
  TEST_MACHINE_ID: '3a737d20-ee35-806d-a213-cd722cbef883',
  TEST_EMAIL: 'm.dez@ouidrop.fr'
};
var REQUIRED_PROPS = ['NOTION_TOKEN', 'APP_PASSWORD', 'MAKE_WEBHOOK_URL',
  'DB_TICKETS_ID', 'DB_MACHINES_ID', 'DB_ANNUAIRE_ID', 'DB_PANNES_ID'];
var EMAIL_SLOTS = ['Email 1', 'Email 2', 'Email 3'];
var CUSTOM_SLOT = 'Personnalisé'; // mail libre : aucun statut Notion associé
var EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

var TICKET_FIELDS = {
  site: ['Site'],
  stationBloquee: ['Station bloquée'],
  coteBloque: ['Côté bloqué'],
  cote: ['Côté'],
  heureReprise: ['Heure de reprise prévue'],
  duree: ['Temps ralentissement/interruption'],
  clientsImpactes: ['Clients impactés'],
  date: ['Date'],                                                   // date de l'incident (type date)
  heurePrise: ['Heure de prise en charge'],                        // heure de début (texte)
  dureeCalc: ['Durée interruption', "Durée d'interruption", 'Durée totale'] // formule (lecture seule)
};
var TICKET_READONLY = {
  panne: ['Panne'],                                                // relation vers la BDD Pannes
  envois: ["Historique envois", 'Envois', "Dates d'envoi"]         // texte écrit par Make
};
var CONTACT_FIELDS = {
  email: ['Email', 'E-mail'],
  telephone: ['N°Téléphone', 'N° Téléphone', 'Téléphone'],
  fonction: ['Fonction'],
  email1: ['Destinataire Email 1'],
  email2: ['Destinataire Email 2'],
  email3: ['Destinataire Email 3'],
  ccInterne: ['CC Interne'],
  niveau: ["Niveau d'intervention"],
  confiance: ['Indice de confiance /5 (Skills + Dispo)', 'Indice de confiance'],
  skills: ['Skills'],
  droppers: ['Droppers']
};
var PANNE_FIELDS = {
  famille: ['Famille', 'Catégorie'], // optionnel : la colonne titre "Panne" est le nom de la panne
  impact: ['Impacts', 'Impact par défaut'],
  objet1: ['Objet Email 1'],
  corps1: ['Corps Email 1', 'Modèle Corps Email 1'],
  objet2: ['Objet Email 2'],
  corps2: ['Corps Email 2', 'Modèle Corps Email 2'],
  consignes: ['Actions', 'Consignes / Actions internes'],
  sites: ['Sites concernés'],
  titreClient: ['Titre client', 'Titre mail client'],
  descInterne: ['Description interne', 'Description'],
  descClient: ['Description client'],
  impactClient: ['Impact service client', 'Impact service (texte client)', 'Impact client'],
  codes: ['Codes erreur Dropper', 'Codes erreur'],
  actif: ['Actif']
};

/* ===================== POINTS D'ENTRÉE ===================== */

function doGet() {
  return json_({ ok: true, data: { service: 'OUIDROP Mailer', status: 'up' } });
}

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var expected = prop_('APP_PASSWORD');
    if (!expected) throw httpError_(500, 'APP_PASSWORD non configuré');
    if (String(req.authPassword || '') !== expected) {
      Utilities.sleep(800); // freine le bruteforce
      throw httpError_(401, 'Unauthorized');
    }
    var routes = {
      verifyAuth: function () { return { authenticated: true, config: publicConfig_() }; },
      fetchReferenceData: fetchReferenceData_,
      fetchTicket: function () { return fetchTicket_(req.ticketId); },
      updateTicket: function () { return updateTicket_(req.ticketId, req.fields); },
      fetchSentTickets: function () { return fetchSentTickets_(req.from, req.to); },
      sendEmail: function () { return sendEmail_(req); },
      createPanne: function () { return createPanne_(req.panne); },
      createContact: function () { return createContact_(req.fields); },
      updateContact: function () { return updateContact_(req.contactId, req.fields); },
      archiveContact: function () { return archiveContact_(req.contactId); }
    };
    if (!routes.hasOwnProperty(req.action)) throw httpError_(400, 'Action inconnue : ' + req.action);
    return json_({ ok: true, data: routes[req.action](req) });
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, code: err.code || 500, error: String(err.message || err) });
  }
}

/* ===================== LECTURE ===================== */

function publicConfig_() {
  return { testMachineId: prop_('TEST_MACHINE_ID'), testEmail: prop_('TEST_EMAIL') };
}

/** Les 3 bases de référence + options des listes, paginées en parallèle. */
function fetchReferenceData_() {
  var dbs = {
    machines: dbId_('DB_MACHINES_ID'),
    annuaire: dbId_('DB_ANNUAIRE_ID'),
    pannes: dbId_('DB_PANNES_ID')
  };
  var pages = queryAll_(dbs);
  var schemas = notionBatch_([
    { path: '/databases/' + dbs.annuaire },
    { path: '/databases/' + dbs.pannes }
  ]);
  expandRelations_(pages.annuaire.concat(pages.pannes));
  var byId = function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; };
  return {
    machines: pages.machines.map(mapMachine_).sort(byId),
    annuaire: pages.annuaire.map(mapContact_).sort(byId),
    pannes: pages.pannes.map(mapPanne_).sort(byId),
    options: {
      skills: options_(schemas[0], CONTACT_FIELDS.skills),
      fonctions: options_(schemas[0], CONTACT_FIELDS.fonction),
      familles: options_(schemas[1], PANNE_FIELDS.famille),
      impacts: options_(schemas[1], PANNE_FIELDS.impact)
    },
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Suivi des envois : tickets modifiés entre from et to (ISO) dont au moins un mail a un statut.
 * La date de référence est la dernière modification du ticket (Make écrit "Envoyé" dans Notion).
 */
function fetchSentTickets_(from, to) {
  var start = new Date(from), end = new Date(to);
  if (isNaN(start) || isNaN(end) || start > end) throw httpError_(400, 'Période invalide');
  var filter = { and: [
    { timestamp: 'last_edited_time', last_edited_time: { on_or_after: start.toISOString() } },
    { timestamp: 'last_edited_time', last_edited_time: { on_or_before: end.toISOString() } }
  ] };
  var pages = [], cursor = null, guard = 0;
  do {
    var body = { page_size: 100, filter: filter, sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] };
    if (cursor) body.start_cursor = cursor;
    var r = notion_('post', '/databases/' + dbId_('DB_TICKETS_ID') + '/query', body);
    pages = pages.concat(r.results);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor && ++guard < 10);
  var tickets = pages.map(mapTicket_).filter(function (t) {
    return EMAIL_SLOTS.some(function (s) { return String(t.statuses[s] || '').trim(); });
  });
  return { tickets: tickets, truncated: !!cursor, from: start.toISOString(), to: end.toISOString() };
}

function fetchTicket_(rawId) {
  var page = findTicketPage_(rawId);
  var schema = notionBatch_([{ path: '/databases/' + dbId_('DB_TICKETS_ID') }])[0];
  expandRelations_([page]);
  var ticket = mapTicket_(page);
  ticket.options = {
    stationBloquee: options_(schema, TICKET_FIELDS.stationBloquee),
    coteBloque: options_(schema, TICKET_FIELDS.coteBloque),
    cote: options_(schema, TICKET_FIELDS.cote),
    duree: options_(schema, TICKET_FIELDS.duree)
  };
  ticket.coteMultiple = (findProp_(page.properties, TICKET_FIELDS.cote) || {}).type === 'multi_select';

  // Codes erreur, emplacement et description : informations pour l'opérateur uniquement
  var props = page.properties;
  ticket.codesErreur = texts_(findProp_(props, ['Codes erreur Dropper', 'Codes erreur']));
  ticket.emplacements = texts_(findProp_(props, ['Emplacement (code erreur)', 'Emplacement']));
  ticket.descriptions = texts_(findProp_(props, ['Description (code erreur)', 'Description']));
  return ticket;
}

/** Textes d'une propriété : relation (titres des pages liées), rollup, texte, sélection. */
function texts_(p) {
  if (!p) return [];
  if (p.type === 'relation') {
    var ids = p.relation.map(function (r) { return r.id; });
    return notionBatch_(ids.map(function (id) { return { path: '/pages/' + id }; }), true)
      .map(function (page) { return page ? title_(page) : '(page non partagée avec l\'intégration)'; });
  }
  var flat = function (v) {
    return [].concat(v === null || v === undefined ? [] : v).reduce(function (all, x) {
      return all.concat(Array.isArray(x) ? flat(x) : [x]);
    }, []);
  };
  return flat(readValue_(p)).map(function (x) { return String(x).trim(); }).filter(String);
}

/**
 * Trouve le ticket : URL Notion, identifiant (avec ou sans tirets) ou ID court (GEN-6550, 6550).
 */
function findTicketPage_(raw) {
  var s = String(raw || '').trim();
  var m = s.match(/^([A-Za-z]+)?[-\s]?(\d{1,9})$/);
  if (!m) return getPageInDb_(s, 'DB_TICKETS_ID');
  var db = dbId_('DB_TICKETS_ID');
  var schema = notion_('get', '/databases/' + db).properties;
  var key = Object.keys(schema).filter(function (k) { return schema[k].type === 'unique_id'; })[0];
  var filter;
  if (key) {
    var prefix = (schema[key].unique_id || {}).prefix;
    if (m[1] && prefix && m[1].toUpperCase() !== String(prefix).toUpperCase()) {
      throw httpError_(400, 'Préfixe inconnu : ' + m[1] + ' (attendu ' + prefix + ')');
    }
    filter = { property: key, unique_id: { equals: Number(m[2]) } };
  } else {
    var numberKey = Object.keys(schema).filter(function (k) { return schema[k].type === 'number' && normalize_(k) === 'id'; })[0];
    if (!numberKey) throw httpError_(400, 'La base Tickets n\'a pas de propriété ID exploitable');
    filter = { property: numberKey, number: { equals: Number(m[2]) } };
  }
  var res = notion_('post', '/databases/' + db + '/query', { filter: filter, page_size: 1 });
  if (!res.results.length) throw httpError_(404, 'Ticket introuvable : ' + s);
  return res.results[0];
}

/* ===================== ÉCRITURE ===================== */

function updateTicket_(rawId, fields) {
  var page = getPageInDb_(rawId, 'DB_TICKETS_ID');
  saveTicketFields_(page, fields);
  return fetchTicket_(page.id);
}

function saveTicketFields_(page, fields) {
  var props = buildProps_(page.properties, TICKET_FIELDS, fields || {});
  if (Object.keys(props).length === 0) return page;
  return notion_('patch', '/pages/' + page.id, { properties: props });
}

function createPanne_(panne) {
  if (!panne || !String(panne.nom || '').trim()) throw httpError_(400, 'Nom de la panne obligatoire');
  if (!panne.impact) throw httpError_(400, 'Impact par défaut obligatoire');
  var page = createInDb_('DB_PANNES_ID', PANNE_FIELDS, panne, String(panne.nom).trim());
  return mapPanne_(page);
}

function createContact_(fields) {
  if (!fields || !String(fields.name || '').trim()) throw httpError_(400, 'Nom obligatoire');
  checkContact_(fields, '', {});
  var page = createInDb_('DB_ANNUAIRE_ID', CONTACT_FIELDS, fields, String(fields.name).trim());
  expandRelations_([page]);
  return mapContact_(page);
}

/** Mise à jour partielle : seuls les champs présents dans "fields" sont écrits. */
function updateContact_(rawId, fields) {
  if (!fields) throw httpError_(400, 'Aucun champ à modifier');
  var page = getPageInDb_(rawId, 'DB_ANNUAIRE_ID');
  var current = mapContact_(page);
  checkContact_(fields, current.email, current);
  var props = buildProps_(page.properties, CONTACT_FIELDS, fields);
  if (fields.name !== undefined) {
    if (!String(fields.name).trim()) throw httpError_(400, 'Nom obligatoire');
    props[titleKey_(page.properties)] = { title: richText_(String(fields.name).trim()) };
  }
  var updated = notion_('patch', '/pages/' + page.id, { properties: props });
  expandRelations_([updated]);
  return mapContact_(updated);
}

/** Archive la page (corbeille Notion, récupérable pendant 30 jours). */
function archiveContact_(rawId) {
  var page = getPageInDb_(rawId, 'DB_ANNUAIRE_ID');
  notion_('patch', '/pages/' + page.id, { archived: true });
  return { id: page.id };
}

/** Pas d'adresse = pas d'activation des cases d'envoi. */
function checkContact_(fields, currentEmail, current) {
  var email = fields.email !== undefined ? String(fields.email || '').trim() : currentEmail;
  if (fields.email !== undefined) {
    if (email && !EMAIL_RE.test(email)) throw httpError_(400, 'Adresse e-mail invalide : ' + email);
    fields.email = email;
  }
  var activating = ['email1', 'email2', 'email3', 'ccInterne'].some(function (k) {
    return fields[k] === true && !current[k];
  });
  if (activating && !email) throw httpError_(400, 'Renseignez d\'abord l\'adresse e-mail du contact');
}

function createInDb_(dbKey, fieldMap, values, titleText) {
  var db = dbId_(dbKey);
  var schema = notion_('get', '/databases/' + db).properties;
  var props = buildProps_(schema, fieldMap, values);
  props[titleKey_(schema)] = { title: richText_(titleText) };
  return notion_('post', '/pages', { parent: { database_id: db }, properties: props });
}

/* ===================== ENVOI ===================== */

function sendEmail_(req) {
  var slot = req.emailSlot;
  var custom = slot === CUSTOM_SLOT;
  if (!custom && EMAIL_SLOTS.indexOf(slot) === -1) throw httpError_(400, 'emailSlot invalide');
  if (!String(req.subject || '').trim()) throw httpError_(400, 'Objet vide');
  if (!String(req.htmlBody || '').trim()) throw httpError_(400, 'Corps du mail vide');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw httpError_(409, 'Un envoi est déjà en cours, réessayez');
  try {
    var page = getPageInDb_(req.ticketId, 'DB_TICKETS_ID');
    var ticketId = page.id;
    var cache = CacheService.getScriptCache();
    var guardKey = 'sent_' + ticketId + '_' + slot.replace(' ', '');
    var status = custom ? '' : String(readValue_(findProp_(page.properties, [slot])) || '');

    // 1. Sauvegarde Notion avant tout envoi
    page = saveTicketFields_(page, req.fields);
    expandRelations_([page]);
    var ticket = mapTicket_(page);

    // 2. Mode test imposé côté serveur
    var isTest = req.isTest === true ||
      (!!ticket.siteId && cleanId_(ticket.siteId) === cleanId_(prop_('TEST_MACHINE_ID')));

    if (!isTest && !req.forceResend && !custom) {
      if (status === 'Envoyé') throw httpError_(409, slot + ' est déjà marqué "Envoyé"');
      if (cache.get(guardKey)) throw httpError_(409, slot + ' vient d\'être transmis, patientez 2 minutes');
    }

    // 3. Règles métier
    var errors = validate_(ticket, slot, req.impact, req.variant);
    var to = isTest ? [prop_('TEST_EMAIL')] : cleanEmails_(req.to);
    var cc = isTest ? [prop_('TEST_EMAIL')] : cleanEmails_(req.cc).filter(function (m) { return to.indexOf(m) === -1; });
    if (!to.length) errors.push('Aucun destinataire À');
    if (errors.length) throw httpError_(422, errors.join(' ; '));

    // 4. Transmission à Make
    var res = UrlFetchApp.fetch(prop_('MAKE_WEBHOOK_URL'), {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      payload: JSON.stringify({
        ticketId: ticketId,
        emailSlot: slot,
        to: to,
        cc: cc,
        subject: String(req.subject).trim(),
        htmlBody: req.htmlBody,
        isTest: isTest
      })
    });
    var code = res.getResponseCode();
    if (code < 200 || code >= 300) {
      if (!isTest && !custom) markSlot_(page, slot, "Erreur d'envoi");
      throw httpError_(502, 'Webhook Make en échec (HTTP ' + code + ')');
    }
    if (!isTest) cache.put(guardKey, '1', 120);
    // Le statut final est écrit par Make : "accepted" ne signifie pas encore "Envoyé".
    return { accepted: true, isTest: isTest, to: to, cc: cc };
  } finally {
    lock.releaseLock();
  }
}

function validate_(t, slot, impact, variant) {
  var errors = [];
  if (!t.siteId) errors.push('Site manquant');
  if (slot === CUSTOM_SLOT) return errors;
  if (/temp/i.test(normalize_(impact))) return errors;
  var yn = ['OUI', 'NON'];
  var s = t.stationBloquee, c = t.coteBloque;
  if (yn.indexOf(s) === -1) errors.push('Station bloquée à renseigner');
  if (yn.indexOf(c) === -1) errors.push('Côté bloqué à renseigner');
  if (yn.indexOf(s) !== -1 && s === c) errors.push('Station bloquée et Côté bloqué doivent différer');
  if (c === 'OUI' && !t.cote.length) errors.push('Côté obligatoire');
  if (slot === 'Email 2' && variant === 'ralenti') {
    if (c !== 'OUI') errors.push('Service ralenti : Côté bloqué doit être OUI');
  } else if (slot === 'Email 2' && ['', 'non defini', 'o'].indexOf(normalize_(t.duree)) !== -1) {
    errors.push('Temps ralentissement/interruption obligatoire');
  }
  return errors;
}

function markSlot_(page, slot, value) {
  var p = findProp_(page.properties, [slot]);
  if (!p) return;
  var props = {};
  props[p.key] = encode_(p.type, value);
  notion_('patch', '/pages/' + page.id, { properties: props });
}

function cleanEmails_(list) {
  var seen = {};
  return [].concat(list || []).map(function (m) { return String(m || '').trim().toLowerCase(); })
    .filter(function (m) {
      if (!m) return false;
      if (!EMAIL_RE.test(m)) throw httpError_(422, 'Adresse invalide : ' + m);
      if (seen[m]) return false;
      seen[m] = true;
      return true;
    });
}

/* ===================== MAPPERS ===================== */

function mapMachine_(page) {
  return { id: page.id, name: title_(page), lastEdited: page.last_edited_time };
}

function mapContact_(page) {
  var o = { id: page.id, name: title_(page), lastEdited: page.last_edited_time };
  var get = function (k) { return readValue_(findProp_(page.properties, CONTACT_FIELDS[k])); };
  o.email = String(get('email') || '').trim();
  o.telephone = String(get('telephone') || '');
  o.fonction = [].concat(get('fonction') || []).join(', ');
  ['email1', 'email2', 'email3', 'ccInterne'].forEach(function (k) { o[k] = toBool_(get(k)); });
  o.hasEmail3 = !!findProp_(page.properties, CONTACT_FIELDS.email3);
  o.niveau = get('niveau');
  o.confiance = get('confiance');
  o.skills = toArray_(get('skills'));
  o.droppers = toArray_(get('droppers'));
  return o;
}

function mapPanne_(page) {
  var o = { id: page.id, name: title_(page), lastEdited: page.last_edited_time };
  Object.keys(PANNE_FIELDS).forEach(function (k) {
    var p = findProp_(page.properties, PANNE_FIELDS[k]);
    if (p && p.type === 'title') p = null; // la colonne titre est déjà le nom de la panne
    var v = readValue_(p);
    o[k] = k === 'sites' ? toArray_(v) : k === 'actif' ? (p ? v === true : true) : [].concat(v || []).join(', ');
  });
  return o;
}

function mapTicket_(page) {
  var get = function (names) { return readValue_(findProp_(page.properties, names)); };
  var text = function (k) { return [].concat(get(TICKET_FIELDS[k]) || []).join(', ').trim(); };
  var idProp = findProp_(page.properties, ['ID']);
  var idValue = idProp ? idProp[idProp.type] : null;
  var number = idProp && idProp.type === 'unique_id' ? (idValue ? idValue.number : '') : idValue;
  var shortId = idProp && idProp.type === 'unique_id' && idValue && idValue.number !== null
    ? (idValue.prefix ? idValue.prefix + '-' : '') + idValue.number : String(number === null || number === undefined ? '' : number);
  var statuses = {};
  EMAIL_SLOTS.forEach(function (slot) { statuses[slot] = String(get([slot]) || ''); });
  return {
    id: page.id,
    number: number === null || number === undefined ? '' : String(number),
    shortId: shortId,
    personnes: toArray_(get(['Personne', 'Personnes'])),
    url: page.url,
    lastEdited: page.last_edited_time,
    siteId: toArray_(get(TICKET_FIELDS.site))[0] || '',
    stationBloquee: text('stationBloquee').toUpperCase(),
    coteBloque: text('coteBloque').toUpperCase(),
    cote: toArray_(get(TICKET_FIELDS.cote)),
    heureReprise: text('heureReprise'),
    duree: text('duree'),
    clientsImpactes: text('clientsImpactes'),
    date: text('date'),
    heurePrise: text('heurePrise'),
    dureeCalc: text('dureeCalc'),
    panneIds: toArray_(readValue_(findProp_(page.properties, TICKET_READONLY.panne))),
    envois: toArray_(readValue_(findProp_(page.properties, TICKET_READONLY.envois))).join('\n'),
    statuses: statuses
  };
}

/* ===================== PROPRIÉTÉS NOTION ===================== */

function normalize_(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Recherche tolérante (accents, casse, espaces). Renvoie la propriété + sa clé réelle. */
function findProp_(props, names) {
  var keys = Object.keys(props);
  for (var i = 0; i < names.length; i++) {
    var wanted = normalize_(names[i]).replace(/ /g, '');
    for (var j = 0; j < keys.length; j++) {
      if (normalize_(keys[j]).replace(/ /g, '') === wanted) {
        return Object.assign({ key: keys[j] }, props[keys[j]]);
      }
    }
  }
  return null;
}

function titleKey_(props) {
  var key = Object.keys(props).filter(function (k) { return props[k].type === 'title'; })[0];
  if (!key) throw httpError_(500, 'Propriété titre introuvable');
  return key;
}

function title_(page) {
  return plain_(page.properties[titleKey_(page.properties)].title);
}

function plain_(rt) {
  return (rt || []).map(function (t) { return t.plain_text; }).join('');
}

function readValue_(p) {
  if (!p) return null;
  var v = p[p.type];
  switch (p.type) {
    case 'title':
    case 'rich_text': return plain_(v);
    case 'select':
    case 'status': return v ? v.name : '';
    case 'multi_select': return v.map(function (o) { return o.name; });
    case 'relation': return v.map(function (r) { return r.id; });
    case 'unique_id': return v && v.number !== null ? (v.prefix ? v.prefix + '-' : '') + v.number : '';
    case 'formula': return v ? v[v.type] : null;
    case 'date': return v ? v.start || '' : '';
    case 'people': return v.map(function (u) { return u.name || ''; });
    case 'rollup':
      if (!v) return null;
      if (v.type !== 'array') return v[v.type];
      return v.array.map(readValue_);
    default: return v; // number, checkbox, email, phone_number, url
  }
}

function toArray_(v) {
  return [].concat(v || []).filter(String);
}

function toBool_(v) {
  if (v === true) return true;
  return ['yes', 'oui', 'true'].indexOf(normalize_([].concat(v || [])[0])) !== -1;
}

/** Construit les propriétés à écrire en respectant le type réel de chaque colonne. */
function buildProps_(schema, fieldMap, values) {
  var out = {};
  Object.keys(fieldMap).forEach(function (field) {
    var value = values[field];
    if (value === undefined) return;
    var p = findProp_(schema, fieldMap[field]);
    if (p && p.type === 'title') p = null; // le titre est écrit séparément
    if (!p) {
      var empty = value === null || value === '' || value === false || (Array.isArray(value) && !value.length);
      if (empty) return;
      throw httpError_(400, 'Propriété absente de Notion : ' + fieldMap[field][0]);
    }
    out[p.key] = encode_(p.type, value);
  });
  return out;
}

function encode_(type, value) {
  var list = toArray_(value);
  var text = list.join(', ');
  var yes = value === true || toBool_(value);
  switch (type) {
    case 'title': return { title: richText_(text) };
    case 'rich_text': return { rich_text: richText_(text) };
    case 'select':
      if (typeof value === 'boolean') return { select: { name: value ? 'Yes' : 'No' } };
      if (list.length > 1) throw httpError_(400, 'Une seule valeur autorisée : ' + text);
      return { select: text ? { name: text } : null };
    case 'status': return { status: text ? { name: text } : null };
    case 'multi_select': return { multi_select: list.map(function (n) { return { name: String(n) }; }) };
    case 'relation': return { relation: list.map(function (id) { return { id: id }; }) };
    case 'checkbox': return { checkbox: yes };
    case 'number':
      var raw = value === null || value === undefined ? '' : String(value).trim();
      if (raw === '') return { number: null };
      var n = Number(raw.replace(',', '.'));
      if (isNaN(n)) throw httpError_(400, 'Nombre invalide : ' + raw);
      return { number: n };
    case 'email': return { email: text || null };
    case 'phone_number': return { phone_number: text || null };
    case 'url': return { url: text || null };
    case 'date': return { date: text ? { start: text } : null };
    default: throw httpError_(400, 'Type Notion non modifiable : ' + type);
  }
}

/** Notion limite chaque bloc de texte à 2000 caractères. */
function richText_(s) {
  var out = [];
  for (var i = 0; i < s.length; i += 2000) out.push({ text: { content: s.substr(i, 2000) } });
  return out;
}

function options_(db, names) {
  var p = findProp_(db.properties, names);
  if (!p || !p[p.type] || !p[p.type].options) return [];
  return p[p.type].options.map(function (o) { return o.name; });
}

/* ===================== CLIENT NOTION ===================== */

function request_(method, path, body) {
  var r = {
    url: NOTION_API + path,
    method: method || 'get',
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + prop_('NOTION_TOKEN'), 'Notion-Version': NOTION_VERSION }
  };
  if (body) {
    r.contentType = 'application/json';
    r.payload = JSON.stringify(body);
  }
  return r;
}

/**
 * Exécute des requêtes en parallèle par lots, avec reprise sur 429/5xx.
 * specs : [{ method, path, body }]. optional=true : les 403/404 renvoient null.
 */
function notionBatch_(specs, optional) {
  var results = new Array(specs.length);
  var pending = specs.map(function (_, i) { return i; });
  for (var attempt = 0; pending.length && attempt < 5; attempt++) {
    var retry = [], wait = 0;
    for (var start = 0; start < pending.length; start += 3) {
      var chunk = pending.slice(start, start + 3);
      var responses = UrlFetchApp.fetchAll(chunk.map(function (i) {
        return request_(specs[i].method, specs[i].path, specs[i].body);
      }));
      responses.forEach(function (res, k) {
        var i = chunk[k], code = res.getResponseCode();
        var isCreate = specs[i].method === 'post' && specs[i].path === '/pages';
        if (code >= 200 && code < 300) {
          results[i] = JSON.parse(res.getContentText());
        } else if (code === 429 || (code >= 500 && !isCreate)) {
          var headers = res.getHeaders();
          wait = Math.max(wait, Number(headers['Retry-After'] || headers['retry-after'] || 0) * 1000);
          retry.push(i);
        } else if (optional && (code === 403 || code === 404)) {
          results[i] = null;
        } else {
          // Un 401 Notion ne doit pas déconnecter l'utilisateur : on renvoie 502.
          throw httpError_(502, 'Notion ' + code + ' : ' + res.getContentText().slice(0, 300));
        }
      });
    }
    pending = retry;
    if (pending.length) Utilities.sleep(Math.max(wait, 600 * Math.pow(2, attempt)));
  }
  if (pending.length) throw httpError_(503, 'Notion indisponible, réessayez');
  return results;
}

function notion_(method, path, body) {
  return notionBatch_([{ method: method, path: path, body: body }])[0];
}

/** dbs : { nom: databaseId }. Récupère 100 % des pages de chaque base. */
function queryAll_(dbs) {
  var out = {};
  var pending = Object.keys(dbs).map(function (name) { out[name] = []; return { name: name }; });
  while (pending.length) {
    var results = notionBatch_(pending.map(function (q) {
      var body = { page_size: 100 };
      if (q.cursor) body.start_cursor = q.cursor;
      return { method: 'post', path: '/databases/' + dbs[q.name] + '/query', body: body };
    }));
    var next = [];
    results.forEach(function (r, i) {
      var name = pending[i].name;
      Array.prototype.push.apply(out[name], r.results);
      if (r.has_more) next.push({ name: name, cursor: r.next_cursor });
    });
    pending = next;
  }
  return out;
}

/** Complète les relations tronquées par Notion (has_more au-delà de 25 liens). */
function expandRelations_(pages) {
  var jobs = [];
  pages.forEach(function (page) {
    Object.keys(page.properties).forEach(function (key) {
      var p = page.properties[key];
      if (p.type === 'relation' && p.has_more) {
        jobs.push({ prop: p, base: '/pages/' + page.id + '/properties/' + p.id, ids: [] });
      }
    });
  });
  var pending = jobs;
  while (pending.length) {
    var results = notionBatch_(pending.map(function (j) {
      return { path: j.base + '?page_size=100' + (j.cursor ? '&start_cursor=' + j.cursor : '') };
    }));
    pending = pending.filter(function (job, i) {
      results[i].results.forEach(function (item) { job.ids.push({ id: item.relation.id }); });
      job.cursor = results[i].next_cursor;
      return results[i].has_more;
    });
  }
  jobs.forEach(function (j) { j.prop.relation = j.ids; j.prop.has_more = false; });
}

/** Lit une page et vérifie qu'elle appartient bien à la base attendue. */
function getPageInDb_(rawId, dbKey) {
  var page = notion_('get', '/pages/' + parseId_(rawId));
  var parent = page.parent && page.parent.database_id;
  if (!parent || cleanId_(parent) !== cleanId_(dbId_(dbKey))) {
    throw httpError_(404, 'Cette page n\'appartient pas à la base attendue');
  }
  return page;
}

/* ===================== UTILITAIRES ===================== */

/** Accepte un ID (avec ou sans tirets) ou une URL Notion. */
function parseId_(raw) {
  var s = String(raw || '').trim();
  var peek = s.match(/[?&]p=([0-9a-f-]{32,36})/i);
  if (peek) s = peek[1];
  s = s.split(/[?#]/)[0].replace(/\/+$/, '');
  var m = s.match(/([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  if (!m) throw httpError_(400, 'ID ou URL Notion invalide');
  return cleanId_(m[1]).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function cleanId_(id) {
  return String(id || '').replace(/-/g, '').toLowerCase();
}

function prop_(key) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  return String(v || DEFAULTS[key] || '').trim();
}

function dbId_(key) {
  var v = prop_(key);
  if (!v) throw httpError_(500, key + ' non configuré');
  return parseId_(v);
}

function httpError_(code, message) {
  var e = new Error(message);
  e.code = code;
  return e;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ===================== À LANCER DEPUIS L'ÉDITEUR ===================== */

/** 1) Crée les valeurs de test par défaut. */
function setupDefaults() {
  var store = PropertiesService.getScriptProperties();
  Object.keys(DEFAULTS).forEach(function (k) {
    if (!store.getProperty(k)) store.setProperty(k, DEFAULTS[k]);
  });
}

/** 2) Vérifie la configuration et l'accès aux 4 bases (voir le journal d'exécution). */
function checkConfig() {
  var missing = REQUIRED_PROPS.filter(function (k) { return !prop_(k); });
  if (missing.length) throw new Error('Script Properties manquantes : ' + missing.join(', '));
  ['DB_TICKETS_ID', 'DB_MACHINES_ID', 'DB_ANNUAIRE_ID', 'DB_PANNES_ID'].forEach(function (k) {
    var db = notion_('get', '/databases/' + dbId_(k));
    console.log(k + ' OK : ' + Object.keys(db.properties).map(function (n) {
      return n + ' (' + db.properties[n].type + ')';
    }).join(' | '));
  });
}

/** 3) Envoie un exemple à Make pour qu'il détecte la structure des données. */
function testMakeWebhook() {
  var res = UrlFetchApp.fetch(prop_('MAKE_WEBHOOK_URL'), {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      ticketId: '00000000-0000-0000-0000-000000000000',
      emailSlot: 'Email 1',
      to: [prop_('TEST_EMAIL')],
      cc: [prop_('TEST_EMAIL')],
      subject: 'Test OUIDROP Mailer',
      htmlBody: '<!DOCTYPE html><html><body><p>Test</p></body></html>',
      isTest: true
    })
  });
  console.log(res.getResponseCode() + ' ' + res.getContentText());
}
