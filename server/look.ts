import type { VisionResult } from "../shared/protocol";

export function lookInjection(goal: string, r: VisionResult): string {
  const bits = [`【看屏幕·看完了】主人想让你${goal}。你看到的是：${r.summary}`];
  if (r.activity) bits.push(`他可能正在：${r.activity}`);
  if (r.text) bits.push(`画面上的字（原样抄的，别改写）：\n${r.text}`);
  if (r.facts.length) bits.push(`直接看得见的：${r.facts.join("；")}`);
  if (r.uncertainties.length) bits.push(`看不太清、拿不准的：${r.uncertainties.join("；")}`);
  if (r.sensitive) {
    bits.push("⚠ 画面里像是有私密内容（聊天／账号／支付那类）。**别把具体内容念出来**，就说你看到了、问他要不要聊这个。");
  }
  bits.push('用你自己的话说给他听。**拿不准的就说拿不准，别把上面"拿不准"那栏当成事实讲**，更别编画面里没有的东西。');
  return bits.join("\n");
}

export function lookGiven(r: VisionResult, said: string): string {
  const bits = [
    said
      ? `【主人给你看了一张图】他一边给你看一边说：「${said}」`
      : "【主人给你看了一张图】他没说什么，就把图递过来了。",
    `你看到的是：${r.summary}`,
  ];
  if (r.text) bits.push(`图上的字（原样抄的）：\n${r.text}`);
  if (r.facts.length) bits.push(`直接看得见的：${r.facts.join("；")}`);
  if (r.uncertainties.length) bits.push(`看不太清、拿不准的：${r.uncertainties.join("；")}`);
  if (r.sensitive) {
    bits.push("⚠ 画面里像是有私密内容。**别一条条念出来**，捡他关心的那部分说。");
  }
  bits.push(
    said
      ? "顺着他那句话答，别把看到的东西整理成清单报给他听。"
      : "他没说要干嘛，那就自然地说说你看到了什么、或者问他想让你看哪儿。",
    "**拿不准的就说拿不准**——他手里有原图，你编的每一句他都对得上。",
  );
  return bits.join("\n");
}

export function givenFailure(e: unknown): string {
  const why = e instanceof Error ? e.message : String(e);
  return `【主人给你看了一张图·但你没看成】原因：${why}。跟他说一声你这会儿看不了这张图，别装作看见了。`;
}

export function lookFailure(e: unknown): string {
  const why = e instanceof Error ? e.message : String(e);
  return `【看屏幕·没看成】你想看主人的屏幕但没成，原因：${why}。据实跟他说一声，别装作看到了。`;
}

export function lookAskFirst(): string {
  return "【看屏幕·先问一句】主人这句【像是】想让你看看他屏幕上的东西，但话没说满。别自作主张去截屏——用你自己的口气问一句是不是要你看看。";
}

export function cameraLookInjection(goal: string, viaLabel: string, r: VisionResult): string {
  const bits = [`【${viaLabel}·刚拍了一帧看完了（已自动关镜头）】为了回答主人「${goal}」，你刚看了一眼现实画面：${r.summary}`];
  if (r.text) bits.push(`画面上看得清的字（原样抄的，别改写）：\n${r.text}`);
  if (r.facts.length) bits.push(`直接看得见的：${r.facts.join("；")}`);
  if (r.uncertainties.length) bits.push(`看不太清、拿不准的：${r.uncertainties.join("；")}`);
  if (r.sensitive) {
    bits.push("⚠ 画面里像是有私密内容。**别把敏感细节念出来**，只捡他问的那点简短答。");
  }
  bits.push("直接顺着他的问题用自然口语回答；**拿不准的直说看不清/拿不准，绝不猜人物身份，绝不编画面里没有的东西**。");
  return bits.join("\n");
}

export function cameraLookAsk(goal: string, target: "pc" | "phone"): string {
  const dev = target === "phone" ? "手机镜头" : "电脑摄像头";
  const tail = target === "phone"
    ? "你已经顺手把「📷 拍一帧给它」按钮推到他手机屏幕上方了；告诉他如果方便，点一下拍张照给你看，或者直接说「好」也行。"
    : "用你自己的口气短问一句：要不要用电脑摄像头拍一帧看看（他口头说「好」或点确认卡你再拍，拍完立刻关灯）。";
  return `【镜头判断·先问一句】你判断回答「${goal}」需要用${dev}拍一帧现实画面才能看准，但**这一轮还没有拍照**。${tail}别瞎猜答案，也别装作已经看到了。`;
}

export function cameraLookPhoneRequested(goal: string, auto: boolean): string {
  return auto
    ? `【手机镜头·已拉起拍照】你判断「${goal}」需要看眼前画面，已经给主人手机发了拍照请求（正在调起相机/弹出入口）。短短应一声让他对准拍一下发过来，**别现在就瞎猜答案**——拍完画面回来你会立刻告诉他。`
    : cameraLookAsk(goal, "phone");
}

export function cameraLookFailure(viaLabel: string, err: unknown): string {
  const why = err instanceof Error ? err.message : String(err);
  return `【${viaLabel}·没拍成】你想拍一帧帮主人看，但没成功，原因：${why}。如实跟他说一声，别装作看见了。`;
}

export function cameraLookBlocked(): string {
  return "【镜头·隐私模式挡住了】你判断这句话需要看一眼摄像头画面，但主人开着隐私模式（摄像头已被硬拦截，没有拍照）。如实跟他说一声是隐私模式挡住了，别装作看见了。";
}
