import "./style.css";

import { invoke } from "@tauri-apps/api/core";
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

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Required UI element #${id} was not found.`);
  }
  return element as T;
};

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

byId<HTMLImageElement>("info-icon").src = infoIcon;
byId<HTMLImageElement>("route-icon").src = routeIcon;

let isBusy = false;
let currentPlayerSnapshots: PlayerSnapshot[] = [];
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
  isBusy = true;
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

function renderPlayerSnapshot(index: number): void {
  const snapshot = currentPlayerSnapshots[index];
  playerSnapshotRows.replaceChildren();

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
    return;
  }

  byId<HTMLSpanElement>("player-snapshot-time").textContent =
    "Match time " + formatSampleValue(snapshot.time_seconds, 1) + "s";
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
  playerSnapshotSlider.min = "0";
  playerSnapshotSlider.max = String(Math.max(0, currentPlayerSnapshots.length - 1));
  playerSnapshotSlider.value = "0";
  playerSnapshotSlider.disabled = currentPlayerSnapshots.length === 0;
  byId<HTMLSpanElement>("player-snapshot-count").textContent =
    currentPlayerSnapshots.length.toLocaleString();
  renderPlayerSnapshot(0);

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

  currentPlayerSnapshots = [];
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
  renderPlayerSnapshot(Number(playerSnapshotSlider.value));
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
