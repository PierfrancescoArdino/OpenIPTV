import { describe, expect, it, vi } from "vitest";
import { bridgeCommand, bridgeConfig, bridgeSnapshot } from "../src/hooks/useHomeAssistantBridge";
import type { PlaybackController } from "../src/hooks/usePlaybackController";

const token = "a".repeat(32);
function player() {
  return {
    snapshot: {
      phase: "playing", paused: false, position: 15, duration: 120, seekRange: null,
      target: { kind: "episode", mode: "finite", name: "Example", group: "Series",
        url: "http://secret/password", logo: "http://secret/logo", progress: { parentName: "Series", season: 2, episode: 3 } },
    },
    setPlaying: vi.fn(() => true), stop: vi.fn(), seekTo: vi.fn(),
  } as unknown as PlaybackController;
}

describe("Home Assistant bridge", () => {
  it("is opt-in and accepts private endpoints only", () => {
    expect(bridgeConfig(null)).toBeNull();
    expect(bridgeConfig({ url: "ws://192.168.1.2:8766", token })).not.toBeNull();
    expect(bridgeConfig({ url: "ws://example.com", token })).toBeNull();
    expect(bridgeConfig({ url: "ws://192.168.1.2?token=bad", token })).toBeNull();
    expect(bridgeConfig({ url: "ws://192.168.1.2", token: "short" })).toBeNull();
  });
  it("exports only allowed state and no playback URLs", () => {
    const state = bridgeSnapshot(player(), true);
    expect(state).toMatchObject({ title: "Example", kind: "episode", season: 2, episode: 3, position: 15 });
    expect(JSON.stringify(state)).not.toContain("http://secret");
    expect(bridgeSnapshot(player(), false)).toMatchObject({ title: null, phase: "idle", position: null });
  });
  it("treats stop on an already idle player as success", () => {
    const p = player();
    p.snapshot.target = null;
    expect(bridgeCommand(p, { command: "stop" })).toBe(true);
    expect(p.stop).not.toHaveBeenCalled();
  });
  it("validates commands and seek bounds", () => {
    const p = player();
    expect(bridgeCommand(p, { command: "pause" })).toBe(true);
    expect(p.setPlaying).toHaveBeenCalledWith(false);
    expect(bridgeCommand(p, { command: "seek", seconds: 45 })).toBe(true);
    expect(p.seekTo).toHaveBeenCalledWith(45);
    expect(bridgeCommand(p, { command: "seek", seconds: 121 })).toBe(false);
    expect(bridgeCommand(p, { command: "unknown" })).toBe(false);
  });
});
