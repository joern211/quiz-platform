# QA08 · Pilotabnahme-Checkliste (QA08-PILOT1)

Kompakte Checkliste für den ersten echten QA08-Pilot (Issue #70). Maßgeblich bleibt [docs/qa08.md](qa08.md) mit der dortigen Einrichtung (Ruleset, App, Environment `qa08-publish`, Variablen). Diese Datei ändert keine Regeln und enthält keine Nachweise, die nicht tatsächlich erbracht wurden.

**Status vor der echten Abnahme: alle Punkte offen.** Ein Punkt wird erst abgehakt, wenn der verlinkte GitHub-Nachweis (PR, Check-Lauf, Kommentar, Tag) mit Commit-ID eingetragen ist. Eine gestartete Action, ein Receipt oder eine Quota-/Unbekannt-Meldung ist keine Abnahme.

## Prüfpunkte

| # | Prüfpunkt | Nachweis auf GitHub | Status |
| --- | --- | --- | --- |
| 1 | Gültiger QA02-Auftrag: `node scripts/qa02.mjs check 70` liefert passende Nummer, Paketkennung `QA08-PILOT1`, FREIGEGEBEN, kein `hold`; Prüfsumme in der PR-Beschreibung (`Refs #70`, `QA02 PRÜFSUMME`) stimmt mit der Abfrage überein. | Ausgabe der Abfrage, PR-Beschreibung | offen |
| 2 | Erwarteter App-PR: Draft-PR wurde von der konfigurierten App-Identität (`QA08_APP_SLUG[bot]`, `QA08_APP_BOT_ID`) erstellt, nicht vom Actions-Bot; Branch ist reserviert, Head entspricht dem erwarteten Commit, Basis ist `main`. | PR-Seite, Autor, Head-SHA | offen |
| 3 | Reguläre CI ohne Approve-and-run: `CI`, `E2E` und `QA01` starten nach der App-Publikation von selbst und sind am aktuellen Head vollständig grün (alle Jobversuche). | Check-Läufe am Head-SHA, kein „Approve and run“-Hinweis | offen |
| 4 | QA01 und QA04 belegen den tatsächlichen Head und die Basis; `bash scripts/qa01-resume.sh PR_NUMMER` (mit der echten PR-Nummer, nicht der Issue-Nummer 70) wurde erfolgreich ausgeführt und mit dem lokalen Stand abgeglichen. | QA01-Artefakt/Ausgabe, QA04-Abschnitt | offen |
| 5 | Ready-Reservierung: genau eine create-only Marke `qa08/pr-N/ready` existiert; Vor- und Nachabgleich des Stands (Head unverändert, Draft → Ready) wurde geprüft. Keine Wiederholung bei verlorener Antwort. | Tag `qa08/pr-N/ready`, PR-Status | offen |
| 6 | Codex-Review am aktuellen Commit: der offizielle Codex-Bot liefert am exakten aktuellen Head eine vollständige, verständliche Review (native Integration, genau ein Auslöser). Offene Befunde und Threads sind einzeln geprüft. | Review-Link mit Commit-ID, Threads | offen |
| 7 | Keine Korrektur ohne belegten Befund; falls eine Korrektur nötig war: neuer Commit, neue volle CI ohne Benutzerklick, QA01/QA04 und Codex erneut am neuen Head. | PR-Verlauf, Check-Läufe | offen (nur falls anfallend) |
| 8 | Stopp bei Unsicherheit dokumentiert: fehlende CI, fehlendes oder veraltetes Review, unklare Zustellung, Kontingent oder abweichender Stand führen zu Pause und Eintrag im PR, nicht zu Wiederholung, Ersatz-CI oder Tag-Löschung. | PR-Kommentar/Übergabe | offen |
| 9 | Manuelle Merge-Entscheidung: Jörn entscheidet nach Sichtung aller Nachweise. Kein automatischer Merge, keine automatische Thread-Auflösung, keine Freigabe durch den Workflow. | Entscheidung von Jörn im PR | offen |

## Stopp

Bei jeder Unsicherheit anhalten und den Stand im PR festhalten. Keine Jobs auf Verdacht wiederholen, keine Tags löschen, keinen main-Schutz lockern. Rücknahme gemäß Abschnitt „Stopp und Rücknahme“ in [docs/qa08.md](qa08.md).

## Noch offene Live-Nachweise

Zum Zeitpunkt dieser Datei ist keiner der Nachweise 1–9 erbracht. Insbesondere stehen aus: App-Publikation mit Auslösung der regulären CI, Ready-Umschaltung, Codex-Review am exakten Commit sowie die Merge-Entscheidung. Erst nach dem tatsächlichen Lauf wird der Status je Zeile aktualisiert.

## Verweise

- Einrichtung und Pilot-Regeln: [docs/qa08.md](qa08.md)
- Freigabe: [docs/qa02.md](qa02.md); Automatik: [docs/qa03.md](qa03.md); Korrekturen: [docs/qa05.md](qa05.md)
- Review-Abgleich: [docs/qa04.md](qa04.md), Übersicht: [docs/qa01.md](qa01.md)
