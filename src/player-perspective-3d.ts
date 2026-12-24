import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { invoke } from "@tauri-apps/api/core";
import { DeadlockWorldScene, gltfToSourceMatrix, loadLocalGlb } from "./deadlock-world-scene.js";
import { DeadlockActors, type SpectatorMarker } from "./deadlock-actors.js";

export interface Perspective3DPlayer {
  slot: number;
  hero_id: number | null;
  x: number | null;
  y: number | null;
  z: number | null;
  camera_yaw: number | null;
  health: number | null;
  max_health: number | null;
  is_stale: boolean;
  speed: number;
}

export interface Perspective3DMarker extends SpectatorMarker {
  colour: string;
}

interface ModelAsset {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

interface CharacterActor {
  heroId: number;
  root: THREE.Group;
  mixer: THREE.AnimationMixer;
  idle: THREE.AnimationAction | null;
  run: THREE.AnimationAction | null;
  current: THREE.AnimationAction | null;
  lastUpdate: number;
}

const MAP_TEXTURE_Z = 0;

function yawDegrees(value: number | null): number {
  return Number.isFinite(value) ? (value as number) * Math.PI / 180 : 0;
}

export class PlayerPerspective3D {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(74, 1, 1, 48_000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly onModelReady: () => void;
  private readonly world: DeadlockWorldScene;
  private readonly actors: DeadlockActors;
  private readonly playerLayer = new THREE.Group();
  private readonly markerLayer = new THREE.Group();
  private readonly markerGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly markerMeshes: Array<THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>> = [];
  private readonly modelPromises = new Map<number, Promise<ModelAsset>>();
  private readonly readyHeroModels = new Set<number>();
  private readonly characterActors = new Map<number, CharacterActor>();
  private replayPath = "";
  private mapTexture: THREE.CanvasTexture | null = null;
  private mapPlane: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private mapRadius = 0;
  private loadFailure = "";
  private worldEnabled = false;

  constructor(canvas: HTMLCanvasElement, onModelReady: () => void) {
    this.onModelReady = onModelReady;
    this.world = new DeadlockWorldScene(onModelReady);
    this.actors = new DeadlockActors(onModelReady);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor("#101922", 1);
    this.camera.up.set(0, 0, 1);
    this.scene.add(new THREE.AmbientLight(0xffffff, 2.0));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.5);
    keyLight.position.set(-500, -1200, 2600);
    this.scene.add(keyLight);
    this.scene.add(this.world.root, this.actors.root, this.playerLayer, this.markerLayer);
  }

  get status(): string {
    if (this.loadFailure) return this.loadFailure;
    if (this.worldEnabled) return this.world.status;
    if (this.readyHeroModels.size > 0) return "Deadlock hero models loaded from this PC";
    if (this.modelPromises.size > 0) return "Downloading converter and preparing Deadlock hero models";
    return "3D camera ready · waiting for visible players";
  }

  private getModel(heroId: number): Promise<ModelAsset> {
    const existing = this.modelPromises.get(heroId);
    if (existing) return existing;
    const pending = invoke<string>("prepare_deadlock_hero_model", {
      heroId,
      replayPath: this.replayPath,
    }).then(loadLocalGlb).then((gltf) => ({
      scene: gltf.scene,
      animations: gltf.animations,
    })).then((asset) => {
      this.readyHeroModels.add(heroId);
      this.onModelReady();
      return asset;
    }).catch((error: unknown) => {
      this.loadFailure = error instanceof Error ? error.message : String(error);
      throw error;
    });
    this.modelPromises.set(heroId, pending);
    return pending;
  }

  private ensureCharacter(player: Perspective3DPlayer): void {
    if (player.hero_id === null) return;
    const heroId = player.hero_id;
    const previous = this.characterActors.get(player.slot);
    if (previous?.heroId === heroId) return;
    if (previous) {
      this.playerLayer.remove(previous.root);
      previous.mixer.stopAllAction();
      this.characterActors.delete(player.slot);
    }
    void this.getModel(heroId).then((asset) => {
      if (this.characterActors.has(player.slot)) return;
      const root = new THREE.Group();
      const model = new THREE.Group();
      model.matrixAutoUpdate = false;
      model.matrix.copy(gltfToSourceMatrix());
      model.add(clone(asset.scene));
      root.add(model);
      const mixer = new THREE.AnimationMixer(root);
      const idleClip = asset.animations.find((clip) => /stand_idle|idle/i.test(clip.name));
      const runClip = asset.animations.find((clip) => /run_center|run/i.test(clip.name));
      const idle = idleClip ? mixer.clipAction(idleClip) : null;
      const run = runClip ? mixer.clipAction(runClip) : null;
      const current = idle ?? run;
      current?.play();
      this.playerLayer.add(root);
      this.characterActors.set(player.slot, {
        heroId, root, mixer, idle, run, current, lastUpdate: performance.now(),
      });
    }).catch(() => undefined);
  }

  private setMapTexture(canvas: HTMLCanvasElement, radius: number, floorZ: number): void {
    if (this.mapTexture === null) {
      this.mapTexture = new THREE.CanvasTexture(canvas);
      this.mapTexture.colorSpace = THREE.SRGBColorSpace;
      this.mapTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    } else {
      this.mapTexture.image = canvas;
      this.mapTexture.needsUpdate = true;
    }
    if (this.mapPlane && this.mapRadius !== radius) {
      this.scene.remove(this.mapPlane);
      this.mapPlane.geometry.dispose();
      this.mapPlane.material.dispose();
      this.mapPlane = null;
    }
    if (!this.mapPlane) {
      const material = new THREE.MeshBasicMaterial({
        map: this.mapTexture,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      this.mapPlane = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), material);
      this.mapPlane.position.z = floorZ + MAP_TEXTURE_Z;
      this.scene.add(this.mapPlane);
      this.mapRadius = radius;
    } else {
      this.mapPlane.position.z = floorZ + MAP_TEXTURE_Z;
      this.mapPlane.material.map = this.mapTexture;
      this.mapPlane.material.needsUpdate = true;
    }
  }

  render(options: {
    width: number;
    height: number;
    radius: number;
    replayPath: string;
    mapName: string;
    mapTexture: HTMLCanvasElement | null;
    camera: { x: number; y: number; z: number; yaw: number; pitch: number };
    localSlot: number;
    players: Perspective3DPlayer[];
    markers: Perspective3DMarker[];
    timeSeconds: number;
    localHeroId: number | null;
    floorZ: number;
  }): boolean {
    if (options.width <= 0 || options.height <= 0 || options.radius <= 0) return false;
    this.replayPath = options.replayPath;
    this.renderer.setSize(Math.max(1, Math.round(options.width)), Math.max(1, Math.round(options.height)), false);
    this.camera.aspect = options.width / options.height;
    this.camera.far = Math.max(24_000, options.radius * 2.5);
    this.camera.updateProjectionMatrix();
    this.camera.position.set(options.camera.x, options.camera.y, options.camera.z);
    const yaw = yawDegrees(options.camera.yaw);
    const pitch = options.camera.pitch * Math.PI / 180;
    this.camera.lookAt(
      options.camera.x + Math.cos(yaw) * Math.cos(pitch) * 100,
      options.camera.y + Math.sin(yaw) * Math.cos(pitch) * 100,
      options.camera.z - Math.sin(pitch) * 100,
    );

    this.worldEnabled = /midtown/i.test(options.mapName) && !!options.replayPath;
    if (this.worldEnabled) {
      this.world.update(options.replayPath, this.camera.position);
    } else {
      this.world.reset();
    }

    if (options.mapTexture) this.setMapTexture(options.mapTexture, options.radius, options.floorZ);
    // Keep a low fallback surface visible while the local city streams in.
    if (this.mapPlane) this.mapPlane.position.z = options.floorZ - (this.world.hasGeometry ? 2048 : 0);
    if (options.localHeroId !== null) void this.getModel(options.localHeroId).catch(() => undefined);
    const modeled = this.actors.update(options.replayPath, options.markers, this.camera.position, options.timeSeconds);
    while (this.markerMeshes.length < options.markers.length) {
      const mesh = new THREE.Mesh(this.markerGeometry, new THREE.MeshStandardMaterial({ roughness: 0.86 }));
      this.markerMeshes.push(mesh);
      this.markerLayer.add(mesh);
    }
    this.markerMeshes.forEach((mesh, index) => {
      const marker = options.markers[index];
      if (!marker) {
        mesh.visible = false;
        return;
      }
      mesh.visible = !modeled.has(marker.id);
      const height = marker.kind.includes("crate") || marker.kind === "breakable" ? 42
        : marker.kind === "trooper" || marker.kind === "neutral" ? 56
        : marker.kind === "guardian" || marker.kind === "walker" || marker.kind === "mid_boss" ? 110
        : 32;
      const size = marker.kind.includes("crate") || marker.kind === "breakable" ? 34 : 18;
      mesh.scale.set(size, size, height);
      mesh.position.set(marker.x, marker.y, marker.z + height / 2);
      mesh.material.color.set(marker.colour);
      mesh.material.transparent = marker.stale === true;
      mesh.material.opacity = marker.stale === true ? 0.45 : 1;
    });

    const visibleSlots = new Set<number>();
    for (const player of options.players) {
      if (player.slot === options.localSlot || player.x === null || player.y === null) continue;
      const dx = player.x - options.camera.x;
      const dy = player.y - options.camera.y;
      const depth = dx * Math.cos(yaw) + dy * Math.sin(yaw);
      const side = -dx * Math.sin(yaw) + dy * Math.cos(yaw);
      if (depth < 0 || depth > Math.min(options.radius * 1.5, 11_000) || Math.abs(side) > depth * 1.7 + 160) {
        const actor = this.characterActors.get(player.slot);
        if (actor) actor.root.visible = false;
        continue;
      }
      visibleSlots.add(player.slot);
      this.ensureCharacter(player);
      const actor = this.characterActors.get(player.slot);
      if (!actor || actor.heroId !== player.hero_id) continue;
      actor.root.position.set(player.x, player.y, player.z ?? options.floorZ);
      actor.root.rotation.z = yawDegrees(player.camera_yaw);
      const next = player.speed > 80 ? (actor.run ?? actor.current) : (actor.idle ?? actor.current);
      if (next && next !== actor.current) {
        actor.current?.crossFadeTo(next, 0.18, false);
        next.reset().play();
        actor.current = next;
      }
      const now = performance.now();
      actor.mixer.update(Math.min(0.08, (now - actor.lastUpdate) / 1000));
      actor.lastUpdate = now;
    }
    for (const [slot, actor] of this.characterActors) {
      actor.root.visible = visibleSlots.has(slot);
    }

    this.renderer.render(this.scene, this.camera);
    return true;
  }

  dispose(): void {
    this.world.reset();
    this.actors.reset();
    this.renderer.dispose();
    this.mapTexture?.dispose();
    this.mapPlane?.geometry.dispose();
    this.mapPlane?.material.dispose();
    this.markerGeometry.dispose();
    this.markerMeshes.forEach((mesh) => mesh.material.dispose());
    this.markerMeshes.length = 0;
    this.markerLayer.clear();
    this.playerLayer.clear();
    this.characterActors.clear();
    this.readyHeroModels.clear();
  }
}
