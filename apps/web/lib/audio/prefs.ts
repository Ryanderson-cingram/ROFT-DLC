import { DEFAULT_AUDIO_PREFS, type AudioPrefs } from "@roft/client-core";

export const AUDIO_PREFS_STORAGE_KEY = "roft:audio:prefs:v1";
const LEGACY_BGM_STORAGE_KEY = "roft:bgm";

export function clampVolume(v: unknown, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(1, Number(v.toFixed(3))));
}

/**
 * 安全读取本地音频偏好（完整 `try/catch` 防止「拦截所有 cookie」模式抛 SecurityError 导致白屏）。
 * 若新键不存在，则平滑兼容迁移旧版 `roft:bgm` 开关偏好。
 */
export function readAudioPrefs(): AudioPrefs {
  try {
    const raw = window.localStorage.getItem(AUDIO_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AudioPrefs> | null;
      if (parsed && typeof parsed === "object") {
        return {
          sfxEnabled:
            typeof parsed.sfxEnabled === "boolean" ? parsed.sfxEnabled : DEFAULT_AUDIO_PREFS.sfxEnabled,
          sfxVolume: clampVolume(parsed.sfxVolume, DEFAULT_AUDIO_PREFS.sfxVolume),
          bgmEnabled:
            typeof parsed.bgmEnabled === "boolean" ? parsed.bgmEnabled : DEFAULT_AUDIO_PREFS.bgmEnabled,
          bgmVolume: clampVolume(parsed.bgmVolume, DEFAULT_AUDIO_PREFS.bgmVolume),
        };
      }
    }
    const legacyBgm = window.localStorage.getItem(LEGACY_BGM_STORAGE_KEY);
    if (legacyBgm === "on" || legacyBgm === "off") {
      return {
        ...DEFAULT_AUDIO_PREFS,
        bgmEnabled: legacyBgm === "on",
      };
    }
  } catch {
    // 隐私模式 / cookie 全拦时静默回落默认偏好
  }
  return DEFAULT_AUDIO_PREFS;
}

export function writeAudioPrefs(prefs: AudioPrefs): void {
  try {
    window.localStorage.setItem(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 写不进仅记不住，不中断牌桌运行
  }
}
