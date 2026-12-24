import * as THREE from "three";

// Keep cutout materials in the depth pass, but avoid opaque shadows from
// translucent effects and surfaces.
export function markShadowMeshes(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    object.castShadow = materials.some((material) => !material.transparent || material.alphaTest > 0);
    object.receiveShadow = true;
  });
}

// A small shadow region follows the spectator. Snap it to a grid to reduce
// shimmer, and refresh animated shadows at a bounded rate during playback.
export class SpectatorSun {
  private readonly light = new THREE.DirectionalLight(0xffffff, 2.5);
  private readonly offset = new THREE.Vector3(-500, -1200, 2600).normalize().multiplyScalar(8000);
  private readonly focus = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly next = new THREE.Vector3();
  private dirty = true;
  private lastUpdate = -Infinity;
  private lastReplayTime = -Infinity;

  constructor(scene: THREE.Scene, private readonly renderer: THREE.WebGLRenderer) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    this.light.castShadow = true;
    const size = Math.min(1024, renderer.capabilities.maxTextureSize);
    this.light.shadow.mapSize.set(size, size);
    const camera = this.light.shadow.camera;
    camera.left = camera.bottom = -1400;
    camera.right = camera.top = 1400;
    camera.near = 1;
    camera.far = 16000;
    camera.updateProjectionMatrix();
    this.light.shadow.bias = -0.00015;
    this.light.shadow.normalBias = 1.5;
    scene.add(this.light, this.light.target);
  }

  invalidate(): void { this.dirty = true; }

  update(eye: THREE.Vector3, replayTime: number): void {
    const snap = (value: number) => Math.round(value / 256) * 256;
    this.next.set(snap(eye.x), snap(eye.y), snap(eye.z - 64));
    const now = performance.now();
    if (!this.next.equals(this.focus) && (this.dirty || now - this.lastUpdate >= 100)) {
      this.focus.copy(this.next);
      this.light.target.position.copy(this.focus);
      this.light.position.copy(this.focus).add(this.offset);
      this.dirty = true;
    }
    const elapsed = Math.abs(replayTime - this.lastReplayTime);
    if (this.dirty || (elapsed > 0.001 && now - this.lastUpdate >= 100)) {
      this.renderer.shadowMap.needsUpdate = true;
      this.lastUpdate = now;
      this.lastReplayTime = replayTime;
      this.dirty = false;
    }
  }

  dispose(): void { this.light.shadow.dispose(); }
}
