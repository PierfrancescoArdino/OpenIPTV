import { useEffect, useRef } from "react";
import type { PlaybackController } from "./usePlaybackController";
import { readJSON } from "../services/store";
import { isPrivateIPv4 } from "../services/remoteTransport";

export const HA_BRIDGE_KEY = "openiptv:ha-bridge";
const INTERVAL = 2000;

interface BridgeConfig { url: string; token: string }

export function bridgeConfig(value: unknown): BridgeConfig | null {
  if (!value || typeof value !== "object") return null;
  const { url, token } = value as Partial<BridgeConfig>;
  if (typeof url !== "string" || typeof token !== "string" || token.length < 32) return null;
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
    title: visible ? target?.name ?? null : null,
    kind: visible ? target?.kind ?? null : null,
    group: visible ? target?.group ?? null : null,
    series: visible ? target?.progress?.parentName ?? null : null,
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
export function useHomeAssistantBridge(playback: PlaybackController): void {
  const latest = useRef(playback);
  useEffect(() => { latest.current = playback; }, [playback]);

  useEffect(() => {
    const config = bridgeConfig(readJSON<unknown>(HA_BRIDGE_KEY, null));
    if (!config || typeof WebSocket === "undefined") return;
    let active = true;
    let socket: WebSocket | null = null;
    let authenticated = false;
    let reconnect: number | undefined;
    let handshake: number | undefined;
    let delay = 1000;

    function send(message: object) {
      if (socket?.readyState === WebSocket.OPEN) {
        try { socket.send(JSON.stringify(message)); } catch { socket.close(); }
      }
    }

    function publish() {
      if (authenticated) send(bridgeSnapshot(latest.current, !document.hidden));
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
      if (!active || document.hidden || !config) return;
      try {
        const ws = new WebSocket(config.url);
        socket = ws;
        authenticated = false;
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
              const ok = bridgeCommand(latest.current, message);
              send({ type: "result", id: message.id, ok });
              publish();
            }
          } catch { /* Invalid messages must not interrupt playback. */ }
        };
        ws.onerror = () => ws.close();
        ws.onclose = () => {
          if (socket !== ws) return;
          window.clearTimeout(handshake);
          socket = null;
          authenticated = false;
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
      window.clearTimeout(reconnect);
      window.clearTimeout(handshake);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      socket?.close();
    };
  }, []);
}
