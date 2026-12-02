import {
  DEFAULT_AUDIO_PREFS,
  type AudioDriver,
  type AudioPrefs,
  type BgmSelection,
  type SfxId,
  type SfxPlayCommand,
} from "@roft/client-core";
import { PRELOAD_SFX_IDS, SFX_MANIFEST } from "./manifest";
import { clampVolume, writeAudioPrefs } from "./prefs";

const MAX_CONCURRENT_VOICES = 16;
const BGM_DUCK_FACTOR = 0.35;
const BGM_FADE_OUT_MS = 180;
const BGM_FADE_IN_MS = 260;
const BGM_RAMP_STEP_MS = 20;

interface AudioContextLike {
  readonly state: AudioContextState;
  readonly currentTime: number;
  readonly destination: AudioDestinationNode;
  resume(): Promise<void>;
  close(): Promise<void>;
  createGain(): GainNode;
  createDynamicsCompressor(): DynamicsCompressorNode;
  createBufferSource(): AudioBufferSourceNode;
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBuffer>;
}

export interface WebAudioEngineOptions {
  initialPrefs?: AudioPrefs;
  persistPrefs?: boolean;
  /** 测试注入用：显式提供 Audio 元素工厂（默认创建 `<audio preload="none" loop>`）。 */
  createAudioElement?: () => HTMLAudioElement;
  /** 测试注入用：显式提供 AudioContext 构造器。 */
  createAudioContext?: () => AudioContextLike | null;
  /** 测试注入用：显式提供 fetch 函数。 */
  fetchFn?: typeof fetch;
  /** 切曲时淡入淡出时长（ms），设为 0 可在单测中直接同步切曲。 */
  fadeOutMs?: number;
  fadeInMs?: number;
}

function defaultCreateAudioElement(): HTMLAudioElement {
  const el = document.createElement("audio");
  el.loop = true;
  el.preload = "none";
  return el;
}

function defaultCreateAudioContext(): AudioContextLike | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * 生产级 Web 音频引擎（SFX + BGM 统一收口）：
 *
 * - **SFX 总线**：单全局 `AudioContext` → `sfxBusGain` → `DynamicsCompressorNode`（防削波限幅）→ `masterGain` → `destination`；
 *   支持异步解码缓存、缺失文件静默降级、并发声部上限、每音效冷却限流、随机微扰（防疲劳）与样本级 `currentTime` 交错调度。
 * - **BGM 通道**：单颗 `<audio preload="none" loop>`：
 *   ① 关音乐零字节下载（不设 `src`）；
 *   ② 单元素换 `src`，iOS Safari 首次手势解锁后改唱永不哑火；
 *   ③ 封印时只 `pause()` 不清 `src`，解封原处续播；
 *   ④ 桌面端支持切曲平滑淡入淡出与高光 SFX 侧链闪避（Ducking）；
 *   ⑤ Autoplay 被拒时用 `AbortController` 挂载一次性 `pointerdown` 补播，卸载零泄漏；
 *   ⑥ 监听 `visibilitychange`，切后台自动暂停 BGM 并静音 SFX，回前台自动恢复。
 */
export class WebAudioEngine implements AudioDriver {
  private prefs: AudioPrefs;
  private readonly persist: boolean;
  private readonly createAudioElement: () => HTMLAudioElement;
  private readonly createAudioContext: () => AudioContextLike | null;
  private readonly fetchFn: typeof fetch;
  private readonly fadeOutMs: number;
  private readonly fadeInMs: number;

  // Web Audio SFX 图谱与缓存
  private ctx: AudioContextLike | null = null;
  private masterGain: GainNode | null = null;
  private sfxBusGain: GainNode | null = null;
  private readonly buffers = new Map<SfxId, AudioBuffer>();
  private readonly loading = new Map<SfxId, Promise<AudioBuffer | null>>();
  private readonly unavailable = new Set<SfxId>();
  private readonly lastPlayedAt = new Map<SfxId, number>();
  private activeVoices = 0;
  private preloadedCore = false;

  // 单元素 BGM 状态
  private bgmAudio: HTMLAudioElement | null = null;
  private currentBgm: BgmSelection | null = null;
  private loadedBgmSrc = "";
  private retryAc: AbortController | null = null;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;
  private fadeFactor = 1;
  private duckFactor = 1;
  private duckRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  private duckUntilMs = 0;

  // 页面前后台与销毁
  private hidden = false;
  private disposed = false;
  private readonly visibilityAc: AbortController | null = null;

  constructor(opts: WebAudioEngineOptions = {}) {
    this.prefs = { ...DEFAULT_AUDIO_PREFS, ...opts.initialPrefs };
    this.persist = opts.persistPrefs ?? true;
    this.createAudioElement = opts.createAudioElement ?? defaultCreateAudioElement;
    this.createAudioContext = opts.createAudioContext ?? defaultCreateAudioContext;
    this.fetchFn = opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.fadeOutMs = opts.fadeOutMs ?? BGM_FADE_OUT_MS;
    this.fadeInMs = opts.fadeInMs ?? BGM_FADE_IN_MS;

    if (typeof document !== "undefined") {
      this.hidden = document.hidden === true;
      this.visibilityAc = new AbortController();
      document.addEventListener(
        "visibilitychange",
        () => this.onVisibilityChange(document.hidden === true),
        { signal: this.visibilityAc.signal },
      );
    }
  }

  getPrefs(): AudioPrefs {
    return this.prefs;
  }

  setPrefs(patch: Partial<AudioPrefs>): AudioPrefs {
    if (this.disposed) return this.prefs;
    const prev = this.prefs;
    const next: AudioPrefs = {
      sfxEnabled: typeof patch.sfxEnabled === "boolean" ? patch.sfxEnabled : prev.sfxEnabled,
      sfxVolume: clampVolume(patch.sfxVolume, prev.sfxVolume),
      bgmEnabled: typeof patch.bgmEnabled === "boolean" ? patch.bgmEnabled : prev.bgmEnabled,
      bgmVolume: clampVolume(patch.bgmVolume, prev.bgmVolume),
    };
    this.prefs = next;
    if (this.persist) writeAudioPrefs(next);

    this.applySfxBusGain();

    // iOS Safari：打开 BGM 的那一拍必须在同步点击栈内调 play() 解锁元素
    if (!prev.bgmEnabled && next.bgmEnabled) {
      this.unlock();
      this.applyBgmState(true);
    } else if (prev.bgmEnabled !== next.bgmEnabled) {
      this.applyBgmState(false);
    } else if (prev.bgmVolume !== next.bgmVolume) {
      this.applyBgmVolume();
    }

    return next;
  }

  unlock(): void {
    if (this.disposed) return;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    if (!this.preloadedCore && this.prefs.sfxEnabled) {
      this.preloadedCore = true;
      for (const id of PRELOAD_SFX_IDS) {
        void this.loadBuffer(id);
      }
    }
  }

  play(cmdOrId: SfxPlayCommand | SfxId): void {
    if (this.disposed || this.hidden || !this.prefs.sfxEnabled) return;
    const cmd: SfxPlayCommand = typeof cmdOrId === "string" ? { id: cmdOrId } : cmdOrId;
    const spec = SFX_MANIFEST[cmd.id];
    if (!spec) return;

    const now = Date.now();
    const delayMs = Math.max(0, cmd.delayMs ?? 0);
    // 交错调度（delayMs > 0）允许同批多发；无延迟触发按冷却限流防同帧叠爆
    if (delayMs === 0) {
      const prev = this.lastPlayedAt.get(cmd.id) ?? -Infinity;
      if (now - prev < spec.cooldownMs) return;
      this.lastPlayedAt.set(cmd.id, now);
    }

    if (cmd.duckBgmMs && cmd.duckBgmMs > 0) {
      this.duckBgm(cmd.duckBgmMs);
    }

    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    const cached = this.buffers.get(cmd.id);
    if (cached) {
      this.scheduleVoice(ctx, cached, spec, cmd);
      return;
    }

    if (this.unavailable.has(cmd.id)) return;
    void this.loadBuffer(cmd.id).then((buf) => {
      if (!buf || this.disposed || this.hidden || !this.prefs.sfxEnabled) return;
      // 如果异步拉取超过了 400ms，说明已错过视觉帧，不补播陈旧音效
      if (Date.now() - now > 400) return;
      this.scheduleVoice(ctx, buf, spec, cmd);
    });
  }

  playBatch(cmds: readonly SfxPlayCommand[]): void {
    for (const cmd of cmds) {
      this.play(cmd);
    }
  }

  syncBgm(selection: BgmSelection | null): void {
    if (this.disposed) return;
    const prev = this.currentBgm;
    this.currentBgm = selection;

    if (
      prev &&
      selection &&
      prev.src === selection.src &&
      prev.paused === selection.paused &&
      prev.trackId === selection.trackId
    ) {
      return;
    }

    this.applyBgmState(false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.visibilityAc?.abort();
    this.abortRetry();
    this.clearFade();
    if (this.duckRestoreTimer) {
      clearTimeout(this.duckRestoreTimer);
      this.duckRestoreTimer = null;
    }

    if (this.bgmAudio) {
      try {
        this.bgmAudio.pause();
      } catch {
        // ignore
      }
      this.bgmAudio = null;
    }
    this.loadedBgmSrc = "";

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.sfxBusGain = null;
    }
    this.buffers.clear();
    this.loading.clear();
  }

  // ────────────────────────────────────── 内部：Web Audio SFX 管线

  private ensureContext(): AudioContextLike | null {
    if (this.ctx) return this.ctx;
    const ctx = this.createAudioContext();
    if (!ctx) return null;

    const sfxBus = ctx.createGain();
    const compressor = ctx.createDynamicsCompressor();
    const master = ctx.createGain();

    // 软限幅防削波参数（对标桌面/手游卡牌混音标准）
    try {
      compressor.threshold.value = -10;
      compressor.knee.value = 12;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.12;
    } catch {
      // 部分测试 mock 可能只提供简化 Gain/Compressor
    }

    sfxBus.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    this.ctx = ctx;
    this.sfxBusGain = sfxBus;
    this.masterGain = master;
    this.applySfxBusGain();
    return ctx;
  }

  private applySfxBusGain(): void {
    if (this.sfxBusGain) {
      this.sfxBusGain.gain.value = this.prefs.sfxEnabled ? this.prefs.sfxVolume : 0;
    }
    if (this.masterGain) {
      this.masterGain.gain.value = this.hidden ? 0 : 1;
    }
  }

  private loadBuffer(id: SfxId): Promise<AudioBuffer | null> {
    const cached = this.buffers.get(id);
    if (cached) return Promise.resolve(cached);
    if (this.unavailable.has(id)) return Promise.resolve(null);

    const inflight = this.loading.get(id);
    if (inflight) return inflight;

    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve(null);

    const spec = SFX_MANIFEST[id];
    const task = this.fetchFn(spec.src)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        this.buffers.set(id, decoded);
        this.loading.delete(id);
        return decoded;
      })
      .catch(() => {
        this.unavailable.add(id);
        this.loading.delete(id);
        return null;
      });

    this.loading.set(id, task);
    return task;
  }

  private scheduleVoice(
    ctx: AudioContextLike,
    buffer: AudioBuffer,
    spec: (typeof SFX_MANIFEST)[SfxId],
    cmd: SfxPlayCommand,
  ): void {
    if (!this.sfxBusGain || this.activeVoices >= MAX_CONCURRENT_VOICES) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const pitchRand = spec.pitchJitter > 0 ? 1 + (Math.random() * 2 - 1) * spec.pitchJitter : 1;
    const gainRand = spec.gainJitter > 0 ? 1 + (Math.random() * 2 - 1) * spec.gainJitter : 1;

    const pitch = Math.max(0.5, Math.min(2.0, (cmd.pitch ?? 1) * pitchRand));
    const gain = Math.max(0, Math.min(1.5, spec.baseGain * (cmd.gain ?? 1) * gainRand));

    source.playbackRate.value = pitch;
    const voiceGain = ctx.createGain();
    voiceGain.gain.value = gain;

    source.connect(voiceGain);
    voiceGain.connect(this.sfxBusGain);

    this.activeVoices++;
    source.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      try {
        source.disconnect();
        voiceGain.disconnect();
      } catch {
        // ignore
      }
    };

    const when = ctx.currentTime + Math.max(0, cmd.delayMs ?? 0) / 1000;
    try {
      source.start(when);
    } catch {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    }
  }

  // ────────────────────────────────────── 内部：单元素 BGM + 淡入淡出 + Ducking

  private ensureBgmAudio(): HTMLAudioElement | null {
    if (this.bgmAudio) return this.bgmAudio;
    if (typeof document === "undefined") return null;
    this.bgmAudio = this.createAudioElement();
    return this.bgmAudio;
  }

  private applyBgmVolume(): void {
    if (!this.bgmAudio) return;
    const v =
      this.prefs.bgmEnabled && !this.hidden
        ? Math.max(0, Math.min(1, this.prefs.bgmVolume * this.fadeFactor * this.duckFactor))
        : 0;
    try {
      this.bgmAudio.volume = v;
    } catch {
      // iOS Safari volume 只读，静默忽略
    }
  }

  private applyBgmState(fromUserGesture: boolean): void {
    const sel = this.currentBgm;

    // 关键不变量：关音乐时不创建/不赋值 src，零字节下载
    if (!this.prefs.bgmEnabled || !sel) {
      this.abortRetry();
      this.clearFade();
      if (this.bgmAudio) {
        try {
          this.bgmAudio.pause();
        } catch {
          // ignore
        }
      }
      return;
    }

    // 封印或切后台：只 pause，保留 src 与 currentTime
    if (sel.paused || this.hidden) {
      this.abortRetry();
      this.clearFade();
      if (this.bgmAudio) {
        try {
          this.bgmAudio.pause();
        } catch {
          // ignore
        }
      }
      return;
    }

    const audio = this.ensureBgmAudio();
    if (!audio) return;

    const switchingTrack = this.loadedBgmSrc !== "" && this.loadedBgmSrc !== sel.src;
    if (switchingTrack && !fromUserGesture && this.fadeOutMs > 0) {
      this.crossfadeTo(audio, sel.src);
      return;
    }

    this.clearFade();
    this.fadeFactor = 1;
    this.startBgmTrack(audio, sel.src);
  }

  private startBgmTrack(audio: HTMLAudioElement, src: string): void {
    this.abortRetry();
    if (this.loadedBgmSrc !== src) {
      this.loadedBgmSrc = src;
      audio.src = src;
    }
    this.applyBgmVolume();

    const p = audio.play();
    if (p && typeof p.catch === "function") {
      void p.catch(() => {
        if (this.disposed || !this.prefs.bgmEnabled || this.hidden || this.currentBgm?.paused) return;
        this.scheduleAutoplayRetry(audio);
      });
    }
  }

  private crossfadeTo(audio: HTMLAudioElement, nextSrc: string): void {
    this.clearFade();
    const stepsOut = Math.max(1, Math.round(this.fadeOutMs / BGM_RAMP_STEP_MS));
    let step = 0;
    const startFactor = this.fadeFactor;

    this.fadeTimer = setInterval(() => {
      if (this.disposed || !this.prefs.bgmEnabled || this.currentBgm?.src !== nextSrc) {
        this.clearFade();
        return;
      }
      step++;
      this.fadeFactor = Math.max(0, startFactor * (1 - step / stepsOut));
      this.applyBgmVolume();
      if (step >= stepsOut) {
        this.clearFade();
        this.loadedBgmSrc = nextSrc;
        audio.src = nextSrc;
        const p = audio.play();
        if (p && typeof p.catch === "function") {
          void p.catch(() => {
            if (!this.disposed && this.prefs.bgmEnabled && !this.currentBgm?.paused) {
              this.scheduleAutoplayRetry(audio);
            }
          });
        }
        this.fadeIn();
      }
    }, BGM_RAMP_STEP_MS);
  }

  private fadeIn(): void {
    if (this.fadeInMs <= 0) {
      this.fadeFactor = 1;
      this.applyBgmVolume();
      return;
    }
    const stepsIn = Math.max(1, Math.round(this.fadeInMs / BGM_RAMP_STEP_MS));
    let step = 0;
    this.fadeTimer = setInterval(() => {
      if (this.disposed || !this.prefs.bgmEnabled) {
        this.clearFade();
        return;
      }
      step++;
      this.fadeFactor = Math.min(1, step / stepsIn);
      this.applyBgmVolume();
      if (step >= stepsIn) {
        this.clearFade();
      }
    }, BGM_RAMP_STEP_MS);
  }

  private clearFade(): void {
    if (this.fadeTimer) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
  }

  private duckBgm(durationMs: number): void {
    if (!this.prefs.bgmEnabled || !this.bgmAudio) return;
    const targetUntil = Date.now() + durationMs;
    this.duckFactor = BGM_DUCK_FACTOR;
    this.applyBgmVolume();
    if (targetUntil > this.duckUntilMs) {
      this.duckUntilMs = targetUntil;
      if (this.duckRestoreTimer) clearTimeout(this.duckRestoreTimer);
      this.duckRestoreTimer = setTimeout(() => {
        this.duckRestoreTimer = null;
        this.duckUntilMs = 0;
        this.duckFactor = 1;
        this.applyBgmVolume();
      }, durationMs);
    }
  }

  private scheduleAutoplayRetry(audio: HTMLAudioElement): void {
    if (typeof document === "undefined") return;
    this.abortRetry();
    const ac = new AbortController();
    this.retryAc = ac;
    const retry = () => {
      if (this.disposed || !this.prefs.bgmEnabled || this.hidden || this.currentBgm?.paused) return;
      this.applyBgmVolume();
      const p = audio.play();
      if (p && typeof p.catch === "function") void p.catch(() => {});
    };
    document.addEventListener("pointerdown", retry, { once: true, signal: ac.signal });
  }

  private abortRetry(): void {
    if (this.retryAc) {
      this.retryAc.abort();
      this.retryAc = null;
    }
  }

  private onVisibilityChange(isHidden: boolean): void {
    if (this.hidden === isHidden) return;
    this.hidden = isHidden;
    this.applySfxBusGain();
    this.applyBgmState(false);
  }
}

/** SSR / 孤立单测兜底空驱动：安全吞掉所有调用，零副作用。 */
export class NoopAudioDriver implements AudioDriver {
  private prefs: AudioPrefs = DEFAULT_AUDIO_PREFS;
  play(): void {}
  playBatch(): void {}
  syncBgm(): void {}
  getPrefs(): AudioPrefs {
    return this.prefs;
  }
  setPrefs(patch: Partial<AudioPrefs>): AudioPrefs {
    this.prefs = { ...this.prefs, ...patch };
    return this.prefs;
  }
  unlock(): void {}
  dispose(): void {}
}
