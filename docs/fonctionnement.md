# Comment railsbox fonctionne

railsbox fait tourner une application Rails entière — le serveur, la base de
données, le cache — **dans le navigateur du visiteur**. Il n'y a aucun serveur
Rails quelque part : la page télécharge un petit ordinateur Linux simulé, déjà
allumé, avec l'application en marche dedans. Tout ce que le visiteur fait reste
dans son navigateur.

Cette page explique d'abord le principe, sans rien supposer. Le détail vient
ensuite, sous [Pour aller plus loin](#pour-aller-plus-loin). Pour la carte du
code, voir [architecture.md](architecture.md).

*Retour au [README](../README.md).*

---

## Ce qui se passe quand on ouvre une sandbox

1. **La page d'accueil se charge.** C'est une simple page statique servie par
   GitHub Pages, qu'on appelle la *coquille*. Elle vérifie que le navigateur
   convient et installe un *Service Worker*, un script qui pourra intercepter
   les requêtes de la page. La page peut se recharger une ou deux fois toute
   seule à ce moment : c'est normal.
2. **Elle télécharge l'ordinateur simulé.** Trois choses : un disque Linux
   commun à toutes les sandboxes (la *base*), un disque qui contient
   l'application, et un *instantané*, c'est-à-dire la photo de la mémoire d'une
   machine déjà démarrée. Un visiteur qui revient les retrouve dans le cache de
   son navigateur.
3. **L'ordinateur reprend là où la photo a été prise.** L'émulateur
   [v86](https://github.com/copy/v86) fait tourner ce PC dans l'onglet. Grâce à
   l'instantané, Linux, la base de données et le serveur Rails (Puma) sont déjà
   en marche : on évite un démarrage complet, bien plus long. Compter 20 à 25 s
   pour la démonstration de référence.
4. **L'application s'affiche.** La coquille l'ouvre dans un cadre, sous
   l'adresse `/app/`.
5. **Chaque clic fait un aller-retour dans l'onglet.** Le Service Worker
   intercepte la requête. Les fichiers compilés de l'application (feuilles de
   style, scripts, images sous `/app/assets/`) sont servis directement comme
   des fichiers ordinaires : c'est l'essentiel du trafic d'une page. Tout le
   reste — les pages elles-mêmes, et les documents actifs comme un fichier SVG
   ou HTML — est transmis à l'ordinateur simulé par un câble série virtuel, le
   *pont* ; Rails répond, et la réponse revient par le même chemin.

En résumé :

```
clic dans l'application
   → Service Worker (dans le navigateur)
   → pont série
   → Linux simulé : Rails + base de données
   → réponse, par le même chemin
```

Aucun serveur Rails n'intervient : le calcul est fait par la machine du
visiteur. Voir [Pourquoi ce modèle](#pourquoi-ce-modèle).

## Les mots à connaître

| Mot | Ce qu'il désigne |
| --- | --- |
| **Sandbox** | une application publiée avec railsbox, prête à être essayée par URL |
| **Coquille** | la page statique qui démarre l'ordinateur simulé et affiche l'application |
| **VM**, **v86** | l'ordinateur simulé (un PC 32 bits, « i386 ») et l'émulateur qui le fait tourner dans l'onglet |
| **Base**, **rootfs** | le disque Linux commun, avec Ruby et les outils système, partagé entre sandboxes |
| **Disque applicatif** | le second disque, propre à une application : son code, ses gems, ses données de départ |
| **Instantané** | la photo de la mémoire d'une VM déjà démarrée, pour ne pas redémarrer à froid |
| **Service Worker** | le script du navigateur qui intercepte les requêtes de la page et les aiguille |
| **Pont série** | le câble virtuel entre le navigateur et la VM ; les messages qui y passent sont les trames `@RIB1` |
| **Artefacts** | les fichiers publiés : disques, instantané, noyau |
| **Fichier-partie** | un morceau d'un disque, découpé pour être téléchargé à la demande |

## Pourquoi ce modèle

L'idée qui porte railsbox : une application
full-stack — serveur, base de données, cache — cesse d'être un *service qu'on
opère* pour devenir un *fichier qu'on distribue*. Une fois construite, la faire
tourner ne coûte plus rien à personne : **chaque visiteur apporte son propre
serveur** — son processeur, sa mémoire, son onglet. Le build tourne dans les
GitHub Actions du mainteneur, les artefacts vivent sur ses GitHub Pages, la
coquille est une page statique : gratuit, sans dépendance tierce payante.

Trois conséquences qui définissent le projet :

- **L'isolement par visiteur est une qualité, pas une limite.** Chaque personne
  reçoit sa copie, et personne ne peut polluer l'essai d'un autre. La machine
  simulée n'a aucun accès réseau : ce que le visiteur y saisit ne part vers
  aucun serveur, ce qui simplifie la conformité RGPD. Réserve : ce n'est pas
  une garantie absolue. L'application s'affiche dans le navigateur, et un de
  ses scripts peut encore joindre un tiers par une image ou une navigation ;
  les limites exactes sont dans [`SECURITY.md`](../SECURITY.md).
- **Un navigateur, une sandbox.** La granularité est le navigateur, pas
  l'onglet. Si le visiteur ouvre la même sandbox dans un second onglet, un seul
  démarre la machine : le second l'annonce et propose de reprendre la main.
- **La valeur défendable est la recette, pas le moteur.** v86 est open source,
  réutilisable par quiconque. Ce qui se capitalise, c'est la chaîne de
  construction — les pièges i386 déjà résolus, l'auto-détection, la bibliothèque
  d'images de base — le chemin qui va d'une URL GitHub à une sandbox qui boote.

railsbox est validé sur une vraie application de production —
jiyufit (Rails 7.2.3, Ruby 3.3.10, PostgreSQL 15,
Redis, Sidekiq, Devise, Stripe, 70 initializers) — qui rend ses pages, suit ses
liens et traite ses POST, et sur une application `rails new` de démonstration
(sqlite3 + importmap), construite, publiée et bootée automatiquement.

Les décisions d'architecture et leurs limites mesurées sont consignées dans
[`docs/decisions/`](decisions/).

## Les dépôts

| Dépôt | Rôle |
| --- | --- |
| **railsbox** (celui-ci) | la chaîne de construction, la coquille, les workflows |
| [**railsbox-assets**](https://github.com/pinfada/railsbox-assets) | hébergement statique des rootfs de base, versionnés et immuables |
| [**railsbox-demo**](https://github.com/pinfada/railsbox-demo) | l'application de démonstration et sa sandbox publiée |

Une **origine par démonstration** : chaque sandbox vit sur le domaine de son
propre dépôt, si bien que l'isolation entre démonstrations est celle du
navigateur et non une promesse de notre part (voir
[ADR 0004](decisions/0004-topologie-de-distribution.md)).

---

## Pour aller plus loin

Ce qui suit s'adresse à qui veut comprendre ou modifier la mécanique.

### Le schéma complet

```
┌─────────────────────────── NAVIGATEUR ────────────────────────────┐
│  IFRAME APPLICATIVE            PAGE HÔTE (thread principal)       │
│  fetch("/app/gymhouses")       ├─ main.js : orchestration, log    │
│        │                       ├─ vm/v86-vm.js : boot + pont      │
│        ▼                       └─ env-drawer.js : réparation      │
│  SERVICE WORKER (sw-proxy.js)          ▲                          │
│  ├─ intercepte /app/*                  │ MessageChannel           │
│  ├─ réinjecte COOP/COEP                │ (renouvelé s'il meurt)   │
│  └─ réécrit les Location absolues ─────┘                          │
├───────────────────────── VM LINUX i386 (v86) ─────────────────────┤
│  ttyS0 ◄── REQ / BOD+ACK / FIN ─── trames @RIB1 ──► RSB/DAT/END   │
│    │                                                              │
│    ▼                                                              │
│  serial-bridge.py  ──HTTP──►  Puma 127.0.0.1:3000                 │
│  (démon, survit au       (Rack::URLMap monte l'app sous /app)     │
│   plantage de l'app)          │                                   │
│                               ├─ PostgreSQL 15                    │
│                               └─ Redis                            │
└───────────────────────────────────────────────────────────────────┘
```

Le préfixe `/app` est conservé de bout en bout : le Service Worker n'intercepte
que lui, et l'application le génère nativement puisqu'elle est montée dessous par
`Rack::URLMap`.

### Les chemins écrits en dur à la racine

Une application référence toujours quelques fichiers **à la racine du domaine**,
sans préfixe : `/favicon.ico`, `/site.webmanifest`, `/robots.txt`, parfois un
`/404.html` ou un fichier de données. Ces chemins échappent au proxy — ils ne
commencent pas par `/app` — et faisaient donc des **404 silencieux**.

La liste des noms à rattraper était écrite en dur dans le Service Worker. Elle
ne pouvait pas connaître ceux d'une application tierce : tout ce qui n'y
figurait pas restait un trou invisible. La liste est maintenant calculée à la
construction : `tools/extract-assets.sh` relève **les ressources statiques autorisées à la
racine du `public/` de l'image**. Les documents actifs comme HTML, SVG et XML
passent par la VM sous `/app/`. Les fichiers racine retenus sont déposés dans
`disks/appstatic/` avec l'inventaire
`railsbox-index.json`. Le Service Worker lit cet inventaire une fois et
s'en sert d'allowlist ; il retombe sur sa liste historique quand l'inventaire
est absent (sandbox construite avant lui).

**Ce qui n'a pas été retenu : proxifier vers la VM les chemins racine
inconnus.** La racine du site est l'espace de la **coquille** — `index.html`,
`main.js`, `sw-proxy.js`, `disks/` — et, sur un Pages de projet, tout ce que le
dépôt publie par ailleurs. Un repli proxifié ferait revendiquer au proxy un
espace qui ne lui appartient pas, ferait voyager le cookie de session sur des
requêtes étrangères à l'application et multiplierait les allers-retours sur le
**pont série**, qui est lent — précisément sur des requêtes qui sont des 404. Il ne
marcherait même pas : ces fichiers sont demandés pendant le chargement de la
coquille, **avant** que la VM ait booté ; le repli répondrait 503 au lieu de
404. Un trou plus lent, pas un trou bouché.

Le worker contrôle la forme du nom et consulte l’inventaire. Il sert les
ressources autorisées depuis `disks/appstatic/`. Pour un document actif listé,
comme `/icon.svg`, il applique les contrôles de `/app/` et demande le fichier à
la VM. Les fichiers de la coquille, dont `main.js`, gardent la priorité.

### Le cache des artefacts

GitHub Pages plafonne ses réponses à `Cache-Control: max-age=600` et ne se
configure pas. Or nos artefacts sont **immuables par construction** : une base
publiée n'est jamais réécrite
([ADR 0004](decisions/0004-topologie-de-distribution.md)), et un
fichier-partie est une tranche figée d'un disque figé
([ADR 0003](decisions/0003-artefacts-en-fichiers-parties.md)). Sans rien
faire, un visiteur qui revient le lendemain retélécharge donc les ~32 Mo du
premier chargement — et jusqu'à ~48 Mo après avoir navigué — qu'il
avait déjà lus.

Le Service Worker interceptant déjà tout, il tient un **cache applicatif en Cache
Storage**, en stratégie « cache d'abord » :

| Point | Choix |
| --- | --- |
| Ce qui est mis en cache | les fichiers-parties des disques et de l'instantané, le noyau et l'initrd nommés dans la configuration v86, si une réponse directe les déclare publics ou les sert sans identifiants avec un `max-age` positif |
| Ce qui ne l'est pas | un instantané publié d'un seul tenant (sandbox d'avant le découpage), qui est de toute façon mis en cache par la page dans IndexedDB (sauf distribution privée, où rien n'est gardé après la session) ; un disque lu par requêtes `Range`, dont les réponses 206 sont refusées par Cache Storage ; toute requête portant un en-tête `Range` |
| Nom du cache | dérivé de la configuration entière, `builtAt` compris. Un changement de configuration bascule sur un cache neuf et supprime l'ancien. La règle est née d'URL de disque applicatif **stables d'une construction à l'autre** ; depuis l'[ADR 0007](decisions/0007-versionnement-des-artefacts-par-empreinte.md) elles portent l'empreinte du contenu, mais elle protège encore les sandboxes publiées avant. |
| En-têtes | **aucun n'est ajouté.** Les requêtes vers Pages doivent rester « simples » au sens CORS, sous peine d'un préflight que l'hébergeur ne sait pas honorer ([ADR 0001](decisions/0001-distribution-artefacts.md)). La requête est réémise telle quelle, la réponse rendue telle quelle. |
| Quota | `StorageManager.estimate` avant écriture, marge de 10 % ; un échec d'écriture est journalisé une fois et sans effet — **la requête aboutit toujours**, avec ou sans cache. |

La décision (quelles URL, quel nom de cache, quelle invalidation) est isolée dans
`public/shared/artifact-cache.js`, testée sans navigateur. Le fait qu'un
rechargement ne redemande rien au réseau, lui, est vérifié dans un vrai Chromium
(`tests/e2e/artifact-cache.e2e.spec.mjs`) : le fichier est supprimé du serveur
entre les deux lectures, et la seconde réussit quand même.

Ce que ce cache ne change pas : il vit dans l'origine de la démonstration, donc
**deux démonstrations ne le partagent toujours pas** — c'est le coût assumé de la
topologie « une origine par démonstration ». Il économise les visites répétées
d'un même visiteur sur une même sandbox, pas la première.
