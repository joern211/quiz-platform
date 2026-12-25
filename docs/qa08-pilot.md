# QA08 · Pilotabnahme-Checkliste (QA08-PILOT1)

Kompakte Checkliste für den ersten echten QA08-Pilot (Issue #70). Maßgeblich bleibt [docs/qa08.md](qa08.md) mit der dortigen Einrichtung (Ruleset, App, Environment `qa08-publish`, Variablen). Diese Datei ändert keine Regeln und enthält keine Nachweise, die nicht tatsächlich erbracht wurden.

**Ausgangsstatus vor dem ersten Pilotlauf: alle Punkte offen.** Ein Punkt wird erst abgehakt, wenn der verlinkte GitHub-Nachweis (PR, Check-Lauf, Kommentar, Tag) mit Commit-ID eingetragen ist. Eine gestartete Action, ein Receipt oder eine Quota-/Unbekannt-Meldung ist keine Abnahme.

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

## Abgleich nach dem ersten Pilotlauf (25.12.2026)

- [PR #72](https://github.com/joern211/quiz-platform/pull/72): Autor `joern211-quiz-platform-automation[bot]` (ID 373543408), Head `325ebfc953385941ebfeb9c3e126f1fb514c3589`, manuell gemergt. Der [reguläre PR-CI-Lauf](https://github.com/joern211/quiz-platform/actions/runs/51799729029) enthält die drei erfolgreich abgeschlossenen Jobs CI, E2E und QA01.
- [Codex-Zusammenfassung zu PR #72](https://github.com/joern211/quiz-platform/pull/72#issuecomment-8069580345): Code-Review am exakten Head abgeschlossen, keine Befunde. **Manuelle Anfrage**, kein Nachweis einer automatischen Review-Auslösung.
- [PR #73](https://github.com/joern211/quiz-platform/pull/73): Wartung der Review-Zuordnung und sicheren Fehlerdiagnose, gemergt nach erfolgreicher [CI](https://github.com/joern211/quiz-platform/actions/runs/51809661007) und manuell angefordertem Codex-Review ohne Befunde am Head `5d374167e3328b739fc188b0103e7c1f8d28e56d`.
- Die Prüftabelle oben bleibt als Soll-Checkliste erhalten. Weiterhin offen: vollständiger Nachweis der Freigabe und Reservierungen, automatischer Review-Auslöser, echte Korrektur mit nachfolgender CI und unabhängigem Review. Die Freigabe für dauerhaften Betrieb folgt nicht aus den bisherigen Merges.

## Isolierter Diagnosetest

Ein separater Dokumentations-Draft auf dem aktuellen main-Stand dient der Überprüfung der Kommentarübergabe. Nur den ausdrücklich ausgewählten PR adressieren; native automatische Reviews und App-Pilot-Modus bei diesem isolierten Test nicht gleichzeitig aktivieren. Nach vollständiger grüner CI muss entweder genau eine Review-Anfrage mit eindeutig zugeordnetem Codex-Ergebnis am aktuellen Head vorliegen oder die konkrete Fehlerdiagnose ausgewertet werden. Keine automatische Wiederholung, keine manuelle Ersatzanfrage während des Tests und kein automatischer Merge. Den Kommentar-Modus nach Abschluss wieder deaktivieren; dieser Diagnosetest ist kein Ersatz für die vollständige QA08-Pilotabnahme.

**Ergebnis des ersten Diagnosetests:** [QA04-Lauf zu PR #74](https://github.com/joern211/quiz-platform/actions/runs/51813494972) scheiterte nach [grüner CI](https://github.com/joern211/quiz-platform/actions/runs/51812249909) beim Schreiben des Review-Kommentars mit HTTP 403. Es wurde keine Anfrage im PR gefunden. Kommentar-Modus deaktiviert; der abgelehnte Lauf wird nicht wiederholt. Die nachfolgende Wartung ersetzt ausschließlich im optionalen QA04-Anfragejob die Issues-Schreibrechte durch Pull-Request-Schreibrechte. Der alternative Berechtigungsweg und die Zustellung an Codex müssen nach dem Merge gesondert nachgewiesen werden.

## Verweise

- Einrichtung und Pilot-Regeln: [docs/qa08.md](qa08.md)
- Freigabe: [docs/qa02.md](qa02.md); Automatik: [docs/qa03.md](qa03.md); Korrekturen: [docs/qa05.md](qa05.md)
- Review-Abgleich: [docs/qa04.md](qa04.md), Übersicht: [docs/qa01.md](qa01.md)
