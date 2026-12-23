# OUIDROP Mailer

## Architecture

```
GitHub Pages                     Apps Script        Services
index.html, styles.css, config.js
app.js (moteur)        ──POST──> Code.gs ──> Notion (4 bases)
mail.js, annuaire.js                    └─> Make (webhook) ──> Mail + statut Notion
```

## 1. Notion

1. Créer une intégration interne (lecture, mise à jour et insertion de contenu) et copier son token.
2. Sur chacune des 4 bases : `•••` > Connexions > ajouter l'intégration. Faire de même sur la base des codes erreur Dropper, sinon leurs noms ne s'affichent pas.
3. L'ID d'une base est la suite de 32 caractères dans son URL, avant `?v=`.
4. Chaque base doit n'avoir qu'**une seule source de données** (le code utilise l'API `2022-06-28`).

## 2. Apps Script

1. Créer un projet sur script.google.com et coller `Code.gs`.
2. Paramètres du projet > Propriétés du script :

| Propriété | Valeur |
|---|---|
| `NOTION_TOKEN` | token de l'intégration |
| `APP_PASSWORD` | mot de passe long et unique |
| `MAKE_WEBHOOK_URL` | URL du Custom Webhook (partie 3) |
| `DB_TICKETS_ID` | ID base Tickets |
| `DB_MACHINES_ID` | ID base Machines |
| `DB_ANNUAIRE_ID` | ID base Annuaire |
| `DB_PANNES_ID` | ID base Pannes |
| `TEST_MACHINE_ID` | créé par `setupDefaults` |
| `TEST_EMAIL` | créé par `setupDefaults` |

3. Exécuter `setupDefaults`, puis `checkConfig` (autoriser les accès). Le journal liste les colonnes et leurs types.
4. Déployer > Nouveau déploiement > Application Web : exécuter en tant que **Moi**, accès **Tout le monde**. Copier l'URL `/exec`.
5. Après toute modification : Gérer les déploiements > Modifier > **Nouvelle version** (l'URL reste la même).

## 3. Scénario Make

### Module 1 – Webhooks > Custom webhook
Créer le webhook, copier son URL dans `MAKE_WEBHOOK_URL`, cliquer sur « Redetermine data structure », puis exécuter `testMakeWebhook`.

### Module 2 – Gmail (ou Email) > Send an email

| Champ | Valeur |
|---|---|
| To | activer **Map**, puis `{{1.to}}` |
| Cc | activer **Map**, puis `{{1.cc}}` |
| Subject | `{{1.subject}}` |
| Body type | Raw HTML / HTML |
| Content | `{{1.htmlBody}}` |

Si le module attend des objets plutôt que des adresses simples, utiliser le module Email qui accepte le tableau, ou intercaler un Iterator + Array aggregator.

### Module 3 – Notion > Make an API Call

Placer un **filtre** avant ce module : `1.isTest` égal à `false` **et** `1.emailSlot` différent de `Personnalisé` (les mails libres ne changent aucun statut).

- URL : `/v1/pages/{{1.ticketId}}`
- Method : `PATCH`
- Headers : `Notion-Version` = `2022-06-28`, `Content-Type` = `application/json`
- Body :

```json
{"properties":{"{{1.emailSlot}}":{"select":{"name":"Envoyé"}}}}
```

Si les colonnes `Email 1/2/3` sont de type *Statut*, remplacer `select` par `status`.

### Error handler (sur le module 2)
Clic droit sur le module 2 > Add error handler. Ajouter le même appel Notion (avec le même filtre) et le corps ci-dessous, puis terminer par la directive **Ignore**.

```json
{"properties":{"{{1.emailSlot}}":{"select":{"name":"Erreur d'envoi"}}}}
```

Enfin, activer le scénario en exécution **immédiate**.

## 4. Contrat d'API

`POST <URL /exec>`, en-tête `Content-Type: text/plain;charset=utf-8`, corps `{ "action", "authPassword", ... }`.

| action | paramètres |
|---|---|
| `verifyAuth` | – |
| `fetchReferenceData` | – |
| `fetchTicket` | `ticketId` |
| `updateTicket` | `ticketId`, `fields` |
| `sendEmail` | `ticketId`, `emailSlot` (`Email 1/2/3` ou `Personnalisé`), `variant`, `fields`, `impact`, `to`, `cc`, `subject`, `htmlBody`, `isTest`, `forceResend` |
| `createPanne` | `panne` |
| `createContact` | `fields` |
| `updateContact` | `contactId`, `fields` |
| `archiveContact` | `contactId` |

Réponse : `{ok:true,data}` ou `{ok:false,code,error}`. Le `401` est dans le champ `code`, car Apps Script répond toujours en HTTP 200.

## 5. Bouton d'ouverture dans Notion

Dans la base Tickets, ajouter une propriété **Formule** nommée « Mailer » :

```
link("✉️ Préparer le mail", "https://<org>.github.io/<repo>/?ticketId=" + id())
```

Remplacer `<org>` et `<repo>` par les vôtres.

## 6. Base Pannes : colonnes lues

`Panne` (famille), `Impacts`, `Objet Email 1/2`, `Corps Email 1/2`, `Actions`, `Sites concernés`, plus la colonne **titre** (nom de la panne).
`Sites concernés` est facultatif : s'il est rempli, la panne remonte en tête de liste, avec l'étiquette « Ce site », quand le ticket concerne une de ces machines. Vide = panne valable partout.

## 7. Autres réglages

- ID du ticket : lien Notion, identifiant (`42d37d20-…`) ou ID court (`GEN-6550`).
- Signature : le champ **Personne** du ticket fournit le prénom (une seule personne, la première). Vide = signature maintenance classique.
- Logo de la signature : celui de votre signature Gmail par défaut. Pour un lien durable, déposez l'image dans le dépôt et mettez son URL complète dans `signatureLogo` (`config.js`).
- Annuaire > Ménage : « Conserver » masque un contact inactif 12 mois sur l'appareil utilisé ; « Archiver » l'envoie dans la corbeille Notion.


## Modèles d'e-mail (design et structure)

- **`mail-templates.js`** : tous les contenus éditables (statut et couleur du bandeau, cellules de la carte de synthèse, paragraphes, objets). La syntaxe est expliquée en tête du fichier. Modifier ce fichier ne touche ni la mise en page ni la signature.
- **`mail.js`** : mise en page (bandeau, carte, pastilles de commandes, signature). Rarement à modifier.
- **Clients impactés** : une ligne composée uniquement de numéros (séparés par virgule, point-virgule ou espace) devient des pastilles ; toute autre ligne est affichée en texte.
- **Icône des bornes** (en haut à droite du bandeau) : station bloquée = deux rouges ; côté bloqué = côté concerné rouge, l'autre vert ; Email 2 « rétabli » = deux vertes ; masquée pour température, mail personnalisé ou si le côté n'est pas renseigné.
- **`assets/`** : PNG utilisés dans le mail (logo blanc, 4 combinaisons de bornes). À publier avec le site : les clients mail ne supportent pas le SVG et chargent ces images via l'URL publique GitHub Pages. Sans publication (ouverture en local), les images n'apparaissent pas chez les destinataires.
- Mobile : bandeau et carte s'adaptent (colonnes empilées sous 600 px).

## Suivi des envois, sections repliables, colonne « Panne »

- **Onglet « Suivi des envois »** (`suivi.js`, route `fetchSentTickets`) : tickets modifiés sur la plage choisie (jour, semaine, mois, personnalisée, avec flèches précédent/suivant) dont au moins un mail a un statut. Filtres : personne, site, recherche, « mails manquants uniquement ». Règles : Email 1 envoyé => Email 2 et Email 3 obligatoires ; Email 2 envoyé => Email 3 obligatoire ; statut « Erreur » signalé. La date utilisée est la **dernière modification du ticket** (Make écrit « Envoyé » dans Notion) ; une colonne date « Envoyé le » serait plus précise.
- **Sections de gauche repliables** (`collapse.js`) : bouton chevron sur chaque carte, état mémorisé dans le navigateur.
- **Panne** : la colonne titre « Panne » est le nom de la panne. La « famille » est désormais **optionnelle** (colonne `Famille` ou `Catégorie`, à créer si souhaité) ; sans elle, le filtre par famille est masqué.

## Email 3 : suivi d'incident (diagnostic)

Contenu et textes : `mail-templates.js`, cas `diagnostic` (sections de l'encadré, libellés, icônes, objet « Suivi d'incident sur le {site} | ID : {n°} »). Mise en page : `mail.js`.

- **Titre + frise** : Date (type date) + « Heure de prise en charge » (texte) = début ; « Heure de reprise prévue » (texte) = reprise, au format `14h30`, ou `12/12 14h30` si l'incident dépasse la journée. Jour unique : barre gris / rouge / vert avec heures et durée. Plusieurs jours : une cellule par jour (jusqu'à 8 jours), durée en « 2 j 1 h ».
- **Encadré** : Explication panne (titre client + description client de la panne, ou description personnalisée saisie dans l'interface), Impact sur le service (champ « Impact service client » de la panne, sinon déduit de Station/Côté bloqué), Commandes impactées, Intervention sur place (facultatif, saisi dans l'interface, non enregistré dans Notion).
- **Commandes impactées** : une ligne `10426738 - précision` (ou `(précision)`) affiche la commande avec son commentaire ; `1042, 1043` ou un numéro par ligne = pastilles ; tout autre texte reste affiché tel quel.
- **Icônes** : sources SVG dans `assets/icons/`, versions PNG `assets/ic-*.png` utilisées dans le mail (le SVG n'est pas pris en charge par les clients mail).

### BDD Pannes : colonnes lues (noms tolérants à la casse et aux accents)
`Panne` (titre interne) · `Titre client` · `Description interne` · `Description client` · `Impacts` · `Impact service client` · `Codes erreur Dropper` · `Corps Email 1/2` · `Actions` · `Famille` (facultatif) · `Actif` (case à cocher, facultatif).

### BDD Tickets : colonnes lues
`Date` (date) · `Heure de prise en charge` (texte) · `Heure de reprise prévue` (texte) · `Durée interruption` (formule, affichée si la durée ne peut être calculée) · `Panne` (relation vers la BDD Pannes : présélectionne la panne) · `Historique envois` (texte rempli par Make, lu et exposé par l'API).
Make : ajouter au module Notion qui écrit « Envoyé » une mise à jour de `Historique envois` en concaténant l'ancienne valeur et `Email N : JJ/MM/AAAA HH:mm`.
