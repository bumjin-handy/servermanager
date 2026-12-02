export type OverlayKind = "files" | "logViewer" | "config" | "ai" | "logCollect";

export function openOverlay<T extends { overlay: OverlayKind | null }>(ws: T, kind: OverlayKind): T {
  return ws.overlay === kind ? ws : { ...ws, overlay: kind };
}

export function toggleOverlay<T extends { overlay: OverlayKind | null }>(ws: T, kind: OverlayKind): T {
  return { ...ws, overlay: ws.overlay === kind ? null : kind };
}

/** Clears the overlay only if it is `kind`; other overlays are kept. */
export function closeOverlay(current: OverlayKind | null, kind: OverlayKind): OverlayKind | null {
  return current === kind ? null : current;
}

export const closeFiles = (current: OverlayKind | null) => closeOverlay(current, "files");
