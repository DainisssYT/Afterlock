export function findSnapshotIndexAtOrBefore(snapshots, timeSeconds) {
  if (!Array.isArray(snapshots) || snapshots.length === 0 || !Number.isFinite(timeSeconds)) return -1;
  let low = 0;
  let high = snapshots.length - 1;
  let result = -1;
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const snapshotTime = snapshots[middle]?.time_seconds;
    if (!Number.isFinite(snapshotTime)) {
      throw new TypeError("Every replay snapshot must have a finite time_seconds value.");
    }
    if (snapshotTime <= timeSeconds) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return result;
}
