# Inselparty

First-person party board game in the browser (Pummel-Party-style items on the board, 21 real-time minigames).

## Start

```bash
npm install
npm run dev          # game server :3001 + Vite :5173
```

Open http://localhost:5173 → main menu: pick a name, join a lobby from the list or create one
(several lobbies run side by side). More players: open a second tab (each tab is its own player).
Reloading or reopening a tab rejoins the same slot. In-game: Esc → "Lobby verlassen".

URL parameters: `?room=name` (skip the menu and join directly), `?name=Anna`, `?gl` (force WebGL2),
`?free` (debug: keyboard without pointer lock), `?ws=3002` (talk to a game server on another port),
`?q=low|high|ultra` (graphics quality for this page load).
F3 toggles the debug stats. Settings (mouse sensitivity, invert Y, effect and music volume, graphics) live in the menu;
sensitivity and music volume are also in the pause screen (Esc, or Start on a controller).

Graphics quality (`Auto` picks Niedrig or Hoch from the GPU name): **Niedrig** is the plain low-poly look,
**Hoch** adds grass, richer trees, glossy/reflective materials, beveled held items with effects and a nicer
sky and water, **Ultra** adds ambient occlusion and denser vegetation. Code in `packages/client/src/gfx/`.
Style rule: surfaces stay one flat color per polygon – quality comes from light and material, no generated
textures, noise or stripes.

Other scripts: `npm run typecheck`, `npm run build`, `npm run test:sim` (headless movement test),
`node scripts/game-test.ts <rounds> [loop]` (two bots play a full match against the running server).

## Controls

| | Keyboard/Mouse | Controller |
|---|---|---|
| Move / look | WASD + mouse | left / right stick |
| Jump | Space | A |
| Sprint (forward) | double-tap W, keep holding | left stick click |
| Sneak | Shift | right stick click |
| Action (roll, choose path, buy) | Left click / E | X / RB / RT |
| Shooter minigames: shoot · reload (also automatic when empty) | Left click · R | RB / RT · X |
| Cancel (decline purchase, put item away) | Right click / Q | B |
| Arm item 1–4 (before rolling) | 1 / 2 / 3 / 4 | D-pad left / up / right / down |
| Item shop: browse | A / D, arrows | D-pad left / right |
| Lobby: start · rounds · map | Enter · R · B | Start · Y · – |
| Lobby: character editor | C | X |

## Character editor

In the lobby every player (each split-screen seat) picks a color, outfit, hat, glasses, face and back
item. Colors are unique per room; looks are remembered in the browser, checked by the server
(`packages/shared/src/avatar.ts`) and fixed while a match runs. Geometry is built from code in
`packages/client/src/avatar-model.ts`; cosmetics never change hit boxes. In team deathmatch the figures
wear their team color.

## Board game (milestone 1)

- Server: `packages/server/src/game.ts` – the whole match is a generator coroutine
  (`matchFlow` → `turn` → `hop`/`shop`/`die`), advanced by the 60 Hz tick.
- Rules/constants: `packages/shared/src/game.ts` (`RULES`, `TIMEOUTS`).
- Board graph: `packages/shared/src/board.ts` (test board: loop + risky shortcut + graveyard).
- Sync: the server sends the full `GameView` (small JSON) on every change + one-shot `events`;
  rejoin = one message. Movement on the board: `MODE_LEASHED` (free within a radius of the tile),
  hops: `MODE_SCRIPTED` (server-driven, client renders interpolated).
- The minigame is still a placeholder (random placement). Turn order of the next round = its placement.

## Items (milestone 2)

- Definitions/balancing: `packages/shared/src/items.ts` (`ITEMS`, `ITEM_RULES`). Max 4 carried, one per turn, before rolling.
- Obtained from item tiles (turquoise, random) or shop tiles (pink, 3 offers for coins).
- Shotgun (6 pellets × 5 = full HP at close range), rifle (whole map, 15 damage), coin magnet (sniper,
  steals fewer coins the farther away), double dice (two physical dice), trap (aim at a tile).
- Granate (arc throw at a tile, 16→6 damage within 4.5 m, the arc is previewed), Turbo-Schuhe (+3 moves), Medikit (+15 HP),
  Tornado (trophy moves to another tile), Bumerang (pierces everyone on the line up to 26 m, steals 2 🪙 each way).
- Special items (`special: true`) exist only on their one `special` board tile (`BoardNode.special` = item id), never
  in shops or drops: Trophäen-Portal `trophyWarp`, Platztausch `swapper`, Langfinger `thief`, Meteorschauer `meteor`
  (15 on the tile / 10 on its neighbours), Dreifachwürfel `tripleDice`, Schutzschild `shield` (until your next turn:
  immune to damage, steals, swaps, traps). Items that would do nothing (no target, full HP, ...) are kept (`fizzle` event).
- Client visuals for the newer items: `packages/client/src/world/itemfx.ts`.
- Aiming is client-side for feedback only; the server recomputes every hit (ray vs. capsule + Rapier
  ray against the static world). Kills send the victim to the graveyard; their lost coins go to the killer.

## Music

Background music is internet radio: the server picks random music stations from
[radio-browser.info](https://www.radio-browser.info) (community database, no API key), checks that each one
delivers MP3 over HTTPS, and tells the room which one is on; every browser streams it directly. The
**Kofferradio** item opens a dial with four stations that the whole room hears while you turn it.

- `packages/server/src/radio.ts`: station pool (genres, block list), one station per room, skipping a station
  that half the room can't play. `PARTY_RADIO=off` uses only the built-in list (`shared/src/radio.ts`).
- `packages/client/src/radio.ts`: the one `<audio>` element, fallback stations; the music can be turned down
  (`MUSIC_MIN` in `prefs.ts`, also through the overall volume), not off.

## Maps

- Registry: `packages/shared/src/maps/` (`MAPS`, one file per map). A `MapDef` has id/name/description/size/players,
  a deterministic `build()` → `Level` (optional terrain, boxes/cylinders/trees/rocks, visual `deco`, board graph),
  `env` (sky, fog, sun, hemi light, water, post FX) and an optional server hook `onRound()` (gates, wind gusts).
- Maps: **Testinsel** (`insel`), **Burg** (drawbridge = gate `zugbruecke` closed every other two rounds, cannon tile),
  **Wolkeninseln** (`wolken`: Wackelsteg collapses for a round, wind gusts push everyone a tile), **Mini-Atoll** (`atoll`: Flutsteg floods every third round).
- Gates (`BoardDef.gates`, `GameView.blocked`) switch board edges and the colliders tagged with the same gate id off.
- The host picks the map in the lobby with **B**. The server swaps the room's static colliders (`LevelColliders`) and
  moves everyone to the new spawns; the client rebuilds level meshes, board view and prediction colliders.
- Client visuals per map: `packages/client/src/world/maps/` (generic deco: torches, banners, flags, cannon, windmill,
  waterfall, drifting rocks; plus map-specific animations).

## Tests & dev tools

- `npm run test:sim` – movement sim; `npm run test:dice` – the physical dice always show the server's value
- `node scripts/minigame-test.ts <id> [bots]` – bots play 3 rounds of one minigame (see MINIGAMES.md); `node scripts/flatbox-check.ts` – movement stutter check
- `node scripts/avatar-test.ts` – look validation and unique colors in a room
- `node scripts/items-test.ts` – every item against a fake host; `node scripts/game-test.ts <rounds> [loop]` – bots vs. running server (`PARTY_SERVER_PORT` picks the port)
- Second server for experiments: `PARTY_SERVER_PORT=3002 PARTY_START_ITEMS=shotgun,magnet,trap node packages/server/src/main.ts`,
  then open the client with `?ws=3002`.

## Structure

```
packages/
  shared/   identical on client + server: protocol, input, movement sim (Rapier), test level, springs
  server/   Node ws server: rooms, slots + rejoin tokens, 60 Hz authoritative tick, 30 Hz snapshots
  client/   Babylon.js (WebGPU, WebGL2 fallback): input, prediction, interpolation, rendering
```

### Netcode
- Clients send only inputs (20 bytes binary per tick). The server simulates with the **same** code.
- Local player: client-side prediction + reconciliation. The state is canonicalized to f32 after each step
  → server and client compute bit-identically, corrections only on real divergence.
- Other players: snapshot interpolation 100 ms in the past. Gun minigames compensate for that visual delay
  and network latency by testing hitscan shots against bounded server-side position history (max. 250 ms).
- Control messages (join/roster/ping) as JSON, hot path binary.

### Feel
- Kinematic character controller (Rapier), not a physics body.
- Full speed in ~0.1 s, stop in < 0.07 s, coyote time, jump buffer, variable jump height, stronger fall gravity.
- Mouse look raw (`unadjustedMovement`) directly on the camera every frame — no smoothing.
- Figures from rigid parts, purely procedurally animated with springs (`shared/src/spring.ts`).

Tuning: `MOVE` in `packages/shared/src/movement.ts`.
