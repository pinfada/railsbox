# Performances

Ce que la construction coûte, ce que le visiteur télécharge, et comment la sandbox se comporte sous processeur bridé.

*Retour au [README](../README.md).*

---

## Ce que fait le workflow, en ~9 minutes

Il réassemble le rootfs mutualisé depuis le dépôt d'artefacts railsbox,
construit le disque de votre application depuis l'image de base, exécute vos
seeds, capture un instantané mémoire post-démarrage, découpe le tout en
morceaux compressés et publie la coquille avec. **Votre dépôt héberge environ
130 Mo** pour l'application de démonstration — comptez ~150–350 Mo selon la
vôtre ; le rootfs de 1,45 Go reste chez railsbox.

Tailwind, dart-sass et les chaînes npm n'ont rien à déclarer : la détection les
repère et bascule seule la précompilation sur un étage amd64. Le résumé de la
construction affiche l'étage retenu, la version de Ruby et la base détectée.

## Ce que verront vos visiteurs

| Ce que fait le visiteur | Mesuré |
| --- | --- |
| Application affichée | **~20–25 s** (instantané restauré) |
| Téléchargé pour cela | Avant optimisation : ~32 Mo depuis le dépôt d'artefacts + l'instantané, en morceaux de 4 Mio gzippés (76 Mo pour la démonstration) |
| Navigation, formulaires, POST | normaux, servis par la VM |

Lors de la restauration d’un instantané local ou publié, Railsbox évite désormais de télécharger le noyau Linux et l’initrd (31 033 864 octets au total sur la base 3.3-r2). Le démarrage à froid conserve les deux téléchargements. L’aperçu facultatif ajoute au maximum 200 Kio.

Le visiteur voit trois étapes (préparation, chargement, ouverture), le temps écoulé et un aperçu facultatif signalé comme non interactif. Le panneau disparaît au chargement de la première page. Après 30 secondes, il invite à ouvrir les détails techniques pour consulter les cinq étapes internes, les états des services et le journal. Ce volet est replié par défaut et mémorise le choix du visiteur pour chaque démo.

Le rootfs mutualisé de 1,45 Go n'est jamais téléchargé en entier : v86 en lit
les morceaux qu'il touche, une trentaine sur 363. Et il ne les lit qu'une fois :
le Service Worker les garde en Cache Storage, si bien qu'un visiteur qui revient
ne retélécharge rien (voir « [Le cache des artefacts](fonctionnement.md#le-cache-des-artefacts) »).

**Navigateurs** — mesuré par la recette `npm run test:live` (voir
« [Vérifier une sandbox publiée](developpement.md) ») sur la
démonstration publiée et sur une réplique locale de la publication :

| Moteur | Coquille | Service Worker | Isolation COI | Boot VM | Application servie | Cache d'artefacts |
| --- | --- | --- | --- | --- | --- | --- |
| Chromium 151 | ok | ok | ok | 18–24 s | ok | ok |
| Firefox 153 | ok | ok | ok | 21 s | ok | ok |
| WebKit 26.5 | ok | ok | ok | 20 s | ok | ok |

Seule différence mesurée : la première requête traversant le pont série coûte
environ 6 s sous Firefox, contre 1 s ailleurs.

**Mobile** : la coquille est adaptée aux téléphones — mise en page vérifiée à
320, 390 et 393 px (`tests/e2e/coquille-mobile.e2e.spec.mjs`). Le processeur,
lui, est maintenant mesuré pour de bon. L'émulation mobile de Playwright ne
change que la fenêtre et l'agent utilisateur ; `npm run test:bridage`
(`tests/bridage/`) ralentit **réellement** le fil d'exécution du navigateur par
Chrome DevTools Protocol et rejoue le démarrage de la sandbox publiée à chaque
taux. Deux boots par taux, contexte neuf à chaque fois :

| Bridage processeur | Application annoncée | Application **visible** | 1re page du scaffold | Page suivante |
| --- | --- | --- | --- | --- |
| 1× — poste de bureau | 23,7 / 24,4 s | 24,7 / 25,5 s | 1,3 s | 0,3 s |
| 4× — téléphone milieu de gamme | 26,8 / 26,8 s | 30,4 / 31,2 s | 7,2 / 7,7 s | 1,6 / 2,2 s |
| 6× — entrée de gamme | 31,7 / 31,8 s | 39,0 / 39,4 s | 13,5 / 13,9 s | 3,1 / 4,4 s |
| 8× — vieil appareil | 37,1 / 39,6 s | 49,7 / 54,0 s | 24,2 / 25,8 s | 5,3 / 8,0 s |

**Le démarrage ne casse pas, il s'allonge** : jamais d'échec, toujours deux
sondes internes, et la sonde la plus lente (1,3 s) reste huit fois sous le délai
que la coquille lui accorde. Sa croissance (+60 % de 1× à 8×) ne vient d'ailleurs
presque pas de l'émulation — l'instantané a déjà fait ce travail, et la phase
« VM prête → application prête » ne bouge que de 14,9 à 17,1 s — mais du chemin
de chargement, décompression et mise en cache de l'instantané comprises, qui
s'exécute lui aussi sur le fil bridé.

**Ce qui se dégrade vraiment, c'est l'usage.** Chaque page servie traverse Rails
puis le pont série, tous deux sur le processeur de l'onglet : la première page du
scaffold passe de 1,3 s à 25 s, et les suivantes de 0,3 s à 5–8 s — soit un peu
plus que proportionnel au bridage. Le seuil pratique est donc **entre 6× et 8×** :
à 4× la sandbox reste confortable, à 6× elle est lente mais utilisable, à 8× il
faut compter une minute avant de voir l'application et une poignée de secondes
par clic — de quoi montrer une application, pas y travailler. C'est aussi
pourquoi la coquille affiche désormais l'étape de démarrage en cours et le temps
écoulé, jusqu'à la première page **rendue** : la dernière attente (1 s à 1×, mais
12 à 15 s à 8×) se déroulait sous une rangée de badges déjà tous verts, sans rien
qui distingue « ça arrive » de « c'est bloqué ».

**Limites du bridage** — Les essais sur HONOR 400 sont détaillés plus bas. Le bridage CDP
ralentit le fil d'exécution ; il ne reproduit ni un cache processeur plus petit,
ni la mémoire d'un onglet mobile — bien plus vite arbitrée par le système — ni la
limitation thermique après quelques minutes d'émulation continue. Comptez le
mobile comme mesuré et praticable, pas comme garanti. Les recettes jouent
Chromium par défaut ; `RAILSBOX_MOTEURS=tous` (ou une liste : `firefox,webkit`)
élargit `npm run test:live` et `npm run test:e2e` aux trois moteurs — le bridage,
lui, reste Chromium seul, faute d'équivalent CDP ailleurs. Les webviews qui
bloquent les Service Workers ne peuvent pas fonctionner, par construction — la
coquille l'explique alors au visiteur au lieu d'échouer en silence.

**Processeur du visiteur** : l'émulation utilise le CPU de l'onglet — c'est le
« serveur » que chaque visiteur apporte. Un onglet masqué plus de 15 s met la
VM en veille et rend le processeur ; le retour la reprend, horloge recalée.
**Une seule sandbox tourne à la fois par navigateur** : un verrou exclusif
(Web Locks) désigne l'onglet actif, et un second onglet ouvert sur la même
sandbox ne démarre aucune VM — il affiche « déjà ouverte dans un autre
onglet » et un bouton pour reprendre la main ici, auquel cas l'autre onglet
libère la sienne.

**Ce que l'hébergeur doit fournir** — et GitHub Pages le fournit : CORS `*`,
requêtes `Range`, et rien d'autre. Les en-têtes d'isolation `COOP`/`COEP`, qu'un
hébergement statique ne pose pas, sont réinjectés par le Service Worker.

---

## Mesurer un téléphone Android physique

### Résultats sur HONOR 400

Deux visites consécutives de la [démo publiée](https://pinfada.github.io/railsbox-demo/) le 27 décembre 2026 sur un HONOR 400 physique (DNY-NX9) sous Android 16 avec Chrome 159.0.8154.107. Le navigateur a conservé son cache. L’état initial du cache et les conditions réseau sont inconnus.

| Visite | Délai avant affichage | Trois requêtes GET successives sur `app/posts` |
| --- | ---: | --- |
| 1 | 35,774 s | 6 567 / 970 / 1 074 ms |
| 2 | 22,176 s | 1 469 / 1 097 / 1 534 ms |

Le chronomètre part avant la navigation et inclut les rechargements de la coquille. L’outil vérifie toutes les 150 ms que le cadre de l’application a fini de charger et contient du texte visible. Les deux visites et les six requêtes ont abouti. Ces mesures sur un seul téléphone ne permettent pas d’isoler l’effet du cache.

### Reproduire la mesure

Ouvrez Chrome sur le téléphone déverrouillé, autorisez le débogage USB sur votre ordinateur et vérifiez que `adb devices` indique `device`. Fermez tout onglet déjà ouvert sur la démo. Après `npm ci`, lancez `npm run test:mobile` depuis le dépôt Railsbox. Si plusieurs appareils sont connectés, définissez `ANDROID_SERIAL`.

Gardez Chrome au premier plan. Deux visites de la démo mesurent chacune le délai avant affichage puis trois lectures de `app/posts`. Le rapport `test-results/mobile-*.json` conserve le modèle et les versions d’Android et de Chrome. Le cache existant est préservé, la première visite peut donc déjà en bénéficier. Notez le réseau et l’état du cache avec chaque résultat. Aucun bridage du processeur n’est appliqué.
