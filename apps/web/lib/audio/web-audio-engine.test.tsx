// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BGM_TRACKS, LOBBY_BGM, selectBgmTrack } from "@roft/client-core";
import type { ClientSnapshot } from "@roft/engine";
import { AudioControl } from "@/components/cartoon/AudioControl";
import {
  AUDIO_PREFS_STORAGE_KEY,
  AudioProvider,
  readAudioPrefs,
  SFX_MANIFEST,
  WebAudioEngine,
  writeAudioPrefs,
} from "./index";

function createMockAudioContext() {
  const started: { when: number; rate: number; gain: number }[] = [];
  const createGain = () => ({
    gain: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const createDynamicsCompressor = () => ({
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 1 },
    attack: { value: 0 },
    release: { value: 0 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const ctx = {
    state: "running" as AudioContextState,
    currentTime: 10,
    destination: {} as AudioDestinationNode,
    resume: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    createGain: vi.fn(() => createGain()),
    createDynamicsCompressor: vi.fn(() => createDynamicsCompressor()),
    createBufferSource: vi.fn(() => {
      const voice = {
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn((node: { gain?: { value: number } }) => {
          voice._gainNode = node;
        }),
        disconnect: vi.fn(),
        start: vi.fn((when = 0) => {
          started.push({
            when,
            rate: voice.playbackRate.value,
            gain: voice._gainNode?.gain?.value ?? 1,
          });
        }),
        _gainNode: undefined as { gain?: { value: number } } | undefined,
      };
      return voice;
    }),
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 0.25 } as AudioBuffer),
  };
  return { ctx, started };
}

function createMockAudioElement() {
  const setSrc = vi.fn();
  let _src = "";
  const el = {
    loop: true,
    preload: "none",
    volume: 0.35,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    get src() {
      return _src;
    },
    set src(v: string) {
      _src = v;
      setSrc(v);
    },
  };
  return { el: el as unknown as HTMLAudioElement, setSrc, play: el.play, pause: el.pause };
}

describe("WebAudioEngine (BGM 单元素最佳实践 + Web Audio SFX 总线)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("BGM 关闭时不创建元素、不设 src、不下载一字节", () => {
    const audio = createMockAudioElement();
    const createEl = vi.fn(() => audio.el);
    const engine = new WebAudioEngine({
      persistPrefs: false,
      createAudioElement: createEl,
      createAudioContext: () => null,
      fadeOutMs: 0,
      fadeInMs: 0,
    });

    engine.syncBgm(LOBBY_BGM);
    engine.syncBgm({ trackId: "zhanzhengxu", src: "/bgm/zhanzhengxu.mp3", paused: false, name: "战争序" });

    expect(createEl).not.toHaveBeenCalled();
    expect(audio.setSrc).not.toHaveBeenCalled();
    expect(audio.play).not.toHaveBeenCalled();
    engine.dispose();
  });

  it("单颗 <audio> 复用：开启 → 同曲不重设 src → 封印暂停 → 解封原处续播 → 改唱换曲", () => {
    const audio = createMockAudioElement();
    const createEl = vi.fn(() => audio.el);
    const engine = new WebAudioEngine({
      persistPrefs: false,
      createAudioElement: createEl,
      createAudioContext: () => null,
      fadeOutMs: 0,
      fadeInMs: 0,
    });

    engine.syncBgm(LOBBY_BGM);
    engine.setPrefs({ bgmEnabled: true });

    expect(createEl).toHaveBeenCalledTimes(1);
    expect(audio.setSrc).toHaveBeenCalledTimes(1);
    expect(audio.setSrc).toHaveBeenLastCalledWith("/bgm/lobby.mp3");
    expect(audio.play).toHaveBeenCalledTimes(1);

    // 收到相同曲目快照：不重设 src，不重复 play
    engine.syncBgm({ ...LOBBY_BGM });
    expect(audio.setSrc).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledTimes(1);

    // 改唱战争序：复用同一颗元素
    engine.syncBgm({ trackId: "zhanzhengxu", src: "/bgm/zhanzhengxu.mp3", paused: false, name: "战争序" });
    expect(createEl).toHaveBeenCalledTimes(1);
    expect(audio.setSrc).toHaveBeenCalledTimes(2);
    expect(audio.setSrc).toHaveBeenLastCalledWith("/bgm/zhanzhengxu.mp3");

    // 吟游被封印：pause 且不改 src
    engine.syncBgm({ trackId: "zhanzhengxu", src: "/bgm/zhanzhengxu.mp3", paused: true, name: "战争序" });
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(audio.setSrc).toHaveBeenCalledTimes(2);

    // 解封：play 原处续播，仍不重设 src
    engine.syncBgm({ trackId: "zhanzhengxu", src: "/bgm/zhanzhengxu.mp3", paused: false, name: "战争序" });
    expect(audio.setSrc).toHaveBeenCalledTimes(2);
    expect(audio.play).toHaveBeenCalledTimes(3);

    // 用户手动关再开：仍不重设 src
    engine.setPrefs({ bgmEnabled: false });
    expect(audio.pause).toHaveBeenCalledTimes(2);
    engine.setPrefs({ bgmEnabled: true });
    expect(audio.setSrc).toHaveBeenCalledTimes(2);
    expect(audio.play).toHaveBeenCalledTimes(4);

    engine.dispose();
  });

  it("Autoplay 被拒时挂一次性 pointerdown 补播；dispose 后点击不泄漏", async () => {
    const audio = createMockAudioElement();
    audio.play.mockRejectedValueOnce(new Error("NotAllowedError")).mockResolvedValue(undefined);

    const engine = new WebAudioEngine({
      persistPrefs: false,
      createAudioElement: () => audio.el,
      createAudioContext: () => null,
      fadeOutMs: 0,
      fadeInMs: 0,
    });

    engine.syncBgm(LOBBY_BGM);
    engine.setPrefs({ bgmEnabled: true });
    await Promise.resolve();

    // 首次点击补播一次，再次点击不重复补播
    document.dispatchEvent(new Event("pointerdown"));
    document.dispatchEvent(new Event("pointerdown"));
    expect(audio.play).toHaveBeenCalledTimes(2);
    engine.dispose();

    // 卸载后再点页面绝不补播
    const audio2 = createMockAudioElement();
    audio2.play.mockRejectedValueOnce(new Error("NotAllowedError"));
    const engine2 = new WebAudioEngine({
      persistPrefs: false,
      createAudioElement: () => audio2.el,
      createAudioContext: () => null,
      fadeOutMs: 0,
      fadeInMs: 0,
    });
    engine2.syncBgm(LOBBY_BGM);
    engine2.setPrefs({ bgmEnabled: true });
    await Promise.resolve();
    engine2.dispose();
    document.dispatchEvent(new Event("pointerdown"));
    expect(audio2.play).toHaveBeenCalledTimes(1);
  });

  it("高光 SFX 触发 BGM Ducking，超时后平滑恢复原音量", async () => {
    const audio = createMockAudioElement();
    const { ctx } = createMockAudioContext();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as Response);

    const engine = new WebAudioEngine({
      initialPrefs: { sfxEnabled: true, sfxVolume: 0.8, bgmEnabled: true, bgmVolume: 0.4 },
      persistPrefs: false,
      createAudioElement: () => audio.el,
      createAudioContext: () => ctx as never,
      fetchFn,
      fadeOutMs: 0,
      fadeInMs: 0,
    });

    engine.syncBgm(LOBBY_BGM);
    expect(audio.el.volume).toBeCloseTo(0.4);

    engine.play({ id: "skill_reveal", duckBgmMs: 600 });
    expect(audio.el.volume).toBeCloseTo(0.4 * 0.35);

    vi.advanceTimersByTime(600);
    expect(audio.el.volume).toBeCloseTo(0.4);
    engine.dispose();
  });

  it("Web Audio SFX：解码缓存 + 冷却限流 + 404 静默降级不重复请求", async () => {
    const { ctx, started } = createMockAudioContext();
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("card_play.m4a")) {
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(16) } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    const engine = new WebAudioEngine({
      initialPrefs: { sfxEnabled: true, sfxVolume: 0.8, bgmEnabled: false, bgmVolume: 0.35 },
      persistPrefs: false,
      createAudioContext: () => ctx as never,
      fetchFn,
    });

    // 首次播放触发拉取+解码（仅推进 1ms 冲刷全部微任务，远小于 35ms 冷却）
    engine.play("card_play");
    await vi.advanceTimersByTimeAsync(1);
    expect(started.length).toBe(1);

    // 同帧冷却（35ms）内再次触发被限流
    engine.play("card_play");
    expect(started.length).toBe(1);

    // 超过冷却后允许再次从缓存秒播（不再二次 fetch）
    vi.advanceTimersByTime(50);
    engine.play("card_play");
    expect(started.length).toBe(2);
    expect(fetchFn.mock.calls.filter(([u]) => String(u).includes("card_play.m4a"))).toHaveLength(1);

    // 404 缺失素材静默跳过，且记住不可用不再反复 fetch
    engine.play("uno_call");
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(200);
    engine.play("uno_call");
    const unoCalls = fetchFn.mock.calls.filter(([u]) => String(u).includes("uno_call.m4a"));
    expect(unoCalls).toHaveLength(1);

    engine.dispose();
  });
});

describe("AudioPrefs 持久化与兼容迁移", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("兼容迁移旧版 roft:bgm 开关，且 localStorage 抛 SecurityError 时不崩溃", () => {
    localStorage.setItem("roft:bgm", "on");
    expect(readAudioPrefs().bgmEnabled).toBe(true);

    writeAudioPrefs({ sfxEnabled: false, sfxVolume: 0.5, bgmEnabled: true, bgmVolume: 0.25 });
    expect(JSON.parse(localStorage.getItem(AUDIO_PREFS_STORAGE_KEY)!)).toEqual({
      sfxEnabled: false,
      sfxVolume: 0.5,
      bgmEnabled: true,
      bgmVolume: 0.25,
    });

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(() => readAudioPrefs()).not.toThrow();
    expect(readAudioPrefs().bgmEnabled).toBe(false);
  });
});

describe("<AudioControl /> + <AudioProvider /> UI 与 SSR 首帧安全", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("SSR 首帧不读 localStorage，保证 hydration 一致", () => {
    localStorage.setItem("roft:bgm", "on");
    const html = renderToStaticMarkup(
      <AudioProvider>
        <AudioControl />
      </AudioProvider>,
    );
    expect(html).toContain("背景音乐：关");
  });

  it("点击顶栏按钮展开独立 BGM/SFX 面板并支持独立切换", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});

    render(
      <AudioProvider>
        <AudioControl />
      </AudioProvider>,
    );

    const btn = screen.getByTestId("audio-control-btn");
    fireEvent.click(btn);
    expect(screen.getByTestId("audio-popover")).toBeTruthy();

    const bgmToggle = screen.getByTestId("toggle-bgm-btn");
    const sfxToggle = screen.getByTestId("toggle-sfx-btn");
    expect(bgmToggle.getAttribute("aria-pressed")).toBe("false");
    expect(sfxToggle.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(bgmToggle);
    expect(bgmToggle.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(sfxToggle);
    expect(sfxToggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("selectBgmTrack 正确驱动真实吟游快照", () => {
    const snap = {
      players: [{ seat: 0, skillId: "club-5", revealed: true, statuses: [] }],
      chosen: { "club-5": { key: "樱时雨", seat: 0 } },
    } as unknown as ClientSnapshot;
    expect(selectBgmTrack(snap).src).toBe("/bgm/yingshiyu.mp3");
  });

  it("静态资源完整性守门：全部 51 条 SFX (.m4a) 与 5 首 BGM (.mp3) 均真实存在于 public/ 且非空", () => {
    const pubRoot = path.resolve(process.cwd(), "public");
    const sfxEntries = Object.entries(SFX_MANIFEST);
    expect(sfxEntries.length).toBeGreaterThanOrEqual(50);
    for (const [id, spec] of sfxEntries) {
      const full = path.join(pubRoot, spec.src.replace(/^\//, ""));
      expect(fs.existsSync(full), `缺失 SFX 文件: ${id} -> ${spec.src}`).toBe(true);
      expect(fs.statSync(full).size, `空 SFX 文件: ${id}`).toBeGreaterThan(500);
    }
    const bgmSrcs = [LOBBY_BGM.src, ...Object.values(BGM_TRACKS).map((t) => t.src)];
    for (const src of bgmSrcs) {
      const full = path.join(pubRoot, src.replace(/^\//, ""));
      expect(fs.existsSync(full), `缺失 BGM 文件: ${src}`).toBe(true);
      expect(fs.statSync(full).size, `空 BGM 文件: ${src}`).toBeGreaterThan(100_000);
    }
  });
});
