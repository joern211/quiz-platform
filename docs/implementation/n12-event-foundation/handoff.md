# N12B — Übergabe: Eventprogramm, Start und Spielvorbereitung

Aufträge: Issue #60 (N12B1, gemergt in PR #61), Issue #62 (N12B2). Grundlage: N12A, `design.md` Abschnitt 12.

## Ergebnis

Es gibt **keine funktionsfähige Event-Engine**. Es gibt nur einen reinen, nirgends aufgerufenen Domänenbaustein:

- `apps/server/src/games/core/eventSeries.ts`: strikt geladener Zustand `EVENT_SERIES` (Phasen `SETUP` und `ACTIVE`), `createEventSeries`, `applyEventSeriesCommand` mit `ADD_GAME`, `REMOVE_GAME`, `REORDER_GAMES` (N12B1) sowie `START_EVENT`, `PREPARE_GAME`, `CANCEL_PREPARATION`, `SKIP_GAME` (N12B2), `parseEventSeriesState`, Fehlerklasse `EventSeriesError`.
- `apps/server/src/games/core/eventSeries.test.ts`: Domänentests.
- Diese Übergabe.

N12B2 hat nur diese drei Dateien geändert. Kein Eintrag in `PUBLIC_CODES`, kein Vertrag in `packages/shared`, keine DB, Migration, API, Socket oder UI.

## Verhalten

- `orderMode` (`FIXED_ORDER` | `FLEXIBLE_ORDER`) ist Pflicht beim Anlegen und hat keinen Standardwert.
- Jeder Command trägt `eventSeriesId` und `expectedVersion`. Prüfreihenfolge: gespeicherter Zustand → Commandform → Event-ID → Version → Eintrag vorhanden → Eintragszustand → Phase → Reihenfolge → Versionsüberlauf. Erfolg erhöht `eventStateVersion` genau um 1 und liefert eine neue Kopie; die Eingabe bleibt unverändert. Fehler tragen nur den Code.
- `START_EVENT`: nur in Phase `SETUP` (sonst `PHASE_INVALID`), auch bei leerem Programm. Setzt Phase `ACTIVE` und friert `config` ein (`{ schemaVersion: 1, orderMode }`).
- `PREPARE_GAME`: Eintrag muss `SCHEDULED` sein (sonst `GAME_LOCKED`), Phase `ACTIVE` und kein anderer Eintrag in `SETUP` (sonst `PHASE_INVALID`). Bei `FIXED_ORDER` nur der erste `SCHEDULED`-Eintrag (sonst `ORDER_INVALID`); bei `FLEXIBLE_ORDER` jeder geplante Eintrag. Eintrag wird `SETUP`, die Listenfolge bleibt.
- `CANCEL_PREPARATION`: Eintrag muss `SETUP` sein (sonst `GAME_LOCKED`). Eintrag wird wieder `SCHEDULED`, Phase bleibt `ACTIVE`. `INTERMISSION` ist mangels gespielter Läufe nicht erreichbar.
- `SKIP_GAME`: Phase `ACTIVE` (sonst `PHASE_INVALID`), Eintrag `SCHEDULED` (sonst `GAME_LOCKED`). Eintrag wird `CLOSED` mit Ausgang `SKIPPED_BEFORE_START`, ohne `run`, `playOrder`, `result`; Phase unverändert. Auch bei einem vorbereiteten anderen Eintrag möglich. Eine Reihenfolgebeschränkung für das Überspringen nennt der Entwurf nicht (OF-09); sie wurde nicht erfunden.
- `ADD_GAME` hängt in `SETUP` und `ACTIVE` einen `SCHEDULED`-Eintrag an. `REMOVE_GAME` entfernt nur `SCHEDULED` (sonst `GAME_LOCKED`). `REORDER_GAMES` verlangt genau eine Permutation aller `SCHEDULED`-IDs (sonst `ORDER_INVALID`, auch bei vorbereiteten oder geschlossenen IDs); nur deren Plätze werden neu belegt, vorbereitete und geschlossene Einträge behalten ihre Position.
- Laden (streng, nie repariert, sonst `STATE_INVALID`): Phase `SETUP` ⇒ `config: null` und alle Einträge `SCHEDULED`; Phase `ACTIVE` ⇒ `config` gesetzt mit gleichem `orderMode`; höchstens ein Eintrag in `SETUP`; bei `FIXED_ORDER` steht vor einem `SETUP`-Eintrag kein `SCHEDULED`-Eintrag; `CLOSED` nur mit `SKIPPED_BEFORE_START` und `null` bei `run`, `playOrder`, `result`; `SETUP`/`SCHEDULED` mit `null` bei allen vier Feldern; eindeutige IDs; kanonische Slugs; unbekannte Phasen (`INTERMISSION` usw.), Entry-Zustand `ACTIVE`, andere Ausgänge und zusätzliche oder fehlende Felder werden abgewiesen. Alte N12B1-`SETUP`-Zustände bleiben gültig.
- Fehlercodes: `STATE_INVALID`, `COMMAND_INVALID`, `SCOPE_MISMATCH`, `VERSION_STALE`, `VERSION_EXHAUSTED`, `GAME_UNKNOWN`, `GAME_DUPLICATE`, `GAME_LOCKED`, `PHASE_INVALID`, `ORDER_INVALID` (jeweils mit Präfix `EVENT_SERIES_`).

## Abweichungen und Annahmen

- ID-Form `^[A-Za-z0-9_-]{1,128}$` ist eine Annahme (N12B1). N12C muss sie gegen das echte Primärschlüsselformat abgleichen.
- Keine Obergrenze für die Programmlänge (der Master nennt keine). Gehört in N12C/N12H.
- Unveränderlichkeit eines geschlossenen Eintrags (Invariante 11) ist beim Laden allein nicht erkennbar. Hier ist sie nur dadurch gesichert, dass kein Command `CLOSED`-Einträge schreibt oder umsortiert (getestet). Die Sicherung gegen fremde Schreiber gehört zu N12C.
- Das Anlegen akzeptiert keine Startliste.

## Tests

**Tatsächlich gelaufene Tests: keine.** Im Modellschritt wurde nichts ausgeführt (kein Testlauf, kein Typecheck, kein Lint). Die Tests sind nur geschrieben und statisch gegengelesen; die CI muss sie ausführen. Es gilt keine Aussage zu grünen Tests.

Abgedeckt (geschrieben, nicht ausgeführt): alle N12B1-Fälle weiterhin; Start in beiden Modi, leeres Programm mit späterem `ADD_GAME` und Vorbereitung, zweiter Start, Scope/Version/Form; Vorbereitung in `FIXED_ORDER` (nur nächster Eintrag, geschlossene werden übersprungen) und `FLEXIBLE_ORDER`, doppelte Vorbereitung, falsche Phase, unbekannte ID; Abbruch inklusive doppeltem Abbruch und Phase `ACTIVE`; Überspringen (Felder, Phase, vorbereiteter Nachbar, falsche Zustände, Dauerhaftigkeit gegen `REMOVE_GAME` und `REORDER_GAMES`); Umsortierung nur geplanter Plätze mit vorbereiteten/geschlossenen Einträgen dazwischen; Versionsüberlauf der neuen Commands; Ladevalidierung erreichbarer und beschädigter ACTIVE-Zustände; JSON-Roundtrip über eine Commandfolge.

Nicht getestet: eine Eigenschaftsprüfung mit zufälligen Commandfolgen (Design §12.6).

## Offen für N12B3 und später

Nicht umgesetzt: `BIND_RUN`, `CLOSE_GAME`; die Phasen `INTERMISSION` (und damit der Zweig „Abbruch nach gespieltem Spiel“ von `CANCEL_PREPARATION`); Eintragszustand `ACTIVE`; Ausgänge `COMPLETED`, `ABORTED_WITH_VALID_RESULT`, `ABORTED_NO_RESULT`; `run`, `result`, `playOrder` und die zugehörigen Invarianten 4 bis 6, 8 und 9 in ihrer vollen Form; Fehlercodes `RUN_MISMATCH`, `RUN_ALREADY_BOUND`, `RESULT_NOT_FINAL`, `RESULT_UNVERIFIED`, `OUTCOME_MISMATCH`. Beim Erweitern müssen Ladevalidierung und `CANCEL_PREPARATION` (Phase `INTERMISSION`, wenn schon gespielt) gemeinsam angepasst werden. Ebenso offen: Persistenz, Receipt, CAS, Rechte (OF-01), Punkte und echte Spielanbindung (N12C bis N12F). Es gibt weiterhin null echte Spielverbraucher.
