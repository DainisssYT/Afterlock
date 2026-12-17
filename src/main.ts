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

interface ReplayPreflightReport {
  file_name: string;
  map_name: string;
  build_number: string;
  duration_seconds: string;
  snapshots_scanned: number;
  game_event_count: number;
  entity_classes: ClassCountRow[];
  event_kinds: CountRow[];
  parse_duration_ms: number;
  notes: string;
}

interface ReplayProgress {
  snapshots_scanned: number;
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

byId<HTMLImageElement>("info-icon").src = infoIcon;
byId<HTMLImageElement>("route-icon").src = routeIcon;

let isBusy = false;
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
  analysisProgress.textContent = "Reading replay metadata and streaming entity snapshots…";
  matchContext.textContent = "ANALYSING REPLAY";
  clearButton.disabled = true;
  setStatus("The replay is being inspected locally.");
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

function renderReport(report: ReplayPreflightReport): void {
  isBusy = false;
  analysisState.hidden = true;
  dropState.hidden = true;
  results.hidden = false;
  clearButton.disabled = false;
  matchContext.textContent = "REPLAY SCAN COMPLETE";
  setStatus(
    `Scanned in ${(report.parse_duration_ms / 1000).toFixed(1)}s. Field-level validation is still pending.`,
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

  addTableRows(
    byId<HTMLTableSectionElement>("entity-class-rows"),
    report.entity_classes.map((item) => ({
      name: item.name,
      count: item.peak_instances,
    })),
    "No entity classes were observed.",
  );

  addTableRows(
    byId<HTMLTableSectionElement>("game-event-rows"),
    report.event_kinds,
    "No game events were reported by the parser.",
  );

  const metadataState = document.querySelector<HTMLElement>("#check-metadata .state");
  if (metadataState) {
    metadataState.textContent = "PARSED";
    metadataState.className = "state state-parsed";
  }

  byId<HTMLParagraphElement>("report-note").textContent = report.notes;
  byId<HTMLSpanElement>("result-status").textContent = "SCAN COMPLETE";
}

async function inspectReplay(path: string): Promise<void> {
  if (isBusy) {
    showToast("A replay is already being inspected.");
    return;
  }

  const fileName = path.split(/[\\/]/).pop() || "replay";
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

  results.hidden = true;
  analysisState.hidden = true;
  dropState.hidden = false;
  clearButton.disabled = true;
  matchContext.textContent = "NO REPLAY LOADED";
  setStatus("Waiting for a replay file.");
  byId<HTMLTableSectionElement>("entity-class-rows").replaceChildren();
  byId<HTMLTableSectionElement>("game-event-rows").replaceChildren();

  const metadataState = document.querySelector<HTMLElement>("#check-metadata .state");
  if (metadataState) {
    metadataState.textContent = "WAITING";
    metadataState.className = "state state-waiting";
  }
}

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
        `Scanned ${event.payload.snapshots_scanned.toLocaleString()} parser snapshots…`;
    }
  });
} else {
  setStatus("Run the desktop app to inspect local replay files.");
}
