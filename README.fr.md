# Connecteur MCP pour lire et trier ta boîte Vidéotron avec Claude

Ce projet est un **serveur MCP distant** que tu héberges sur Vercel. Une fois ajouté dans Claude comme connecteur personnalisé, Claude peut chercher et lire tes courriels Vidéotron (par IMAP), par exemple pour repérer ceux qui parlent d'infonuagique (« cloud »), et t'aider à faire du ménage en les déplaçant ou en les mettant à la corbeille.

- **4 outils de lecture :** lister les dossiers, lister les courriels récents, chercher, lire un courriel. Lire un courriel ne le marque pas comme lu.
- **2 outils de ménage :** déplacer des courriels vers un autre dossier, ou les mettre à la corbeille. Au plus 50 courriels par appel, et Claude doit te montrer lesquels et attendre ton accord avant chaque appel.
- **Aucune suppression définitive :** la corbeille reste récupérable, c'est toi qui la vides dans le webmail. Aucun outil pour envoyer un courriel ou changer son état lu/non lu.
- **Protégé par OAuth :** sans ton mot de passe de propriétaire, personne ne peut s'y connecter, même avec l'adresse du serveur.
- **Aucune base de données :** tout tient dans des variables d'environnement.

---

## 1. Comment le MCP fonctionne ici

Le **Model Context Protocol (MCP)** est une façon standard de donner des outils à un modèle d'IA. Il y a trois rôles :

| Rôle | Ici, c'est… | Ce qu'il fait |
|---|---|---|
| **Hôte / client MCP** | Claude (claude.ai, l'app mobile, Claude Code) | Découvre les outils, décide quand les appeler, t'affiche le résultat. |
| **Serveur MCP** | Ce projet, déployé sur Vercel | Expose des **outils** (*tools*) : un nom, une description, un schéma d'entrée, une fonction. |
| **Source de données** | Le serveur IMAP de Vidéotron | Ta boîte courriel, que le serveur MCP lit pour toi. |

```
 Toi ──► Claude ──(HTTPS + jeton OAuth)──► /api/mcp sur Vercel ──(IMAP sur TLS)──► imap.videotron.ca
                 ◄──── résultat JSON ─────                     ◄──── courriels ─────
```

**Les outils.** Chaque outil est déclaré dans `lib/tools.ts` avec `server.registerTool(...)`. Claude lit la *description* pour savoir quand l'utiliser, et le *schéma* (fait avec `zod`) pour savoir quels paramètres envoyer. Le serveur valide les paramètres avant d'exécuter quoi que ce soit.

| Outil | Paramètres | Retourne |
|---|---|---|
| `list_folders` | aucun | Dossiers, nombre de messages et de non lus |
| `list_recent_messages` | `folder`, `limit` (1–50) | Les plus récents : uid, date, expéditeur, sujet, lu/non lu |
| `search_messages` | `folder`, `from`, `to`, `subject`, `text`, `since`, `before`, `unread_only`, `limit` | Les correspondances, les plus récentes d'abord, sans le corps |
| `read_message` | `folder`, `uid`, `max_chars` | En-têtes + corps en texte (les liens http/https gardent leur adresse : « texte (URL) »); en-tête `List-Unsubscribe` dans `listUnsubscribe` s'il existe; pièces jointes listées, pas téléchargées |
| `move_messages` | `folder`, `uids` (1–50), `destination` | Les uid déplacés et ceux introuvables. Le dossier de destination doit exister. |
| `trash_messages` | `folder`, `uids` (1–50) | Pareil, vers la corbeille (le dossier marqué `\Trash`, sinon `Trash` ou `Corbeille`) |

Les deux derniers outils sont marqués **destructeurs** (`destructiveHint`) : Claude sait qu'ils changent ta boîte et te demande ton accord. Sur claude.ai, tu peux aussi les régler sur *Needs approval* dans les paramètres du connecteur.

**Le transport.** Claude parle au serveur en **Streamable HTTP** : chaque message JSON-RPC (« liste tes outils », « appelle `search_messages` avec tels paramètres ») est un `POST` vers `/api/mcp`. La librairie `mcp-handler` de Vercel s'occupe du protocole; le projet n'a qu'à déclarer ses outils (`app/api/mcp/route.ts`).

**L'authentification (OAuth).** Claude se connecte depuis les serveurs d'Anthropic, donc ton serveur doit être sur Internet. Pour que ça ne veuille pas dire « ouvert à tous », il exige un jeton OAuth :

1. Claude appelle `/api/mcp` sans jeton → réponse **401** qui pointe vers `/.well-known/oauth-protected-resource`.
2. Claude y apprend où est le serveur d'autorisation (ici, le même projet) et lit `/.well-known/oauth-authorization-server`.
3. Claude s'inscrit tout seul sur `/oauth/register` (*Dynamic Client Registration*).
4. Ton navigateur ouvre `/oauth/authorize` : une page te demande ton **mot de passe de propriétaire** (`OWNER_PASSWORD`).
5. Claude échange le code reçu contre un jeton d'accès (avec PKCE) sur `/oauth/token`, puis appelle `/api/mcp` avec `Authorization: Bearer …`.

Le code de ce mini serveur OAuth est dans `lib/oauth.ts` et `app/oauth/*`. Il est commenté pour que tu puisses suivre chaque étape.

---

## 2. Structure du projet

```
app/api/mcp/route.ts                         Le point d'entrée MCP (outils + vérification du jeton)
app/.well-known/oauth-protected-resource/    Métadonnées : « qui émet les jetons pour /api/mcp »
app/.well-known/oauth-authorization-server/  Métadonnées du serveur d'autorisation
app/oauth/register|authorize|token/          Le mini serveur OAuth (un seul utilisateur : toi)
lib/config.ts                                Lecture des variables d'environnement
lib/imap.ts                                  Accès IMAP : lecture, déplacement, corbeille (imapflow)
lib/tools.ts                                 Les 6 outils MCP
lib/oauth.ts                                 Jetons signés, règles des adresses de retour
tests/                                       Tests automatisés (fausse boîte GreenMail)
```

---

## 3. Paramètres IMAP de Vidéotron

| Réglage | Valeur |
|---|---|
| Serveur | `imap.videotron.ca` |
| Port | `993` |
| Sécurité | SSL/TLS (dès la connexion) |
| Utilisateur | ton adresse courriel complète (à vérifier, voir plus bas) |

Sources : je n'ai pas trouvé de page officielle de Vidéotron qui les publie; ces valeurs viennent de guides tiers ([univik.com](https://univik.com/email-settings/videotron.html), [getmailbird.com](https://www.getmailbird.com/setup/fr/access-relais-videotron-ca-via-imap-smtp)) et d'un [fil d'aide Mozilla](https://support.mozilla.org/en-US/questions/1199284) qui confirme les ports 993 (sécurisé) et 143.

**La source la plus sûre, c'est ton téléphone :** ton app Android « Courriel » lit déjà ta boîte par IMAP. Dans les réglages du compte, section du serveur entrant, tu verras le serveur, le port, le type de sécurité et le nom d'utilisateur exacts. Reprends ces valeurs.

---

## 4. Lancer en local

Prérequis : Node.js 22 ou plus.

```bash
npm install
cp .env.example .env.local     # puis édite .env.local
npm run dev                    # http://localhost:3000
```

Pour un premier essai sans toucher à ta vraie boîte, utilise la fausse boîte de test (voir section 5) avec ces valeurs dans `.env.local` :

```
IMAP_HOST=127.0.0.1
IMAP_PORT=3143
IMAP_SECURE=false
IMAP_USER=eric
IMAP_PASSWORD=testpass
```

(`IMAP_SECURE=false` est refusé pour tout autre serveur que `localhost`, pour que ton mot de passe ne voyage jamais en clair.)

**Essayer les outils avec MCP Inspector** (l'outil officiel pour tester un serveur MCP) :

```bash
npx @modelcontextprotocol/inspector@latest --server-url http://localhost:3000/api/mcp --transport http
```

L'Inspector fait le parcours OAuth : la page d'autorisation s'ouvre, tu tapes ton `OWNER_PASSWORD`, puis tu peux appeler chaque outil à la main. C'est la meilleure façon de comprendre ce que Claude voit.

**Avec Claude Code** (sur ton ordi), tu peux aussi brancher le serveur local :

```bash
claude mcp add --transport http courriel http://localhost:3000/api/mcp
```

Claude sur le web et sur ton téléphone, lui, ne peut pas joindre `localhost` : pour lui, il faut déployer (section 6).

---

## 5. Tests automatisés

Les tests n'utilisent **aucun vrai compte** : ils démarrent **GreenMail**, un faux serveur IMAP, y déposent six courriels d'exemple (texte, HTML seul, accents en ISO-8859-1, pièce jointe, long courriel, dossier « Infonuagique »), puis vérifient chaque outil.

```bash
npm run greenmail   # dans un premier terminal (télécharge GreenMail, demande Java 17+)
npm test            # dans un second : build Next.js + tous les tests
```

Sans Java, avec Docker :

```bash
docker run --rm -p 3143:3143 -p 3025:3025 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.imap -Dgreenmail.setup.test.smtp -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=eric:testpass@test.local' \
  greenmail/standalone:2.1.19
```

Ce qui est vérifié (64 tests) :

- **IMAP** (`tests/imap.test.ts`) : dossiers et compteurs, tri du plus récent au plus ancien, recherche par texte, expéditeur, sujet, dates et dossier, conversion HTML → texte (sans `<script>` ni `<style>`, adresses des liens conservées), en-tête `List-Unsubscribe`, décodage des accents, pièces jointes listées, coupure des longs corps, **courriel toujours non lu après lecture**, refus du mode non chiffré vers un vrai serveur.
- **Ménage** (`tests/cleanup.test.ts`) : déplacement des seuls courriels demandés, état lu/non lu conservé, uid introuvables signalés, dossier de destination inexistant ou identique refusé, limite de 50, mise à la corbeille sans suppression définitive, refus d'agir sur la corbeille elle-même, et aucun autre courriel effacé même s'il porte déjà le drapeau `\Deleted`.
- **Texte** (`tests/text.test.ts`) : liens http/https gardés avec leur adresse, entités décodées une seule fois, liens vides, `#` et `mailto:` laissés en texte, URL non répétée, lecture d'un en-tête replié.
- **OAuth** (`tests/oauth-unit.test.ts`) : adresses de retour permises ou refusées, jetons falsifiés, révocation par `TOKEN_VERSION`.
- **De bout en bout** (`tests/e2e.test.ts`) : le vrai serveur Next.js démarre; le client MCP officiel fait tout le parcours OAuth (mauvais mot de passe refusé, mauvais PKCE refusé, bon mot de passe accepté), vérifie que la page d'autorisation permet le retour vers le client (règle `form-action`), liste les 6 outils (4 en lecture seule, 2 marqués destructeurs) et appelle chacun; un appel sans jeton ou avec un faux jeton reçoit 401; le renouvellement du jeton fonctionne.

---

## 6. Déployer sur Vercel

1. **Mets le code dans un dépôt GitHub privé** (le `.gitignore` exclut déjà `.env.local`).
2. Sur Vercel, **importe le dépôt** comme nouveau projet (framework : Next.js, détecté tout seul). Node.js 22 ou plus.
3. Dans les **Environment Variables** du projet, ajoute :

   | Variable | Valeur |
   |---|---|
   | `IMAP_HOST` | `imap.videotron.ca` |
   | `IMAP_PORT` | `993` |
   | `IMAP_SECURE` | `true` |
   | `IMAP_USER` | ton nom d'utilisateur Vidéotron |
   | `IMAP_PASSWORD` | ton mot de passe Vidéotron (coche *Sensitive*) |
   | `AUTH_SECRET` | une longue chaîne aléatoire, par ex. le résultat de `openssl rand -base64 48` (*Sensitive*) |
   | `OWNER_PASSWORD` | le mot de passe que **tu** taperas pour autoriser Claude : long et unique, 12 caractères minimum (*Sensitive*) |
   | `PUBLIC_BASE_URL` | l'adresse de production, par ex. `https://mon-courriel-mcp.vercel.app` (sans `/` final) |
   | `TOKEN_VERSION` | `1` |

4. **Déploie**, puis vérifie dans ton navigateur :
   - `https://…vercel.app/.well-known/oauth-protected-resource` doit afficher un JSON dont `resource` vaut `https://…vercel.app/api/mcp`;
   - `https://…vercel.app/api/mcp` doit répondre une erreur 401 (c'est normal : pas de jeton).

Si tu changes une variable, redéploie pour qu'elle soit prise en compte.

> Utilise l'adresse de **production** du projet. Les adresses de *preview* sont souvent protégées par la *Deployment Protection* de Vercel, que Claude ne peut pas franchir.

---

## 7. Ajouter le connecteur dans Claude

La page de Claude qui décrit cette étape : [Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted#add-a-connector-by-url). Fais-le sur **claude.ai dans un navigateur** (l'app de bureau ne documente pas ce chemin). Pour un compte personnel :

1. Ouvre https://claude.ai/customize/connectors, clique sur **Add**, puis **Add custom connector**.
2. Donne-lui un nom (par ex. « Courriel Vidéotron »), colle l'URL **exacte** `https://…vercel.app/api/mcp`, puis **Continue**.
3. Pour la connexion, garde **OAuth** ou **Sign in now** (souvent marqué **Detected**; sinon, cherche dans le menu à trois points sous **Other options**). À **OAuth client**, choisis **Automatic registration (DCR)** (ou *Register automatically*), **pas** l'option recommandée par défaut *Claude's OAuth client (CIMD)* : ce serveur ne la gère pas. Laisse les champs *client ID / secret* vides. Clique sur **Add**, puis **Connect**.
   Ce réglage ne se change plus après l'ajout : en cas d'erreur, retire le connecteur (menu à trois points › **Remove**) et ajoute-le de nouveau.
4. Une page « Allow access to your mailbox? » s'ouvre (la page d'autorisation est en anglais). Vérifie que l'adresse de retour affichée (*The access code will be sent to*) est `claude.ai`, tape ton `OWNER_PASSWORD` dans *Owner password* (pas ton mot de passe Vidéotron ni `AUTH_SECRET`), puis **Allow**. Tu reviens sur claude.ai, connecteur branché.
5. Dans une conversation, active le connecteur avec le bouton **+**, puis demande par exemple :
   - « Liste mes dossiers de courriel. »
   - « Cherche les courriels qui parlent de cloud depuis le 1er décembre, dans la boîte de réception et dans les pourriels. »
   - « Lis le dernier courriel d'AWS et résume-le. »

---

## 8. Sécurité : ce qui est protégé, et ce qui ne l'est pas

**Ton mot de passe Vidéotron** reste dans les variables d'environnement de Vercel. Il n'est jamais dans le code, jamais dans les journaux (le journal IMAP est désactivé), jamais renvoyé à Claude. Protège ton compte Vercel avec la double authentification : quiconque y entre peut lire ces variables.

**Lecture protégée, ménage encadré.** Les 4 outils de lecture ouvrent chaque dossier en mode `EXAMINE` (lecture seule côté IMAP) : même un bogue dans ces outils ne pourrait pas modifier ta boîte. Seuls `move_messages` et `trash_messages` ouvrent un dossier en écriture, et ils ne font qu'une chose : déplacer des courriels. Ils ne peuvent ni vider la corbeille, ni supprimer définitivement, ni envoyer, ni changer l'état lu/non lu. Si le serveur IMAP ne gère ni `MOVE` ni `UIDPLUS`, ils refusent d'agir, parce que la méthode de secours pourrait effacer définitivement d'autres courriels déjà marqués pour suppression.

**Ce que l'OAuth protège :**
- Personne ne peut obtenir de jeton sans ton `OWNER_PASSWORD`. Connaître l'URL ne suffit pas.
- Les jetons sont signés avec `AUTH_SECRET`; un jeton inventé ou modifié est refusé.
- Les codes d'autorisation ne vont qu'à `claude.ai` ou à une adresse locale (`localhost`, pour Claude Code et l'Inspector). Un site tiers ne peut pas se les faire envoyer.
- Pour tout révoquer d'un coup, change `TOKEN_VERSION` (par ex. `2`) et redéploie : tous les jetons existants deviennent invalides et Claude te redemandera ton mot de passe.

**Ce qu'il ne protège pas, à dire franchement :**
- **Le serveur ne sait pas quel compte Claude l'appelle.** La protection, c'est ton mot de passe de propriétaire : quelqu'un qui le connaîtrait pourrait brancher sa propre session Claude. Garde-le long et unique.
- **Les tentatives de mot de passe** sont seulement ralenties (1,5 s par essai raté). Pour plus de sûreté, ajoute dans Vercel une règle de limite de débit (*WAF rate limiting*) sur `/oauth/authorize`.
- **Sans base de données**, un jeton de renouvellement ne peut pas être révoqué individuellement (seulement tous ensemble avec `TOKEN_VERSION`), et un code d'autorisation reste valable 2 minutes plutôt qu'une seule fois. PKCE empêche quelqu'un d'autre que le client d'origine de l'utiliser.
- **Si `AUTH_SECRET` fuit**, quelqu'un pourrait fabriquer des jetons. Change-le alors (ça révoque aussi tout).
- **Le contenu des courriels vient d'inconnus.** Un courriel peut contenir des phrases écrites pour manipuler une IA. Le serveur le signale à Claude à chaque résultat, et il ne peut rien envoyer ni supprimer définitivement. Mais un courriel piégé pourrait pousser Claude à te proposer de déplacer ou de jeter d'autres courriels : **lis la liste avant de dire oui**, et refuse un ménage que tu n'as pas demandé. Si tu te trompes, tout se récupère dans la corbeille ou dans le dossier de destination.
- **Ton `OWNER_PASSWORD` protège maintenant un accès en écriture** (déplacer, mettre à la corbeille), pas seulement en lecture. Garde-le d'autant plus long et unique.

---

## 9. Et les coûts sur Vercel?

Rendre l'URL publique ne veut pas dire que tout le monde peut s'en servir : sans jeton, chaque requête reçoit un refus 401 en quelques millisecondes, sans jamais contacter Vidéotron.

Les données ne passent par Vercel **que quand Claude appelle un outil pour toi** : quelques requêtes IMAP courtes et un peu de texte (les corps sont coupés à 20 000 caractères et les pièces jointes ne sont jamais téléchargées). Pour une seule personne, ça reste très loin des quotas du plan gratuit *Hobby*, qui convient à un usage personnel non commercial. Vercel facture les fonctions surtout au temps de calcul actif, et l'attente du réseau IMAP compte peu avec *Fluid compute* ([FAQ de Vercel sur la facturation d'un serveur MCP](https://vercel.com/docs/mcp/build#how-does-vercel-bill-an-mcp-server)).

Deux options à laisser fermées si tu veux rester à 0 $ : le *tracing* / *MCP Observability* (facturé à l'usage) et tout plan payant.

---

## 10. Dépannage

| Symptôme | Piste |
|---|---|
| Claude dit « Couldn't reach the MCP server » | Vérifie que `/.well-known/oauth-protected-resource` répond, que `PUBLIC_BASE_URL` est l'adresse de production et que l'URL dans Claude finit par `/api/mcp`. |
| Pas de bouton **Add** dans les connecteurs | Plan gratuit : un seul connecteur personnalisé permis, retire l'autre. Compte Team ou Enterprise : seul un propriétaire peut l'ajouter (*Organization settings › Connectors*). |
| « Incorrect password » avec le bon mot de passe | Un gestionnaire de mots de passe a rempli le champ avec un autre mot de passe, ou la valeur dans Vercel contient un espace ou un retour à la ligne : retape-la à la main dans Vercel, puis redéploie. |
| La page d'autorisation dit « Unknown application » | `AUTH_SECRET` ou `TOKEN_VERSION` a changé depuis l'ajout : retire le connecteur dans Claude et ajoute-le de nouveau. |
| Un outil répond « authentication failed » | Nom d'utilisateur ou mot de passe IMAP incorrect dans Vercel. Compare avec les réglages de ton téléphone. |
| Un outil répond « Cannot open folder » | Le nom du dossier n'existe pas : demande d'abord `list_folders` (les pourriels ont souvent un nom comme `Junk` ou `Spam`). |
| Vercel répond avec une page de connexion Vercel | C'est la *Deployment Protection* : utilise l'adresse de production. |

---

## 11. Pour aller plus loin

En français :
- [SFEIR Institute : utiliser MCP avec Claude Code](https://institute.sfeir.com/fr/claude-code/claude-code-mcp-model-context-protocol/tutorial/) : installer et configurer des serveurs MCP, les transports, la sécurité des jetons.
- [Claude Codex : créer son propre serveur MCP en TypeScript](https://claude-codex.fr/fr/mcp/create-mcp-typescript/) : outils, ressources et *prompts*, pas à pas (utilise l'ancienne version 1 du SDK).

En anglais, les références officielles :
- [Spécification MCP](https://modelcontextprotocol.io) et sa section sur l'[autorisation](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).
- [Authentification des connecteurs Claude](https://claude.com/docs/connectors/building/authentication) : exactement ce que Claude attend d'un serveur OAuth.
- [Construire un serveur MCP avec Next.js sur Vercel](https://vercel.com/docs/mcp/build/nextjs).

**Idées d'exercices pour ta semaine de lecture :** ajouter un outil `search_all_folders` qui boucle sur les dossiers; ajouter un outil `mark_as_read` (avec les mêmes garde-fous que `move_messages`); ajouter une *ressource* MCP (par ex. la liste des dossiers) ou un *prompt* MCP « trie mes courriels infonuagiques »; transformer la recherche des courriels « cloud » en *skill* Claude qui sait quels mots-clés et quels expéditeurs chercher.
