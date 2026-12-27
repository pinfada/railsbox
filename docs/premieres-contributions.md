# Trois premières contributions à Railsbox

[English](#english) · [Guide de contribution](../CONTRIBUTING.md)

Cherchez un [signalement existant](https://github.com/pinfada/railsbox/issues) avant de commencer. Une mesure ou un retour d’expérience suffit. Retirez les secrets, les informations personnelles et les noms de dépôts privés de vos exemples.

## 1. Mesurer le premier démarrage sur téléphone

**Sans installation.** Ouvrez la [démo](https://pinfada.github.io/railsbox-demo/) dans une nouvelle session privée. Chronométrez jusqu’au moment où le formulaire de création s’ouvre. Revenez à l’accueil puis rechargez dans le même onglet et refaites la mesure. Fermez toutes les fenêtres privées avant chaque nouvelle paire.

**Résultat utile** — Dans [Discussions](https://github.com/pinfada/railsbox/discussions/categories/show-and-tell), indiquez appareil, version du navigateur, réseau, trois paires de durées et les erreurs éventuelles. Distinguez une attente trop longue d’une erreur de chargement.

## 2. Repérer le premier obstacle à l’installation

**Sans publication.** Suivez le [guide](../README.md#démarrer-en-5-minutes) sur un dépôt de test. Laissez les deux cases décochées et consultez le résumé du diagnostic.

**Résultat utile** — Si une instruction vous bloque, indiquez la ligne, le résultat attendu et ce que vous voyez. Proposez une correction ciblée dans une PR ou posez votre question dans [Q&A](https://github.com/pinfada/railsbox/discussions/categories/q-a). N’accordez aucun accès à un dépôt privé.

## 3. Améliorer un diagnostic Ruby

**Node.js 22.13+ et Git.** Partez d’un cas réel où la base conseillée est incorrecte. Réduisez-le à un exemple minimal dans `tests/ruby-requirement.test.mjs`. Reproduisez le défaut avec `node --test tests/ruby-requirement.test.mjs`.

**Résultat utile** — Un cas qui échoue avant la correction et passe après, avec la contrainte du Gemfile, la version Ruby du moteur et le tag attendu. Vérifiez aussi `npm test`. Si une nouvelle base est nécessaire, ouvrez d’abord une [discussion](https://github.com/pinfada/railsbox/discussions/categories/ideas).

## English

[Contribution guide](../CONTRIBUTING.en.md) · [Search existing reports](https://github.com/pinfada/railsbox/issues)

Remove credentials, personal information and private repository names. A useful report is welcome even without a code change.

1. **Measure a mobile launch.** Open the [demo](https://pinfada.github.io/railsbox-demo/) in a new private session. Time how long it takes to open the form via **Créer un billet**. Return to the list, reload the same tab and repeat. Close all private windows between pairs. Share three pairs, device, browser version, network and errors in [Discussions](https://github.com/pinfada/railsbox/discussions/categories/show-and-tell).
2. **Try the [quick start](../README.en.md#get-started-in-5-minutes).** Use a test repository and leave both boxes unchecked. Identify the first unclear instruction. Submit a focused documentation PR or [ask a question](https://github.com/pinfada/railsbox/discussions/categories/q-a) with the expected and actual results. No publishing is needed.
3. **Reproduce a Ruby mismatch.** Add a minimal real-world example to `tests/ruby-requirement.test.mjs`. Show the Gemfile constraint, runtime Ruby and expected base tag. Run `node --test tests/ruby-requirement.test.mjs` before and after the fix, then `npm test`. [Discuss new bases](https://github.com/pinfada/railsbox/discussions/categories/ideas) before implementing them.
