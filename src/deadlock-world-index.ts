// Source 2 Viewer's text KV3 decompile preserves the world node's scene object
// and aggregate fragment placement data. Keep the index local to the game install.
export type SourceTransform = number[]; // three rows of four Source coordinates

export interface WorldFragment {
  drawCall: number;
  transform: SourceTransform | null;
  tint: number[];
}

export interface WorldModel {
  resource: string;
  transform: SourceTransform | null;
  origin: number[];
  fragments: WorldFragment[] | null;
  drawCallCount?: number;
}

// Deadlock replays may identify the level as "start". The map artwork loader
// already treats that bootstrap name as the current Midtown map.
export function isMidtownReplayMap(name: string): boolean {
  const level = name.trim().replace(/\\/g, "/").split("/").pop()?.toLowerCase()
    .replace(/\.(?:vpk|vmap|bsp)$/, "");
  return level === "start" || level === "dl_midtown" || level === "midtown";
}

const numbers = (value: string): number[] =>
  (value.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? []).map(Number);

function field(block: string, name: string, indent: number): string {
  const tabs = "\\t".repeat(indent);
  const match = new RegExp(`^${tabs}${name} = ([\\s\\S]*?)(?=^${tabs}m_|(?![\\s\\S]))`, "m").exec(block);
  return match?.[1] ?? "";
}

function matrix(value: string): SourceTransform | null {
  const entries = numbers(value);
  return entries.length === 12 ? entries : null;
}

function objects(section: string, indent: number): string[] {
  const tabs = "\\t".repeat(indent);
  return Array.from(section.matchAll(new RegExp(`^${tabs}\\{\\s*\\n([\\s\\S]*?)^${tabs}\\},?`, "gm")), m => m[1]);
}

export function parseDeadlockWorldIndex(text: string): WorldModel[] {
  const source = text.replace(/\r\n/g, "\n");
  const sceneStart = source.indexOf("\tm_sceneObjects =");
  const aggregateStart = source.indexOf("\tm_aggregateSceneObjects =");
  const end = source.indexOf("\tm_clutterSceneObjects =");
  if (sceneStart < 0 || aggregateStart < sceneStart || end < aggregateStart) {
    throw new Error("The local Midtown world index has an unsupported format.");
  }
  const resourceOf = (block: string): string | null => {
    const resource = /resource:"([^"\n]+\.vmdl)"/.exec(field(block, "m_renderableModel", 3))?.[1];
    return resource && !resource.includes("_mt_black") && /^(?:models\/|maps\/dl_midtown\/worldnodes\/)[a-zA-Z0-9/_.-]+\.vmdl$/.test(resource) &&
      !resource.includes("..") ? resource : null;
  };
  const models: WorldModel[] = [];
  for (const block of objects(source.slice(sceneStart, aggregateStart), 2)) {
    const resource = resourceOf(block);
    if (!resource) continue;
    models.push({ resource, transform: matrix(field(block, "m_vTransform", 3)),
      origin: numbers(field(block, "m_vLightingOrigin", 3)).slice(0, 3), fragments: null });
  }
  for (const block of objects(source.slice(aggregateStart, end), 2)) {
    const resource = resourceOf(block);
    if (!resource) continue;
    const transforms = Array.from(field(block, "m_fragmentTransforms", 3).matchAll(/\[\s*([-\d.eE+,\s]+)\]/g),
      match => matrix(match[1]));
    let transformIndex = 0;
    const fragments: Array<WorldFragment & { lod: number; setup: number }> = [];
    for (const fragment of objects(field(block, "m_aggregateMeshes", 3), 4)) {
      const hasTransform = field(fragment, "m_bHasTransform", 5).trim() === "true";
      const transform = hasTransform ? transforms[transformIndex++] : null;
      if (hasTransform && !transform) continue;
      const drawCall = Number(field(fragment, "m_nDrawCallIndex", 5).trim());
      const tint = numbers(field(fragment, "m_vTintColor", 5));
      const lod = Number(field(fragment, "m_nLODGroupMask", 5).trim()) >>> 0;
      const setup = Number(field(fragment, "m_nLODSetupIndex", 5).trim());
      if (Number.isInteger(drawCall) && drawCall >= 0) fragments.push({ drawCall, transform, tint, lod, setup });
    }
    const masks = new Map<number, number>();
    for (const fragment of fragments) masks.set(fragment.setup, (masks.get(fragment.setup) ?? 0) | fragment.lod);
    const drawCallCount = fragments.reduce((count, fragment) => Math.max(count, fragment.drawCall + 1), 0);
    const visible = fragments.filter((fragment) => {
      const mask = masks.get(fragment.setup) ?? 0;
      return fragment.lod === 0 || (fragment.lod & (mask & -mask)) !== 0;
    }).map(({ drawCall, transform, tint }) => ({ drawCall, transform, tint }));
    if (visible.length) models.push({ resource, transform: null, origin: [], fragments: visible, drawCallCount });
  }
  return models;
}
