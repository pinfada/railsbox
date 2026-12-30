# Modèle de menace

railsbox exécute une application Rails **entièrement côté client** : Puma,
PostgreSQL et Redis tournent dans une VM émulée à l'intérieur de l'onglet du
visiteur. Ce modèle inverse les hypothèses habituelles d'une application web —
ce document explicite ce qui est protégé, ce qui ne l'est pas, et ce qu'il ne
faut jamais faire.

Le cadrage vaut pour tout ce qui suit : railsbox sert à **montrer et faire
essayer**, jamais à opérer un service — ni paiements live, ni base partagée
entre clients, ni données qui doivent survivre à l'onglet (voir « Ce que
railsbox n'est PAS » dans le [README](README.md)).

## Principe fondamental : il n'y a pas de serveur à protéger

Tout ce qui est embarqué dans les artefacts (image disque, instantané mémoire)
est **lisible par quiconque visite la sandbox** : le disque est téléchargé
par le navigateur, la RAM restaurée est inspectable, l'utilisateur est root
dans sa propre VM. En conséquence :

- **N'embarquez jamais de vrais secrets de production** dans une image ou un
  instantané : clés Stripe réelles, identifiants OAuth, clés de chiffrement
  de données réelles, dumps de bases contenant des données personnelles.
  railsbox **retire** les clés de credentials de l'application et **refuse** de
  construire quand le bloc `env:` ou un `.env*` porte un secret reconnaissable.
  C'est un filet, pas une garantie : un secret écrit dans le code, dans
  `config/*.yml` ou dans les données de démonstration passe au travers.
- Les secrets générés au build (`SECRET_KEY_BASE`, clés de chiffrement) sont
  des **valeurs jetables propres à la sandbox** : ils ne protègent rien et ne
  doivent être réutilisés nulle part.
- Depuis le découpage base / application (ADR 0002), ces clés sont figées dans
  l'**image de base mutualisée**, pas par application : toutes les sandboxes
  bâties sur une même base partagent la même `SECRET_KEY_BASE` et les mêmes
  clés ActiveRecord Encryption, et cette base est un artefact public
  téléchargeable. C'est sans effet ici — la session d'un visiteur n'a de sens
  que dans sa propre VM, dont il est déjà root — mais l'hypothèse tombe dès
  qu'une sandbox cesse d'être publique et jetable (previews privées de la
  phase 2) : ce jour-là, les clés devront redescendre au niveau du disque
  applicatif.
- Les valeurs saisies dans l'inspecteur d'environnement sont stockées dans le
  navigateur du visiteur : dans `localStorage`, sous une clé propre à la
  sandbox, et dans l'instantané IndexedDB quand il est pris après leur saisie.
  Elles ne quittent jamais sa machine — mais quiconque a accès à ce navigateur
  peut les lire, comme toute page de la même origine. La clé par sandbox évite
  qu'une valeur parte dans la VM d'une autre sandbox ; ce n'est pas un
  cloisonnement. Décocher « Conserver les valeurs sur ce navigateur » efface la
  clé **et** tout instantané qui peut contenir ces valeurs : elles ne vivent
  plus que dans la page ouverte. Dans une distribution privée, le visiteur n'a
  pas ce choix : la case est décochée et verrouillée.
- **Le bocal à cookies du proxy est persisté en IndexedDB** (base
  `railsbox-cookies`, une entrée par racine de publication) : sans cela, la
  mort du Service Worker — que le navigateur provoque dès qu'il est inactif —
  ferait perdre au visiteur sa session Rails en plein parcours. Ce stockage vit
  dans l'origine, exactement comme le localStorage de l'inspecteur ci-dessus :
  il est donc lisible par tout script same-origin, y compris par un XSS dans
  l'application émulée. Voir « Cookies et protection CSRF » plus bas pour ce
  que le dispositif protège réellement. Dans une distribution privée, c'est
  la page ouverte qui tient les cookies, en mémoire (`shared/cookies-prives.js`) :
  ils n'atteignent ni le worker ni le poste, et disparaissent avec elle.
- Chaque visiteur a **sa propre copie isolée** : personne ne peut lire ou
  polluer les données d'un autre visiteur. C'est une propriété du design.

## Ce qui est activement défendu

| Frontière | Défense |
|---|---|
| Fichiers de l'application → disque public | clés de credentials (`config/master.key`, `config/credentials/*.key`) retirées du contexte et remplacées par une paire jetable ; `.npmrc`, `.yarnrc.yml` et `.netrc` effacés de la racine du disque ; construction refusée si un `.env*`, `.bundle/config` ou le bloc `env:` porte un secret reconnaissable ; chaque dérogation se nomme (`env_assume_public:`) |
| Dépôt source privé → vitrine publique | le dépôt source n'est nommé ni dans le README publié ni dans le nom par défaut de la sandbox ; le jeton du workflow n'a besoin que de `contents: read`, la clé de déploiement n'écrivant que sur la vitrine |
| Conteneur de construction → machine qui construit | construction refusée si `/app`, `/app/.railsbox` ou le rapport de l'étage d'assets est un lien symbolique : le script les lit sur l'hôte, et une dépendance hostile lui ferait publier ou effacer des fichiers de cette machine |
| Archives compilées dans la VM → toutes les sandboxes | Ruby et pgvector ne sont compilés que si l'archive a l'empreinte SHA-256 inscrite dans ce dépôt ; une version de Ruby sans empreinte connue arrête la construction |
| Contenu VM → HTML de la page hôte | échappement systématique (`escapeHtml`, pages d'erreur) |
| Requêtes iframe → VM | validation stricte (`request-codec.js`) : méthodes en liste blanche, chemins filtrés, en-têtes hop-by-hop retirés, aucune interpolation shell |
| Application ↔ page hôte | iframe `sandbox` (pas de navigation du parent, pas de popups) |
| XSS dans l'application → exfiltration réseau | CSP posée sur **toute** réponse de l'application, quel que soit son type, et sur tout document ou worker de notre origine qui n'est pas la coquille (`connect-src 'self'`, `form-action 'self'`) : l'application pouvait sinon se servir du réseau d'une page de l'hébergeur. Fetch/XHR/beacon et formulaires vers des tiers sont bloqués. Une politique posée par l'application n'y substitue pas la nôtre : les deux s'appliquent conjointement. **C'est un durcissement, pas une frontière.** Un script de l'application peut encore écrire à un tiers par une image (`img-src` reste large, pour les fonds de carte), par une navigation, ou en enregistrant un autre Service Worker, voire en désinscrivant le nôtre et la politique avec lui. L'iframe étant same-origin, une telle app peut aussi lire le `localStorage` de la page et l'IndexedDB de l'origine (d'où l'option « session seulement » de l'inspecteur) |
| Encadrement de l'application par un tiers | la CSP injectée impose `frame-ancestors 'self'` à toute réponse de l'application. railsbox **lève** l'interdiction que l'application pose elle-même (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) — il impose l'iframe, il doit donc en assumer la conséquence — mais la remplace par la sienne : l'encadrement reste limité à notre origine, jamais ouvert |
| Requêtes forgées par un tiers → VM | refusées en **403** par le Service Worker (`appRequestRefusal`) : navigation de premier niveau, signal d'origine étranger (`Origin`, référent, `Sec-Fetch-Site`) ou écriture non attribuable n'atteignent jamais le pont — voir la règle exacte ci-dessous |
| Commandes du proxy (pont VM, identité des artefacts, cookies du document, reprise de session) | acceptées sur un `MessagePort` privé, gardé dans la fermeture du module de la coquille, et nulle part ailleurs. Un canal ne se **propose** pas, il **répond** à un tour que le worker seul ouvre, avec un nonce à usage unique, périssable et adressé à un seul client. **C'est un durcissement, pas une isolation** : « Le canal privé », plus bas, dit ce qui est garanti et ce qui ne l'est pas. Éprouvé de bout en bout : `tests/e2e/frontiere-coquille.e2e.spec.mjs`, `tests/e2e/relais-onglets.e2e.spec.mjs` et, avec le vrai `main.js`, `tests/e2e/coquille-reelle.e2e.spec.mjs` et `tests/e2e/relais-onglets-reel.e2e.spec.mjs` |
| Deux onglets sur la même sandbox | un verrou exclusif Web Locks (`shared/election-onglet.js`) élit l'onglet actif : un seul boote une VM, le second l'annonce au visiteur et propose de reprendre la main. L'isolation entre sandboxes est celle des **visiteurs**, pas des onglets — le Service Worker ne retient qu'un pont, si bien que deux VM concurrentes faisaient partir les écritures d'un onglet dans la VM de l'autre |
| Page hôte | Content-Security-Policy (`index.html`), `X-Content-Type-Options: nosniff` |
| Serveur de dev | n'écoute que cette machine (`127.0.0.1`) tant que `HOST` ne l'élargit pas, et l'annonce alors au démarrage ; anti-traversée de répertoire (`resolveSafePath`, testée) |
| Redirections | réécrites sous `/app` uniquement si same-origin ; les externes ne sont pas suivies par le proxy |
| Cookies de l'application | tenus par le Service Worker (`shared/cookie-jar.js`), jamais rendus au document : `document.cookie` reste vide et Rails retrouve sa session. Ce n'est PAS une mise hors de portée du script — voir ci-dessous |
| Cache des artefacts | réservé aux réponses publiques et indépendantes de la session. Pour GitHub Pages qui annonce seulement `max-age`, le worker vérifie que les octets sont accessibles sans identifiants. Une mise à jour du format purge les anciennes entrées |
| Instantanés de la VM (IndexedDB) → après la session, ou un autre compte | dans une distribution privée, aucun n'est écrit sur le poste ni relu : l'instantané publié reste en mémoire le temps de l'onglet. Une copie antérieure est effacée quand l'hébergeur sert la sandbox, ou la refuse parce que la session est expirée (401) ou révoquée (403). Un autre onglet encore ouvert ne peut pas la réécrire ensuite. La distribution se reconnaît à la réponse qui sert `v86-config.json` (`Cache-Control: private` ou `no-store`, `Vary: Cookie` ou `Authorization`), ou au premier refus de session. **Limites** : une copie d'avant reste sur le poste tant que personne n'y rouvre la sandbox, ou si l'hébergeur est injoignable ou en panne (elle n'est alors pas restaurée) ; ce qu'un visiteur a téléchargé pendant sa session, il a pu l'enregistrer |
| Valeurs de l'inspecteur (`localStorage`) et bocal à cookies (IndexedDB) → après la session, ou un autre compte | même signal et mêmes moments que les instantanés ci-dessus : dans une distribution privée, ni l'un ni l'autre n'est écrit ni relu, et les copies antérieures sont effacées. Les cookies sont retenus par la page avant d'atteindre le worker, qui n'a donc rien à écrire, même dans une version antérieure. **Limites** : celles des instantanés ; un worker d'une version antérieure, redémarré juste avant un refus en cours de visite, ne prévient pas la page, et l'effacement attend le chargement suivant ; tant que ce worker n'est pas remplacé (d'ordinaire quelques secondes, davantage si une lecture retenue l'occupe), une requête `credentials: "omit"` de l'application emporte quand même ses cookies, vers la VM du visiteur seulement ; si le navigateur refuse l'effacement, la copie antérieure reste sur le poste, sans être relue ; et ce que l'application range elle-même dans le navigateur (`document.cookie`, son propre `localStorage`) n'est pas effacé |
| Ressources statiques de l'application | l'extraction et le proxy acceptent une liste d'extensions. Les documents actifs passent par la VM sous `/app/`, avec sa politique de sécurité |

### Le canal privé : ce qui est garanti, ce qui ne l'est pas

L'application partage l'origine de la coquille (`allow-same-origin`, voir « Hors
périmètre »). Un XSS dans l'application exécute donc du code dans la page de la
coquille. Le canal privé réduit ce qu'il y gagne. Il ne l'isole pas.

**Garanti :**

- Le worker refuse toute commande reçue hors du port privé, même envoyée depuis
  la page de la coquille, avec son URL.
- Aucune propriété de `window` ne porte ce port. Les fonctions du navigateur qui
  le manipulent (`MessageChannel`, `postMessage`, `start`, `onmessage`,
  `MessageEvent.data`, `addEventListener`) sont capturées avant que
  l'application n'existe : les remplacer ensuite ne le livre pas.
- L'objet VM, par lequel passe chaque requête, n'est exposé sur `window.__vm`
  que si la coquille est servie par `localhost`, `127.0.0.1` ou `[::1]`. Il ne
  l'est jamais sur une sandbox publiée.
- Une coquille affichée dans un cadre n'obtient pas de canal. L'application peut
  charger cette adresse dans un cadre à elle et en piloter le code avant le
  nôtre : elle obtenait ainsi le canal au redémarrage du worker.

**Non garanti :**

- **Le secret des requêtes et de la VM face à un script de l'application.** Il
  lui suffit de remplacer, dans la page de la coquille, une fonction que la
  requête traverse. `TextEncoder.prototype.encode` livre chaque requête envoyée
  à la VM, en-tête `cookie:` et cookies `HttpOnly` compris.
  `V86.prototype.serial0_send` livre l'émulateur, donc la mémoire de la VM. Ne
  plus exposer `window.__vm` retire la prise la plus simple, pas la dernière :
  une liste de fonctions protégées est une énumération, jamais une preuve.
- **Le canal au redémarrage du worker.** Le navigateur tue le worker dès qu'il
  est inactif ; la coquille le reprend parce qu'elle écoute la première. Un
  ordre n'est pas une frontière. L'application le renverse en ouvrant la
  coquille dans une nouvelle fenêtre, au premier clic du visiteur : elle en
  pilote le code avant le nôtre et peut obtenir le canal. Le type de cadre ne
  permet pas de la refuser, Chromium l'annonce comme un onglet ordinaire.
- **Le reste de l'origine.** `localStorage` et IndexedDB sont lisibles, donc le
  bocal à cookies et les valeurs de l'inspecteur, ceux des autres sandboxes du
  même compte compris.
- **L'usage en local.** `window.__vm` y donne la VM à tout script de la page,
  application comprise.

Seule une origine séparée pour l'application fermerait ces voies. C'est une
limite connue, non traitée à ce jour :
[ADR 0008](docs/decisions/0008-separation-origine-de-l-application.md).

### Cookies et protection CSRF

Un Service Worker ne peut pas faire poser de cookie : `Set-Cookie` est un
en-tête interdit sur une `Response` construite, silencieusement filtré. Le
proxy tient donc lui-même le magasin — sans quoi la session Rails n'existe
pas, et **toute écriture est refusée en 422 `InvalidAuthenticityToken`**.

Quatre conséquences côté sécurité, dont deux corrigent des affirmations qui ont
figuré ici et qui étaient fausses.

- **Ce que l'isolation gagne, exactement.** `document.cookie` reste vide : la
  session ne se lit pas par le chemin habituel, et un `HttpOnly` posé par Rails
  n'est pas rendu au document. Ce n'est PAS « hors de portée de tout script » —
  cette formulation a figuré ici, elle est fausse. L'iframe applicative est
  same-origin ; un XSS dans l'application peut ouvrir l'IndexedDB
  `railsbox-cookies` de l'origine, tout comme il peut lire le `localStorage` de
  l'inspecteur. Deux gardes bornent la portée de ce défaut, sans le supprimer :
  aucune requête inter-origine n'atteint le pont, et les commandes du proxy ne
  voyagent que sur le port privé de la coquille. Cette seconde garde gêne un XSS
  applicatif, elle ne l'arrête pas : voir « Le canal privé », plus haut.
- **L'en-tête `Origin` n'est plus relayé au guest** (`request-codec.js`).
  Rails le compare à `request.base_url` (`forgery_protection_origin_check`) ;
  or le guest ne peut pas connaître de façon fiable l'origine publique
  (schéma forcé à `https` pour les applications en `force_ssl`, port de
  développement, sous-répertoire de publication), et le moindre écart produit
  un 422 opaque sur une application **non modifiée**. Rails traite une origine
  absente comme valide, et la protection CSRF reste portée par le jeton de
  session.
- **Le Service Worker CONTRÔLE l'origine au lieu de s'en remettre au retrait.**
  On a écrit ici qu'un Service Worker « n'intercepte que les requêtes de ses
  propres clients same-origin ». C'est faux, et le corriger était indispensable :
  dans l'algorithme *Handle Fetch*, une requête de **navigation** est routée par
  *Match Service Worker Registration* sur l'URL de la requête, sans considérer
  le client initiateur. Un formulaire posté depuis un site tiers vers
  `https://<hôte>/<depot>/app/…` traversait donc le proxy, qui y attachait le
  cookie de session du bocal — lequel n'applique pas `SameSite`. Le seul jeton
  d'authenticité ne suffisait pas : il ne couvre pas les routes en
  `skip_forgery_protection` ou `null_session`, fréquentes sur les contrôleurs
  API des applications visées. Le proxy **refuse en 403** ; la règle exacte est
  détaillée ci-dessous.

- **Les cookies que l'application pose en JavaScript sont rapportés par la
  coquille, jamais par l'application.** Le bocal n'apprend que par
  `Set-Cookie` ; or l'iframe est same-origin, donc `document.cookie = "timezone=…"`
  (fuseau, locale, consentement, js-cookie) crée un vrai cookie du navigateur
  dont aucune réponse de la VM n'a parlé. Un Service Worker n'a pas de DOM et
  ne voit pas non plus l'en-tête `Cookie` des requêtes qu'il intercepte : il
  DEMANDE donc ces cookies à la coquille (`cookies-document-request`) — sur le
  canal privé, et sur lui seul, si bien qu'aucun document servi sous `/app/` ni
  aucun script injecté ne peut dicter des cookies que le navigateur ne lui
  montre pas. Trois gardes encadrent ce qui revient : le **bocal reste
  autoritaire** (un nom qu'il porte n'est ni doublé ni remplacé, la session et
  les `HttpOnly` sont donc hors d'atteinte de ce chemin), le rapport passe par
  les **mêmes validations que l'ingestion** (`isTransmissibleCookie` : ni CR/LF,
  ni `;`, ni codepoint hors latin-1, longueurs bornées), et rien ne circule
  dans l'autre sens — la demande est vide, la réponse ne peut porter que ce que
  le navigateur expose déjà à la page. L'implémentation précédente s'appuyait
  sur le **Cookie Store API**, absent de WebKit et tardif dans Firefox : la
  fusion n'avait pas lieu sur deux moteurs sur trois. Quand la coquille tarde à
  répondre, le proxy repart sur son **dernier rapport connu** plutôt que sur
  rien : un cookie que l'application vient d'effacer peut donc l'accompagner
  une requête de plus — sans effet sur ce que le bocal, lui, tient. Limite
  subsistante,
  mesurée et assumée : un cookie posé **sans `Path` explicite** depuis une page
  `/app/…` prend `<base>/app` pour chemin, reste invisible du document coquille
  et n'est donc pas récupéré — c'était déjà la portée exacte du Cookie Store
  API. Les trois moteurs se comportent ici à l'identique
  (`tests/e2e/cookies-proxy.e2e.spec.mjs`).

  Le relais est activé pour les noms explicitement déclarés sous
  `browser_cookies` dans `railsbox.yml`. Par exemple,
  `browser_cookies: [timezone, locale]` autorise ces deux noms lorsque
  la coquille est ouverte à la racine de publication (`/depot/`). Une requête
  `/app/` avec `credentials: "omit"` exclut tous les cookies dans les deux
  sens, y compris ceux du bocal Rails.

### La règle de refus, et pourquoi elle ne repose pas sur les en-têtes

Le premier correctif ne lisait que les en-têtes `Origin` et `Sec-Fetch-Site`.
**Il ne fonctionnait que sur Chromium.** Un relevé complet de la `Request`
d'une navigation interceptée, moteur par moteur, le montre :

| Signal | Chromium | Firefox | WebKit |
|---|---|---|---|
| en-tête `Origin` | navigations non-GET seulement | **jamais** | **jamais** |
| en-tête `Sec-Fetch-Site` / `Sec-Fetch-Dest` | **jamais** | **jamais** | **jamais** |
| `Request.mode` (`navigate`) | oui | oui | oui |
| `Request.destination` (`document` / `iframe`) | oui | oui | oui |
| `Request.referrer` | oui | oui | oui |
| `FetchEvent.clientId` sur une navigation | vide | vide | vide |

`Sec-Fetch-*` est ajouté **après** l'interception, à l'étage réseau : aucun
Service Worker ne le voit, sur aucun moteur. Une défense qui n'a que ces deux
en-têtes est donc aveugle sur deux moteurs sur trois — un POST forgé y
atteignait réellement la VM, ce qu'une épreuve de bout en bout mesure
désormais sur les trois (`tests/e2e/cookies-proxy.e2e.spec.mjs`).

La règle appliquée à toute requête `/app/*` (`appRequestRefusal`,
`shared/proxy-logic.js`) est donc bâtie sur la **forme** de la requête :

1. **Signal d'origine contradictoire → 403.** `Origin` présent et différent du
   nôtre (y compris l'origine opaque `null`), `Sec-Fetch-Site`
   `cross-site`/`same-site`, ou référent d'une autre origine.
2. **Navigation de premier niveau (`destination: "document"`) → 403.**
   L'application n'est jamais une navigation de premier niveau : la coquille ne
   l'ouvre que dans son iframe. Un formulaire forgé par un tiers, lui, en est
   toujours une. C'est le seul signal qui ferme l'attaque classique sur les
   trois moteurs. Rien de légitime n'y est perdu : un lien entrant vers
   `/app/…` tombe de toute façon sur une VM qui n'a pas booté.
3. **Navigation qui écrit sans origine attribuable → 403.** Une navigation
   d'iframe de méthode autre que `GET`/`HEAD` doit porter un `Origin` ou un
   référent *de notre origine*. Sans cela, un attaquant qui met notre `/app/`
   dans **son** iframe et supprime son référent ne laisserait, sur Firefox,
   aucun signal — et `frame-ancestors 'self'` ne l'empêche que de **rendre** la
   réponse, la requête ayant déjà écrit dans la VM.
4. **Le reste n'est pas contrôlé, et c'est un théorème.** Une sous-ressource
   (`fetch`, XHR, image…) n'est interceptée que si son client est **contrôlé**
   par le worker, donc same-origin par construction : mesuré, un `fetch()`
   inter-origine vers `/app/*` n'atteint le worker sur aucun des trois moteurs.
   Les `fetch()` de la coquille et de l'application passent donc sans condition.

Ce refus est strictement plus fort que `SameSite=Lax` — qui laisserait encore
passer une navigation GET inter-site avec ses cookies — et c'est pourquoi le
bocal n'a pas besoin d'apparier `SameSite`.

**Ce qui reste hors de portée de cette règle :**

- Une **lecture** (`GET`/`HEAD`) déclenchée depuis l'iframe d'un attaquant qui
  supprime son référent : elle ne laisse aucun signal sur Firefox, et n'est
  refusée que si elle porte un référent ou un `Origin` étranger. L'attaquant ne
  peut pas lire la réponse (`Cross-Origin-Resource-Policy: same-origin`,
  `frame-ancestors 'self'`), mais une application qui écrit sur un `GET` reste
  exposée à une écriture aveugle. WebKit, qui partitionne les Service Workers
  par site de premier niveau, ne route même pas cette requête jusqu'à nous.
- Une application qui **supprime son propre référent** (`Referrer-Policy:
  no-referrer`, `<meta name="referrer">`) perd, sur Firefox et WebKit, le seul
  signal qui atteste ses écritures : ses soumissions de formulaire tombent
  alors en 403 (message explicite dans la page d'erreur du proxy). Rails pose
  par défaut `strict-origin-when-cross-origin`, qui conserve le référent
  complet en same-origin.
- Un **XSS dans l'application** reste, lui, un client same-origin : cette règle
  ne le concerne pas (voir les deux points précédents de cette section).

## Hors périmètre (assumé)

- **XSS dans l'application émulée ⇒ exécution dans la coquille.** L'iframe
  applicative porte `sandbox="allow-scripts allow-same-origin"` : les deux
  ensemble laissent le contenu sortir de son bac-à-sable, et Chromium le dit
  dans la console à chaque chargement. `allow-same-origin` n'est pas une
  facilité — sans lui l'iframe reçoit une origine opaque, qui n'est cliente
  d'aucun Service Worker : il n'y aurait plus de proxy, donc plus de produit.
  Un XSS applicatif atteint donc le realm de la coquille, y exécute du code,
  et peut lire tout ce que l'origine expose (IndexedDB, localStorage). Ce que le
  canal privé lui refuse, et ce qu'il ne lui refuse pas, est dit dans « Le canal
  privé », plus haut. L'analyse et la seule issue réelle vivent dans
  [l'ADR 0008](docs/decisions/0008-separation-origine-de-l-application.md).
- **Confidentialité des artefacts** : une sandbox publiée est publique par
  nature. Une URL non listée n'est pas une protection.
- **Réseau sortant** : la VM n'a pas d'accès réseau externe — les appels
  d'API tiers n'aboutissent jamais (c'est une propriété, pas un défaut).
- **Déni de service local** : l'application peut consommer le CPU/RAM de
  l'onglet du visiteur ; c'est son navigateur qui arbitre.
- **Identifiants des services de la VM** : le cluster PostgreSQL d'une sandbox
  utilise le rôle `postgres` avec le mot de passe `postgres` et une
  authentification `trust` sur le loopback émulé. Ce n'en est pas un secret :
  le cluster n'écoute que `127.0.0.1` à l'intérieur de la VM, celle-ci n'a
  aucun réseau sortant, et chaque visiteur travaille sur sa propre copie
  jetable. Le corollaire est le même que pour tout le reste : **n'embarquez
  jamais de vraies données** dans une sandbox.

## Signaler une vulnérabilité

Pour un problème sensible, utilisez le signalement privé de GitHub
(« Report a vulnerability », onglet Security du dépôt) — jamais une issue
publique. Pour le reste, ouvrez une issue. Les défauts qui traversent une
frontière du tableau ci-dessus sont traités en priorité.
