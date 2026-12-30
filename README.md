# InterTakt Feedback (öffentlich)
Accountloses Feedback über einen Cloudflare Worker. Es werden ausschließlich öffentliche GitHub-Issues in diesem Repository angelegt; Feedbackmeldungen, Status und Suche sind für alle einsehbar. Der Spielquellcode ist nicht Bestandteil dieses Projekts. Keine Spieler-Anmeldung, kein Token im Spiel. Meldungen werden ausschließlich durch den organisations-eigenen GitHub-App-Bot erstellt, nicht durch einen persönlichen GitHub-Account.
 
## Einrichtung
1. Cloudflare Workers & Pages: GitHub verbinden und ausschließlich dieses Repository zur Worker-Quelle autorisieren. Build: `npm ci && npm test`; Deploy: `npx wrangler deploy`. Workername: `intertakt-feedback`. Die Konfiguration erzeugt das Durable Object für Ratenbegrenzung und Duplikatschutz. Der Dienst ist zunächst deaktiviert.
2. Worker > Settings > Variables and Secrets:
   - **GITHUB_APP_ID**: die numerische App-ID der organisations-eigenen GitHub-App `InterTakt Feedback`, Repo-Berechtigung Issues Read and write (Metadata read automatisch), installiert nur im Repo `InterTakt/feedback`.
   - **Secret GITHUB_APP_PRIVATE_KEY**: die vollständige PEM-Datei des App-Private-Keys. Keine Schlüsselwerte im Repo. Der Worker mintet kurzlebige, auf genau dieses Repository und Issues-Schreibrecht eingeschränkte Installationstokens; persönliche PATs werden nicht akzeptiert.
   - **Secret IP_HASH_SECRET**: zufälliger, ausreichend langer kryptografischer Wert (mindestens 32 Zeichen).
   - **FEEDBACK_ENABLED**: erst nach Prüfung auf `true` setzen.
3. Der öffentliche technische Health-Endpunkt `https://<worker>.workers.dev/health` meldet nur Bereitschaft, ohne Tokens, Repo-Details oder persönliche Daten. Der Feedback-Endpunkt ist `/v1/report` (POST, begrenzt, ausdrücklich freigegebene öffentliche Meldungen). Der Worker prüft vor jeder Issue-Erstellung, dass das GitHub-Repo öffentlich ist und Issues aktiviert sind. 
4. Eine synthetische, ausdrücklich als Test markierte Meldung prüfen. Kein produktiver Bericht im Test. Niemals Token in GitHub-Quellen, Chats oder Spielinstaller kopieren.
 
## Schutz
12 KiB Request-Limit, globale 60/Tag, IP-gebunden 10/Tag und 3/10 min, sichere deduplizierte Reservierung, HMAC-Pseudonym statt roher IP, zeitlich begrenzte Speicherung; Feedbacktext nur im öffentlichen Issue. Spieler müssen die Vorschau und Öffentlichkeit bewusst bestätigen, keine automatisch erhobenen persönlichen Daten oder Spielstände. Worker-Observability ist deaktiviert. Cloudflare verarbeitet IP-Adressen zur Verbindung und Missbrauchskontrolle; keine Roh-IP oder Request-Body-Logs durch den Anwendungscode.
