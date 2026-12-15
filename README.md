# Projektmanagement – Skop Bauconsulting

Besprechungsprotokolle und Baudokumentation für PC, Mac und iPad, mit Offline-Betrieb und Synchronisation über den eigenen Server (Synology NAS).

## Aufbau

| Teil | Inhalt |
|------|--------|
| `server/` | Node.js-Server: Anmeldung, Synchronisation, Dateiablage, E-Mail-Versand. Daten in einer SQLite-Datenbank. |
| `client/` | Web-App (installierbar auf iPad / PC / Mac). Speichert alle Projekte lokal und arbeitet offline. |
| `shared/` | Gemeinsame Logik: Datenmodell, Nummerierung, Übernahme offener Punkte, PDF-Layout. |

**Daten auf der NAS** (Ordner `/data` im Container):

- `protokollwesen.db`: Datenbank (Projekte, Kontakte, Protokolle, Änderungsverlauf)
- `files/`: Fotos, Logos und versendete PDFs
- `backups/`: tägliche Sicherung der Datenbank (14 Stände)

Den gesamten Ordner bitte zusätzlich in **Hyper Backup** aufnehmen.

## Funktionen (Stand Phase 1)

- Anmeldung mit Benutzern und Rollen (Administrator / Mitarbeiter). Mitarbeiter sehen nur freigegebene Projekte.
- Projekte, Firmen und Kontakte, Projektbeteiligte mit projektbezogenem Gewerk und Verteiler-Vorgabe.
- Protokollarten: Baubesprechung, AG Jour fixe, Planungsbesprechung, Mängelbegehung, BauKG, Aktennotiz, Abnahme/Übergabe. Frei erweiterbar.
- **Fortlaufende Protokolle:** Nach dem Abschließen sind sie gesperrt, auch serverseitig. Freischalten darf nur ein Administrator. Der Stand der Punkte (Status, Fälligkeit …) wird beim Abschluss eingefroren.
- **Standardprotokolle:** jederzeit frei bearbeitbar.
- Punkte werden fortlaufend nummeriert (z. B. `BBP01.011`). Bei der Übernahme in Folgeprotokolle **bleibt die Nummer erhalten**, mit vollständiger Historie („Anm. TT.MM.JJJJ“).
- Gliederung nach Zusatzfeld, Gewerk oder Typ. Felder: Firma, Zuständig, Beobachter, Typ, Gewerk, Zusatzfeld, fällig von/bis, Status, Priorität.
- Formatierter Text (fett, kursiv, Aufzählungen). Nachträgliche Ergänzungen werden kursiv gedruckt.
- Fotos mit Anmerkung je Eintrag. Am iPad werden Fotos automatisch verkleinert.
- PDF im Stil der bisherigen Protokolle; welche Felder gedruckt werden, ist einstellbar.
- Versand per E-Mail an den Verteiler über office@skop-bauconsulting.at. Das versendete PDF wird archiviert.
- Liste der offenen Punkte je Projekt, mit Filter nach Firma und überfälligen Punkten.
- **Unterpunkte** (z. B. `BBP01.007.1`), Punkte in Unterpunkte umwandeln; im PDF eingerückt.
- Punkte **kopieren oder verschieben** in andere Protokolle (auch projektübergreifend kopieren), **Mehrfachauswahl** für Status, Firma und Fälligkeit.
- **Filter** in der Punktliste (Status, Firma, Zuständig, Typ, Gewerk, Zusatzfeld, Lage, Fälligkeit, Priorität, Mängel, neu); Punktkarten einstellbar, Kennzeichnung „NEU“.
- **Vorgaben für neue Punkte** je Protokoll (Firma, Typ, Gewerk, Zusatzfeld, Lage, Status, Priorität, Fälligkeit in Tagen).
- **Kurzprotokoll** (Checkliste / To-do) mit Abhaken direkt in der Liste und kompakter PDF-Tabelle.
- **Wetter** am Besprechungstag (Open-Meteo, aus PLZ/Ort der Projektadresse), **Empfänger für Postversand** mit Anschrift im PDF, Terminort per Klick (Projektadresse, Büro, Online).
- **Einladung zur nächsten Besprechung per E-Mail** an die Eingeladenen, mit Kalendertermin (`Einladung.ics` für Outlook, Google- und Apple-Kalender). Betreff und Text sind unter Einstellungen als Vorlage hinterlegt; „zuletzt eingeladen am …“ wird angezeigt.
- **Mehr- und Minderkosten** je Punkt (Art, Betrag netto, Status angekündigt/Angebot/geprüft/beauftragt/abgelehnt, Nachtrags-Nr., Bemerkung). Projektweite Übersicht mit Summen und CSV-Export, Filter in der Punktliste, Aufstellung mit Saldo im Protokoll-PDF.
- **Fotos mit GPS:** Aufnahmeort und -zeit werden aus den Bilddaten (EXIF) gelesen, bei frisch aufgenommenen Fotos ohne Ortsangabe aus dem Gerätestandort (HTTPS nötig). Anzeige mit Kartenlink (OpenStreetMap) in Protokoll, Plänen & Dokumenten und im PDF; abschaltbar unter Einstellungen.
- Offline-Betrieb: Alle Änderungen werden lokal gespeichert und bei Verbindung automatisch abgeglichen. Gleichzeitige Änderungen am selben Feld von zwei Geräten werden gemeldet.

## Kostenverfolgung Hochbau (`/kosten/`)

Die Kostenverfolgung (ÖNORM B 1801-1: Budget, Aufträge, Nachträge, Rechnungen, Rechnungsprüfung) läuft im selben Container unter **`https://<Adresse>/kosten/`**. Diese Seite ist die gemeinsame **Startseite**: oben die Kostenverfolgung, darunter im gleichen Aufbau das Protokollwesen (Schnellzugriff und Projektliste mit Protokollen und offenen Punkten). Im Protokollwesen führt ein Klick auf das Logo links oben zurück zur Startseite.

- **Gleiche Anmeldung** wie im Protokollwesen. Wer dort im selben Browser angemeldet ist, muss sich nicht erneut anmelden.
- **Projekte liegen auf der NAS** (Tabelle `kosten` in `protokollwesen.db`, Originalrechnungen unter `data/files/kosten/`). Jede Änderung wird nach wenigen Sekunden übertragen. Andere Geräte übernehmen sie beim nächsten Abgleich (alle 30 s, beim Wechsel ins Fenster oder über die Statusanzeige links unten).
- **Offline** wird im Browser weitergearbeitet. Nicht übertragene Änderungen werden später nachgeholt.
- **Gleichzeitige Änderung** am selben Projekt auf zwei Geräten: Das Programm fragt nach. Zur Wahl stehen „Beide behalten“ (eigener Stand als Kopie), „Stand vom Server übernehmen“ (eigener Stand wird vorher als .json heruntergeladen) und „Meinen Stand übertragen“.
- Am Server bleiben die **letzten fünf Stände** jedes Projekts erhalten (Statusanzeige → Frühere Stände → Als Kopie öffnen).
- **Zugriff:** Administratoren sehen alle Projekte. Mitarbeiter sehen ihre eigenen und die für sie freigegebenen (Statusanzeige → Freigabe).

### KI-Rechnungsprüfung (05 Rechnungen › 02 Rechnungsprüfung)

Ist die KI unter Einstellungen → KI aktiviert, arbeitet sie in der Rechnungsprüfung automatisch mit (`kosten/kosten-ki.js`, Server: `server/src/airechnung.ts`):

- **Beim Einlesen** einer Rechnung (PDF, Scan, Foto) liest die KI Rechnungskopf und Positionen mit und prüft die formalen Merkmale nach § 11 UStG (UID, Reverse Charge usw.). Das Ergebnis wird mit der bisherigen Textauswertung abgeglichen: Fehlendes wird ergänzt, bei Scans gilt der KI-Wert, bei PDFs mit Textebene die Textauswertung. Abweichungen werden in der Karte „KI-Prüfung“ angezeigt. Reine Beilagen (Aufmaß, Regieberichte, Lieferscheine) liest weiterhin nur die Textauswertung.
- **Nach der rechnerischen Prüfung** (unverändert im Browser) bewertet die KI die Abweichungen (Kurztexte, Doppelverrechnung, Zuordnung zu Nachträgen) und formuliert einen Prüfvermerk vor, der beim Buchen als Bemerkung übernommen wird (abschaltbar).
- „Mit KI neu lesen“ liest die gespeicherten Originale erneut. In jedem Browser lässt sich die KI über das Häkchen in der Karte ausschalten.
- Anthropic, OpenAI und Gemini bekommen die Datei selbst. Mistral und eigene Server bekommen den im Browser erkannten Text.
- Die Rechnungsunterlagen werden dafür an den eingestellten KI-Anbieter übertragen. Buchen und Freigabe bleiben Aufgabe der Prüferin oder des Prüfers.
- Bereits vorhandene Projekte aus der bisherigen Einzeldatei: Diese im Browser über „Projekt laden (.json)“ öffnen. Sie werden danach automatisch auf die NAS übertragen. Das Beispielprojekt bleibt nur im Browser.

**Neue Version der Kostenverfolgung einspielen:** `kosten/Kostenverfolgung.html` durch die neue Datei ersetzen und auf `main` hochladen. Das Abgleich-Skript `kosten/kosten-sync.js` wird beim Bauen automatisch eingebunden, die HTML-Datei selbst muss dafür nicht angepasst werden. Voraussetzung ist, dass die globalen Funktionen `boot`, `loadStore`, `persist`, `normalizeProject` und die Objekte `STORE`, `P`, `START`, `PRJ`, `RPS`, `UI` und `IO` erhalten bleiben.

### Mängelmanagement
- Mängel sind Protokollpunkte (Mängelbegehung / Abnahme; jeder Punkt kann zusätzlich „als Mangel geführt“ werden)
- Status: offen → behoben gemeldet → erledigt (abgenommen); Mangelart, Abzug/Kosten, Datum behoben gemeldet / abgenommen
- Mängelseite je Projekt mit Filtern, Schnellknöpfen, Planansicht (Marker farbig nach Status)
- Mängelliste als PDF; Aufforderung zur Mängelbehebung (ÖNORM B 2110) je Firma per E-Mail

### Terminplan (Reiter „05 Terminplan“)
- mehrere Terminpläne je Projekt (z.B. Rahmen- und Detailterminplan, Indexstände per „Kopieren“)
- Vorgangstabelle + Balkendiagramm (Tage/Wochen/Monate/Quartale), Sammelvorgänge (Ein-/Ausrücken, auf-/zuklappbar), Meilensteine
- Verknüpfungen EA/AA/EE/AE mit Abstand in Arbeitstagen (T) oder fortlaufenden Tagen (fT), z.B. `5EA+2T`; Verknüpfen auch durch Ziehen im Diagramm
- Terminberechnung mit Arbeitskalender: österr. Feiertage, Weihnachtspause (Vorgabe 24.12.–06.01.), Betriebsurlaub, Zusatz-Arbeitstage; Einschränkungen (wie MS Project), Stichtage, Gesamtpuffer, kritischer Weg
- Basisplan (Soll/Ist mit Abweichung in Arbeitstagen)
- Import aus MS Project (XML-Format: Vorgänge, Gliederung, Dauer, Verknüpfungen, Einschränkungen, Stichtage, %, Notizen, Basisplan, Kalender, Ressourcen, Zusatzfelder) und Export als MS-Project-XML
- PDF A3/A4 quer, wird unter „03 Pläne & Dokumente → Terminpläne“ abgelegt und kann dort versendet werden
- Protokollpunkte können auf einen Vorgang verweisen und dessen Termin als Frist übernehmen
- Berechnung: `shared/src/schedule.ts`, Oberfläche: `client/src/pages/Schedule.tsx`, PDF: `client/src/schedulepdf.ts`

### Kostenverfolgung (Reiter „06 Kosten“)
- eigenständige Web-App `kosten/Kostenverfolgung.html`, im Projekt eingebettet (`/p/<Projekt>/kosten`)
- Update der Kostenverfolgung: nur `kosten/Kostenverfolgung.html` ersetzen – die Anbindung (Server-Abgleich, Einbettung, gemeinsame Firmen) liegt getrennt in `kosten/kosten-sync.js`

### Planverwaltung
- Pläne je Projekt in Ordnern, Indexstände, Planansicht, Planmarker (auch im Protokoll-PDF), Versand per E-Mail

## Installation auf der Synology DS216+II

**Schritt-für-Schritt-Anleitung: [docs/INSTALLATION_NAS.md](docs/INSTALLATION_NAS.md)** – das Programm wird fertig von GitHub geladen (ghcr.io), nicht auf der NAS gebaut.

Kurzfassung:

Voraussetzung: DSM 7.2 mit **Container Manager** (Paketzentrum).

1. In File Station den Ordner `docker/protokollwesen` anlegen und den Inhalt dieses Repositorys dorthin kopieren (oder per Git holen).
2. In `docker-compose.yml` `ADMIN_EMAIL`, `ADMIN_NAME` und ein Startpasswort eintragen.
3. Container Manager → **Projekt** → Erstellen → Pfad `docker/protokollwesen` → „Vorhandene docker-compose.yml verwenden“ → Erstellen. Der erste Build dauert auf der DS216+II einige Minuten.
4. Die App ist danach unter `http://<NAS-IP>:8080` erreichbar.

### HTTPS (nötig für iPad-Offline-Betrieb)

iPad und Browser erlauben den Offline-Betrieb nur über **HTTPS**:

1. Systemsteuerung → Externer Zugriff → DDNS, oder eine eigene Subdomain wie `protokoll.skop-bauconsulting.at`, die auf die NAS zeigt.
2. Systemsteuerung → Sicherheit → Zertifikat → **Let's Encrypt**-Zertifikat für diese Adresse anlegen.
3. Systemsteuerung → Anmeldeportal → Erweitert → **Reverse Proxy**: `https://protokoll.…:443` → `http://localhost:8080`.
4. Am iPad die Adresse in Safari öffnen → Teilen → **Zum Home-Bildschirm**. Danach startet die App wie ein Programm und funktioniert auch offline.

Der Zugriff von außen kann auf das VPN beschränkt bleiben, wenn die Adresse im VPN auf die NAS zeigt.

### Updates

Neuen Stand in den Ordner kopieren, dann Container Manager → Projekt → **Erstellen** (neu bauen). Datenbank-Umstellungen laufen beim Start automatisch. Bestehende Projekte bleiben unverändert nutzbar.

## Entwicklung

```bash
npm install
npm run dev:server   # Server auf :8080 (DATA_DIR=./data)
npm run dev:client   # Web-App auf :5173 mit Proxy zum Server
npm run typecheck
npm run build
```

### Grundsätze für Erweiterungen

- Datenbank-Umstellungen nur **anhängen** (`server/src/db.ts`, `MIGRATIONS`), niemals bestehende ändern.
- Neue Felder in `shared/src/model.ts` ergänzen und einen Standardwert in `normalize()` (`shared/src/defaults.ts`) setzen. Alte Datensätze bleiben so lesbar.
- Die Synchronisation arbeitet feldweise und kennt keine festen Spalten. Neue Felder brauchen keine Server-Änderung.

## Fahrplan

- **Umgesetzt:** Skizzen und Markierungen im Foto, Import aus Baumaster-PDFs, Einladung zur nächsten Besprechung per Mail, Mängelmanagement mit Verortung im Plan, Planverwaltung, Bauzeitplan, Mehr- und Minderkosten, Fotos mit GPS.
- **Nicht vorgesehen:** Bautagebuch.
