import "./style.css";

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import infoIcon from "../assets/icons/tabler/info-circle.svg?url";
import routeIcon from "../assets/icons/tabler/route.svg?url";
import { fitImageContain, getMapRenderPixelRatio, projectWorldPosition, worldToMapFraction } from "./map-geometry.js";
import { buildMapEndpointUrl, getTrustedMapImageUrl, isCurrentMapLoad } from "./map-assets.js";
import { abilityEventsVisibleAtTime, advanceReplayTime, annotateMapObjectFacing, clearReplayInterpolationCache, estimateElevationBaseline, filterPlausibleDeathEvents, findSnapshotIndexAtOrBefore, getCampTimersAtTime, indexStaticMapMarkerRemovals, interpolateMapObjects, interpolatePlayerPositions, projectilesVisibleAtTime, scaleForElevation } from "./replay-playback.js";
import { createPerspectiveProjector, interpolatePlayerPerspective, type PerspectiveProjector } from "./player-perspective.js";
import { PlayerPerspective3D, type Perspective3DMarker, type Perspective3DPlayer } from "./player-perspective-3d.js";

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
  yaw_radians?: number | null;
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

interface ItemPurchaseEvent {
  tick: number;
  time_seconds: number;
  player_slot: number;
  ability_id: number;
  item_name: string;
  change: string;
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
  item_purchase_events: ItemPurchaseEvent[];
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
const appUpdateButton = byId<HTMLButtonElement>("app-update");
let installedVersion: string | null = null;
const statusLine = byId<HTMLSpanElement>("status-line");
const matchContext = byId<HTMLSpanElement>("match-context");
const dropTarget = byId<HTMLElement>("drop-target");
const playerFollowPanel = byId<HTMLElement>("player-follow-panel");
const playerFollowHeader = byId<HTMLElement>("player-follow-header");
const playerFollowName = byId<HTMLSpanElement>("player-follow-name");
const playerFollowCanvas = byId<HTMLCanvasElement>("player-follow-canvas");
const playerFollow3dCanvas = byId<HTMLCanvasElement>("player-follow-3d-canvas");
const playerFollowSceneMessage = byId<HTMLDivElement>("player-follow-scene-message");
const playerFollowStatus = byId<HTMLSpanElement>("player-follow-status");
const playerFollowExpandButton = byId<HTMLButtonElement>("player-follow-expand");
const playerFollowCameraButton = byId<HTMLButtonElement>("player-follow-camera");
let playerFollowCameraMode: "shoulder" | "eye" = "shoulder";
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
const itemPurchaseRows = byId<HTMLTableSectionElement>("item-purchase-rows");
const itemPurchaseCount = byId<HTMLSpanElement>("item-purchase-count");
const itemPurchasePlayerFilter = byId<HTMLSelectElement>("item-purchase-player-filter");
const playerMapArt = byId<HTMLDivElement>("player-map-art");
const playerMapBaseImage = byId<HTMLImageElement>("player-map-base");
const playerMapTunnelsImage = byId<HTMLImageElement>("player-map-tunnels");
const playerMapRatTunnelsImage = byId<HTMLImageElement>("player-map-rat-tunnels");
const playerMapCanvas = byId<HTMLCanvasElement>("player-map-canvas");
const playerMapOverlay = byId<HTMLDivElement>("player-map-overlay");
const mapPlaybackControls = byId<HTMLDivElement>("map-playback-controls");
const mapFullscreenButton = byId<HTMLButtonElement>("map-fullscreen");
const mapLoadMessage = byId<HTMLDivElement>("map-load-message");
const mapLoadText = byId<HTMLParagraphElement>("map-load-text");
const mapRetryButton = byId<HTMLButtonElement>("map-retry");
const mapPreviewBadge = byId<HTMLSpanElement>("map-preview-badge");
const mapSourceText = byId<HTMLParagraphElement>("map-source-text");
const playerMapLegend = byId<HTMLDivElement>("player-map-legend");
const playToggle = byId<HTMLButtonElement>("player-play-toggle");
const playbackSpeedSelect = byId<HTMLSelectElement>("player-playback-speed");
const playerTrailLifetimeSlider = byId<HTMLInputElement>("player-trail-lifetime");
const playerTrailLifetimeReadout = byId<HTMLOutputElement>("player-trail-lifetime-readout");
const mapPositionCount = byId<HTMLSpanElement>("map-position-count");
const timelineFill = document.querySelector<HTMLSpanElement>(".timeline-track-fill");
const replayTimelineTime = byId<HTMLSpanElement>("replay-timeline-time");

byId<HTMLImageElement>("info-icon").src = infoIcon;
byId<HTMLImageElement>("route-icon").src = routeIcon;

let playerPerspective3d: PlayerPerspective3D | null = null;
try {
  playerPerspective3d = new PlayerPerspective3D(
    playerFollow3dCanvas,
    () => renderPlayerPerspective(playbackElapsedSeconds),
  );
} catch {
  playerFollow3dCanvas.hidden = true;
}

function loadInstalledVersion(): void {
  if (!("__TAURI_INTERNALS__" in window)) {
    appVersionLabel.textContent = "DEV";
    appVersionLabel.title = "Browser preview; the desktop version is available in the installed app.";
    return;
  }

  void getVersion()
    .then((version) => {
      installedVersion = version;
      appVersionLabel.textContent = "v" + version;
      appVersionLabel.title = "Installed Afterlock version " + version;
    })
    .catch(() => {
      appVersionLabel.textContent = "VERSION UNKNOWN";
      appVersionLabel.title = "The installed app version could not be read.";
    });
}

loadInstalledVersion();

async function checkForAfterlockUpdate(): Promise<void> {
  appUpdateButton.disabled = true;
  appUpdateButton.textContent = "Checking…";
  const releasePage = "https://github.com/DainisssYT/Afterlock/releases/latest";
  try {
    const response = await fetch("https://api.github.com/repos/DainisssYT/Afterlock/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error("GitHub release lookup failed.");
    const release = await response.json() as {
      tag_name?: unknown;
      assets?: Array<{ name?: unknown; browser_download_url?: unknown }>;
    };
    const latestVersion = typeof release.tag_name === "string" ? release.tag_name.replace(/^v/i, "") : "";
    if (installedVersion && latestVersion && latestVersion === installedVersion.replace(/^v/i, "")) {
      showToast("Afterlock is up to date.");
      return;
    }
    const installer = release.assets?.find((asset) =>
      typeof asset.name === "string" && asset.name.toLowerCase().endsWith(".exe") &&
      typeof asset.browser_download_url === "string",
    );
    const downloadUrl = typeof installer?.browser_download_url === "string"
      ? installer.browser_download_url
      : releasePage;
    if ("__TAURI_INTERNALS__" in window) {
      await invoke("open_external_url", { url: downloadUrl });
    } else {
      window.open(downloadUrl, "_blank", "noopener,noreferrer");
    }
    showToast(latestVersion ? "Opening Afterlock " + latestVersion + " installer." : "Opening the latest Afterlock release.");
  } catch {
    try {
      if ("__TAURI_INTERNALS__" in window) {
        await invoke("open_external_url", { url: releasePage });
      } else {
        window.open(releasePage, "_blank", "noopener,noreferrer");
      }
      showToast("Opening the latest Afterlock release.");
    } catch {
      showToast("Could not open the latest Afterlock release.");
    }
  } finally {
    appUpdateButton.disabled = false;
    appUpdateButton.textContent = "Check updates";
  }
}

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
let currentItemPurchaseEvents: ItemPurchaseEvent[] = [];
let itemPurchasePlayerSlotFilter: number | null = null;
let selectedPlayerSlot: number | null = null;
let currentMapPlayerHitTargets: PlayerMapHitTarget[] = [];
let playerFollowPanelDragPointer: number | null = null;
let playerFollowPanelDragOffset = { x: 0, y: 0 };
let playerFollowRestorePosition: { left: number; top: number } | null = null;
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
  shops: true,
};
let mapArtLayerVisibility = {
  tunnels: false,
  ratTunnels: false,
};
let currentSnapshotIndex = 0;
let mapTeamOrder: number[] = [];
let currentReplayMapName = "";
let currentReplayBuildNumber = "";
let currentReplayPath = "";
let deadlockMapRadius = 0;
let deadlockMapAssetVersion: number | null = null;
let deadlockMapAssetsReady = false;
let deadlockMapAssetsPromise: Promise<void> | null = null;
let mapLoadGeneration = 0;

const DEADLOCK_ASSET_API = "https://api.deadlock-api.com/v1/assets";
let isPlaying = false;
let playbackFrameHandle: number | undefined;
let lastPlaybackFrameMs: number | undefined;
let lastInspectorRefreshMs: number | undefined;
let lastMapRenderMs: number | undefined;
let lastRenderedSnapshotIndex = -1;
let playbackElapsedSeconds = 0;
let playbackSpeed = 1;
let replayTickIntervalSeconds = 1 / 64;
let playerTrailCanvas: HTMLCanvasElement | null = null;
let playerTrailContext: CanvasRenderingContext2D | null = null;
let playerTrailCacheIndex = -1;
let playerTrailCacheKey = "";
let playerTrailCacheStartIndex = -1;
let playerTrailFrame: number | undefined;
let playerTrailLastPoints = new Map<number, { x: number; y: number; time: number }>();
const PLAYER_TRAIL_PREFERENCE_KEY = "afterlock.playerTrailPercent";
let playerTrailPercent = (() => {
  try {
    const saved = window.localStorage.getItem(PLAYER_TRAIL_PREFERENCE_KEY);
    if (saved === null) return 100;
    const stored = Number(saved);
    return Number.isFinite(stored) ? Math.max(0, Math.min(100, Math.round(stored))) : 100;
  } catch {
    return 100;
  }
})();
let playerPositionsCache: { snapshots: PlayerSnapshot[]; time: number; players: PlayerSample[] } | null = null;
let mapObjectsCache: { snapshots: MapObjectSnapshot[]; time: number; objects: MapObjectSample[] } | null = null;
let staticMarkerVisibilityCache: {
  markers: StaticMapMarker[];
  events: DestroyedMapProp[];
  removals: Array<{ index: number; time_seconds: number }>;
  removalCount: number;
  visible: StaticMapMarker[];
} | null = null;
let lastMapArtLayout: { x: number; y: number; width: number; height: number } | null = null;
let staticMapLayer: {
  canvas: HTMLCanvasElement;
  key: string;
  markers: StaticMapMarker[];
  objectives: typeof currentStaticObjectiveMarkers;
  count: number;
  sinners: StaticMapMarker[];
} | null = null;
let perspectiveTexture: { source: string; width: number; height: number; canvas: HTMLCanvasElement } | null = null;
const numberFormats = new Map<number, Intl.NumberFormat>();
const canvasSizes = new WeakMap<HTMLCanvasElement, { width: number; height: number }>();
let toastTimeout: number | undefined;

function getCanvasSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  const cached = canvasSizes.get(canvas);
  if (cached) return cached;
  const { width, height } = canvas.getBoundingClientRect();
  const size = { width, height };
  if (width > 0 && height > 0) canvasSizes.set(canvas, size);
  return size;
}

function renderPixelRatio(width: number, height: number, maximum = 2): number {
  return getMapRenderPixelRatio(width, height, window.devicePixelRatio || 1, maximum);
}

function setStatus(message: string): void {
  statusLine.textContent = message;
}

function setTextIfChanged(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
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
  closePlayerFollowPanel(false);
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
  mapPlaybackControls.hidden = true;
  playerMapOverlay.classList.remove("has-playback-controls");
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
  closePlayerFollowPanel(false);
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
  annotateMapObjectFacing(currentMapObjectSnapshots);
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
  let formatter = numberFormats.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: digits });
    numberFormats.set(digits, formatter);
  }
  return formatter.format(value);
}

function hasWorldPosition(player: { x: number | null; y: number | null }): boolean {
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

function updatePlayerTrailLifetimeReadout(): void {
  if (playerTrailPercent <= 0) {
    playerTrailLifetimeReadout.value = "0s";
    playerTrailLifetimeReadout.textContent = "0s";
    return;
  }
  if (playerTrailPercent >= 100) {
    playerTrailLifetimeReadout.value = "Whole match";
    playerTrailLifetimeReadout.textContent = "Whole match";
    return;
  }
  const duration = currentPlayerSnapshots[currentPlayerSnapshots.length - 1]?.time_seconds ?? 0;
  const label = formatReplayClock(duration * playerTrailPercent / 100);
  playerTrailLifetimeReadout.value = label;
  playerTrailLifetimeReadout.textContent = label;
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
    const entry = document.createElement("button");
    entry.type = "button";
    entry.className = "player-map-legend-entry";
    entry.dataset.playerSlot = String(slot);
    entry.setAttribute("aria-label", "Follow player " + (slot + 1));
    entry.setAttribute("aria-pressed", String(selectedPlayerSlot === slot));
    entry.title = "Follow player " + (slot + 1);
    entry.addEventListener("click", () => openPlayerFollowPanel(slot));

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
  if (kind === "shop") return mapLayerVisibility.shops;
  return mapLayerVisibility.interactables;
}

function getMapTeamColour(team: number | null): string {
  if (team === 2 || team === 0) return "#55C0D5";
  if (team === 3 || team === 1) return "#E87569";
  return "#E2B75F";
}

function getMapObjectsAtTime(timeSeconds: number): MapObjectSample[] {
  if (mapObjectsCache?.snapshots === currentMapObjectSnapshots && mapObjectsCache.time === timeSeconds) {
    return mapObjectsCache.objects;
  }
  const objects = interpolateMapObjects(currentMapObjectSnapshots, timeSeconds);
  mapObjectsCache = { snapshots: currentMapObjectSnapshots, time: timeSeconds, objects };
  return objects;
}

function getPlayersAtTime(timeSeconds: number): PlayerSample[] {
  if (playerPositionsCache?.snapshots === currentPlayerSnapshots && playerPositionsCache.time === timeSeconds) {
    return playerPositionsCache.players;
  }
  const players = interpolatePlayerPositions(currentPlayerSnapshots, timeSeconds);
  playerPositionsCache = { snapshots: currentPlayerSnapshots, time: timeSeconds, players };
  return players;
}

function getVisibleStaticMapMarkers(timeSeconds: number): StaticMapMarker[] {
  if (!staticMarkerVisibilityCache ||
      staticMarkerVisibilityCache.markers !== currentStaticMapMarkers ||
      staticMarkerVisibilityCache.events !== currentDestroyedMapProps) {
    staticMarkerVisibilityCache = {
      markers: currentStaticMapMarkers,
      events: currentDestroyedMapProps,
      removals: indexStaticMapMarkerRemovals(currentStaticMapMarkers, currentDestroyedMapProps),
      removalCount: -1,
      visible: [],
    };
  }
  const cache = staticMarkerVisibilityCache;
  const count = findSnapshotIndexAtOrBefore(cache.removals, timeSeconds) + 1;
  if (count !== cache.removalCount) {
    const removed = new Set(cache.removals.slice(0, count).map(removal => removal.index));
    cache.visible = count ? cache.markers.filter((_marker, index) => !removed.has(index)) : cache.markers;
    cache.removalCount = count;
  }
  return cache.visible;
}

function getDisplayedMapObjectKind(object: MapObjectSample): string {
  if (object.kind !== "crate" && object.kind !== "breakable") return object.kind;
  let nearest: StaticMapMarker | null = null;
  let nearestDistanceSquared = 256 * 256;
  for (const marker of currentStaticMapMarkers) {
    if (marker.kind !== "wooden_crate" && marker.kind !== "metal_crate") continue;
    const dx = marker.x - object.x;
    const dy = marker.y - object.y;
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared < nearestDistanceSquared) {
      nearest = marker;
      nearestDistanceSquared = distanceSquared;
    }
  }
  return nearest?.kind ?? object.kind;
}

const mapSymbolSprites = new Map<string, HTMLCanvasElement>();

function drawMapSymbol(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  kind: string,
  colour: string,
  scale = 1,
  labelOverride?: string,
): void {
  const key = kind + "|" + colour + "|" + (labelOverride ?? "");
  let sprite = mapSymbolSprites.get(key);
  if (!sprite) {
    sprite = document.createElement("canvas");
    sprite.width = 64;
    sprite.height = 64;
    const spriteContext = sprite.getContext("2d");
    if (!spriteContext) return;
    spriteContext.setTransform(2, 0, 0, 2, 0, 0);
    paintMapSymbol(spriteContext, 16, 16, kind, colour, 1, labelOverride);
    mapSymbolSprites.set(key, sprite);
  }
  const size = 32 * scale;
  context.drawImage(sprite, x - size / 2, y - size / 2, size, size);
}

function paintMapSymbol(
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
  } else if (kind === "shop") {
    context.beginPath();
    context.arc(0, 0, 9, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.fillStyle = "#10202a";
    context.font = "900 9px Inter, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("$", 0, 0.5);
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
  if (!mapLayerVisibility.camps && !mapLayerVisibility.objectives) return 0;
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

function getStaticMapLayer(
  markers: StaticMapMarker[],
  project: (x: number, y: number) => { x: number; y: number } | null,
  viewport: { x: number; y: number; width: number; height: number },
  canvasWidth: number,
  canvasHeight: number,
  pixelRatio: number,
): NonNullable<typeof staticMapLayer> | null {
  const key = [
    canvasWidth, canvasHeight, pixelRatio,
    viewport.x, viewport.y, viewport.width, viewport.height,
    deadlockMapRadius, replayElevationBaselineZ, ...Object.values(mapLayerVisibility),
  ].join(":");
  if (staticMapLayer?.key === key && staticMapLayer.markers === markers &&
      staticMapLayer.objectives === currentStaticObjectiveMarkers) return staticMapLayer;

  const canvas = staticMapLayer?.canvas ?? document.createElement("canvas");
  const pixelWidth = Math.round(canvasWidth * pixelRatio);
  const pixelHeight = Math.round(canvasHeight * pixelRatio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, pixelWidth, pixelHeight);
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.save();
  context.beginPath();
  context.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  context.clip();
  let count = 0;
  const sinners: StaticMapMarker[] = [];
  for (const marker of markers) {
    if (!isMapLayerEnabled(marker.kind)) continue;
    // Breakable objects only appear after their replay entity is observed.
    if (["wooden_crate", "metal_crate", "crate", "golden_statue", "breakable"].includes(marker.kind)) continue;
    // These can be replaced by a live replay entity, so draw them separately.
    if (marker.kind === "sinners_sacrifice") {
      sinners.push(marker);
      continue;
    }
    const point = project(marker.x, marker.y);
    if (!point) continue;
    const colour = marker.kind === "wooden_crate" || marker.kind === "crate" ? "#ad835b"
      : marker.kind === "metal_crate" ? "#aebac4"
      : marker.kind === "golden_statue" ? "#f0c64c"
      : marker.kind.startsWith("urn_") ? "#f3c65a"
      : getMapTeamColour(marker.team);
    drawMapSymbol(context, point.x, point.y, marker.kind, colour,
      scaleForElevation(marker.z, replayElevationBaselineZ), marker.label);
    count += 1;
  }
  if (mapLayerVisibility.objectives) {
    for (const marker of currentStaticObjectiveMarkers) {
      context.save();
      context.globalAlpha = 0.52;
      drawMapSymbol(context,
        viewport.x + marker.x * viewport.width, viewport.y + marker.y * viewport.height,
        marker.kind, getMapTeamColour(marker.team));
      context.restore();
      count += 1;
    }
  }
  context.restore();
  staticMapLayer = { canvas, key, markers, objectives: currentStaticObjectiveMarkers, count, sinners };
  return staticMapLayer;
}

function drawMapObjects(
  context: CanvasRenderingContext2D,
  project: (x: number, y: number) => { x: number; y: number } | null,
  timeSeconds: number,
  viewport: { x: number; y: number; width: number; height: number },
  canvasWidth: number,
  canvasHeight: number,
  pixelRatio: number,
): number {
  let drawn = 0;
  lastSeenMapObjectMarkers = 0;
  const dynamic = getMapObjectsAtTime(timeSeconds);
  const layer = getStaticMapLayer(getVisibleStaticMapMarkers(timeSeconds), project, viewport,
    canvasWidth, canvasHeight, pixelRatio);
  if (layer) {
    context.drawImage(layer.canvas, 0, 0, canvasWidth, canvasHeight);
    drawn += layer.count;
  }
  for (const marker of layer?.sinners ?? []) {
    // The static camp location remains as a fallback; while the live machine is
    // present, use its replay position instead of drawing two overlapping icons.
    if (marker.kind === "sinners_sacrifice" && dynamic.some(object =>
      object.kind === "sinners_sacrifice" &&
      Math.hypot(object.x - marker.x, object.y - marker.y) <= 512,
    )) continue;
    const point = project(marker.x, marker.y);
    if (!point) continue;
    drawMapSymbol(
      context,
      point.x,
      point.y,
      marker.kind,
      "#b28be8",
      scaleForElevation(marker.z, replayElevationBaselineZ),
      marker.label,
    );
    drawn += 1;
  }

  for (const object of dynamic) {
    const displayKind = getDisplayedMapObjectKind(object);
    if (!isMapLayerEnabled(displayKind)) continue;
    const point = project(object.x, object.y);
    if (!point) continue;
    let colour = getMapTeamColour(object.team_num);
    if (displayKind === "wooden_crate" || displayKind === "crate" || displayKind === "breakable") {
      colour = "#ad835b";
    } else if (displayKind === "metal_crate") {
      colour = "#aebac4";
    } else if (displayKind === "golden_statue") {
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
    drawMapSymbol(context, point.x, point.y, displayKind, colour, scale);
    const showObjectiveHealth = ["guardian", "walker", "base_guardian", "shrine", "patron", "mid_boss", "sinners_sacrifice"].includes(displayKind);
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

  const visibleProjectiles = mapLayerVisibility.gunfire || mapLayerVisibility.abilities
    ? projectilesVisibleAtTime(currentProjectileEvents, timeSeconds) : [];
  const visibleAbilities = mapLayerVisibility.abilities
    ? abilityEventsVisibleAtTime(currentAbilityEvents, timeSeconds) : [];
  if (visibleProjectiles.length || visibleAbilities.length) {
    const sampledPlayers = getPlayersAtTime(timeSeconds)
      .filter(hasWorldPosition);
    const playerByEntity = new Map<number, PlayerSample>();
    for (const player of sampledPlayers) {
      if (player.entity_index !== null) playerByEntity.set(player.entity_index, player);
      if (player.controller_entity_index !== null) playerByEntity.set(player.controller_entity_index, player);
    }

    if (visibleProjectiles.length) {
      const projectCombatPoint = (x: number, y: number): { x: number; y: number } => {
        const normalized = worldToMapFraction(x, y, deadlockMapRadius);
        return {
          x: viewport.x + Math.max(0, Math.min(1, normalized.left)) * viewport.width,
          y: viewport.y + Math.max(0, Math.min(1, normalized.top)) * viewport.height,
        };
      };
      for (const event of visibleProjectiles) {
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

    if (visibleAbilities.length) {
      for (const event of visibleAbilities) {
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
  const staticInteractableCount = currentStaticMapMarkers.filter((marker) =>
    !["wooden_crate", "metal_crate", "crate", "golden_statue", "breakable"].includes(marker.kind),
  ).length;
  const interactableStatus = staticMapEntityDataAvailable
    ? staticInteractableCount.toLocaleString() + " static interactable/camp locations; breakable props follow replay entities"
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
    " Click a player marker or player legend entry to follow them. Faded markers mean the replay entity was last seen outside the potentially visible set.";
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
  if (lastMapArtLayout && fitted.x === lastMapArtLayout.x && fitted.y === lastMapArtLayout.y &&
      fitted.width === lastMapArtLayout.width && fitted.height === lastMapArtLayout.height) return lastMapArtLayout;
  lastMapArtLayout = fitted;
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
  if (playerTrailFrame !== undefined) {
    window.cancelAnimationFrame(playerTrailFrame);
    playerTrailFrame = undefined;
  }
  playerTrailCacheIndex = -1;
  playerTrailCacheKey = "";
  playerTrailCacheStartIndex = -1;
  playerTrailLastPoints.clear();
  if (playerTrailContext && playerTrailCanvas) {
    playerTrailContext.clearRect(0, 0, playerTrailCanvas.width, playerTrailCanvas.height);
  }
}

function resetReplayRenderCaches(): void {
  playerPositionsCache = null;
  mapObjectsCache = null;
  staticMarkerVisibilityCache = null;
  staticMapLayer = null;
  clearReplayInterpolationCache();
  playerTrailCanvas = null;
  playerTrailContext = null;
  invalidatePlayerTrailCache();
  lastRenderedSnapshotIndex = -1;
}

function updatePlayerTrailCache(
  index: number,
  timeSeconds: number,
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
    playerTrailPercent,
  ].join(":");
  const duration = currentPlayerSnapshots[currentPlayerSnapshots.length - 1]?.time_seconds ?? 0;
  const trailStartTime = Math.max(0, timeSeconds - duration * playerTrailPercent / 100);
  const firstVisibleIndex = playerTrailPercent >= 100
    ? 0
    : Math.max(0, findSnapshotIndexAtOrBefore(currentPlayerSnapshots, trailStartTime));
  const shouldReset = cacheKey !== playerTrailCacheKey || index < playerTrailCacheIndex ||
    firstVisibleIndex !== playerTrailCacheStartIndex;
  if (shouldReset) {
    playerTrailCanvas.width = pixelWidth;
    playerTrailCanvas.height = pixelHeight;
    playerTrailCacheKey = cacheKey;
    playerTrailCacheIndex = firstVisibleIndex;
    playerTrailCacheStartIndex = firstVisibleIndex;
    playerTrailLastPoints.clear();
    const seed = currentPlayerSnapshots[firstVisibleIndex];
    if (seed) {
      for (const player of seed.players) {
        if (!hasWorldPosition(player)) continue;
        const point = projectWorldPosition(
          player.x as number,
          player.y as number,
          deadlockMapRadius,
          viewport,
        );
        if (point) playerTrailLastPoints.set(player.slot, {
          x: point.x,
          y: point.y,
          time: seed.time_seconds,
        });
      }
    }
  }

  if (index < 0 || playerTrailPercent === 0) {
    trailContext.clearRect(0, 0, pixelWidth, pixelHeight);
    return playerTrailCanvas;
  }

  if (index <= playerTrailCacheIndex) return playerTrailCanvas;

  trailContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  trailContext.save();
  trailContext.beginPath();
  trailContext.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  trailContext.clip();

  const deadline = performance.now() + 4;
  let processedIndex = playerTrailCacheIndex;
  for (let snapshotIndex = Math.max(playerTrailCacheStartIndex + 1, 1);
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
      if (previous && sample.time_seconds - previous.time <= 3.5 && sample.time_seconds >= trailStartTime) {
        const startPoint = previous.time < trailStartTime && sample.time_seconds > previous.time
          ? {
              x: previous.x + (point.x - previous.x) *
                Math.max(0, Math.min(1, (trailStartTime - previous.time) / (sample.time_seconds - previous.time))),
              y: previous.y + (point.y - previous.y) *
                Math.max(0, Math.min(1, (trailStartTime - previous.time) / (sample.time_seconds - previous.time))),
            }
          : previous;
        trailContext.beginPath();
        trailContext.strokeStyle = PLAYER_COLOURS[player.slot % PLAYER_COLOURS.length];
        trailContext.globalAlpha = 0.38;
        trailContext.lineWidth = 2.2;
        trailContext.lineCap = "round";
        trailContext.lineJoin = "round";
        trailContext.moveTo(startPoint.x, startPoint.y);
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
    processedIndex = snapshotIndex;
    // A long backward seek must leave time for input and the next paint.
    if ((snapshotIndex & 15) === 15 && performance.now() >= deadline) break;
  }

  trailContext.restore();
  trailContext.globalAlpha = 1;
  playerTrailCacheIndex = processedIndex;
  if (processedIndex < index && playerTrailFrame === undefined) {
    playerTrailFrame = window.requestAnimationFrame(() => {
      playerTrailFrame = undefined;
      if (!isPlaying && !playerMapCanvas.hidden) {
        renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
      }
    });
  }
  return playerTrailCanvas;
}


function drawPerspectiveTextureTriangle(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  source: Array<{ x: number; y: number }>,
  destination: Array<{ x: number; y: number }>,
): void {
  const [s0, s1, s2] = source;
  const [d0, d1, d2] = destination;
  const denominator =
    (s0.x - s2.x) * (s1.y - s2.y) -
    (s1.x - s2.x) * (s0.y - s2.y);
  if (!Number.isFinite(denominator) || Math.abs(denominator) < 0.0001) return;

  const a = (
    (d0.x - d2.x) * (s1.y - s2.y) -
    (d1.x - d2.x) * (s0.y - s2.y)
  ) / denominator;
  const c = (
    (s0.x - s2.x) * (d1.x - d2.x) -
    (s1.x - s2.x) * (d0.x - d2.x)
  ) / denominator;
  const e = d2.x - a * s2.x - c * s2.y;
  const b = (
    (d0.y - d2.y) * (s1.y - s2.y) -
    (d1.y - d2.y) * (s0.y - s2.y)
  ) / denominator;
  const d = (
    (s0.x - s2.x) * (d1.y - d2.y) -
    (s1.x - s2.x) * (d0.y - d2.y)
  ) / denominator;
  const f = d2.y - b * s2.x - d * s2.y;
  if (![a, b, c, d, e, f].every(Number.isFinite)) return;

  context.save();
  context.beginPath();
  context.moveTo(d0.x, d0.y);
  context.lineTo(d1.x, d1.y);
  context.lineTo(d2.x, d2.y);
  context.closePath();
  context.clip();
  context.transform(a, b, c, d, e, f);
  context.drawImage(image, 0, 0);
  context.restore();
}

function getPerspectiveTexture(): HTMLCanvasElement | null {
  const image = playerMapBaseImage;
  if (!deadlockMapAssetsReady || image.naturalWidth <= 0 || image.naturalHeight <= 0) return null;
  const source = image.currentSrc || image.src;
  if (perspectiveTexture?.source === source && perspectiveTexture.width === image.naturalWidth &&
      perspectiveTexture.height === image.naturalHeight) return perspectiveTexture.canvas;
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1536 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  perspectiveTexture = { source, width: image.naturalWidth, height: image.naturalHeight, canvas };
  return canvas;
}

function drawPerspectiveGround(
  context: CanvasRenderingContext2D,
  camera: { x: number; y: number; z: number; camera_pitch: number; camera_yaw: number; camera_height?: number },
  viewport: { width: number; height: number },
  projectPoint: PerspectiveProjector,
): void {
  const image = getPerspectiveTexture();
  if (!image || deadlockMapRadius <= 0) return;

  const yaw = camera.camera_yaw * Math.PI / 180;
  const forwardX = Math.cos(yaw);
  const forwardY = Math.sin(yaw);
  const rightX = -Math.sin(yaw);
  const rightY = Math.cos(yaw);
  const groundZ = camera.z - (typeof camera.camera_height === "number" && Number.isFinite(camera.camera_height) ? camera.camera_height : 64);
  const expanded = playerFollowPanel.classList.contains("is-expanded");
  const rows = expanded ? 14 : 10;
  const columns = expanded ? 12 : 8;
  const nearDistance = 70;
  const farDistance = Math.min(deadlockMapRadius * 1.65, 16_000);
  const halfWidth = Math.min(deadlockMapRadius * 1.15, 8_000);

  type GroundCorner = {
    source: { x: number; y: number };
    screen: { x: number; y: number };
  };

  const cornerAt = (distance: number, side: number): GroundCorner | null => {
    const worldX = camera.x + forwardX * distance + rightX * side;
    const worldY = camera.y + forwardY * distance + rightY * side;
    const normalized = worldToMapFraction(worldX, worldY, deadlockMapRadius);
    if (normalized.left < 0 || normalized.left > 1 ||
        normalized.top < 0 || normalized.top > 1) return null;
    const screen = projectPoint({ x: worldX, y: worldY, z: groundZ });
    if (!screen) return null;
    return {
      source: {
        x: normalized.left * image.width,
        y: normalized.top * image.height,
      },
      screen: { x: screen.x, y: screen.y },
    };
  };

  const corners: Array<Array<GroundCorner | null>> = [];
  for (let row = 0; row <= rows; row += 1) {
    const distance = nearDistance + (farDistance - nearDistance) * row / rows;
    const line: Array<GroundCorner | null> = [];
    for (let column = 0; column <= columns; column += 1) {
      line.push(cornerAt(distance, -halfWidth + 2 * halfWidth * column / columns));
    }
    corners.push(line);
  }
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = [corners[row][column], corners[row][column + 1],
        corners[row + 1][column + 1], corners[row + 1][column]];
      if (cell.some(corner => corner === null)) continue;
      const [nearLeft, nearRight, farRight, farLeft] = cell as GroundCorner[];
      const screen = [nearLeft.screen, nearRight.screen, farRight.screen, farLeft.screen];
      if (screen.every(p => p.x < 0) || screen.every(p => p.x > viewport.width) ||
          screen.every(p => p.y < 0) || screen.every(p => p.y > viewport.height)) continue;
      drawPerspectiveTextureTriangle(
        context,
        image,
        [nearLeft.source, nearRight.source, farRight.source],
        [nearLeft.screen, nearRight.screen, farRight.screen],
      );
      drawPerspectiveTextureTriangle(
        context,
        image,
        [nearLeft.source, farRight.source, farLeft.source],
        [nearLeft.screen, farRight.screen, farLeft.screen],
      );
    }
  }

  const shade = context.createLinearGradient(0, viewport.height * 0.34, 0, viewport.height);
  shade.addColorStop(0, "rgba(4, 9, 15, 0.06)");
  shade.addColorStop(1, "rgba(4, 9, 15, 0.48)");
  context.fillStyle = shade;
  context.fillRect(0, 0, viewport.width, viewport.height);
}

function getPerspectiveFallbackYaw(slot: number, timeSeconds: number): number {
  const index = findSnapshotIndexAtOrBefore(currentPlayerSnapshots, timeSeconds);
  if (index < 0) return 0;
  let current: PlayerSample | undefined;
  for (let cursor = index; cursor >= 0 && !current; cursor -= 1) {
    current = currentPlayerSnapshots[cursor]?.players.find((player) =>
      player.slot === slot && hasWorldPosition(player),
    );
  }
  if (!current) return 0;

  for (let cursor = index - 1; cursor >= Math.max(0, index - 20); cursor -= 1) {
    const previous = currentPlayerSnapshots[cursor]?.players.find((player) =>
      player.slot === slot && hasWorldPosition(player),
    );
    if (!previous) continue;
    const dx = (current.x as number) - (previous.x as number);
    const dy = (current.y as number) - (previous.y as number);
    if (Math.hypot(dx, dy) >= 24) {
      return Math.atan2(dy, dx) * 180 / Math.PI;
    }
  }
  return 0;
}

function perspectiveMarkerColour(kind: string, team: number | null): string {
  if (kind === "wooden_crate" || kind === "crate" || kind === "breakable") return "#b68a60";
  if (kind === "metal_crate") return "#aebac4";
  if (kind === "golden_statue") return "#f0c64c";
  if (kind === "urn" || kind.startsWith("urn_")) return "#ffda65";
  if (kind === "healing_snack") return "#83c98d";
  if (kind === "sinners_sacrifice") return "#b28be8";
  if (kind === "neutral" || kind === "neutral_camp" || kind === "mid_boss") return "#e7b95b";
  return getMapTeamColour(team);
}

function perspectiveMarkerHeight(kind: string): number {
  if (kind === "player") return 76;
  if (kind === "guardian" || kind === "walker" || kind === "base_guardian" ||
      kind === "shrine" || kind === "patron" || kind === "mid_boss" ||
      kind === "sinners_sacrifice") return 105;
  if (kind === "trooper" || kind === "neutral") return 42;
  if (kind === "golden_statue") return 52;
  if (kind === "wooden_crate" || kind === "metal_crate" || kind === "crate" ||
      kind === "breakable") return 38;
  return 32;
}

function drawPerspectiveActor(
  context: CanvasRenderingContext2D,
  projectPoint: PerspectiveProjector,
  viewport: { width: number; height: number },
  actor: {
    kind: string;
    label: string;
    x: number;
    y: number;
    z: number;
    colour: string;
    stale?: boolean;
    health?: number | null;
    maxHealth?: number | null;
  },
  base: ReturnType<PerspectiveProjector>,
): number {
  const top = projectPoint({ x: actor.x, y: actor.y, z: actor.z + perspectiveMarkerHeight(actor.kind) });
  if (!base || !top || base.depth > 18_000 ||
      base.x < -70 || base.x > viewport.width + 70 ||
      base.y < -100 || base.y > viewport.height + 70) return base?.depth ?? 0;

  const stemHeight = Math.max(3, base.y - top.y);
  const size = Math.max(2.5, Math.min(15, stemHeight * 0.28));
  context.save();
  context.globalAlpha = actor.stale ? 0.36 : 1;
  context.strokeStyle = actor.colour;
  context.fillStyle = actor.colour;
  context.lineWidth = Math.max(1, Math.min(2.5, size * 0.18));
  context.shadowColor = actor.colour;
  context.shadowBlur = Math.min(9, size * 0.55);

  context.beginPath();
  context.ellipse(base.x, base.y, size * 0.85, Math.max(1.5, size * 0.3), 0, 0, Math.PI * 2);
  context.stroke();

  context.beginPath();
  context.moveTo(base.x, base.y);
  context.lineTo(top.x, top.y);
  context.stroke();
  context.shadowBlur = 0;

  if (actor.kind === "player" || actor.kind === "trooper" || actor.kind === "neutral") {
    context.beginPath();
    context.arc(top.x, top.y, size * 0.62, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "#111923";
    context.stroke();
  } else if (actor.kind === "wooden_crate" || actor.kind === "metal_crate" ||
      actor.kind === "crate" || actor.kind === "breakable") {
    context.fillRect(top.x - size, top.y - size * 0.7, size * 2, size * 1.4);
    context.strokeRect(top.x - size, top.y - size * 0.7, size * 2, size * 1.4);
  } else {
    context.beginPath();
    context.arc(top.x, top.y, size * 0.9, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "#111923";
    context.stroke();
  }

  if (base.depth < 9_000 && actor.label) {
    const label = actor.label.length > 14 ? actor.label.slice(0, 12) + "…" : actor.label;
    context.font = "700 8px Inter, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "bottom";
    context.fillStyle = "rgba(5, 10, 15, 0.82)";
    const labelWidth = Math.ceil(context.measureText(label).width) + 6;
    context.fillRect(top.x - labelWidth / 2, top.y - size - 13, labelWidth, 11);
    context.fillStyle = "#f4f7fa";
    context.fillText(label, top.x, top.y - size - 4);
  }

  if (actor.health !== null && actor.health !== undefined &&
      actor.maxHealth !== null && actor.maxHealth !== undefined &&
      Number.isFinite(actor.health) && Number.isFinite(actor.maxHealth) &&
      actor.maxHealth > 0 && base.depth < 5_000) {
    const width = Math.max(12, Math.min(30, size * 2.8));
    const ratio = Math.max(0, Math.min(1, actor.health / actor.maxHealth));
    context.fillStyle = "rgba(4, 8, 12, 0.88)";
    context.fillRect(top.x - width / 2, top.y + size + 2, width, 3);
    context.fillStyle = ratio > 0.55 ? "#76d58b" : ratio > 0.25 ? "#e4c66a" : "#eb7b72";
    context.fillRect(top.x - width / 2, top.y + size + 2, width * ratio, 3);
  }

  context.restore();
  return base.depth;
}

function renderPlayerPerspective(timeSeconds: number): void {
  if (playerFollowPanel.hidden || selectedPlayerSlot === null ||
      playerFollowPanel.classList.contains("is-minimized")) return;

  const rect = getCanvasSize(playerFollowCanvas);
  if (rect.width <= 0 || rect.height <= 0) return;
  const pixelRatio = renderPixelRatio(rect.width, rect.height, 1.5);
  const pixelWidth = Math.round(rect.width * pixelRatio);
  const pixelHeight = Math.round(rect.height * pixelRatio);
  if (playerFollowCanvas.width !== pixelWidth || playerFollowCanvas.height !== pixelHeight) {
    playerFollowCanvas.width = pixelWidth;
    playerFollowCanvas.height = pixelHeight;
  }

  const context = playerFollowCanvas.getContext("2d");
  if (!context) return;
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, rect.width, rect.height);

  const background = context.createLinearGradient(0, 0, 0, rect.height);
  background.addColorStop(0, "#111d2a");
  background.addColorStop(0.52, "#1a2732");
  background.addColorStop(1, "#090f16");
  context.fillStyle = background;
  context.fillRect(0, 0, rect.width, rect.height);

  const sample = interpolatePlayerPerspective(
    currentPlayerSnapshots,
    timeSeconds,
    selectedPlayerSlot,
    getPlayersAtTime(timeSeconds),
  );
  if (!sample || !hasWorldPosition(sample)) {
    playerFollow3dCanvas.hidden = true;
    playerFollowCanvas.hidden = false;
    playerFollowPanel.querySelector(".player-follow-scene")?.classList.remove("is-3d");
    setTextIfChanged(playerFollowName, "Player " + (selectedPlayerSlot + 1));
    setTextIfChanged(playerFollowStatus, "No player position at this replay time");
    playerFollowSceneMessage.hidden = false;
    setTextIfChanged(playerFollowSceneMessage, "This player has no recorded position at the current timestamp.");
    return;
  }

  const hasRecordedCamera = Number.isFinite(sample.camera_yaw) &&
    Number.isFinite(sample.camera_pitch);
  const cameraHeight = Number.isFinite(sample.camera_height)
    ? Math.max(24, Math.min(160, sample.camera_height as number))
    : 64;
  const camera = {
    x: sample.x as number,
    y: sample.y as number,
    z: (Number.isFinite(sample.z) ? sample.z as number : 0) + cameraHeight,
    camera_yaw: Number.isFinite(sample.camera_yaw)
      ? sample.camera_yaw as number
      : getPerspectiveFallbackYaw(selectedPlayerSlot, timeSeconds),
    camera_pitch: Number.isFinite(sample.camera_pitch)
      ? sample.camera_pitch as number
      : 55,
    camera_roll: Number.isFinite(sample.camera_roll) ? sample.camera_roll as number : 0,
    camera_height: cameraHeight,
  };
  const viewport = { width: rect.width, height: rect.height };
  const projectPoint = createPerspectiveProjector(camera, viewport);

  drawPerspectiveGround(context, camera, viewport, projectPoint);

  const actors: Array<{
    id: string;
    kind: string;
    label: string;
    x: number;
    y: number;
    z: number;
    colour: string;
    team: number | null;
    yaw: number | null;
    speed: number;
    stale?: boolean;
    health?: number | null;
    maxHealth?: number | null;
  }> = [];

  const players = getPlayersAtTime(timeSeconds);
  for (const player of players) {
    if (player.slot === selectedPlayerSlot || !hasWorldPosition(player)) continue;
    actors.push({
      id: `player:${player.slot}`,
      kind: "player",
      label: "P" + (player.slot + 1),
      x: player.x as number,
      y: player.y as number,
      z: Number.isFinite(player.z) ? player.z as number : sample.z ?? 0,
      colour: PLAYER_COLOURS[player.slot % PLAYER_COLOURS.length],
      team: player.team_num,
      yaw: player.camera_yaw,
      speed: 0,
      stale: player.is_stale,
      health: player.health,
      maxHealth: player.max_health,
    });
  }

  const previousObjectTime = Math.max(0, timeSeconds - 0.15);
  const previousObjects = new Map(getMapObjectsAtTime(previousObjectTime)
    .map((object) => [`${object.entity_index}:${object.entity_serial}`, object]));
  const liveObjects = getMapObjectsAtTime(timeSeconds);
  for (const object of liveObjects) {
    if (!isMapLayerEnabled(object.kind)) continue;
    const id = `${object.entity_index}:${object.entity_serial}`;
    const previous = previousObjects.get(id);
    const dx = previous && !previous.is_stale ? object.x - previous.x : 0;
    const dy = previous && !previous.is_stale ? object.y - previous.y : 0;
    const distance = Math.hypot(dx, dy);
    const displayKind = getDisplayedMapObjectKind(object);
    actors.push({
      id: `entity:${id}`,
      kind: displayKind,
      label: object.kind === "trooper" ? "TROOPER"
        : object.kind === "neutral" ? "NEUTRAL"
        : object.kind === "guardian" ? "GUARDIAN"
        : object.kind === "walker" ? "WALKER"
        : object.kind === "mid_boss" ? "MID BOSS"
        : object.kind === "urn" ? "URN"
        : object.kind.replaceAll("_", " ").toUpperCase(),
      x: object.x,
      y: object.y,
      z: object.z,
      colour: perspectiveMarkerColour(displayKind, object.team_num),
      team: object.team_num,
      yaw: object.yaw_radians ?? null,
      speed: distance > 1000 ? 0 : distance / Math.max(0.001, timeSeconds - previousObjectTime),
      stale: object.is_stale,
      health: object.health,
      maxHealth: object.max_health,
    });
  }

  const staticMarkers = getVisibleStaticMapMarkers(timeSeconds);
  for (const marker of staticMarkers) {
    if (!isMapLayerEnabled(marker.kind)) continue;
    if (["wooden_crate", "metal_crate", "crate", "breakable", "golden_statue", "sinners_sacrifice"].includes(marker.kind)) continue;
    // Replay entities take precedence over a fixed map marker at the same spot.
    if (liveObjects.some((object) => object.kind === marker.kind &&
        Math.hypot(object.x - marker.x, object.y - marker.y) < 256)) continue;
    actors.push({
      id: `static:${marker.kind}:${marker.x}:${marker.y}:${marker.z}`,
      kind: marker.kind,
      label: marker.label ?? marker.kind.replaceAll("_", " ").toUpperCase(),
      x: marker.x,
      y: marker.y,
      z: marker.z,
      colour: perspectiveMarkerColour(marker.kind, marker.team),
      team: marker.team,
      yaw: null,
      speed: 0,
    });
  }

  for (const objective of currentStaticObjectiveMarkers) {
    if (!mapLayerVisibility.objectives) continue;
    const x = objective.x * deadlockMapRadius * 2 - deadlockMapRadius;
    const y = deadlockMapRadius - objective.y * deadlockMapRadius * 2;
    if (liveObjects.some((object) => object.kind === objective.kind && Math.hypot(object.x - x, object.y - y) < 256)) continue;
    actors.push({
      id: `objective:${objective.kind}:${objective.x}:${objective.y}`,
      kind: objective.kind,
      label: objective.kind.replaceAll("_", " ").toUpperCase(),
      x,
      y,
      z: Number.isFinite(sample.z) ? sample.z as number : 0,
      colour: getMapTeamColour(objective.team),
      team: objective.team,
      yaw: null,
      speed: 0,
    });
  }

  const projectedActors = actors
    .map((actor) => ({
      actor,
      base: projectPoint({ x: actor.x, y: actor.y, z: actor.z }),
    }))
    .filter(({ base }) => base !== null && base.depth <= 18_000 &&
      base.x >= -70 && base.x <= viewport.width + 70 &&
      base.y >= -100 && base.y <= viewport.height + 70)
    .sort((left, right) => (right.base?.depth ?? 0) - (left.base?.depth ?? 0));
  for (const entry of projectedActors) {
    drawPerspectiveActor(context, projectPoint, viewport, entry.actor, entry.base);
  }

  const selectedEntityIds = new Set<number>();
  if (sample.entity_index !== null) selectedEntityIds.add(sample.entity_index);
  if (sample.controller_entity_index !== null) selectedEntityIds.add(sample.controller_entity_index);
  for (const event of projectilesVisibleAtTime(currentProjectileEvents, timeSeconds)) {
    if (event.shooter_entity_index === null ||
        !selectedEntityIds.has(event.shooter_entity_index)) continue;
    const start = projectPoint({ x: event.start_x, y: event.start_y, z: event.start_z });
    const end = projectPoint(
      {
        x: event.start_x + (event.end_x - event.start_x) * event.progress,
        y: event.start_y + (event.end_y - event.start_y) * event.progress,
        z: event.start_z + (event.end_z - event.start_z) * event.progress,
      },
    );
    if (!start || !end) continue;
    context.save();
    context.strokeStyle = event.ability_as_bullet ? "#c39af2" : "#ffe18a";
    context.lineWidth = event.kind === "impact" ? 2.4 : 1.6;
    context.shadowColor = context.strokeStyle;
    context.shadowBlur = 7;
    context.globalAlpha = event.alpha * (event.is_estimated_path ? 0.72 : 1);
    if (event.is_estimated_path) context.setLineDash([4, 3]);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
    context.stroke();
    context.restore();
  }

  for (const event of abilityEventsVisibleAtTime(currentAbilityEvents, timeSeconds)) {
    const belongsToSelected = (event.actor_entity_index !== null &&
      selectedEntityIds.has(event.actor_entity_index)) ||
      (event.player_entity_index !== null &&
        selectedEntityIds.has(event.player_entity_index));
    if (!belongsToSelected) continue;
    const point = projectPoint({ x: sample.x as number, y: sample.y as number, z: (sample.z ?? 0) + 25 });
    if (!point) continue;
    context.save();
    context.strokeStyle = "#c39af2";
    context.lineWidth = 2;
    context.globalAlpha = event.alpha;
    context.beginPath();
    context.arc(point.x, point.y, 13 + (1 - event.alpha) * 10, 0, Math.PI * 2);
    context.stroke();
    context.restore();
  }

  // A small centre reticle makes the reconstructed view read as a player camera.
  const reticleX = viewport.width / 2;
  const reticleY = viewport.height * 0.52;
  context.save();
  context.strokeStyle = "rgba(242, 247, 250, 0.9)";
  context.fillStyle = "rgba(8, 14, 20, 0.5)";
  context.lineWidth = 1.2;
  context.beginPath();
  context.arc(reticleX, reticleY, 5, 0, Math.PI * 2);
  context.stroke();
  context.beginPath();
  context.moveTo(reticleX - 10, reticleY);
  context.lineTo(reticleX - 6, reticleY);
  context.moveTo(reticleX + 6, reticleY);
  context.lineTo(reticleX + 10, reticleY);
  context.moveTo(reticleX, reticleY - 10);
  context.lineTo(reticleX, reticleY - 6);
  context.moveTo(reticleX, reticleY + 6);
  context.lineTo(reticleX, reticleY + 10);
  context.stroke();
  context.restore();

  let perspective3dStatus = "";
  let is3dRendered = false;
  if (playerPerspective3d) {
    const previousPlayers = getPlayersAtTime(Math.max(0, timeSeconds - 0.12));
    const players3d: Perspective3DPlayer[] = players.map((player) => {
      const previous = previousPlayers.find((candidate) => candidate.slot === player.slot);
      const elapsed = Math.min(0.12, Math.max(0.001, timeSeconds));
      const speed = previous && hasWorldPosition(previous) && hasWorldPosition(player)
        ? Math.hypot((player.x as number) - (previous.x as number),
            (player.y as number) - (previous.y as number)) / elapsed
        : 0;
      const movementYaw = previous && hasWorldPosition(previous) && hasWorldPosition(player) && speed > 1
        ? Math.atan2((player.y as number) - (previous.y as number),
            (player.x as number) - (previous.x as number)) * 180 / Math.PI
        : null;
      return { ...player, speed, movement_yaw: movementYaw };
    });
    const markers3d: Perspective3DMarker[] = actors
      .filter((actor) => actor.kind !== "player")
      .map((actor) => ({
        id: actor.id,
        kind: actor.kind,
        team: actor.team,
        yaw: actor.yaw,
        speed: actor.speed,
        x: actor.x,
        y: actor.y,
        z: actor.z,
        colour: actor.colour,
        stale: actor.stale,
      }));
    try {
      is3dRendered = playerPerspective3d.render({
        width: rect.width,
        height: rect.height,
        radius: deadlockMapRadius,
        replayPath: currentReplayPath,
        mapName: currentReplayMapName,
        mapTexture: getPerspectiveTexture(),
        camera: {
          x: camera.x,
          y: camera.y,
          z: camera.z,
          yaw: camera.camera_yaw,
          pitch: camera.camera_pitch,
          roll: camera.camera_roll,
          height: camera.camera_height,
          heightRecorded: Number.isFinite(sample.camera_height),
        },
        cameraMode: playerFollowCameraMode,
        localSlot: selectedPlayerSlot,
        localHeroId: sample.hero_id,
        players: players3d,
        markers: markers3d,
        timeSeconds,
        floorZ: replayElevationBaselineZ ?? (sample.z ?? 0),
      });
      perspective3dStatus = playerPerspective3d.status;
    } catch (error) {
      perspective3dStatus = error instanceof Error ? error.message : String(error);
    }
  }
  playerFollow3dCanvas.hidden = !is3dRendered;
  playerFollowCanvas.hidden = is3dRendered;
  playerFollowPanel.querySelector(".player-follow-scene")?.classList.toggle("is-3d", is3dRendered);

  const selectedLabel = "PLAYER " + (selectedPlayerSlot + 1) +
    " · HERO " + (sample.hero_id ?? "UNKNOWN");
  setTextIfChanged(playerFollowName, selectedLabel);
  const healthReadout = Number.isFinite(sample.health) && Number.isFinite(sample.max_health)
    ? " · HP " + formatSampleValue(sample.health) + "/" + formatSampleValue(sample.max_health)
    : "";
  const status = (is3dRendered && playerFollowCameraMode === "shoulder" ? "Shoulder view · " : "Eye view · ") +
    (hasRecordedCamera ? "Recorded aim · " : "Estimated facing direction · ") + formatReplayClock(timeSeconds) + healthReadout +
    (sample.is_stale ? " · LAST SEEN" : "") +
    (is3dRendered && perspective3dStatus ? " · " + perspective3dStatus : "");
  setTextIfChanged(playerFollowStatus, status);
  playerFollowSceneMessage.hidden = is3dRendered;
  setTextIfChanged(playerFollowSceneMessage, is3dRendered
    ? "3D Deadlock models and replay actors · Midtown geometry streams from the local game installation when available."
    : (hasRecordedCamera
      ? "Recorded camera orientation"
      : "Camera angle missing; orientation estimated from movement") +
      " · Reconstructed from the minimap texture and replay entities; local Deadlock models are loading when available.");
}

const playerMarkerSprites = new Map<string, HTMLCanvasElement>();

function getPlayerMarkerSprite(slot: number, shape: number, carryingUrn: boolean, selected: boolean): HTMLCanvasElement | null {
  const key = [slot, shape, carryingUrn, selected].join(":");
  const cached = playerMarkerSprites.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 144;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.setTransform(2, 0, 0, 2, 72, 72);
  const colour = PLAYER_COLOURS[slot % PLAYER_COLOURS.length];
  if (carryingUrn) {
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
  context.fillText("P" + (slot + 1), 12, -9);
  if (selected) {
    context.shadowColor = "#ffffff";
    context.shadowBlur = 12;
    context.strokeStyle = "#ffffff";
    context.lineWidth = 2.5;
    context.beginPath();
    context.arc(0, 0, 15, 0, Math.PI * 2);
    context.stroke();
    context.shadowBlur = 0;
    context.strokeStyle = "rgba(255,255,255,0.72)";
    context.lineWidth = 1;
    context.beginPath();
    context.arc(0, 0, 19, 0, Math.PI * 2);
    context.stroke();
  }
  playerMarkerSprites.set(key, canvas);
  return canvas;
}

function renderPlayerMap(index: number, timeSeconds = currentPlayerSnapshots[index]?.time_seconds ?? 0): void {
  if (!deadlockMapAssetsReady || playerMapCanvas.hidden) return;
  const rect = getCanvasSize(playerMapCanvas);
  if (rect.width <= 0 || rect.height <= 0) return;
  const pixelRatio = renderPixelRatio(rect.width, rect.height);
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
  currentMapPlayerHitTargets = [];
  const snapshot = currentPlayerSnapshots[index];
  const displayedPlayers = getPlayersAtTime(timeSeconds);

  const project = (x: number, y: number): { x: number; y: number } | null =>
    projectWorldPosition(x, y, deadlockMapRadius, viewport);

  const visiblePlayers: Array<{ player: PlayerSample; point: { x: number; y: number } }> = [];
  if (snapshot) {
    for (const player of displayedPlayers) {
      if (!hasWorldPosition(player)) continue;
      const point = project(player.x as number, player.y as number);
      if (point) visiblePlayers.push({ player, point });
    }
  }

  context.save();
  context.beginPath();
  context.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  context.clip();

  const trailCanvas = updatePlayerTrailCache(
    index,
    timeSeconds,
    rect.width,
    rect.height,
    pixelRatio,
    viewport,
  );
  if (trailCanvas) context.drawImage(trailCanvas, 0, 0, rect.width, rect.height);

  const visibleMapObjectCount = drawMapObjects(context, project, timeSeconds, viewport,
    rect.width, rect.height, pixelRatio);
  const lastSeenPlayers = visiblePlayers.filter(({ player }) => player.is_stale).length;
  setTextIfChanged(mapPositionCount, visiblePlayers.length + " / 12 players · " +
    formatSampleValue(visibleMapObjectCount) + " map markers" +
    ((lastSeenPlayers + lastSeenMapObjectMarkers) > 0
      ? " · " + (lastSeenPlayers + lastSeenMapObjectMarkers) + " last seen"
      : ""));
  const teamShape = (teamNumber: number | null): number =>
    teamNumber === null ? -1 : mapTeamOrder.indexOf(teamNumber);

  for (const { player, point } of visiblePlayers) {
    const shape = teamShape(player.team_num);
    const elevationScale = scaleForElevation(player.z, replayElevationBaselineZ);
    currentMapPlayerHitTargets.push({ slot: player.slot, x: point.x, y: point.y });
    const sprite = getPlayerMarkerSprite(player.slot, shape, player.carrying_urn, player.slot === selectedPlayerSlot);
    if (sprite) {
      const size = 72 * elevationScale;
      context.save();
      context.globalAlpha = player.is_stale ? 0.38 : 1;
      context.drawImage(sprite, point.x - size / 2, point.y - size / 2, size, size);
      context.restore();
    }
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

  if (visiblePlayers.length === 0) {
    context.fillStyle = "rgba(12, 19, 27, 0.86)";
    context.fillRect(viewport.x + 12, viewport.y + 12, 280, 42);
    context.fillStyle = "#F1F4F7";
    context.font = "600 11px Inter, sans-serif";
    context.textAlign = "left";
    context.fillText("No active player coordinates at this timestamp", viewport.x + 23, viewport.y + 37);
  }
  context.restore();
  renderPlayerPerspective(timeSeconds);
}



function setPlayerFollowPanelPosition(left: number, top: number): void {
  const panelWidth = playerFollowPanel.offsetWidth;
  const panelHeight = playerFollowPanel.offsetHeight;
  const maxLeft = Math.max(8, dropTarget.clientWidth - panelWidth - 8);
  const maxTop = Math.max(8, dropTarget.clientHeight - panelHeight - 8);
  playerFollowPanel.style.left = Math.max(8, Math.min(maxLeft, left)) + "px";
  playerFollowPanel.style.top = Math.max(8, Math.min(maxTop, top)) + "px";
  playerFollowPanel.style.right = "auto";
}

function updatePlayerFollowLegendSelection(): void {
  playerMapLegend.querySelectorAll<HTMLButtonElement>("[data-player-slot]").forEach((entry) => {
    entry.setAttribute(
      "aria-pressed",
      String(Number(entry.dataset.playerSlot) === selectedPlayerSlot),
    );
  });
}

function openPlayerFollowPanel(slot: number): void {
  selectedPlayerSlot = slot;
  updatePlayerFollowLegendSelection();
  playerFollowRestorePosition = null;
  playerFollowPanel.hidden = false;
  playerFollowPanel.classList.remove("is-expanded", "is-minimized");
  playerFollowPanel.style.left = "";
  playerFollowPanel.style.top = "";
  playerFollowPanel.style.right = "";
  playerFollowExpandButton.textContent = "⤢";
  playerFollowExpandButton.setAttribute("aria-label", "Expand player perspective panel");
  playerFollowExpandButton.setAttribute("aria-pressed", "false");
  playerFollowMinimizeButton.textContent = "−";
  playerFollowMinimizeButton.setAttribute("aria-label", "Minimize player perspective panel");
  playerFollowMinimizeButton.setAttribute("aria-pressed", "false");
  renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
}

function closePlayerFollowPanel(redrawMap = true): void {
  selectedPlayerSlot = null;
  updatePlayerFollowLegendSelection();
  playerFollowRestorePosition = null;
  playerFollowPanel.hidden = true;
  playerFollowPanel.classList.remove("is-expanded", "is-minimized");
  playerFollowPanel.style.left = "";
  playerFollowPanel.style.top = "";
  playerFollowPanel.style.right = "";
  playerFollowExpandButton.textContent = "⤢";
  playerFollowExpandButton.setAttribute("aria-pressed", "false");
  playerFollowMinimizeButton.textContent = "−";
  playerFollowMinimizeButton.setAttribute("aria-pressed", "false");
  if (redrawMap && !playerMapCanvas.hidden) {
    renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
  }
}

function togglePlayerFollowExpanded(): void {
  if (playerFollowPanel.hidden) return;
  playerFollowPanel.classList.remove("is-minimized");
  playerFollowMinimizeButton.textContent = "−";
  playerFollowMinimizeButton.setAttribute("aria-label", "Minimize player perspective panel");
  playerFollowMinimizeButton.setAttribute("aria-pressed", "false");

  const expanded = !playerFollowPanel.classList.contains("is-expanded");
  if (expanded) {
    playerFollowRestorePosition = {
      left: playerFollowPanel.offsetLeft,
      top: playerFollowPanel.offsetTop,
    };
  }
  playerFollowPanel.classList.toggle("is-expanded", expanded);
  playerFollowExpandButton.textContent = expanded ? "↙" : "⤢";
  playerFollowExpandButton.setAttribute(
    "aria-label",
    expanded ? "Restore player perspective panel size" : "Expand player perspective panel",
  );
  playerFollowExpandButton.setAttribute("aria-pressed", String(expanded));

  if (expanded) {
    if (playerFollowRestorePosition) {
      setPlayerFollowPanelPosition(
        playerFollowRestorePosition.left,
        playerFollowRestorePosition.top,
      );
    } else {
      setPlayerFollowPanelPosition(
        (dropTarget.clientWidth - playerFollowPanel.offsetWidth) / 2,
        (dropTarget.clientHeight - playerFollowPanel.offsetHeight) / 2,
      );
    }
  } else if (playerFollowRestorePosition) {
    setPlayerFollowPanelPosition(
      playerFollowRestorePosition.left,
      playerFollowRestorePosition.top,
    );
    playerFollowRestorePosition = null;
  } else {
    playerFollowPanel.style.left = "";
    playerFollowPanel.style.top = "";
    playerFollowPanel.style.right = "";
  }
  renderPlayerPerspective(playbackElapsedSeconds);
}

function togglePlayerFollowMinimized(): void {
  if (playerFollowPanel.hidden) return;
  const minimized = !playerFollowPanel.classList.contains("is-minimized");
  playerFollowPanel.classList.toggle("is-minimized", minimized);
  playerFollowMinimizeButton.textContent = minimized ? "+" : "−";
  playerFollowMinimizeButton.setAttribute(
    "aria-label",
    minimized ? "Restore player perspective panel" : "Minimize player perspective panel",
  );
  playerFollowMinimizeButton.setAttribute("aria-pressed", String(minimized));
  if (!minimized) {
    const currentLeft = playerFollowPanel.offsetLeft;
    const currentTop = playerFollowPanel.offsetTop;
    setPlayerFollowPanelPosition(currentLeft, currentTop);
    renderPlayerPerspective(playbackElapsedSeconds);
  }
}

function handlePlayerMapClick(event: MouseEvent): void {
  const rect = playerMapCanvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  let nearest: PlayerMapHitTarget | null = null;
  let nearestDistance = 22;
  for (const target of currentMapPlayerHitTargets) {
    const distance = Math.hypot(target.x - x, target.y - y);
    if (distance <= nearestDistance) {
      nearest = target;
      nearestDistance = distance;
    }
  }
  if (nearest) openPlayerFollowPanel(nearest.slot);
}

function handlePlayerMapPointerMove(event: PointerEvent): void {
  const rect = playerMapCanvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const hasPlayerUnderPointer = currentMapPlayerHitTargets.some((target) =>
    Math.hypot(target.x - x, target.y - y) <= 22,
  );
  playerMapCanvas.style.cursor = hasPlayerUnderPointer ? "pointer" : "default";
}

function beginPlayerFollowPanelDrag(event: PointerEvent): void {
  if (event.button !== 0 ||
      (event.target instanceof HTMLElement && event.target.closest("button"))) return;
  const panelRect = playerFollowPanel.getBoundingClientRect();
  const shellRect = dropTarget.getBoundingClientRect();
  playerFollowPanelDragPointer = event.pointerId;
  playerFollowPanelDragOffset = {
    x: event.clientX - panelRect.left,
    y: event.clientY - panelRect.top,
  };
  playerFollowPanel.style.right = "auto";
  setPlayerFollowPanelPosition(
    panelRect.left - shellRect.left,
    panelRect.top - shellRect.top,
  );
  playerFollowHeader.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function movePlayerFollowPanelDrag(event: PointerEvent): void {
  if (playerFollowPanelDragPointer !== event.pointerId) return;
  const shellRect = dropTarget.getBoundingClientRect();
  setPlayerFollowPanelPosition(
    event.clientX - shellRect.left - playerFollowPanelDragOffset.x,
    event.clientY - shellRect.top - playerFollowPanelDragOffset.y,
  );
  if (playerFollowPanel.classList.contains("is-expanded")) {
    playerFollowRestorePosition = {
      left: playerFollowPanel.offsetLeft,
      top: playerFollowPanel.offsetTop,
    };
  }
}

function endPlayerFollowPanelDrag(event: PointerEvent): void {
  if (playerFollowPanelDragPointer !== event.pointerId) return;
  playerFollowPanelDragPointer = null;
  if (playerFollowHeader.hasPointerCapture(event.pointerId)) {
    playerFollowHeader.releasePointerCapture(event.pointerId);
  }
}

function updateReplayProgress(currentTime: number): void {
  const total = currentPlayerSnapshots.length;
  const finalTime = total > 0 ? currentPlayerSnapshots[total - 1].time_seconds : 0;
  const progress = finalTime > 0 ? Math.max(0, Math.min(currentTime, finalTime) / finalTime) : 0;
  if (timelineFill) timelineFill.style.transform = "scaleX(" + progress + ")";
}

function updateReplayTimeline(currentTime: number): void {
  const total = currentPlayerSnapshots.length;
  const finalTime = total > 0 ? currentPlayerSnapshots[total - 1].time_seconds : 0;
  updateReplayProgress(currentTime);
  setTextIfChanged(replayTimelineTime, formatReplayClock(currentTime) + " / " + formatReplayClock(finalTime));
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
  setTextIfChanged(playToggle, isPlaying ? "Ⅱ Pause" : "▶ Play");
  playToggle.disabled = currentPlayerSnapshots.length < 2;
  playbackSpeedSelect.disabled = currentPlayerSnapshots.length < 2;
}

function stopPlayback(renderMap = false): void {
  const wasPlaying = isPlaying;
  isPlaying = false;
  if (playbackFrameHandle !== undefined) {
    window.cancelAnimationFrame(playbackFrameHandle);
    playbackFrameHandle = undefined;
  }
  lastPlaybackFrameMs = undefined;
  lastInspectorRefreshMs = undefined;
  lastMapRenderMs = undefined;
  if (wasPlaying && currentPlayerSnapshots.length) {
    if (lastRenderedSnapshotIndex !== currentSnapshotIndex) {
      renderPlayerSnapshot(currentSnapshotIndex, true, false);
    }
    if (renderMap) renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
    updatePlaybackReadout(playbackElapsedSeconds);
    updateReplayTimeline(playbackElapsedSeconds);
  }
  updatePlaybackButton();
}

function advancePlaybackFrame(nowMs: number): void {
  if (!isPlaying) return;
  if (document.hidden) {
    lastPlaybackFrameMs = undefined;
    playbackFrameHandle = window.requestAnimationFrame(advancePlaybackFrame);
    return;
  }

  const finalTime = currentPlayerSnapshots[currentPlayerSnapshots.length - 1]?.time_seconds ?? 0;
  if (lastPlaybackFrameMs === undefined) {
    lastPlaybackFrameMs = nowMs;
  } else {
    const elapsed = Math.max(0, (nowMs - lastPlaybackFrameMs) / 1000);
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

  currentSnapshotIndex = nextIndex;
  const shouldRenderMap = lastMapRenderMs === undefined ||
    nowMs - lastMapRenderMs >= 1000 / 30 ||
    playbackElapsedSeconds >= finalTime;
  if (shouldRenderMap) {
    renderPlayerMap(nextIndex, playbackElapsedSeconds);
    lastMapRenderMs = nowMs;
  }
  updateReplayProgress(playbackElapsedSeconds);
  // Keep the animated map responsive without redrawing its full scene at display refresh rates.
  if (lastInspectorRefreshMs === undefined || nowMs - lastInspectorRefreshMs >= 100) {
    if (lastRenderedSnapshotIndex !== nextIndex) renderPlayerSnapshot(nextIndex, true, false);
    updatePlaybackReadout(playbackElapsedSeconds);
    updateReplayTimeline(playbackElapsedSeconds);
    lastInspectorRefreshMs = nowMs;
  }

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
  lastPlaybackFrameMs = undefined;
  lastInspectorRefreshMs = undefined;
  lastMapRenderMs = undefined;
  updatePlaybackButton();
  playbackFrameHandle = window.requestAnimationFrame(advancePlaybackFrame);
}

document.addEventListener("visibilitychange", () => {
  // Do not advance the replay by the time the window spent in the background.
  lastPlaybackFrameMs = undefined;
  lastInspectorRefreshMs = undefined;
});

function renderPlayerSnapshot(index: number, keepPlaybackClock = false, renderMap = true): void {
  const lastIndex = Math.max(0, currentPlayerSnapshots.length - 1);
  currentSnapshotIndex = Math.max(0, Math.min(index, lastIndex));
  lastRenderedSnapshotIndex = currentSnapshotIndex;
  const snapshot = currentPlayerSnapshots[currentSnapshotIndex];
  playerSnapshotSlider.value = String(currentSnapshotIndex);

  if (!keepPlaybackClock) {
    playbackElapsedSeconds = snapshot?.time_seconds ?? 0;
  }

  if (!snapshot) {
    playerSnapshotRows.replaceChildren();
    byId<HTMLSpanElement>("player-snapshot-time").textContent = "No player samples";
    byId<HTMLSpanElement>("player-snapshot-tick").textContent = "—";
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 11;
    cell.className = "empty-cell";
    cell.textContent = "No player controller / pawn samples were found in this replay.";
    row.append(cell);
    playerSnapshotRows.append(row);
    renderItemPurchaseTimeline(playbackElapsedSeconds);
    if (renderMap) renderPlayerMap(0, 0);
    updateReplayTimeline(0);
    updatePlaybackButton();
    return;
  }

  byId<HTMLSpanElement>("player-snapshot-time").textContent =
    "Match time " + formatReplayClock(snapshot.time_seconds);
  byId<HTMLSpanElement>("player-snapshot-tick").textContent =
    "Tick " + snapshot.tick.toLocaleString();

  if (playerSnapshotRows.rows[0]?.cells[0]?.classList.contains("empty-cell")) {
    playerSnapshotRows.replaceChildren();
  }
  for (let rowIndex = 0; rowIndex < snapshot.players.length; rowIndex += 1) {
    const player = snapshot.players[rowIndex];
    const row = playerSnapshotRows.rows[rowIndex] ?? playerSnapshotRows.insertRow();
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

    for (let cellIndex = 0; cellIndex < values.length; cellIndex += 1) {
      const cell = row.cells[cellIndex] ?? row.insertCell();
      setTextIfChanged(cell, values[cellIndex]);
    }
  }
  while (playerSnapshotRows.rows.length > snapshot.players.length) {
    playerSnapshotRows.deleteRow(-1);
  }

  renderItemPurchaseTimeline(playbackElapsedSeconds);
  if (renderMap) renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
  updateReplayTimeline(keepPlaybackClock ? playbackElapsedSeconds : snapshot.time_seconds);
  updatePlaybackButton();
}

function renderItemPurchaseTimeline(timeSeconds: number): void {
  const visibleEvents = currentItemPurchaseEvents.filter((event) =>
    event.time_seconds <= timeSeconds + 0.001 &&
    (itemPurchasePlayerSlotFilter === null || event.player_slot === itemPurchasePlayerSlotFilter),
  ).sort((a, b) => b.time_seconds - a.time_seconds);
  itemPurchaseCount.textContent = visibleEvents.length.toLocaleString();
  itemPurchaseRows.replaceChildren();
  if (visibleEvents.length === 0) {
    const row = itemPurchaseRows.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.className = "empty-cell";
    cell.textContent = timeSeconds <= 0
      ? "No shop changes recorded yet."
      : "No matching shop changes at this match time.";
    return;
  }

  for (const event of visibleEvents) {
    const row = itemPurchaseRows.insertRow();
    const timeCell = row.insertCell();
    timeCell.textContent = formatReplayClock(event.time_seconds);
    const playerCell = row.insertCell();
    playerCell.textContent = "Player " + (event.player_slot + 1);
    const itemCell = row.insertCell();
    itemCell.textContent = event.item_name || "Item #" + event.ability_id;
    const changeCell = row.insertCell();
    changeCell.textContent = event.change.replaceAll("_", " ");
  }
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
  currentItemPurchaseEvents = (report.item_purchase_events ?? [])
    .filter((event) => Number.isFinite(event.time_seconds) && event.time_seconds >= 0 &&
      Number.isInteger(event.player_slot) && event.player_slot >= 0 && event.player_slot < 12 &&
      Number.isInteger(event.ability_id) && event.ability_id > 0)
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
  const hasPlaybackControls = currentPlayerSnapshots.length > 0;
  mapPlaybackControls.hidden = !hasPlaybackControls;
  playerMapOverlay.classList.toggle("has-playback-controls", hasPlaybackControls);
  byId<HTMLSpanElement>("player-snapshot-count").textContent =
    currentPlayerSnapshots.length.toLocaleString();
  playToggle.disabled = currentPlayerSnapshots.length < 2;
  playbackSpeedSelect.disabled = currentPlayerSnapshots.length < 2;
  playerTrailLifetimeSlider.disabled = currentPlayerSnapshots.length < 1;
  playerTrailLifetimeSlider.value = String(playerTrailPercent);
  updatePlayerTrailLifetimeReadout();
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
  currentReplayPath = path;

  const inspectionId = ++nextInspectionId;
  activeInspectionId = inspectionId;
  playerSampleBatches.clear();
  mapObjectSampleBatches.clear();
  currentPlayerSnapshots = [];
  currentMapObjectSnapshots = [];
  currentDestroyedMapProps = [];
  resetReplayRenderCaches();
  currentDeathEvents = [];
  currentProjectileEvents = [];
  currentAbilityEvents = [];
  currentItemPurchaseEvents = [];
  itemPurchasePlayerSlotFilter = null;
  itemPurchasePlayerFilter.value = "all";
  renderItemPurchaseTimeline(0);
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
    resetReplayRenderCaches();
    currentDeathEvents = [];
    currentProjectileEvents = [];
    currentAbilityEvents = [];
    campTimerDataAvailable = false;
    replayElevationBaselineZ = null;
    currentReplayBuildNumber = "";
    currentReplayPath = "";
    const message = typeof error === "string" ? error : String(error);
    showError(message || "Replay inspection failed.");
  }
}

function clearReplay(): void {
  if (isBusy) return;

  stopPlayback();
  closePlayerFollowPanel(false);
  currentMapPlayerHitTargets = [];
  currentPlayerSnapshots = [];
  currentMapObjectSnapshots = [];
  currentDestroyedMapProps = [];
  currentDeathEvents = [];
  currentProjectileEvents = [];
  currentAbilityEvents = [];
  campTimerDataAvailable = false;
  replayElevationBaselineZ = null;
  currentReplayBuildNumber = "";
  currentReplayPath = "";
  playerSampleBatches.clear();
  mapObjectSampleBatches.clear();
  replaySampleChunkWaiter?.();
  currentSnapshotIndex = 0;
  resetReplayRenderCaches();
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
  mapPlaybackControls.hidden = true;
  playerMapOverlay.classList.remove("has-playback-controls");
  playerTrailLifetimeSlider.disabled = true;
  updatePlayerTrailLifetimeReadout();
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

playerMapCanvas.addEventListener("click", handlePlayerMapClick);
playerMapCanvas.addEventListener("pointermove", handlePlayerMapPointerMove);
playerMapCanvas.addEventListener("pointerleave", () => {
  playerMapCanvas.style.cursor = "default";
});

playerFollowCloseButton.addEventListener("click", () => closePlayerFollowPanel());
playerFollowCameraButton.addEventListener("click", () => {
  playerFollowCameraMode = playerFollowCameraMode === "shoulder" ? "eye" : "shoulder";
  setTextIfChanged(playerFollowCameraButton, `Camera: ${playerFollowCameraMode}`);
  renderPlayerPerspective(playbackElapsedSeconds);
});
playerFollowExpandButton.addEventListener("click", togglePlayerFollowExpanded);
playerFollowMinimizeButton.addEventListener("click", togglePlayerFollowMinimized);
playerFollowHeader.addEventListener("pointerdown", beginPlayerFollowPanelDrag);
playerFollowHeader.addEventListener("pointermove", movePlayerFollowPanelDrag);
playerFollowHeader.addEventListener("pointerup", endPlayerFollowPanelDrag);
playerFollowHeader.addEventListener("pointercancel", endPlayerFollowPanelDrag);
playerFollowHeader.addEventListener("lostpointercapture", () => {
  playerFollowPanelDragPointer = null;
});

playerSnapshotSlider.addEventListener("input", () => {
  stopPlayback();
  renderPlayerSnapshot(Number(playerSnapshotSlider.value));
});

itemPurchasePlayerFilter.addEventListener("change", () => {
  const selectedValue = itemPurchasePlayerFilter.value;
  itemPurchasePlayerSlotFilter = selectedValue === "all" ? null : Number(selectedValue);
  renderItemPurchaseTimeline(playbackElapsedSeconds);
});

playerTrailLifetimeSlider.value = String(playerTrailPercent);
playerTrailLifetimeSlider.addEventListener("input", () => {
  playerTrailPercent = Math.max(0, Math.min(100, Number(playerTrailLifetimeSlider.value) || 0));
  try {
    window.localStorage.setItem(PLAYER_TRAIL_PREFERENCE_KEY, String(playerTrailPercent));
  } catch {
    // Keep the current preference for this session if storage is unavailable.
  }
  invalidatePlayerTrailCache();
  updatePlayerTrailLifetimeReadout();
  if (!playerMapCanvas.hidden) renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
});
updatePlayerTrailLifetimeReadout();

playToggle.addEventListener("click", () => {
  if (isPlaying) {
    stopPlayback(true);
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
  canvasSizes.delete(playerMapCanvas);
  canvasSizes.delete(playerFollowCanvas);
  window.requestAnimationFrame(() => renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds));
});

mapRetryButton.addEventListener("click", () => {
  void loadDeadlockMapAssets();
});

window.addEventListener("resize", () => {
  canvasSizes.delete(playerMapCanvas);
  canvasSizes.delete(playerFollowCanvas);
  if (!playerMapCanvas.hidden) renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
  if (!playerFollowPanel.hidden && playerFollowPanel.style.left !== "") {
    setPlayerFollowPanelPosition(playerFollowPanel.offsetLeft, playerFollowPanel.offsetTop);
  }
});

if (typeof ResizeObserver !== "undefined") {
  let resizeFrame: number | undefined;
  const canvasObserver = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      const canvas = entry.target as HTMLCanvasElement;
      const { width, height } = entry.contentRect;
      const previous = canvasSizes.get(canvas);
      if (width <= 0 || height <= 0) {
        canvasSizes.delete(canvas);
      } else {
        canvasSizes.set(canvas, { width, height });
        if (!previous || previous.width !== width || previous.height !== height) changed = true;
      }
    }
    if (changed && !isPlaying && !playerMapCanvas.hidden && resizeFrame === undefined) {
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = undefined;
        renderPlayerMap(currentSnapshotIndex, playbackElapsedSeconds);
      });
    }
  });
  canvasObserver.observe(playerMapCanvas);
  canvasObserver.observe(playerFollowCanvas);
}

byId<HTMLButtonElement>("how-to-load").addEventListener("click", () => {
  helpDialog.showModal();
});

byId<HTMLButtonElement>("close-help").addEventListener("click", () => {
  helpDialog.close();
});

byId<HTMLButtonElement>("clear-replay").addEventListener("click", clearReplay);
appUpdateButton.addEventListener("click", () => { void checkForAfterlockUpdate(); });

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

