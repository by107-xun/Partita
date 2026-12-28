#!/usr/bin/env python3
import base64
import json
import os
import sys
from pathlib import Path

import cv2
import numpy as np

try:
    cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
except AttributeError:
    pass

def limit_size(img: np.ndarray, max_side: int = 960) -> np.ndarray:
    h, w = img.shape[:2]
    scale = max_side / max(h, w)
    if scale < 1.0:
        return cv2.resize(img, (max(1, int(w * scale)), max(1, int(h * scale))))
    return img

def enhance_low_light(img: np.ndarray) -> np.ndarray:
    """暗光自适应提亮（Gamma + LAB 亮度通道 CLAHE），解开暗室人脸检不出→不开灯死锁。"""
    lut = np.array([min(255, int(((i / 255.0) ** 0.42) * 255.0 + 0.5)) for i in range(256)], dtype=np.uint8)
    lifted = cv2.LUT(img, lut)
    lab = cv2.cvtColor(lifted, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    l_eq = clahe.apply(l_ch)
    return cv2.cvtColor(cv2.merge((l_eq, a_ch, b_ch)), cv2.COLOR_LAB2BGR)

def enhance_extreme_dark(img: np.ndarray, gray: np.ndarray) -> np.ndarray:
    """极暗场景（仅靠屏幕微光）二阶段增强：分位数线性拉伸 → 双边去噪抑制块效应 → 柔和 Gamma+CLAHE。"""
    lo = float(np.percentile(gray, 5))
    hi = max(lo + 8.0, float(np.percentile(gray, 99.5)))
    stretched = np.clip((img.astype(np.float32) - lo) * (255.0 / (hi - lo)), 0, 255).astype(np.uint8)
    denoised = cv2.bilateralFilter(stretched, 5, 35, 35)
    lut = np.array([min(255, int(((i / 255.0) ** 0.68) * 255.0 + 0.5)) for i in range(256)], dtype=np.uint8)
    lifted = cv2.LUT(denoised, lut)
    lab = cv2.cvtColor(lifted, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
    l_eq = clahe.apply(l_ch)
    return cv2.cvtColor(cv2.merge((l_eq, a_ch, b_ch)), cv2.COLOR_LAB2BGR)

def detect_faces_with_low_light_retry(detector, img: np.ndarray):
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    mean_luma = float(gray.mean())
    p95 = float(np.percentile(gray, 95))
    p99 = float(np.percentile(gray, 99))
    max_val = int(gray.max())
    diag = {
        "w": w,
        "h": h,
        "mean": round(mean_luma, 1),
        "p95": round(p95, 1),
        "p99": round(p99, 1),
        "max": max_val,
        "stage": "raw",
    }

    detector.setInputSize((w, h))
    _, faces = detector.detect(img)
    if faces is not None and len(faces) > 0:
        diag["bestDet"] = round(float(max(f[14] for f in faces)), 3)
        return img, faces, False, diag
    if mean_luma >= 65.0:
        return img, faces, False, diag

    enhanced = enhance_low_light(img)
    detector.setScoreThreshold(0.60)
    try:
        detector.setInputSize((w, h))
        _, faces_enh = detector.detect(enhanced)
    finally:
        detector.setScoreThreshold(0.82)
    if faces_enh is not None and len(faces_enh) > 0:
        diag["stage"] = "gamma_clahe"
        diag["bestDet"] = round(float(max(f[14] for f in faces_enh)), 3)
        return enhanced, faces_enh, True, diag

    if mean_luma < 45.0 and max_val >= 8:
        extreme = enhance_extreme_dark(img, gray)
        detector.setScoreThreshold(0.48)
        try:
            detector.setInputSize((w, h))
            _, faces_ext = detector.detect(extreme)
            if faces_ext is not None and len(faces_ext) > 0:
                diag["stage"] = "extreme_stretch"
                diag["bestDet"] = round(float(max(f[14] for f in faces_ext)), 3)
                return extreme, faces_ext, True, diag
            detector.setScoreThreshold(0.25)
            _, probe_faces = detector.detect(extreme)
            diag["stage"] = "extreme_miss"
            if probe_faces is not None and len(probe_faces) > 0:
                diag["bestDet"] = round(float(max(f[14] for f in probe_faces)), 3)
                diag["bestBox"] = [round(float(probe_faces[0][2]), 1), round(float(probe_faces[0][3]), 1)]
        finally:
            detector.setScoreThreshold(0.82)
    else:
        diag["stage"] = "gamma_miss"
    return enhanced, None, True, diag

def load_models(det_path: Path, rec_path: Path):
    empty = np.array([], dtype=np.uint8)
    detector = cv2.FaceDetectorYN.create(
        "onnx",
        np.fromfile(str(det_path), dtype=np.uint8),
        empty,
        (320, 320),
        0.82,
        0.3,
        5000,
    )
    recognizer = cv2.FaceRecognizerSF.create(
        "onnx",
        np.fromfile(str(rec_path), dtype=np.uint8),
        empty,
    )
    return detector, recognizer

def main() -> int:
    det_path = Path(os.environ.get("PARTITA_FACE_DET_MODEL", ""))
    rec_path = Path(os.environ.get("PARTITA_FACE_REC_MODEL", ""))
    if not det_path.is_file() or not rec_path.is_file():
        sys.stdout.write(json.dumps({"ready": False, "error": "face_models_missing"}, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 1

    try:
        detector, recognizer = load_models(det_path, rec_path)
    except Exception as exc:
        sys.stdout.write(json.dumps({"ready": False, "error": str(exc)}, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 1

    sys.stdout.write(json.dumps({"ready": True}, ensure_ascii=False) + "\n")
    sys.stdout.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            op = req.get("op")
            if op == "ping":
                resp = {"id": req_id, "ok": True}
            elif op == "extract":
                b64 = req.get("b64", "")
                raw = base64.b64decode(b64)
                arr = np.frombuffer(raw, dtype=np.uint8)
                img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                if img is None:
                    resp = {"id": req_id, "ok": False, "error": "invalid_image"}
                else:
                    img = limit_size(img, 960)
                    use_img, faces, low_light_used, diag = detect_faces_with_low_light_retry(detector, img)
                    out_faces = []
                    if faces is not None:
                        for f in faces:
                            x, y, fw, fh = float(f[0]), float(f[1]), float(f[2]), float(f[3])
                            conf = float(f[14]) if len(f) > 14 else 1.0
                            aligned = recognizer.alignCrop(use_img, f)
                            feat = recognizer.feature(aligned).flatten().astype(np.float64)
                            norm = float(np.linalg.norm(feat))
                            if norm > 1e-9:
                                feat = feat / norm
                                out_faces.append({
                                    "box": [round(x, 1), round(y, 1), round(fw, 1), round(fh, 1)],
                                    "score": round(conf, 4),
                                    "vec": [round(float(v), 6) for v in feat.tolist()],
                                    **({"lowLight": True} if low_light_used else {}),
                                })
                    out_faces.sort(key=lambda item: item["box"][2] * item["box"][3], reverse=True)
                    resp = {"id": req_id, "ok": True, "faces": out_faces, "diag": diag}
            else:
                resp = {"id": req_id, "ok": False, "error": "unknown_op"}
        except Exception as exc:
            resp = {"id": req_id, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
