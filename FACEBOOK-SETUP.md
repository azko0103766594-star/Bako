# Connexion Facebook – configuration

## 1. Variables d'environnement (Render → Environment)
| Variable | Valeur |
|---|---|
| `FACEBOOK_APP_ID` | App ID public (Meta Developer → Paramètres → Général) |
| `FACEBOOK_APP_SECRET` | App Secret (JAMAIS dans le frontend ni sur GitHub) |
| `FACEBOOK_GRAPH_VERSION` | optionnel, défaut `v23.0` (mettre la version actuelle affichée dans Meta) |

`API_URL` et `FRONTEND_URL` existent déjà (identiques à ceux utilisés pour Google).

## 2. Application Meta Developer
1. https://developers.facebook.com → **Mes applications → Créer une application** → cas d'usage **Authentifier et demander des données aux utilisateurs avec Facebook Login**.
2. **Paramètres → Général** : renseigner l'icône, l'URL de la **politique de confidentialité** et l'URL de **suppression des données** (obligatoires pour passer en mode Live).
3. **Facebook Login → Paramètres** :
   - Client OAuth Login : **Oui**
   - Web OAuth Login : **Oui**
   - **URI de redirection OAuth valides** :
     `https://TON-SERVICE.onrender.com/api/auth/facebook/callback`
   - Forcer HTTPS : Oui
4. **Autorisations** : `public_profile` et `email` (accès standard, sans revue Meta).
5. Tant que l'app est en mode **Développement**, seuls les comptes ajoutés dans **Rôles** peuvent se connecter. Pour tout le monde : passer l'app en mode **Live**.

## 3. Déploiement
1. Remplacer les fichiers livrés, pousser sur GitHub.
2. Ajouter les variables ci-dessus sur Render, puis redéployer.
3. Au démarrage, le serveur crée seul 3 nouvelles tables (`auth_identities`, `oauth_states`, `auth_link_requests`). La table `users` n'est pas modifiée. Le bloc équivalent est aussi dans `schema.sql`.
