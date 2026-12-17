import "./style.css";

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import infoIcon from "../assets/icons/tabler/info-circle.svg?url";
import routeIcon from "../assets/icons/tabler/route.svg?url";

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
  team_num: number | null;
  hero_id: number | null;
  x: number | null;
  y: number | null;
  health: number | null;
  max_health: number | null;
  life_state: number | null;
  current_souls: number | null;
  spent_souls: number | null;
}

interface PlayerSnapshot {
  tick: number;
  time_seconds: number;
  players: PlayerSample[];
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
  player_snapshots: PlayerSnapshot[];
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
let currentSnapshotIndex = 0;
let mapTeamOrder: number[] = [];
let currentReplayMapName = "";
let deadlockMapRadius = 0;
let deadlockMapAssetVersion: number | null = null;
let deadlockMapAssetsReady = false;
let deadlockMapAssetsPromise: Promise<void> | null = null;

const DEADLOCK_ASSET_API = "https://api.deadlock-api.com/v1/assets";
let isPlaying = false;
let playbackFrameHandle: number | undefined;
let lastPlaybackFrameMs: number | undefined;
let playbackElapsedSeconds = 0;
let playbackSpeed = 1;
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
  currentReplayMapName = "";
  playerMapArt.hidden = true;
  playerMapCanvas.hidden = true;
  playerMapOverlay.hidden = true;
  mapLoadMessage.hidden = true;
  dropState.hidden = true;
  results.hidden = true;
  analysisState.hidden = false;
  byId<HTMLHeadingElement>("analysis-title").textContent = `Inspecting ${fileName}`;
  analysisProgress.textContent = "Reading replay metadata, events and one-second player snapshots…";
  matchContext.textContent = "ANALYSING REPLAY";
  clearButton.disabled = true;
  setStatus("The replay is being inspected locally. Anonymous player samples stay on this computer.");
}

function showError(message: string): void {
  isBusy = false;
  stopPlayback();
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
}


function worldToMapFraction(x: number, y: number, radius: number): { left: number; top: number } {
  return { left: (x + radius) / (2 * radius), top: (radius - y) / (2 * radius) };
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Map service returned HTTP " + response.status + ".");
  return await response.json() as T;
}

function trustedMapImageUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "assets-bucket.deadlock-api.com"
      ? url.href : null;
  } catch {
    return null;
  }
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

function updateMapArtLayout(canvasWidth: number, canvasHeight: number): { x: number; y: number; width: number; height: number } | null {
  const imageWidth = playerMapBaseImage.naturalWidth;
  const imageHeight = playerMapBaseImage.naturalHeight;
  if (imageWidth <= 0 || imageHeight <= 0) return null;
  const scale = Math.min(canvasWidth / imageWidth, canvasHeight / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const x = (canvasWidth - width) / 2;
  const y = (canvasHeight - height) / 2;
  playerMapArt.style.left = x + "px";
  playerMapArt.style.top = y + "px";
  playerMapArt.style.width = width + "px";
  playerMapArt.style.height = height + "px";
  return { x, y, width, height };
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
  if (currentReplayMapName.toLowerCase() !== "start") {
    showMapLoadError(new Error("No matching top-down asset set is configured for replay map '" + currentReplayMapName + "'."));
    return;
  }

  if (deadlockMapAssetsReady) {
    playerMapArt.hidden = false;
    playerMapCanvas.hidden = false;
    mapLoadMessage.hidden = true;
    mapPreviewBadge.textContent = "TOP-DOWN GAME MAP";
    const versionLabel = deadlockMapAssetVersion === null ? "latest" : String(deadlockMapAssetVersion);
    mapSourceText.textContent = "Deadlock game-file map assets v" + versionLabel +
      " via Deadlock API. Player X/Y uses the game's minimap transform; the replay build is shown separately.";
    renderPlayerMap(currentSnapshotIndex);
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
      if (Array.isArray(versions)) {
        const valid = versions.filter((version) => Number.isSafeInteger(version) && version > 0)
          .sort((a, b) => a - b);
        clientVersion = valid.length > 0 ? valid[valid.length - 1] : null;
      }
    } catch {
      // The map endpoint defaults to its latest available version.
    }

    const mapUrl = DEADLOCK_ASSET_API + "/map" +
      (clientVersion === null ? "" : "?client_version=" + clientVersion);
    const data = await fetchJson<DeadlockMapResponse>(mapUrl);
    const radius = Number(data.radius);
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new Error("The map service returned an invalid minimap radius.");
    }

    const images = data.images;
    const baseUrl = trustedMapImageUrl(images?.mid) ?? trustedMapImageUrl(images?.minimap);
    if (!baseUrl) throw new Error("The map service did not provide a trusted top-down map layer.");

    await loadMapImage(playerMapBaseImage, baseUrl);
    await Promise.all([
      loadMapImage(playerMapTunnelsImage, trustedMapImageUrl(images?.mid_tunnels)).catch(() => undefined),
      loadMapImage(playerMapRatTunnelsImage, trustedMapImageUrl(images?.rat_tunnels)).catch(() => undefined),
    ]);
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
    playerMapArt.hidden = false;
    playerMapCanvas.hidden = false;
    mapLoadMessage.hidden = true;
    mapPreviewBadge.textContent = "TOP-DOWN GAME MAP";
    const versionLabel = clientVersion === null ? "latest" : String(clientVersion);
    mapSourceText.textContent = "Deadlock game-file map assets v" + versionLabel +
      " via Deadlock API. Player X/Y uses the game's minimap transform; the replay build is shown separately.";
    renderPlayerMap(currentSnapshotIndex);
  })().catch(showMapLoadError).finally(() => {
    deadlockMapAssetsPromise = null;
  });
  return deadlockMapAssetsPromise;
}

function renderPlayerMap(index: number): void {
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

  const project = (x: number, y: number): { x: number; y: number } | null => {
    const normalized = worldToMapFraction(x, y, deadlockMapRadius);
    if (normalized.left < 0 || normalized.left > 1 || normalized.top < 0 || normalized.top > 1) return null;
    return {
      x: viewport.x + normalized.left * viewport.width,
      y: viewport.y + normalized.top * viewport.height,
    };
  };

  const visiblePlayers = snapshot
    ? snapshot.players.filter((player) => hasWorldPosition(player) && project(player.x as number, player.y as number) !== null)
    : [];
  mapPositionCount.textContent = visiblePlayers.length + " / 12 positions";

  context.save();
  context.beginPath();
  context.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  context.clip();

  const trails = new Map<number, Array<{ x: number; y: number; time: number }>>();
  for (let snapshotIndex = 0; snapshotIndex <= index; snapshotIndex += 1) {
    const sample = currentPlayerSnapshots[snapshotIndex];
    for (const player of sample.players) {
      if (!hasWorldPosition(player) || !project(player.x as number, player.y as number)) continue;
      const trail = trails.get(player.slot) ?? [];
      trail.push({ x: player.x as number, y: player.y as number, time: sample.time_seconds });
      trails.set(player.slot, trail);
    }
  }

  for (const [slot, points] of trails) {
    if (points.length < 2) continue;
    context.strokeStyle = PLAYER_COLOURS[slot % PLAYER_COLOURS.length];
    context.globalAlpha = 0.38;
    context.lineWidth = 2.2;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    let penDown = false;
    let previousTime = 0;
    for (const point of points) {
      const projected = project(point.x, point.y);
      if (!projected) { penDown = false; continue; }
      if (!penDown || point.time - previousTime > 3.5) context.moveTo(projected.x, projected.y);
      else context.lineTo(projected.x, projected.y);
      penDown = true;
      previousTime = point.time;
    }
    context.stroke();
    context.globalAlpha = 1;
  }

  const currentPlayers = snapshot?.players.filter((player) =>
    hasWorldPosition(player) && project(player.x as number, player.y as number) !== null,
  ) ?? [];
  const teamShape = (teamNumber: number | null): number =>
    teamNumber === null ? -1 : mapTeamOrder.indexOf(teamNumber);

  for (const player of currentPlayers) {
    const point = project(player.x as number, player.y as number);
    if (!point) continue;
    const colour = PLAYER_COLOURS[player.slot % PLAYER_COLOURS.length];
    const shape = teamShape(player.team_num);
    context.save();
    context.translate(point.x, point.y);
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

  const width = rect.width;
  const height = rect.height;
  context.clearRect(0, 0, width, height);

  const background = context.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, "#111b25");
  background.addColorStop(1, "#0e151d");
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);

  const snapshot = currentPlayerSnapshots[index];
  const visiblePlayers = snapshot
    ? snapshot.players.filter(hasWorldPosition)
    : [];
  mapPositionCount.textContent = visiblePlayers.length + " / 12 positions";

  if (!playerMapBounds) {
    context.fillStyle = "#94a4b3";
    context.font = "600 14px Inter, sans-serif";
    context.textAlign = "center";
    context.fillText(
      "No decoded player coordinates in this replay",
      width / 2,
      height / 2,
    );
    return;
  }

  const bounds = playerMapBounds;
  const spanX = Math.max(bounds.maxX - bounds.minX, 1);
  const spanY = Math.max(bounds.maxY - bounds.minY, 1);
  const padding = { left: 66, right: 28, top: 62, bottom: 56 };
  const plotWidth = Math.max(width - padding.left - padding.right, 20);
  const plotHeight = Math.max(height - padding.top - padding.bottom, 20);
  const scale = Math.min(plotWidth / spanX, plotHeight / spanY);
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  const plotCenterX = padding.left + plotWidth / 2;
  const plotCenterY = padding.top + plotHeight / 2;

  const project = (x: number, y: number): { x: number; y: number } => ({
    x: plotCenterX + (x - centerX) * scale,
    y: plotCenterY - (y - centerY) * scale,
  });

  // Coordinate grid and numeric ticks use the replay's raw world units.
  const xStep = niceGridStep(spanX);
  const yStep = niceGridStep(spanY);
  context.lineWidth = 1;
  context.font = "10px Inter, sans-serif";
  context.fillStyle = "#718293";

  for (let x = Math.ceil(bounds.minX / xStep) * xStep; x <= bounds.maxX; x += xStep) {
    const point = project(x, centerY);
    context.strokeStyle = "#263542";
    context.beginPath();
    context.moveTo(point.x, padding.top);
    context.lineTo(point.x, height - padding.bottom);
    context.stroke();
    context.textAlign = "center";
    context.fillText(Math.round(x).toLocaleString(), point.x, height - 31);
  }

  for (let y = Math.ceil(bounds.minY / yStep) * yStep; y <= bounds.maxY; y += yStep) {
    const point = project(centerX, y);
    context.strokeStyle = "#263542";
    context.beginPath();
    context.moveTo(padding.left, point.y);
    context.lineTo(width - padding.right, point.y);
    context.stroke();
    context.textAlign = "right";
    context.fillText(Math.round(y).toLocaleString(), padding.left - 10, point.y + 3);
  }

  context.fillStyle = "#8294a5";
  context.font = "700 9px Inter, sans-serif";
  context.textAlign = "left";
  context.fillText("WORLD Y ↑", 18, 30);
  context.textAlign = "right";
  context.fillText("WORLD X →", width - 18, height - 12);

  // Draw only the path up to the selected time; future movement is not shown.
  const trails = new Map<number, Array<{ x: number; y: number; time: number }>>();
  for (let snapshotIndex = 0; snapshotIndex <= index; snapshotIndex += 1) {
    const sample = currentPlayerSnapshots[snapshotIndex];
    for (const player of sample.players) {
      if (!hasWorldPosition(player)) continue;
      const trail = trails.get(player.slot) ?? [];
      trail.push({
        x: player.x as number,
        y: player.y as number,
        time: sample.time_seconds,
      });
      trails.set(player.slot, trail);
    }
  }

  for (const [slot, points] of trails) {
    if (points.length < 2) continue;
    context.strokeStyle = PLAYER_COLOURS[slot % PLAYER_COLOURS.length];
    context.globalAlpha = 0.4;
    context.lineWidth = 2;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    let penDown = false;
    let previousTime = 0;

    for (const point of points) {
      const projected = project(point.x, point.y);
      if (!penDown || point.time - previousTime > 3.5) {
        context.moveTo(projected.x, projected.y);
      } else {
        context.lineTo(projected.x, projected.y);
      }
      penDown = true;
      previousTime = point.time;
    }
    context.stroke();
    context.globalAlpha = 1;
  }

  const currentPlayers = snapshot?.players.filter(hasWorldPosition) ?? [];
  const teamShape = (teamNumber: number | null): number =>
    teamNumber === null ? -1 : mapTeamOrder.indexOf(teamNumber);

  for (const player of currentPlayers) {
    const point = project(player.x as number, player.y as number);
    const colour = PLAYER_COLOURS[player.slot % PLAYER_COLOURS.length];
    const shape = teamShape(player.team_num);
    context.save();
    context.translate(point.x, point.y);
    context.shadowColor = colour;
    context.shadowBlur = 13;
    context.fillStyle = colour;
    context.strokeStyle = "#081018";
    context.lineWidth = 2.5;
    context.beginPath();

    if (shape === 1) {
      context.moveTo(0, -9);
      context.lineTo(9, 0);
      context.lineTo(0, 9);
      context.lineTo(-9, 0);
      context.closePath();
    } else if (shape > 1) {
      context.moveTo(0, -10);
      context.lineTo(9, 8);
      context.lineTo(-9, 8);
      context.closePath();
    } else {
      context.arc(0, 0, 7.5, 0, Math.PI * 2);
    }

    context.fill();
    context.shadowBlur = 0;
    context.stroke();
    context.fillStyle = "#E8EDF2";
    context.font = "700 11px Inter, sans-serif";
    context.textAlign = "left";
    context.fillText("P" + (player.slot + 1), 12, -9);
    context.restore();
  }

  if (currentPlayers.length === 0) {
    context.fillStyle = "rgba(12, 19, 27, 0.78)";
    context.fillRect(padding.left + 12, padding.top + 12, 264, 44);
    context.fillStyle = "#9aa9b7";
    context.font = "600 11px Inter, sans-serif";
    context.textAlign = "left";
    context.fillText("No active player coordinates at this timestamp", padding.left + 24, padding.top + 39);
  }
}

function updateReplayTimeline(index: number): void {
  const total = currentPlayerSnapshots.length;
  const snapshot = total > 0 ? currentPlayerSnapshots[index] : undefined;
  const finalTime = total > 0 ? currentPlayerSnapshots[total - 1].time_seconds : 0;
  const currentTime = snapshot?.time_seconds ?? 0;
  const progress = total > 1 ? (index / (total - 1)) * 100 : 0;

  if (timelineFill) timelineFill.style.width = progress + "%";
  replayTimelineTime.textContent =
    formatReplayClock(currentTime) + " / " + formatReplayClock(finalTime);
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
    playbackElapsedSeconds += elapsed * playbackSpeed;
    lastPlaybackFrameMs = nowMs;
  }

  let nextIndex = currentSnapshotIndex;
  while (
    nextIndex + 1 < currentPlayerSnapshots.length &&
    currentPlayerSnapshots[nextIndex + 1].time_seconds <= playbackElapsedSeconds
  ) {
    nextIndex += 1;
  }

  if (nextIndex !== currentSnapshotIndex) {
    renderPlayerSnapshot(nextIndex, true);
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
  playbackElapsedSeconds =
    currentPlayerSnapshots[currentSnapshotIndex]?.time_seconds ?? 0;
  lastPlaybackFrameMs = undefined;
  updatePlaybackButton();
  playbackFrameHandle = window.requestAnimationFrame(advancePlaybackFrame);
}

function renderPlayerSnapshot(index: number, keepPlaybackClock = false): void {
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
    cell.colSpan = 10;
    cell.className = "empty-cell";
    cell.textContent = "No player controller / pawn samples were found in this replay.";
    row.append(cell);
    playerSnapshotRows.append(row);
    renderPlayerMap(0);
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
      "Player " + (player.slot + 1),
      formatSampleValue(player.team_num),
      formatSampleValue(player.hero_id),
      formatSampleValue(player.x, 1),
      formatSampleValue(player.y, 1),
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

  renderPlayerMap(currentSnapshotIndex);
  updateReplayTimeline(currentSnapshotIndex);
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
      report.player_snapshots.length.toLocaleString() + " player snapshots and " +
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

  currentPlayerSnapshots = report.player_snapshots;
  currentSnapshotIndex = 0;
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
      " parser ticks. Player samples are approximately once per second using the demo tick interval. " +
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

  try {
    const report = await invoke<ReplayPreflightReport>("inspect_replay", { path });
    renderReport(report);
  } catch (error) {
    const message = typeof error === "string" ? error : String(error);
    showError(message || "Replay inspection failed.");
  }
}

function clearReplay(): void {
  if (isBusy) return;

  stopPlayback();
  currentPlayerSnapshots = [];
  currentSnapshotIndex = 0;
  currentReplayMapName = "";
  mapTeamOrder = [];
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

mapRetryButton.addEventListener("click", () => {
  void loadDeadlockMapAssets();
});

window.addEventListener("resize", () => {
  if (!playerMapCanvas.hidden) renderPlayerMap(currentSnapshotIndex);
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
