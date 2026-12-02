#!/usr/bin/env bash
# 批量规范化免费商用 / 免版税原始音效素材：
# 1. 裁切开头与结尾静音（-48 dBFS 阈值 + 2ms 防咔哒淡入），消除纸牌与按键手感延迟；
# 2. 响度归一化（-16 dBFS RMS / True Peak -1.5 dBFS），确保多来源素材混音一致；
# 3. 编码为全平台兼容（Chrome / Firefox / Safari / iOS / 微信小程序）的单声道 44.1kHz 96kbps AAC-LC (.m4a)。
#
# 支持两种环境：优先使用 ffmpeg，macOS 无 ffmpeg 时自动回退到原生 afconvert + Python3。
#
# 用法：
#   ./scripts/process-sfx.sh <raw_sfx_dir> [output_dir]

set -euo pipefail

RAW_DIR="${1:-}"
OUT_DIR="${2:-apps/web/public/sfx}"

if [[ -z "$RAW_DIR" || ! -d "$RAW_DIR" ]]; then
  echo "用法：$0 <raw_sfx_dir> [output_dir]" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

if command -v ffmpeg >/dev/null 2>&1; then
  shopt -s nullglob
  COUNT=0
  for f in "$RAW_DIR"/*.{wav,ogg,mp3,flac,aiff,m4a}; do
    base="$(basename "${f%.*}")"
    clean="$(printf '%s' "$base" | tr '[:upper:] -' '[:lower:]__' | tr -cd 'a-z0-9_')"
    out="$OUT_DIR/${clean}.m4a"
    echo "[ffmpeg] $f -> $out"
    ffmpeg -y -hide_banner -loglevel error \
      -i "$f" \
      -af "silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.005,loudnorm=I=-16:TP=-1.5:LRA=11" \
      -ac 1 -ar 44100 -c:a aac -b:a 96k \
      "$out"
    COUNT=$((COUNT + 1))
  done
  echo "完成：共规范化 ${COUNT} 条音效至 ${OUT_DIR}"
elif command -v afconvert >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  python3 - "$RAW_DIR" "$OUT_DIR" <<'PY'
import array, math, os, re, struct, subprocess, sys, tempfile, wave

raw_dir, out_dir = sys.argv[1], sys.argv[2]
exts = (".wav", ".ogg", ".mp3", ".flac", ".aiff", ".m4a")

def read_pcm16_wav(path):
    with open(path, "rb") as f:
        data = f.read()
    pos, nch, sr, pcm = 12, 1, 44100, b""
    while pos + 8 <= len(data):
        cid = data[pos:pos+4]
        csz = struct.unpack_from("<I", data, pos + 4)[0]
        body = data[pos+8:pos+8+csz]
        if cid == b"fmt ":
            _, nch, sr = struct.unpack_from("<HHI", body, 0)
        elif cid == b"data":
            pcm = body
            break
        pos += 8 + csz + (csz & 1)
    s = array.array("h")
    s.frombytes(pcm)
    mono = [sum(s[i:i+nch]) / nch / 32768.0 for i in range(0, len(s), nch)] if nch > 1 else [x / 32768.0 for x in s]
    return sr, mono

def master_wav(in_wav, out_wav):
    sr, mono = read_pcm16_wav(in_wav)
    thresh = 10 ** (-48 / 20)
    start = 0
    while start < len(mono) and abs(mono[start]) < thresh:
        start += 1
    end = len(mono) - 1
    while end > start and abs(mono[end]) < thresh:
        end -= 1
    trimmed = mono[max(0, start - int(sr * 0.001)):min(len(mono), end + int(sr * 0.010))] or mono
    rms = math.sqrt(sum(x * x for x in trimmed) / max(1, len(trimmed)))
    peak = max((abs(x) for x in trimmed), default=1e-6)
    gain = min(10 ** (-16 / 20) / max(rms, 1e-6), 10 ** (-1.5 / 20) / max(peak, 1e-6))
    normed = [max(-1.0, min(1.0, x * gain)) for x in trimmed]
    for i in range(min(int(sr * 0.002), len(normed) // 4)):
        normed[i] *= i / max(1, int(sr * 0.002))
    for i in range(min(int(sr * 0.005), len(normed) // 4)):
        normed[-(i + 1)] *= i / max(1, int(sr * 0.005))
    pcm = array.array("h", (int(round(x * 32767.0)) for x in normed))
    with wave.open(out_wav, "wb") as out:
        out.setnchannels(1); out.setsampwidth(2); out.setframerate(sr); out.writeframes(pcm.tobytes())

count = 0
with tempfile.TemporaryDirectory() as tmp:
    for fn in sorted(os.listdir(raw_dir)):
        if not fn.lower().endswith(exts):
            continue
        clean = re.sub(r"[^a-z0-9_]", "", os.path.splitext(fn)[0].lower().replace("-", "_").replace(" ", "_"))
        src = os.path.join(raw_dir, fn)
        dec = os.path.join(tmp, f"{clean}.dec.wav")
        mas = os.path.join(tmp, f"{clean}.mas.wav")
        out = os.path.join(out_dir, f"{clean}.m4a")
        print(f"[afconvert] {src} -> {out}")
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@44100", "-c", "1", src, dec], check=True)
        master_wav(dec, mas)
        subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-b", "96000", mas, out], check=True)
        count += 1
print(f"完成：共规范化 {count} 条音效至 {out_dir}")
PY
else
  echo "错误：需要 ffmpeg 或 macOS afconvert + python3。" >&2
  exit 1
fi
