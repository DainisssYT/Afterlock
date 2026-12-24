import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { parseDeadlockWorldIndex, type SourceTransform, type WorldModel } from "./deadlock-world-index.js";
import { markShadowMeshes } from "./spectator-lighting.js";

const UNITS_PER_METER = 1 / 0.0254; // Source 2 Viewer exports glTF in meters.
const GLTF_TO_SOURCE = new THREE.Matrix4().set(
  0, 0, UNITS_PER_METER, 0,
  UNITS_PER_METER, 0, 0, 0,
  0, UNITS_PER_METER, 0, 0,
  0, 0, 0, 1,
);
const LOAD_DISTANCE = 6_000;
const CELL_MARGIN = 1_500;
const MAX_RESIDENT = 48;
const MAX_RESIDENT_BYTES = 512 * 1024 * 1024;
const MAX_COLD_PROBES = 64;
const BATCH_SIZE = 16;

export function gltfToSourceMatrix(): THREE.Matrix4 { return GLTF_TO_SOURCE.clone(); }

// GLB exports can reference adjacent PNGs. Resolve them through Tauri's asset
// protocol as well as the GLB itself, including on Windows paths.
export async function loadLocalGlb(path: string): Promise<GLTF> {
  const response = await fetch(convertFileSrc(path));
  if (!response.ok) throw new Error(`Could not read the local model (${response.status}).`);
  return parseLocalGlb(await response.arrayBuffer(), path);
}

function parseLocalGlb(data: ArrayBuffer, path: string): Promise<GLTF> {
  const directory = path.replace(/\\/g, "/").replace(/\/[^/]*$/, "");
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(?:data:|blob:)/i.test(url)) return url;
    return convertFileSrc(`${directory}/${decodeURIComponent(url)}`);
  });
  return new GLTFLoader(manager).parseAsync(data, "");
}

function placement(transform: SourceTransform | null): THREE.Matrix4 {
  if (!transform) return GLTF_TO_SOURCE.clone();
  const t = transform;
  return new THREE.Matrix4().set(
    t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7],
    t[8], t[9], t[10], t[11], 0, 0, 0, 1,
  ).multiply(GLTF_TO_SOURCE);
}

// Read the GLB's JSON bounds before asking GLTFLoader to allocate vertex
// buffers, decode textures, or create GPU resources for a distant mesh.
// Bounds may be larger than the draw calls (shared accessors), which is safe
// for culling. Unsupported layouts fall back to the full loader.
function glbBounds(data: ArrayBuffer, placements: WorldModel[]): THREE.Box3 | null {
  try {
    const header = new DataView(data);
    if (header.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 ||
        header.getUint32(4, true) !== 2 || header.getUint32(16, true) !== 0x4e4f534a) return null;
    const length = header.getUint32(12, true);
    if (length > data.byteLength - 20) return null;
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)).trim());
    const local = new THREE.Box3();
    const visit = (index: number, parent: THREE.Matrix4, depth: number): void => {
      if (depth > 256) throw new Error("Invalid GLB node hierarchy");
      const node = json.nodes[index];
      if (!node || node.extensions?.EXT_mesh_gpu_instancing || node.skin !== undefined) throw new Error("Unsupported GLB");
      const matrix = node.matrix ? new THREE.Matrix4().fromArray(node.matrix) :
        new THREE.Matrix4().compose(
          new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
          new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
          new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]));
      matrix.premultiply(parent);
      if (node.mesh !== undefined) {
        for (const primitive of json.meshes[node.mesh].primitives) {
          if (primitive.targets?.length) throw new Error("Unsupported GLB morph");
          const accessor = json.accessors[primitive.attributes.POSITION];
          if (!accessor?.min || !accessor?.max) throw new Error("Missing GLB bounds");
          local.union(new THREE.Box3(new THREE.Vector3().fromArray(accessor.min),
            new THREE.Vector3().fromArray(accessor.max)).applyMatrix4(matrix));
        }
      }
      for (const child of node.children ?? []) visit(child, matrix, depth + 1);
    };
    for (const node of json.scenes[json.scene ?? 0].nodes ?? []) visit(node, new THREE.Matrix4(), 0);
    if (local.isEmpty() || ![...local.min.toArray(), ...local.max.toArray()].every(Number.isFinite)) return null;
    const world = new THREE.Box3();
    for (const model of placements) {
      if (model.fragments) {
        for (const fragment of model.fragments) world.union(local.clone().applyMatrix4(placement(fragment.transform)));
      } else {
        world.union(local.clone().applyMatrix4(placement(model.transform)));
      }
    }
    return world.isEmpty() ? null : world;
  } catch {
    return null;
  }
}

interface Entry {
  resource: string;
  placements: WorldModel[];
  bounds: THREE.Box3 | null;
  group: THREE.Group | null;
  bytes: number;
  failed: boolean;
  hints: THREE.Vector3[];
  structure: boolean;
}

// Approximate both the CPU and GPU copies. This is a budget, not a driver
// memory measurement; shared geometry and textures are counted once per group.
function estimatedBytes(root: THREE.Object3D): number {
  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  let bytes = 0;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object instanceof THREE.InstancedMesh) bytes += object.instanceMatrix.array.byteLength * 2;
    if (!geometries.has(object.geometry)) {
      geometries.add(object.geometry);
      if (object.geometry.index) bytes += object.geometry.index.array.byteLength * 2;
      for (const attr of Object.values(object.geometry.attributes) as Array<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>) {
        bytes += (attr instanceof THREE.InterleavedBufferAttribute ? attr.data.array : attr.array).byteLength * 2;
      }
    }
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      for (const value of Object.values(material)) {
        if (!(value instanceof THREE.Texture) || textures.has(value)) continue;
        textures.add(value);
        const image = value.image as { width?: number; height?: number } | undefined;
        bytes += (image?.width ?? 0) * (image?.height ?? 0) * 4 * 1.34 * 2;
      }
    }
  });
  return Math.ceil(bytes);
}

interface WorldIndexData {
  source: string;
  bounds: Record<string, number[]>;
}

function cachedBounds(values: number[] | undefined): THREE.Box3 | null {
  if (!values || values.length !== 6 || !values.every(Number.isFinite) ||
      values.slice(0, 3).some((value, axis) => value > values[axis + 3])) return null;
  return new THREE.Box3(new THREE.Vector3(...values.slice(0, 3) as [number, number, number]),
    new THREE.Vector3(...values.slice(3, 6) as [number, number, number]));
}

// Some aggregate meshes are baked in world coordinates and have no placement
// transform. Load likely streets, floors and walls before decorative detail;
// their actual bounds become available after the first local export.
function isStructure(resource: string): boolean {
  return resource.includes("_agg_merge_") && !/backdrop|_prop|trim/i.test(resource) &&
    /wall|floor|road|asphalt|building|roof|ground|street|pavement|concrete/i.test(resource);
}

function sourceHint(point: THREE.Vector3): THREE.Vector3 | null {
  // Source uses FLT_MAX for a missing lighting origin.
  return point.toArray().every((value) => Number.isFinite(value) && Math.abs(value) < 1_000_000)
    ? point : null;
}

function disposeTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object instanceof THREE.InstancedMesh) object.dispose();
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  textures.forEach((texture) => texture.dispose());
}

// Large exported draw calls can contain millions of indices. Yield during
// CPU work so the map and controls remain responsive while they are prepared.
class WorkSlice {
  private until = performance.now() + 6;
  async yieldIfNeeded(): Promise<void> {
    if (performance.now() < this.until) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    this.until = performance.now() + 6;
  }
}

async function compactGeometry(source: THREE.BufferGeometry, work: WorkSlice): Promise<THREE.BufferGeometry> {
  const indices = source.getIndex();
  if (!indices) return source.clone();
  const remap = new Map<number, number>();
  const mapped = new Uint32Array(indices.count);
  for (let i = 0; i < indices.count; i++) {
    if ((i & 16383) === 0) await work.yieldIfNeeded();
    const old = indices.getX(i);
    let next = remap.get(old);
    if (next === undefined) { next = remap.size; remap.set(old, next); }
    mapped[i] = next;
  }
  const result = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const values = new Float32Array(remap.size * attribute.itemSize);
    for (const [old, next] of remap) {
      if ((next & 16383) === 0) await work.yieldIfNeeded();
      for (let component = 0; component < attribute.itemSize; component++) {
        values[next * attribute.itemSize + component] = attribute.getComponent(old, component);
      }
    }
    result.setAttribute(name, new THREE.BufferAttribute(values, attribute.itemSize));
  }
  result.setIndex(new THREE.BufferAttribute(mapped, 1));
  if (source.boundingBox) {
    result.boundingBox = source.boundingBox.clone();
    result.boundingSphere = source.boundingBox.getBoundingSphere(new THREE.Sphere());
  } else {
    result.computeBoundingBox();
    result.computeBoundingSphere();
  }
  return result;
}

// Drop the full-city source buffers after keeping the nearby draw calls. Materials
// and textures used by the retained meshes remain alive until the cell is released.
function releaseSource(asset: GLTF, retained: THREE.Group): void {
  const usedMaterials = new Set<THREE.Material>();
  const usedTextures = new Set<THREE.Texture>();
  retained.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      usedMaterials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) usedTextures.add(value);
    }
  });
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  asset.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!usedMaterials.has(material)) materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture && !usedTextures.has(value)) textures.add(value);
      }
    }
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  textures.forEach((texture) => texture.dispose());
}

async function tightenBounds(asset: GLTF, work: WorkSlice): Promise<void> {
  const seen = new Set<THREE.BufferGeometry>();
  const vertex = new THREE.Vector3();
  const meshes: THREE.Mesh[] = [];
  asset.scene.traverse((object) => {
    if (object instanceof THREE.Mesh && !seen.has(object.geometry)) {
      seen.add(object.geometry);
      meshes.push(object);
    }
  });
  for (const object of meshes) {
    const geometry = object.geometry;
    const position = geometry.getAttribute("position");
    const indices = geometry.getIndex();
    if (!position || !indices) continue;
    // Exported draw calls often share a whole-city vertex buffer. Bounds from
    // the indices keep each fragment's frustum culling local to its geometry.
    const bounds = new THREE.Box3();
    for (let i = 0; i < indices.count; i++) {
      if ((i & 16383) === 0) await work.yieldIfNeeded();
      vertex.fromBufferAttribute(position, indices.getX(i));
      bounds.expandByPoint(vertex);
    }
    if (!bounds.isEmpty()) {
      geometry.boundingBox = bounds;
      geometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
    }
  }
}

async function makeGroup(asset: GLTF, placements: WorldModel[], camera: THREE.Vector3, work: WorkSlice): Promise<{ group: THREE.Group; bounds: THREE.Box3 }> {
  const group = new THREE.Group();
  const bounds = new THREE.Box3();
  const compact = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const tintCache = new Map<THREE.Material, Map<string, THREE.Material>>();
  const instances = new Map<THREE.Mesh, Map<string, { matrices: THREE.Matrix4[]; tint: number[] }>>();
  const individual: Array<{ source: THREE.Mesh; matrix: THREE.Matrix4; tint: number[] }> = [];
  asset.scene.updateMatrixWorld(true);
  const primitives = new Map<number, THREE.Mesh>();
  const meshes: THREE.Mesh[] = [];
  asset.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    meshes.push(object);
    // Three's loader records primitive indices, although @types/three does not
    // include this field in GLTFReference.
    const association = asset.parser.associations.get(object) as
      (ReturnType<typeof asset.parser.associations.get> & { primitives?: number });
    if (association?.primitives !== undefined) primitives.set(association.primitives, object);
  });
  const add = (source: THREE.Mesh, matrix: THREE.Matrix4, tint: number[] = []): void => {
    if (!source.geometry.boundingBox) source.geometry.computeBoundingBox();
    if (!source.geometry.boundingBox) return;
    const box = source.geometry.boundingBox.clone().applyMatrix4(matrix);
    bounds.union(box);
    if (box.distanceToPoint(camera) > LOAD_DISTANCE + CELL_MARGIN) return;
    // Mirrored transforms need individual meshes: WebGL instancing cannot
    // correctly reverse the face winding for just one instance.
    const key = tint.slice(0, 3).join(",");
    if (matrix.determinant() > 0) {
      const variants = instances.get(source) ?? new Map<string, { matrices: THREE.Matrix4[]; tint: number[] }>();
      const batch = variants.get(key) ?? { matrices: [], tint };
      batch.matrices.push(matrix.clone());
      variants.set(key, batch);
      instances.set(source, variants);
    } else {
      individual.push({ source, matrix, tint });
    }
  };
  const emit = async (source: THREE.Mesh, matrices: THREE.Matrix4[], tint: number[]): Promise<void> => {
    let geometry = compact.get(source.geometry);
    if (!geometry) { geometry = await compactGeometry(source.geometry, work); compact.set(source.geometry, geometry); }
    const material = (original: THREE.Material): THREE.Material => {
      if (!(original instanceof THREE.MeshStandardMaterial) || tint.length < 3 ||
          tint.slice(0, 3).every((value) => value === 255)) return original;
      const key = tint.slice(0, 3).join(",");
      const variants = tintCache.get(original) ?? new Map<string, THREE.Material>();
      const existing = variants.get(key);
      if (existing) return existing;
      const copy = original.clone();
      copy.color.multiply(new THREE.Color().setRGB(...tint.slice(0, 3).map((v) => v / 255) as [number, number, number]));
      variants.set(key, copy);
      tintCache.set(original, variants);
      return copy;
    };
    const materials = Array.isArray(source.material) ? source.material.map(material) : material(source.material);
    let mesh: THREE.Mesh;
    if (matrices.length > 1) {
      const instanced = new THREE.InstancedMesh(geometry, materials, matrices.length);
      matrices.forEach((matrix, index) => instanced.setMatrixAt(index, matrix));
      instanced.instanceMatrix.needsUpdate = true;
      instanced.computeBoundingBox();
      instanced.computeBoundingSphere();
      mesh = instanced;
    } else {
      mesh = new THREE.Mesh(geometry, materials);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(matrices[0]);
    }
    markShadowMeshes(mesh);
    group.add(mesh);
  };
  for (const model of placements) {
    await work.yieldIfNeeded();
    if (!model.fragments) {
      for (const source of meshes) add(source, placement(model.transform).multiply(source.matrixWorld));
      continue;
    }
    // The standalone export omits skipped draw calls. Refuse ambiguous
    // mappings rather than put unrelated geometry at a fragment's transform.
    if (primitives.size !== model.drawCallCount) continue;
    for (const fragment of model.fragments) {
      const source = primitives.get(fragment.drawCall);
      if (!source) continue;
      add(source, placement(fragment.transform).multiply(source.matrixWorld), fragment.tint);
    }
  }
  for (const { source, matrix, tint } of individual) await emit(source, [matrix], tint);
  for (const [source, variants] of instances) {
    for (const { matrices, tint } of variants.values()) await emit(source, matrices, tint);
  }
  group.updateMatrixWorld(true);
  return { group, bounds };
}

export class DeadlockWorldScene {
  readonly root = new THREE.Group();
  private entries: Entry[] = [];
  private path = "";
  private generation = 0;
  private busy = false;
  private indexReady = false;
  private failure = "";
  private camera = new THREE.Vector3();
  private readonly viewDirection = new THREE.Vector3(1, 0, 0);
  private readonly toHint = new THREE.Vector3();
  private readonly planPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly planDirection = new THREE.Vector3();
  private planDirty = true;
  private probeCell = "";
  private readonly probes = new Set<string>();

  constructor(private readonly changed: () => void) {}

  get status(): string {
    if (this.failure) return this.failure;
    if (!this.indexReady) return "Reading local Midtown world index";
    const loaded = this.entries.filter((entry) => entry.group && entry.group.children.length).length;
    const failed = this.entries.filter((entry) => entry.failed).length;
    const progress = loaded ? `Local Midtown geometry · ${loaded} resources loaded` : "Preparing local Midtown geometry";
    return progress + (this.busy ? " · streaming" : "") + (failed ? ` · ${failed} resources unavailable` : "");
  }

  get hasGeometry(): boolean { return this.root.children.length > 0; }

  update(path: string, position: THREE.Vector3, direction: THREE.Vector3): void {
    this.camera.copy(position);
    if (direction.lengthSq() > 0) this.viewDirection.copy(direction).normalize();
    if (path !== this.path) {
      this.reset();
      this.path = path;
      const generation = this.generation;
      void invoke<WorldIndexData>("prepare_deadlock_world_index", { replayPath: path }).then(({ source, bounds }) => {
        if (generation !== this.generation) return;
        const grouped = new Map<string, WorldModel[]>();
        for (const model of parseDeadlockWorldIndex(source)) {
          const list = grouped.get(model.resource) ?? [];
          list.push(model);
          grouped.set(model.resource, list);
        }
        this.entries = Array.from(grouped, ([resource, placements]) => ({
          resource, placements, bounds: cachedBounds(bounds[resource]), group: null, bytes: 0, failed: false,
          structure: isStructure(resource),
          hints: placements.flatMap((model) => {
            const transforms = model.fragments?.map((fragment) => fragment.transform) ?? [model.transform];
            // Identity transforms often accompany geometry baked into world space.
            // In that case the lighting origin is a better hint than (0, 0, 0).
            const points = transforms.filter((t): t is SourceTransform => t !== null)
              .filter((t) => t[3] !== 0 || t[7] !== 0 || t[11] !== 0)
              .map((t) => sourceHint(new THREE.Vector3(t[3], t[7], t[11])))
              .filter((point): point is THREE.Vector3 => point !== null);
            if (!points.length && model.origin.length === 3) {
              const origin = sourceHint(new THREE.Vector3(...model.origin as [number, number, number]));
              if (origin) points.push(origin);
            }
            return points;
          }),
        }));
        this.indexReady = true;
        this.changed();
      }).catch((error: unknown) => {
        if (generation !== this.generation) return;
        this.failure = `Midtown geometry unavailable: ${String(error)}`;
        this.changed();
      });
      return;
    }
    if (!this.indexReady || this.failure || this.busy) return;
    if (!this.planDirty && this.planPosition.distanceToSquared(this.camera) < 512 ** 2 &&
        this.planDirection.dot(this.viewDirection) > 0.98) return;
    this.planDirty = false;
    this.planPosition.copy(this.camera);
    this.planDirection.copy(this.viewDirection);
    const cell = [Math.floor(this.camera.x / 3000), Math.floor(this.camera.y / 3000),
      Math.floor(this.camera.z / 3000)].join(":");
    if (cell !== this.probeCell) {
      this.probeCell = cell;
      this.probes.clear();
    }
    for (const entry of this.entries) {
      if (entry.group && entry.bounds && entry.bounds.distanceToPoint(this.camera) > LOAD_DISTANCE + CELL_MARGIN) {
        this.release(entry);
      }
    }
    const residents = this.entries.filter((entry) => entry.group);
    let used = residents.reduce((sum, entry) => sum + entry.bytes, 0);
    const candidates: Array<{ entry: Entry; priority: number; cold: boolean }> = [];
    for (const entry of this.entries) {
      if (entry.group || entry.failed || entry.bytes > MAX_RESIDENT_BYTES) continue;
      const knownDistance = entry.bounds?.distanceToPoint(this.camera);
      if (knownDistance !== undefined && knownDistance > LOAD_DISTANCE) continue;
      let distance = knownDistance ?? Infinity;
      let viewPenalty = 0;
      let nearHint = false;
      let rawHintDistance = Infinity;
      if (entry.bounds) {
        const { min, max } = entry.bounds;
        const d = this.viewDirection;
        const furthest = this.toHint.set(d.x >= 0 ? max.x : min.x, d.y >= 0 ? max.y : min.y,
          d.z >= 0 ? max.z : min.z).sub(this.camera).dot(d);
        if (furthest < -256) viewPenalty = 2500;
      } else {
        for (const hint of entry.hints) {
          this.toHint.subVectors(hint, this.camera);
          const hintDistance = this.toHint.length();
          rawHintDistance = Math.min(rawHintDistance, hintDistance);
          if (hintDistance <= LOAD_DISTANCE + CELL_MARGIN) nearHint = true;
          distance = Math.min(distance, hintDistance + (this.toHint.dot(this.viewDirection) < -256 ? 2500 : 0));
        }
      }
      if (knownDistance === undefined && entry.hints.length &&
          rawHintDistance > LOAD_DISTANCE + CELL_MARGIN) continue;
      const cold = !entry.bounds && !nearHint;
      if (cold && !this.probes.has(entry.resource) && this.probes.size >= MAX_COLD_PROBES) continue;
      const priority = knownDistance !== undefined ? distance + viewPenalty
        : Number.isFinite(distance) ? distance + 500 : entry.structure ? 1500 : 9500;
      if (Number.isFinite(priority)) candidates.push({ entry, priority, cold });
    }
    candidates.sort((a, b) => a.priority - b.priority);
    // Keep nearby cells rather than repeatedly evicting whole baked meshes as
    // the camera crosses a grid boundary. Replace a distant cell only when a
    // known nearer one warrants it.
    if (candidates.length && candidates[0].entry.bounds &&
        residents.length > 0 &&
        (residents.length >= MAX_RESIDENT || used + candidates[0].entry.bytes > MAX_RESIDENT_BYTES)) {
      const farthest = residents.reduce((a, b) =>
        (a.bounds?.distanceToPoint(this.camera) ?? 0) >= (b.bounds?.distanceToPoint(this.camera) ?? 0) ? a : b);
      if ((farthest.bounds?.distanceToPoint(this.camera) ?? 0) > candidates[0].priority + CELL_MARGIN) {
        this.release(farthest);
        used -= farthest.bytes;
        residents.splice(residents.indexOf(farthest), 1);
      }
    }
    const capacity = MAX_RESIDENT - residents.length;
    if (!candidates.length || capacity <= 0) return;
    const mapArchive = candidates[0].entry.resource.startsWith("maps/");
    const selected: Entry[] = [];
    let newProbes = 0;
    for (const { entry, cold } of candidates) {
      if (selected.length >= Math.min(BATCH_SIZE, capacity)) break;
      if (entry.resource.startsWith("maps/") !== mapArchive) continue;
      if (entry.bytes && residents.length && used + entry.bytes > MAX_RESIDENT_BYTES) continue;
      if (cold) {
        if (this.probes.size + newProbes >= MAX_COLD_PROBES) continue;
        newProbes++;
      }
      selected.push(entry);
    }
    if (!selected.length) return;
    for (const { entry, cold } of candidates) if (cold && selected.includes(entry)) this.probes.add(entry.resource);
    this.busy = true;
    const generation = this.generation;
    const remember = (entry: Entry, bounds: THREE.Box3): void => {
      if (bounds.isEmpty()) return;
      entry.bounds = bounds;
      void invoke("remember_deadlock_world_bounds", {
        replayPath: path, resource: entry.resource,
        bounds: [...bounds.min.toArray(), ...bounds.max.toArray()],
      }).catch(() => undefined);
    };
    void (async () => {
      const paths = await invoke<Array<string | null>>("prepare_deadlock_world_models", {
        replayPath: path, resources: selected.map((entry) => entry.resource),
      });
      for (let i = 0; i < selected.length; i++) {
        if (generation !== this.generation) return;
        const entry = selected[i], modelPath = paths[i];
        if (!modelPath) { entry.failed = true; continue; }
        try {
          const response = await fetch(convertFileSrc(modelPath));
          if (!response.ok) throw new Error("Could not read world model");
          const data = await response.arrayBuffer();
          if (generation !== this.generation) return;
          const approximate = glbBounds(data, entry.placements);
          if (approximate && approximate.distanceToPoint(this.camera) > LOAD_DISTANCE + CELL_MARGIN) {
            remember(entry, approximate);
            continue;
          }
          const asset = await parseLocalGlb(data, modelPath);
          if (generation !== this.generation) { disposeTree(asset.scene); return; }
          const work = new WorkSlice();
          await tightenBounds(asset, work);
          const { group, bounds } = await makeGroup(asset, entry.placements, this.camera, work);
          releaseSource(asset, group);
          if (generation !== this.generation) { disposeTree(group); return; }
          remember(entry, bounds);
          if (bounds.isEmpty()) { entry.failed = true; disposeTree(group); continue; }
          if (!group.children.length || bounds.distanceToPoint(this.camera) > LOAD_DISTANCE + CELL_MARGIN) {
            disposeTree(group); continue;
          }
          entry.bytes = estimatedBytes(group);
          const current = this.entries.filter((item) => item.group);
          const total = current.reduce((sum, item) => sum + item.bytes, 0);
          if (entry.bytes > MAX_RESIDENT_BYTES || total + entry.bytes > MAX_RESIDENT_BYTES) {
            disposeTree(group);
            continue;
          }
          entry.group = group;
          this.root.add(group);
        } catch {
          if (generation === this.generation) entry.failed = true;
        }
      }
    })().catch(() => {
      if (generation === this.generation) for (const entry of selected) if (!entry.group) entry.failed = true;
    }).finally(() => {
      if (generation !== this.generation) return;
      this.busy = false;
      this.planDirty = true;
      // Publish once per batch instead of rendering after each resource.
      this.changed();
    });
  }

  private release(entry: Entry): void {
    if (entry.group) this.root.remove(entry.group);
    if (entry.group) disposeTree(entry.group);
    entry.group = null;
  }

  reset(): void {
    this.generation++;
    this.entries.forEach((entry) => this.release(entry));
    this.entries = [];
    this.path = "";
    this.busy = false;
    this.indexReady = false;
    this.failure = "";
    this.planDirty = true;
    this.planPosition.set(Infinity, Infinity, Infinity);
    this.probeCell = "";
    this.probes.clear();
  }
}
