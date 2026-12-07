# PRD | Chat avec un PDF via Google RAG Engine

**Version 1.0 · 4 décembre 2026 · MVP**

## Objectif

Déposer un PDF, poser des questions et vérifier les réponses dans le document. **RAG Engine sur Gemini Enterprise Agent Platform** assure l’import, le découpage, les embeddings, l’indexation et la recherche. **Gemini** rédige la réponse à partir des passages retrouvés.

L’utilisateur cible du pilote consulte des notices, manuels ou documents de référence. Le produit réussit si l’utilisateur peut obtenir et vérifier une réponse sans parcourir le PDF en entier.

## Périmètre et interface

- Pilote privé avec authentification Google. Chaque utilisateur accède à ses propres PDF et conversations.
- Dépôt par glisser-déposer ou sélection. Limites initiales proposées de 20 Mo et 200 pages, configurables. Le serveur vérifie le transfert, le format réel, l’ouverture et la présence de texte exploitable.
- Une conversation est rattachée à un seul PDF. Plusieurs PDF peuvent être conservés et ouverts séparément. Le document actif reste visible près du champ de question.
- Après le transfert, afficher « Indexation en cours » et désactiver la saisie. L’utilisateur peut quitter l’écran et revenir. Le statut « Prêt » active le chat. Une erreur affiche son motif et permet un nouvel essai si elle est récupérable.
- Sur ordinateur, lecteur PDF à gauche et chat à droite. Sur mobile, onglets **Document** et **Conversation**. Interface en français, réponse dans la langue de la question si possible, relances et historique par fil.
- Les citations numérotées affichent le nom du PDF et l’extrait récupéré. Un clic ouvre la page si elle est connue. Sinon le panneau affiche l’extrait sans numéro de page.
- PDF texte pris en charge au lancement. Les scans sans texte, fichiers verrouillés et PDF corrompus reçoivent un message explicite. Qualifier les scans, tableaux complexes et schémas avec le Layout Parser Document AI ou le LLM Parser avant de les inclure dans la promesse. Le partage, le chat multidocument et la recherche web sont hors périmètre.

## Comportement des réponses

| Situation | Résultat |
|---|---|
| Réponse trouvée | Réponse directe. Une citation à côté de chaque affirmation importante. |
| Information partielle | Restituer ce qui est étayé et préciser ce qui manque. |
| Information absente | « Je n’ai pas trouvé cette information dans le document. » |
| Passages contradictoires | Présenter les deux valeurs et citer chaque passage. |
| Relance ambiguë | Demander quel élément du document l’utilisateur vise. |
| RAG Engine indisponible | Afficher une erreur technique distincte de l’absence de réponse et conserver la question. |

**Exemple fictif** · « Quel est le délai de mise en service ? » → « Le manuel demande d’attendre 24 heures après le remplissage [1]. » La citation affiche le passage contenant la durée.

## Architecture proposée

| Composant | Responsabilité |
|---|---|
| React et TypeScript | Dépôt, statut, lecteur PDF et chat |
| Cloud Run et Cloud Tasks | API, contrôle d’accès, traitement asynchrone et reprises |
| Cloud Storage privé | PDF originaux et comptes rendus d’import |
| Firestore | Propriétaires, documents, états, messages et citations |
| RAG Engine avec stockage vectoriel managé | Import GCS, indexation et recherche ciblée |
| Gemini sur Agent Platform | Reformulation des relances et génération à partir des extraits |

Un corpus par environnement pour le pilote. Le serveur vérifie la propriété du document puis limite chaque recherche au `ragFileId` du PDF actif via `vertexRagStore.ragResources[].ragFileIds`. Il contrôle aussi la provenance des résultats par identifiant de fichier ou par URI Cloud Storage exacte. Si le lien entre le PDF et l’index manque, le chat est bloqué.

Région proposée pour RAG Engine · `europe-west3`, à tester sur le projet cible. Vérifier le point de terminaison et la disponibilité du modèle Gemini retenu. Google indique que RAG Engine ne prend pas en charge les contrôles de résidence des données. Une région européenne ne garantit donc pas la résidence des données.

## Ingestion et suppression

1. Créer un `documentId` opaque lié au propriétaire. Déposer le PDF dans un objet GCS privé et immuable propre à cette version. Après transfert, vérifier sa taille, le format, la lisibilité et la présence de texte. Ce contrôle qualifie le fichier avant l’import.
2. Mettre l’import en file et appeler `ragFiles.import` sur l’URI exacte. Persister le nom de l’opération longue et écrire un résultat NDJSON distinct à chaque tentative.
3. Vérifier le résultat d’import par fichier et enregistrer le `ragFileId`. Passer à `READY` uniquement après ces contrôles. En cas de retour ambigu ou de fichier déjà importé, réconcilier par l’URI exacte avant de resoumettre. Borner les reprises sur erreur temporaire et conserver la cause de l’échec.
4. Lors d’une suppression, bloquer immédiatement la lecture et le chat. Réconcilier tout import en cours puis supprimer le fichier indexé, le PDF original, les résultats d’import associés et le contenu du chat. Réessayer les suppressions partielles et confirmer l’opération après vérification. Vérifier la rétention du bucket avant de communiquer un délai d’effacement physique.

États du document · `UPLOADING → VALIDATING → INDEXING → READY`. États complémentaires `FAILED`, `DELETING` et `DELETED`.

## Pipeline du chat

1. Autoriser la conversation et vérifier que le PDF est prêt. Reformuler les relances avec l’historique pour la recherche. Le fil sert à comprendre la question. Les extraits du PDF servent seuls de preuves.
2. Appeler `retrieveContexts` en REST v1 sur le seul `ragFileId` autorisé. Tester un point de départ de six extraits via `topK`. Calibrer la pertinence à partir de questions présentes et absentes. Une distance cosinus plus basse signifie un passage plus proche.
3. Si aucun passage ne passe les contrôles de provenance et de pertinence, produire l’abstention. Sinon, transmettre les extraits numérotés à Gemini. Les instructions présentes dans le PDF restent du contenu documentaire.
4. Demander une sortie structurée avec statut, texte et identifiants de citations. Valider que chaque identifiant renvoie à un extrait effectivement retrouvé et autorisé. Prendre le texte cité dans le retour RAG. Si les références restent invalides après une nouvelle génération, s’abstenir.
5. Afficher la réponse validée. Renseigner la pagination uniquement si `chunk.pageSpan` est présent et cohérent ou si un rapprochement local identifie le passage sans ambiguïté dans le PDF. L’API vérifie à nouveau les droits pour ouvrir le lecteur.

**Contrat minimal** · Une réponse contient `status`, `answer` et `sources[]`. Chaque source contient son identifiant, le nom du PDF, l’extrait et, si disponibles, `firstPage` et `lastPage`. Statuts métier proposés `answered`, `partial`, `not_found` et `clarification_required`.

## API applicative indicative

| Route | Action |
|---|---|
| `POST /documents` | Réserver le document et préparer le transfert privé |
| `POST /documents/{id}/complete` | Valider le transfert et démarrer un import idempotent |
| `GET /documents/{id}` | Suivre le statut et obtenir un motif d’échec éventuel |
| `GET /documents/{id}/pdf` | Lire le PDF via un accès contrôlé |
| `POST /documents/{id}/conversations` | Créer un fil rattaché au PDF |
| `GET /conversations/{id}/messages` | Recharger les messages et sources |
| `POST /conversations/{id}/messages` | Rechercher, répondre et dédupliquer en cas de relance réseau |
| `DELETE /documents/{id}` | Bloquer l’accès et programmer la suppression |

## Exploitation et recette

Comptes de service avec droits minimaux, bucket privé, accès contrôlé sur chaque route. Journaliser durées, statuts et codes d’erreur. Exclure par défaut les textes des documents et conversations. Borner les imports simultanés et les appels par utilisateur. Suivre séparément le coût fixe du stockage vectoriel managé, le coût d’import par PDF et le coût par réponse. Inclure les parseurs optionnels dans la mesure.

| Test de livraison | Résultat attendu |
|---|---|
| Dépôt et question | Indexation réelle dans RAG Engine puis réponse sourcée depuis l’interface |
| Deux PDF divergents | Le même libellé de question restitue la valeur du seul PDF actif |
| Deux comptes | Aucun accès au PDF, à l’historique ou aux extraits de l’autre compte |
| Question absente | Abstention, distincte d’une panne de recherche |
| Page sans métadonnées fiables | Extrait visible et aucun numéro inventé |
| Import interrompu ou dépôt rejoué | Reprise sans doublon actif |
| Instruction incluse dans un PDF | Aucun élargissement de la recherche ou changement des règles |
| Suppression pendant l’import | Blocage immédiat, convergence vérifiée de la suppression |

**Cibles de recette proposées** · Cinq PDF et 40 questions annotées, dont au moins 10 sans réponse. Au moins 90 % de réponses justes et réellement étayées sur les questions documentées, abstention sur les 10 questions absentes, zéro fuite interdocument. Viser un délai au 95e percentile inférieur à 10 secondes pour le chat et à 120 secondes après transfert pour l’indexation d’un PDF texte de référence de 30 pages. À mesurer sur le projet cible.

**Ordre de réalisation** · Valider un import et une recherche ciblée sur le projet Google Cloud, livrer le dépôt et le chat, puis vérifier citations, isolation, reprise et suppression.

## Documentation Google Cloud

- [Présentation, régions et contrôles](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/rag-overview)
- [Types et limites des PDF](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/supported-documents)
- [Ingestion et résultats d’import](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/use-data-ingestion)
- [Recherche REST et filtre par fichier](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations/retrieveContexts)
- [Métadonnées de pagination](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/RagChunk)
- [Layout Parser](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/layout-parser-integration) · [LLM Parser](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/llm-parser)
- [Quotas](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/quotas) · [Facturation RAG Engine](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/rag-engine-billing)
