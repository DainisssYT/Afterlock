export function getMapRenderPixelRatio(width, height, devicePixelRatio = 1, maximum = 2, maxPixels = 4_000_000) {
  if (![width, height, devicePixelRatio, maximum, maxPixels].every(Number.isFinite) ||
      width <= 0 || height <= 0 || devicePixelRatio <= 0 || maximum <= 0 || maxPixels <= 0) return 1;
  // Allow sub-1x backing resolutions on very large displays so the pixel budget
  // remains effective instead of silently exceeding it at 4K and above.
  return Math.min(devicePixelRatio, maximum, Math.sqrt(maxPixels / (width * height)));
}

export function worldToMapFraction(x, y, radius) {
  if (![x, y, radius].every(Number.isFinite) || radius <= 0) {
    throw new RangeError("Coordinates must be finite and radius must be positive.");
  }
  return {
    left: (x + radius) / (2 * radius),
    top: (radius - y) / (2 * radius),
  };
}

export function fitImageContain(imageWidth, imageHeight, viewportWidth, viewportHeight) {
  if (![imageWidth, imageHeight, viewportWidth, viewportHeight].every(Number.isFinite) ||
      imageWidth <= 0 || imageHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) return null;
  const scale = Math.min(viewportWidth / imageWidth, viewportHeight / imageHeight);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return { x: (viewportWidth - width) / 2, y: (viewportHeight - height) / 2, width, height };
}

export function projectWorldPosition(x, y, radius, viewport) {
  if (!viewport ||
      ![viewport.x, viewport.y, viewport.width, viewport.height].every(Number.isFinite) ||
      viewport.width <= 0 || viewport.height <= 0) return null;
  const normalized = worldToMapFraction(x, y, radius);
  if (normalized.left < 0 || normalized.left > 1 ||
      normalized.top < 0 || normalized.top > 1) return null;
  return {
    x: viewport.x + normalized.left * viewport.width,
    y: viewport.y + normalized.top * viewport.height,
  };
}
