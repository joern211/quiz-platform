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
