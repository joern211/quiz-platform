# N12B — Übergabe: Eventprogramm, Start, Spielvorbereitung, Laufbindung und Abschluss

Aufträge: Issue #60 (N12B1, gemergt in PR #61), Issue #62 (N12B2, PR #63), Issue #65 (N12B3). Grundlage: N12A, `design.md` Abschnitt 12.

## Ergebnis

Es gibt **keine funktionsfähige Event-Engine**. Es gibt nur einen reinen, nirgends aufgerufenen Domänenbaustein:

- `apps/server/src/games/core/eventSeries.ts`: strikt geladener Zustand `EVENT_SERIES` (Phasen `SETUP`, `ACTIVE`, `INTERMISSION`), `createEventSeries`, `applyEventSeriesCommand(state, command, facts?)` mit `ADD_GAME`, `REMOVE_GAME`, `REORDER_GAMES` (N12B1), `START_EVENT`, `PREPARE_GAME`, `CANCEL_PREPARATION`, `SKIP_GAME` (N12B2) sowie `BIND_RUN` und `CLOSE_GAME` (N12B3), `parseEventSeriesState`, Fehlerklasse `EventSeriesError`.
- `apps/server/src/games/core/eventSeries.test.ts`: Domänentests.
- Diese Übergabe.

N12B3 hat nur diese drei Dateien geändert. Kein Eintrag in `PUBLIC_CODES`, kein Vertrag in `packages/shared`, keine DB, Migration, API, Socket oder UI.

## Verhalten

- `orderMode` (`FIXED_ORDER` | `FLEXIBLE_ORDER`) ist Pflicht beim Anlegen und hat keinen Standardwert.
- Jeder Command trägt `eventSeriesId` und `expectedVersion`. Prüfreihenfolge: gespeicherter Zustand → Commandform → (Fakt bei Command ohne Fakt) → Event-ID → Version → Eintrag vorhanden → Eintragszustand → Phase → Reihenfolge → Fakten → Versionsüberlauf. Erfolg erhöht `eventStateVersion` genau um 1 und liefert eine neue Kopie; die Eingabe bleibt unverändert. Fehler tragen nur den Code.
- `START_EVENT`: nur in Phase `SETUP` (sonst `PHASE_INVALID`), auch bei leerem Programm. Setzt `ACTIVE` und friert `config` ein.
- `PREPARE_GAME`: Eintrag muss `SCHEDULED` sein (sonst `GAME_LOCKED`); Phase `ACTIVE` oder `INTERMISSION` und kein Eintrag in `SETUP` oder `ACTIVE` (sonst `PHASE_INVALID`). Bei `FIXED_ORDER` nur der erste `SCHEDULED`-Eintrag (sonst `ORDER_INVALID`). Eintrag wird `SETUP`, Phase wird `ACTIVE`.
- `CANCEL_PREPARATION`: Eintrag muss `SETUP` sein (sonst `GAME_LOCKED`, also auch für laufende Einträge). Eintrag wird `SCHEDULED`. Phase: `INTERMISSION`, wenn schon ein Spiel gespielt wurde (geschlossener Eintrag mit `run`), sonst `ACTIVE`.
- `SKIP_GAME`: Phase nicht `SETUP` (sonst `PHASE_INVALID`), Eintrag `SCHEDULED` (sonst `GAME_LOCKED`). Eintrag wird `CLOSED` mit `SKIPPED_BEFORE_START`, ohne `run`, `playOrder`, `result`; Phase unverändert (auch in `INTERMISSION`). Keine Reihenfolgebeschränkung (OF-09, nicht erfunden). Ein übersprungener Eintrag zählt nicht als gespielt.
- `BIND_RUN` (`eventGameId`, `roomId`, `runIndex`): Eintrag `SETUP` (sonst `GAME_LOCKED`), Phase `ACTIVE`. Der **RunFact** (`roomId`, `runIndex`, `gameSlug`, `engineVersion`) kommt als dritter Parameter des Adapters, nie aus dem Command; Command mit zusätzlichen Feldern (z. B. `status`, `aborted`, `engineVersion`) ist `COMMAND_INVALID`. Fakt fehlt oder ist fehlerhaft/überzählig: `COMMAND_INVALID`. Raum, Lauf oder Slug weichen von Command bzw. Eintrag ab: `RUN_MISMATCH`. Paar `(roomId, runIndex)` schon in einem Eintrag gebunden (auch in geschlossenen): `RUN_ALREADY_BOUND`. Wirkung: Eintrag `ACTIVE`, `run` (mit `engineVersion` aus dem Fakt), `playOrder` = Anzahl bisher vergebener Werte + 1 (lückenlos, höchster Wert). Phase bleibt `ACTIVE`.
- `CLOSE_GAME` (`eventGameId`, `outcome`): Eintrag `ACTIVE` (sonst `GAME_LOCKED`, auch für geschlossene), Phase `ACTIVE`. **ResultFact** (RunFact plus `resultId`, `resultRevision`, `status`, `aborted`, `integrity`) als dritter Parameter. Reihenfolge: Fakt-Form (`COMMAND_INVALID`) → Lauf/Slug/Engineversion passt zum gebundenen Lauf (`RUN_MISMATCH`) → `status` ist `FINALIZED` (`RESULT_NOT_FINAL`) → `integrity` ist `VERIFIED` (`RESULT_UNVERIFIED`) → Ausgang vorhanden und zu `aborted` passend (`OUTCOME_MISMATCH`; `aborted: false` nur `COMPLETED`, `aborted: true` nur `ABORTED_WITH_VALID_RESULT` oder `ABORTED_NO_RESULT`; fehlender Ausgang ebenfalls `OUTCOME_MISMATCH`, ein unbekannter Wert oder `SKIPPED_BEFORE_START` ist `COMMAND_INVALID`) → bei Ergebnisreferenz: `resultId` noch nicht in einem anderen Eintrag gepinnt (`RESULT_ALREADY_PINNED`). Wirkung: Eintrag `CLOSED` mit `run`, `playOrder`, Ausgang; `COMPLETED` und `ABORTED_WITH_VALID_RESULT` pinnen `{ resultId, resultRevision }`, `ABORTED_NO_RESULT` setzt `result: null`. Phase `INTERMISSION`. Der Ausgang wird nie aus `aborted` abgeleitet.
- Ein Fakt zu einem anderen Command als `BIND_RUN`/`CLOSE_GAME` wird mit `COMMAND_INVALID` abgewiesen.
- `ADD_GAME` hängt in jeder Phase einen `SCHEDULED`-Eintrag an. `REMOVE_GAME` entfernt nur `SCHEDULED` (sonst `GAME_LOCKED`). `REORDER_GAMES` verlangt genau eine Permutation aller `SCHEDULED`-IDs (sonst `ORDER_INVALID`); nur deren Plätze werden neu belegt, alle anderen Einträge behalten ihre Position.
- Laden (streng, nie repariert, sonst `STATE_INVALID`), Invarianten 1 bis 10 aus Design §12.5: eindeutige Eintrags-IDs, `(roomId, runIndex)`-Paare und `resultId`; höchstens ein aktueller Eintrag (`SETUP` oder `ACTIVE`); Formen je Eintragszustand (`SCHEDULED`/`SETUP` alle vier Felder `null`; `ACTIVE` mit `run` und `playOrder`, sonst `null`; `CLOSED` mit `SKIPPED_BEFORE_START` ohne `run`/`playOrder`/`result`, mit `COMPLETED`/`ABORTED_WITH_VALID_RESULT` mit `run`, `playOrder`, `result`, mit `ABORTED_NO_RESULT` mit `run`, `playOrder`, `result: null`); `playOrder` lückenlos 1 bis n, der `ACTIVE`-Eintrag trägt den höchsten Wert; Phase `SETUP` ⇒ `config: null` und alle `SCHEDULED`, sonst `config` gesetzt mit gleichem `orderMode`; `INTERMISSION` ⇒ kein aktueller Eintrag und mindestens ein gespielter geschlossener Eintrag; `ACTIVE` ⇒ aktueller Eintrag oder noch kein gespieltes Spiel; bei `FIXED_ORDER` steht vor einem aktuellen Eintrag kein `SCHEDULED`-Eintrag; kanonische Slugs; zusätzliche oder fehlende Felder werden abgewiesen. Alle N12B1/B2-Zustände bleiben gültig.
- Fehlercodes (Präfix `EVENT_SERIES_`): `STATE_INVALID`, `COMMAND_INVALID`, `SCOPE_MISMATCH`, `VERSION_STALE`, `VERSION_EXHAUSTED`, `GAME_UNKNOWN`, `GAME_DUPLICATE`, `GAME_LOCKED`, `PHASE_INVALID`, `ORDER_INVALID`, `RUN_MISMATCH`, `RUN_ALREADY_BOUND`, `RESULT_NOT_FINAL`, `RESULT_UNVERIFIED`, `OUTCOME_MISMATCH` sowie neu `RESULT_ALREADY_PINNED`.

## Abweichungen und Annahmen

- `RESULT_ALREADY_PINNED` steht nicht in Design §12.4. Für eine doppelt verwendete Ergebnis-ID (Invariante 1) gab es keinen passenden vorhandenen Code; die Ergänzung ist bewusst klein. N12C/N12H muss den Code mit dem Design abgleichen.
- ID-Form `^[A-Za-z0-9_-]{1,128}$` ist eine Annahme (N12B1) und gilt auch für `roomId` und `resultId`. N12C muss sie gegen die echten Formate abgleichen (Raumcodes, Ergebnis-IDs).
- `gameSlug` im Fakt wird nur auf Gleichheit mit dem kanonischen Slug des Eintrags geprüft; ein anderer oder veralteter Slug ist `RUN_MISMATCH`.
- Keine Obergrenze für die Programmlänge. Gehört in N12C/N12H.
- Unveränderlichkeit eines geschlossenen Eintrags und der `config` (Invariante 11) ist beim Laden allein nicht erkennbar. Sie ist hier nur dadurch gesichert, dass kein Command `CLOSED`-Einträge schreibt oder umsortiert (getestet). Die Sicherung gegen fremde Schreiber gehört zu N12C.
- Das Anlegen akzeptiert keine Startliste.
- Wie der Adapter RunFact/ResultFact liest (Transaktion, Sperren, Echtheit), ist hier nicht modelliert. Die Domäne vertraut dem dritten Parameter nach strikter Formprüfung.

## Tests

**Tatsächlich gelaufene Tests: keine.** Im Modellschritt wurde nichts ausgeführt (kein Testlauf, kein Typecheck, kein Lint). Die Tests sind nur geschrieben und statisch gegengelesen; die CI muss sie ausführen. Es gilt keine Aussage zu grünen Tests.

Bestehende Tests aus N12B1/B2 sind erhalten; nur der Titel des Abbruchtests wurde an den erweiterten Zustandsraum angepasst („bleibt `ACTIVE`, solange noch kein Spiel gespielt wurde“).

Neu geschrieben, nicht ausgeführt: P2, P3, P5, P7, P9, P10, P12 aus Design §12.6 sowie `BIND_RUN` (nur vorbereiteter Eintrag, falscher Raum/Lauf/Slug, doppeltes Laufpaar, fehlende/fehlerhafte/überzählige Fakten, Client-Felder, Wiederholung), `CLOSE_GAME` (geschlossener/nicht laufender Eintrag N2, veraltete Version N3, falscher Lauf/Slug/Engineversion, `status`, `integrity`, Ausgang gegen `aborted`, fehlender/unbekannter Ausgang, doppelte `resultId`, gepinnte Revision), `INTERMISSION` (Abbruch, Reihenfolge in beiden Modi, Überspringen, Schutz geschlossener Einträge N4, Versionsüberlauf), Ladevalidierung (erreichbare Zustände und rund 40 beschädigte Varianten für Phasen, `playOrder`, Laufpaare, Ergebnis-IDs, Eintragsformen) und JSON-Roundtrip.

Nicht getestet: eine Eigenschaftsprüfung mit zufälligen Commandfolgen (Design §12.6); N-Fälle des Designs jenseits N1 bis N4 nur soweit oben genannt.

## Offen für N12C und später

- Ein gebundener (`ACTIVE`) Lauf, der nie `FINALIZED`/`VERIFIED` wird, bleibt bewusst laufend; es gibt keinen Abbruch, kein Zurücksetzen und keine Auflösung (OF-03, OF-04). `CANCEL_PREPARATION` gilt nur für noch nicht gebundene Einträge. Ebenso nicht modelliert: Abbruch eines Laufs ohne finales Ergebnis, Ersetzen eines gebundenen Laufs, nachträgliche Ergebnisrevision (die gepinnte Revision bleibt fest).
- Persistenz, Receipt, CAS, Rechte (OF-01), Punkte, Adapter für RunFact/ResultFact und echte Spielanbindung (N12C bis N12F). Es gibt weiterhin null echte Spielverbraucher.
- Verträge in `packages/shared` und `PUBLIC_CODES`-Einträge, sobald ein Client oder Command die Domäne aufruft.
