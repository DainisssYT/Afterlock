import * as THREE from "three";
import { markShadowMeshes } from "./spectator-lighting.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { invoke } from "@tauri-apps/api/core";
import { gltfToSourceMatrix, loadLocalGlb } from "./deadlock-world-scene.js";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";

export interface SpectatorMarker {
  id: string;
  kind: string;
  team: number | null;
  x: number;
  y: number;
  z: number;
  yaw: number | null;
  speed: number;
  stale?: boolean;
}

interface Actor {
  key: string;
  root: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  idle: THREE.AnimationAction | null;
  run: THREE.AnimationAction | null;
  current: THREE.AnimationAction | null;
}

function modelKey(kind: string, team: number | null): string | null {
  if (["trooper", "patron"].includes(kind)) return team === 2 || team === 3 ? `${kind}:${team}` : null;
  if (kind === "crate") return "wooden_crate";
  if (kind === "base_guardian") return "guardian";
  return ["wooden_crate", "metal_crate", "crate", "guardian", "base_guardian", "walker", "mid_boss", "urn", "sinners_sacrifice"]
    .includes(kind) ? kind : null;
}

export class DeadlockActors {
  readonly root = new THREE.Group();
  private readonly models = new Map<string, Promise<GLTF>>();
  private readonly actors = new Map<string, Actor>();
  private readonly pending = new Map<string, string>();
  private readonly failed = new Set<string>();
  private wanted = new Map<string, string>();
  private path = "";
  private generation = 0;

  constructor(private readonly changed: () => void) {}

  private load(kind: string, team: number | null, key: string): Promise<GLTF> {
    let promise = this.models.get(key);
    if (!promise) {
      promise = invoke<string>("prepare_deadlock_spectator_actor", { replayPath: this.path, kind, team })
        .then(loadLocalGlb);
      this.models.set(key, promise);
    }
    return promise;
  }

  private create(asset: GLTF, key: string, kind: string): Actor {
    const root = new THREE.Group();
    const basis = new THREE.Group();
    basis.matrixAutoUpdate = false;
    basis.matrix.copy(gltfToSourceMatrix());
    if (kind === "wooden_crate" || kind === "crate") basis.matrix.scale(new THREE.Vector3(0.8, 0.8, 0.8));
    if (kind === "walker") basis.matrix.scale(new THREE.Vector3(0.85, 0.85, 0.85));
    const model = clone(asset.scene);
    markShadowMeshes(model);
    model.traverse((object) => {
      // Fracture and damaged-head variants are exported alongside the intact model.
      if (object instanceof THREE.Mesh && /fractured|physics|head_health_(mid|low)/i.test(object.name + " " + object.geometry.name)) {
        object.visible = false;
      }
    });
    basis.add(model);
    root.add(basis);
    const mixer = asset.animations.length ? new THREE.AnimationMixer(model) : null;
    const idleClip = asset.animations.find((clip) => /(?:^|\/)(?:primary_idle_no_target|primary_stand_idle|boss_tier1_stand_idle|shielded_idle|unshielded_idle|idle(?:_has_target)?)$/i.test(clip.name))
      ?? asset.animations.find((clip) => /idle/i.test(clip.name));
    const runClip = asset.animations.find((clip) => /(?:no_target_run_center|primary_run_center|walk_center|(?:^|\/)run)$/i.test(clip.name))
      ?? asset.animations.find((clip) => /run|walk/i.test(clip.name));
    const idle = mixer && idleClip ? mixer.clipAction(idleClip) : null;
    const run = mixer && runClip ? mixer.clipAction(runClip) : null;
    const current = idle ?? run;
    current?.play();
    return { key, root, mixer, idle, run, current };
  }

  update(path: string, markers: SpectatorMarker[], camera: THREE.Vector3, time: number): Set<string> {
    if (path !== this.path) { this.reset(); this.path = path; }
    const wanted = new Map<string, string>();
    const visible = new Set<string>();
    for (const marker of markers) {
      // Last-seen entities remain faded markers instead of looking live.
      if (marker.stale) continue;
      const key = modelKey(marker.kind, marker.team);
      if (!key || Math.hypot(marker.x - camera.x, marker.y - camera.y, marker.z - camera.z) > 10_000) continue;
      wanted.set(marker.id, key);
      const previous = this.actors.get(marker.id);
      if (previous && previous.key !== key) { this.remove(marker.id, previous); }
      const actor = this.actors.get(marker.id);
      if (actor) {
        actor.root.position.set(marker.x, marker.y, marker.z);
        actor.root.rotation.z = marker.yaw ?? (marker.team === 3 ? Math.PI : 0);
        const next = marker.speed > 20 ? actor.run ?? actor.idle : actor.idle ?? actor.run;
        if (next !== actor.current) {
          actor.current?.stop();
          next?.reset().play();
          actor.current = next;
        }
        if (actor.mixer && actor.current) actor.mixer.setTime(time % Math.max(0.01, actor.current.getClip().duration));
        visible.add(marker.id);
      } else if (!this.pending.has(marker.id) && !this.failed.has(key)) {
        this.pending.set(marker.id, key);
        const generation = this.generation;
        void this.load(marker.kind, marker.team, key).then((asset) => {
          if (generation !== this.generation || this.wanted.get(marker.id) !== key) return;
          const created = this.create(asset, key, marker.kind);
          this.actors.set(marker.id, created);
          this.root.add(created.root);
        }).catch(() => { if (generation === this.generation) this.failed.add(key); })
          .finally(() => {
            if (generation !== this.generation) return;
            this.pending.delete(marker.id);
            this.changed();
          });
      }
    }
    this.wanted = wanted;
    for (const [id, actor] of this.actors) if (wanted.get(id) !== actor.key) this.remove(id, actor);
    return visible;
  }

  private remove(id: string, actor: Actor): void {
    this.root.remove(actor.root);
    actor.mixer?.stopAllAction();
    if (actor.mixer) actor.mixer.uncacheRoot(actor.mixer.getRoot());
    this.actors.delete(id);
  }

  reset(): void {
    this.generation++;
    for (const [id, actor] of this.actors) this.remove(id, actor);
    // Model geometry and textures are shared by all actor clones. They can be
    // released after the last clone, including models still being loaded.
    for (const promise of this.models.values()) void promise.then((asset) => {
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      asset.scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        geometries.add(object.geometry);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          materials.add(material);
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
        }
      });
      geometries.forEach((value) => value.dispose());
      materials.forEach((value) => value.dispose());
      textures.forEach((value) => value.dispose());
    }).catch(() => undefined);
    this.models.clear();
    this.pending.clear();
    this.failed.clear();
    this.wanted.clear();
    this.path = "";
  }
}
