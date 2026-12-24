import * as THREE from "three";

export type SpectatorCameraMode = "shoulder" | "eye";

// Replay samples describe the pawn's eye and aim, not the complete third person
// camera rig. Reconstruct a shoulder offset and shorten it at world surfaces.
export class SpectatorCameraRig {
  private readonly ray = new THREE.Raycaster();
  private readonly meshes: Array<{ mesh: THREE.Mesh; bounds: THREE.Box3 }> = [];
  private worldGroups: THREE.Object3D[] = [];
  private readonly lastEye = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastDesired = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly resolved = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly hit = new THREE.Vector3();

  resolve(eye: THREE.Vector3, yaw: number, pitch: number, mode: SpectatorCameraMode,
          world: THREE.Group): { position: THREE.Vector3; target: THREE.Vector3; showPawn: boolean } {
    const forward = new THREE.Vector3(Math.cos(yaw), Math.sin(yaw), 0);
    const right = new THREE.Vector3(Math.sin(yaw), -Math.cos(yaw), 0);
    const aim = new THREE.Vector3(forward.x * Math.cos(pitch), forward.y * Math.cos(pitch), -Math.sin(pitch));
    const target = eye.clone().addScaledVector(aim, 1024);
    if (mode === "eye") return { position: eye.clone(), target, showPawn: false };

    const desired = eye.clone().addScaledVector(forward, -160).addScaledVector(right, 38);
    desired.z += 18;
    const changed = world.children.length !== this.worldGroups.length ||
      world.children.some((group, i) => group !== this.worldGroups[i]);
    if (changed) {
      this.worldGroups = [...world.children];
      this.meshes.length = 0;
      world.updateWorldMatrix(true, true);
      world.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        if (object instanceof THREE.InstancedMesh && !object.boundingBox) object.computeBoundingBox();
        if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
        const bounds = object instanceof THREE.InstancedMesh ? object.boundingBox : object.geometry.boundingBox;
        if (bounds) this.meshes.push({
          mesh: object, bounds: bounds.clone().applyMatrix4(object.matrixWorld),
        });
      });
    }
    if (changed || eye.distanceToSquared(this.lastEye) > 64 || desired.distanceToSquared(this.lastDesired) > 64) {
      this.lastEye.copy(eye);
      this.lastDesired.copy(desired);
      this.direction.subVectors(desired, eye);
      const distance = this.direction.length();
      this.direction.normalize();
      this.ray.set(eye, this.direction);
      this.ray.near = 2;
      this.ray.far = distance;
      const candidates = this.meshes.filter(({ bounds }) => this.ray.ray.intersectBox(bounds, this.hit));
      const intersections = this.ray.intersectObjects(candidates.map(({ mesh }) => mesh), false);
      const length = intersections.length ? Math.max(0, intersections[0].distance - 10) : distance;
      this.resolved.copy(eye).addScaledVector(this.direction, length);
    }
    return { position: this.resolved.clone(), target, showPawn: this.resolved.distanceToSquared(eye) > 35 * 35 };
  }
}
