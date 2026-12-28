import type { VodPlaybackRequest } from "../screens/VodScreen";
import { useLibrary, type LibraryKind } from "../stores/library";
import { useLineup } from "../stores/lineup";
import { useSettings } from "../stores/settings";
import { usePersonal } from "../stores/personal";
import type { Channel } from "../types";
import { availableContentModes } from "./contentSections";
import { resolveLocale } from "./locale";

type RecordRef =
  | { kind: "live-list" | "movie-list" | "series-list"; offset: number; category?: string }
  | { kind: "channel"; id: string }
  | { kind: "movie" | "series"; key: string }
  | { kind: "episodes"; key: string; offset: number; season?: number | "unassigned" }
  | { kind: "episode"; key: string; seriesKey: string };

export type BridgeSelection = { kind: "channel"; channel: Channel } | { kind: "vod"; request: VodPlaybackRequest };
type Row = { id: string; title: string; kind: "folder" | "channel" | "movie" | "series" | "episode"; image?: string };
const PAGE = 20;
const title = (name: string) => name.slice(0, 100);
const playable = (episode: { episodeId?: string; directSourceFingerprint?: string }) => !!episode.episodeId || !!episode.directSourceFingerprint;

export class BridgeCatalogue {
  private scope = "";
  private serial = 0;
  private session = `${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;
  private handles = new Map<string, RecordRef>();
  private images = new Map<string, { url: string; kind: "logo" | "poster"; key: string }>();

  private label(en: string, it: string) { return resolveLocale(useSettings.getState().locale) === "it" ? it : en; }

  reset() { this.handles.clear(); this.images.clear(); }

  image(id: string) { this.sync(); return this.images.get(id); }

  private owner() {
    const playlist = useSettings.getState().activePlaylist();
    return playlist ? `${playlist.id}:${playlist.sourceVersion}` : "";
  }

  private sync() {
    const owner = this.owner();
    if (owner !== this.scope) {
      this.scope = owner;
      this.reset();
    }
    return owner;
  }

  private row(name: string, kind: Row["kind"], ref: RecordRef, logo?: string): Row {
    if (this.serial >= 9999) {
      this.reset();
      this.session = `${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;
      this.serial = 0;
    }
    const id = `${this.session}${String(++this.serial).padStart(4, "0")}`;
    this.handles.set(id, ref);
    if (this.handles.size > 2000) {
      const oldest = this.handles.keys().next().value;
      if (oldest !== undefined) { this.handles.delete(oldest); this.images.delete(oldest); }
    }
    if (logo) {
      // Stable cache identity only; neither provider IDs nor artwork URLs leave the TV.
      const source = JSON.stringify([this.scope, ref, logo]);
      let a = 2166136261, b = 5381;
      for (let i = 0; i < source.length; i++) {
        a = Math.imul(a ^ source.charCodeAt(i), 16777619);
        b = Math.imul(b, 33) ^ source.charCodeAt(i);
      }
      const key = (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
      this.images.set(id, { url: logo, kind: kind === "channel" ? "logo" : "poster", key });
      return { id, title: title(name), kind, image: key };
    }
    return { id, title: title(name), kind };
  }

  private page<T>(items: readonly T[], offset: number, ref: RecordRef, map: (item: T) => Row): Row[] {
    const rows = items.slice(offset, offset + PAGE).map(map);
    if (offset + PAGE < items.length) rows.push(this.row(this.label("Next page", "Pagina successiva"), "folder", { ...ref, offset: offset + PAGE } as RecordRef));
    return rows;
  }

  private modes() {
    const settings = useSettings.getState();
    const playlist = settings.activePlaylist();
    return playlist ? availableContentModes(playlist.source.kind, settings) : [];
  }

  async browse(id: string): Promise<Row[] | null> {
    const owner = this.sync();
    if (!owner) return null;
    const valid = () => this.owner() === owner;
    if (!id) {
      const modes = this.modes();
      return [
        ...(modes.includes("live") ? [this.row(this.label("Live TV", "Canali TV"), "folder", { kind: "live-list", offset: 0 })] : []),
        ...(modes.includes("movie") ? [this.row(this.label("Movies", "Film"), "folder", { kind: "movie-list", offset: 0 })] : []),
        ...(modes.includes("series") ? [this.row(this.label("Series", "Serie TV"), "folder", { kind: "series-list", offset: 0 })] : []),
      ];
    }
    const ref = this.handles.get(id);
    if (!ref) return null;
    if (ref.kind === "live-list") {
      const lineup = useLineup.getState();
      if (lineup.playlistId !== useSettings.getState().activePlaylist()?.id) return null;
      if (ref.category === undefined) {
        const categories = lineup.categories.filter((cat) => cat.kind === "live" && !cat.hidden);
        return this.page(categories, ref.offset, ref, (cat) => this.row(cat.name, "folder", { kind: "live-list", offset: 0, category: cat.key }));
      }
      const category = lineup.categories.find((cat) => cat.key === ref.category && cat.kind === "live" && !cat.hidden);
      if (!category) return null;
      const allowed = new Set(lineup.browsableChannels.map((channel) => channel.id));
      return this.page(category.channels.filter((channel) => allowed.has(channel.id)), ref.offset, ref, (channel) => this.row(channel.name, "channel", { kind: "channel", id: channel.id }, channel.logo));
    }
    if (ref.kind === "movie-list" || ref.kind === "series-list") {
      const kind: LibraryKind = ref.kind === "movie-list" ? "movie" : "series";
      if (!this.modes().includes(kind)) return null;
      if (ref.category === undefined) {
        await useLibrary.getState().loadCategories(kind);
        if (!valid()) return null;
        const categories = useLibrary.getState().categoriesFor(kind).filter((cat) => !cat.hidden);
        return this.page(categories, ref.offset, ref, (cat) => this.row(cat.source === "continue" ? this.label("Continue watching", "Continua a guardare") : cat.source === "favourites" ? this.label("Favourites", "Preferiti") : cat.name, "folder", { kind: ref.kind, offset: 0, category: cat.key }));
      }
      if (ref.category !== `${kind}:continue` && ref.category !== `${kind}:favourites`) await useLibrary.getState().loadCategory(kind, ref.category);
      if (!valid()) return null;
      const resource = useLibrary.getState().itemsFor(kind, ref.category);
      if (resource.state !== "loaded" && resource.state !== "empty") return null;
      return this.page(resource.value, ref.offset, ref, (item) => this.row(item.name, kind, { kind, key: item.key }, item.logo));
    }
    if (ref.kind === "series" || ref.kind === "episodes") {
      if (!this.modes().includes("series")) return null;
      await useLibrary.getState().loadSeries(ref.key);
      if (!valid()) return null;
      const detail = useLibrary.getState().seriesDetails[ref.key]?.value;
      if (!detail) return null;
      const page = { kind: "episodes", key: ref.key, offset: ref.kind === "episodes" ? ref.offset : 0, season: ref.kind === "episodes" ? ref.season : undefined } as const;
      if (page.season === undefined) {
        const seasons = detail.seasons.filter(season => detail.episodes.some(episode => episode.seasonKey === season && playable(episode)));
        return this.page(seasons, page.offset, page, season => this.row(season === "unassigned" ? this.label("Other episodes", "Altri episodi") : this.label("Season", "Stagione") + " " + season, "folder", { kind: "episodes", key: ref.key, offset: 0, season }));
      }
      return this.page(detail.episodes.filter(episode => episode.seasonKey === page.season && playable(episode)), page.offset, page, (episode) => this.row(`S${episode.season ?? "?"} E${episode.number ?? "?"} · ${episode.name}`, "episode", { kind: "episode", key: episode.key, seriesKey: ref.key }, episode.metadata.image || detail.logo));
    }
    return null;
  }

  async search(query: string, signal: AbortSignal): Promise<Row[] | null> {
    const owner = this.sync();
    const modes = this.modes();
    const value = query.trim().toLowerCase();
    if (!owner || value.length < 2 || value.length > 120) return [];
    const rows: Row[] = [];
    const lineup = useLineup.getState();
    if (modes.includes("live") && lineup.playlistId === useSettings.getState().activePlaylist()?.id) {
      for (const channel of lineup.searchableChannels.filter((item) => item.name.toLowerCase().includes(value)).slice(0, 12)) {
        rows.push(this.row(channel.name, "channel", { kind: "channel", id: channel.id }, channel.logo));
      }
    }
    for (const kind of ["movie", "series"] as const) {
      if (!modes.includes(kind) || signal.aborted) continue;
      try {
        const result = await useLibrary.getState().searchCatalogue(kind, query.trim(), signal);
        if (this.owner() !== owner || signal.aborted) return null;
        for (const item of result.matches.slice(0, 12)) rows.push(this.row(item.name, kind, { kind, key: item.key }, item.logo));
      } catch {
        if (this.owner() !== owner || signal.aborted) return null;
      }
    }
    return rows;
  }

  async select(id: string): Promise<BridgeSelection | null> {
    const owner = this.sync();
    const ref = this.handles.get(id);
    if (!owner || !ref) return null;
    const modes = this.modes();
    if (ref.kind === "channel" && modes.includes("live")) {
      const lineup = useLineup.getState();
      if (lineup.playlistId !== useSettings.getState().activePlaylist()?.id) return null;
      const channel = lineup.searchableChannels.find((item) => item.id === ref.id);
      return channel ? { kind: "channel", channel } : null;
    }
    if (ref.kind === "movie" && modes.includes("movie")) {
      await useLibrary.getState().loadMovie(ref.key);
      if (this.owner() !== owner) return null;
      const library = useLibrary.getState();
      const detail = library.movieDetails[ref.key]?.value;
      if (!detail) return null;
      const progress = library.progressSeedFor(detail);
      if (!progress) return null;
      const saved = usePersonal.getState().progressFor(detail.key);
      return { kind: "vod", request: {
        kind: "movie", itemKey: detail.key, name: detail.name,
        categoryName: library.categoriesFor("movie").find((cat) => cat.key === detail.categoryKey)?.name ?? "",
        poster: detail.logo, year: detail.year, rating: detail.rating,
        directSource: detail.directSource, extension: detail.extension, providerId: detail.streamId,
        resumeAt: saved && !("legacyOrder" in saved) ? saved.seconds : 0, restart: false,
        progress, origin: { mode: "movie", surface: "category", categoryKey: detail.categoryKey, itemKey: detail.key, itemIndex: 0, firstRow: 0 },
        siblingKeys: library.itemsFor("movie", detail.categoryKey).value.map((item) => item.key),
      } };
    }
    if (ref.kind === "episode" && modes.includes("series")) {
      await useLibrary.getState().loadSeries(ref.seriesKey);
      if (this.owner() !== owner) return null;
      const library = useLibrary.getState();
      const detail = library.seriesDetails[ref.seriesKey]?.value;
      const episode = detail?.episodes.find((item) => item.key === ref.key && playable(item));
      if (!detail || !episode) return null;
      const progress = library.progressSeedFor(episode, detail);
      if (!progress) return null;
      const saved = usePersonal.getState().progressFor(episode.key);
      return { kind: "vod", request: {
        kind: "episode", itemKey: episode.key, name: episode.name, categoryName: detail.name,
        poster: detail.logo, year: detail.year, rating: detail.rating, directSource: episode.directSource,
        extension: episode.extension, providerId: episode.episodeId,
        resumeAt: saved && !("legacyOrder" in saved) ? saved.seconds : 0, restart: false,
        progress, origin: { mode: "series", surface: "category", categoryKey: detail.categoryKey, itemKey: detail.key, itemIndex: 0, firstRow: 0 },
        siblingKeys: detail.episodes.filter(playable).map((item) => item.key),
      } };
    }
    return null;
  }
}
