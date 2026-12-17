export interface TimedReplaySnapshot { time_seconds: number }
export function findSnapshotIndexAtOrBefore(snapshots: readonly TimedReplaySnapshot[], timeSeconds: number): number;
