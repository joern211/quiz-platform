# N12B1 — Übergabe: Eventprogramm in der Setup-Phase

Auftrag: Issue #60 (N12B1). Grundlage: N12A, `design.md` Abschnitt 12.

## Ergebnis

Es gibt **keine funktionsfähige Event-Engine**. Neu ist nur ein reiner, nirgends aufgerufener Domänenbaustein:

- `apps/server/src/games/core/eventSeries.ts`: strikt geladener Zustand `EVENT_SERIES` (Phase nur `SETUP`), `createEventSeries` (Version 1, leeres Programm), `applyEventSeriesCommand` mit `ADD_GAME`, `REMOVE_GAME`, `REORDER_GAMES`, `parseEventSeriesState`, Fehlerklasse `EventSeriesError`.
- `apps/server/src/games/core/eventSeries.test.ts`: Domänentests für gültige Übergänge und Fehlerfälle.
- Diese Übergabe.

Keine anderen Dateien wurden geändert. Kein Eintrag in `PUBLIC_CODES`, kein Vertrag in `packages/shared`, keine DB, Migration, API, Socket oder UI.

## Verhalten

- `orderMode` (`FIXED_ORDER` | `FLEXIBLE_ORDER`) ist Pflicht beim Anlegen und hat keinen Standardwert.
- Jeder Command trägt `eventSeriesId` und `expectedVersion`. Prüfreihenfolge: gespeicherter Zustand → Commandform → Event-ID → Version → Eintrag/Permutation → Versionsüberlauf. Erfolg erhöht `eventStateVersion` genau um 1 und liefert eine neue Kopie; die Eingabe bleibt unverändert. Fehler tragen nur den Code.
- Zustand beim Laden: Phase `SETUP`, `config: null`, alle Einträge `SCHEDULED` mit ausdrücklich `null` bei `playOrder`, `run`, `outcome`, `result`; eindeutige `eventGameId`; Slug muss kanonisch und bekannt sein (Alias wie `geo` wird abgewiesen); zusätzliche oder fehlende Felder, unbekannte `schemaVersion` und sonstige Phasen führen zu `EVENT_SERIES_STATE_INVALID`. Es wird nie repariert.
- `REORDER_GAMES` akzeptiert genau eine Permutation aller geplanten IDs (`EVENT_SERIES_ORDER_INVALID` bei fehlenden, zusätzlichen, doppelten oder unbekannten IDs). Die identische Reihenfolge ist zulässig und erhöht die Version.
- Dieselbe `eventGameId` darf in einem anderen Event vorkommen; dasselbe Spiel darf unter verschiedenen IDs mehrfach geplant werden.
- Fehlercodes dieses Teilumfangs: `STATE_INVALID`, `COMMAND_INVALID`, `SCOPE_MISMATCH`, `VERSION_STALE`, `VERSION_EXHAUSTED`, `GAME_UNKNOWN`, `GAME_DUPLICATE`, `GAME_LOCKED`, `ORDER_INVALID` (jeweils mit Präfix `EVENT_SERIES_`).

## Abweichungen und Annahmen

- ID-Form `^[A-Za-z0-9_-]{1,128}$` ist eine Annahme dieses Pakets (der Entwurf nennt nur „undurchsichtig“). N12C muss sie gegen das echte Primärschlüsselformat abgleichen.
- Es gibt keine Obergrenze für die Programmlänge, weil der Master keine nennt. Eine Grenze gehört in N12C/N12H.
- `GAME_LOCKED` in `REMOVE_GAME` ist im Teilumfang nicht erreichbar (alle Einträge sind `SCHEDULED`); der Zweig ist für die späteren Zustände vorbereitet.
- Das Anlegen akzeptiert keine Startliste; Spiele kommen nur über `ADD_GAME`.

## Tests

**Tatsächlich gelaufene Tests: keine.** Im Modellschritt wurde nichts ausgeführt (kein Testlauf, kein Typecheck, kein Lint). Die Tests sind nur geschrieben; die CI muss sie ausführen. Bis dahin gilt keine Aussage zu grünen Tests.

Abgedeckt (geschrieben, nicht ausgeführt): Anlegen in beiden Modi, fehlender/ungültiger `orderMode`; ADD/REMOVE/REORDER inklusive leerer Liste, Identitätspermutation, Duplikat, unbekanntem/Legacy-Slug, unbekannter ID, fehlerhaften Permutationen; fremde Event-ID, veraltete Version, Wiederholung eines Commands, Versionsüberlauf bei `Number.MAX_SAFE_INTEGER`; strikte Ladevalidierung (u. a. `config` ungleich `null`, nicht-leere Run-/Result-Felder, fehlende Felder, Duplikat-IDs, fremde Phasen); JSON-Roundtrip; zwei unabhängige Events; Unveränderlichkeit von Eingabe und Fehlerfall.

Nicht getestet: eine Eigenschaftsprüfung mit zufälligen Commandfolgen (Design §12.6).

## Offen für die späteren N12B-Pakete

Nicht umgesetzt und weiterhin offen: `START_EVENT` (Phase `ACTIVE`, `config` festlegen), `PREPARE_GAME`, `CANCEL_PREPARATION`, `BIND_RUN`, `CLOSE_GAME`, `SKIP_GAME`; die Phasen `ACTIVE` und `INTERMISSION`; Eintragszustände `SETUP`, `ACTIVE`, `CLOSED`; Ausgänge, `run`, `result`, `playOrder` und die zugehörigen Invarianten 2 und 4 bis 11 sowie die Fehlercodes `PHASE_INVALID`, `RUN_MISMATCH`, `RUN_ALREADY_BOUND`, `RESULT_NOT_FINAL`, `RESULT_UNVERIFIED`, `OUTCOME_MISMATCH`. Ebenso offen: Persistenz, Receipt, CAS, Rechte (OF-01), Punkte und echte Spielanbindung (N12C bis N12F). Es gibt weiterhin null echte Spielverbraucher.
