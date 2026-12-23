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
- Große Arenen: `merge: true` fasst alle statischen Meshes zu vier zusammen (Draw-Calls). `ctx.meshes[i]`
  ist dann `null`, `setObject` geht dort nicht.
- Geschütze: `turrets: [{ x, y, z, yaw }]` (y = Boden unter dem Schützen, Platz von ~2,3 m Radius lassen).
  Regeln in `server/src/minigames/turrets.ts`, Optik in `client/src/minigames/turrets.ts`, Werte in
  `shared/src/minigames/turrets.ts`; eingebaut bisher nur in `dm` (Arenen: `shared/.../dm-maps.ts`).
  Test: `node scripts/turret-test.ts` (prüft auch Spawns und Wege der Deathmatch-Arenen).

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
- Hooks: `mount`, `state`, `event`, `update(dt)`, `action('fire'|'alt'|'jump'|'slot'|'cycle'|'reload')` (lokaler
  Knopfdruck für sofortiges Feedback; `'reload'` = R / Pad X nur bei `reloads: true`, dann schießt X nicht), `hud()` (eine Zeile unter dem Timer), `dispose` (alles Eigene wieder entfernen!).

## Splitscreen (`SeatView`, siehe `client/src/minigames/types.ts`)

Bis zu 4 lokale Spieler teilen sich einen Client (ein Renderer, eine Kamera + ein HUD-Container pro
Spieler, jeder mit eigener Verbindung). Eine View **ohne** `seat()` funktioniert weiter, aber nur für
den ersten Spieler (Kamera, Aktionen, HUD, private Events, Waffe) – die anderen laufen nur mit.
**Splitscreen-fertig** ist eine View, die ihren Teil pro Spieler in eine `SeatView` auslagert:

```ts
export function createFooView(): MinigameView {
  let st: FooState | null = null;               // GETEILT: Zustand, Pools, Arena-Deko, Effekte
  return {
    mount(ctx) { /* geteilte Meshes */ },
    state(ctx, s) { st = s as FooState; },
    event(ctx, e) { /* geteilte Optik + Sounds der ANDEREN: if (!ctx.isLocal(ev.id)) … */ },
    update(ctx, dt) { /* geteilte Animation */ },
    seat(sctx): SeatView {                       // einmal pro lokalem Spieler (auch bei Join mitten im Spiel)
      let el: HTMLDivElement | null = null;      // PRO SPIELER: HUD, Viewmodel, Cursor, Cooldowns …
      return {
        mount(sc) { el = document.createElement('div'); sc.hudRoot.append(el); },
        event(sc, e, priv) { /* eigene Treffer, eigene Sounds; priv = nur an diesen Spieler (emitTo) */ },
        action(sc, a, slot) { /* Knöpfe DIESES Spielers */ },
        update(sc, dt) { /* liest `st` aus der geteilten Closure */ },
        camera(sc, me) { /* optional */ }, aimYaw(sc, me) { /* optional */ },
        hud(sc) { return `${st?.score[sc.myId] ?? 0} Punkte`; },
        dispose(sc) { el?.remove(); /* alles aus seat.mount */ },
      };
    },
    dispose(ctx) { /* geteilte Meshes */ },
  };
}
```

Regeln (Rezept zum Umbauen einer bestehenden View):

1. **Aufteilen**: alles, was von `ctx.myId` abhängt (eigenes HUD, eigener Punktestand, Cooldown,
   Viewmodel, Cursor, Kamera, `action`/`camera`/`aimYaw`/`hud`), wandert in `seat()`. Arena-Meshes,
   Pools, State-Parsing, Effekte für alle bleiben geteilt. Hat die View `seat`, ruft das Framework
   ihre eigenen `action`/`camera`/`aimYaw`/`hud` **nicht** mehr auf – nur noch die der SeatViews.
2. **`ctx.myId` → `sc.myId`** in allem, was pro Spieler ist. Die `SeatContext` ist eine vollständige
   `MgViewContext` für diesen Spieler (`myId`, `eye`, `hitmarker`, `cooldown`, `aiming`, `gunInHand`,
   `send`, `hotbar`, `rumble` wirken auf seine Kamera / sein HUD / seine Verbindung / seinen Controller) –
   Helfer, die eine `MgViewContext` nehmen, kann man also einfach mit `sc` aufrufen.
   **Rumble**: `sc.rumble(strong, weak?, ms?)` (0..1 je Motor) für eigene Treffer, Crashs, Boosts.
   Hitmarker, `hurtFlash`, Ausscheiden, harte Landungen, Rückstoß (`kb`) und Fahrzeug-Crashs
   rumpeln schon automatisch; `ctx.rumble` der geteilten View rüttelt alle lokalen Spieler.
   **Dauerfeuer**: `ctx.fireHeld()` (Maus links / RT / RB gehalten) und auf dem Server `BTN_HOLD` im Input-Frame;
   `BTN_FIRE` bleibt ein Druck-Impuls (Flanken). Waffen mit `auto: true` (MG) nutzen beides (guns.ts).
   **Hitscan**: Inputs tragen die geschätzte Server-Zeit (`viewTick`). Die Shooter prüfen Ziele an ihrer
   sichtbaren Position aus der Server-Historie (Interpolation + Netzwerk, max. 250 ms Rückverfolgung).
   **Tastenhinweise**: `info.controls` und `hud()`-Zeilen in Tastatur-Worten schreiben (WASD, Leertaste,
   Klick, Rechtsklick, Maus, W/S, A/D, Mausrad, 1/2) – sie werden automatisch zu Tasten-Kappen bzw.
   Xbox-Icons, je nach Gerät des Spielers. Eigene DOM-Hinweise: `renderHint('{Klick|RT}')` aus
   `client/src/glyphs.ts` (`{kb|Glyph}` explizit, `{Start}` nur Icon).
3. **DOM nie an `document.body`**, sondern an `sc.hudRoot` (ein `position:fixed`-Container über dem
   Viewport des Spielers, `container-type: size`). `position:absolute`/`fixed` darin bezieht sich auf
   den Spieler-Ausschnitt; **`cqw`/`cqh` statt `vw`/`vh`**; px-Größen werden in kleinen Ansichten
   automatisch verkleinert. `<style>` einmal (mit id) in `document.head`, nicht pro Spieler.
4. **Viewmodels** (Waffe in der Hand): `sc.attachViewmodel(mesh)` (an die Kamera dieses Spielers, eigene
   Layer + Render-Gruppe); Hüft-Offsets mit `sc.view().vmX / vmY` multiplizieren, Zoom-FOV mit
   `sc.view().fovScale`; `sc.camera` ist die Kamera dieses Spielers (statt `getCameraByName('fp')`).
5. **Sichtbarkeit pro Spieler**: `sc.onlyMe(mesh)` = nur in dieser Ansicht (eigene Schadenszahlen,
   eigene Ziellinie, Marker, die nur ich kennen darf). Geteilte Meshes über einem Spieler, die er selbst
   nicht sehen soll: `ctx.hideFor(mesh, id)`.
6. **Events**: geteilte `event()` bekommt alle öffentlichen Events; danach bekommt jede SeatView sie
   auch (`priv = false`) – dort nur das Eigene (`ev.id === sc.myId`, Treffer von mir …). Private
   Events (`ctx.emitTo` auf dem Server) gehen **nur** an die SeatView des Empfängers (`priv = true`).
   Geteilt nicht doppelt abspielen, was eine SeatView schon macht: Sounds/Effekte „der anderen“ mit
   `!ctx.isLocal(id)` (lokale Spieler bekommen ihren eigenen, nicht-positionalen Sound in der SeatView).
   Treffer-Zucken an Figuren lokaler Spieler nur bei `ctx.locals().length > 1` (sonst gibt es keine Figur).
7. **State pro Spieler**: optionaler Hook `state(sc, s)` (nach dem geteilten) oder einfach aus der
   geteilten Closure lesen.
8. Ein Spieler kann mitten im Spiel dazukommen / gehen: SeatView `mount`/`dispose` müssen das abkönnen
   (nichts in der geteilten Closure annehmen, was nur beim geteilten `mount` passiert).

Referenzen: `guns.ts` (`GunView` geteilt + `GunSeat` pro Spieler) mit `tdm.ts`, `dm.ts`, `ttt.ts`
(geheime Rolle pro Spieler aus seinen privaten Events), `gunhud.ts` (Shooter-HUD pro Spieler; Match-Leiste
und Rangliste füllt die jeweilige View), `kart.ts` (Item-Slot + Renn-HUD pro Spieler),
`tanks.ts` (eigener Cursor über `aimYaw`, eigene Kamera, Ziellinie nur in der eigenen Ansicht).
Testen: `?free` → in der Konsole `addSeat()`, dann `seat(1).press('fire')`, `seat(1).hold('moveY', 1)`,
`seat(1).setLook(yaw, pitch)` (Skripte: `scratchpad/pw/seats/`).

## Regeln

- **Nur die eigenen drei Dateien pro Minigame ändern.** Framework-Bedarf → im Bericht nennen.
- Texte auf **Deutsch**, kurz. `description`: Ziel in 1–2 Sätzen. `controls`: kurze Tastenliste.
- `duration` 30–75 s. Muss mit **1 bis 8 Spielern** funktionieren (1 Spieler darf nicht sofort enden,
  `survival` endet erst, wenn niemand mehr übrig ist). Ausnahme: Team- oder Rollenspiele setzen
  `info.minPlayers` (z.B. `tdm`, `ttt`: 4) und werden darunter weder zur Wahl gestellt noch gestartet.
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

- **Bewegung**: Gehen 7 m/s, Sprinten (2× W, nur vorwärts) 10,5 m/s, Sneaken (Shift) 3,2 m/s.
  Sprunghöhe ~1,4 m, Sprungweite aus vollem Gehen ~4 m (gesprintet weiter), Autostep 0,4 m.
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
