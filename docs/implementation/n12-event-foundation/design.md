# N12A — Event-Grundlage: Entwurf für Master-Regelwerk Abschnitt 8

Stand: 24.12.2026. Basis: `main` @ `437db4b4d9fc352436ed2c94c49372c4e568e429`. Auftrag: Issue #58 (N12A).

**Dieses Dokument ist ein Entwurf.** Es gibt danach weder eine Event-Engine noch eine Event-Funktion, die jemand benutzen kann. Es wurden keine Tests ausgeführt. Geprüft wurden nur Quellen und Symbole am oben genannten Stand. Alle Testfälle sind Planung.

Kennzeichnung im Text:

- **Regel** — steht so im Master (Kompakttext in `requirements-groups.md`, Einzelabnahmen in `requirements-matrix.md`).
- **Entwurf** — technischer Vorschlag dieses Dokuments; mit der Freigabe des jeweiligen Folgepakets änderbar.
- **Offen** — Fachfrage ohne Antwort in den Quellen. Sie steht mit Kennung (OF-xx) in Abschnitt 13 und wird hier nicht entschieden.

Kurzform für Pfade: `core/` = `apps/server/src/games/core/`, `rooms/` = `apps/server/src/rooms/`, `shared/` = `packages/shared/src/`.

Quellen: [requirements-groups.md](../../specs/pr12/requirements-groups.md) §8.1–8.24, [requirements-matrix.md](../../specs/pr12/requirements-matrix.md) (Zeilen `MR-08-*-Axx`), [technical-mapping.md](../../specs/pr12/technical-mapping.md) §1.2, §2, §5.7, §6, [decision-register.md](../../specs/pr12/decision-register.md) (DEC-EVT-01, RUT-07), [dependencies-and-parallel-work.md](../../specs/pr12/dependencies-and-parallel-work.md), [G5-Matrix](../g5-consumer-acceptance/matrix.md), [N11-Übergabe](../n11-board-foundation/handoff.md) sowie der unten genannte Code. Der Originaltext des Masters liegt nicht im Checkout; maßgeblich war die Fassung in diesen Dateien.

## 1. Ergebnis in Kürze

1. Der Bestand kennt Events nur als ungenutzte Tabelle `EventSeries` und ungenutzte Spalte `Room.eventSeriesId`. Kein Produktcode liest oder schreibt sie.
2. Der Ergebnis-Core (G4) ist als Quelle brauchbar: versioniert, je Lauf eindeutig, mit verbindlichem Status `FINALIZED`. Ein Event **verweist** auf ihn und ändert ihn nie.
3. `FINALIZED` heißt nicht „regulär zu Ende gespielt“. Auch ein abgebrochener Lauf kann finalisiert sein. Das Event braucht deshalb einen eigenen Ausgang je Spiel (§8.11).
4. Das kleinste nächste Paket ist **N12B**: eine reine Zustandsmaschine für Event-Identität, Reihenfolge, Event-Snapshot, abgeschlossene Spiele und Intermission. Ohne Datenbank, Socket, UI, Teilnehmer und Punkte.
5. Punkte, Teilnehmer, Persistenz und echte Spiele folgen in getrennten Paketen (Abschnitt 11). Vorher sind Fachfragen zu klären, vor allem OF-01, OF-03, OF-04 und OF-06.

## 2. Geprüfter Ist-Stand

| Bereich | Befund | Datei / Symbol | Folge für das Event |
|---|---|---|---|
| Event-Tabelle | `title`, `eventType` (`QUIZ_NIGHT`…), `status` (`PLANNING`, `ACTIVE`, `ENDED`), `settings`. Kein Besitzer, keine Version, keine Relation | `prisma/schema.prisma` `EventSeries` | Reicht nicht als Eventzustand. `status` deckt §8.12 nicht ab, `eventType` ist keine Event-Regel |
| Raumbezug | `eventSeriesId String?` ohne Relation oder Index; im Vertrag nur nullable UUID | `Room`, `shared/index.ts` `RoomSchema` | Hinweis, aber kein Nachweis der Zugehörigkeit |
| Teilnahme | Eine Zeile je Raum; bleibt über mehrere Läufe im selben Raum gleich, ist in einem anderen Raum neu | `Participation`, `rooms/core.ts` `mutateRoom` (`REMATCH`, `SWITCH_GAME`) | `participationId` ist keine Event-Identität |
| Teams | Raumgebunden; Zugehörigkeit wird je Lauf erfasst | `RoomTeam`, `TeamMembership.runIndex` | `teamId` ist keine `eventTeamId` |
| Ergebnis | Eindeutig je `(roomId, runIndex)`, mit `status`, `revision` und Versionen | `GameResultRecord`, `GameResultVersion` | Einzige zulässige Ergebnisquelle |
| Ergebnisfolge | `GAME_END → RESULT_REVIEW → FINALIZED`; danach nur noch `RESULT_AMENDMENT` mit `revision + 1`, Status bleibt `FINALIZED` | `core/resultCommands.ts` `mutateResult` | Eine Referenz ohne Revision ist mehrdeutig |
| Abbruch | `FINALIZE` prüft `aborted` nicht. Ein abgebrochenes Ergebnis hat leere `winnerIds`, trägt aber Ränge | `mutateResult`, `core/results.ts` `StoredGameResultSchema` | Ausgang getrennt vom Ergebnisstatus führen |
| Ungeklärte Punkte | `integrity: REVIEW_REQUIRED` kann weder finalisiert noch angepasst werden | `mutateResult` (`RESULT_REVIEW_REQUIRED`) | Eintrag bliebe offen → OF-03 |
| Geschlossener Raum | Bei `ARCHIVED` ist jede Ergebnisaktion verboten | `core/resultCommands.ts` `assertResultPermission` | Finalisieren muss vor dem Schließen passieren → OF-04 |
| Archivzeile | `RoomRun.scoresJson` enthält alle Teilnahmen des Raums; `endedAt` ist die Archivierungszeit | `rooms/core.ts`, `prisma/schema.prisma` `RoomRun` | Keine Ergebnisquelle für das Event |
| Altergebnisse | Ergebnis ohne Datensatz wird als `legacy` mit `resultRevision: null` ausgegeben | `apps/server/src/http/rooms.ts` | Nicht übernehmbar |
| Spielkonfiguration | Startsnapshot am Raum, beim nächsten Lauf geleert, im Ergebnis als `configSnapshotJson` erhalten | `core/config.ts` `persistConfigSnapshot`, `core/results.ts` `persistGameResult` | Verweisen, nicht kopieren |
| Spielstart | Snapshot wird erst nach der Startübergabe geschrieben; bei Fehlern geht der Raum zurück in die Lobby | `apps/server/src/sockets/game.ts` | Lauf erst nach bestätigtem Start binden |
| Command-Schutz | Receipt-Schlüssel `(roomId, commandId)`; der Mutationsschutz gilt für genau einen Raum | `CommandReceipt`, `core/commandExecution.ts` `assertCommandMutation` | Event-Commands ohne Raum brauchen eine eigene Sicherung |
| Wiederanlauf | Prüft laufende Räume und friert beschädigte ein; kein Eventbegriff | `core/recovery.ts` `validateActiveGames`, `ensureGameStateSafe` | Für das laufende Spiel wiederverwenden, Event ergänzen |
| Gleichstand | `resolveTie` ermittelt Spielsieger. Ergebnisränge stammen aus `rankScores` (1, 1, 3) | `core/tie.ts`, `core/roundFlow.ts` | `resolveTie` ist keine Regel für Eventpunkte |
| Rollen und Rechte | `HOST`, `PLAYER`, `VIEWER`, `DISPLAY`, raumgebunden; kein Event-Recht | `shared/index.ts` `PARTICIPATION_ROLES`, `GAME_PERMISSIONS` | Event-Berechtigung fehlt → OF-01 |
| Spielbare Engines | Registriert sind Wissensduell, Jeopardy und Wer ist das? | `apps/server/src/games/registry.ts` | Nur diese drei können zuerst angebunden werden |

**Namenskollision:** `GameDomainEvent`, `core/events.ts` und `game:…`-Ereignisse meinen technische Ereignisse. Die Phase `INTERMISSION` gibt es außerdem schon als Raum- und Laufphase (`shared/index.ts` `RunPhase`, `rooms/core.ts` `boundaryPhases`). Neue Symbole heißen deshalb durchgehend `eventSeries…`; Event-Intermission ist ein Feld des Events und nie `Room.runPhase`.

## 3. Vier getrennte Ebenen

| Ebene | Inhalt | Darf | Darf nicht | Paket |
|---|---|---|---|---|
| Basis (vorhanden) | Räume, Läufe, Ergebnis-Core, Konfiguration, Recovery | gelesen und referenziert werden | durch das Event geändert werden | — |
| Reine Domäne | Eventzustand, Übergänge, Invarianten | vertrauenswürdige Fakten als Eingabe prüfen | Datenbank, Uhr, Zufall, Socket, Rechte | N12B, Rechenregeln in N12E |
| Runtime-/DB-Adapter | Persistenz, Rechte, Receipt, CAS, Beschaffung der Fakten | Domäne aufrufen und in einer Transaktion speichern | Fachregeln ergänzen, Clientangaben als Fakten verwenden | N12C–N12E |
| Echte Spielintegration | Start, Ende, Abbruch und Neustart mit echten Engines | vorhandene Engine-Verträge benutzen | Engine-Verträge ändern | N12F |

Eine grüne Domänenprüfung belegt nur die Domäne. „Event nutzbar“ gilt erst nach N12F mit mindestens zwei echten Engines; das entspricht der Core-Abnahme aus Master §13.2.

## 4. Identitäten und Datenreferenzen

| Referenz | Bedeutung | Herkunft |
|---|---|---|
| `eventSeriesId` | Ein Event. Undurchsichtig, unveränderlich | Adapter (vorhandener Primärschlüssel) |
| `eventGameId` | Ein Programmpunkt. Bleibt beim Verschieben gleich; dasselbe Spiel darf mehrfach vorkommen | Adapter, nie aus Position oder Slug abgeleitet |
| `run` = `{ roomId, runIndex }` | Genau ein gestarteter Lauf | bestätigter Spielstart |
| `result` = `{ resultId, resultRevision }` | Genau eine Ergebnisfassung | `GameResultRecord` + `GameResultVersion` |
| `eventParticipantId`, `eventTeamId` | Person bzw. dauerhaftes Team im Event | später, N12D |

Verbindliche Folgerungen (**Entwurf**):

- Ein Programmpunkt bindet höchstens einen Lauf, ein Lauf gehört höchstens zu einem Programmpunkt. Innerhalb eines Events prüft das die Domäne, eventübergreifend muss es ein UNIQUE-Schlüssel in N12C sichern.
- Ein Rematch im selben Raum erzeugt einen neuen `runIndex`. Er ist nicht gebunden und zählt darum nicht.
- `Room.eventSeriesId` allein ordnet kein Ergebnis zu. Maßgeblich ist die Bindung des Laufs.
- Anzeigenamen, `normalizedName` und Raumcodes sind keine Identitäten.
- Löschen eines Raums löscht heute per Cascade seine Ergebnisse. Produktcode löscht keine Räume; N12C muss referenzierte Ergebnisse trotzdem schützen.

## 5. Zwei getrennte Snapshots

**Regel (§8.1):** Jedes Spiel hat einen eigenen GameConfigSnapshot, das Event einen eigenen EventConfigSnapshot.

| | GameConfigSnapshot | EventConfigSnapshot |
|---|---|---|
| Zustand | vorhanden (`GameConfigSnapshotSchema`) | neu |
| Gilt für | einen Lauf | das ganze Event |
| Festgelegt | beim Spielstart | beim Eventstart |
| Im Event | nur über `run` bzw. `resultId` auffindbar | im Eventzustand |
| Änderung | bestehende Regeln in `core/config.ts` | nach Eventstart keine |

**Entwurf:** Der Event-Snapshot enthält nur Regeln, die das jeweilige Paket wirklich auswertet. In N12B ist das allein der Reihenfolgemodus. Das Programm gehört nicht hinein: §8.1 erlaubt spontane Ergänzungen und das Verschieben ungestarteter Spiele, also ist die Spieleliste veränderlicher Zustand.

Punktregel, Tie-Regel, Teammodus, Roster-Modus und Sichtbarkeit kommen mit ihren Paketen als neue `schemaVersion` hinzu. Ein Snapshot ohne Punktregel bedeutet „nicht festgelegt“ und wird **nie** nachträglich als 5/3/1 gelesen. Damit das nicht zum Problem wird, dürfen echte Events erst angelegt werden, wenn N12E vorhanden ist.

## 6. Zustandsmodell

### 6.1 Event

```mermaid
stateDiagram-v2
  [*] --> SETUP
  SETUP --> ACTIVE: START_EVENT
  ACTIVE --> INTERMISSION: CLOSE_GAME
  INTERMISSION --> ACTIVE: PREPARE_GAME
  ACTIVE --> INTERMISSION: CANCEL_PREPARATION nach mindestens einem gespielten Spiel
  INTERMISSION --> RESULT_REVIEW: später, N12G
  RESULT_REVIEW --> FINALIZED: später, N12G
```

`SETUP`, `ACTIVE`, `INTERMISSION`, `RESULT_REVIEW` und `FINALIZED` sind die Statuswerte aus §8.12. `SUSPENDED` (§8.17) kommt mit N12F. N12B kennt nur die ersten drei und weist unbekannte Werte ab.

`GAME_FINALIZED → EVENT_INTERMISSION → NEXT_GAME_SETUP` aus §8.8 wird so abgebildet: finalisiertes Ergebnis übernehmen (`CLOSE_GAME`) → Event in `INTERMISSION` → `PREPARE_GAME`. Ein `GAME_END` ohne Finalisierung löst keine Intermission aus.

### 6.2 Programmpunkt

| Zustand | Bedeutung | Verschieben / Entfernen |
|---|---|---|
| `SCHEDULED` | geplant, nicht gestartet | ja |
| `SETUP` | als nächstes Spiel gewählt, Lauf noch nicht gebunden | erst nach `CANCEL_PREPARATION` |
| `ACTIVE` | an einen bestätigten Lauf gebunden | nein |
| `CLOSED` | abgeschlossen mit genau einem Ausgang | nein, endgültig |

Ausgänge (**Regel**, §8.11): `COMPLETED`, `ABORTED_WITH_VALID_RESULT`, `ABORTED_NO_RESULT`, `SKIPPED_BEFORE_START`. Gegenüber den Zustandsnamen in `technical-mapping.md` §1.2 ist nur Zustand und Ausgang getrennt: `CLOSED` + `COMPLETED` entspricht dort `FINALIZED`.

### 6.3 Reihenfolge

- `FIXED_ORDER`: Vorbereitet werden darf nur der erste Eintrag im Zustand `SCHEDULED`.
- `FLEXIBLE_ORDER`: Der Host wählt einen beliebigen Eintrag im Zustand `SCHEDULED`.
- Beide Modi erlauben Umplanen, solange ein Eintrag nicht gestartet ist (**Regel**, §8.1).
- Die Liste zeigt die Planung. Die tatsächliche Spielfolge steht getrennt in `playOrder`, vergeben beim Binden des Laufs.
- Wer wann überspringen darf, sagt der Master nicht (OF-09). N12B stellt nur den Übergang bereit.

### 6.4 Unveränderliche abgeschlossene Spiele

Ein geschlossener Eintrag behält `run`, Ergebnisreferenz mit Revision, Ausgang und `playOrder` für immer. Wird das Spielergebnis später per `RESULT_AMENDMENT` geändert, entsteht im Ergebnis-Core eine höhere Revision. Der Eintrag bleibt auf der gepinnten Revision, die Abweichung ist durch Vergleich erkennbar. Ob und wie sie auf Eventpunkte wirkt, regelt später N12G als eigene, nachvollziehbare Änderung (OF-08).

## 7. Versionen und Transaktionen

### 7.1 Versionen

| Zähler | Ebene | Regel |
|---|---|---|
| `eventStateVersion` | Event (§8.16) | jeder angenommene Command genau +1; Ablehnung ändert nichts |
| `Room.revision` / Spielzustand | Raum und Lauf | unverändert, im Bestand |
| `resultRevision` | Ergebnis | unverändert, im Bestand |
| `schemaVersion` | gespeicherte Form | unbekannte Version wird abgewiesen, nie umgedeutet |

Die Zähler sind nicht voneinander ableitbar. Ein Event-Command trägt immer `eventSeriesId` und `expectedVersion` aus der Absicht des Hosts; der Adapter darf sie nicht aus dem gerade geladenen Zustand auffüllen.

### 7.2 Grenzen des künftigen Adapters (N12C)

1. **Ein Commit:** Berechtigung prüfen, Zustand laden, Fakten lesen, Domäne aufrufen, mit CAS auf `eventStateVersion` speichern und Event-Receipt schreiben. Kein Teilzustand bei Abbruch.
2. **Eigener Event-Receipt** mit Schlüssel `(eventSeriesId, commandId)`. `CommandReceipt` und `assertCommandMutation` sind an einen Raum gebunden und bleiben unverändert.
3. **Fakten kommen vom Server.** Lauf, Status, Revision, `aborted` und `integrity` werden innerhalb derselben Transaktion aus der Datenbank gelesen. Clientangaben sind höchstens eine Auswahl.
4. **Lesepfad:** `readGameResult` nutzt den globalen Prisma-Client. Weil SQLite hier mit einer einzigen Verbindung läuft (`apps/server/src/persistence/sqliteUrl.ts`), würde ein Aufruf innerhalb einer Transaktion auf die eigene Verbindung warten. N12C braucht einen Lesepfad mit `tx`.
5. **Zeitpunkte:** Die Domäne kennt keine Uhr. Zeitstempel für History ergänzt der Adapter.

### 7.3 Zwei Commits zwischen Spiel und Event

Das Spielergebnis wird unabhängig vom Event finalisiert. Ein Absturz zwischen Finalisierung und Eventübernahme ist deshalb möglich und muss harmlos sein:

- Die Übernahme ist wiederholbar. Ist der Programmpunkt schon geschlossen, ändert ein zweiter Versuch nichts.
- Beim Neustart findet ein Abgleich Einträge in `ACTIVE`, deren Lauf bereits ein finalisiertes Ergebnis hat, und bietet die Übernahme an. Bei `aborted` entscheidet weiterhin der Host über den Ausgang.
- Beim Start gilt dasselbe umgekehrt: Zwischen bestätigtem Spielstart und `BIND_RUN` darf kein Lauf verloren gehen. N12C reserviert dafür Raum und nächsten `runIndex` für den `eventGameId`, bevor das Spiel startet. Solange die Reservierung offen ist, ist `CANCEL_PREPARATION` gesperrt, damit ein bereits startendes Spiel nicht verwaist. Scheitert der Start, wird sie freigegeben.

## 8. Einordnung der Punkteregeln

N12B berechnet keine Eventpunkte. Die folgenden Regeln sind festgehalten, damit N12E sie nicht neu erfindet.

| Regel | Stand |
|---|---|
| Platz 1 = 5, Platz 2 = 3, Platz 3 = 1, nicht definierte Plätze = 0 | **Regel** §8.3; Default, vom Host konfigurierbar |
| Gleichstand: Durchschnitt der betroffenen Platzpunkte | **Regel** §8.4; Default |
| `SAME_POINTS` als Alternative | **Regel** §8.4, dass es sie gibt. Welche Punkte alle bekommen und wie es beim nächsten Platz weitergeht, ist **offen** (OF-05) |
| Dezimale Eventpunkte | RUT-07 |
| Summe als Gesamtwertung | **Regel** §8.5; Default |

Durchschnitt für eine Gruppe von `k` Teilnehmern auf Rang `r`: Summe der Punkte der Plätze `r` bis `r + k − 1`, geteilt durch `k`.

| Ränge | Rechnung mit 5/3/1 | Eventpunkte |
|---|---|---|
| 1, 2, 3, 4 | — | 5, 3, 1, 0 |
| 1, 1, 3 | (5 + 3) / 2 | 4, 4, 1 |
| 1, 2, 2, 4 | (3 + 1) / 2 | 5, 2, 2, 0 |
| 1, 2, 3, 3 | (1 + 0) / 2 | 5, 3, 0,5, 0,5 |
| 1, 2, 2, 2 | (3 + 1 + 0) / 3 | 5, 3 × 4/3 |

Der letzte Fall ist periodisch. Speicherform, Rundung und Anzeige sind offen (OF-05).

Weitere Grenzen für N12E:

- Eingabe ist der `rank` aus der gepinnten Ergebnisrevision, nie der Spielscore und nie `resolveTie`. Spielpunkte und Eventpunkte bleiben getrennt.
- Teamspiel: Jedes Mitglied erhält die vollen Team-Eventpunkte (**Regel**, §8.3). Welche Mitgliedschaft bei einem Wechsel während des Laufs zählt, ist offen (OF-07).
- Idempotenzschlüssel: ein Datensatz je `(eventGameId, eventParticipantId, resultRevision)` und höchstens eine wirksame Fassung je `(eventGameId, eventParticipantId)`.
- Kein Datensatz ist etwas anderes als 0 Punkte. Übersprungene oder ohne Ergebnis abgebrochene Spiele erzeugen keinen Datensatz.

## 9. Schnittstellen für spätere Pakete

Nur die Anschlussstellen, keine Implementierung.

| Thema | Anschluss an die Grundlage | Paket |
|---|---|---|
| Event-Teilnehmer | Eigene `eventParticipantId`; je Programmpunkt eine Zuordnung `participationId → eventParticipantId`, vor Spielbeginn vom Server festgelegt. Status `PARTICIPATING`, `BENCHED`, `OPTED_OUT`, `UNAVAILABLE` ist weder Raumzulassung noch N6-Status | N12D |
| Event-Teams | `eventTeamId` nur bei `FORTLAUFENDE_TEAMS` dauerhaft; sonst neue Instanz je Programmpunkt. Zuordnung `teamId → eventTeamId` je Programmpunkt | N12D |
| Punkte und Rangliste | Liest nur `CLOSED` mit `COMPLETED` oder `ABORTED_WITH_VALID_RESULT` und die gepinnte Revision | N12E |
| Wiederanlauf | Event strikt laden, laufendes Spiel über den vorhandenen Recovery-Core, danach Abgleich nach 7.3 | N12C, N12F |
| Suspend | `SUSPENDED` merkt sich die vorherige Phase. Bei laufendem Spiel erst nach Finalisieren, recoverbarer Pause oder Abbruch (**Regel**, §8.17) | N12F |
| Finalisierung | Einstieg nur ohne Eintrag in `SETUP` oder `ACTIVE`; offene geplante Einträge vorher übersprungen oder entfernt. Danach Änderungen nur über `EVENT_RESULT_AMENDMENT` | N12G |
| Rollenansichten | Eigene Projektion mit ausdrücklicher Freigabe, ohne Standardwert (Muster N5–N11) | N12H |

**Rollenprojektionen (Entwurf für N12H):**

| Rolle | Sieht | Sieht nicht |
|---|---|---|
| Host | Programm, Zustand, Ausgänge, erlaubte Aktionen, Abweichung von einer neueren Ergebnisrevision | Spielgeheimnisse allein aufgrund der Event-Rolle; die Regeln des Spiels gelten weiter |
| Player | Fortschritt, eigene Teilnahme, freigegebenen Stand | fremde interne IDs, Raumcodes kommender Spiele, Setup-Inhalte, Abbruchgründe |
| Viewer | freigegebenen Fortschritt und Stand | wie Player, zusätzlich keine persönliche Sicht |
| Display | dieselbe öffentliche Sicht für große Bildschirme | alles nicht öffentlich Freigegebene, jede Aktion |

Ein Stand vor der Finalisierung trägt immer die Kennzeichnung `ZWISCHENSTAND` (§8.10). Bei der Sichtbarkeit „nur Intermission“ oder „nur final“ wird der Stand serverseitig weggelassen, nicht nur in der Oberfläche verborgen. Rejoin-Token, `guestKeyHash` und Sitzungsdaten stehen in keiner Eventansicht.

## 10. Abwärtskompatibilität

- Räume ohne Event verhalten sich unverändert. Das Event ist ein zusätzlicher Aufrufer, kein Pflichtschritt.
- `Room.eventSeriesId` bleibt nullable und im Vertrag wie bisher.
- `EventSeries.status` und `eventType` werden nicht umgedeutet. N12C legt den neuen Zustand in eigenen Feldern oder Tabellen ab und legt ausdrücklich fest, was mit eventuell vorhandenen Altzeilen geschieht. Eine Altzeile ohne neuen Zustand ist kein startbares Event.
- Alte Läufe und `legacy`-Ergebnisse werden nicht rückwirkend zu Events zusammengefasst.
- Unverändert bleiben: Engine-Verträge, `GameHandle`, Ergebnis-Core, `CommandReceipt`, Raum-Commands, Rollen und bestehende Socket-Ereignisse.

## 11. Paketfolge

Vorschlag. Jedes Paket braucht einen eigenen freigegebenen Auftrag, höchstens eine Migration und einen eigenen PR. Zusammen entsprechen sie dem im Bestand als PR38 geplanten Umfang, mit Teilen aus PR20 (Display) und PR40 (Statistik).

| Paket | Inhalt | Hängt ab von | Vorher zu klären |
|---|---|---|---|
| **N12B** | Reine Domäne: Identität, Reihenfolge, Event-Snapshot, Programmpunkte, Intermission | N12A | — |
| N12C | Persistenz, Migration, Event-Receipt, Reservierung, Wiederanlauf-Abgleich | N12B | OF-01, OF-02 |
| N12D | Teilnehmer und Teams, Roster-Modi, Zuordnung je Spiel | N12C | OF-06, OF-07 |
| N12E | Eventpunkte, Tie-Regel, Summe, interne Rangliste | N12D | OF-05, OF-07, OF-08 |
| N12F | Anbindung echter Spiele, Intermission-Ablauf, Suspend, Neustart | N12E | OF-03, OF-04, OF-09 |
| N12G | Eventabschluss und Event-Amendment | N12F | OF-08, OF-10 |
| N12H | Rollenansichten und Host-Oberfläche | N12G | Sichtbarkeitsvorgabe |
| N12I | Event-Presets, Duplizieren | N12H | — |
| N12J | History, Statistik, Recap, Siegerehrung, Achievements | N12H | — |
| N12K | Optionale Wertung: Best-N, Gewichtung, Mindestspiele, Aussetzen, Bonus, Joker | N12E, N12G | DEC-EVT-01 |

Einfache Host-Testwege dürfen in N12F entstehen; öffentlich nutzbar wird das Event erst mit N12H.

## 12. N12B: kleinste nächste Implementierung

### 12.1 Erlaubte Dateien

| Datei | Zweck |
|---|---|
| `apps/server/src/games/core/eventSeries.ts` | neu: Schemas, Übergänge, Fehlerklasse |
| `apps/server/src/games/core/eventSeries.test.ts` | neu: Domänentests |
| `docs/implementation/n12-event-foundation/handoff.md` | neu: Übergabe mit tatsächlichen Testergebnissen |

Sonst nichts. Ein Vertrag in `packages/shared` und Einträge in `core/errors.ts` (`PUBLIC_CODES`) sind erst nötig, wenn ein Client oder Command die Funktion aufruft; sie gehören zu N12C bzw. N12H. Dadurch braucht N12B auch keine Änderung an einer `package.json`, die der QA03-Dateifilter (`scripts/qa03.mjs`, `validateFiles`) ohnehin ablehnt.

### 12.2 Zustand

Beschreibende Form, keine fertige API:

```ts
type EventGame = {
  eventGameId: string;
  gameSlug: string;                         // kanonisch, siehe resolveCanonicalSlug
  state: 'SCHEDULED' | 'SETUP' | 'ACTIVE' | 'CLOSED';
  playOrder: number | null;                 // ab 1, vergeben bei BIND_RUN
  run: { roomId: string; runIndex: number; engineVersion: number } | null;
  outcome: 'COMPLETED' | 'ABORTED_WITH_VALID_RESULT' | 'ABORTED_NO_RESULT'
    | 'SKIPPED_BEFORE_START' | null;
  result: { resultId: string; resultRevision: number } | null;
};

type EventSeriesState = {
  kind: 'EVENT_SERIES';
  schemaVersion: 1;
  eventSeriesId: string;
  eventStateVersion: number;                // beginnt bei 1
  phase: 'SETUP' | 'ACTIVE' | 'INTERMISSION';
  orderMode: 'FIXED_ORDER' | 'FLEXIBLE_ORDER';
  config: { schemaVersion: 1; orderMode: 'FIXED_ORDER' | 'FLEXIBLE_ORDER' } | null;
  games: EventGame[];
};

// Vom Adapter in der Transaktion gelesen, nie vom Client übernommen:
type RunFact = { roomId: string; runIndex: number; gameSlug: string; engineVersion: number };
type ResultFact = RunFact & {
  resultId: string; resultRevision: number;
  status: 'GAME_END' | 'RESULT_REVIEW' | 'FINALIZED';
  aborted: boolean; integrity: 'VERIFIED' | 'REVIEW_REQUIRED';
};
```

`orderMode` hat keinen Standardwert, weil der Master keinen nennt. Der aktuelle Programmpunkt wird aus der Liste abgeleitet und nicht doppelt gespeichert.

### 12.3 Übergänge

Jeder Command trägt `eventSeriesId` und `expectedVersion`. Erfolg erhöht `eventStateVersion` um 1 und liefert einen neuen Zustand; die Eingabe bleibt unverändert.

| Command | Vorbedingung | Wirkung |
|---|---|---|
| *(Anlegen)* | gültige `eventSeriesId`, `orderMode` angegeben | `SETUP`, Version 1, leeres Programm |
| `ADD_GAME` | ID neu im Event, Slug bekannt und kanonisch | Eintrag `SCHEDULED` am Ende |
| `REMOVE_GAME` | Eintrag `SCHEDULED` | Eintrag entfällt |
| `REORDER_GAMES` | Liste enthält genau alle `SCHEDULED`-IDs | nur deren Plätze werden untereinander neu belegt |
| `START_EVENT` | Phase `SETUP`; leeres Programm erlaubt (spontanes Event, §8.1) | `ACTIVE`, `config` festgelegt |
| `PREPARE_GAME` | Event gestartet, kein Eintrag in `SETUP` oder `ACTIVE`, Reihenfolge eingehalten | Eintrag `SETUP`, Event `ACTIVE` |
| `CANCEL_PREPARATION` | Eintrag `SETUP` | Eintrag `SCHEDULED`; Event `INTERMISSION`, falls schon ein Spiel gespielt wurde, sonst `ACTIVE` |
| `BIND_RUN` | Eintrag `SETUP`, `RunFact` mit gleichem Slug, Lauf im Event noch nicht gebunden | Eintrag `ACTIVE`, `run` und `playOrder` gesetzt |
| `CLOSE_GAME` | Eintrag `ACTIVE`, `ResultFact` passt, siehe unten | Eintrag `CLOSED`, Event `INTERMISSION` |
| `SKIP_GAME` | Event gestartet, Eintrag `SCHEDULED` | Eintrag `CLOSED` mit `SKIPPED_BEFORE_START`; Phase unverändert |

Erlaubte Ausgänge bei `CLOSE_GAME`. Verlangt sind immer `status: FINALIZED` und `integrity: VERIFIED`:

| `aborted` | Erlaubter Ausgang | Ergebnisreferenz |
|---|---|---|
| `false` | nur `COMPLETED` | gepinnt |
| `true` | `ABORTED_WITH_VALID_RESULT`, ausdrückliche Host-Entscheidung | gepinnt |
| `true` | `ABORTED_NO_RESULT`, ausdrückliche Host-Entscheidung | `null` |

Der Ausgang wird immer mitgegeben und nie aus `aborted` geraten. Läufe, die nie finalisiert werden können, bleiben in N12B bewusst `ACTIVE`; den fachlichen Ausweg klären OF-03 und OF-04.

### 12.4 Prüfreihenfolge und Fehlerfälle

Reihenfolge: gespeicherter Zustand → Commandform → Event-ID → Version → Eintrag vorhanden → Eintragszustand → Phase → Reihenfolge → Fakten → freier Versionsschritt. Fehler enthalten nur den Code, keine Eingabewerte.

| Code | Fall |
|---|---|
| `EVENT_SERIES_STATE_INVALID` | gespeicherter Zustand verletzt Schema oder Invariante; wird nie repariert |
| `EVENT_SERIES_COMMAND_INVALID` | unbekannter Command, fehlendes, falsches oder zusätzliches Feld, unbekannter Slug |
| `EVENT_SERIES_SCOPE_MISMATCH` | Command gehört zu einem anderen Event |
| `EVENT_SERIES_VERSION_STALE` | `expectedVersion` weicht ab, höher oder niedriger |
| `EVENT_SERIES_VERSION_EXHAUSTED` | nächster Schritt wäre keine sichere Ganzzahl |
| `EVENT_SERIES_GAME_UNKNOWN` | `eventGameId` nicht im Programm |
| `EVENT_SERIES_GAME_DUPLICATE` | `eventGameId` bereits vorhanden |
| `EVENT_SERIES_GAME_LOCKED` | Eintrag ist nicht im verlangten Zustand, zum Beispiel gestartet oder geschlossen |
| `EVENT_SERIES_PHASE_INVALID` | Phase erlaubt den Command nicht oder ein anderes Spiel ist aktuell |
| `EVENT_SERIES_ORDER_INVALID` | nicht der nächste Eintrag bei `FIXED_ORDER` oder unvollständige Umsortierung |
| `EVENT_SERIES_RUN_MISMATCH` | Raum, Lauf, Slug oder Engineversion passt nicht zur Bindung |
| `EVENT_SERIES_RUN_ALREADY_BOUND` | Lauf gehört schon zu einem anderen Eintrag |
| `EVENT_SERIES_RESULT_NOT_FINAL` | Status ist nicht `FINALIZED` |
| `EVENT_SERIES_RESULT_UNVERIFIED` | `integrity` ist nicht `VERIFIED` |
| `EVENT_SERIES_OUTCOME_MISMATCH` | Ausgang fehlt oder widerspricht `aborted` |

### 12.5 Invarianten

Sie gelten nach jedem Übergang und werden beim Laden vollständig geprüft.

1. `eventGameId` ist eindeutig, ebenso jedes Paar `(roomId, runIndex)` und jede `resultId`.
2. Höchstens ein Eintrag ist in `SETUP` oder `ACTIVE`.
3. `SCHEDULED` und `SETUP`: `run`, `playOrder`, `outcome` und `result` sind `null`.
4. `ACTIVE`: `run` und `playOrder` gesetzt, `outcome` und `result` sind `null`.
5. `CLOSED`: `outcome` gesetzt. Nur `SKIPPED_BEFORE_START` hat weder `run` noch `playOrder`. Nur `COMPLETED` und `ABORTED_WITH_VALID_RESULT` haben ein `result`.
6. `playOrder` ist lückenlos 1 bis n; ein Eintrag in `ACTIVE` trägt den höchsten Wert.
7. Phase `SETUP`: `config` ist `null`, alle Einträge sind `SCHEDULED`. Danach ist `config` gesetzt und `config.orderMode` gleich `orderMode`.
8. Phase `INTERMISSION`: kein aktueller Eintrag und mindestens ein gespielter, geschlossener Eintrag.
9. Phase `ACTIVE`: Entweder gibt es einen aktuellen Eintrag, oder es wurde noch kein Spiel gespielt.
10. Bei `FIXED_ORDER` steht vor einem aktuellen Eintrag kein `SCHEDULED`-Eintrag.
11. Kein Command verändert einen Eintrag in `CLOSED` oder `config`.

Invariante 11 gilt zwischen zwei Zuständen und ist beim Laden allein nicht erkennbar. N12C sichert sie zusätzlich dadurch, dass nur die Domäne den Zustand schreibt.

### 12.6 Testplan

**Geplant, nicht ausgeführt.** Ausgangslage `E0`: Event `ev-1`, `FIXED_ORDER`, Version 1, danach `ADD_GAME` für `g1` (`wissensduell`), `g2` (`jeopardy`) und `g3` (`wer-ist-das`) → Version 4. `F(raum, lauf, slug)` ist ein `ResultFact` mit Engineversion 1, `resultId: r-<raum>-<lauf>`, Revision 3, `FINALIZED`, `aborted: false`, `VERIFIED`. Die Engineversion 1 ist ein frei gewählter Testwert.

Positivfälle:

| Nr. | Eingabe | Erwartung |
|---|---|---|
| P1 | `E0`, `START_EVENT` | Phase `ACTIVE`, `config.orderMode = FIXED_ORDER`, Version 5 |
| P2 | P1, dann `PREPARE_GAME g1`, `BIND_RUN (room-a, 1)`, `CLOSE_GAME COMPLETED` mit `F(room-a, 1, wissensduell)` | Version 8, `INTERMISSION`, `g1` `CLOSED`, `playOrder 1`, Ergebnis `r-room-a-1` Revision 3 |
| P3 | P2, dann `g2` mit Lauf `(room-a, 2)` vollständig | Version 11, `playOrder 2`, `g1` tief gleich zu P2 (derselbe Raum mit neuem Lauf ist zulässig) |
| P4 | `E0` mit `FLEXIBLE_ORDER`, starten, `PREPARE_GAME g3` | `g3` in `SETUP`, Listenfolge unverändert |
| P5 | P2, dann `REORDER_GAMES [g3, g2]` | Liste `g1, g3, g2`; `PREPARE_GAME g3` gelingt |
| P6 | P1, `PREPARE_GAME g1`, `CANCEL_PREPARATION g1` | `g1` `SCHEDULED`, Phase `ACTIVE`, Version 7 |
| P7 | P2, `PREPARE_GAME g2`, `CANCEL_PREPARATION g2` | Phase wieder `INTERMISSION` |
| P8 | P1, `SKIP_GAME g1`, `PREPARE_GAME g2` | `g1` übersprungen ohne `run` und `playOrder`; `g2` in `SETUP` |
| P9 | gebundenes `g1`, `F` mit `aborted: true`, Ausgang `ABORTED_WITH_VALID_RESULT` | geschlossen mit Ergebnisreferenz |
| P10 | wie P9 mit `ABORTED_NO_RESULT` | geschlossen, `result: null`, `run` bleibt erhalten |
| P11 | leeres Event starten, danach `ADD_GAME g1`, `PREPARE_GAME g1` | spontanes Spiel vorbereitet |
| P12 | Zustand aus P2 als JSON speichern, laden, mit P3 fortsetzen | identischer Endzustand wie ohne Unterbrechung |

Negativfälle. Erwartet wird jeweils der Code **und** ein unveränderter Eingabezustand:

| Nr. | Eingabe | Erwartung |
|---|---|---|
| N1 | P1, `PREPARE_GAME g2` | `ORDER_INVALID` |
| N2 | P2, `CLOSE_GAME g1` erneut mit aktueller Version | `GAME_LOCKED` |
| N3 | P2, derselbe Command aus P2 mit `expectedVersion 7` | `VERSION_STALE` |
| N4 | P2, `REMOVE_GAME g1` | `GAME_LOCKED` |
| N5 | P2, `REORDER_GAMES [g1, g2, g3]` | `ORDER_INVALID` (enthält ein geschlossenes Spiel) |
| N6 | gebundenes `g1` `(room-a, 1)`, Ergebnis `F(room-b, 1, wissensduell)` | `RUN_MISMATCH` |
| N7 | gebundenes `g1` `(room-a, 1)`, Ergebnis `F(room-a, 2, wissensduell)` (Rematch) | `RUN_MISMATCH` |
| N8 | P2, `g2` vorbereiten, `BIND_RUN` mit `(room-a, 1)` und Slug `jeopardy` | `RUN_ALREADY_BOUND` |
| N9 | Ergebnis mit `status: RESULT_REVIEW` | `RESULT_NOT_FINAL` |
| N10 | Ergebnis mit `integrity: REVIEW_REQUIRED` | `RESULT_UNVERIFIED` |
| N11 | `aborted: true` mit Ausgang `COMPLETED` | `OUTCOME_MISMATCH` |
| N12 | `aborted: false` mit Ausgang `ABORTED_NO_RESULT` | `OUTCOME_MISMATCH` |
| N13 | Command für `ev-2` mit passender Versionsnummer | `SCOPE_MISMATCH` |
| N14 | `g1` in `SETUP`, `PREPARE_GAME g2` | `PHASE_INVALID` |
| N15 | `g1` in `ACTIVE`, `SKIP_GAME g1` | `GAME_LOCKED` |
| N16 | Anlegen ohne `orderMode` | `COMMAND_INVALID` |
| N17 | Version `Number.MAX_SAFE_INTEGER`, gültiger Command | `VERSION_EXHAUSTED` |
| N18 | Phase `SETUP`, `PREPARE_GAME g1` | `PHASE_INVALID` |

Die Codes stehen ohne das Präfix `EVENT_SERIES_`. N8 legt fest, dass eine bestehende Bindung vor dem Slug geprüft wird.

Beschädigte Zustände, je ein Fall pro Invariante 1 bis 10, erwarten `STATE_INVALID`. Beispiele: zwei Einträge in `ACTIVE`; `COMPLETED` ohne `result`; `playOrder` 1 und 3; `INTERMISSION` ohne gespieltes Spiel; unbekannte `schemaVersion`; Phase `FINALIZED`; zusätzliches Feld. Dazu je eine unbeschädigte Gegenprobe.

Zusätzlich eine Eigenschaftsprüfung mit festem Startwert: zufällige Commandfolgen ausführen und nach jedem Schritt Invarianten 1 bis 11 sowie die Versionszählung prüfen.

**Abnahme N12B:** Tests grün, Typecheck und Lint ohne neue Meldung, nur die drei Dateien geändert, Übergabe nennt tatsächliche Ergebnisse und weiterhin null echte Spielverbraucher.

## 13. Offene Fragen

Keine davon blockiert N12B. Die Spalte „Spätestens vor“ nennt das Paket, das ohne Antwort nicht beginnen soll.

| Nr. | Frage | Warum offen | Spätestens vor |
|---|---|---|---|
| OF-01 | Wem gehört ein Event? Was gilt bei Host-Wechsel und Co-Host? | `EventSeries` hat keinen Besitzer, `Room.hostUserId` ist je Raum übertragbar, ein Event-Recht fehlt | N12C |
| OF-02 | Läuft ein Event in einem Raum mit mehreren Läufen, in mehreren Räumen oder beidem? | Der Entwurf trägt beides; Reservierung und Teilnehmerweg hängen davon ab | N12C |
| OF-03 | Was geschieht mit Spielen, deren Ergebnis `REVIEW_REQUIRED` bleibt? | Der Ergebnis-Core kann sie nicht finalisieren; der Eintrag bliebe offen | N12F |
| OF-04 | Was gilt, wenn der Raum vor der Finalisierung geschlossen wurde? | Danach ist jede Ergebnisaktion verboten | N12F |
| OF-05 | Bedeutung von `SAME_POINTS`; Speicherung, Rundung und Anzeige periodischer Durchschnitte | Der Master nennt nur den Namen und das Beispiel 4 | N12E |
| OF-06 | Wie wird ein Gast in einem anderen Raum als dieselbe Person erkannt? | Namen scheiden aus. `rejoinToken` gilt je Raum, `guestKeyHash` ist an den Browser gebunden und kein bestätigter Identitätsnachweis | N12D |
| OF-07 | Welche Teammitgliedschaft zählt bei einem Wechsel im laufenden Spiel? | Das Ergebnis speichert das Team am Spielende, der Punkteverlauf das Team der jeweiligen Buchung | N12E |
| OF-08 | Wirkt ein Ergebnis-Amendment vor dem Eventabschluss automatisch auf Eventpunkte oder erst nach Bestätigung? | Master nennt nur die Zeit nach der Finalisierung; `technical-mapping.md` §1.2 verlangt eine konsistente Nachkorrektur | N12E |
| OF-09 | Darf bei `FIXED_ORDER` jederzeit und jedes geplante Spiel übersprungen werden? | §8.11 kennt den Ausgang, nicht die Berechtigung | N12F |
| OF-10 | Wie zählen übersprungene, abgebrochene und Bonusspiele im Fortschritt? | §8.12 nennt nur die Feldnamen | N12G |
| DEC-EVT-01 | Details zu Bonus-Spielen und Joker | Vorschlag und Alternative im Register, nicht bestätigt | N12K |

## 14. Risiken

| Risiko | Schutz im Entwurf | Nachweis |
|---|---|---|
| Doppelzählung | Lauf und Ergebnis je Event eindeutig; später UNIQUE über alle Events und Punkteschlüssel aus Abschnitt 8 | N2, N8; N12C: gleicher Lauf in zwei Events; N12E: Übernahme zweimal |
| Fremdes Ergebnis | Abgleich von Raum, Lauf, Slug und Engineversion gegen die Bindung | N6 |
| Veraltetes oder Rematch-Ergebnis | gebundener `runIndex`, erwartete Eventversion | N3, N7 |
| Nachträgliche Ergebnisänderung | gepinnte Revision, sichtbare Abweichung, keine stille Neuberechnung | N12E/N12G: Amendment nach Übernahme, Eintrag bleibt gleich |
| Falsche Person durch gleichen Namen | nur IDs, kein Namensvergleich | N12D: zwei Teilnehmer mit gleichem Namen; dieselbe Person mit geändertem Namen |
| Rejoin | `TOKEN_ROTATE` behält die Teilnahme. Nach Verlassen oder Kick entsteht eine neue Teilnahme; sie erhält nicht automatisch die alte Eventidentität (§8.6: Ersatz ist eine neue Identität) | N12D: beide Wege getrennt |
| Zu viel Einblick für Host, Player, Viewer, Display | serverseitige Projektion ohne Standardfreigabe | N12H: Suche nach verbotenen Feldern je Rolle |
| Abbruch als Niederlage gewertet | eigener Ausgang, kein Punktedatensatz ohne gültiges Ergebnis | P10, N11, N12 |
| Neustart zwischen zwei Commits | wiederholbare Übernahme, Reservierung vor Spielstart, strikte Ladeprüfung | P12; N12C: Abbruch an jeder Commitgrenze |
| Parallele Events | Event-ID in jeder Absicht, eigene Version je Event, kein globaler „aktueller“ Zustand | N13; N12C: zwei Events gleichzeitig, gleicher Raum in zweitem Event abgewiesen |
| Gleichzeitige Host-Aktionen | CAS auf `eventStateVersion`, genau eine gewinnt | N12C: zwei Commands mit gleicher Version |
| Raumlöschung entfernt Ergebnis | Schutz referenzierter Ergebnisse | N12C: Löschversuch schlägt fehl |

## 15. Anforderungsmatrix

„Fehlt“ bedeutet: keine Event-Umsetzung am Basisstand. Der Verweis nennt das nächstliegende geprüfte Symbol. Die Abnahmeidee ersetzt nicht die Einzelabnahmen `-Axx` in `requirements-matrix.md`; diese bleiben maßgeblich.

| Anforderung | Ist-Stand | Geprüfte Datei / Symbol | Paket | Abnahmeidee |
|---|---|---|---|---|
| MR-08-01-01 EventSeries | Fehlt; ungenutzte Tabelle, Spielsnapshot vorhanden | `prisma/schema.prisma` `EventSeries`; `core/config.ts` `persistConfigSnapshot` | N12B, N12C, N12F | P1–P5, N1, N4; danach zwei echte Spiele mit je eigenem Snapshot in einem Event |
| MR-08-02-01 Teammodi | Fehlt; Teams nur je Raum | `prisma/schema.prisma` `RoomTeam`; `shared/index.ts` `RoomPolicySchema` | N12D | Je Modus zwei Spiele: gleiche bzw. neue Teaminstanz, `eventParticipantId` bleibt gleich |
| MR-08-03-01 Eventpunkte | Fehlt; nur Spielpunkte und Ränge | `core/results.ts` `StoredGameResultSchema`; `core/roundFlow.ts` `rankScores` | N12E | Ränge 1–4 ergeben 5/3/1/0; eigene Hosttabelle wirkt; Teammitglieder je volle Punkte; Spielscore unverändert |
| MR-08-04-01 Tie bei Eventpunkten | Fehlt; `resolveTie` regelt nur Spielsieger | `core/tie.ts` `resolveTie` | N12E | Ränge 1, 1, 3 ergeben 4, 4, 1; `SAME_POINTS` erst nach OF-05 |
| MR-08-05-01 Gesamtwertung | Fehlt | `prisma/schema.prisma` (kein Eventpunktemodell) | N12E (Summe), N12K (Optionen) | 5 + 0,5 + 3 = 8,5; Best 2 aus drei Spielen = 8; Quelldaten bleiben erhalten |
| MR-08-06-01 Event-Teilnehmer | Fehlt; Teilnahme nur je Raum | `prisma/schema.prisma` `Participation`; `rooms/core.ts` `joinPlayer` | N12D | Late Join erhält für frühere Spiele nichts; Leaver behält Punkte; Ersatz bekommt neue ID; drei Roster-Modi |
| MR-08-07-01 Teamhistorie | Teilgrundlage; Mitgliedschaft je Lauf und Team im Ergebnis | `prisma/schema.prisma` `TeamMembership`; `core/results.ts` `StoredGameResultSchema` | N12D, N12E | Teamwechsel vor Spiel 2 ändert Spiel 1 nicht; Teamsumme nur bei gleicher `eventTeamId` |
| MR-08-08-01 Intermission | Fehlt; gleichnamige Raumphase ist ungenutzt | `rooms/core.ts` `boundaryPhases`; `core/resultCommands.ts` `mutateResult` | N12B (Phase), N12F (Ablauf), N12H (Anzeige) | `GAME_END` allein löst nichts aus; nach `FINALIZED` Intermission, danach nächstes Setup |
| MR-08-09-01 Event-Finalisierung | Fehlt; nur Ergebnisfinalisierung je Spiel | `shared/index.ts` `ResultLifecycleSchema`; `core/resultCommands.ts` `mutateResult` | N12G | Abschluss mit laufendem Spiel abgelehnt; Änderung danach nur als `EVENT_RESULT_AMENDMENT` |
| MR-08-10-01 EventLeaderboard | Fehlt; nur Rangliste je Spiel | `core/results.ts` `publicResultView`; `shared/index.ts` `PublicResultViewSchema` | N12E (Berechnung), N12H (Anzeige) | `ZWISCHENSTAND` bis zum Abschluss; je Sichtbarkeitsmodus fehlen gesperrte Daten in der Serverantwort |
| MR-08-11-01 Abgebrochen / übersprungen | Teilgrundlage; `aborted` im Spielergebnis | `core/resultBuilders.ts`; `core/resultCommands.ts` `mutateResult` | N12B, N12F | P8–P10, N11, N12; kein Punktedatensatz nach technischem Abbruch ohne gültiges Ergebnis |
| MR-08-12-01 Event Progress | Fehlt; Status der Tabelle weicht ab | `prisma/schema.prisma` `EventSeries.status` | N12B (Phasen), N12G, N12H (Zähler) | Zähler aus der Programmliste abgeleitet; Regel für Übersprungene nach OF-10 |
| MR-08-13-01 Event Presets | Fehlt; nur Spiel- und Raumvorlagen | `prisma/schema.prisma` `SetupBlueprint` | N12I | System- und Hostvorlage erzeugen einen Entwurf; spätere Vorlagenänderung lässt das Event unverändert |
| MR-08-14-01 History / Statistics | Fehlt; nur Historie je Raum | `prisma/schema.prisma` `RoomRun`, `GameResultRecord` | N12J | Aggregat verweist auf Ergebnisse und enthält keine kopierten Spieldetails |
| MR-08-15-01 Achievements | Fehlt | `prisma/schema.prisma` (kein Modell) | N12J | Abschaltbar; Rangliste mit und ohne Achievements identisch; nur gespeicherte Daten als Quelle |
| MR-08-16-01 Event Recovery | Fehlt; Recovery für das einzelne Spiel vorhanden | `core/recovery.ts` `validateActiveGames`, `ensureGameStateSafe` | N12B (Version, Ladeprüfung), N12C, N12F | P12; Neustart in Setup, Spiel und Intermission; keine doppelte Übernahme |
| MR-08-17-01 Suspend Event | Fehlt; Pause nur je Spiel | `shared/index.ts` `RunPhase`; `core/recoveryCommands.ts` | N12F | Suspend bei laufendem Spiel abgelehnt; Fortsetzen nach Prozessneustart in derselben Phase |
| MR-08-18-01 Required / Bonus | Fehlt | `prisma/schema.prisma` (kein Eventspielmodell); DEC-EVT-01 | N12K | Übersprungenes Bonusspiel verhindert den Abschluss nicht; dekoratives Bonusspiel gibt keine Punkte |
| MR-08-19-01 Joker / Multiplikator | Fehlt | `shared/index.ts` `GAME_PERMISSIONS` (keine Event-Aktion); DEC-EVT-01 | N12K | Ohne Aktivierung wirkungslos; nach Start nicht rücknehmbar; Abbruch ohne gültiges Ergebnis gibt ihn frei |
| MR-08-20-01 Aussetzen | Fehlt; N6-Status meint etwas anderes | `shared/participation.ts`; `prisma/schema.prisma` `Participation.admission` | N12D (Status), N12K (Wertung) | `BENCHED` erzeugt keinen Punktedatensatz und kein schlechtestes Ergebnis |
| MR-08-21-01 Mindestspiele | Fehlt | `core/roundFlow.ts` `rankScores` (kein Mindestwert) | N12K | Bei Minimum 3 und zwei Spielen: Punkte sichtbar, Platzierung `UNRANKED` |
| MR-08-22-01 Siegerehrung | Fehlt; Ergebnisansicht nur je Spiel | `shared/index.ts` `PublicResultViewSchema`; `prisma/schema.prisma` `DisplaySession` | N12J | Podium entspricht der finalisierten Rangliste, auch bei Gleichstand; Display ohne interne Daten |
| MR-08-23-01 Event Recap | Fehlt; Spieldetails sind lesbar | `core/results.ts` `readGameResult` | N12J | Zweimaliges Erzeugen liefert dasselbe; keine zusätzliche Datenkopie |
| MR-08-24-01 Duplizieren | Fehlt | `prisma/schema.prisma` `EventSeries` | N12I | Kopie hat neue IDs und Regeln der Vorlage, aber keine Läufe, Ergebnisse, Punkte, Sitzungen oder Rejoin-Daten |

## 16. Grenzen dieses Nachweises

- Gelesen und per Suche geprüft wurden die genannten Dateien und Symbole am Basisstand. Es lief weder ein Test noch die Anwendung.
- Die Aussagen „kein Produktcode schreibt …“ beruhen auf einer Suche in `apps` und `packages`, nicht auf einer Laufzeitmessung.
- Typen, Codes und Paketschnitt sind Vorschläge. N12B kann sie bei der Umsetzung begründet anpassen; Abweichungen gehören in die Übergabe.
- Die fachliche Prüfung und die Entscheidung über den Merge stehen aus.
