import { Color3, Color4, Mesh, MeshBuilder, StandardMaterial, type InstancedMesh, type Scene, type ShadowGenerator } from '@babylonjs/core';
import type { CoinDrop } from '@party/shared/game.ts';
import type { Vec3 } from '@party/shared/items.ts';

/*
 * Coins lying on the board (dropped when someone took damage): spinning, bobbing gold coins.
 * Coins only the attacker may take sit on a ring in the attacker's color. New drops fly out of
 * the player in an arc. Two instanced meshes (coins, rings): a couple of draw calls for all of them.
 */

interface Live { d: CoinDrop; coin: InstancedMesh; ring: InstancedMesh | null; t: number; from: Vec3 | null; phase: number }

const FLY = 0.55;

export class CoinDrops {
  private coin: Mesh;
  private ring: Mesh;
  private live = new Map<number, Live>();
  /** drop id -> where it flies out from (set by the coinDrop event, before the view arrives) */
  private pendingFrom = new Map<number, Vec3>();
  private time = 0;

  constructor(scene: Scene, shadow: ShadowGenerator) {
    const gold = new StandardMaterial('dropGold', scene);
    gold.diffuseColor = new Color3(1, 0.78, 0.2);
    gold.emissiveColor = new Color3(0.45, 0.3, 0.02);
    gold.specularColor = new Color3(0.9, 0.8, 0.4);
    this.coin = MeshBuilder.CreateCylinder('dropCoin', { diameter: 0.5, height: 0.08, tessellation: 12 }, scene);
    this.coin.convertToFlatShadedMesh();
    this.coin.material = gold;
    this.coin.isPickable = false;
    this.coin.setEnabled(false);
    shadow.addShadowCaster(this.coin, false);

    const rm = new StandardMaterial('dropRing', scene);
    rm.diffuseColor = Color3.White();
    rm.emissiveColor = new Color3(0.35, 0.35, 0.35);
    rm.alpha = 0.75;
    this.ring = MeshBuilder.CreateTorus('dropRing', { diameter: 0.62, thickness: 0.07, tessellation: 14 }, scene);
    this.ring.material = rm;
    this.ring.isPickable = false;
    this.ring.registerInstancedBuffer('color', 4);
    this.ring.instancedBuffers.color = new Color4(1, 1, 1, 1);
    this.ring.setEnabled(false);
  }

  /** coins flew out of a player at `o` (event arrives before / with the view) */
  dropped(o: Vec3, drops: CoinDrop[]) {
    for (const d of drops) {
      this.pendingFrom.set(d.i, { ...o });
      const l = this.live.get(d.i);
      if (l && l.t < 0.05) l.from = { ...o };
    }
  }

  /** position of a coin (for the pick-up flight) */
  posOf(i: number): Vec3 | undefined {
    const l = this.live.get(i);
    return l ? { x: l.coin.position.x, y: l.coin.position.y, z: l.coin.position.z } : undefined;
  }

  /** match the server's list (call every frame with GameView.drops) */
  sync(drops: readonly CoinDrop[], colorOf: (id: number) => string, round: number) {
    const seen = new Set<number>();
    for (const d of drops) {
      seen.add(d.i);
      let l = this.live.get(d.i);
      if (!l) {
        const coin = this.coin.createInstance('dc');
        coin.isPickable = false;
        l = { d, coin, ring: null, t: 0, from: this.pendingFrom.get(d.i) ?? null, phase: Math.random() * 6 };
        this.pendingFrom.delete(d.i);
        this.live.set(d.i, l);
      }
      // locked to the attacker: ring in their color (gone once everyone may take it)
      const locked = d.owner >= 0 && round < d.free;
      if (locked && !l.ring) {
        l.ring = this.ring.createInstance('dr');
        l.ring.isPickable = false;
        l.ring.instancedBuffers.color = Color4.FromHexString(colorOf(d.owner) + 'ff');
      } else if (!locked && l.ring) { l.ring.dispose(); l.ring = null; }
    }
    for (const [i, l] of this.live) {
      if (seen.has(i)) continue;
      l.coin.dispose(); l.ring?.dispose();
      this.live.delete(i);
    }
    if (this.pendingFrom.size > 64) this.pendingFrom.clear();
  }

  update(dt: number) {
    this.time += dt;
    for (const l of this.live.values()) {
      l.t += dt;
      const d = l.d;
      const bob = 0.32 + Math.sin(this.time * 3 + l.phase) * 0.06;
      let x = d.x, y = d.y + bob, z = d.z;
      if (l.from && l.t < FLY) {
        const u = l.t / FLY;
        x = l.from.x + (d.x - l.from.x) * u;
        z = l.from.z + (d.z - l.from.z) * u;
        y = l.from.y + (d.y + bob - l.from.y) * u + Math.sin(Math.PI * u) * 1.6;
      }
      l.coin.position.set(x, y, z);
      l.coin.rotation.set(Math.PI / 2, this.time * 3 + l.phase, 0);
      if (l.ring) { l.ring.position.set(d.x, d.y + 0.05, d.z); }
    }
  }

  clear() {
    for (const l of this.live.values()) { l.coin.dispose(); l.ring?.dispose(); }
    this.live.clear();
    this.pendingFrom.clear();
  }
}
