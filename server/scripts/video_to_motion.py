#!/usr/bin/env python3
import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.request import urlretrieve

import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

POSE_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
FACE_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"

def ensure_model(models_dir: Path, filename: str, url: str) -> Path:
    models_dir.mkdir(parents=True, exist_ok=True)
    target = models_dir / filename
    if target.exists() and target.stat().st_size > 100_000:
        return target
    tmp = target.with_suffix(".tmp")
    sys.stderr.write(f"[video_to_motion] downloading {filename}...\n")
    sys.stderr.flush()
    urlretrieve(url, str(tmp))
    os.replace(str(tmp), str(target))
    return target

def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))

def norm_vec(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-6 else np.array([0.0, -1.0, 0.0], dtype=np.float64)

def vec_to_arm_euler(vec: np.ndarray, side: str) -> list:
    """
    将 MediaPipe 3D 世界坐标的局部肢体向量（+X 屏幕右 / +Y 向下 / +Z 远离镜头）
    换算为 VRM 1.0 T-pose 相对欧拉角 [X, Y, Z]（度）：
      · T-pose 下左臂指向 +X，自然垂手左臂 Z=-70°；右臂指向 -X，自然垂手右臂 Z=+70°。
    """
    x = -float(vec[0])
    y = -float(vec[1])
    z = -float(vec[2])
    v = norm_vec(np.array([x, y, z], dtype=np.float64))

    if side == "left":
        h = max(1e-5, math.hypot(v[0], v[2]))
        rz = math.degrees(math.atan2(v[1], max(0.15, v[0] if v[0] >= 0 else h * 0.35)))
        ry = math.degrees(math.atan2(-v[2], max(0.15, abs(v[0]) + 0.1)))
        rx = clamp(v[2] * 25.0, -45.0, 45.0)
        return [round(clamp(rx, -90, 90), 2), round(clamp(ry, -85, 85), 2), round(clamp(rz, -85, 85), 2)]
    else:
        h = max(1e-5, math.hypot(v[0], v[2]))
        rz = -math.degrees(math.atan2(v[1], max(0.15, -v[0] if v[0] <= 0 else h * 0.35)))
        ry = math.degrees(math.atan2(v[2], max(0.15, abs(v[0]) + 0.1)))
        rx = clamp(v[2] * 25.0, -45.0, 45.0)
        return [round(clamp(rx, -90, 90), 2), round(clamp(ry, -85, 85), 2), round(clamp(rz, -85, 85), 2)]

def elbow_bend_euler(upper: np.ndarray, lower: np.ndarray, side: str) -> list:
    u = norm_vec(upper)
    l = norm_vec(lower)
    dot = clamp(float(np.dot(u, l)), -1.0, 1.0)
    bend = math.degrees(math.acos(dot))
    bend = clamp(bend, 0.0, 130.0)
    sign = 1.0 if side == "left" else -1.0
    return [0.0, round(sign * bend * 0.35, 2), round(sign * bend * 0.65, 2)]

def matrix_to_head_euler(mat4: np.ndarray) -> tuple:
    """从 FaceLandmarker 4x4 变换矩阵提取 (pitch, yaw, roll)（度）"""
    R = mat4[:3, :3]
    sy = math.sqrt(float(R[0, 0] * R[0, 0] + R[1, 0] * R[1, 0]))
    if sy > 1e-6:
        pitch = math.degrees(math.atan2(float(R[2, 1]), float(R[2, 2])))
        yaw = math.degrees(math.atan2(float(-R[2, 0]), sy))
        roll = math.degrees(math.atan2(float(R[1, 0]), float(R[0, 0])))
    else:
        pitch = math.degrees(math.atan2(float(-R[1, 2]), float(R[1, 1])))
        yaw = math.degrees(math.atan2(float(-R[2, 0]), sy))
        roll = 0.0
    return (clamp(pitch, -35.0, 35.0), clamp(yaw, -40.0, 40.0), clamp(roll, -35.0, 35.0))

def smooth_series(frames: list, alpha: float = 0.38) -> list:
    if len(frames) <= 2:
        return frames
    out = [frames[0]]
    for cur in frames[1:]:
        prev = out[-1]
        nf = {"t": cur["t"], "pose": {}, "face": {}}
        for k, v in cur["pose"].items():
            pv = prev["pose"].get(k)
            if isinstance(v, list) and isinstance(pv, list) and len(v) == len(pv):
                nf["pose"][k] = [round(alpha * v[i] + (1.0 - alpha) * pv[i], 2) for i in range(len(v))]
            elif isinstance(v, (int, float)) and isinstance(pv, (int, float)):
                nf["pose"][k] = round(alpha * v + (1.0 - alpha) * pv, 4)
            else:
                nf["pose"][k] = v
        for k, v in cur["face"].items():
            pv = prev["face"].get(k)
            if isinstance(v, (int, float)) and isinstance(pv, (int, float)):
                nf["face"][k] = round(alpha * v + (1.0 - alpha) * pv, 3)
            else:
                nf["face"][k] = v
        out.append(nf)
    return out

def extract_video_motion(video_path: Path, models_dir: Path, start_sec: float, max_duration: float, target_fps: float) -> dict:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return {"ok": False, "error": f"无法打开视频文件：{video_path.name}"}

    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
    if not math.isfinite(src_fps) or src_fps <= 1.0 or src_fps > 240.0:
        src_fps = 25.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    src_duration = total_frames / src_fps if total_frames > 0 else max_duration

    start_sec = max(0.0, min(start_sec, max(0.0, src_duration - 0.5)))
    clip_dur = clamp(max_duration, 1.0, 12.0)
    step = max(1, int(round(src_fps / clamp(target_fps, 8.0, 24.0))))

    pose_model = ensure_model(models_dir, "pose_landmarker_lite.task", POSE_MODEL_URL)
    face_model = ensure_model(models_dir, "face_landmarker.task", FACE_MODEL_URL)

    pose_opts = mp_vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(pose_model)),
        running_mode=mp_vision.RunningMode.IMAGE,
        num_poses=1,
        min_pose_detection_confidence=0.35,
        min_pose_presence_confidence=0.35,
    )
    face_opts = mp_vision.FaceLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(face_model)),
        running_mode=mp_vision.RunningMode.IMAGE,
        output_face_blendshapes=True,
        output_facial_transformation_matrixes=True,
        num_faces=1,
        min_face_detection_confidence=0.35,
        min_face_presence_confidence=0.35,
    )

    if start_sec > 0.0:
        cap.set(cv2.CAP_PROP_POS_MSEC, start_sec * 1000.0)

    frames_out = []
    pose_hits = 0
    face_hits = 0
    base_hip_y = None
    frame_idx = 0

    with mp_vision.PoseLandmarker.create_from_options(pose_opts) as pose_lm, \
         mp_vision.FaceLandmarker.create_from_options(face_opts) as face_lm:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            rel_t = frame_idx / src_fps
            frame_idx += 1
            if rel_t > clip_dur + 0.05:
                break
            if (frame_idx - 1) % step != 0:
                continue

            h, w = bgr.shape[:2]
            if max(h, w) > 640:
                scale = 640.0 / float(max(h, w))
                bgr = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)

            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)

            pose_data = {
                "head": [0.0, 0.0, 0.0],
                "spine": [0.0, 0.0, 0.0],
                "leftUpperArm": [0.0, 0.0, -70.0],
                "leftLowerArm": [0.0, 0.0, 8.0],
                "rightUpperArm": [0.0, 0.0, 70.0],
                "rightLowerArm": [0.0, 0.0, -8.0],
                "hipsY": 0.0,
            }
            face_data = {
                "angleX": 0.0,
                "angleY": 0.0,
                "angleZ": 0.0,
                "bodyAngleX": 0.0,
                "bodyAngleY": 0.0,
                "bodyAngleZ": 0.0,
                "eyeLOpen": 1.0,
                "eyeROpen": 1.0,
                "mouthOpen": 0.0,
                "browLY": 0.0,
                "browRY": 0.0,
                "smile": 0.0,
            }

            p_res = pose_lm.detect(mp_img)
            if p_res.pose_world_landmarks and len(p_res.pose_world_landmarks) > 0:
                pose_hits += 1
                wl = p_res.pose_world_landmarks[0]
                pt = lambda i: np.array([wl[i].x, wl[i].y, wl[i].z], dtype=np.float64)

                ls, rs = pt(11), pt(12)
                le, re = pt(13), pt(14)
                lw, rw = pt(15), pt(16)
                lh, rh = pt(23), pt(24)
                shoulder_mid = 0.5 * (ls + rs)
                hip_mid = 0.5 * (lh + rh)

                spine_vec = shoulder_mid - hip_mid
                spine_roll = math.degrees(math.atan2(float(ls[1] - rs[1]), max(0.08, abs(float(ls[0] - rs[0])))))
                spine_yaw = math.degrees(math.atan2(float(ls[2] - rs[2]), max(0.08, abs(float(ls[0] - rs[0])))))
                spine_pitch = math.degrees(math.atan2(float(-spine_vec[2]), max(0.1, abs(float(spine_vec[1])))))
                pose_data["spine"] = [
                    round(clamp(spine_pitch * 0.55, -22.0, 22.0), 2),
                    round(clamp(spine_yaw * 0.65, -28.0, 28.0), 2),
                    round(clamp(spine_roll * 0.65, -22.0, 22.0), 2),
                ]
                face_data["bodyAngleX"] = round(clamp(spine_yaw * 0.45, -10.0, 10.0), 2)
                face_data["bodyAngleY"] = round(clamp(spine_pitch * 0.4, -10.0, 10.0), 2)
                face_data["bodyAngleZ"] = round(clamp(-spine_roll * 0.45, -10.0, 10.0), 2)

                l_upper = le - ls
                l_lower = lw - le
                r_upper = re - rs
                r_lower = rw - re
                pose_data["leftUpperArm"] = vec_to_arm_euler(l_upper, "left")
                pose_data["leftLowerArm"] = elbow_bend_euler(l_upper, l_lower, "left")
                pose_data["rightUpperArm"] = vec_to_arm_euler(r_upper, "right")
                pose_data["rightLowerArm"] = elbow_bend_euler(r_upper, r_lower, "right")

                nose, ear_l, ear_r = pt(0), pt(7), pt(8)
                ear_mid = 0.5 * (ear_l + ear_r)
                head_yaw = math.degrees(math.atan2(float(ear_l[2] - ear_r[2]), max(0.05, abs(float(ear_l[0] - ear_r[0])))))
                head_roll = math.degrees(math.atan2(float(ear_l[1] - ear_r[1]), max(0.05, abs(float(ear_l[0] - ear_r[0])))))
                head_pitch = math.degrees(math.atan2(float(nose[1] - ear_mid[1]), max(0.05, abs(float(nose[2] - ear_mid[2])) + 0.08)))
                pose_data["head"] = [
                    round(clamp(head_pitch * 0.5, -25.0, 25.0), 2),
                    round(clamp(head_yaw * 0.65, -35.0, 35.0), 2),
                    round(clamp(head_roll * 0.65, -25.0, 25.0), 2),
                ]
                face_data["angleX"] = round(clamp(head_yaw * 0.85, -30.0, 30.0), 2)
                face_data["angleY"] = round(clamp(-head_pitch * 0.65, -30.0, 30.0), 2)
                face_data["angleZ"] = round(clamp(-head_roll * 0.85, -30.0, 30.0), 2)

                if p_res.pose_landmarks and len(p_res.pose_landmarks) > 0:
                    pl2 = p_res.pose_landmarks[0]
                    hy = 0.5 * (float(pl2[23].y) + float(pl2[24].y))
                    if base_hip_y is None:
                        base_hip_y = hy
                    pose_data["hipsY"] = round(clamp((base_hip_y - hy) * 0.35, -0.14, 0.14), 4)

            f_res = face_lm.detect(mp_img)
            if f_res.face_blendshapes and len(f_res.face_blendshapes) > 0:
                face_hits += 1
                bs = {b.category_name: float(b.score) for b in f_res.face_blendshapes[0]}
                face_data["eyeLOpen"] = round(clamp(1.0 - bs.get("eyeBlinkLeft", 0.0) * 1.15, 0.0, 1.0), 3)
                face_data["eyeROpen"] = round(clamp(1.0 - bs.get("eyeBlinkRight", 0.0) * 1.15, 0.0, 1.0), 3)
                face_data["mouthOpen"] = round(clamp(bs.get("jawOpen", 0.0) * 1.35, 0.0, 1.0), 3)
                brow_up = bs.get("browInnerUp", 0.0)
                face_data["browLY"] = round(clamp(brow_up - bs.get("browDownLeft", 0.0), -1.0, 1.0), 3)
                face_data["browRY"] = round(clamp(brow_up - bs.get("browDownRight", 0.0), -1.0, 1.0), 3)
                smile = 0.5 * (bs.get("mouthSmileLeft", 0.0) + bs.get("mouthSmileRight", 0.0))
                face_data["smile"] = round(clamp(smile * 1.2, 0.0, 1.0), 3)

                if f_res.facial_transformation_matrixes and len(f_res.facial_transformation_matrixes) > 0:
                    mat = np.array(f_res.facial_transformation_matrixes[0], dtype=np.float64)
                    pitch, yaw, roll = matrix_to_head_euler(mat)
                    pose_data["head"] = [round(pitch, 2), round(yaw, 2), round(roll, 2)]
                    face_data["angleX"] = round(clamp(yaw, -30.0, 30.0), 2)
                    face_data["angleY"] = round(clamp(-pitch, -30.0, 30.0), 2)
                    face_data["angleZ"] = round(clamp(-roll, -30.0, 30.0), 2)

            frames_out.append({"t": round(rel_t, 3), "pose": pose_data, "face": face_data})

    cap.release()
    if len(frames_out) < 4:
        return {"ok": False, "error": "视频有效帧数不足（请提供 1 秒以上的清晰单人画面）"}
    if pose_hits == 0 and face_hits == 0:
        return {"ok": False, "error": "未在视频中检测到清晰的人物姿态或面部（请确保主体正面清晰、光线充足）"}

    smoothed = smooth_series(frames_out, alpha=0.38)
    actual_dur = max(1.0, float(smoothed[-1]["t"]))
    return {
        "ok": True,
        "duration": round(actual_dur, 3),
        "fps": round(len(smoothed) / actual_dur, 2),
        "poseHits": pose_hits,
        "faceHits": face_hits,
        "frames": smoothed,
    }

def detect_gvhmr_backend() -> str:
    """检测本机是否配置了 GPU 高精 GVHMR（重力视角全身 3D 动作恢复）后端目录。"""
    gvhmr_dir = os.environ.get("PARTITA_GVHMR_DIR", "").strip()
    if gvhmr_dir and (Path(gvhmr_dir) / "tools" / "demo" / "demo.py").exists():
        return gvhmr_dir
    return ""

def _axis_angle_to_euler_deg(aa: np.ndarray, scale: float = 1.0, lim: float = 90.0) -> list:
    """将 SMPL 轴角 (3,) 转换为近似局部欧拉角 [rx, ry, rz]（度），供 VRM/MMD 编译器直接消费。"""
    rx = clamp(math.degrees(float(aa[0])) * scale, -lim, lim)
    ry = clamp(math.degrees(float(aa[1])) * scale, -lim, lim)
    rz = clamp(math.degrees(float(aa[2])) * scale, -lim, lim)
    return [round(rx, 2), round(ry, 2), round(rz, 2)]

def try_extract_gvhmr_motion(
    gvhmr_dir: str,
    video_path: Path,
    models_dir: Path,
    start_sec: float,
    max_duration: float,
    target_fps: float,
) -> tuple:
    """
    可选调用本机独显 GVHMR 提取重力锚定 3D SMPL 躯干/四肢动画，并与 MediaPipe 面部表情融合。
    返回 (result_dict_or_None, note_str)；任何环境缺失或推理失败均安全回退 CPU MediaPipe。
    """
    gvhmr_py = os.environ.get("PARTITA_GVHMR_PYTHON", "").strip() or sys.executable
    with tempfile.TemporaryDirectory(prefix="partita-gvhmr-") as out_root:
        cmd = [
            gvhmr_py,
            str(Path(gvhmr_dir) / "tools" / "demo" / "demo.py"),
            "--video", str(video_path),
            "--output_root", out_root,
        ]
        try:
            proc = subprocess.run(
                cmd,
                cwd=gvhmr_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=240,
                check=False,
            )
            if proc.returncode != 0:
                tail = (proc.stderr or proc.stdout or b"").decode("utf-8", errors="ignore").strip().splitlines()
                return None, f"GVHMR 进程返回 {proc.returncode}（{(tail[-1] if tail else '执行失败')[:80]}），已自动回落 CPU MediaPipe"
        except Exception as e:
            return None, f"GVHMR 启动失败（{str(e)[:80]}），已自动回落 CPU MediaPipe"

        pt_files = list(Path(out_root).rglob("hmr4d_results.pt"))
        if not pt_files:
            return None, "GVHMR 未产出 hmr4d_results.pt，已自动回落 CPU MediaPipe"

        try:
            import torch  # type: ignore
            data = torch.load(str(pt_files[0]), map_location="cpu", weights_only=False)
            smpl = data.get("smpl_params_global") or data.get("pred_global") or {}
            body_pose = smpl.get("body_pose")
            transl = smpl.get("transl")
            if body_pose is None:
                return None, "GVHMR 输出缺少 body_pose，已自动回落 CPU MediaPipe"
            bp = body_pose.detach().cpu().numpy() if hasattr(body_pose, "detach") else np.asarray(body_pose)
            tr = (transl.detach().cpu().numpy() if hasattr(transl, "detach") else np.asarray(transl)) if transl is not None else None
            if bp.ndim == 2 and bp.shape[1] >= 63:
                bp = bp.reshape(bp.shape[0], -1, 3)
            if bp.ndim != 3 or bp.shape[0] < 4 or bp.shape[1] < 21:
                return None, "GVHMR 关节帧形状异常，已自动回落 CPU MediaPipe"

            mp_base = extract_video_motion(video_path, models_dir, start_sec, max_duration, target_fps)
            mp_frames = mp_base.get("frames", []) if isinstance(mp_base, dict) and mp_base.get("ok") else []

            cap = cv2.VideoCapture(str(video_path))
            src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
            cap.release()
            if not math.isfinite(src_fps) or src_fps <= 1.0:
                src_fps = 25.0

            start_idx = max(0, int(round(start_sec * src_fps)))
            max_frames = max(4, int(round(clamp(max_duration, 1.0, 12.0) * src_fps)))
            step = max(1, int(round(src_fps / clamp(target_fps, 8.0, 24.0))))
            base_y = float(tr[start_idx, 1]) if tr is not None and start_idx < len(tr) else 0.0

            frames_out = []
            for idx in range(start_idx, min(len(bp), start_idx + max_frames), step):
                rel_t = (idx - start_idx) / src_fps
                joints = bp[idx]
                spine = (joints[2] + joints[5] + joints[8]) * 0.65
                head = joints[11] + joints[14]
                l_sh, r_sh = joints[15], joints[16]
                l_el, r_el = joints[17], joints[18]
                hips_y = clamp((float(tr[idx, 1]) - base_y) * 0.45, -0.18, 0.18) if tr is not None and idx < len(tr) else 0.0

                mp_i = min(len(mp_frames) - 1, len(frames_out)) if mp_frames else -1
                face_data = dict(mp_frames[mp_i]["face"]) if mp_i >= 0 else {
                    "angleX": 0.0, "angleY": 0.0, "angleZ": 0.0,
                    "bodyAngleX": 0.0, "bodyAngleY": 0.0, "bodyAngleZ": 0.0,
                    "eyeLOpen": 1.0, "eyeROpen": 1.0, "mouthOpen": 0.0,
                    "browLY": 0.0, "browRY": 0.0, "smile": 0.0,
                }
                frames_out.append({
                    "t": round(rel_t, 3),
                    "pose": {
                        "head": _axis_angle_to_euler_deg(head, 0.85, 38.0),
                        "spine": _axis_angle_to_euler_deg(spine, 0.7, 28.0),
                        "leftUpperArm": _axis_angle_to_euler_deg(l_sh, 0.9, 88.0),
                        "leftLowerArm": _axis_angle_to_euler_deg(l_el, 0.9, 125.0),
                        "rightUpperArm": _axis_angle_to_euler_deg(r_sh, 0.9, 88.0),
                        "rightLowerArm": _axis_angle_to_euler_deg(r_el, 0.9, 125.0),
                        "hipsY": round(hips_y, 4),
                    },
                    "face": face_data,
                })

            if len(frames_out) < 4:
                return None, "GVHMR 有效帧不足，已自动回落 CPU MediaPipe"
            smoothed = smooth_series(frames_out, alpha=0.45)
            actual_dur = max(1.0, float(smoothed[-1]["t"]))
            return {
                "ok": True,
                "duration": round(actual_dur, 3),
                "fps": round(len(smoothed) / actual_dur, 2),
                "poseHits": len(smoothed),
                "faceHits": mp_base.get("faceHits", 0) if isinstance(mp_base, dict) else 0,
                "backend": "gvhmr",
                "backendNote": "已使用 GPU GVHMR 重力锚定 3D 提姿并融合面部表情（任务结束已释放显存）",
                "frames": smoothed,
            }, ""
        except Exception as e:
            return None, f"GVHMR 结果解析失败（{str(e)[:80]}），已自动回落 CPU MediaPipe"

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--video", required=True)
    parser.add_argument("--models-dir", required=True)
    parser.add_argument("--start", type=float, default=0.0)
    parser.add_argument("--duration", type=float, default=8.0)
    parser.add_argument("--fps", type=float, default=15.0)
    parser.add_argument("--backend", choices=["auto", "mediapipe", "gvhmr"], default="auto")
    args = parser.parse_args()

    gvhmr_dir = detect_gvhmr_backend() if args.backend in ("auto", "gvhmr") else ""
    active_backend = "mediapipe"
    backend_note = ""

    try:
        res = None
        if gvhmr_dir:
            gvhmr_res, gvhmr_note = try_extract_gvhmr_motion(
                gvhmr_dir,
                Path(args.video),
                Path(args.models_dir),
                start_sec=args.start,
                max_duration=args.duration,
                target_fps=args.fps,
            )
            if gvhmr_res:
                res = gvhmr_res
                active_backend = "gvhmr"
            else:
                backend_note = gvhmr_note
        elif args.backend == "gvhmr":
            backend_note = "本机尚未安装配置 GVHMR（需设置 PARTITA_GVHMR_DIR），已自动回落零显存 CPU MediaPipe 提姿"

        if res is None:
            res = extract_video_motion(
                Path(args.video),
                Path(args.models_dir),
                start_sec=args.start,
                max_duration=args.duration,
                target_fps=args.fps,
            )
            if isinstance(res, dict) and res.get("ok"):
                res["backend"] = active_backend
                if backend_note:
                    res["backendNote"] = backend_note
    except Exception as e:
        res = {"ok": False, "error": f"视频提姿异常：{e}"}

    sys.stdout.write(json.dumps(res, ensure_ascii=False))
    sys.stdout.flush()

if __name__ == "__main__":
    main()
