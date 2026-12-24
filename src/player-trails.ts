import { findSnapshotIndexAtOrBefore, playerTrailSegments } from "./replay-playback.js";

type Sample = { slot: number; x: number | null; y: number | null; is_stale: boolean };
type Snapshot = { time_seconds: number; players: Sample[] };
type Viewport = { x: number; y: number; width: number; height: number };
const BLOCK = 64;

export class PlayerTrails {
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private snapshots: Snapshot[] | null = null;
  private key = "";
  private firstBlock = -1;
  private nextBlock = -1;
  private blocks = new Map<number, Map<number, Path2D>>();

  reset(): void {
    this.snapshots = null;
    this.key = "";
    this.firstBlock = this.nextBlock = -1;
    this.blocks.clear();
    this.canvas = this.context = null;
  }

  // The raster contains complete blocks only. The two boundary blocks are
  // drawn at the exact replay times, so a moving lifetime never clears the
  // raster every frame and seeking cannot connect unrelated positions.
  draw(target: CanvasRenderingContext2D, snapshots: Snapshot[], time: number, lifetime: number,
    radius: number, view: Viewport, width: number, height: number, ratio: number,
    colours: string[]): boolean {
    if (!snapshots.length || lifetime <= 0 || radius <= 0) return false;
    const key = [width, height, ratio, radius, view.x, view.y, view.width, view.height].join(":");
    if (this.snapshots !== snapshots || this.key !== key) {
      this.reset();
      this.snapshots = snapshots;
      this.key = key;
      this.canvas = document.createElement("canvas");
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
      this.context = this.canvas.getContext("2d");
    }
    const ctx = this.context;
    if (!ctx || !this.canvas) return false;
    const start = Math.max(0, time - lifetime);
    const last = Math.max(0, findSnapshotIndexAtOrBefore(snapshots, time));
    const initial = Math.max(0, findSnapshotIndexAtOrBefore(snapshots, start));
    const first = Math.floor(initial / BLOCK) + 1;
    const end = Math.floor(last / BLOCK);
    const paths = (from: number, to: number, startTime: number, endTime: number): Map<number, Path2D> => {
      const result = new Map<number, Path2D>();
      for (const line of playerTrailSegments(snapshots, from, to, startTime, endTime, radius, view)) {
        let path = result.get(line.slot);
        if (!path) { path = new Path2D(); result.set(line.slot, path); }
        path.moveTo(line.from.x, line.from.y);
        path.lineTo(line.to.x, line.to.y);
      }
      return result;
    };
    const paint = (context: CanvasRenderingContext2D, items: Map<number, Path2D>): void => {
      context.globalAlpha = 0.38;
      context.lineWidth = 2.2;
      context.lineCap = "round";
      context.lineJoin = "round";
      for (const [slot, path] of items) {
        context.strokeStyle = colours[slot % colours.length];
        context.stroke(path);
      }
      context.globalAlpha = 1;
    };
    if (first >= end) {
      this.firstBlock = this.nextBlock = -1;
      paint(target, paths(initial, Math.min(last + 1, snapshots.length - 1), start, time));
      return false;
    }
    if (this.firstBlock !== first || this.nextBlock > end) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.firstBlock = this.nextBlock = first;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const deadline = performance.now() + 4;
    while (this.nextBlock < end) {
      const block = this.nextBlock;
      let items = this.blocks.get(block);
      if (!items) {
        items = paths(block * BLOCK, (block + 1) * BLOCK, -Infinity, Infinity);
        this.blocks.set(block, items);
        if (this.blocks.size > 512) this.blocks.delete(this.blocks.keys().next().value as number);
      }
      paint(ctx, items);
      this.nextBlock++;
      if (performance.now() >= deadline) break;
    }
    target.drawImage(this.canvas, 0, 0, width, height);
    paint(target, paths(initial, first * BLOCK, start, snapshots[first * BLOCK].time_seconds));
    paint(target, paths(end * BLOCK, Math.min(last + 1, snapshots.length - 1),
      snapshots[end * BLOCK].time_seconds, time));
    return this.nextBlock < end;
  }
}
