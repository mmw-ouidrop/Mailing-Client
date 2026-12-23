/**
 * OUIDROP Mailer - MODÈLES D'E-MAIL (données éditables).
 *
 * Ce fichier ne contient que du contenu : statuts, couleurs, lignes de la carte de synthèse,
 * paragraphes et objets. La mise en page (bandeau, carte, signature) est dans mail.js.
 *
 * VARIABLES utilisables dans les textes, avec {nom} :
 *   {site} {id} {idPart} {cote} {heure} {duree} {dureeOk} {dureeLabel}
 *   {zone} {zoneName} {zoneDu} {zoneNoun} {zoneBadge} {seuils}
 *   Email 3 (diagnostic) : {panneTitre} {panneDesc} {impactService} {intervention}
 * MISE EN FORME : **gras**, \n = retour à la ligne.
 *
 * PARAGRAPHE (dans "text") :
 *   'Texte simple'
 *   { text:'…', when:'heure' }                    affiché seulement si {heure} est renseignée
 *   { text:'…', unless:'heure' }                  affiché seulement si {heure} est vide
 *   { text:'si renseignée', when:'heure', else:'sinon' }
 *   { box:'…', tone:'alert' | 'dark' }            encadré
 *
 * CARTE DE SYNTHÈSE ("card") : liste de cellules, affichées 2 par ligne.
 *   { label:'Reprise prévue', value:'{heure}', empty:'À communiquer' }
 *     when:'var'  -> cellule masquée si la variable est vide (sauf si "empty" est fourni)
 *
 * CLIENTS ("clients") : false pour ne jamais les afficher, sinon
 *   { label:'Commandes impactées', empty:'texte si aucun', note:'texte sous la liste' }
 *   (sans "empty", la zone n'apparaît que s'il y a des clients impactés)
 *
 * COULEURS : la clé "color" renvoie à "colors" ci-dessous.
 */
window.OUIDROP_TEMPLATES = {
  colors: {
    interrompu: '#EC7C7C',
    ralenti: '#E67E22',
    retabli: '#27AE60',
    info: '#0D2E5B'
  },

  cases: {
    'email1-interrompu': {
      status: 'Service interrompu', color: 'interrompu',
      subject: 'Incident sur le {site} - Service interrompu{idPart}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: 'Impact', value: 'Station indisponible' },
        { label: 'Reprise prévue', value: '{heure}', empty: 'À communiquer' }
      ],
      clients: { label: 'Commandes impactées' },
      text: [
        'Bonjour,',
        'Nous vous informons qu’un incident est actuellement en cours sur le **{site}**.',
        'Les utilisateurs présents sur place ont été invités à revenir ultérieurement. Nos équipes sont mobilisées et une intervention est en cours afin de rétablir le service dans les meilleurs délais.',
        { when: 'heure', text: 'Nous vous tiendrons informés de l’évolution de la situation.',
          else: 'Nous revenons vers vous dans les plus brefs délais pour vous indiquer une heure de reprise.' }
      ]
    },

    'email1-ralenti': {
      status: 'Service ralenti', color: 'ralenti',
      subject: 'Incident sur le {site} - Service ralenti{idPart}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: 'Impact', value: 'Borne de {cote} indisponible' },
        { label: 'Reprise prévue', value: '{heure}', empty: 'À communiquer' }
      ],
      clients: { label: 'Commandes impactées', empty: 'Aucun utilisateur n’est impacté par l’incident.' },
      text: [
        'Bonjour,',
        'Nous vous informons que le service est actuellement ralenti sur le **{site}**.',
        'Seule la borne de **{cote}** est temporairement indisponible. Le chargement et les retraits peuvent être réalisés normalement sur l’autre côté de la borne.',
        { unless: 'heure', text: 'Nos équipes sont mobilisées afin de rétablir le service dans les meilleurs délais. Nous revenons vers vous pour vous indiquer une heure de reprise.' },
        'Nous vous tiendrons informés de l’évolution de la situation.'
      ]
    },

    'email2-ralenti': {
      status: 'Service ralenti', color: 'ralenti',
      subject: 'Incident sur le {site} - Service ralenti{idPart}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: 'Impact', value: 'Borne de {cote} indisponible' },
        { label: 'Reprise prévue', value: '{heure}', empty: 'À communiquer' },
        { label: 'Durée d’interruption de la station', value: '{dureeOk}', when: 'dureeOk' }
      ],
      clients: { label: 'Commandes impactées' },
      text: [
        'Bonjour,',
        'Le service est partiellement rétabli sur le **{site}** et reste ralenti.',
        'Seule la borne de **{cote}** est encore indisponible. Le chargement et les retraits peuvent être réalisés normalement sur l’autre côté de la borne.',
        { unless: 'heure', text: 'Nos équipes restent mobilisées afin de rétablir le service dans les meilleurs délais. Nous revenons vers vous pour vous indiquer une heure de reprise.' },
        'Nous vous tiendrons informés de l’évolution de la situation.'
      ]
    },

    'email2-retabli': {
      status: 'Service rétabli', color: 'retabli',
      subject: 'Incident sur le {site} - Service rétabli{idPart}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: '{dureeLabel}', value: '{duree}' },
        { label: 'Reprise effective', value: '{heure}', when: 'heure' }
      ],
      clients: { label: 'Commandes impactées' },
      text: [
        'Bonjour,',
        { when: 'side',
          text: 'L’incident est désormais résolu, la borne impactée a été remise en fonctionnement et le service est pleinement opérationnel.',
          else: 'L’incident est désormais résolu et le service est pleinement opérationnel.' },
        'Nous poursuivons l’analyse pour identifier les causes exactes et prévenir toute récurrence.'
      ]
    },

    /* Email 3 : diagnostic / suivi d'incident (mise en page spéciale : titre + frise + encadré). */
    'diagnostic': {
      layout: 'diagnostic',
      status: 'Suivi d’incident', color: 'info',
      subject: 'Suivi d’incident sur le {site} | ID : {id}',
      text: [
        'Bonjour,',
        'Voici le bilan de l’incident survenu sur votre site.'
      ],
      timeline: { start: 'Début de l’incident', end: 'Reprise du service', duration: 'd’interruption' },
      /* Encadré : une section par ligne. icon = fichier assets/ic-<icon>.png ; when = variable à renseigner. */
      sections: [
        { icon: 'wrench', label: 'Explication panne', title: '{panneTitre}', text: '{panneDesc}' },
        { icon: 'gauge', label: 'Impact sur le service', text: '{impactService}', bold: true },
        { icon: 'package', label: 'Commandes impactées', clients: { empty: 'Aucune commande impactée.' } },
        { icon: 'hard-hat', label: 'Intervention sur place', text: '{intervention}', when: 'intervention' }
      ]
    },

    'suivi': {
      status: 'Suivi d’incident', color: 'info',
      subject: 'Suivi d’incident sur le {site}{idPart}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' }
      ],
      clients: { label: 'Commandes impactées' },
      text: [
        'Bonjour,',
        'Nous revenons vers vous au sujet de l’incident survenu sur le **{site}**.',
        'Nous restons à votre disposition pour tout complément.'
      ]
    },

    'temp-1': {
      status: 'Alerte température', color: 'interrompu',
      subject: 'Incident température sur le {site} - Service ralenti',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: 'Zone concernée', value: '{zoneName}' }
      ],
      clients: false,
      text: [
        'Bonjour,',
        'Nous constatons un problème de température sur le **{site}** sur la zone {zoneDu}{zoneBadge}.',
        { box: '**Seuils d’alerte :**\n{seuils}', tone: 'alert' },
        'Au-delà de ces seuils, la chaîne du froid n’est plus conforme et la qualité des produits stockés dans la zone concernée ne peut plus être garantie.',
        'Nous vous remercions de nous indiquer par retour de mail votre position : maintien ou coupure de l’accès à la zone concernée.',
        { box: 'Sans retour de votre part dans un délai de 30 minutes à compter de l’envoi de ce message, nous serons contraints de couper l’accès à la zone concernée jusqu’au rétablissement de températures conformes.', tone: 'dark' }
      ]
    },

    'temp-2': {
      status: 'Blocage préventif', color: 'interrompu',
      subject: 'Incident T° Blocage {zone} - {site}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: 'Zone bloquée', value: '{zoneName}' }
      ],
      clients: { label: 'Commandes impactées', note: 'Ces clients possédaient au moins un casier dans la zone bloquée.' },
      text: [
        'Bonjour,',
        'Nous vous informons du **blocage préventif des caissons {zoneNoun}** du **{site}**.',
        'Les retraits des clients et les chargements des livreurs sont suspendus sur cette zone.',
        'Un déblocage reste possible sur réponse écrite et claire de votre part à ce mail.',
        'Sans cette réponse, le blocage sera maintenu jusqu’au retour à la normale des températures.'
      ]
    },

    'temp-3': {
      status: 'Suivi température', color: 'interrompu',
      subject: 'Suivi incident température sur le {site}{idPart}',
      card: [
        { label: 'Site', value: '{site}' }, { label: 'Ticket', value: '{id}', when: 'id' },
        { label: 'Zone concernée', value: '{zoneName}' }
      ],
      clients: false,
      text: [
        'Bonjour,',
        'Nous revenons vers vous au sujet de l’incident de température survenu sur la zone {zoneDu}{zoneBadge} du **{site}**.',
        'Nous restons à votre disposition pour tout complément.'
      ]
    }
  }
};
