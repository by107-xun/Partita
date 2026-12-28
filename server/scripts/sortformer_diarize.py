#!/usr/bin/env python3
"""Streaming Sortformer v2.1 diarization worker for Partita.

Supports:
  - One-shot:  python sortformer_diarize.py --model <onnx> --wav <16k_mono_wav> [--threads 2]
  - Persistent JSON-lines server: python sortformer_diarize.py --model <onnx> --serve [--threads 2]
    Input line:  {"wav": "<path>"}
    Output line: {"ok": true, "engine": "sortformer", "segments": [...], "overlaps": [...]}

Model license note: nvidia/diar_streaming_sortformer_4spk-v2.1 (NVIDIA Open Model License).
"""
import argparse
import json
import sys
import wave
from pathlib import Path

import numpy as np


def _load_sortformer_module(voice_lab_parent: str | None):
    if voice_lab_parent:
        p = str(Path(voice_lab_parent).resolve())
        if p not in sys.path:
            sys.path.insert(0, p)
    from voice_lab import sortformer as sf
    return sf


def read_wav_16k_mono(wav_path: str) -> np.ndarray:
    with wave.open(wav_path, "rb") as w:
        ch = w.getnchannels()
        sr = w.getframerate()
        sw = w.getsampwidth()
        if ch != 1 or sr != 16000 or sw != 2:
            raise ValueError(f"Expected 16kHz mono 16-bit PCM WAV, got {sr}Hz/{ch}ch/{sw*8}bit")
        raw = w.readframes(w.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def split_turns_with_overlaps(raw_segs: list[tuple[float, float, int]], min_dur: float = 0.15) -> tuple[list[dict], list[dict]]:
    """Split per-speaker active spans into non-overlapping chronological turns with explicit overlap flag."""
    if not raw_segs:
        return [], []
    pts = sorted({a for a, _, _ in raw_segs} | {b for _, b, _ in raw_segs})
    atomic: list[dict] = []
    for i in range(len(pts) - 1):
        lo, hi = pts[i], pts[i + 1]
        if hi - lo < 1e-4:
            continue
        mid = 0.5 * (lo + hi)
        active = sorted({spk for a, b, spk in raw_segs if a <= mid < b})
        if not active:
            continue
        is_overlap = len(active) > 1
        spk = -1 if is_overlap else active[0]
        if (
            atomic
            and abs(atomic[-1]["end"] - lo) < 1e-3
            and atomic[-1]["overlap"] == is_overlap
            and atomic[-1]["speakers"] == active
        ):
            atomic[-1]["end"] = hi
        else:
            atomic.append({
                "start": round(lo, 3),
                "end": round(hi, 3),
                "speaker": spk,
                "overlap": is_overlap,
                "speakers": active,
            })

    segments = [s for s in atomic if (s["end"] - s["start"]) >= min_dur]
    overlaps = [
        {"start": s["start"], "end": s["end"], "speakers": s["speakers"]}
        for s in segments
        if s["overlap"]
    ]
    return segments, overlaps


def run_one(model, sf, wav_path: str) -> dict:
    audio = read_wav_16k_mono(wav_path)
    if len(audio) == 0:
        return {"ok": True, "engine": "sortformer", "segments": [], "overlaps": []}
    preds = model.predict(audio)
    raw_segs = sf.binarize(preds, sf.DEFAULT_POST, len(audio))
    segments, overlaps = split_turns_with_overlaps(raw_segs)
    return {
        "ok": True,
        "engine": "sortformer",
        "segments": segments,
        "overlaps": overlaps,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--wav", default="")
    ap.add_argument("--voice-lab-root", default="")
    ap.add_argument("--threads", type=int, default=2)
    ap.add_argument("--serve", action="store_true")
    args = ap.parse_args()

    sf = _load_sortformer_module(args.voice_lab_root or None)
    model = sf.Sortformer(args.model, threads=max(1, min(4, args.threads)))

    if args.serve:
        print(json.dumps({"ready": True, "engine": "sortformer"}), flush=True)
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
                if req.get("cmd") == "quit":
                    break
                res = run_one(model, sf, req["wav"])
            except Exception as e:
                res = {"ok": False, "error": str(e)}
            print(json.dumps(res, ensure_ascii=False), flush=True)
        return

    if not args.wav:
        print(json.dumps({"ok": False, "error": "--wav is required"}))
        sys.exit(1)
    res = run_one(model, sf, args.wav)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
