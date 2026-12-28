import { artworkOf, loadArtwork, type ArtworkKind } from "./artwork";

/** Convert existing TV artwork to a small JPEG, never returning its original URL. */
export async function bridgeArtwork(url: string, kind: ArtworkKind): Promise<string | null> {
  const request = { url, kind, width: 240, height: 240, fit: "contain" as const };
  const entry = artworkOf(request) ?? await loadArtwork({ ...request, eager: false });
  if (!entry || !entry.bitmap.width || !entry.bitmap.height) return null;
  const canvas = document.createElement("canvas");
  try {
    const ratio = Math.min(1, 240 / Math.max(entry.bitmap.width, entry.bitmap.height));
    canvas.width = Math.max(1, Math.round(entry.bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(entry.bitmap.height * ratio));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(entry.bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.7, 0.5, 0.35]) {
      const data = canvas.toDataURL("image/jpeg", quality);
      const prefix = "data:image/jpeg;base64,";
      if (data.startsWith(prefix) && data.length < 58000) return data.slice(prefix.length);
    }
    return null;
  } finally { canvas.width = 0; canvas.height = 0; }
}
