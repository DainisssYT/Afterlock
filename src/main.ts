import "./style.css";

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import infoIcon from "../assets/icons/tabler/info-circle.svg?url";
import routeIcon from "../assets/icons/tabler/route.svg?url";
import { fitImageContain, projectWorldPosition, worldToMapFraction } from "./map-geometry.js";
import { buildMapEndpointUrl, getTrustedMapImageUrl, isCurrentMapLoad } from "./map-assets.js";
import { abilityEventsVisibleAtTime, advanceReplayTime, estimateElevationBaseline, filterPlausibleDeathEvents, findSnapshotIndexAtOrBefore, getCampTimersAtTime, interpolateMapObjects, interpolatePlayerPositions, projectilesVisibleAtTime, scaleForElevation, visibleStaticMapMarkers } from "./replay-playback.js";
import { interpolatePlayerPerspective, projectPerspectivePoint } from "./player-perspective.js";

interface CountRow {
  name: string;
  count: number;
}

interface ClassCountRow {
  name: string;
  peak_instances: number;
}

interface EntityFieldRow {
  class_name: string;
  field_path: string;
  value_kind: string;
  distinct_entities: number;
}

interface EventFieldRow {
  event_name: string;
  field_names: string[];
}

interface PlayerSample {
  slot: number;
  entity_index: number | null;
  controller_entity_index: number | null;
  team_num: number | null;
  hero_id: number | null;
  x: number | null;
  y: number | null;
  z: number | null;
  camera_pitch: number | null;
  camera_yaw: number | null;
  camera_roll: number | null;
  camera_height: number | null;
  health: number | null;
  max_health: number | null;
  life_state: number | null;
  is_stale: boolean;
  current_souls: number | null;
  spent_souls: number | null;
  carrying_urn: boolean;
}

interface PlayerSnapshot {
  tick: number;
  time_seconds: number;
  players: PlayerSample[];
}

interface MapObjectSample {
  entity_index: number;
  entity_serial: number;
  kind: string;
  team_num: number | null;
  is_stale: boolean;
  x: number;
  y: number;
  z: number;
  health: number | null;
  max_health: number | null;
}

interface NeutralCampTimerSample {
  x: number;
  y: number;
  z: number;
  is_mid_boss: boolean;
  next_spawn_game_time: number | null;
}

interface MapObjectSnapshot {
  tick: number;
  time_seconds: number;
  game_time_seconds: number | null;
  mid_boss_next_spawn_game_time: number | null;
  objects: MapObjectSample[];
  camp_timers: NeutralCampTimerSample[];
}

interface PlayerSnapshotBatch {
  inspection_id: number;
  chunk_index: number;
  snapshots: PlayerSnapshot[];
}

interface MapObjectSnapshotBatch {
  inspection_id: number;
  chunk_index: number;
  snapshots: MapObjectSnapshot[];
}

interface DestroyedMapProp {
  tick: number;
  time_seconds: number;
  entity_index: number;
  entity_serial: number;
  class_name: string;
  subclass_id: number;
  x: number;
  y: number;
  z: number;
}

interface PlayerDeathMapEvent {
  tick: number;
  time_seconds: number;
  x: number;
  y: number;
  z: number | null;
}

interface PlayerMapHitTarget {
  slot: number;
  x: number;
  y: number;
}

interface ProjectileMapEvent {
  tick: number;
  time_seconds: number;
  kind: "fire" | "impact";
  start_x: number;
  start_y: number;
  start_z: number;
  end_x: number;
  end_y: number;
  end_z: number;
  shooter_entity_index: number | null;
  shot_id: number | null;
  bullet_count: number | null;
  damage: number | null;
  travel_time_seconds: number;
  fired_from_gun: boolean;
  ability_as_bullet: boolean;
  is_estimated_path: boolean;
}

interface AbilityMapEvent {
  tick: number;
  time_seconds: number;
  event_kind: "used" | "notify";
  actor_entity_index: number | null;
  player_entity_index: number | null;
  victim_entity_index: number | null;
  ability_id: number | null;
  ability_name: string | null;
  status_impact: number | null;
}

interface StaticMapEntity {
  position: [number, number, number];
  kind?: string | null;
  team?: number | null;
  target?: [number, number, number] | null;
}

interface DeadlockMapEntities {
  base_sentries?: StaticMapEntity[] | null;
  bells?: StaticMapEntity[] | null;
  bounce_pads?: StaticMapEntity[] | null;
  bridge_buffs?: StaticMapEntity[] | null;
  climb_ropes?: StaticMapEntity[] | null;
  cosmic_veils?: StaticMapEntity[] | null;
  crates?: StaticMapEntity[] | null;
  golden_statues?: StaticMapEntity[] | null;
  healing_snacks?: StaticMapEntity[] | null;
  shops?: StaticMapEntity[] | null;
  soul_urn_pads?: StaticMapEntity[] | null;
  soul_urn_spawns?: StaticMapEntity[] | null;
  steam_vents?: StaticMapEntity[] | null;
  teleporters?: StaticMapEntity[] | null;
  tough_crates?: StaticMapEntity[] | null;
  unstable_rifts?: StaticMapEntity[] | null;
}

interface StaticMapMarker {
  kind: string;
  x: number;
  y: number;
  z: number;
  team: number | null;
  label?: string;
}

interface StaticNeutralCamp {
  name: string;
  kind: string;
  position: [number, number, number];
  left_relative: number;
  top_relative: number;
  icon: string;
}

interface StaticObjectivePosition {
  left_relative: number;
  top_relative: number;
}

interface ReplayPreflightReport {
  file_name: string;
  map_name: string;
  build_number: string;
  duration_seconds: string;
  snapshots_scanned: number;
  game_event_count: number;
  entity_classes: ClassCountRow[];
  event_kinds: CountRow[];
  entity_fields: EntityFieldRow[];
  event_fields: EventFieldRow[];
  inspection_id: number;
  player_snapshot_count: number;
  player_batch_count: number;
  map_object_snapshot_count: number;
  map_object_batch_count: number;
  destroyed_map_props: DestroyedMapProp[];
  urn_tracking_available: boolean;
  camp_timer_data_available: boolean;
  player_deaths: PlayerDeathMapEvent[];
  projectile_events: ProjectileMapEvent[];
  ability_events: AbilityMapEvent[];
  map_object_sample_interval_ticks: number;
  tick_interval_seconds: number;
  field_sample_interval: number;
  field_sample_count: number;
  parse_duration_ms: number;
  notes: string;
}

interface ReplayProgress {
  snapshots_scanned: number;
  field_sample_count: number;
  player_snapshot_count: number;
}

interface DeadlockMapResponse {
  radius: number;
  entities?: DeadlockMapEntities | null;
  neutral_camps?: StaticNeutralCamp[] | null;
  objective_positions?: Record<string, StaticObjectivePosition> | null;
  images: {
    minimap?: string;
    mid?: string;
    mid_tunnels?: string;
    rat_tunnels?: string;
  };
}

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Required UI element #${id} was not found.`);
  }
  return element as T;
};

const appVersionLabel = byId<HTMLSpanElement>("app-version");
const statusLine = byId<HTMLSpanElement>("status-line");
const matchContext = byId<HTMLSpanElement>("match-context");
const dropTarget = byId<HTMLElement>("drop-target");
const playerFollowPanel = byId<HTMLElement>("player-follow-panel");
const playerFollowHeader = byId<HTMLElement>("player-follow-header");
const playerFollowName = byId<HTMLSpanElement>("player-follow-name");
const playerFollowCanvas = byId<HTMLCanvasElement>("player-follow-canvas");
const playerFollowSceneMessage = byId<HTMLDivElement>("player-follow-scene-message");
const playerFollowStatus = byId<HTMLSpanElement>("player-follow-status");
const playerFollowExpandButton = byId<HTMLButtonElement>("player-follow-expand");
const playerFollowMinimizeButton = byId<HTMLButtonElement>("player-follow-minimize");
const playerFollowCloseButton = byId<HTMLButtonElement>("player-follow-close");
const dropState = byId<HTMLDivElement>("drop-state");
const analysisState = byId<HTMLDivElement>("analysis-state");
const analysisProgress = byId<HTMLParagraphElement>("analysis-progress");
const results = byId<HTMLElement>("results");
const clearButton = byId<HTMLButtonElement>("clear-replay");
const toast = byId<HTMLDivElement>("toast");
const helpDialog = byId<HTMLDialogElement>("help-dialog");
const playerSnapshotRows = byId<HTMLTableSectionElement>("player-snapshot-rows");
const playerSnapshotSlider = byId<HTMLInputElement>("player-snapshot-slider");
const playerMapArt = byId<HTMLDivElement>("player-map-art");
const playerMapBaseImage = byId<HTMLImageElement>("player-map-base");
const playerMapTunnelsImage = byId<HTMLImageElement>("player-map-tunnels");
const playerMapRatTunnelsImage = byId<HTMLImageElement>("player-map-rat-tunnels");
const playerMapCanvas = byId<HTMLCanvasElement>("player-map-canvas");
const playerMapOverlay = byId<HTMLDivElement>("player-map-overlay");
const mapFullscreenButton = byId<HTMLButtonElement>("map-fullscreen");
const mapLoadMessage = byId<HTMLDivElement>("map-load-message");
const mapLoadText = byId<HTMLParagraphElement>("map-load-text");
const mapRetryButton = byId<HTMLButtonElement>("map-retry");
const mapPreviewBadge = byId<HTMLSpanElement>("map-preview-badge");
const mapSourceText = byId<HTMLParagraphElement>("map-source-text");
const playerMapLegend = byId<HTMLDivElement>("player-map-legend");
const playToggle = byId<HTMLButtonElement>("player-play-toggle");
const playbackSpeedSelect = byId<HTMLSelectElement>("player-playback-speed");
const mapPositionCount = byId<HTMLSpanElement>("map-position-count");
const timelineFill = document.querySelector<HTMLSpanElement>(".timeline-track-fill");
const replayTimelineTime = byId<HTMLSpanElement>("replay-timeline-time");

byId<HTMLImageElement>("info-icon").src = infoIcon;
byId<HTMLImageElement>("route-icon").src = routeIcon;

function loadInstalledVersion(): void {
  if (!("__TAURI_INTERNALS__" in window)) {
    appVersionLabel.textContent = "DEV";
    appVersionLabel.title = "Browser preview; the desktop version is available in the installed app.";
    return;
  }

  void getVersion()
    .then((version) => {
      appVersionLabel.textContent = "v" + version;
      appVersionLabel.title = "Installed Afterlock version " + version;
    })
    .catch(() => {
      appVersionLabel.textContent = "VERSION UNKNOWN";
      appVersionLabel.title = "The installed app version could not be read.";
    });
}

loadInstalledVersion();

const PLAYER_COLOURS = [
  "#55C0D5", "#E87569", "#83C98D", "#E2B75F",
  "#A58BE8", "#E18AC1", "#76A9E8", "#D38D5E",
  "#63C4A5", "#C7A0E9", "#B6C96D", "#D77A9A",
];

let isBusy = false;
let currentPlayerSnapshots: PlayerSnapshot[] = [];
let currentMapObjectSnapshots: MapObjectSnapshot[] = [];
let currentDestroyedMapProps: DestroyedMapProp[] = [];
let currentDeathEvents: PlayerDeathMapEvent[] = [];
let currentProjectileEvents: ProjectileMapEvent[] = [];
let currentAbilityEvents: AbilityMapEvent[] = [];
let selectedPlayerSlot: number | null = null;
let currentMapPlayerHitTargets: PlayerMapHitTarget[] = [];
let playerFollowPanelDragPointer: number | null = null;
let playerFollowPanelDragOffset = { x: 0, y: 0 };
let lastSeenMapObjectMarkers = 0;
let campTimerDataAvailable = false;
let replayElevationBaselineZ: number | null = null;
let nextInspectionId = 0;
let activeInspectionId = 0;
let playerSampleBatches = new Map<number, PlayerSnapshot[]>();
let mapObjectSampleBatches = new Map<number, MapObjectSnapshot[]>();
let replaySampleChunkWaiter: (() => void) | null = null;
let replaySamplesListenersReady: Promise<void> = Promise.resolve();
let replaySamplesListenerError: string | null = null;
let currentStaticMapMarkers: StaticMapMarker[] = [];
let currentStaticObjectiveMarkers: Array<{ kind: string; x: number; y: number; team: number | null }> = [];
let staticMapEntityDataAvailable = false;
let urnTrackingAvailable = false;
let mapLayerVisibility = {
  props: true,
  troopers: true,
  objectives: true,
  camps: true,
  pickups: true,
  urn: true,
  sinners: true,
  interactables: true,
  deaths: true,
  gunfire: true,
  abilities: true,
};
let mapArtLayerVisibility = {
  tunnels: false,
  ratTunnels: false,
};
let currentSnapshotIndex = 0;
let mapTeamOrder: number[] = [];
let currentReplayMapName = "";
let currentReplayBuildNumber = "";
let deadlockMapRadius = 0;
let deadlockMapAssetVersion: number | null = null;
let deadlockMapAssetsReady = false;
let deadlockMapAssetsPromise: Promise<void> | null = null;
let mapLoadGeneration = 0;

const DEADLOCK_ASSET_API = "https://api.deadlock-api.com/v1/assets";
let isPlaying = false;
let playbackFrameHandle: number | undefined;
let lastPlaybackFrameMs: number | undefined;
let playbackElapsedSeconds = 0;
let playbackSpeed = 1;
let replayTickIntervalSeconds = 1 / 64;
let playerTrailCanvas: HTMLCanvasElement | null = null;
let playerTrailContext: CanvasRenderingContext2D | null = null;
let playerTrailCacheIndex = -1;
let playerTrailCacheKey = "";
let playerTrailLastPoints = new Map<number, { x: number; y: number; time: number }>();
let toastTimeout: number | undefined;

function setStatus(message: string): void {
  statusLine.textContent = message;
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.classList.add("toast-visible");
  if (toastTimeout !== undefined) {
    window.clearTimeout(toastTimeout);
  }
  toastTimeout = window.setTimeout(() => {
    toast.classList.remove("toast-visible");
  }, 4200);
}

function showBusy(fileName: string): void {
  stopPlayback();
  isBusy = true;
  mapLoadGeneration += 1;
  deadlockMapAssetsPromise = null;
  currentReplayMapName = "";
  playerMapArt.hidden = true;
  playerMapCanvas.hidden = true;
  playerMapOverlay.hidden = true;
  mapLoadMessage.hidden = true;
  dropState.hidden = true;
  results.hidden = true;
  analysisState.hidden = false;
  byId<HTMLHeadingElement>("analysis-title").textContent = `Inspecting ${fileName}`;
  analysisProgress.textContent = "Reading replay metadata and preloading player positions at up to 30 samples per second…";
  matchContext.textContent = "ANALYSING REPLAY";
  clearButton.disabled = true;
  setStatus("The replay is being inspected locally. Anonymous player samples stay on this computer.");
}

function showError(message: string): void {
  isBusy = false;
  stopPlayback();
  mapLoadGeneration += 1;
  deadlockMapAssetsPromise = null;
  currentReplayMapName = "";
  playerMapArt.hidden = true;
  playerMapCanvas.hidden = true;
  playerMapOverlay.hidden = true;
  mapLoadMessage.hidden = true;
  analysisState.hidden = true;
  dropState.hidden = false;
  matchContext.textContent = "REPLAY NOT LOADED";
  setStatus(message);
  showToast(message);
}

async function waitForReplaySampleBatches(
  inspectionId: number,
  expectedPlayerBatchCount: number,
  expectedMapObjectBatchCount: number,
  expectedPlayerSnapshotCount: number,
  expectedMapObjectSnapshotCount: number,
): Promise<void> {
  const validCount = (value: number): boolean =>
    Number.isSafeInteger(value) && value >= 0;
  if (![expectedPlayerBatchCount, expectedMapObjectBatchCount,
    expectedPlayerSnapshotCount, expectedMapObjectSnapshotCount].every(validCount)) {
    throw new Error("The replay inspector returned invalid sample batch counts.");
  }

  const hasEveryBatch = <T>(batches: Map<number, T[]>, expectedCount: number): boolean => {
    if (batches.size !== expectedCount) return false;
    for (let index = 0; index < expectedCount; index += 1) {
      if (!batches.has(index)) return false;
    }
    return true;
  };

  const allBatchesReceived = (): boolean =>
    hasEveryBatch(playerSampleBatches, expectedPlayerBatchCount) &&
    hasEveryBatch(mapObjectSampleBatches, expectedMapObjectBatchCount);

  if (!allBatchesReceived()) {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        replaySampleChunkWaiter = null;
        reject(new Error(
          "Timed out receiving replay samples. The report was not loaded with incomplete timeline data.",
        ));
      }, 60_000);

      const checkReceivedBatches = (): void => {
        if (inspectionId !== activeInspectionId) {
          window.clearTimeout(timeout);
          replaySampleChunkWaiter = null;
          reject(new Error("Replay inspection was superseded before its samples were received."));
          return;
        }
        if (allBatchesReceived()) {
          window.clearTimeout(timeout);
          replaySampleChunkWaiter = null;
          resolve();
        }
      };

      replaySampleChunkWaiter = checkReceivedBatches;
      checkReceivedBatches();
    });
  }

  if (inspectionId !== activeInspectionId) {
    throw new Error("Replay inspection was superseded before its samples were received.");
  }
  if (!allBatchesReceived()) {
    throw new Error("The replay inspector returned an incomplete set of sample batches.");
  }

  currentPlayerSnapshots = [...playerSampleBatches.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([, snapshots]) => snapshots);
  currentMapObjectSnapshots = [...mapObjectSampleBatches.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([, snapshots]) => snapshots);
  playerSampleBatches.clear();
  mapObjectSampleBatches.clear();

  if (currentPlayerSnapshots.length !== expectedPlayerSnapshotCount ||
      currentMapObjectSnapshots.length !== expectedMapObjectSnapshotCount) {
    currentPlayerSnapshots = [];
    currentMapObjectSnapshots = [];
    throw new Error("The replay inspector's sample counts did not match the streamed timeline data.");
  }
}

function addTableRows(
  body: HTMLTableSectionElement,
  rows: Array<{ name: string; count: number }>,
  emptyMessage: string,
): void {
  body.replaceChildren();

  if (rows.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 2;
    cell.className = "empty-cell";
    cell.textContent = emptyMessage;
    row.append(cell);
    body.append(row);
    return;
  }

  for (const item of rows) {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    const countCell = document.createElement("td");
    nameCell.className = "class-name";
    nameCell.textContent = item.name;
    countCell.className = "number-cell";
    countCell.textContent = item.count.toLocaleString();
    row.append(nameCell, countCell);
    body.append(row);
  }
}

function addEntityFieldRows(
  body: HTMLTableSectionElement,
  rows: EntityFieldRow[],
): void {
  body.replaceChildren();

  if (rows.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.className = "empty-cell";
    cell.textContent = "No relevant decoded entity fields were sampled.";
    row.append(cell);
    body.append(row);
    return;
  }

  for (const item of rows) {
    const row = document.createElement("tr");
    const values = [
      item.class_name,
      item.field_path,
      item.value_kind,
      item.distinct_entities.toLocaleString(),
    ];

    values.forEach((value, index) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      if (index < 3) cell.className = "class-name";
      else cell.className = "number-cell";
      row.append(cell);
    });
    body.append(row);
  }
}

function addEventFieldRows(
  body: HTMLTableSectionElement,
  rows: EventFieldRow[],
): void {
  body.replaceChildren();

  if (rows.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 2;
    cell.className = "empty-cell";
    cell.textContent = "No legacy event key names were reported.";
    row.append(cell);
    body.append(row);
    return;
  }

  for (const item of rows) {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    const fieldsCell = document.createElement("td");
    nameCell.className = "class-name";
    nameCell.textContent = item.event_name;
    fieldsCell.className = "field-list";
    fieldsCell.textContent = item.field_names.join(", ");
    row.append(nameCell, fieldsCell);
    body.append(row);
  }
}

function formatSampleValue(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function hasWorldPosition(player: PlayerSample): boolean {
  return player.x !== null && player.y !== null &&
    Number.isFinite(player.x) && Number.isFinite(player.y);
}

function formatReplayClock(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const wholeSeconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return String(minutes).padStart(2, "0") + ":" +
    String(wholeSeconds).padStart(2, "0") + "." + String(tenths);
}

function renderPlayerMapLegend(): void {
  playerMapLegend.replaceChildren();
  const firstSeenBySlot = new Map<number, number | null>();

  for (const snapshot of currentPlayerSnapshots) {
    for (const player of snapshot.players) {
      if (!firstSeenBySlot.has(player.slot)) {
        firstSeenBySlot.set(player.slot, player.team_num);
      }
    }
  }

  const slots = [...firstSeenBySlot.keys()].sort((a, b) => a - b);
  for (const slot of slots) {
    const entry = document.createElement("span");
    entry.className = "player-map-legend-entry";

    const swatch = document.createElement("i");
    swatch.className = "player-map-legend-swatch";
    swatch.style.backgroundColor = PLAYER_COLOURS[slot % PLAYER_COLOURS.length];

    const name = document.createElement("strong");
    name.textContent = "P" + (slot + 1);

    const team = document.createElement("small");
    const teamNumber = firstSeenBySlot.get(slot);
    team.textContent = teamNumber === null || teamNumber === undefined
      ? "Team —"
      : "Team " + teamNumber;

    entry.append(swatch, name, team);
    playerMapLegend.append(entry);
  }

  if (slots.length === 0) {
    const empty = document.createElement("span");
    empty.className = "player-map-legend-empty";
    empty.textContent = "No player slots detected";
    playerMapLegend.append(empty);
  }

  const objectLegend = [
    { symbol: "■", label: "Wood box / box", colour: "#ad835b" },
    { symbol: "▦", label: "Metal box", colour: "#aebac4" },
    { symbol: "◆", label: "Golden statue", colour: "#f0c64c" },
    { symbol: "●", label: "Trooper", colour: "#55C0D5" },
    { symbol: "G", label: "Guardian", colour: "#55C0D5" },
    { symbol: "W", label: "Walker", colour: "#E87569" },
    { symbol: "C", label: "Neutral camp", colour: "#e7b95b" },
    { symbol: "S", label: "Shrine · Team A", colour: "#55C0D5" },
    { symbol: "S", label: "Shrine · Team B", colour: "#E87569" },
    { symbol: "U", label: "Urn / carrier", colour: "#ffda65" },
    { symbol: "S / M / L", label: "Neutral camp tier", colour: "#e7b95b" },
    { symbol: "+", label: "Healing snack / spawn", colour: "#83c98d" },
    { symbol: "R", label: "Rejuvenator", colour: "#83c98d" },
    { symbol: "$", label: "Soul Bag", colour: "#83c98d" },
    { symbol: "✕", label: "Player death", colour: "#e87569" },
    { symbol: "SS", label: "Sinner's Sacrifice", colour: "#b28be8" },
  ];
  for (const item of objectLegend) {
    const entry = document.createElement("span");
    entry.className = "player-map-legend-entry map-object-legend-entry";
    const symbol = document.createElement("strong");
    symbol.textContent = item.symbol;
    symbol.style.color = item.colour;
    const label = document.createElement("small");
    label.textContent = item.label;
    entry.append(symbol, label);
    playerMapLegend.append(entry);
  }
}


function collectStaticObjectiveMarkers(
  positions: Record<string, StaticObjectivePosition> | null | undefined,
): Array<{ kind: string; x: number; y: number; team: number | null }> {
  if (!positions) return [];
  const markers: Array<{ kind: string; x: number; y: number; team: number | null }> = [];
  for (const [key, position] of Object.entries(positions)) {
    if (!Number.isFinite(position?.left_relative) || !Number.isFinite(position?.top_relative)) continue;
    const name = key.toLowerCase();
    const tier = name.match(/tier([123])/);
    const kind = name.includes("patron") || name.includes("core") ? "patron"
      : name.includes("mid_boss") || name.includes("midboss") ? "mid_boss"
      : name.includes("shrine") || tier?.[1] === "3" ? "shrine"
      : name.includes("walker") || tier?.[1] === "2" ? "walker"
      : name.includes("guardian") || tier?.[1] === "1" ? "guardian"
      : "objective";
    const teamMatch = name.match(/team([0-9]+)/);
    markers.push({
      kind,
      x: position.left_relative,
      y: position.top_relative,
      team: teamMatch ? Number(teamMatch[1]) : null,
    });
  }
  return markers;
}

function collectStaticMapMarkers(
  entities: DeadlockMapEntities | null | undefined,
  neutralCamps: StaticNeutralCamp[] | null | undefined,
): StaticMapMarker[] {
  const markers: StaticMapMarker[] = [];
  const mapEntities = entities ?? {};
  const categories: Array<[keyof DeadlockMapEntities, string]> = [
    ["crates", "wooden_crate"],
    ["tough_crates", "metal_crate"],
    ["golden_statues", "golden_statue"],
    ["soul_urn_pads", "urn_pad"],
    ["soul_urn_spawns", "urn_spawn"],
    ["healing_snacks", "healing_snack_spawn"],
    ["shops", "shop"],
    ["base_sentries", "base_sentry"],
    ["bells", "bell"],
    ["bounce_pads", "bounce_pad"],
    ["bridge_buffs", "bridge_buff"],
    ["climb_ropes", "climb_rope"],
    ["cosmic_veils", "cosmic_veil"],
    ["steam_vents", "steam_vent"],
    ["teleporters", "teleporter"],
    ["unstable_rifts", "unstable_rift"],
  ];

  for (const [category, kind] of categories) {
    const entries = mapEntities[category];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const position = entry?.position;
      if (!Array.isArray(position) || position.length < 2 ||
          !Number.isFinite(position[0]) || !Number.isFinite(position[1])) continue;
      markers.push({
        kind,
        x: position[0],
        y: position[1],
        z: Number.isFinite(position[2]) ? position[2] : 0,
        team: Number.isFinite(entry.team) ? entry.team as number : null,
      });
    }
  }
  for (const camp of neutralCamps ?? []) {
    const position = camp?.position;
    if (!Array.isArray(position) || position.length < 2 ||
        !Number.isFinite(position[0]) || !Number.isFinite(position[1])) continue;
    const campKind = camp.kind?.toLowerCase() ?? "unknown";
    markers.push({
      kind: campKind === "casino" ? "sinners_sacrifice" : "neutral_camp",
      x: position[0],
      y: position[1],
      z: Number.isFinite(position[2]) ? position[2] : 0,
      team: null,
      label: campKind === "casino" ? "SS"
        : campKind === "small" ? "S"
        : campKind === "medium" ? "M"
        : campKind === "large" ? "L"
        : campKind === "super" ? "X"
        : "C",
    });
  }
  return markers;
}

function isMapLayerEnabled(kind: string): boolean {
  if (["wooden_crate", "metal_crate", "crate", "golden_statue", "breakable"].includes(kind)) {
    return mapLayerVisibility.props;
  }
  if (kind === "trooper" || kind === "neutral") return mapLayerVisibility.troopers;
  if (kind === "neutral_camp") return mapLayerVisibility.camps;
  if (["guardian", "walker", "base_guardian", "shrine", "patron", "mid_boss"].includes(kind)) {
    return mapLayerVisibility.objectives;
  }
  if (["healing_snack", "soul_bag", "rejuvenator"].includes(kind)) return mapLayerVisibility.pickups;
  if (["urn", "urn_pad", "urn_spawn"].includes(kind)) return mapLayerVisibility.urn;
  if (kind === "sinners_sacrifice") return mapLayerVisibility.sinners;
  if (kind === "death") return mapLayerVisibility.deaths;
  return mapLayerVisibility.interactables;
}

function getMapTeamColour(team: number | null): string {
  if (team === 2 || team === 0) return "#55C0D5";
  if (team === 3 || team === 1) return "#E87569";
  return "#E2B75F";
}

function getMapObjectsAtTime(timeSeconds: number): MapObjectSample[] {
  return interpolateMapObjects(currentMapObjectSnapshots, timeSeconds);
}

function drawMapSymbol(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  kind: string,
  colour: string,
  scale = 1,
  labelOverride?: string,
): void {
  context.save();
  context.translate(x, y);
  context.scale(scale, scale);
  context.fillStyle = colour;
  context.strokeStyle = "#101820";
  context.lineWidth = 1.4;

  if (kind === "death") {
    context.beginPath();
    context.arc(0, 0, 8, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.strokeStyle = "#fff4f4";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(-3.5, -3.5); context.lineTo(3.5, 3.5);
    context.moveTo(3.5, -3.5); context.lineTo(-3.5, 3.5);
    context.stroke();
  } else if (kind === "wooden_crate" || kind === "metal_crate" || kind === "crate" || kind === "breakable") {
    const size = kind === "metal_crate" ? 5.2 : 4.7;
    context.fillRect(-size, -size, size * 2, size * 2);
    context.strokeRect(-size, -size, size * 2, size * 2);
    if (kind === "metal_crate") {
      context.strokeStyle = "rgba(255,255,255,0.7)";
      context.beginPath();
      context.moveTo(-3, -3); context.lineTo(3, 3);
      context.moveTo(3, -3); context.lineTo(-3, 3);
      context.stroke();
    }
  } else if (kind === "golden_statue") {
    context.rotate(Math.PI / 4);
    context.fillRect(-5, -5, 10, 10);
    context.strokeRect(-5, -5, 10, 10);
    context.rotate(-Math.PI / 4);
    context.fillStyle = "#fff2b0";
    context.fillRect(-1, -3, 2, 6);
  } else if (kind === "trooper" || kind === "neutral") {
    context.beginPath();
    context.arc(0, 0, kind === "trooper" ? 3.2 : 2.7, 0, Math.PI * 2);
    context.fill();
    context.stroke();
  } else {
    const labels: Record<string, string> = {
      guardian: "G", walker: "W", base_guardian: "BG", shrine: "S",
      patron: "P", mid_boss: "MB", objective: "O", urn: "U", sinners_sacrifice: "SS",
      crate: "BOX",
      neutral_camp: "C",
      urn_pad: "UP", urn_spawn: "U", rejuvenator: "R", healing_snack: "+",
      healing_snack_spawn: "+", soul_bag: "$", shop: "SH", base_sentry: "BS", bell: "B",
      bounce_pad: "↗", bridge_buff: "BB", climb_rope: "CR",
      cosmic_veil: "CV", steam_vent: "V", teleporter: "T", unstable_rift: "R",
    };
    const label = labelOverride ?? labels[kind] ?? "?";
    const radius = label.length > 1 ? 9 : 7.5;
    context.beginPath();
    context.arc(0, 0, radius, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.fillStyle = "#101820";
    context.font = "800 7px Inter, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(label, 0, 0.5);
  }
  context.restore();
}

function drawMapHealthBar(
  context: CanvasRenderingContext2D,
  centreX: number,
  topY: number,
  health: number | null,
  maxHealth: number | null,
  width = 18,
  showExactValue = false,
): void {
  if (health === null || maxHealth === null || !Number.isFinite(health) ||
      !Number.isFinite(maxHealth) || maxHealth <= 0) return;
  const ratio = Math.max(0, Math.min(1, health / maxHealth));
  const colour = ratio > 0.55 ? "#76d58b" : ratio > 0.25 ? "#e4c66a" : "#eb7b72";
  context.save();
  context.fillStyle = "rgba(5, 10, 15, 0.92)";
  context.fillRect(centreX - width / 2 - 1, topY - 1, width + 2, 4);
  context.fillStyle = "#34424e";
  context.fillRect(centreX - width / 2, topY, width, 2);
  context.fillStyle = colour;
  context.fillRect(centreX - width / 2, topY, width * ratio, 2);
  if (showExactValue) {
    context.font = "600 7px Inter, sans-serif";
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.fillStyle = "#f4f6f8";
    context.fillText(
      Math.round(health).toLocaleString() + "/" + Math.round(maxHealth).toLocaleString(),
      centreX + width / 2 + 3,
      topY + 1,
    );
  }
  context.restore();
}

function formatCampCountdown(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds <= 0.5) return "READY";
  const whole = Math.ceil(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

function drawCampTimerBadges(
  context: CanvasRenderingContext2D,
  project: (x: number, y: number) => { x: number; y: number } | null,
  timeSeconds: number,
): number {
  const midBossPosition = currentStaticObjectiveMarkers.find(marker => marker.kind === "mid_boss") ?? null;
  const timers = getCampTimersAtTime(currentMapObjectSnapshots, timeSeconds, midBossPosition);
  let drawn = 0;
  for (const timer of timers) {
    if (timer.is_mid_boss ? !mapLayerVisibility.objectives : !mapLayerVisibility.camps) continue;
    const point = project(timer.x, timer.y);
    if (!point) continue;
    const title = timer.is_mid_boss ? "MID BOSS" : "CAMP";
    const text = title + " " + formatCampCountdown(timer.seconds_until_spawn);
    context.save();
    context.font = "700 8px Inter, sans-serif";
    const width = Math.ceil(context.measureText(text).width) + 10;
    const left = point.x + 10;
    const top = point.y - 7;
    context.fillStyle = "rgba(9, 15, 22, 0.9)";
    context.fillRect(left, top, width, 14);
    context.strokeStyle = timer.is_mid_boss ? "#b28be8" : "#e7b95b";
    context.lineWidth = 1;
    context.strokeRect(left, top, width, 14);
    context.fillStyle = "#f4f6f8";
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.fillText(text, left + 5, top + 7);
    context.restore();
    drawn += 1;
  }
  return drawn;
}

function drawMapObjects(
  context: CanvasRenderingContext2D,
  project: (x: number, y: number) => { x: number; y: number } | null,
  timeSeconds: number,
  viewport: { x: number; y: number; width: number; height: number },
): number {
  let drawn = 0;
  lastSeenMapObjectMarkers = 0;
  const dynamic = getMapObjectsAtTime(timeSeconds);
  const visibleStaticMarkers = visibleStaticMapMarkers(
    currentStaticMapMarkers,
    currentDestroyedMapProps,
    timeSeconds,
  );
  for (const marker of visibleStaticMarkers) {
    if (!isMapLayerEnabled(marker.kind)) continue;
    // The static camp location remains as a fallback; while the live machine is
    // present, use its replay position instead of drawing two overlapping icons.
    if (marker.kind === "sinners_sacrifice" && dynamic.some(object =>
      object.kind === "sinners_sacrifice" &&
      Math.hypot(object.x - marker.x, object.y - marker.y) <= 512,
    )) continue;
    const point = project(marker.x, marker.y);
    if (!point) continue;
    const colour = marker.kind === "wooden_crate" || marker.kind === "crate" ? "#ad835b"
      : marker.kind === "metal_crate" ? "#aebac4"
      : marker.kind === "golden_statue" ? "#f0c64c"
      : marker.kind.startsWith("urn_") ? "#f3c65a"
      : marker.kind === "sinners_sacrifice" ? "#b28be8"
      : getMapTeamColour(marker.team);
    drawMapSymbol(
      context,
      point.x,
      point.y,
      marker.kind,
      colour,
      scaleForElevation(marker.z, replayElevationBaselineZ),
      marker.label,
    );
    drawn += 1;
  }

  for (const marker of currentStaticObjectiveMarkers) {
    if (!mapLayerVisibility.objectives) continue;
    const point = {
      x: viewport.x + marker.x * viewport.width,
      y: viewport.y + marker.y * viewport.height,
    };
    context.save();
    context.globalAlpha = 0.52;
    drawMapSymbol(context, point.x, point.y, marker.kind, getMapTeamColour(marker.team));
    context.restore();
    drawn += 1;
  }

  for (const object of dynamic) {
    if (!isMapLayerEnabled(object.kind)) continue;
    const point = project(object.x, object.y);
    if (!point) continue;
    let colour = getMapTeamColour(object.team_num);
    if (object.kind === "crate" || object.kind === "breakable") {
      colour = "#ad835b";
    } else if (object.kind === "golden_statue") {
      colour = "#f0c64c";
    } else if (object.kind === "guardian" || object.kind === "walker" ||
        object.kind === "base_guardian" || object.kind === "shrine") {
      colour = getMapTeamColour(object.team_num);
    } else if (object.kind === "neutral" || object.kind === "mid_boss") {
      colour = "#e7b95b";
    } else if (object.kind === "urn") {
      colour = "#ffda65";
    } else if (object.kind === "sinners_sacrifice") {
      colour = "#b28be8";
    } else if (object.kind === "trooper") {
      colour = getMapTeamColour(object.team_num);
    } else if (object.kind === "healing_snack") {
      colour = "#83c98d";
    }
    const scale = scaleForElevation(object.z, replayElevationBaselineZ);
    context.save();
    context.globalAlpha = object.is_stale ? 0.38 : 1;
    if (object.is_stale) lastSeenMapObjectMarkers += 1;
    drawMapSymbol(context, point.x, point.y, object.kind, colour, scale);
    const showObjectiveHealth = ["guardian", "walker", "base_guardian", "shrine", "patron", "mid_boss", "sinners_sacrifice"].includes(object.kind);
    drawMapHealthBar(
      context, point.x, point.y + 10 * scale,
      object.health, object.max_health, 17 * scale, showObjectiveHealth,
    );
    context.restore();
    drawn += 1;
  }

  if (mapLayerVisibility.deaths) {
    for (const event of currentDeathEvents) {
      if (event.time_seconds > timeSeconds) break;
      const point = project(event.x, event.y);
      if (!point) continue;
      drawMapSymbol(context, point.x, point.y, "death", "#e87569");
      drawn += 1;
    }
  }

  if (mapLayerVisibility.gunfire || mapLayerVisibility.abilities) {
    const sampledPlayers = interpolatePlayerPositions(currentPlayerSnapshots, timeSeconds)
      .filter(hasWorldPosition);
    const playerByEntity = new Map<number, PlayerSample>();
    for (const player of sampledPlayers) {
      if (player.entity_index !== null) playerByEntity.set(player.entity_index, player);
      if (player.controller_entity_index !== null) playerByEntity.set(player.controller_entity_index, player);
    }

    if (mapLayerVisibility.gunfire || mapLayerVisibility.abilities) {
      const projectCombatPoint = (x: number, y: number): { x: number; y: number } => {
        const normalized = worldToMapFraction(x, y, deadlockMapRadius);
        return {
          x: viewport.x + Math.max(0, Math.min(1, normalized.left)) * viewport.width,
          y: viewport.y + Math.max(0, Math.min(1, normalized.top)) * viewport.height,
        };
      };
      for (const event of projectilesVisibleAtTime(currentProjectileEvents, timeSeconds)) {
        if (event.ability_as_bullet ? !mapLayerVisibility.abilities : !mapLayerVisibility.gunfire) continue;
        const shooter = event.shooter_entity_index === null
          ? undefined
          : playerByEntity.get(event.shooter_entity_index);
        if (!shooter) continue;
        const colour = PLAYER_COLOURS[shooter.slot % PLAYER_COLOURS.length];
        const from = projectCombatPoint(event.start_x, event.start_y);
        const endX = event.start_x + (event.end_x - event.start_x) * event.progress;
        const endY = event.start_y + (event.end_y - event.start_y) * event.progress;
        const to = projectCombatPoint(endX, endY);
        if (!from || !to) continue;

        context.save();
        context.globalAlpha = event.alpha * (event.is_estimated_path ? 0.72 : 1);
        context.strokeStyle = colour;
        context.fillStyle = colour;
        context.lineWidth = event.kind === "impact" ? 2.4 : 1.8;
        context.lineCap = "round";
        context.shadowColor = colour;
        context.shadowBlur = event.kind === "impact" ? 8 : 5;
        if (event.is_estimated_path) context.setLineDash([3, 3]);
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
        context.setLineDash([]);
        context.shadowBlur = 0;

        if (event.kind === "impact") {
          context.beginPath();
          context.arc(to.x, to.y, 3.5 + (1 - event.alpha) * 5, 0, Math.PI * 2);
          context.stroke();
          if (event.damage !== null && event.damage > 0) {
            context.font = "800 9px Inter, sans-serif";
            context.textAlign = "left";
            context.textBaseline = "bottom";
            context.fillText("-" + event.damage.toLocaleString(), to.x + 5, to.y - 4);
          }
        } else {
          context.beginPath();
          context.arc(to.x, to.y, 2.6, 0, Math.PI * 2);
          context.fill();
        }
        context.restore();
        drawn += 1;
      }
    }

    if (mapLayerVisibility.abilities) {
      for (const event of abilityEventsVisibleAtTime(currentAbilityEvents, timeSeconds)) {
        const actor = event.actor_entity_index === null
          ? undefined
          : playerByEntity.get(event.actor_entity_index);
        const player = actor ?? (event.player_entity_index === null
          ? undefined
          : playerByEntity.get(event.player_entity_index));
        const victim = event.victim_entity_index === null
          ? undefined
          : playerByEntity.get(event.victim_entity_index);
        const relevantPlayer = player ?? victim;
        if (!relevantPlayer) continue;

        const anchor = player ?? victim;
        if (!anchor || !hasWorldPosition(anchor)) continue;
        const anchorPoint = project(anchor.x as number, anchor.y as number);
        if (!anchorPoint) continue;
        const colour = PLAYER_COLOURS[relevantPlayer.slot % PLAYER_COLOURS.length];

        context.save();
        context.globalAlpha = event.alpha;
        if (player && victim && hasWorldPosition(victim)) {
          const victimPoint = project(victim.x as number, victim.y as number);
          if (victimPoint) {
            context.strokeStyle = colour;
            context.lineWidth = 1.5;
            context.setLineDash([2, 3]);
            context.beginPath();
            context.moveTo(anchorPoint.x, anchorPoint.y);
            context.lineTo(victimPoint.x, victimPoint.y);
            context.stroke();
            context.setLineDash([]);
          }
        }

        context.strokeStyle = colour;
        context.fillStyle = "rgba(10, 15, 23, 0.9)";
        context.lineWidth = 1.8;
        context.shadowColor = colour;
        context.shadowBlur = 8;
        context.beginPath();
        context.arc(anchorPoint.x, anchorPoint.y, 9 + (1 - event.alpha) * 5, 0, Math.PI * 2);
        context.fill();
        context.stroke();
        context.shadowBlur = 0;

        const rawLabel = event.event_kind === "used"
          ? (event.ability_name?.trim() || (event.ability_id === null ? "ABILITY" : "ABILITY #" + event.ability_id))
          : (event.ability_id === null ? "ABILITY HIT" : "HIT #" + event.ability_id);
        const label = rawLabel.length > 22 ? rawLabel.slice(0, 20) + "…" : rawLabel;
        context.font = "800 8px Inter, sans-serif";
        const labelWidth = Math.ceil(context.measureText(label).width) + 10;
        const labelX = anchorPoint.x + 12;
        const labelY = anchorPoint.y - 17;
        context.fillStyle = "rgba(10, 15, 23, 0.94)";
        context.fillRect(labelX, labelY, labelWidth, 13);
        context.strokeStyle = colour;
        context.strokeRect(labelX, labelY, labelWidth, 13);
        context.fillStyle = "#f4f6f8";
        context.textAlign = "left";
        context.textBaseline = "middle";
        context.fillText(label, labelX + 5, labelY + 6.5);
        context.restore();
        drawn += 1;
      }
    }
  }

  drawn += drawCampTimerBadges(context, project, timeSeconds);
  return drawn;
}

function describeLoadedMapAssets(versionLabel: string): string {
  const objectiveStatus = currentStaticObjectiveMarkers.length.toLocaleString() + " static objective locations";
  const interactableStatus = staticMapEntityDataAvailable
    ? currentStaticMapMarkers.length.toLocaleString() + " static interactable/camp locations"
    : "static interactable positions unavailable in this asset build";
  const urnStatus = urnTrackingAvailable ? "Urn carrier tracking available" : "Urn carrier tracking unavailable (Boon data catalog missing)";
  const mapVersionStatus = "Replay header build " + (currentReplayBuildNumber || "unknown") +
    " is shown separately; it is not assumed to equal the map API's client-version number. Latest available map assets are used, so some placements may differ.";
  const campStatus = campTimerDataAvailable
    ? "Neutral-camp and Mid-Boss timer vectors were found in this replay."
    : "Neutral-camp spawn timer vectors were not available in this replay.";
  const deathStatus = currentDeathEvents.length.toLocaleString() +
    " player-death map events passed the nearby-player coordinate sanity filter.";
  const combatStatus = currentProjectileEvents.length.toLocaleString() +
    " recorded projectile fire/impact events and " +
    currentAbilityEvents.length.toLocaleString() +
    " important ability-use/contact notifications. Shot paths without a recorded target are dashed estimates.";
  const elevationStatus = replayElevationBaselineZ === null
    ? "No reliable elevation baseline; player marker sizes remain uniform."
    : "Marker size gives a bounded relative-height cue only; it does not classify floors.";
  return "Deadlock game-file map assets v" + versionLabel +
    " via Deadlock API. Player X/Y uses the game's world-to-minimap transform. " +
    mapVersionStatus + " " + objectiveStatus + "; " + interactableStatus + ". " +
    urnStatus + " " + campStatus + " " + deathStatus + " " + combatStatus + " " + elevationStatus +
    " Faded markers mean the replay entity was last seen outside the potentially visible set.";
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Map service returned HTTP " + response.status + ".");
  return await response.json() as T;
}

function loadMapImage(image: HTMLImageElement, url: string | null): Promise<void> {
  if (!url) {
    image.hidden = true;
    image.removeAttribute("src");
    return Promise.resolve();
  }
  image.hidden = false;
  return new Promise((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("A Deadlock map image layer could not be loaded."));
    image.src = url;
  });
}

function syncMapArtLayerVisibility(): void {
  const hasTunnels = Boolean(playerMapTunnelsImage.getAttribute("src"));
  const hasRatTunnels = Boolean(playerMapRatTunnelsImage.getAttribute("src"));
  playerMapTunnelsImage.hidden = !hasTunnels || !mapArtLayerVisibility.tunnels;
  playerMapRatTunnelsImage.hidden = !hasRatTunnels || !mapArtLayerVisibility.ratTunnels;
  document.querySelectorAll<HTMLInputElement>("[data-map-art-layer]").forEach((input) => {
    const key = input.dataset.mapArtLayer as keyof typeof mapArtLayerVisibility | undefined;
    if (!key || !(key in mapArtLayerVisibility)) return;
    input.disabled = key === "tunnels" ? !hasTunnels : !hasRatTunnels;
    input.checked = !input.disabled && mapArtLayerVisibility[key];
  });
}

function updateMapArtLayout(canvasWidth: number, canvasHeight: number): { x: number; y: number; width: number; height: number } | null {
  const fitted = fitImageContain(
    playerMapBaseImage.naturalWidth,
    playerMapBaseImage.naturalHeight,
    canvasWidth,
    canvasHeight,
  );
  if (!fitted) return null;
  playerMapArt.style.left = fitted.x + "px";
  playerMapArt.style.top = fitted.y + "px";
  playerMapArt.style.width = fitted.width + "px";
  playerMapArt.style.height = fitted.height + "px";
  return fitted;
}

function showMapLoadError(error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  playerMapArt.hidden = true;
  playerMapCanvas.hidden = true;
  mapLoadMessage.hidden = false;
  mapLoadText.textContent = "The real Deadlock map could not be loaded. " + detail;
  mapRetryButton.hidden = false;
  mapPreviewBadge.textContent = "MAP UNAVAILABLE";
  mapSourceText.textContent = "Player coordinates are not being drawn on a substitute or guessed map.";
}

async function loadDeadlockMapAssets(): Promise<void> {
  if (!currentReplayMapName) return;
  const replayMapName = currentReplayMapName;
  const loadGeneration = mapLoadGeneration;
  if (replayMapName.toLowerCase() !== "start") {
    showMapLoadError(new Error("No matching top-down asset set is configured for replay map '" + replayMapName + "'."));
    return;
  }

  if (deadlockMapAssetsReady) {
    playerMapArt.hidden = false;
    playerMapCanvas.hidden = false;
    mapLoadMessage.hidden = true;
    syncMapArtLayerVisibility();
    mapPreviewBadge.textContent = "LATEST MAP ASSETS";
    const versionLabel = deadlockMapAssetVersion === null ? "latest" : String(deadlockMapAssetVersion);
    mapSourceText.textContent = describeLoadedMapAssets(versionLabel);
    renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
    return;
  }
  if (deadlockMapAssetsPromise) return deadlockMapAssetsPromise;

  mapLoadMessage.hidden = false;
  mapLoadText.textContent = "Loading Deadlock top-down map artwork…";
  mapRetryButton.hidden = true;
  mapPreviewBadge.textContent = "LOADING GAME MAP";

  deadlockMapAssetsPromise = (async () => {
    let clientVersion: number | null = null;
    try {
      const versions = await fetchJson<number[]>(DEADLOCK_ASSET_API + "/client-versions");
      if (!isCurrentMapLoad(loadGeneration, mapLoadGeneration)) return;
      if (Array.isArray(versions)) {
        const valid = versions.filter((version) => Number.isSafeInteger(version) && version > 0)
          .sort((a, b) => a - b);
        clientVersion = valid.length > 0 ? valid[valid.length - 1] : null;
      }
    } catch {
      // The map endpoint defaults to latest; the UI labels this as an unverified version.
    }

    const mapUrl = buildMapEndpointUrl(DEADLOCK_ASSET_API, clientVersion);
    const data = await fetchJson<DeadlockMapResponse>(mapUrl);
    if (!isCurrentMapLoad(loadGeneration, mapLoadGeneration)) return;
    const radius = Number(data.radius);
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new Error("The map service returned an invalid minimap radius.");
    }

    const images = data.images;
    staticMapEntityDataAvailable = data.entities !== null && data.entities !== undefined;
    currentStaticMapMarkers = collectStaticMapMarkers(data.entities, data.neutral_camps);
    currentStaticObjectiveMarkers = collectStaticObjectiveMarkers(data.objective_positions);
    const baseUrl = getTrustedMapImageUrl(images?.mid) ?? getTrustedMapImageUrl(images?.minimap);
    if (!baseUrl) throw new Error("The map service did not provide a trusted top-down map layer.");

    await loadMapImage(playerMapBaseImage, baseUrl);
    await Promise.all([
      loadMapImage(playerMapTunnelsImage, getTrustedMapImageUrl(images?.mid_tunnels)).catch(() => {
        playerMapTunnelsImage.hidden = true;
        playerMapTunnelsImage.removeAttribute("src");
      }),
      loadMapImage(playerMapRatTunnelsImage, getTrustedMapImageUrl(images?.rat_tunnels)).catch(() => {
        playerMapRatTunnelsImage.hidden = true;
        playerMapRatTunnelsImage.removeAttribute("src");
      }),
    ]);
    if (!isCurrentMapLoad(loadGeneration, mapLoadGeneration)) return;
    if (playerMapBaseImage.naturalWidth <= 0 || playerMapBaseImage.naturalHeight <= 0) {
      throw new Error("The loaded map image has no valid dimensions.");
    }

    const centre = worldToMapFraction(0, 0, radius);
    const northWest = worldToMapFraction(-radius, radius, radius);
    const southEast = worldToMapFraction(radius, -radius, radius);
    if (Math.abs(centre.left - 0.5) > 1e-9 || Math.abs(centre.top - 0.5) > 1e-9 ||
        Math.abs(northWest.left) > 1e-9 || Math.abs(northWest.top) > 1e-9 ||
        Math.abs(southEast.left - 1) > 1e-9 || Math.abs(southEast.top - 1) > 1e-9) {
      throw new Error("The world-to-minimap coordinate transform failed its sanity check.");
    }

    deadlockMapRadius = radius;
    deadlockMapAssetVersion = clientVersion;
    deadlockMapAssetsReady = true;
    syncMapArtLayerVisibility();
    playerMapArt.hidden = false;
    playerMapCanvas.hidden = false;
    mapLoadMessage.hidden = true;
    mapPreviewBadge.textContent = "LATEST MAP ASSETS";
    const versionLabel = clientVersion === null ? "latest" : String(clientVersion);
    mapSourceText.textContent = describeLoadedMapAssets(versionLabel);
    renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
  })().catch((error: unknown) => {
    if (isCurrentMapLoad(loadGeneration, mapLoadGeneration)) showMapLoadError(error);
  }).finally(() => {
    if (isCurrentMapLoad(loadGeneration, mapLoadGeneration)) deadlockMapAssetsPromise = null;
  });
  return deadlockMapAssetsPromise;
}

function invalidatePlayerTrailCache(): void {
  playerTrailCacheIndex = -1;
  playerTrailCacheKey = "";
  playerTrailLastPoints.clear();
  if (playerTrailContext && playerTrailCanvas) {
    playerTrailContext.clearRect(0, 0, playerTrailCanvas.width, playerTrailCanvas.height);
  }
}

function updatePlayerTrailCache(
  index: number,
  canvasWidth: number,
  canvasHeight: number,
  pixelRatio: number,
  viewport: { x: number; y: number; width: number; height: number },
): HTMLCanvasElement | null {
  if (!playerTrailCanvas) {
    playerTrailCanvas = document.createElement("canvas");
    playerTrailContext = playerTrailCanvas.getContext("2d");
  }
  const trailContext = playerTrailContext;
  if (!trailContext || !playerTrailCanvas) return null;

  const pixelWidth = Math.round(canvasWidth * pixelRatio);
  const pixelHeight = Math.round(canvasHeight * pixelRatio);
  const cacheKey = [
    pixelWidth, pixelHeight, pixelRatio,
    viewport.x, viewport.y, viewport.width, viewport.height,
  ].join(":");
  if (cacheKey !== playerTrailCacheKey) {
    playerTrailCanvas.width = pixelWidth;
    playerTrailCanvas.height = pixelHeight;
    playerTrailCacheKey = cacheKey;
    playerTrailCacheIndex = -1;
    playerTrailLastPoints.clear();
  }

  if (index < playerTrailCacheIndex) {
    trailContext.clearRect(0, 0, pixelWidth, pixelHeight);
    playerTrailCacheIndex = -1;
    playerTrailLastPoints.clear();
  }

  if (index <= playerTrailCacheIndex) return playerTrailCanvas;

  trailContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  trailContext.save();
  trailContext.beginPath();
  trailContext.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  trailContext.clip();

  for (let snapshotIndex = playerTrailCacheIndex + 1;
    snapshotIndex <= index && snapshotIndex < currentPlayerSnapshots.length;
    snapshotIndex += 1) {
    const sample = currentPlayerSnapshots[snapshotIndex];
    const seenSlots = new Set<number>();

    for (const player of sample.players) {
      seenSlots.add(player.slot);
      if (!hasWorldPosition(player)) {
        playerTrailLastPoints.delete(player.slot);
        continue;
      }

      const point = projectWorldPosition(
        player.x as number,
        player.y as number,
        deadlockMapRadius,
        viewport,
      );
      if (!point) {
        playerTrailLastPoints.delete(player.slot);
        continue;
      }

      const previous = playerTrailLastPoints.get(player.slot);
      if (previous && sample.time_seconds - previous.time <= 3.5) {
        trailContext.beginPath();
        trailContext.strokeStyle = PLAYER_COLOURS[player.slot % PLAYER_COLOURS.length];
        trailContext.globalAlpha = 0.38;
        trailContext.lineWidth = 2.2;
        trailContext.lineCap = "round";
        trailContext.lineJoin = "round";
        trailContext.moveTo(previous.x, previous.y);
        trailContext.lineTo(point.x, point.y);
        trailContext.stroke();
      }
      playerTrailLastPoints.set(player.slot, {
        x: point.x,
        y: point.y,
        time: sample.time_seconds,
      });
    }

    for (const slot of playerTrailLastPoints.keys()) {
      if (!seenSlots.has(slot)) playerTrailLastPoints.delete(slot);
    }
  }

  trailContext.restore();
  trailContext.globalAlpha = 1;
  playerTrailCacheIndex = Math.min(index, currentPlayerSnapshots.length - 1);
  return playerTrailCanvas;
}

function renderPlayerMap(index: number, timeSeconds = currentPlayerSnapshots[index]?.time_seconds ?? 0): void {
  if (!deadlockMapAssetsReady || playerMapCanvas.hidden) return;
  const rect = playerMapCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(rect.width * pixelRatio);
  const pixelHeight = Math.round(rect.height * pixelRatio);
  if (playerMapCanvas.width !== pixelWidth || playerMapCanvas.height !== pixelHeight) {
    playerMapCanvas.width = pixelWidth;
    playerMapCanvas.height = pixelHeight;
  }

  const context = playerMapCanvas.getContext("2d");
  if (!context) return;
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, rect.width, rect.height);
  const viewport = updateMapArtLayout(rect.width, rect.height);
  if (!viewport) return;
  const snapshot = currentPlayerSnapshots[index];
  const displayedPlayers = interpolatePlayerPositions(currentPlayerSnapshots, timeSeconds);

  const project = (x: number, y: number): { x: number; y: number } | null =>
    projectWorldPosition(x, y, deadlockMapRadius, viewport);

  const visiblePlayers = snapshot
    ? displayedPlayers.filter((player) => hasWorldPosition(player) && project(player.x as number, player.y as number) !== null)
    : [];

  context.save();
  context.beginPath();
  context.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  context.clip();

  const trailCanvas = updatePlayerTrailCache(
    index,
    rect.width,
    rect.height,
    pixelRatio,
    viewport,
  );
  if (trailCanvas) context.drawImage(trailCanvas, 0, 0, rect.width, rect.height);

  const visibleMapObjectCount = drawMapObjects(context, project, timeSeconds, viewport);
  const lastSeenPlayers = visiblePlayers.filter((player) => player.is_stale).length;
  mapPositionCount.textContent = visiblePlayers.length + " / 12 players · " +
    visibleMapObjectCount.toLocaleString() + " map markers" +
    ((lastSeenPlayers + lastSeenMapObjectMarkers) > 0
      ? " · " + (lastSeenPlayers + lastSeenMapObjectMarkers) + " last seen"
      : "");

  const currentPlayers = snapshot
    ? displayedPlayers.filter((player) =>
        hasWorldPosition(player) && project(player.x as number, player.y as number) !== null,
      )
    : [];
  const teamShape = (teamNumber: number | null): number =>
    teamNumber === null ? -1 : mapTeamOrder.indexOf(teamNumber);

  for (const player of currentPlayers) {
    const point = project(player.x as number, player.y as number);
    if (!point) continue;
    const colour = PLAYER_COLOURS[player.slot % PLAYER_COLOURS.length];
    const shape = teamShape(player.team_num);
    const elevationScale = scaleForElevation(player.z, replayElevationBaselineZ);
    context.save();
    context.globalAlpha = player.is_stale ? 0.38 : 1;
    context.translate(point.x, point.y);
    context.scale(elevationScale, elevationScale);
    if (player.carrying_urn) {
      context.save();
      context.strokeStyle = "#ffda65";
      context.lineWidth = 2.2;
      context.shadowColor = "#ffda65";
      context.shadowBlur = 10;
      context.beginPath();
      context.arc(0, 0, 12.5, 0, Math.PI * 2);
      context.stroke();
      context.shadowBlur = 0;
      context.fillStyle = "#ffda65";
      context.font = "900 8px Inter, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText("U", 0, -16);
      context.restore();
    }
    context.shadowColor = colour;
    context.shadowBlur = 12;
    context.fillStyle = colour;
    context.strokeStyle = "#071018";
    context.lineWidth = 2.5;
    context.beginPath();
    if (shape === 1) {
      context.moveTo(0, -9); context.lineTo(9, 0); context.lineTo(0, 9); context.lineTo(-9, 0); context.closePath();
    } else if (shape > 1) {
      context.moveTo(0, -10); context.lineTo(9, 8); context.lineTo(-9, 8); context.closePath();
    } else {
      context.arc(0, 0, 7.5, 0, Math.PI * 2);
    }
    context.fill();
    context.shadowBlur = 0;
    context.stroke();
    context.fillStyle = "#F5F8FA";
    context.font = "700 11px Inter, sans-serif";
    context.textAlign = "left";
    context.fillText("P" + (player.slot + 1), 12, -9);
    context.restore();
    context.save();
    context.globalAlpha = player.is_stale ? 0.38 : 1;
    drawMapHealthBar(
      context,
      point.x,
      point.y + 13 * elevationScale,
      player.health,
      player.max_health,
      20 * elevationScale,
    );
    context.restore();
  }

  if (currentPlayers.length === 0) {
    context.fillStyle = "rgba(12, 19, 27, 0.86)";
    context.fillRect(viewport.x + 12, viewport.y + 12, 280, 42);
    context.fillStyle = "#F1F4F7";
    context.font = "600 11px Inter, sans-serif";
    context.textAlign = "left";
    context.fillText("No active player coordinates at this timestamp", viewport.x + 23, viewport.y + 37);
  }
  context.restore();
}


function updateReplayTimeline(currentTime: number): void {
  const total = currentPlayerSnapshots.length;
  const finalTime = total > 0 ? currentPlayerSnapshots[total - 1].time_seconds : 0;
  const progress = finalTime > 0 ? (Math.min(currentTime, finalTime) / finalTime) * 100 : 0;

  if (timelineFill) timelineFill.style.width = progress + "%";
  replayTimelineTime.textContent =
    formatReplayClock(currentTime) + " / " + formatReplayClock(finalTime);
}

function updatePlaybackReadout(currentTime: number): void {
  if (currentPlayerSnapshots.length === 0) return;
  const index = Math.max(0, findSnapshotIndexAtOrBefore(currentPlayerSnapshots, currentTime));
  const current = currentPlayerSnapshots[index];
  const next = currentPlayerSnapshots[index + 1];
  let tick = current.tick + (currentTime - current.time_seconds) / replayTickIntervalSeconds;

  if (next && next.time_seconds > current.time_seconds) {
    const fraction = Math.max(0, Math.min(1,
      (currentTime - current.time_seconds) / (next.time_seconds - current.time_seconds),
    ));
    tick = current.tick + (next.tick - current.tick) * fraction;
  }

  byId<HTMLSpanElement>("player-snapshot-time").textContent =
    "Match time " + formatReplayClock(currentTime);
  byId<HTMLSpanElement>("player-snapshot-tick").textContent =
    "Tick " + Math.round(tick).toLocaleString();
}

function updatePlaybackButton(): void {
  playToggle.textContent = isPlaying ? "Ⅱ Pause" : "▶ Play";
  playToggle.disabled = currentPlayerSnapshots.length < 2;
  playbackSpeedSelect.disabled = currentPlayerSnapshots.length < 2;
}

function stopPlayback(): void {
  isPlaying = false;
  if (playbackFrameHandle !== undefined) {
    window.cancelAnimationFrame(playbackFrameHandle);
    playbackFrameHandle = undefined;
  }
  lastPlaybackFrameMs = undefined;
  updatePlaybackButton();
}

function advancePlaybackFrame(nowMs: number): void {
  if (!isPlaying) return;

  if (lastPlaybackFrameMs === undefined) {
    lastPlaybackFrameMs = nowMs;
  } else {
    const elapsed = Math.min((nowMs - lastPlaybackFrameMs) / 1000, 0.25);
    const finalTime = currentPlayerSnapshots[currentPlayerSnapshots.length - 1]?.time_seconds ?? 0;
    playbackElapsedSeconds = advanceReplayTime(
      playbackElapsedSeconds,
      elapsed,
      playbackSpeed,
      finalTime,
    );
    lastPlaybackFrameMs = nowMs;
  }

  const targetIndex = findSnapshotIndexAtOrBefore(
    currentPlayerSnapshots,
    playbackElapsedSeconds,
  );
  const nextIndex = Math.max(currentSnapshotIndex, targetIndex);

  if (nextIndex !== currentSnapshotIndex) {
    renderPlayerSnapshot(nextIndex, true, false);
  }

  renderPlayerMap(nextIndex, playbackElapsedSeconds);
  updatePlaybackReadout(playbackElapsedSeconds);
  updateReplayTimeline(playbackElapsedSeconds);

  if (nextIndex >= currentPlayerSnapshots.length - 1) {
    stopPlayback();
    return;
  }

  playbackFrameHandle = window.requestAnimationFrame(advancePlaybackFrame);
}

function startPlayback(): void {
  if (currentPlayerSnapshots.length < 2) return;
  if (currentSnapshotIndex >= currentPlayerSnapshots.length - 1) {
    renderPlayerSnapshot(0);
  }

  isPlaying = true;
  playbackElapsedSeconds =
    currentPlayerSnapshots[currentSnapshotIndex]?.time_seconds ?? 0;
  lastPlaybackFrameMs = undefined;
  updatePlaybackButton();
  playbackFrameHandle = window.requestAnimationFrame(advancePlaybackFrame);
}

function renderPlayerSnapshot(index: number, keepPlaybackClock = false, renderMap = true): void {
  playerSnapshotRows.replaceChildren();
  const lastIndex = Math.max(0, currentPlayerSnapshots.length - 1);
  currentSnapshotIndex = Math.max(0, Math.min(index, lastIndex));
  const snapshot = currentPlayerSnapshots[currentSnapshotIndex];
  playerSnapshotSlider.value = String(currentSnapshotIndex);

  if (!keepPlaybackClock) {
    playbackElapsedSeconds = snapshot?.time_seconds ?? 0;
  }

  if (!snapshot) {
    byId<HTMLSpanElement>("player-snapshot-time").textContent = "No player samples";
    byId<HTMLSpanElement>("player-snapshot-tick").textContent = "—";
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 11;
    cell.className = "empty-cell";
    cell.textContent = "No player controller / pawn samples were found in this replay.";
    row.append(cell);
    playerSnapshotRows.append(row);
    if (renderMap) renderPlayerMap(0, 0);
    updateReplayTimeline(0);
    updatePlaybackButton();
    return;
  }

  byId<HTMLSpanElement>("player-snapshot-time").textContent =
    "Match time " + formatReplayClock(snapshot.time_seconds);
  byId<HTMLSpanElement>("player-snapshot-tick").textContent =
    "Tick " + snapshot.tick.toLocaleString();

  for (const player of snapshot.players) {
    const row = document.createElement("tr");
    const values = [
      "Player " + (player.slot + 1) + (player.is_stale ? " (last seen)" : ""),
      formatSampleValue(player.team_num),
      formatSampleValue(player.hero_id),
      formatSampleValue(player.x, 1),
      formatSampleValue(player.y, 1),
      formatSampleValue(player.z, 1),
      formatSampleValue(player.health),
      formatSampleValue(player.max_health),
      formatSampleValue(player.life_state),
      formatSampleValue(player.current_souls),
      formatSampleValue(player.spent_souls),
    ];

    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    playerSnapshotRows.append(row);
  }

  if (renderMap) renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
  updateReplayTimeline(snapshot.time_seconds);
  updatePlaybackButton();
}

function renderReport(report: ReplayPreflightReport): void {
  isBusy = false;
  analysisState.hidden = true;
  dropState.hidden = true;
  results.hidden = false;
  clearButton.disabled = false;
  matchContext.textContent = "REPLAY SCAN COMPLETE";
  setStatus(
    "Scanned in " + (report.parse_duration_ms / 1000).toFixed(1) + "s. " +
      report.player_snapshot_count.toLocaleString() + " player snapshots and " +
      report.field_sample_count.toLocaleString() + " field samples collected.",
  );

  byId<HTMLHeadingElement>("result-file").textContent = report.file_name;
  byId<HTMLSpanElement>("metric-map").textContent = report.map_name || "Unknown";
  byId<HTMLSpanElement>("metric-build").textContent = report.build_number || "Unknown";
  byId<HTMLSpanElement>("metric-duration").textContent = report.duration_seconds
    ? `${report.duration_seconds}s`
    : "Unknown";
  byId<HTMLSpanElement>("metric-snapshots").textContent =
    report.snapshots_scanned.toLocaleString();

  byId<HTMLSpanElement>("entity-class-count").textContent =
    report.entity_classes.length.toLocaleString();
  byId<HTMLSpanElement>("game-event-count").textContent =
    report.game_event_count.toLocaleString();

  byId<HTMLSpanElement>("entity-field-count").textContent =
    report.entity_fields.length.toLocaleString();
  byId<HTMLSpanElement>("event-field-count").textContent =
    report.event_fields.length.toLocaleString();

  addTableRows(
    byId<HTMLTableSectionElement>("entity-class-rows"),
    report.entity_classes.map((item) => ({
      name: item.name,
      count: item.peak_instances,
    })),
    "No active entity classes were observed.",
  );

  addTableRows(
    byId<HTMLTableSectionElement>("game-event-rows"),
    report.event_kinds,
    "No game events were reported by the parser.",
  );

  addEntityFieldRows(
    byId<HTMLTableSectionElement>("entity-field-rows"),
    report.entity_fields,
  );

  addEventFieldRows(
    byId<HTMLTableSectionElement>("event-field-rows"),
    report.event_fields,
  );

  currentDestroyedMapProps = Array.isArray(report.destroyed_map_props)
    ? report.destroyed_map_props.filter((event) =>
        Number.isFinite(event.time_seconds) && Number.isFinite(event.x) && Number.isFinite(event.y),
      )
    : [];
  currentDeathEvents = filterPlausibleDeathEvents(report.player_deaths ?? [], currentPlayerSnapshots)
    .sort((a, b) => a.time_seconds - b.time_seconds);
  currentProjectileEvents = (report.projectile_events ?? [])
    .filter((event) => Number.isFinite(event.time_seconds) &&
      [event.start_x, event.start_y, event.start_z, event.end_x, event.end_y, event.end_z]
        .every(Number.isFinite) &&
      (event.kind === "fire" || event.kind === "impact"))
    .sort((a, b) => a.time_seconds - b.time_seconds);
  currentAbilityEvents = (report.ability_events ?? [])
    .filter((event) => Number.isFinite(event.time_seconds) &&
      (event.event_kind === "used" || event.event_kind === "notify"))
    .sort((a, b) => a.time_seconds - b.time_seconds);
  campTimerDataAvailable = report.camp_timer_data_available === true;
  replayElevationBaselineZ = estimateElevationBaseline(currentPlayerSnapshots);
  currentReplayBuildNumber = report.build_number || "";
  urnTrackingAvailable = report.urn_tracking_available === true;
  invalidatePlayerTrailCache();
  replayTickIntervalSeconds = Number.isFinite(report.tick_interval_seconds) && report.tick_interval_seconds > 0
    ? report.tick_interval_seconds
    : 1 / 64;
  currentSnapshotIndex = 0;
  mapLoadGeneration += 1;
  deadlockMapAssetsPromise = null;
  currentReplayMapName = report.map_name || "";
  playerMapArt.hidden = true;
  playerMapCanvas.hidden = true;
  playerMapOverlay.hidden = false;
  mapLoadMessage.hidden = false;
  mapLoadText.textContent = "Loading the current Deadlock top-down map…";
  mapRetryButton.hidden = true;
  mapPreviewBadge.textContent = "LOADING GAME MAP";
  mapSourceText.textContent = "Fetching game map artwork and its minimap coordinate radius.";
  mapTeamOrder = [...new Set(
    currentPlayerSnapshots.flatMap((snapshot) =>
      snapshot.players
        .map((player) => player.team_num)
        .filter((team): team is number => team !== null),
    ),
  )].sort((a, b) => a - b);
  byId<HTMLSpanElement>("map-replay-id").textContent =
    "MAP " + (report.map_name || "UNKNOWN") + " · REPLAY BUILD " + (report.build_number || "UNKNOWN");
  renderPlayerMapLegend();

  playerSnapshotSlider.min = "0";
  playerSnapshotSlider.max = String(Math.max(0, currentPlayerSnapshots.length - 1));
  playerSnapshotSlider.value = "0";
  playerSnapshotSlider.disabled = currentPlayerSnapshots.length === 0;
  byId<HTMLSpanElement>("player-snapshot-count").textContent =
    currentPlayerSnapshots.length.toLocaleString();
  playToggle.disabled = currentPlayerSnapshots.length < 2;
  playbackSpeedSelect.disabled = currentPlayerSnapshots.length < 2;
  renderPlayerSnapshot(0);
  void loadDeadlockMapAssets();

  const metadataState = document.querySelector<HTMLElement>("#check-metadata .state");
  if (metadataState) {
    metadataState.textContent = "PARSED";
    metadataState.className = "state state-parsed";
  }

  byId<HTMLParagraphElement>("report-note").textContent =
    report.notes + " Entity fields are sampled every " + report.field_sample_interval +
      " parser ticks. Player positions are sampled at approximately 30 Hz; moving map entities and match-state objects at approximately 10 Hz. " +
      "Marker-size elevation is relative only; tunnel visibility is manually toggleable because ground-height and floor thresholds are not validated. " +
      "This is a diagnostic inspector, not the final Stage 1 data record.";
  byId<HTMLSpanElement>("result-status").textContent = "SCAN COMPLETE";
}

async function inspectReplay(path: string): Promise<void> {
  if (isBusy) {
    showToast("A replay is already being inspected.");
    return;
  }

  const fileName = path.split(/[\\\\/]/).pop() || "replay";
  const extension = fileName.toLowerCase();
  if (!extension.endsWith(".dem") && !extension.endsWith(".bz2") && !extension.endsWith(".zst")) {
    showError("Unsupported file extension. Drop a .dem or compressed replay file.");
    return;
  }

  showBusy(fileName);

  const inspectionId = ++nextInspectionId;
  activeInspectionId = inspectionId;
  playerSampleBatches.clear();
  mapObjectSampleBatches.clear();
  currentPlayerSnapshots = [];
  currentMapObjectSnapshots = [];
  currentDestroyedMapProps = [];
  currentDeathEvents = [];
  currentProjectileEvents = [];
  currentAbilityEvents = [];
  campTimerDataAvailable = false;
  replayElevationBaselineZ = null;
  currentReplayBuildNumber = "";

  try {
    await replaySamplesListenersReady;
    if (replaySamplesListenerError) {
      throw new Error(replaySamplesListenerError);
    }
    const report = await invoke<ReplayPreflightReport>("inspect_replay", { path, inspectionId });
    if (report.inspection_id !== inspectionId) {
      throw new Error("The replay inspector returned a mismatched inspection identifier.");
    }
    await waitForReplaySampleBatches(
      inspectionId,
      report.player_batch_count,
      report.map_object_batch_count,
      report.player_snapshot_count,
      report.map_object_snapshot_count,
    );
    renderReport(report);
  } catch (error) {
    // Drop any partial event batches so a failed scan cannot retain a large timeline.
    activeInspectionId = ++nextInspectionId;
    playerSampleBatches.clear();
    mapObjectSampleBatches.clear();
    replaySampleChunkWaiter?.();
    currentPlayerSnapshots = [];
    currentMapObjectSnapshots = [];
    currentDestroyedMapProps = [];
    currentDeathEvents = [];
    currentProjectileEvents = [];
    currentAbilityEvents = [];
    campTimerDataAvailable = false;
    replayElevationBaselineZ = null;
    currentReplayBuildNumber = "";
    const message = typeof error === "string" ? error : String(error);
    showError(message || "Replay inspection failed.");
  }
}

function clearReplay(): void {
  if (isBusy) return;

  stopPlayback();
  currentPlayerSnapshots = [];
  currentMapObjectSnapshots = [];
  currentDestroyedMapProps = [];
  currentDeathEvents = [];
  currentProjectileEvents = [];
  currentAbilityEvents = [];
  campTimerDataAvailable = false;
  replayElevationBaselineZ = null;
  currentReplayBuildNumber = "";
  playerSampleBatches.clear();
  mapObjectSampleBatches.clear();
  replaySampleChunkWaiter?.();
  currentSnapshotIndex = 0;
  invalidatePlayerTrailCache();
  mapLoadGeneration += 1;
  deadlockMapAssetsPromise = null;
  currentReplayMapName = "";
  mapTeamOrder = [];
  deadlockMapAssetsReady = false;
  deadlockMapAssetVersion = null;
  playerMapArt.hidden = true;
  playerMapCanvas.hidden = true;
  playerMapOverlay.hidden = true;
  mapLoadMessage.hidden = true;
  playerMapLegend.replaceChildren();
  mapPositionCount.textContent = "No player coordinates";
  playerSnapshotSlider.value = "0";
  playerSnapshotSlider.min = "0";
  playerSnapshotSlider.max = "0";
  playerSnapshotSlider.disabled = true;
  renderPlayerSnapshot(0);
  results.hidden = true;
  analysisState.hidden = true;
  dropState.hidden = false;
  clearButton.disabled = true;
  matchContext.textContent = "NO REPLAY LOADED";
  setStatus("Waiting for a replay file.");
  if (timelineFill) timelineFill.style.width = "0%";
  replayTimelineTime.textContent = "00:00.0 / 00:00.0";
  byId<HTMLTableSectionElement>("entity-class-rows").replaceChildren();
  byId<HTMLTableSectionElement>("game-event-rows").replaceChildren();
  byId<HTMLTableSectionElement>("entity-field-rows").replaceChildren();
  byId<HTMLTableSectionElement>("event-field-rows").replaceChildren();

  const metadataState = document.querySelector<HTMLElement>("#check-metadata .state");
  if (metadataState) {
    metadataState.textContent = "WAITING";
    metadataState.className = "state state-waiting";
  }
}

document.querySelectorAll<HTMLInputElement>("[data-map-layer]").forEach((input) => {
  const key = input.dataset.mapLayer as keyof typeof mapLayerVisibility | undefined;
  if (!key || !(key in mapLayerVisibility)) return;
  input.checked = mapLayerVisibility[key];
  input.addEventListener("change", () => {
    mapLayerVisibility[key] = input.checked;
    renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
  });
});

document.querySelectorAll<HTMLInputElement>("[data-map-art-layer]").forEach((input) => {
  const key = input.dataset.mapArtLayer as keyof typeof mapArtLayerVisibility | undefined;
  if (!key || !(key in mapArtLayerVisibility)) return;
  input.checked = mapArtLayerVisibility[key];
  input.addEventListener("change", () => {
    mapArtLayerVisibility[key] = input.checked;
    syncMapArtLayerVisibility();
  });
});

playerSnapshotSlider.addEventListener("input", () => {
  stopPlayback();
  renderPlayerSnapshot(Number(playerSnapshotSlider.value));
});

playToggle.addEventListener("click", () => {
  if (isPlaying) {
    stopPlayback();
  } else {
    startPlayback();
  }
});

playbackSpeedSelect.addEventListener("change", () => {
  playbackSpeed = Number(playbackSpeedSelect.value) || 1;
});

mapFullscreenButton.addEventListener("click", () => {
  const fullscreenOperation = document.fullscreenElement
    ? document.exitFullscreen()
    : dropTarget.requestFullscreen();
  void fullscreenOperation.catch(() => {
    showToast("Full-screen map view is unavailable in this window.");
  });
});

document.addEventListener("fullscreenchange", () => {
  const fullscreen = document.fullscreenElement === dropTarget;
  mapFullscreenButton.textContent = fullscreen ? "⛶ Exit full screen" : "⛶ Full screen";
  mapFullscreenButton.setAttribute("aria-label", fullscreen ? "Exit full-screen map view" : "Show map full screen");
  mapFullscreenButton.setAttribute("aria-pressed", String(fullscreen));
  window.requestAnimationFrame(() => renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds));
});

mapRetryButton.addEventListener("click", () => {
  void loadDeadlockMapAssets();
});

window.addEventListener("resize", () => {
  if (!playerMapCanvas.hidden) renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
});

byId<HTMLButtonElement>("how-to-load").addEventListener("click", () => {
  helpDialog.showModal();
});

byId<HTMLButtonElement>("close-help").addEventListener("click", () => {
  helpDialog.close();
});

byId<HTMLButtonElement>("clear-replay").addEventListener("click", clearReplay);

if ("__TAURI_INTERNALS__" in window) {
  void getCurrentWebview()
    .onDragDropEvent((event) => {
      switch (event.payload.type) {
        case "enter":
        case "over":
          dropTarget.classList.add("drag-active");
          break;
        case "leave":
          dropTarget.classList.remove("drag-active");
          break;
        case "drop": {
          dropTarget.classList.remove("drag-active");
          const [path] = event.payload.paths;
          if (!path) {
            showToast("No file was dropped.");
            return;
          }
          void inspectReplay(path);
          break;
        }
      }
    })
    .catch(() => {
      setStatus("File drag-and-drop could not be initialised.");
    });

  replaySamplesListenersReady = Promise.all([
    listen<PlayerSnapshotBatch>("replay-player-samples", (event) => {
      const batch = event.payload;
      if (!isBusy || batch.inspection_id !== activeInspectionId ||
          !Number.isSafeInteger(batch.chunk_index) || batch.chunk_index < 0 ||
          !Array.isArray(batch.snapshots)) {
        return;
      }
      if (!playerSampleBatches.has(batch.chunk_index)) {
        playerSampleBatches.set(batch.chunk_index, batch.snapshots);
        replaySampleChunkWaiter?.();
      }
    }),
    listen<MapObjectSnapshotBatch>("replay-map-object-samples", (event) => {
      const batch = event.payload;
      if (!isBusy || batch.inspection_id !== activeInspectionId ||
          !Number.isSafeInteger(batch.chunk_index) || batch.chunk_index < 0 ||
          !Array.isArray(batch.snapshots)) {
        return;
      }
      if (!mapObjectSampleBatches.has(batch.chunk_index)) {
        mapObjectSampleBatches.set(batch.chunk_index, batch.snapshots);
        replaySampleChunkWaiter?.();
      }
    }),
  ]).then(() => undefined).catch((error: unknown) => {
    replaySamplesListenerError = "Could not initialise replay sample streaming: " +
      (error instanceof Error ? error.message : String(error));
  });

  void listen<ReplayProgress>("replay-progress", (event) => {
    if (isBusy) {
      analysisProgress.textContent =
        "Scanned " + event.payload.snapshots_scanned.toLocaleString() +
          " snapshots; collected " + event.payload.field_sample_count.toLocaleString() +
          " field samples and " + event.payload.player_snapshot_count.toLocaleString() +
          " player moments…";
    }
  });
} else {
  setStatus("Run the desktop app to inspect local replay files.");
}
