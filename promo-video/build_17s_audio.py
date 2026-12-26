#!/usr/bin/env python3
"""
Build the 17-second AI-voiceover + real meme SFX master track:
  promo-video/out/janga-17s-voiceover.mp3

Pipeline:
1. Synthesizes part_a & part_b via edge-tts (en-US-AndrewMultilingualNeural,
   fallback en-US-BrianNeural) at rate="+12%".
2. Strips silent gaps > 150ms using FFmpeg silenceremove.
3. Normalizes voice clips to -14 LUFS (2-pass loudnorm) and real meme clips
   (vine-boom.mp3, faaah.mp3 from public/audio/memes/) to -12 LUFS.
4. Inserts a 1.8s meme SFX pocket between part_a and part_b, layers a subtle
   low-pass dark synth pulse bed at -26 dB RMS, and exports timeline.json
   plus word-level timings (via faster-whisper if available, else proportional).
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
import wave
from pathlib import Path
import numpy as np

PROMO_DIR = Path(__file__).resolve().parent
ROOT = PROMO_DIR.parent
PYLIBS = PROMO_DIR / ".pylibs"
if PYLIBS.exists():
    sys.path.insert(0, str(PYLIBS))

MEMES_DIR = ROOT / "public" / "audio" / "memes"
OUT_DIR = PROMO_DIR / "out"
CACHE = PROMO_DIR / ".cache17"
OUT_MP3 = OUT_DIR / "janga-17s-voiceover.mp3"
TIMELINE_JSON = CACHE / "timeline.json"

SR = 48000
POCKET_SEC = 1.80

TEXT_A = (
    "Discord charges for custom soundboards, so I built a free browser one. "
    "No download, no login. Just type four digits and you're in a live voice room "
    "with fourteen viral meme pads built straight into the call."
)
TEXT_B = (
    "Plus 3D Chess, Impostor, and Watch Party—all running on a zero-rupee server. "
    "It's called Jangamavaani. Link's in my bio—go ruin your friend's call."
)

VOICES = ["en-US-AndrewMultilingualNeural", "en-US-BrianNeural"]


async def tts_generate_pair(text_a: str, text_b: str, out_a: Path, out_b: Path, rate: str = "+22%") -> str:
    """Synthesize both clips with the exact same voice (retry transient 1006 errors)."""
    import edge_tts

    last_err = None
    for voice in VOICES:
        for attempt in range(2):
            try:
                ca = edge_tts.Communicate(text_a, voice=voice, rate=rate)
                await ca.save(str(out_a))
                await asyncio.sleep(0.35)
                cb = edge_tts.Communicate(text_b, voice=voice, rate=rate)
                await cb.save(str(out_b))
                if out_a.exists() and out_a.stat().st_size > 1000 and out_b.exists() and out_b.stat().st_size > 1000:
                    return voice
            except Exception as e:
                last_err = e
                print(f"  [warn] voice {voice} attempt {attempt+1} failed: {e}", flush=True)
                await asyncio.sleep(0.6)
    raise RuntimeError(f"All edge-tts voices failed: {last_err}")


def strip_silence(src: Path, dst: Path, max_gap: float = 0.15) -> None:
    af = (
        f"silenceremove="
        f"start_periods=1:start_duration=0.03:start_threshold=-42dB:"
        f"stop_periods=-1:stop_duration={max_gap:.2f}:stop_threshold=-42dB,"
        f"areverse,silenceremove=start_periods=1:start_duration=0.03:start_threshold=-42dB,areverse"
    )
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-af", af, "-ar", str(SR), "-ac", "2", str(dst)],
        check=True,
    )


def loudnorm_two_pass(src: Path, dst: Path, target_i: float = -14.0, target_tp: float = -1.0) -> dict:
    p1 = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(src),
            "-af", f"loudnorm=I={target_i}:TP={target_tp}:LRA=11:print_format=json",
            "-f", "null", "-",
        ],
        capture_output=True, text=True, check=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.DOTALL)
    if not m:
        raise RuntimeError(f"loudnorm parse failed:\n{p1.stderr[-500:]}")
    st = json.loads(m.group(0))
    # Handle very short SFX safely: fall back to single-pass if linear measurement has -inf
    if "-inf" in str(st.get("input_i", "")) or "-inf" in str(st.get("input_thresh", "")):
        af = f"loudnorm=I={target_i}:TP={target_tp}:LRA=11:print_format=json"
    else:
        af = (
            f"loudnorm=I={target_i}:TP={target_tp}:LRA=11:"
            f"measured_I={st['input_i']}:measured_TP={st['input_tp']}:"
            f"measured_LRA={st['input_lra']}:measured_thresh={st['input_thresh']}:"
            f"offset={st['target_offset']}:linear=true:print_format=json"
        )
    p2 = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(src),
            "-af", af,
            "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le",
            str(dst),
        ],
        capture_output=True, text=True, check=True,
    )
    m2 = re.search(r"\{[^{}]*\"output_i\"[^{}]*\}", p2.stderr, re.DOTALL)
    return json.loads(m2.group(0)) if m2 else st


def decode_stereo(path: Path, max_sec: float | None = None, fade_out: float = 0.08) -> np.ndarray:
    cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "2", "-ar", str(SR)]
    if max_sec is not None:
        cmd += ["-t", f"{max_sec:.3f}"]
    cmd += ["-f", "f32le", "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    arr = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).copy()
    fi = min(int(0.008 * SR), len(arr) // 4)
    fo = min(int(fade_out * SR), len(arr) // 2)
    if fi > 1:
        arr[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]
    if fo > 1:
        arr[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]
    return arr


def write_wav(path: Path, stereo: np.ndarray) -> None:
    clipped = np.clip(stereo, -0.99, 0.99)
    pcm = (clipped * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def build_clean_mix(
    part_a_wav: Path,
    part_b_wav: Path,
    vine_src: Path,
    faaah_src: Path,
    out_mp3: Path,
    sr: int = SR,
) -> dict:
    """
    Pulse-free FFmpeg mix: ONLY clean -14 LUFS voice (part_a, part_b) and
    real -12 LUFS meme SFX (vine-boom.mp3, faaah.mp3). Zero synthetic beds.
    """
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Re-normalize meme hits cleanly with crisp tails (120ms fade on faaah!)
    vine_trim = CACHE / "vine_clean_trim.wav"
    faaah_trim = CACHE / "faaah_clean_trim.wav"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(vine_src), "-t", "0.78",
         "-af", "afade=t=out:st=0.66:d=0.12", "-ar", str(sr), "-ac", "2", str(vine_trim)],
        check=True,
    )
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(faaah_src), "-t", "0.76",
         "-af", "afade=t=out:st=0.64:d=0.12", "-ar", str(sr), "-ac", "2", str(faaah_trim)],
        check=True,
    )
    vine_norm = CACHE / "vine_clean_norm.wav"
    faaah_norm = CACHE / "faaah_clean_norm.wav"
    lv = loudnorm_two_pass(vine_trim, vine_norm, target_i=-12.0, target_tp=-1.0)
    lf = loudnorm_two_pass(faaah_trim, faaah_norm, target_i=-12.0, target_tp=-1.0)

    def wav_dur(p: Path) -> float:
        return float(subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)],
            text=True,
        ).strip())

    # Apply subtle 40ms tail fade on part_a and part_b to guarantee zero noise tail
    pa_d = wav_dur(part_a_wav)
    pb_d = wav_dur(part_b_wav)
    v_d = wav_dur(vine_norm)
    f_d = wav_dur(faaah_norm)

    t_a_start = 0.06
    t_a_end = t_a_start + pa_d
    t_vine = t_a_end + 0.04
    t_vine_end = t_vine + v_d
    t_faaah = t_vine_end + 0.04
    t_faaah_end = t_faaah + f_d
    # Strict 150ms dead-silent gap after faaah fade-out before part_b starts
    t_b_start = t_faaah_end + 0.15
    t_b_end = t_b_start + pb_d
    total_dur = round(max(17.20, t_b_end + 0.45), 3)

    d_a = int(round(t_a_start * 1000))
    d_v = int(round(t_vine * 1000))
    d_f = int(round(t_faaah * 1000))
    d_b = int(round(t_b_start * 1000))

    # Mix ONLY the 4 clean stems with amix=normalize=0 (no noise boosting!) + peak limiter < -0.5 dB
    filter_complex = (
        f"[0:a]afade=t=out:st={max(0, pa_d-0.05):.3f}:d=0.05,adelay={d_a}|{d_a}[a0];"
        f"[1:a]adelay={d_v}|{d_v}[a1];"
        f"[2:a]afade=t=out:st={max(0, f_d-0.12):.3f}:d=0.12,adelay={d_f}|{d_f}[a2];"
        f"[3:a]afade=t=out:st={max(0, pb_d-0.05):.3f}:d=0.05,adelay={d_b}|{d_b}[a3];"
        f"[a0][a1][a2][a3]amix=inputs=4:duration=longest:dropout_transition=0:normalize=0,"
        f"apad=whole_dur={total_dur:.3f},alimiter=limit=0.90:level=false[out]"
    )
    master_wav = CACHE / "janga-17s-clean.wav"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(part_a_wav),
            "-i", str(vine_norm),
            "-i", str(faaah_norm),
            "-i", str(part_b_wav),
            "-filter_complex", filter_complex,
            "-map", "[out]",
            "-t", f"{total_dur:.3f}",
            "-ar", str(sr), "-ac", "2", "-c:a", "pcm_s16le",
            str(master_wav),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(master_wav),
            "-ar", str(sr), "-ac", "2", "-c:a", "libmp3lame", "-b:a", "192k",
            str(out_mp3),
        ],
        check=True,
    )
    return {
        "duration": total_dur,
        "t_a_start": round(t_a_start, 3),
        "t_a_end": round(t_a_end, 3),
        "t_vine": round(t_vine, 3),
        "t_vine_end": round(t_vine_end, 3),
        "t_faaah": round(t_faaah, 3),
        "t_faaah_end": round(t_faaah_end, 3),
        "t_b_start": round(t_b_start, 3),
        "t_b_end": round(t_b_end, 3),
        "vine_lufs": lv.get("output_i", "?"),
        "faaah_lufs": lf.get("output_i", "?"),
    }


def align_words_whisper(wav_path: Path, offset_s: float) -> list[dict]:
    """Use ~/.faceless-shorts/venv faster-whisper for exact word timestamps if installed."""
    venv_py = Path.home() / ".faceless-shorts" / "venv" / "bin" / "python"
    if not venv_py.exists():
        return []
    code = f"""
import json
from faster_whisper import WhisperModel
m = WhisperModel("small.en", device="cpu", compute_type="int8")
segs, _ = m.transcribe(r"{wav_path}", word_timestamps=True, language="en")
out = []
for s in segs:
    for w in (s.words or []):
        out.append({{"word": w.word.strip(), "start": round(w.start + {offset_s:.4f}, 3), "end": round(w.end + {offset_s:.4f}, 3)}})
print(json.dumps(out))
"""
    try:
        res = subprocess.run([str(venv_py), "-c", code], capture_output=True, text=True, timeout=60, check=True)
        for line in reversed(res.stdout.splitlines()):
            line = line.strip()
            if line.startswith("[") and line.endswith("]"):
                return json.loads(line)
    except Exception as e:
        print(f"  [warn] faster-whisper fallback to proportional timing: {e}", flush=True)
    return []


def proportional_words(text: str, start_s: float, dur_s: float) -> list[dict]:
    tokens = [w for w in text.replace("—", " ").split() if w]
    weights = [max(2, len(re.sub(r"[^a-zA-Z0-9]", "", w))) for w in tokens]
    total_w = sum(weights)
    cur = start_s
    out = []
    for tok, w in zip(tokens, weights):
        d = dur_s * (w / total_w)
        out.append({"word": tok, "start": round(cur, 3), "end": round(cur + d, 3)})
        cur += d
    return out


async def main_async() -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Use rate="+12%" first only if it fits 16–18s; +22% hits ~17.5s with exact script + 1.8s pocket.
    chosen_rate = "+22%"
    chosen_voice = ""
    for attempt_rate in ["+22%", "+26%", "+30%"]:
        pa_raw = CACHE / "part_a_raw.mp3"
        pb_raw = CACHE / "part_b_raw.mp3"
        chosen_voice = await tts_generate_pair(TEXT_A, TEXT_B, pa_raw, pb_raw, rate=attempt_rate)
        print(f"  [tts] rate={attempt_rate} | voice={chosen_voice} (both clips)", flush=True)

        pa_trim = CACHE / "part_a_trim.wav"
        pb_trim = CACHE / "part_b_trim.wav"
        strip_silence(pa_raw, pa_trim, max_gap=0.15)
        strip_silence(pb_raw, pb_trim, max_gap=0.15)

        a_dur = len(decode_stereo(pa_trim, fade_out=0.01)) / SR
        b_dur = len(decode_stereo(pb_trim, fade_out=0.01)) / SR
        proj_total = a_dur + POCKET_SEC + b_dur
        print(f"  [dur] part_a={a_dur:.2f}s + pocket={POCKET_SEC:.2f}s + part_b={b_dur:.2f}s = {proj_total:.2f}s", flush=True)
        chosen_rate = attempt_rate
        if 15.8 <= proj_total <= 17.65:
            break
        if proj_total < 15.8:
            break

    # Save standalone stripped part_a.mp3 and part_b.mp3 too (as requested)
    pa_norm_wav = CACHE / "part_a_norm.wav"
    pb_norm_wav = CACHE / "part_b_norm.wav"
    la = loudnorm_two_pass(pa_trim, pa_norm_wav, target_i=-14.0, target_tp=-1.0)
    lb = loudnorm_two_pass(pb_trim, pb_norm_wav, target_i=-14.0, target_tp=-1.0)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(pa_norm_wav), "-b:a", "192k", str(CACHE / "part_a.mp3")], check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(pb_norm_wav), "-b:a", "192k", str(CACHE / "part_b.mp3")], check=True)
    print(f"  [norm] part_a LUFS={la.get('output_i', '?')} | part_b LUFS={lb.get('output_i', '?')}", flush=True)

    # Build clean pulse-free mix via FFmpeg amix=normalize=0 + 120ms faaah fade + 150ms gap
    meta = build_clean_mix(
        pa_norm_wav,
        pb_norm_wav,
        MEMES_DIR / "vine-boom.mp3",
        MEMES_DIR / "faaah.mp3",
        OUT_MP3,
    )
    print(f"  [norm] vine-boom LUFS={meta['vine_lufs']} | faaah LUFS={meta['faaah_lufs']}", flush=True)

    t_a_start = meta["t_a_start"]
    t_a_end = meta["t_a_end"]
    t_vine = meta["t_vine"]
    t_faaah = meta["t_faaah"]
    t_b_start = meta["t_b_start"]
    t_b_end = meta["t_b_end"]
    total_dur = meta["duration"]
    a_arr = decode_stereo(pa_norm_wav, fade_out=0.01)
    b_arr = decode_stereo(pb_norm_wav, fade_out=0.01)

    # Word-level timings on post-trimmed voice clips
    print("  [align] extracting exact word timings via faster-whisper...", flush=True)
    words_a = align_words_whisper(pa_norm_wav, t_a_start) or proportional_words(TEXT_A, t_a_start, len(a_arr) / SR)
    words_b = align_words_whisper(pb_norm_wav, t_b_start) or proportional_words(TEXT_B, t_b_start, len(b_arr) / SR)

    timeline = {
        "voice": chosen_voice,
        "voiceRate": chosen_rate,
        "duration": round(total_dur, 3),
        "t_a_start": round(t_a_start, 3),
        "t_a_end": round(t_a_end, 3),
        "t_vine": round(t_vine, 3),
        "t_faaah": round(t_faaah, 3),
        "t_b_start": round(t_b_start, 3),
        "t_b_end": round(t_b_end, 3),
        "words_a": words_a,
        "words_b": words_b,
        "text_a": TEXT_A,
        "text_b": TEXT_B,
    }
    TIMELINE_JSON.write_text(json.dumps(timeline, indent=2), encoding="utf-8")

    # Report exact loudness of final MP3
    p_ln = subprocess.run(
        ["ffmpeg", "-i", str(OUT_MP3), "-af", "loudnorm=I=-14:TP=-1:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p_ln.stderr, re.DOTALL)
    ln_info = json.loads(m.group(0)) if m else {}
    print(f"\nMaster saved: {OUT_MP3} ({OUT_MP3.stat().st_size // 1024} KB)")
    print(f"Duration: {total_dur:.3f}s | Overall I={ln_info.get('input_i', '?')} LUFS | TP={ln_info.get('input_tp', '?')} dBTP")
    print(f"Timeline: part_a [{t_a_start:.2f}s–{t_a_end:.2f}s] -> VINE @{t_vine:.2f}s -> FAAAH @{t_faaah:.2f}s -> part_b [{t_b_start:.2f}s–{t_b_end:.2f}s]")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main_async()))
