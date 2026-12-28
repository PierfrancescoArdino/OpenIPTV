import { useEffect, useRef, useState } from "react";
import type { PlaybackController } from "./usePlaybackController";
import { readJSON, remove, write } from "../services/store";
import { artworkOf, loadArtwork } from "../services/artwork";
import { useLibrary } from "../stores/library";
import { useLineup } from "../stores/lineup";
import { BridgeCatalogue, type BridgeSelection } from "../services/haBridgeCatalogue";
import { KEY, sendKey } from "./useRemote";
import { isPrivateIPv4 } from "../services/remoteTransport";

export const HA_BRIDGE_KEY = "openiptv:ha-bridge";
const INTERVAL = 2000;

export interface BridgeConfig { url: string; token: string }
const CONFIG_EVENT = "openiptv:ha-bridge-config";
export const readBridgeConfig = () => bridgeConfig(readJSON<unknown>(HA_BRIDGE_KEY, null));
export function saveBridgeConfig(config: BridgeConfig | null) {
  if (config) write(HA_BRIDGE_KEY, JSON.stringify(config));
  else remove(HA_BRIDGE_KEY);
  window.dispatchEvent(new Event(CONFIG_EVENT));
}

export function bridgeConfig(value: unknown): BridgeConfig | null {
  if (!value || typeof value !== "object") return null;
  const { url, token } = value as Partial<BridgeConfig>;
  if (typeof url !== "string" || typeof token !== "string" || (token.length < 32 || token.length > 256)) return null;
  try {
    const endpoint = new URL(url);
    if (!["ws:", "wss:"].includes(endpoint.protocol) || !isPrivateIPv4(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
    return { url: endpoint.toString(), token };
  } catch {
    return null;
  }
}

// Explicit allowlist: never send target.url, fallbackUrl, provider settings, artwork URLs or fault text.
export function bridgeSnapshot(playback: PlaybackController, visible: boolean) {
  const { phase, target, position, duration, paused, seekRange } = playback.snapshot;
  return {
    type: "state",
    visible,
    phase: visible ? phase : "idle",
    title: visible ? target?.name.slice(0, 512) ?? null : null,
    kind: visible ? target?.kind ?? null : null,
    group: visible ? target?.group.slice(0, 512) ?? null : null,
    series: visible ? target?.progress?.parentName?.slice(0, 512) ?? null : null,
    season: visible ? target?.progress?.season ?? null : null,
    episode: visible ? target?.progress?.episode ?? null : null,
    position: visible && target ? position : null,
    duration: visible && target ? duration : null,
    paused: visible && !!target && paused,
    seekable: visible && !!target && (target.mode === "finite" ? (duration ?? 0) > 0 : !!seekRange),
  };
}

export function bridgeCommand(playback: PlaybackController, value: unknown): boolean {
  if (!value || typeof value !== "object" || !playback.snapshot.target) return false;
  const { command, seconds } = value as { command?: unknown; seconds?: unknown };
  switch (command) {
    case "play": return playback.setPlaying(true);
    case "pause": return playback.setPlaying(false);
    case "stop": playback.stop(); return true;
    case "seek": {
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return false;
      const { target, duration, seekRange } = playback.snapshot;
      if (target?.mode === "finite") {
        if (!duration || seconds > duration) return false;
      } else if (!seekRange || seconds < seekRange.startSeconds || seconds > seekRange.endSeconds) return false;
      playback.seekTo(seconds);
      return true;
    }
    default: return false;
  }
}

/** Opt-in reverse connection. No listening socket or WebAssembly on the TV. */
export function useHomeAssistantBridge(playback: PlaybackController, select: (selection: BridgeSelection) => boolean, canNavigate: boolean, contextStamp: string): void {
  const latest = useRef({ playback, select, canNavigate, contextStamp });
  const [revision, setRevision] = useState(0);
  useEffect(() => { latest.current = { playback, select, canNavigate, contextStamp }; }, [playback, select, canNavigate, contextStamp]);
  useEffect(() => {
    const update = () => setRevision((value) => value + 1);
    window.addEventListener(CONFIG_EVENT, update);
    return () => window.removeEventListener(CONFIG_EVENT, update);
  }, []);

  useEffect(() => {
    const config = readBridgeConfig();
    if (!config || typeof WebSocket === "undefined") return;
    let active = true;
    let socket: WebSocket | null = null;
    let authenticated = false;
    let reconnect: number | undefined;
    let handshake: number | undefined;
    let delay = 1000;
    let catalogue = new BridgeCatalogue();
    let mediaIdentity = "";
    let mediaRevision = 0;
    let artworkAttempt = 0;
    let pendingArtwork = false;
    let commandBusy = false;
    let lastGuideCheck = 0;
    let commandAbort: AbortController | null = null;

    function send(message: object) {
      if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 250000) {
        try { socket.send(JSON.stringify(message)); } catch { socket.close(); }
      }
    }

    function publish() {
      if (!authenticated) return;
      const playback = latest.current.playback;
      const visible = !document.hidden;
      const target = visible ? playback.snapshot.target : null;
      const identity = target ? JSON.stringify([target.playlistId, target.id, target.kind, target.logo]) : "";
      if (identity !== mediaIdentity) {
        mediaIdentity = identity;
        mediaRevision += 1;
        artworkAttempt = 0;
        pendingArtwork = false;
      }
      const now = Math.floor(Date.now() / 1000);
      const guide = target?.kind === "live" ? useLibrary.getState().guideFor(target.id).items : [];
      if (target?.kind === "live" && latest.current.canNavigate && Date.now() - lastGuideCheck > 300000) {
        lastGuideCheck = Date.now();
        const channel = useLineup.getState().channels.find((item) => item.id === target.id);
        if (channel?.xtream) void useLibrary.getState().loadGuide(channel);
      }
      const programme = guide.find((item) => item.startTimestamp !== undefined && item.stopTimestamp !== undefined && item.startTimestamp <= now && item.stopTimestamp > now);
      send({
        ...bridgeSnapshot(playback, visible),
        media_key: String(mediaRevision),
        episode_title: target?.kind === "episode" ? target.progress?.name?.slice(0, 250) ?? null : null,
        programme: programme?.title.slice(0, 250) ?? null,
        programme_start: programme?.startTimestamp ?? null,
        programme_end: programme?.stopTimestamp ?? null,
        catalogue: true,
        can_navigate: latest.current.canNavigate,
      });
      if (!target?.logo || pendingArtwork || artworkAttempt === mediaRevision) return;
      const ws = socket;
      const key = mediaRevision;
      pendingArtwork = true;
      artworkAttempt = key;
      const request = { url: target.logo, kind: target.kind === "live" ? "logo" as const : "poster" as const, width: 240, height: 240, fit: "contain" as const };
      void (async () => {
        try {
          const image = artworkOf(request) ?? await loadArtwork({ ...request, eager: false });
          if (!image || socket !== ws || mediaRevision !== key || !authenticated || document.hidden) return;
          const bitmap = image.bitmap;
          if (!bitmap.width || !bitmap.height) return;
          const ratio = Math.min(1, 240 / Math.max(bitmap.width, bitmap.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
          canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
          const context = canvas.getContext("2d");
          if (!context) return;
          context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          const data = canvas.toDataURL("image/jpeg", 0.7);
          const prefix = "data:image/jpeg;base64,";
          if (data.startsWith(prefix) && data.length < 60000) send({ type: "artwork", media_key: String(key), data: data.slice(prefix.length) });
          canvas.width = 0;
          canvas.height = 0;
        } catch { /* Artwork is optional. Playback always wins. */ }
        finally { if (mediaRevision === key) pendingArtwork = false; }
      })();
    }

    async function handleCommand(message: Record<string, unknown>, ws: WebSocket) {
      const id = message.id;
      const respond = (ok: boolean, data?: unknown) => {
        if (active && socket === ws && authenticated && !document.hidden) send({ type: "result", id, ok, data });
      };
      if (commandBusy) { respond(false); return; }
      const command = message.command;
      if (command === "browse" || command === "search" || command === "open") {
        commandBusy = true;
        const abort = new AbortController();
        commandAbort = abort;
        const owner = catalogue;
        const stamp = latest.current.contextStamp;
        const timer = window.setTimeout(() => abort.abort(), 35000);
        try {
          if (command === "browse" || command === "search") {
            const rows = command === "browse" && typeof message.item === "string" ? await owner.browse(message.item) :
              command === "search" && typeof message.query === "string" ? await owner.search(message.query, abort.signal) : null;
            if (!abort.signal.aborted) respond(rows !== null, rows ?? undefined);
          } else if (typeof message.item === "string" && latest.current.canNavigate) {
            const selection = await owner.select(message.item);
            if (active && !abort.signal.aborted && socket === ws && !document.hidden && latest.current.canNavigate && stamp === latest.current.contextStamp) respond(!!selection && latest.current.select(selection));
            else respond(false);
          } else respond(false);
        } catch { respond(false); }
        finally {
          window.clearTimeout(timer);
          if (commandAbort === abort) { commandBusy = false; commandAbort = null; }
        }
      } else {
        const current = latest.current;
        let ok = false;
        if ((command === "next" || command === "previous") && current.canNavigate && current.playback.snapshot.target) {
          sendKey(command === "next" ? KEY.NEXT : KEY.PREV);
          ok = true;
        } else if (command === "stop" && current.playback.snapshot.target) {
          if (current.canNavigate) { sendKey(KEY.STOP); ok = true; }
        } else ok = bridgeCommand(current.playback, message);
        respond(ok);
        publish();
      }
    }

    function retry() {
      if (!active || reconnect !== undefined) return;
      reconnect = window.setTimeout(() => {
        reconnect = undefined;
        connect();
      }, delay);
      delay = Math.min(delay * 2, 30000);
    }

    function connect() {
      if (!active || document.hidden || !config || socket) return;
      try {
        const ws = new WebSocket(config.url);
        socket = ws;
        authenticated = false;
        catalogue = new BridgeCatalogue();
        mediaIdentity = "";
        artworkAttempt = 0;
        ws.onopen = () => {
          if (socket !== ws) return;
          send({ type: "hello", protocol: 1, token: config.token });
          handshake = window.setTimeout(() => { if (!authenticated) ws.close(); }, 5000);
        };
        ws.onmessage = (event) => {
          if (socket !== ws || typeof event.data !== "string" || event.data.length > 4096) return;
          try {
            const message = JSON.parse(event.data);
            if (!message || typeof message !== "object") return;
            if (message.type === "welcome") {
              if (authenticated || message.protocol !== 1) return;
              window.clearTimeout(handshake);
              authenticated = true;
              delay = 1000;
              publish();
            } else if (authenticated && !document.hidden && message.type === "command" && typeof message.id === "string" && message.id.length <= 128) {
              void handleCommand(message, ws);
            }
          } catch { /* Invalid messages must not interrupt playback. */ }
        };
        ws.onerror = () => ws.close();
        ws.onclose = () => {
          if (socket !== ws) return;
          window.clearTimeout(handshake);
          socket = null;
          authenticated = false;
          commandAbort?.abort();
          commandAbort = null;
          commandBusy = false;
          retry();
        };
      } catch {
        retry();
      }
    }

    function visibility() {
      if (document.hidden) {
        publish();
        socket?.close();
      } else if (!socket) {
        window.clearTimeout(reconnect);
        reconnect = undefined;
        connect();
      }
    }

    connect();
    const timer = window.setInterval(publish, INTERVAL);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      active = false;
      commandAbort?.abort();
      window.clearTimeout(reconnect);
      window.clearTimeout(handshake);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      socket?.close();
    };
  }, [revision]);
}
