"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_AUDIO_PREFS,
  type AudioDriver,
  type AudioPrefs,
  type BgmSelection,
  type SfxId,
  type SfxPlayCommand,
} from "@roft/client-core";
import { readAudioPrefs } from "./prefs";
import { NoopAudioDriver, WebAudioEngine } from "./web-audio-engine";

export interface AudioContextValue {
  prefs: AudioPrefs;
  bgm: BgmSelection | null;
  playSfx: (cmd: SfxPlayCommand | SfxId) => void;
  playBatch: (cmds: readonly SfxPlayCommand[]) => void;
  syncBgm: (selection: BgmSelection | null) => void;
  setPrefs: (patch: Partial<AudioPrefs>) => void;
  toggleSfx: () => void;
  toggleBgm: () => void;
  unlock: () => void;
}

const NOOP_DRIVER = new NoopAudioDriver();
const FALLBACK_VALUE: AudioContextValue = {
  prefs: DEFAULT_AUDIO_PREFS,
  bgm: null,
  playSfx: () => {},
  playBatch: () => {},
  syncBgm: () => {},
  setPrefs: () => {},
  toggleSfx: () => {},
  toggleBgm: () => {},
  unlock: () => {},
};

const AudioReactContext = createContext<AudioContextValue>(FALLBACK_VALUE);

/**
 * 全站音频 Provider（挂在 `app/layout.tsx` 根部）：
 * - SSR 首帧严格使用 `DEFAULT_AUDIO_PREFS`，避免与 `localStorage` 产生 Hydration 不一致；
 * - 客户端挂载后读取偏好，并在全站首次 `pointerdown` / `keydown` 时自动解锁 `AudioContext`。
 */
export function AudioProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefsState] = useState<AudioPrefs>(DEFAULT_AUDIO_PREFS);
  const [bgm, setBgm] = useState<BgmSelection | null>(null);
  const engineRef = useRef<AudioDriver | null>(null);

  const getEngine = useCallback((): AudioDriver => {
    if (typeof window === "undefined") return NOOP_DRIVER;
    if (!engineRef.current) {
      engineRef.current = new WebAudioEngine({ initialPrefs: DEFAULT_AUDIO_PREFS });
    }
    return engineRef.current;
  }, []);

  useEffect(() => {
    const engine = getEngine();
    const stored = readAudioPrefs();
    engine.setPrefs(stored);
    setPrefsState(stored);

    const ac = new AbortController();
    const onFirstGesture = () => {
      engine.unlock();
      ac.abort();
    };
    window.addEventListener("pointerdown", onFirstGesture, { passive: true, signal: ac.signal });
    window.addEventListener("keydown", onFirstGesture, { passive: true, signal: ac.signal });

    return () => {
      ac.abort();
      engine.dispose();
      engineRef.current = null;
    };
  }, [getEngine]);

  const setPrefs = useCallback(
    (patch: Partial<AudioPrefs>) => {
      const next = getEngine().setPrefs(patch);
      setPrefsState(next);
    },
    [getEngine],
  );

  const toggleSfx = useCallback(() => {
    const engine = getEngine();
    const cur = engine.getPrefs();
    const next = engine.setPrefs({ sfxEnabled: !cur.sfxEnabled });
    setPrefsState(next);
    if (next.sfxEnabled) {
      engine.unlock();
      engine.play("ui_click");
    }
  }, [getEngine]);

  const toggleBgm = useCallback(() => {
    const engine = getEngine();
    const cur = engine.getPrefs();
    const next = engine.setPrefs({ bgmEnabled: !cur.bgmEnabled });
    setPrefsState(next);
  }, [getEngine]);

  const playSfx = useCallback(
    (cmd: SfxPlayCommand | SfxId) => {
      getEngine().play(cmd);
    },
    [getEngine],
  );

  const playBatch = useCallback(
    (cmds: readonly SfxPlayCommand[]) => {
      getEngine().playBatch(cmds);
    },
    [getEngine],
  );

  const syncBgm = useCallback(
    (selection: BgmSelection | null) => {
      setBgm((prev) => {
        if (
          prev?.src === selection?.src &&
          prev?.paused === selection?.paused &&
          prev?.name === selection?.name
        ) {
          return prev;
        }
        return selection;
      });
      getEngine().syncBgm(selection);
    },
    [getEngine],
  );

  const unlock = useCallback(() => {
    getEngine().unlock();
  }, [getEngine]);

  const value = useMemo<AudioContextValue>(
    () => ({
      prefs,
      bgm,
      playSfx,
      playBatch,
      syncBgm,
      setPrefs,
      toggleSfx,
      toggleBgm,
      unlock,
    }),
    [prefs, bgm, playSfx, playBatch, syncBgm, setPrefs, toggleSfx, toggleBgm, unlock],
  );

  return <AudioReactContext.Provider value={value}>{children}</AudioReactContext.Provider>;
}

export function useAudio(): AudioContextValue {
  return useContext(AudioReactContext);
}
