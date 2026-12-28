export async function snapPcCameraOnce(deviceId?: string): Promise<{ imageDataUrl: string; sourceLabel: string }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("当前窗口不支持摄像头接口");
  }
  const videoConstraint: MediaTrackConstraints = deviceId
    ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
    : { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } };
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
    const track = stream.getVideoTracks()[0];
    const label = track?.label?.trim();
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play().catch(() => {  });
    if (!video.videoWidth || !video.videoHeight) {
      await new Promise<void>((resolve) => {
        video.onloadedmetadata = () => resolve();
        window.setTimeout(resolve, 1200);
      });
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 320));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (!video.videoWidth || !video.videoHeight) {
      throw new Error("摄像头未输出有效画面");
    }
    const maxWidth = 1280;
    const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imageDataUrl = canvas.toDataURL("image/jpeg", 0.84);
    return {
      imageDataUrl,
      sourceLabel: label ? `电脑摄像头（${label}·自主单帧）` : "电脑摄像头（自主单帧）",
    };
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
  }
}
