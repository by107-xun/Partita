export const VRMA_BONES = [
  "hips", "spine", "chest", "upperChest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot",
  "rightUpperLeg", "rightLowerLeg", "rightFoot",
] as const;

export const VRMA_EXPRESSIONS = ["happy", "angry", "sad", "relaxed", "surprised", "blink", "aa"] as const;

export const MMD_NEUTRAL_Z: Readonly<Record<string, number>> = Object.freeze({
  "左腕": -32, "右腕": 32, "左ひじ": -6, "右ひじ": 6,
});

export const MOTION_GEN_SYSTEM_PROMPT = `你是 VRM 人形角色的动作设计师。把用户的描述写成关键帧动画 JSON。
只输出 JSON 对象本身，不要解释、不要代码块。

# 坐标约定（VRM 1.0 / T-pose 静止姿势）
- 角色面朝 +Z 站立；+X 是角色的左手侧，+Y 向上。
- 旋转是相对 T-pose 的欧拉角 [X, Y, Z]（度，XYZ 顺序）。
- T-pose 下手臂是【向两侧平举】的：
  - 放下左臂：leftUpperArm Z=-70 ／ 放下右臂：rightUpperArm Z=+70
  - 举高右臂：rightUpperArm Z≈-60 ／ 举高左臂：Z≈+60
  - 弯肘：leftLowerArm / rightLowerArm（右肘弯曲抬手约 rightLowerArm Z=-90）
  - 手臂前伸：leftUpperArm Y=-60 ／ rightUpperArm Y=+60
- 前倾/点头：spine / chest / neck / head 的 X 取正（+20 = 前倾 20 度）
- 左右转头：head 的 Y（正 = 转向角色的左边）
- 蹲下：hips 的 p.y 取负，配 leftUpperLeg/rightUpperLeg X=-45、leftLowerLeg/rightLowerLeg X=+80
- 整体转向：hips 的 Y 旋转

# 可用骨骼
${VRMA_BONES.join(", ")}

# 输出格式（只返回这个结构）
{
  "name": "动作名(英文数字)",
  "duration": 秒数,
  "loop": true/false,
  "tracks": { "骨骼名": [ { "t": 秒, "r": [X度, Y度, Z度] }, ... ], ... },
  "hips": [ { "t": 秒, "p": [dx, dy, dz] }, ... ],
  "expressions": { "表情名": [ { "t": 秒, "w": 0~1 }, ... ], ... }
}
hips 是腰部位移（米），不需要就给空数组 []。

# 表情
可用：${VRMA_EXPRESSIONS.join(", ")}（blink=眨眼，aa=张嘴）。w 是权重 0~1。
情绪表情用 0.4~1.0，过渡 0.2~0.4 秒。每 2~4 秒插一次 blink（0→1→0，约 0.15 秒）会显得活。
模型不支持的表情会被自动忽略，放心用。

# 规则
- 必须从【自然垂手】起手：t=0 放 leftUpperArm Z=-70、rightUpperArm Z=+70。
- 用到的骨骼必须有 t=0 和 t=duration 的键；非循环动作首尾都要回到中性。
- **整个身体都要参与，不能只写手臂。** 没有轨道的部位会僵在静止姿势——
  腿笔直、上身不动，看着像半个人偶在动。至少要有：
  · 躯干：spine 或 chest 的呼吸/侧倾（±2~6 度就够，幅度小但必须有）
  · 下半身：重心转移——hips 的 Y/Z 微转（±2~5 度）配 leftUpperLeg/rightUpperLeg
    反向的 ±2~4 度，膝盖 leftLowerLeg/rightLowerLeg 各留 1~3 度的松弛
  真人站着时下半身从来不是完全静止的，哪怕在挥手。
- 关键帧之间是平滑插值（线性+球面），要做出快慢就多打几个键。
- duration 取 1.5~15 秒：单个动作（点头/招手）2~4 秒；连续多动作 8~15 秒。`;

export interface MotionSpecTrackKey { t: number; r: [number, number, number] }
export interface MotionSpec {
  name: string;
  duration: number;
  loop?: boolean;
  tracks: Record<string, MotionSpecTrackKey[]>;
  hips?: Array<{ t: number; p: [number, number, number] }>;
  expressions?: Record<string, Array<{ t: number; w: number }>>;
}

export interface MotionSpecIssue { level: "reject" | "warn"; message: string }

export function validateMotionSpec(input: unknown): { spec?: MotionSpec; issues: MotionSpecIssue[] } {
  const issues: MotionSpecIssue[] = [];
  const reject = (message: string) => { issues.push({ level: "reject", message }); return { issues }; };
  if (!input || typeof input !== "object") return reject("不是 JSON 对象");
  const raw = input as Record<string, unknown>;

  const duration = Number(raw.duration);
  if (!Number.isFinite(duration) || duration < 0.5 || duration > 20) return reject(`duration 不合理：${raw.duration}`);
  if (!raw.tracks || typeof raw.tracks !== "object") return reject("缺 tracks");

  const known = new Set<string>(VRMA_BONES);
  const tracks: MotionSpec["tracks"] = {};
  let keyCount = 0;
  for (const [bone, value] of Object.entries(raw.tracks as Record<string, unknown>)) {
    if (!known.has(bone)) { issues.push({ level: "warn", message: `丢弃未知骨骼 ${bone}` }); continue; }
    if (!Array.isArray(value) || !value.length) { issues.push({ level: "warn", message: `丢弃空轨道 ${bone}` }); continue; }
    const keys: MotionSpecTrackKey[] = [];
    for (const item of value as Array<Record<string, unknown>>) {
      const t = Number(item?.t);
      const r = item?.r as unknown[];
      if (!Number.isFinite(t) || t < 0 || t > duration + 0.001) continue;
      if (!Array.isArray(r) || r.length !== 3) continue;
      const angles = r.map(Number);
      if (angles.some((a) => !Number.isFinite(a))) continue;
      const clamped = angles.map((a) => Math.max(-180, Math.min(180, a))) as [number, number, number];
      if (clamped.some((a, i) => a !== angles[i])) issues.push({ level: "warn", message: `${bone} 有角度超出 ±180°，已钳制` });
      keys.push({ t, r: clamped });
    }
    if (keys.length < 2) { issues.push({ level: "warn", message: `丢弃关键帧不足的轨道 ${bone}` }); continue; }
    keys.sort((a, b) => a.t - b.t);
    tracks[bone] = keys;
    keyCount += keys.length;
  }
  if (!Object.keys(tracks).length) return reject("没有一条有效轨道");
  if (keyCount < 4) return reject(`关键帧太少（${keyCount}），动不起来`);

  const written = new Set(Object.keys(tracks));
  if (!["spine", "chest", "upperChest"].some((bone) => written.has(bone))) {
    issues.push({ level: "warn", message: "没有躯干轨道：上身会僵着不动" });
  }
  if (!["hips", "leftUpperLeg", "rightUpperLeg", "leftLowerLeg", "rightLowerLeg"].some((bone) => written.has(bone))) {
    issues.push({ level: "warn", message: "没有下半身轨道：腿会笔直不动，也进不了待机底座池" });
  }

  const expressions: MotionSpec["expressions"] = {};
  const knownExpr = new Set<string>(VRMA_EXPRESSIONS);
  for (const [name, value] of Object.entries((raw.expressions ?? {}) as Record<string, unknown>)) {
    if (!knownExpr.has(name) || !Array.isArray(value)) continue;
    const keys = (value as Array<Record<string, unknown>>)
      .map((item) => ({ t: Number(item?.t), w: Number(item?.w) }))
      .filter((k) => Number.isFinite(k.t) && Number.isFinite(k.w) && k.t >= 0 && k.t <= duration + 0.001)
      .map((k) => ({ t: k.t, w: Math.max(0, Math.min(1, k.w)) }));
    if (keys.length) expressions[name] = keys.sort((a, b) => a.t - b.t);
  }

  const hips = Array.isArray(raw.hips)
    ? (raw.hips as Array<Record<string, unknown>>)
        .map((item) => ({ t: Number(item?.t), p: (item?.p as unknown[])?.map(Number) as [number, number, number] }))
        .filter((k) => Number.isFinite(k.t) && Array.isArray(k.p) && k.p.length === 3 && k.p.every(Number.isFinite))
        .map((k) => ({ t: k.t, p: k.p.map((v) => Math.max(-1, Math.min(1, v))) as [number, number, number] }))
    : [];

  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 40) : "motion";
  return {
    spec: { name, duration, loop: raw.loop === true, tracks, ...(hips.length ? { hips } : {}), ...(Object.keys(expressions).length ? { expressions } : {}) },
    issues,
  };
}

export const MMD_IDLE_BONES = [
  "センター", "上半身", "上半身2", "首", "頭",
  "左肩", "右肩", "左腕", "右腕", "左ひじ", "右ひじ", "左手首", "右手首",
] as const;

export const MMD_IDLE_SYSTEM_PROMPT = `你是 MMD（MikuMikuDance）角色的待机动作设计师。
把用户的描述写成 VMD 关键帧 JSON。只输出 JSON 对象本身，不要解释、不要代码块。

# 这是【待机动作】——它是底噪，不是表演
角色只是站在桌面上没事做。要的是"活着"的细微感，不是让人一眼注意到的动作。

# 坐标约定（MMD 标准骨，30fps）
- 旋转是相对模型静止姿势的欧拉角 [X, Y, Z]（度，XYZ 顺序）。
- MMD 静止姿势手臂是【向斜下方展开】的（A 字），不是平举。
- 常用方向：
  - 低头/点头：頭 或 首 的 X 取正（+10 = 低头 10 度）
  - 左右转头：頭 的 Y（正 = 转向角色左边）；歪头：頭 的 Z
  - 上身前后倾：上半身 / 上半身2 的 X（幅度要非常小，±3 度以内）
  - 上身左右转：上半身 的 Y；左右倾（换重心）：上半身 的 Z
  - 手臂贴身/张开：左腕 Z 取正是往下夹紧、右腕 Z 取负是往下夹紧
  - 弯肘：左ひじ / 右ひじ 的 Z
- センター 只用来做极小的上下浮动（呼吸/重心），position 写 [0, y, 0]，y 取 -0.15~0.15。

# 可用骨骼（只能用这些）
${MMD_IDLE_BONES.join("、")}

# 输出格式
{
  "name": "动作名(英文数字)",
  "durationFrames": 总帧数,
  "tracks": {
    "骨名": [ { "frame": 帧号, "r": [X度, Y度, Z度] }, ... ],
    "センター": [ { "frame": 帧号, "p": [0, y, 0] }, ... ]
  }
}

# ★硬性规则（违反了动作就没法用）
1. **首尾必须完全一致**：每条轨道的第 0 帧和最后一帧（frame = durationFrames）必须是
   【同一个中性姿势】。
   ★**中性姿势不等于全 0**。PMX 的静止姿势是手臂几乎平举的 A 字，腕写 0 就是把手臂抬成 T 字。
   自然站姿是：**左腕 Z = -32、右腕 Z = +32、左ひじ Z = -6、右ひじ Z = +6**，
   其余骨骼才是 0（センター 的 p 取 [0,0,0]）。
   首帧尾帧都必须用这套值，否则动作一起播、一收尾各闪一次 T 字（实测过）。
   原因：待机变体之间是硬切换的，只有首尾一致才切得看不出来。这条最重要。
2. **不许有水平位移**：センター 的 p 只能动 y，x 和 z 恒为 0。角色钉在桌面窗口里，走开就出画。
3. **必须包含这三样，缺一条都会看起来像定格**（实测：只写"幅度要小"的话，
   模型会写出重心零位移、X 轴全零、手臂只动 2 度的东西，那不叫待机叫站着不动）：
   · **重心转移**：センター 的 p.y 在 -0.12~0.12 之间起伏，**同时** 上半身 的 Z
     在 ±4~8 度之间反向摆——人站久了一定会换重心，这是"活着"最关键的一条。
   · **呼吸**：上半身2 的 X 在 2~5 度之间缓慢起伏，周期比重心转移快一些。
   · **头部**：頭 的 Y（左右看）用到 8~15 度，配合 首 的 X（点头）2~6 度。
   三样的周期要【互相错开】（比如重心 6 秒一轮、呼吸 3.5 秒一轮、头部 8 秒一轮），
   错开之后才不会看出规律。
   幅度上限：上半身/首 ±8 度，頭 ±15 度，手臂相对垂手中性 ±12 度。
4. **不要用腿部骨骼**（清单里也没给）。桌宠常常只露上半身。
5. durationFrames 取 180~360（6~12 秒）。宁可一条长的里面含两三个小动作，
   也不要短而频繁——每次切换都有代价。
6. 关键帧要够密（每条轨道至少 4 个键）才有缓急；键之间是线性插值。`;

export interface VmdSpecTrackKey { frame: number; r?: [number, number, number]; p?: [number, number, number] }
export interface VmdMotionSpec { name: string; durationFrames: number; tracks: Record<string, VmdSpecTrackKey[]> }

export function validateVmdIdleSpec(input: unknown): { spec?: VmdMotionSpec; issues: MotionSpecIssue[] } {
  const issues: MotionSpecIssue[] = [];
  const reject = (message: string) => { issues.push({ level: "reject", message }); return { issues }; };
  if (!input || typeof input !== "object") return reject("不是 JSON 对象");
  const raw = input as Record<string, unknown>;

  const durationFrames = Math.round(Number(raw.durationFrames));
  if (!Number.isFinite(durationFrames) || durationFrames < 60 || durationFrames > 900) {
    return reject(`durationFrames 不合理：${raw.durationFrames}（要 60~900）`);
  }
  if (!raw.tracks || typeof raw.tracks !== "object") return reject("缺 tracks");

  const known = new Set<string>(MMD_IDLE_BONES);
  const tracks: VmdMotionSpec["tracks"] = {};
  for (const [bone, value] of Object.entries(raw.tracks as Record<string, unknown>)) {
    if (!known.has(bone)) { issues.push({ level: "warn", message: `丢弃未知骨骼 ${bone}` }); continue; }
    if (!Array.isArray(value)) continue;
    const keys: VmdSpecTrackKey[] = [];
    for (const item of value as Array<Record<string, unknown>>) {
      const frame = Math.round(Number(item?.frame));
      if (!Number.isFinite(frame) || frame < 0 || frame > durationFrames) continue;
      const key: VmdSpecTrackKey = { frame };
      if (Array.isArray(item?.r) && (item.r as unknown[]).length === 3) {
        const angles = (item.r as unknown[]).map(Number);
        if (angles.every(Number.isFinite)) {
          const cap = bone === "頭" ? 20 : 15;
          const center = MMD_NEUTRAL_Z[bone] ?? 0;
          const clamped = angles.map((a, i) => {
            const mid = i === 2 ? center : 0;
            return Math.max(mid - cap, Math.min(mid + cap, a));
          }) as [number, number, number];
          if (clamped.some((a, i) => a !== angles[i])) issues.push({ level: "warn", message: `${bone} 幅度超出待机范围，已钳到中性 ±${cap}°` });
          key.r = clamped;
        }
      }
      if (bone === "センター" && Array.isArray(item?.p) && (item.p as unknown[]).length === 3) {
        const p = (item.p as unknown[]).map(Number);
        if (p.every(Number.isFinite)) {
          if (p[0] !== 0 || p[2] !== 0) issues.push({ level: "warn", message: "中心骨有水平位移，已归零（桌宠不能走开）" });
          key.p = [0, Math.max(-0.3, Math.min(0.3, p[1])), 0];
        }
      }
      if (key.r || key.p) keys.push(key);
    }
    if (keys.length < 2) { issues.push({ level: "warn", message: `丢弃关键帧不足的轨道 ${bone}` }); continue; }
    keys.sort((a, b) => a.frame - b.frame);

    const neutralZ = MMD_NEUTRAL_Z[bone] ?? 0;
    const neutral = (frame: number): VmdSpecTrackKey =>
      bone === "センター" ? { frame, r: [0, 0, 0], p: [0, 0, 0] } : { frame, r: [0, 0, neutralZ] };
    const isNeutral = (k: VmdSpecTrackKey) => {
      const r = k.r ?? [0, 0, 0];
      return Math.abs(r[0]) < 0.5 && Math.abs(r[1]) < 0.5 && Math.abs(r[2] - neutralZ) < 0.5
        && (k.p ?? [0, 0, 0]).every((v) => Math.abs(v) < 0.01);
    };
    if (keys[0].frame !== 0 || !isNeutral(keys[0])) {
      if (keys[0].frame === 0) keys[0] = neutral(0); else keys.unshift(neutral(0));
      issues.push({ level: "warn", message: `${bone} 起始不是中性，已补中性首帧` });
    }
    const last = keys[keys.length - 1];
    if (last.frame !== durationFrames || !isNeutral(last)) {
      if (last.frame === durationFrames) keys[keys.length - 1] = neutral(durationFrames);
      else keys.push(neutral(durationFrames));
      issues.push({ level: "warn", message: `${bone} 结尾不是中性，已补中性尾帧` });
    }
    tracks[bone] = keys;
  }

  if (!Object.keys(tracks).length) return reject("没有一条有效轨道");
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 40) : "idle";
  return { spec: { name, durationFrames, tracks }, issues };
}
