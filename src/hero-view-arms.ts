import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { gltfToSourceMatrix } from "./deadlock-world-scene.js";

// Some heroes have no separate view model. Use only triangles weighted to the
// arms and hands of the locally exported character as a fallback for eye view.
const ARM_BONE = /^(?:arm_(?:upper|lower)|upper_?arm|forearm|hand|wrist|palm|finger|thumb)(?:[_. -]|$)/i;
const HAND_BONE = /^hand[_. -](l|r|left|right)$/i;

// Replays do not always contain a usable view height. Eye bones are in the
// same local space as the character; the head bone is a close fallback.
export function estimateHeroEyeHeight(model: THREE.Object3D): number | null {
  model.updateMatrixWorld(true);
  const eyes: number[] = [];
  const anchors: { head: number | null; neck: number | null } = { head: null, neck: null };
  const basis = gltfToSourceMatrix();
  model.traverse((object) => {
    if (!(object instanceof THREE.Bone)) return;
    const name = object.name.toLowerCase();
    if (!/^eye[_. -](?:l|r|left|right)$/.test(name) && !/^head(?:_0)?$/.test(name) && !/^neck(?:_0)?$/.test(name)) return;
    const height = object.getWorldPosition(new THREE.Vector3()).applyMatrix4(basis).z;
    if (!Number.isFinite(height) || height < 40 || height > 160) return;
    if (name.startsWith("eye")) eyes.push(height);
    else if (name.startsWith("head")) anchors.head = height;
    else anchors.neck = height;
  });
  if (eyes.length) return eyes.reduce((sum, height) => sum + height, 0) / eyes.length;
  if (anchors.head === null) return null;
  const offset = anchors.neck === null ? 2 : Math.max(1, Math.min(4, (anchors.head - anchors.neck) * 0.2));
  return anchors.head + offset;
}

interface ArmChain {
  side: number;
  upper: THREE.Bone;
  lower: THREE.Bone;
  hand: THREE.Bone;
  upperRest: THREE.Quaternion;
  lowerRest: THREE.Quaternion;
  handRest: THREE.Quaternion;
  fingers: { index: THREE.Bone; middle: THREE.Bone; little: THREE.Bone } | null;
}

function orientHand(chain: ArmChain): void {
  if (!chain.fingers || !chain.hand.parent) return;
  const { hand, fingers, side } = chain;
  const origin = hand.getWorldPosition(new THREE.Vector3());
  const forward = fingers.middle.getWorldPosition(new THREE.Vector3()).sub(origin).normalize();
  const width = fingers.index.getWorldPosition(new THREE.Vector3())
    .sub(fingers.little.getWorldPosition(new THREE.Vector3()));
  const normal = forward.clone().cross(width).multiplyScalar(side).normalize();
  if (forward.lengthSq() < 0.5 || normal.lengthSq() < 0.5) return;
  const basis = (f: THREE.Vector3, n: THREE.Vector3): THREE.Quaternion => {
    n.addScaledVector(f, -n.dot(f)).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(f, n.clone().cross(f), n));
  };
  const current = basis(forward, normal);
  const target = basis(new THREE.Vector3(1, side * 0.08, -0.2).normalize(), new THREE.Vector3(0, -side, -0.5));
  const world = hand.getWorldQuaternion(new THREE.Quaternion()).premultiply(target.multiply(current.invert()));
  hand.quaternion.copy(hand.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
  hand.updateWorldMatrix(true, true);
}

function rotateToward(bone: THREE.Bone, child: THREE.Bone, target: THREE.Vector3): void {
  const origin = bone.getWorldPosition(new THREE.Vector3());
  const current = child.getWorldPosition(new THREE.Vector3()).sub(origin).normalize();
  const desired = target.clone().sub(origin).normalize();
  if (!current.lengthSq() || !desired.lengthSq() || !bone.parent) return;
  const delta = new THREE.Quaternion().setFromUnitVectors(current, desired);
  const world = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(delta);
  const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  bone.quaternion.copy(parent.multiply(world));
  bone.updateWorldMatrix(true, true);
}

type VertexAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

function compactArms(source: THREE.BufferGeometry, triangles: number[]): THREE.BufferGeometry {
  const remap = new Map<number, number>();
  const indices = triangles.map((old) => {
    let index = remap.get(old);
    if (index === undefined) { index = remap.size; remap.set(old, index); }
    return index;
  });
  const copy = (attribute: VertexAttribute): THREE.BufferAttribute => {
    const values = new Float32Array(remap.size * attribute.itemSize);
    for (const [old, index] of remap) for (let component = 0; component < attribute.itemSize; component++) {
      values[index * attribute.itemSize + component] = attribute.getComponent(old, component);
    }
    return new THREE.BufferAttribute(values, attribute.itemSize);
  };
  const geometry = new THREE.BufferGeometry();
  for (const name of Object.keys(source.attributes)) geometry.setAttribute(name, copy(source.getAttribute(name)));
  const morphs = source.morphAttributes as Record<string, VertexAttribute[]>;
  const targetMorphs = geometry.morphAttributes as Record<string, VertexAttribute[]>;
  for (const name of Object.keys(morphs)) targetMorphs[name] = morphs[name].map(copy);
  geometry.morphTargetsRelative = source.morphTargetsRelative;
  geometry.setIndex(indices);
  return geometry;
}

export class HeroViewArms {
  readonly root = new THREE.Group();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly hidden = new THREE.MeshBasicMaterial({ visible: false });
  private readonly mixer: THREE.AnimationMixer;
  private readonly chains: ArmChain[] = [];

  private constructor(model: THREE.Object3D, idle: THREE.AnimationClip | null) {
    this.mixer = new THREE.AnimationMixer(model);
    if (idle) this.mixer.clipAction(idle).play();
  }

  static create(source: THREE.Object3D, idle: THREE.AnimationClip | null): HeroViewArms | null {
    const model = clone(source);
    const view = new HeroViewArms(model, idle);
    const basis = new THREE.Group();
    basis.matrixAutoUpdate = false;
    basis.matrix.copy(gltfToSourceMatrix());
    const anchor = new THREE.Group();
    anchor.add(basis);
    basis.add(model);
    view.root.add(anchor);
    const hands = new Map<string, THREE.Bone>();
    const upperArms = new Map<string, THREE.Bone>();
    const lowerArms = new Map<string, THREE.Bone>();
    const fingerBones = new Map<string, Map<string, THREE.Bone>>();
    let triangles = 0;
    model.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (!(object instanceof THREE.SkinnedMesh)) { object.material = view.hidden; return; }
      const sourceGeometry = object.geometry;
      const indices = sourceGeometry.getIndex();
      const skinIndex = sourceGeometry.getAttribute("skinIndex");
      const skinWeight = sourceGeometry.getAttribute("skinWeight");
      if (!skinIndex || !skinWeight) { object.material = view.hidden; return; }
      const armBones = object.skeleton.bones.map((bone) => {
        const hand = HAND_BONE.exec(bone.name);
        if (hand) hands.set(/^(?:l|left)$/i.test(hand[1]) ? "left" : "right", bone);
        const segment = /^arm_(upper|lower)[_. -](l|r)$/i.exec(bone.name);
        if (segment) (segment[1].toLowerCase() === "upper" ? upperArms : lowerArms)
          .set(segment[2].toLowerCase() === "l" ? "left" : "right", bone);
        const finger = /^finger_(index|middle|pinky|little)(?:_0)?[_. -](l|r)$/i.exec(bone.name);
        if (finger) {
          const side = finger[2].toLowerCase() === "l" ? "left" : "right";
          const bones = fingerBones.get(side) ?? new Map<string, THREE.Bone>();
          bones.set(finger[1].toLowerCase(), bone);
          fingerBones.set(side, bones);
        }
        return ARM_BONE.test(bone.name);
      });
      const weights = new Float32Array(skinIndex.count);
      for (let vertex = 0; vertex < weights.length; vertex++) {
        for (let component = 0; component < 4; component++) {
          if (armBones[skinIndex.getComponent(vertex, component)]) {
            weights[vertex] += skinWeight.getComponent(vertex, component);
          }
        }
      }
      const selected: number[] = [];
      const count = indices?.count ?? skinIndex.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = indices ? indices.getX(i) : i;
        const b = indices ? indices.getX(i + 1) : i + 1;
        const c = indices ? indices.getX(i + 2) : i + 2;
        if ((weights[a] + weights[b] + weights[c]) / 3 >= 0.65) selected.push(a, b, c);
      }
      if (!selected.length) { object.material = view.hidden; return; }
      // Compact the selected vertices so the eye pass owns its buffers and can
      // release them independently of the shoulder model.
      const geometry = compactArms(sourceGeometry, selected);
      view.geometries.push(geometry);
      object.geometry = geometry;
      object.frustumCulled = false;
      triangles += selected.length / 3;
    });
    if (!triangles || hands.size !== 2) { view.dispose(); return null; }
    for (const side of ["left", "right"]) {
      const upper = upperArms.get(side), lower = lowerArms.get(side), hand = hands.get(side);
      if (!upper || !lower || !hand || lower.parent !== upper || hand.parent !== lower) {
        view.dispose(); return null;
      }
      const fingers = fingerBones.get(side);
      const index = fingers?.get("index"), middle = fingers?.get("middle"), little = fingers?.get("pinky") ?? fingers?.get("little");
      view.chains.push({ side: side === "left" ? 1 : -1, upper, lower, hand,
        upperRest: upper.quaternion.clone(), lowerRest: lower.quaternion.clone(), handRest: hand.quaternion.clone(),
        fingers: index && middle && little ? { index, middle, little } : null });
    }
    view.mixer.setTime(0);
    view.root.updateMatrixWorld(true);
    // Exported rigs can face different axes. Align the shoulder line to the
    // camera before posing either arm in eye space.
    const left = view.chains[0].upper.getWorldPosition(new THREE.Vector3());
    const right = view.chains[1].upper.getWorldPosition(new THREE.Vector3());
    const across = left.sub(right);
    if (Math.hypot(across.x, across.y) < 1) { view.dispose(); return null; }
    anchor.rotation.z = Math.PI / 2 - Math.atan2(across.y, across.x);
    view.root.updateMatrixWorld(true);
    const centre = new THREE.Vector3();
    for (const chain of view.chains) centre.add(chain.upper.getWorldPosition(new THREE.Vector3()));
    centre.multiplyScalar(0.5);
    // Keep the shoulder cuts behind the eye, then pose the forearms in view.
    anchor.position.copy(new THREE.Vector3(-5, 0, 0).sub(centre));
    view.update(0, 0, 0, 0);
    return view;
  }

  update(yaw: number, pitch: number, roll: number, time: number): void {
    // Solve in eye space before rotating the whole view model with the camera.
    this.root.rotation.set(0, 0, 0);
    for (const chain of this.chains) {
      chain.upper.quaternion.copy(chain.upperRest);
      chain.lower.quaternion.copy(chain.lowerRest);
      chain.hand.quaternion.copy(chain.handRest);
    }
    this.mixer.setTime(Math.max(0, time));
    this.root.updateMatrixWorld(true);
    for (const chain of this.chains) {
      const { side, upper, lower, hand } = chain;
      const a = upper.getWorldPosition(new THREE.Vector3());
      const b = lower.getWorldPosition(new THREE.Vector3());
      const c = hand.getWorldPosition(new THREE.Vector3());
      const first = a.distanceTo(b), second = b.distanceTo(c);
      if (first < 1 || second < 1) continue;
      const axis = new THREE.Vector3(1, side * 0.12, -0.45).normalize();
      const distance = (first + second) * 0.94;
      const pole = new THREE.Vector3(0, side, -0.7);
      pole.addScaledVector(axis, -pole.dot(axis)).normalize();
      const along = (first * first + distance * distance - second * second) / (2 * distance);
      const elbow = a.clone().addScaledVector(axis, along)
        .addScaledVector(pole, Math.sqrt(Math.max(0, first * first - along * along)));
      const wrist = a.clone().addScaledVector(axis, distance);
      rotateToward(upper, lower, elbow);
      rotateToward(lower, hand, wrist);
      orientHand(chain);
    }
    this.root.rotation.set(roll, pitch, yaw, "ZYX");
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.geometries.forEach((geometry) => geometry.dispose());
    this.hidden.dispose();
    this.root.clear();
  }
}
