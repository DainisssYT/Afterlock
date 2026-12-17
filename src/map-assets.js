const TRUSTED_MAP_IMAGE_HOST = "assets-bucket.deadlock-api.com";

export function getTrustedMapImageUrl(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" ||
        url.hostname !== TRUSTED_MAP_IMAGE_HOST ||
        (url.port !== "" && url.port !== "443") ||
        url.username !== "" || url.password !== "") return null;
    return url.href;
  } catch {
    return null;
  }
}

export function buildMapEndpointUrl(apiBase, clientVersion) {
  const url = new URL(apiBase.replace(/\/+$/, "") + "/map");
  if (clientVersion !== null && clientVersion !== undefined) {
    if (!Number.isSafeInteger(clientVersion) || clientVersion <= 0) {
      throw new RangeError("Map client version must be a positive safe integer.");
    }
    url.searchParams.set("client_version", String(clientVersion));
  }
  return url.toString();
}

export function isCurrentMapLoad(loadGeneration, currentGeneration) {
  return Number.isSafeInteger(loadGeneration) &&
    Number.isSafeInteger(currentGeneration) &&
    loadGeneration === currentGeneration;
}
