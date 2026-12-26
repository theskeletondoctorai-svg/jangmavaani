#!/usr/bin/env python3
"""
Procedural copyright-free dark synth / lo-fi soundtrack + real meme audio mixer
for Jangamavaani Launch Promo (34.0s, 48kHz stereo, normalized to -14 LUFS).

Mixes synthesized drums, sub bass, glass arpeggios, warm lo-fi chords, risers,
whooshes, tactile OTP clicks, thermal zip foley, and 3 real micro-hits directly
from ../public/audio/memes/ (vine-boom.mp3, faaah.mp3, anime-wow.mp3) with
clean ducking against the backing bed.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
import numpy as np

PROMO_DIR = Path(__file__).resolve().parent
ROOT = PROMO_DIR.parent
MEMES_DIR = ROOT / "public" / "audio" / "memes"
CACHE_DIR = PROMO_DIR / ".cache"
OUT_WAV = CACHE_DIR / "promo_mix_lufs14.wav"
RAW_WAV = CACHE_DIR / "promo_mix_raw.wav"

SR = 48000
DURATION = 34.0
N = int(SR * DURATION)
BPM = 120.0
BEAT = 60.0 / BPM  # 0.50 s


def midi_to_hz(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def write_wav_stereo(path: Path, stereo: np.ndarray) -> None:
    import wave
    clipped = np.clip(stereo, -0.99, 0.99)
    pcm = (clipped * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def decode_meme(filename: str, max_sec: float | None = None, fade_out: float = 0.14) -> np.ndarray:
    """Decode an MP3 from public/audio/memes/ to float32 stereo at 48kHz."""
    src = MEMES_DIR / filename
    if not src.exists():
        raise FileNotFoundError(f"Missing meme audio: {src}")
    cmd = ["ffmpeg", "-v", "error", "-i", str(src), "-ac", "2", "-ar", str(SR)]
    if max_sec is not None:
        cmd += ["-t", f"{max_sec:.3f}"]
    cmd += ["-f", "f32le", "-"]
    proc = subprocess.run(cmd, check=True, capture_output=True)
    arr = np.frombuffer(proc.stdout, dtype=np.float32).reshape(-1, 2).copy()
    # Gentle RMS normalization so every meme micro-hit sits cleanly
    rms = float(np.sqrt(np.mean(arr ** 2) + 1e-9))
    target_rms = 0.22
    gain = min(2.2, target_rms / max(rms, 1e-4))
    arr *= gain
    # Tiny anti-click fade in/out
    fi = min(int(0.008 * SR), len(arr) // 4)
    fo = min(int(fade_out * SR), len(arr) // 2)
    if fi > 1:
        arr[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]
    if fo > 1:
        arr[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]
    return np.clip(arr, -0.95, 0.95)


def add_stereo(buf: np.ndarray, sig: np.ndarray, start_s: float, gain: float = 1.0) -> None:
    i0 = int(start_s * SR)
    if i0 >= N or i0 + len(sig) <= 0:
        return
    s0 = max(0, -i0)
    d0 = max(0, i0)
    length = min(len(sig) - s0, N - d0)
    if length > 0:
        buf[d0 : d0 + length] += sig[s0 : s0 + length] * gain


def add_mono_pan(buf: np.ndarray, mono: np.ndarray, start_s: float, gain: float = 1.0, pan: float = 0.0) -> None:
    # Equal-power pan (-1 left, +1 right)
    angle = (pan + 1.0) * (np.pi / 4.0)
    lg = float(np.cos(angle)) * gain
    rg = float(np.sin(angle)) * gain
    i0 = int(start_s * SR)
    if i0 >= N or i0 + len(mono) <= 0:
        return
    s0 = max(0, -i0)
    d0 = max(0, i0)
    length = min(len(mono) - s0, N - d0)
    if length > 0:
        seg = mono[s0 : s0 + length]
        buf[d0 : d0 + length, 0] += seg * lg
        buf[d0 : d0 + length, 1] += seg * rg


def one_pole_lp(x: np.ndarray, cutoff_hz: float) -> np.ndarray:
    """Fast vectorized-ish simple RC low-pass using scipy if available, else FFT filter."""
    # Exact zero-phase-free crisp FFT shelving/LP for clean offline synth beds
    freqs = np.fft.rfftfreq(len(x), d=1.0 / SR)
    spec = np.fft.rfft(x)
    # Smooth Butterworth-like 2nd-order rolloff
    resp = 1.0 / np.sqrt(1.0 + (freqs / max(cutoff_hz, 20.0)) ** 4)
    return np.fft.irfft(spec * resp, n=len(x)).astype(np.float32)


def bandpass_fft(x: np.ndarray, lo_hz: float, hi_hz: float) -> np.ndarray:
    freqs = np.fft.rfftfreq(len(x), d=1.0 / SR)
    spec = np.fft.rfft(x)
    hp = 1.0 - 1.0 / np.sqrt(1.0 + (freqs / max(lo_hz, 15.0)) ** 4)
    lp = 1.0 / np.sqrt(1.0 + (freqs / max(hi_hz, 40.0)) ** 4)
    return np.fft.irfft(spec * hp * lp, n=len(x)).astype(np.float32)


def synth_kick(dur: float = 0.28) -> np.ndarray:
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    f = 48.0 + 115.0 * np.exp(-t * 24.0)
    phase = 2.0 * np.pi * np.cumsum(f) / SR
    body = np.sin(phase) * np.exp(-t * 9.5)
    click = np.sin(2.0 * np.pi * 1900.0 * t) * np.exp(-t * 140.0) * 0.22
    out = np.tanh((body + click) * 1.45) * 0.72
    return out.astype(np.float32)


def synth_snare(rng: np.random.Generator, dur: float = 0.16) -> np.ndarray:
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    noise = rng.standard_normal(len(t)).astype(np.float32)
    noise_bp = bandpass_fft(noise, 1100.0, 6800.0) * np.exp(-t * 24.0)
    tone = np.sin(2.0 * np.pi * (195.0 - 65.0 * np.minimum(1.0, t * 20.0)) * t) * np.exp(-t * 32.0)
    return ((noise_bp * 0.55 + tone * 0.35)).astype(np.float32)


def synth_hat(rng: np.random.Generator, open_hat: bool = False) -> np.ndarray:
    dur = 0.11 if open_hat else 0.042
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    noise = rng.standard_normal(len(t)).astype(np.float32)
    hp = bandpass_fft(noise, 6500.0, 14500.0)
    decay = 28.0 if open_hat else 78.0
    return (hp * np.exp(-t * decay) * 0.26).astype(np.float32)


def synth_bass_note(midi: float, dur: float, cutoff: float = 420.0) -> np.ndarray:
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    hz = midi_to_hz(midi)
    # Warm detuned sub + soft saw harmonic
    saw1 = 2.0 * ((t * hz) % 1.0) - 1.0
    saw2 = 2.0 * ((t * hz * 1.004) % 1.0) - 1.0
    sub = np.sin(2.0 * np.pi * hz * t)
    raw = (0.48 * sub + 0.28 * saw1 + 0.24 * saw2).astype(np.float32)
    flt = one_pole_lp(raw, cutoff)
    env = np.minimum(1.0, t / 0.012) * np.exp(-t * 2.2)
    env[-min(int(0.02 * SR), len(env)) :] *= np.linspace(1.0, 0.0, min(int(0.02 * SR), len(env)))
    return (flt * env * 0.58).astype(np.float32)


def synth_pluck(midi: float, dur: float = 0.34) -> np.ndarray:
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    hz = midi_to_hz(midi)
    tone = (
        0.60 * np.sin(2.0 * np.pi * hz * t)
        + 0.28 * np.sin(2.0 * np.pi * hz * 2.0 * t) * np.exp(-t * 14.0)
        + 0.12 * np.sin(2.0 * np.pi * hz * 3.0 * t) * np.exp(-t * 22.0)
    )
    env = np.minimum(1.0, t / 0.004) * np.exp(-t * 9.5)
    return (tone * env * 0.25).astype(np.float32)


def synth_pad_chord(midis: list[float], dur: float, cutoff: float = 1100.0) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    left = np.zeros(n, dtype=np.float32)
    right = np.zeros(n, dtype=np.float32)
    for i, m in enumerate(midis):
        hz = midi_to_hz(m)
        det = 1.0 + (i - 1.5) * 0.003
        sig_l = np.sin(2.0 * np.pi * hz * det * t) + 0.32 * (2.0 * ((t * hz * 0.998) % 1.0) - 1.0)
        sig_r = np.sin(2.0 * np.pi * hz / det * t) + 0.32 * (2.0 * ((t * hz * 1.002) % 1.0) - 1.0)
        left += sig_l.astype(np.float32)
        right += sig_r.astype(np.float32)
    left = one_pole_lp(left / max(len(midis), 1), cutoff)
    right = one_pole_lp(right / max(len(midis), 1), cutoff)
    att = min(int(0.28 * SR), n // 3)
    rel = min(int(0.45 * SR), n // 3)
    env = np.ones(n, dtype=np.float32)
    env[:att] = np.linspace(0.0, 1.0, att)
    env[-rel:] = np.linspace(1.0, 0.0, rel)
    return np.stack([left * env, right * env], axis=1) * 0.30


def synth_whoosh(rng: np.random.Generator, dur: float = 0.48, rising: bool = True) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    u = t / dur
    env = np.sin(np.pi * u) ** 1.6
    noise = rng.standard_normal(n).astype(np.float32)
    lo = bandpass_fft(noise, 180.0, 900.0)
    hi = bandpass_fft(noise, 950.0, 5800.0)
    mix = (lo * (1.0 - u) + hi * u) if rising else (hi * (1.0 - u) + lo * u)
    pan_l = np.sqrt(1.0 - u * 0.85)
    pan_r = np.sqrt(0.15 + u * 0.85)
    return np.stack([mix * env * pan_l, mix * env * pan_r], axis=1) * 0.45


def synth_riser(rng: np.random.Generator, dur: float = 1.4) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    u = t / dur
    f = 160.0 * (2.0 ** (u * 2.8))
    ph = 2.0 * np.pi * np.cumsum(f) / SR
    tone = np.sin(ph) * (u ** 2.2) * 0.16
    noise = bandpass_fft(rng.standard_normal(n).astype(np.float32), 700.0, 6200.0) * (u ** 2.0) * 0.22
    mono = (tone + noise).astype(np.float32)
    return np.stack([mono * 0.9, mono * 1.0], axis=1)


def synth_otp_click(idx: int) -> np.ndarray:
    dur = 0.09
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    # Ascends C5, E5, G5, B5 — clean hardware detent feel
    notes = [72, 76, 79, 83]
    hz = midi_to_hz(notes[idx % len(notes)])
    tone = np.sin(2.0 * np.pi * hz * t) * np.exp(-t * 48.0) * 0.26
    click = np.sin(2.0 * np.pi * 2400.0 * t) * np.exp(-t * 220.0) * 0.16
    return (tone + click).astype(np.float32)


def synth_lock_chord() -> np.ndarray:
    # Signal Mint lock-on chime (C5 + G5 + D6)
    return synth_pad_chord([72, 79, 83, 86], 0.85, cutoff=4200.0) * 0.95


def synth_thermal_zip(rng: np.random.Generator, dur: float = 0.36) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    pulse = 0.5 + 0.5 * np.sign(np.sin(2.0 * np.pi * 42.0 * t))
    noise = bandpass_fft(rng.standard_normal(n).astype(np.float32), 2000.0, 8200.0)
    env = np.minimum(1.0, t / 0.02) * np.minimum(1.0, (dur - t) / 0.05)
    return (noise * (0.35 + 0.65 * pulse) * env * 0.20).astype(np.float32)


def build_duck_envelope(duck_windows: list[tuple[float, float, float]]) -> np.ndarray:
    """Create smooth sidechain ducking envelope (gain multiplier) for backing bed."""
    env = np.ones(N, dtype=np.float32)
    for start, end, depth in duck_windows:
        i0 = max(0, int((start - 0.04) * SR))
        i1 = min(N, int(start * SR))
        i2 = min(N, int(end * SR))
        i3 = min(N, int((end + 0.22) * SR))
        if i1 > i0:
            env[i0:i1] = np.minimum(env[i0:i1], np.linspace(1.0, depth, i1 - i0))
        if i2 > i1:
            env[i1:i2] = np.minimum(env[i1:i2], depth)
        if i3 > i2:
            env[i2:i3] = np.minimum(env[i2:i3], np.linspace(depth, 1.0, i3 - i2))
    return env


def run_loudnorm_two_pass(src: Path, dst: Path) -> dict:
    # Pass 1: measure loudness
    p1 = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(src),
            "-af", "loudnorm=I=-14:TP=-1.0:LRA=9:print_format=json",
            "-f", "null", "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.DOTALL)
    if not m:
        raise RuntimeError(f"Could not parse loudnorm stats:\n{p1.stderr[-600:]}")
    stats = json.loads(m.group(0))
    # Pass 2: apply linear two-pass normalization to -14.0 LUFS
    af = (
        f"loudnorm=I=-14:TP=-1.0:LRA=9:"
        f"measured_I={stats['input_i']}:"
        f"measured_TP={stats['input_tp']}:"
        f"measured_LRA={stats['input_lra']}:"
        f"measured_thresh={stats['input_thresh']}:"
        f"offset={stats['target_offset']}:linear=true:print_format=json"
    )
    p2 = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(src),
            "-af", af,
            "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le",
            str(dst),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    m2 = re.search(r"\{[^{}]*\"output_i\"[^{}]*\}", p2.stderr, re.DOTALL)
    return json.loads(m2.group(0)) if m2 else stats


def main() -> int:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(4821)

    bed = np.zeros((N, 2), dtype=np.float32)
    fx = np.zeros((N, 2), dtype=np.float32)

    kick = synth_kick()
    snare = synth_snare(rng)
    hat_c = synth_hat(rng, False)
    hat_o = synth_hat(rng, True)

    # Dark Obsidian chord progression in A minor (2.0s per chord)
    # Am9 -> Fmaj7 -> G6 -> Em7
    chords = [
        [45, 52, 55, 59, 64],  # Am9
        [41, 48, 52, 55, 60],  # Fmaj7
        [43, 50, 52, 55, 59],  # G6
        [40, 47, 50, 55, 59],  # Em7
    ]
    bass_roots = [33, 29, 31, 28]  # A1, F1, G1, E1
    arp_notes = [
        [69, 72, 76, 79, 83, 76, 72, 79],
        [65, 69, 72, 76, 79, 72, 69, 76],
        [67, 71, 74, 79, 83, 74, 71, 79],
        [64, 67, 71, 74, 79, 71, 67, 74],
    ]

    # 1. Atmospheric Obsidian pads across the entire track
    t_bar = 0.0
    idx = 0
    while t_bar < 33.5:
        dur = min(2.15, DURATION - t_bar)
        cutoff = 620.0 if t_bar < 3.0 else (1380.0 if 19.5 <= t_bar < 25.5 else 980.0)
        pad = synth_pad_chord(chords[idx % 4], dur, cutoff=cutoff)
        gain = 0.42 if t_bar < 3.0 else (0.52 if 19.5 <= t_bar < 25.5 else (0.62 if t_bar >= 30.0 else 0.36))
        add_stereo(bed, pad, t_bar, gain=gain)
        t_bar += 2.0
        idx += 1

    # 2. Driving Dark Synth / Lo-Fi beat (3.0s -> 30.0s)
    beat_i = 0
    t = 0.0
    while t < 30.0:
        bar_idx = int(t // 2.0) % 4
        # Hook tension ticks (0.5s -> 2.8s)
        if 0.5 <= t < 3.0:
            add_mono_pan(bed, hat_c, t, gain=0.45, pan=-0.12 if beat_i % 2 == 0 else 0.12)
            add_mono_pan(bed, hat_c, t + 0.25, gain=0.25, pan=0.22)
        elif t >= 3.0:
            in_watch = 19.5 <= t < 25.5
            # Kicks: four-on-floorish punch, relaxed in Watch/Vibe section
            if in_watch:
                if beat_i % 4 in (0, 2):
                    add_mono_pan(bed, kick, t, gain=0.72)
                if beat_i % 4 == 3:
                    add_mono_pan(bed, kick, t + 0.25, gain=0.38)
            else:
                add_mono_pan(bed, kick, t, gain=0.86 if beat_i % 2 == 0 else 0.62)
            # Snare on beats 2 & 4
            if beat_i % 2 == 1:
                add_mono_pan(bed, snare, t, gain=0.46 if in_watch else 0.56, pan=0.04)
            # Hi-hats (eighth + subtle 16th syncopation)
            add_mono_pan(bed, hat_o if (beat_i % 4 == 2 and not in_watch) else hat_c, t + 0.25, gain=0.42, pan=0.22)
            if not in_watch and beat_i % 2 == 1:
                add_mono_pan(bed, hat_c, t + 0.375, gain=0.22, pan=-0.25)
            # Sub bass pulse
            b_cut = 300.0 if in_watch else (520.0 if t >= 25.5 else 420.0)
            b_dur = 0.44 if not in_watch else 0.85
            if (not in_watch) or (beat_i % 2 == 0):
                bnote = synth_bass_note(bass_roots[bar_idx], b_dur, cutoff=b_cut)
                add_mono_pan(bed, bnote, t, gain=0.72 if not in_watch else 0.58)
            # Glass cyan arpeggio in Play Together (13.0–19.5s) & Tech Flex (25.5–30.0s)
            if (13.0 <= t < 19.5) or (25.5 <= t < 30.0):
                pat = arp_notes[bar_idx]
                for step in range(2):
                    ni = (beat_i * 2 + step) % len(pat)
                    pan = -0.35 if step == 0 else 0.35
                    add_mono_pan(bed, synth_pluck(pat[ni]), t + step * 0.25, gain=0.58, pan=pan)
            elif 3.0 <= t < 13.0:
                # Subtle spaced plucks
                if beat_i % 2 == 0:
                    add_mono_pan(bed, synth_pluck(arp_notes[bar_idx][beat_i % 8], 0.42), t + 0.25, gain=0.28, pan=-0.2)
        t += BEAT
        beat_i += 1

    # End-card clean bass impact at 30.0s
    add_mono_pan(bed, kick, 30.0, gain=0.90)
    add_mono_pan(bed, synth_bass_note(33, 2.8, cutoff=240.0), 30.0, gain=0.68)

    # 3. Real Meme Micro-Hits directly from public/audio/memes/
    vine_boom = decode_meme("vine-boom.mp3", max_sec=1.25, fade_out=0.28)
    faaah = decode_meme("faaah.mp3", max_sec=1.05, fade_out=0.18)
    anime_wow = decode_meme("anime-wow.mp3", max_sec=1.45, fade_out=0.35)

    # Cue placements
    meme_cues = [
        ("vine-boom (hook drop)", vine_boom, 0.06, 0.92, 1.25),
        ("vine-boom (soundboard hit 1)", vine_boom, 8.15, 0.72, 0.95),
        ("faaah (soundboard hit 2)", faaah, 9.55, 0.78, 1.05),
        ("anime-wow (soundboard hit 3)", anime_wow, 11.15, 0.74, 1.45),
    ]
    duck_windows: list[tuple[float, float, float]] = []
    for label, sig, start, gain, dur in meme_cues:
        add_stereo(fx, sig, start, gain=gain)
        duck_windows.append((start, start + dur, 0.34))
        print(f"  [meme] {label} @ {start:.2f}s (gain={gain})")

    # 4. Risers, whooshes & tactile UI foley
    add_stereo(fx, synth_riser(rng, 1.1), 1.85, gain=0.72)
    add_stereo(fx, synth_whoosh(rng, 0.42, True), 2.82, gain=0.60)
    add_stereo(fx, synth_whoosh(rng, 0.42, False), 7.25, gain=0.52)
    add_stereo(fx, synth_whoosh(rng, 0.45, True), 12.78, gain=0.56)
    add_stereo(fx, synth_whoosh(rng, 0.46, False), 19.28, gain=0.50)
    add_stereo(fx, synth_riser(rng, 1.25), 24.20, gain=0.65)
    add_stereo(fx, synth_whoosh(rng, 0.50, True), 29.72, gain=0.62)

    # 4-digit OTP keystrokes (4-8-2-1) + green lock-on chime
    for i, ts in enumerate([3.85, 4.25, 4.65, 5.05]):
        add_mono_pan(fx, synth_otp_click(i), ts, gain=0.78, pan=-0.18 + i * 0.12)
    add_stereo(fx, synth_lock_chord(), 5.45, gain=0.66)

    # Thermal printer receipt zip foley during Watch/Vibe/Print Memories
    add_mono_pan(fx, synth_thermal_zip(rng, 0.42), 21.85, gain=0.65, pan=0.18)

    # Smooth ducking on backing bed around meme hits
    bed *= build_duck_envelope(duck_windows)[:, None]

    # Combine & master soft limiter + fade-out at 33.4s..34.0s
    mix = bed + fx
    fade_out_n = int(0.65 * SR)
    mix[-fade_out_n:] *= np.linspace(1.0, 0.0, fade_out_n)[:, None]
    fade_in_n = int(0.012 * SR)
    mix[:fade_in_n] *= np.linspace(0.0, 1.0, fade_in_n)[:, None]
    # Gentle musical bus saturation so transients stay punchy before loudnorm
    mix = np.tanh(mix * 1.12) * 0.88

    write_wav_stereo(RAW_WAV, mix)
    stats = run_loudnorm_two_pass(RAW_WAV, OUT_WAV)
    print(f"Audio mastered: {OUT_WAV} | LUFS={stats.get('output_i', '?')} | TP={stats.get('output_tp', '?')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
