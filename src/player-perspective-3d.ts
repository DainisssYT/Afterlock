import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { invoke } from "@tauri-apps/api/core";
import { DeadlockWorldScene, gltfToSourceMatrix, loadLocalGlb } from "./deadlock-world-scene.js";
import { DeadlockActors, type SpectatorMarker } from "./deadlock-actors.js";
import { SpectatorCameraRig, type SpectatorCameraMode } from "./spectator-camera.js";
import { estimateHeroEyeHeight, HeroViewArms } from "./hero-view-arms.js";
import { markShadowMeshes, SpectatorSun } from "./spectator-lighting.js";
import { isMidtownReplayMap } from "./deadlock-world-index.js";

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
  movement_yaw: number | null;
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
  runs: Map<RunDirection, THREE.AnimationAction>;
  current: THREE.AnimationAction | null;
}

const MAP_TEXTURE_Z = 0;
const HERO_IDLE_CLIPS = ["primary_stand_idle", "out_of_combat_stand_idle", "primary_idle_no_target", "item_stand_idle"];
type RunDirection = "forward" | "back" | "right" | "left";

function runDirection(movementYaw: number | null, facingYaw: number): RunDirection {
  if (movementYaw === null || !Number.isFinite(movementYaw)) return "forward";
  const delta = (movementYaw - facingYaw) * Math.PI / 180;
  const forward = Math.cos(delta), left = Math.sin(delta);
  if (Math.abs(forward) >= Math.abs(left)) return forward >= 0 ? "forward" : "back";
  return left >= 0 ? "left" : "right";
}

function yawDegrees(value: number | null): number {
  return Number.isFinite(value) ? (value as number) * Math.PI / 180 : 0;
}

function heroClip(clips: THREE.AnimationClip[], names: string[]): THREE.AnimationClip | null {
  for (const name of names) {
    const clip = clips.find((candidate) => candidate.name.split("/").pop()?.toLowerCase() === name);
    if (clip) return clip;
  }
  return null;
}

export class PlayerPerspective3D {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(74, 1, 1, 48_000);
  private readonly eyeScene = new THREE.Scene();
  private readonly eyeCamera = new THREE.PerspectiveCamera(74, 1, 1, 48_000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sun: SpectatorSun;
  private readonly onModelReady: () => void;
  private readonly world: DeadlockWorldScene;
  private readonly actors: DeadlockActors;
  private readonly playerLayer = new THREE.Group();
  private readonly markerLayer = new THREE.Group();
  private readonly markerGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly markerMeshes: Array<THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>> = [];
  private readonly modelPromises = new Map<number, Promise<ModelAsset>>();
  private readonly readyHeroModels = new Set<number>();
  private readonly heroEyeHeights = new Map<number, number>();
  private readonly staticHeroModels = new Set<number>();
  private readonly characterActors = new Map<number, CharacterActor>();
  private readonly pendingCharacters = new Map<number, number>();
  private readonly cameraRig = new SpectatorCameraRig();
  private eyeArms: HeroViewArms | null = null;
  private eyeHeroId: number | null = null;
  private eyeUnavailable = false;
  private eyeMode = false;
  private generation = 0;
  private replayPath = "";
  private mapTexture: THREE.CanvasTexture | null = null;
  private mapPlane: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private mapRadius = 0;
  private loadFailure = "";
  private worldEnabled = false;
  private readyFrame: number | undefined;

  constructor(canvas: HTMLCanvasElement, onModelReady: () => void) {
    // Several actors can share one asynchronously loaded model. Repaint once
    // per frame when they become ready rather than once per actor.
    this.onModelReady = () => {
      if (this.readyFrame !== undefined) return;
      this.readyFrame = window.requestAnimationFrame(() => {
        this.readyFrame = undefined;
        onModelReady();
      });
    };
    const changed = () => { this.sun.invalidate(); this.onModelReady(); };
    this.world = new DeadlockWorldScene(changed);
    this.actors = new DeadlockActors(changed);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor("#101922", 1);
    this.camera.up.set(0, 0, 1);
    this.scene.add(new THREE.AmbientLight(0xffffff, 2.0));
    this.sun = new SpectatorSun(this.scene, this.renderer);
    this.eyeScene.add(new THREE.AmbientLight(0xffffff, 2.0));
    const eyeLight = new THREE.DirectionalLight(0xffffff, 2.5);
    eyeLight.position.set(-500, -1200, 2600);
    this.eyeScene.add(eyeLight);
    this.scene.add(this.world.root, this.actors.root, this.playerLayer, this.markerLayer);
  }

  get status(): string {
    if (this.loadFailure) return this.loadFailure;
    const eyeStatus = !this.eyeMode ? "" : this.eyeHeroId === null ? " · eye view hero unknown"
      : this.eyeUnavailable ? " · eye view arms unavailable for this hero"
      : this.eyeArms ? " · reconstructed eye view arms" : " · preparing eye view arms";
    if (this.worldEnabled) return this.world.status +
      (this.staticHeroModels.size ? " · some hero clips unavailable" : "") + eyeStatus;
    if (this.readyHeroModels.size > 0) return "Deadlock hero models loaded from this PC" +
      (this.staticHeroModels.size ? " · some hero clips unavailable" : "") + eyeStatus;
    if (this.modelPromises.size > 0) return "Downloading converter and preparing Deadlock hero models";
    return "3D camera ready · waiting for visible players";
  }

  private getModel(heroId: number): Promise<ModelAsset> {
    const existing = this.modelPromises.get(heroId);
    if (existing) return existing;
    const generation = this.generation;
    const pending = invoke<string>("prepare_deadlock_hero_model", {
      heroId,
      replayPath: this.replayPath,
    }).then(loadLocalGlb).then((gltf) => ({
      scene: gltf.scene,
      animations: gltf.animations,
    })).then((asset) => {
      if (generation === this.generation) {
        this.readyHeroModels.add(heroId);
        const height = estimateHeroEyeHeight(asset.scene);
        if (height !== null) this.heroEyeHeights.set(heroId, height);
        this.onModelReady();
      }
      return asset;
    }).catch((error: unknown) => {
      if (generation === this.generation) {
        this.loadFailure = error instanceof Error ? error.message : String(error);
        this.onModelReady();
      }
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
    if (this.pendingCharacters.get(player.slot) === heroId) return;
    if (previous) {
      this.playerLayer.remove(previous.root);
      previous.mixer.stopAllAction();
      this.characterActors.delete(player.slot);
    }
    const generation = this.generation;
    this.pendingCharacters.set(player.slot, heroId);
    void this.getModel(heroId).then((asset) => {
      if (generation !== this.generation || this.pendingCharacters.get(player.slot) !== heroId) return;
      this.pendingCharacters.delete(player.slot);
      const root = new THREE.Group();
      const model = new THREE.Group();
      model.matrixAutoUpdate = false;
      model.matrix.copy(gltfToSourceMatrix());
      const character = clone(asset.scene);
      markShadowMeshes(character);
      model.add(character);
      root.add(model);
      const mixer = new THREE.AnimationMixer(root);
      const idleClip = heroClip(asset.animations, HERO_IDLE_CLIPS);
      const families = ["primary", "out_of_combat", "no_target", "item"];
      const runClip = heroClip(asset.animations, families.map((family) => `${family}_run_center`));
      if (!idleClip || !runClip) this.staticHeroModels.add(heroId);
      const idle = idleClip ? mixer.clipAction(idleClip) : null;
      const runs = new Map<RunDirection, THREE.AnimationAction>();
      if (runClip) runs.set("forward", mixer.clipAction(runClip));
      for (const [direction, suffix] of [["back", "s"], ["right", "e"], ["left", "w"]] as const) {
        const clip = heroClip(asset.animations, families.map((family) => `${family}_run_${suffix}`));
        if (clip) runs.set(direction, mixer.clipAction(clip));
      }
      const current = idle ?? runs.get("forward") ?? null;
      current?.play();
      this.playerLayer.add(root);
      this.characterActors.set(player.slot, {
        heroId, root, mixer, idle, runs, current,
      });
      this.sun.invalidate();
      this.onModelReady();
    }).catch(() => {
      // Avoid retrying a failed conversion on every playback frame.
    });
  }

  private clearEyeArms(): void {
    if (this.eyeArms) {
      this.eyeScene.remove(this.eyeArms.root);
      this.eyeArms.dispose();
    }
    this.eyeArms = null;
    this.eyeHeroId = null;
    this.eyeUnavailable = false;
  }

  private ensureEyeArms(heroId: number | null): void {
    if (heroId === this.eyeHeroId) return;
    this.clearEyeArms();
    if (heroId === null) return;
    this.eyeHeroId = heroId;
    const generation = this.generation;
    void this.getModel(heroId).then((asset) => {
      if (generation !== this.generation || this.eyeHeroId !== heroId) return;
      this.eyeArms = HeroViewArms.create(asset.scene, heroClip(asset.animations, HERO_IDLE_CLIPS));
      this.eyeUnavailable = !this.eyeArms;
      if (this.eyeArms) this.eyeScene.add(this.eyeArms.root);
      this.onModelReady();
    }).catch(() => undefined);
  }

  private resetCharacters(): void {
    this.generation++;
    this.clearEyeArms();
    for (const actor of this.characterActors.values()) actor.mixer.stopAllAction();
    this.playerLayer.clear();
    this.characterActors.clear();
    this.pendingCharacters.clear();
    this.modelPromises.clear();
    this.readyHeroModels.clear();
    this.heroEyeHeights.clear();
    this.staticHeroModels.clear();
    this.loadFailure = "";
  }

  private setMapTexture(canvas: HTMLCanvasElement, radius: number, floorZ: number): void {
    if (this.mapTexture === null) {
      this.mapTexture = new THREE.CanvasTexture(canvas);
      this.mapTexture.colorSpace = THREE.SRGBColorSpace;
      this.mapTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    } else if (this.mapTexture.image !== canvas) {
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
    }
  }

  render(options: {
    width: number;
    height: number;
    radius: number;
    replayPath: string;
    mapName: string;
    mapTexture: HTMLCanvasElement | null;
    camera: { x: number; y: number; z: number; yaw: number; pitch: number; roll: number;
      height: number; heightRecorded: boolean };
    cameraMode: SpectatorCameraMode;
    localSlot: number;
    players: Perspective3DPlayer[];
    markers: Perspective3DMarker[];
    timeSeconds: number;
    localHeroId: number | null;
    floorZ: number;
  }): boolean {
    if (options.width <= 0 || options.height <= 0 || options.radius <= 0) return false;
    if (this.replayPath !== options.replayPath) {
      this.resetCharacters();
      this.replayPath = options.replayPath;
    }
    const width = Math.max(1, Math.round(options.width));
    const height = Math.max(1, Math.round(options.height));
    if (this.renderer.domElement.width !== width || this.renderer.domElement.height !== height) {
      this.renderer.setSize(width, height, false);
    }
    const aspect = options.width / options.height;
    const far = Math.max(24_000, options.radius * 2.5);
    if (this.camera.aspect !== aspect || this.camera.far !== far) {
      this.camera.aspect = aspect;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
      this.eyeCamera.aspect = aspect;
      this.eyeCamera.updateProjectionMatrix();
    }
    const yaw = yawDegrees(options.camera.yaw);
    const pitch = options.camera.pitch * Math.PI / 180;
    const eyeMode = options.cameraMode === "eye";
    if (eyeMode !== this.eyeMode) this.sun.invalidate();
    this.eyeMode = eyeMode;
    if (this.eyeMode) this.ensureEyeArms(options.localHeroId);
    this.worldEnabled = isMidtownReplayMap(options.mapName) && !!options.replayPath;
    if (!options.camera.heightRecorded && options.localHeroId !== null) {
      void this.getModel(options.localHeroId).catch(() => undefined);
    }
    const estimatedHeight = !options.camera.heightRecorded && options.localHeroId !== null
      ? this.heroEyeHeights.get(options.localHeroId) : undefined;
    const eye = new THREE.Vector3(options.camera.x, options.camera.y,
      options.camera.z + (estimatedHeight === undefined ? 0 : estimatedHeight - options.camera.height));
    const rig = this.cameraRig.resolve(eye, yaw, pitch, options.cameraMode, this.world.root);
    this.camera.position.copy(rig.position);
    this.camera.lookAt(rig.target);
    this.camera.rotateZ(-options.camera.roll * Math.PI / 180);
    if (this.worldEnabled) {
      this.world.update(options.replayPath, this.camera.position, rig.target.clone().sub(rig.position));
    } else {
      this.world.reset();
    }

    if (options.mapTexture) this.setMapTexture(options.mapTexture, options.radius, options.floorZ);
    // Keep a low fallback surface visible while the local city streams in.
    if (this.mapPlane) this.mapPlane.position.z = options.floorZ - (this.world.hasGeometry ? 2048 : 0);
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
      const selected = player.slot === options.localSlot;
      if ((selected && !rig.showPawn) || player.x === null || player.y === null) continue;
      const dx = player.x - options.camera.x;
      const dy = player.y - options.camera.y;
      const depth = dx * Math.cos(yaw) + dy * Math.sin(yaw);
      const side = -dx * Math.sin(yaw) + dy * Math.cos(yaw);
      if (!selected && (depth < 0 || depth > Math.min(options.radius * 1.5, 11_000) || Math.abs(side) > depth * 1.7 + 160)) {
        const actor = this.characterActors.get(player.slot);
        if (actor) actor.root.visible = false;
        continue;
      }
      visibleSlots.add(player.slot);
      const character = selected && player.hero_id === null ? { ...player, hero_id: options.localHeroId } : player;
      this.ensureCharacter(character);
      const actor = this.characterActors.get(player.slot);
      if (!actor || actor.heroId !== character.hero_id) continue;
      actor.root.position.set(player.x, player.y, player.z ?? options.floorZ);
      const facing = selected ? options.camera.yaw : player.camera_yaw ?? 0;
      actor.root.rotation.z = yawDegrees(facing);
      const direction = runDirection(player.movement_yaw, facing);
      const next = player.speed > 80
        ? (actor.runs.get(direction) ?? actor.runs.get("forward") ?? actor.current)
        : (actor.idle ?? actor.current);
      if (next && next !== actor.current) {
        actor.current?.stop();
        next.reset().play();
        actor.current = next;
      }
      // Replay time makes seeking and changing playback speed deterministic.
      if (actor.current) actor.mixer.setTime(Math.max(0, options.timeSeconds) % Math.max(0.001, actor.current.getClip().duration));
    }
    for (const [slot, actor] of this.characterActors) {
      actor.root.visible = visibleSlots.has(slot);
    }

    this.sun.update(eye, options.timeSeconds);
    this.renderer.render(this.scene, this.camera);
    if (this.eyeMode && this.eyeArms) {
      this.eyeArms.update(yaw, pitch, options.camera.roll * Math.PI / 180, options.timeSeconds);
      this.eyeCamera.quaternion.copy(this.camera.quaternion);
      this.renderer.autoClear = false;
      try {
        this.renderer.clearDepth();
        this.renderer.render(this.eyeScene, this.eyeCamera);
      } finally {
        this.renderer.autoClear = true;
      }
    }
    return true;
  }

  dispose(): void {
    if (this.readyFrame !== undefined) window.cancelAnimationFrame(this.readyFrame);
    this.readyFrame = undefined;
    this.world.reset();
    this.actors.reset();
    this.renderer.dispose();
    this.sun.dispose();
    this.mapTexture?.dispose();
    this.mapPlane?.geometry.dispose();
    this.mapPlane?.material.dispose();
    this.markerGeometry.dispose();
    this.markerMeshes.forEach((mesh) => mesh.material.dispose());
    this.markerMeshes.length = 0;
    this.markerLayer.clear();
    this.resetCharacters();
  }
}
