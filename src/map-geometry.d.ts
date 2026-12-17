export interface MapViewport { x: number; y: number; width: number; height: number }
export interface MapFraction { left: number; top: number }
export interface MapPoint { x: number; y: number }
export function worldToMapFraction(x: number, y: number, radius: number): MapFraction;
export function fitImageContain(imageWidth: number, imageHeight: number, viewportWidth: number, viewportHeight: number): MapViewport | null;
export function projectWorldPosition(x: number, y: number, radius: number, viewport: MapViewport | null): MapPoint | null;
