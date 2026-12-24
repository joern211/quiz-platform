# Online Quiz Plattform

## Arbeitsweise
- Lies zuerst den Auftrag und die für das Paket geltenden Regeln, Übergaben und Tests. Unterscheide getestete Grundlagen von spielbaren Engines.
- Prüfe bei jedem Start den aktuellen Remote-Head, den lokalen Arbeitsbaum, den letzten CI-Lauf und offene Review-Punkte. Für die Übersicht mit gh und jq nutze `bash scripts/qa01-resume.sh PR_NUMMER`.
- Arbeite pro PR mit einem schreibenden Agenten. Bewahre fremde Arbeit. Teile große Pakete in unabhängig prüfbare Schritte. Sichere nach jedem abgeschlossenen Schritt einen kleinen Commit auf dem freigegebenen Arbeitsbranch, sofern autorisiert und möglich. Halte Ergebnis, tatsächlich gelaufene Tests und nächsten Schritt in der Commit-Beschreibung oder der Paketübergabe fest.
- Bei Limit, fehlender Anmeldung oder wiederholtem Infrastrukturfehler pausieren. Kein API-Ersatz, keine Endlosschleife, kein automatischer Merge, kein Force-Push. Verifiziere nach dem Neustart, welche Änderungen auf GitHub angekommen sind. Fehlende Nachweise bleiben offen.
- Bei Fehlerkorrekturen prüfe das gemeinsame Verhalten aller betroffenen Spielmodule und Rollen. Bestehende Prüfungen nicht abschwächen. Keine neuen Spielregeln erfinden.

## Review guidelines
- Prüfe insbesondere Berechtigungen, geheime Daten in Projektionen, Wiederbeitritt, doppelte Aktionen, parallele Räume, Persistenz, Wiederanlauf und die Trennung von Test- und Produktdaten.
- Prüfe bei Workflow-Änderungen Rechte, Kosten, Abbruch, ausbleibende Ergebnisse und veraltete Commit-Bezüge. Ein grüner Testlauf ersetzt keine fachliche Prüfung.
- Nenne pro Befund betroffene Stelle, Auswirkung, Reproduktion und fehlenden Regressionstest. Kennzeichne ungetestete Bereiche ehrlich. Berichte auf Deutsch.

## QA02
Für ein freigegebenes Planungsthema die sieben Felder aus docs/qa02.md formulieren. Bei QA02-Issues vor der Umsetzung, Wiederaufnahme und vor jedem Push am vertrauenswürdigen main-Stand den aktuellen Status mit `node scripts/qa02.mjs check NUMMER` prüfen. Nur bei erfolgreicher Abfrage, passender Nummer und Paketkennung sowie FREIGEGEBEN fortfahren. Bei Änderung der Prüfsumme den Umfang neu abgleichen. Bei fehlendem Nachweis pausieren. Keine Freigabe für Jörn abgeben. Normale PRs ohne QA02-Issue behalten den bisherigen Ablauf.

## QA03
Bei automatischer Umsetzung nach docs/qa03.md übernimmt der Workflow die QA02-Abfragen, die Branch-Reservierung, den Push und die Draft-Erstellung. Der Modellschritt bearbeitet ausschließlich lokale Dateien des geprüften Auftrags. Kein weiterer Agent darf parallel auf dem reservierten Branch schreiben. Bei Unterbrechung zuerst den letzten gesicherten Stand nach QA01 und QA02 prüfen.

## QA04
Für QA02-Aufträge in der PR-Beschreibung je eine eigene Zeile mit `Refs #NUMMER` und `QA02 PRÜFSUMME` eintragen. Platzhalter durch die tatsächlichen Werte ersetzen. Vor einer Codex-Anfrage docs/qa04.md beachten. Nur einen Auslöser nutzen. Vorhandene Anfragen nicht wiederholen. Die aktuelle Commit-ID, die Review-Links und die offenen Befunde über QA01 abgleichen. Eine Anfrage oder ein erfolgreicher Job ist keine fachliche Freigabe.

## QA05
Vor Korrekturen am QA03-PR docs/qa05.md lesen. Nur einen Schreiber zulassen. Reservierungen unter qa05/pr-N/ auch nach Abbruch mitzählen. Keine Tags ändern oder löschen. Bei unverändertem Fehler, fehlenden Nachweisen oder verbrauchtem Budget manuell übernehmen. Nach jedem Commit neue PR-CI, QA01 und QA04 prüfen.

## QA06
Bei einem Limit docs/qa06.md beachten. Ein hold im QA02-Ergebnis sperrt reguläre Arbeit trotz bestehender Freigabe. QA01, Auftrag, Pausen-ID, Verfügbarkeit und Remote-Stand abgleichen. Nur Jörn bestätigt die Verfügbarkeit oder beendet eine Pause. Niemals einen Reset schätzen, einen verbrauchten Versuch wiederholen oder QA06-Tags löschen.

## QA07
Vor einer Aktivierung docs/qa07.md lesen. Nur den ausdrücklich freigegebenen Pilot-PR verwenden. Eine Prüfempfehlung gilt ausschließlich für die angegebenen Revisionen. Offene Nachweise, Änderungen, Sperren und unklare Zustellungen manuell abgleichen. Keine QA07-Marke löschen, keine Benachrichtigung wiederholen. Die Entscheidung über den Merge bleibt bei Jörn.

## QA08
Vor App-Aktivierung docs/qa08.md lesen. Nur vertrauenswürdige Publish-/Ready-Jobs auf main mit der explizit konfigurierten App-Identität und geschütztem Environment; keine App-Schlüssel im Modellschritt oder in Dateien. Aktiven main-Ruleset und QA02-Freigabe vor Veröffentlichung prüfen. Nur genau einen nativen Review-Auslöser verwenden. Ready-Reservierung niemals löschen oder wiederholen. Kein automatischer Merge.
