# Minigames – Entwickler-Guide

Ein Minigame besteht aus **drei Dateien mit derselben id**, eingetragen in den drei Registries
(`packages/*/src/minigames/index.ts`).

Aktuell 21 Minigames: crumble (Bröckelboden), coinrain (Münzregen), hotpotato (Bombenpost),
sweeper (Balken-Karussell), kingofhill (Hügelkönig), gallery (Schießbude), quickdraw (Reaktionsduell),
colorchaos (Farbchaos), memory (Merk-Pfad), parkour (Parkour-Rennen), sumo (Sumo-Ring),
lava (Lava steigt), doors (Türchen-Glück), stacker (Turmbauer), simon (Simon sagt),
snowball (Schneeballschlacht), pairs (Paare finden), paint (Farbspur), boulders (Kugelhagel),
soccer (Ballkönig), trampoline (Trampolin-Turm).

| Datei | Inhalt | läuft auf |
|---|---|---|
| `packages/shared/src/minigames/<id>.ts` | `MinigameDef`: Info-Texte, deterministische Arena (`buildArena(seed)`), optional `animate()` für bewegte Objekte | Server **und** Client |
| `packages/server/src/minigames/<id>.ts` | `create<Id>(): MinigameServer` – die Regeln (autoritativ) | Server |
| `packages/client/src/minigames/<id>.ts` | `create<Id>View(): MinigameView` – Zusatz-Optik, Sounds, HUD-Zeile | Client |

Referenz-Implementierung: **`crumble`** (Bröckelboden) in allen drei Ordnern.

## Ablauf (macht das Framework)

1. **Intro** (6 s): Arena wird gebaut (Kollision auf Server + Client, Meshes auf Client), Spieler stehen
   eingefroren auf `arena.spawns`, die Intro-Karte zeigt `info.name/description/controls`.
2. **Play**: Spieler laufen frei (normales Movement, Client-Prediction inklusive). `start()` → jede
   Server-Tick `tick()` (60 Hz) → endet bei `info.duration` oder wenn `done()` true liefert
   (`rankingMode: 'survival'` endet automatisch, wenn ≤ 1 Spieler übrig ist).
3. **Results** (5 s): Rangliste → Münzen 10/6/3/0 → Zugreihenfolge der nächsten Runde.
4. Aufräumen: Arena weg, Spieler zurück auf ihre Brettfelder. **Nichts davon selbst machen.**

Wer unter `arena.killY` fällt: Standard = ausgeschieden (`eliminate`) und auf `arena.spectator`
teleportiert. Mit `fell(ctx, id)` kann ein Minigame stattdessen einen Respawn-Punkt zurückgeben.
Wer die Verbindung verliert, scheidet aus.

## Arena (`buildArena(seed)`)

- Arenen schweben über der Insel: um `ARENA_ORIGIN` (= `{x:0, y:70, z:0}`) bauen. Gut: ~10–25 m Radius.
- Objekte sind Boxen (`kind:'box'`, Halbmaße `hx/hy/hz`) oder vertikale Zylinder (`kind:'cyl'`,
  `hx` = Radius, `hy` = halbe Höhe, `tess` = Ecken, 6 = Sechseck). `yaw` dreht um Y.
- `collide:false` = nur Deko, `visible:false` = unsichtbare Wand, `tag` = eigene Markierung.
- Zylinder mit `tess` ≤ 12 kollidieren als echtes Prisma (Sechseck = Sechseck), sonst rund.
- Der **Index** im `objects`-Array ist die id eines Objekts (für `ctx.setObject(i, on)` und `animate`).
- `spawns`: mind. 8 Punkte (Spielerposition = Kapselmitte, also ca. 1–1.5 m **über** dem Boden).
- `spectator`: Punkt auf einer eigenen Plattform (in `objects`!), von der man zuschauen kann.
- `killY`: ca. 8–10 m unter dem Boden.
- **Deterministisch**: gleiche `seed` → gleiche Arena. Nur `seeded(seed)` aus `types.ts` als Zufall,
  nie `Math.random()`.
- Low-Poly-Look: kräftige, freundliche Farben (`'#7fd1ff'`, `'#ffd36e'`, `'#ff9f80'`, `'#9be27a'`,
  `'#c9c2b4'` …), Sechsecke/Achtecke statt runder Formen.
- Bewegte Objekte: `kinematic: true` + `animate(arena, t, set)` → `set(i, x, y, z, yaw)` mit Spielzeit `t`.
  Server und Client rufen das mit derselben Zeit auf. **Achtung:** Bewegte Kollision schiebt Spieler
  nicht weg (Charakter-Controller ist kinematisch). Treffer durch bewegte Hindernisse im Server selbst
  prüfen (Abstand) und mit `ctx.knockback(...)` reagieren.

## Server-API (`MinigameContext`, siehe `server/src/minigames/types.ts`)

- `players`, `alive()`, `isOut(id)`, `char(id)` (→ `px/py/pz`, `vx/vy/vz`, `yaw`, `pitch`, `grounded`)
- `time` (Sekunden seit GO), `rnd()` (deterministischer Zufall)
- Punkte: `addScore`, `setScore`, `score` · `eliminate(id)` · `setStatus('Runde 2 · Rot!')`
- Welt: `setObject(i, on)` (Kollision + Sichtbarkeit, Client animiert das Verschwinden),
  `isObjectOn(i)`, `teleport(id, p, yaw?)`, `knockback(id, vx, vy, vz, stun=0.5)`
- Schießen: `raycastPlayers(o, d, maxDist, exclude)` → `{id, dist}` (Wände blocken), `blockedDistance`
- Netz: `setState(obj)` → Client `state()` (~10 Hz, nur bei Änderung, beliebiges JSON, klein halten),
  `emit(obj)` → Client `event()` (sofort; für Effekte/Sounds)
- `input(ctx, id, f, prev)`: jede Eingabe eines Spielers (60 Hz). Knöpfe: `f.buttons & BTN_FIRE`
  (Linksklick / RT), `BTN_ALT` (Rechtsklick / LT), `BTN_JUMP`. Kante = gedrückt jetzt, aber nicht in
  `prev`. Blickrichtung: `f.yaw`, `f.pitch` (Vorwärts = `(sin yaw·cos pitch, −sin pitch, cos yaw·cos pitch)`),
  Augenhöhe = `char.py + EYE_OFFSET` (aus `@party/shared/movement.ts`).
- `rankingMode`: `'score'` (höchste Punkte vorne), `'survival'` (Überlebende vorne, dann umgekehrte
  Ausscheide-Reihenfolge; Punkte brechen Gleichstand unter Überlebenden), `'custom'` + `ranking()`.

## Client-API (`MgViewContext`, siehe `client/src/minigames/types.ts`)

- `meshes[i]` = Mesh des Arena-Objekts i (das Framework baut, färbt, wirft Schatten, animiert `off`).
- `scene`, `shadow` (für eigene Meshes: `shadow.addShadowCaster(mesh)`), `posOf(id)`, `figure(id)`,
  `eye()`, `meta()` (scores/out/off/status/stage), `playTime()`, `name(id)`, `color(id)`, `myId`.
- `audio.play(name, { at?, gain?, pitch? })` – vorhandene Sounds in `client/src/audio.ts` (`Sfx`), z.B.
  `coin`, `coinLoss`, `damage`, `heal`, `trophy`, `death`, `select`, `click`, `reveal`, `diceHit`,
  `shotgun`, `rifle`, `magnet`, `hitMarker`, `trapSet`, `trapHit`, `land`, `hop`, `itemGet`, `buy`.
- `effects`: `tracer(o, d, len, Color3)`, `impactWorld(o, d, len)`, `impactBody(point, d)`,
  `confetti(p)`, `coinFlight(from(), to(), n, onArrive)`.
- Hooks: `mount`, `state`, `event`, `update(dt)`, `action('fire'|'alt'|'jump')` (lokaler Knopfdruck für
  sofortiges Feedback), `hud()` (eine Zeile unter dem Timer), `dispose` (alles Eigene wieder entfernen!).

## Regeln

- **Nur die eigenen drei Dateien pro Minigame ändern.** Framework-Bedarf → im Bericht nennen.
- Texte auf **Deutsch**, kurz. `description`: Ziel in 1–2 Sätzen. `controls`: kurze Tastenliste.
- `duration` 30–75 s. Muss mit **1 bis 8 Spielern** funktionieren (1 Spieler darf nicht sofort enden,
  `survival` endet erst, wenn niemand mehr übrig ist).
- Fair: Spawns gleichwertig, Zufall über `ctx.rnd()`.
- Performance: keine Allokationen pro Frame in Hot-Paths wenn vermeidbar, Meshes einmal in `mount`
  bauen (Pools), `setState` klein halten.

## Testen

```bash
npm run typecheck
# eigener Spielserver auf freiem Port (z.B. 3011), parallel zum normalen Dev-Server
PARTY_SERVER_PORT=3011 node packages/server/src/main.ts
# Bots (echte 60-Hz-Eingaben: laufen zufällig, springen, klicken) spielen 3 Runden nur dieses Minigame
PARTY_SERVER_PORT=3011 node scripts/minigame-test.ts <id> 3
```

Im Browser: `http://localhost:5173/?ws=3011` → in der Lobby als Host **M** (Minigame wählen) und
**N** (nur Minigames), **Enter** startet. Während des Spiels **X** = Abbruch-Vote.

## Tipps aus den ersten 11 Minigames

- **Bewegung**: max. 7,5 m/s, Sprunghöhe ~1,4 m, Sprungweite aus vollem Lauf ~4–5 m, Autostep 0,4 m.
  Spieler-Kapsel: Radius 0,4, Mitte 0,9 m über dem Boden, Augen 0,62 m über der Mitte.
- `ctx.char(id)` liefert den **echten** Zustand: Für Spezialfälle (z.B. Geschwindigkeit nullen,
  `coyote`/`jumpBuffer` löschen, Sprungfeld = `vy` setzen) darf man ihn direkt ändern. Für Stöße
  `knockback` nehmen (setzt auch den Kontrollverlust `kb`).
- **Eigene Physik** (Ball, Geschosse): eigene Rapier-Welt im Server-Modul erlaubt
  (`new RAPIER.World(...)` + `new ArenaColliders(world, arena)`), oder einfache Ballistik selbst rechnen.
  `setState` kommt nur ~10×/s an: Für flüssige Bewegung auf dem Client Startparameter per `emit`
  schicken und dieselbe Bahn im Client nachrechnen (bzw. zwischen States interpolieren/extrapolieren).
- **Explosion**: `Boom` aus `client/src/minigames/coinrain.ts` ist wiederverwendbar (import erlaubt).
- **Unsichtbare Wände** (`visible:false`) halten Spieler in Zonen; nach `setObject(i,false)` sind
  sie sofort durchlässig (Framework macht den nötigen Physik-Schritt).
- Startblickrichtung: `arena.spawnYaw` (sonst zur Mitte der Spawns) – wird vom Client übernommen.
- Das Server-Log zeigt Exceptions aus `tick()`; ein Fehler dort bricht das Spiel ab → testen!
- Screenshot-Skript, robust gegen Reloads/Last: `scratchpad/pw/mgshot3.mjs` (gleiche Argumente wie
  `mgshot.mjs`; dreht die Kamera zum Gegner).
