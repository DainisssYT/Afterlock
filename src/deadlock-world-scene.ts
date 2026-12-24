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
const LOAD_DISTANCE = 8_000;
const CELL_MARGIN = 2_000;

export function gltfToSourceMatrix(): THREE.Matrix4 { return GLTF_TO_SOURCE.clone(); }

// GLB exports can reference adjacent PNGs. Resolve them through Tauri's asset
// protocol as well as the GLB itself, including on Windows paths.
export async function loadLocalGlb(path: string): Promise<GLTF> {
  const response = await fetch(convertFileSrc(path));
  if (!response.ok) throw new Error(`Could not read the local model (${response.status}).`);
  const directory = path.replace(/\\/g, "/").replace(/\/[^/]*$/, "");
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(?:data:|blob:)/i.test(url)) return url;
    return convertFileSrc(`${directory}/${decodeURIComponent(url)}`);
  });
  return new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), "");
}

function placement(transform: SourceTransform | null): THREE.Matrix4 {
  if (!transform) return GLTF_TO_SOURCE.clone();
  const t = transform;
  return new THREE.Matrix4().set(
    t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7],
    t[8], t[9], t[10], t[11], 0, 0, 0, 1,
  ).multiply(GLTF_TO_SOURCE);
}

interface Entry {
  resource: string;
  placements: WorldModel[];
  bounds: THREE.Box3 | null;
  group: THREE.Group | null;
  loadedAt: THREE.Vector3 | null;
  failed: boolean;
  hints: THREE.Vector3[];
  structure: boolean;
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

function compactGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const indices = source.getIndex();
  if (!indices) return source.clone();
  const remap = new Map<number, number>();
  const mapped: number[] = [];
  for (let i = 0; i < indices.count; i++) {
    const old = indices.getX(i);
    let next = remap.get(old);
    if (next === undefined) { next = remap.size; remap.set(old, next); }
    mapped.push(next);
  }
  const result = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const values = new Float32Array(remap.size * attribute.itemSize);
    for (const [old, next] of remap) {
      for (let component = 0; component < attribute.itemSize; component++) {
        values[next * attribute.itemSize + component] = attribute.getComponent(old, component);
      }
    }
    result.setAttribute(name, new THREE.BufferAttribute(values, attribute.itemSize));
  }
  result.setIndex(mapped);
  result.computeBoundingBox();
  result.computeBoundingSphere();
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

function tightenBounds(asset: GLTF): void {
  const seen = new Set<THREE.BufferGeometry>();
  const vertex = new THREE.Vector3();
  asset.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || seen.has(object.geometry)) return;
    const geometry = object.geometry;
    seen.add(geometry);
    const position = geometry.getAttribute("position");
    const indices = geometry.getIndex();
    if (!position || !indices) return;
    // Exported draw calls often share a whole-city vertex buffer. Bounds from
    // the indices keep each fragment's frustum culling local to its geometry.
    const bounds = new THREE.Box3();
    for (let i = 0; i < indices.count; i++) {
      vertex.fromBufferAttribute(position, indices.getX(i));
      bounds.expandByPoint(vertex);
    }
    if (!bounds.isEmpty()) {
      geometry.boundingBox = bounds;
      geometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
    }
  });
}

function makeGroup(asset: GLTF, placements: WorldModel[], camera: THREE.Vector3): { group: THREE.Group; bounds: THREE.Box3 } {
  const group = new THREE.Group();
  const bounds = new THREE.Box3();
  const compact = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const tintCache = new Map<THREE.Material, Map<string, THREE.Material>>();
  const instances = new Map<THREE.Mesh, Map<string, { matrices: THREE.Matrix4[]; tint: number[] }>>();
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
      emit(source, [matrix], tint);
    }
  };
  const emit = (source: THREE.Mesh, matrices: THREE.Matrix4[], tint: number[]): void => {
    let geometry = compact.get(source.geometry);
    if (!geometry) { geometry = compactGeometry(source.geometry); compact.set(source.geometry, geometry); }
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
  for (const [source, variants] of instances) {
    for (const { matrices, tint } of variants.values()) emit(source, matrices, tint);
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
          resource, placements, bounds: cachedBounds(bounds[resource]), group: null, loadedAt: null, failed: false,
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
    if (!this.indexReady || this.failure) return;
    for (const entry of this.entries) {
      if (entry.group && entry.loadedAt && entry.loadedAt.distanceTo(this.camera) > CELL_MARGIN) {
        this.release(entry);
      }
    }
    if (this.busy) return;
    const candidates: Array<{ entry: Entry; priority: number }> = [];
    for (const entry of this.entries) {
      if (entry.group || entry.failed) continue;
      const knownDistance = entry.bounds?.distanceToPoint(this.camera);
      if (knownDistance !== undefined && knownDistance > LOAD_DISTANCE) continue;
      let distance = knownDistance ?? Infinity;
      let viewPenalty = 0;
      if (entry.bounds) {
        // Penalize only boxes wholly behind the camera. Large baked meshes
        // often span both sides, so their centres are not a useful proxy.
        const { min, max } = entry.bounds;
        const d = this.viewDirection;
        const furthest = this.toHint.set(d.x >= 0 ? max.x : min.x, d.y >= 0 ? max.y : min.y,
          d.z >= 0 ? max.z : min.z).sub(this.camera).dot(d);
        if (furthest < -256) viewPenalty = 2500;
      }
      if (knownDistance === undefined) {
        for (const hint of entry.hints) {
          this.toHint.subVectors(hint, this.camera);
          const behind = this.toHint.dot(this.viewDirection) < -256 ? 2500 : 0;
          distance = Math.min(distance, this.toHint.length() + behind);
        }
      }
      // Unknown bounds on baked geometry must not starve the map's structure.
      // Hints only order exports; actual mesh bounds still control retention.
      const priority = knownDistance !== undefined ? distance + viewPenalty
        : Math.min(distance + 500, entry.structure ? 1500 : 9500);
      if (Number.isFinite(priority)) candidates.push({ entry, priority });
    }
    candidates.sort((a, b) => a.priority - b.priority);
    if (!candidates.length) return;
    // Show the first street or wall quickly, then amortize converter startup
    // across a few nearby resources from the same archive.
    const mapArchive = candidates[0].entry.resource.startsWith("maps/");
    const selected = this.hasGeometry
      ? candidates.filter(({ entry }) => entry.resource.startsWith("maps/") === mapArchive)
        .slice(0, 4).map(({ entry }) => entry)
      : [candidates[0].entry];
    this.busy = true;
    const generation = this.generation;
    void (async () => {
      let paths: Array<string | null> = [];
      if (selected.length > 1) {
        try {
          paths = await invoke<Array<string | null>>("prepare_deadlock_world_models", {
            replayPath: path, resources: selected.map((entry) => entry.resource),
          });
        } catch {
          // Retry each resource separately if the batch could not start.
        }
      }
      for (let i = 0; i < selected.length; i++) {
        if (generation !== this.generation) return;
        const entry = selected[i];
        try {
          const modelPath = paths[i] ?? await invoke<string>("prepare_deadlock_world_model", {
            replayPath: path, resource: entry.resource,
          });
          const asset = await loadLocalGlb(modelPath);
          if (generation !== this.generation) { disposeTree(asset.scene); return; }
          tightenBounds(asset);
          const { group, bounds } = makeGroup(asset, entry.placements, this.camera);
          releaseSource(asset, group);
          if (!entry.bounds && !bounds.isEmpty()) {
            void invoke("remember_deadlock_world_bounds", {
              replayPath: path, resource: entry.resource,
              bounds: [...bounds.min.toArray(), ...bounds.max.toArray()],
            }).catch(() => undefined);
          }
          entry.bounds = bounds;
          if (!bounds.isEmpty() && bounds.distanceToPoint(this.camera) <= LOAD_DISTANCE + CELL_MARGIN) {
            entry.group = group;
            entry.loadedAt = this.camera.clone();
            if (group.children.length) this.root.add(group);
          } else {
            if (bounds.isEmpty()) entry.failed = true;
            disposeTree(group);
          }
          this.changed();
        } catch {
          if (generation === this.generation) entry.failed = true;
        }
      }
    })().finally(() => {
        if (generation !== this.generation) return;
        this.busy = false;
        this.changed();
    });
  }

  private release(entry: Entry): void {
    if (entry.group) this.root.remove(entry.group);
    if (entry.group) disposeTree(entry.group);
    entry.group = null;
    entry.loadedAt = null;
  }

  reset(): void {
    this.generation++;
    this.entries.forEach((entry) => this.release(entry));
    this.entries = [];
    this.path = "";
    this.busy = false;
    this.indexReady = false;
    this.failure = "";
  }
}
