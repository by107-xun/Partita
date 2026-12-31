import { operationalMemory } from "../../shared/memorySelection";
import type { WebSocket } from "ws";
import type { ContinuityMode } from "../../shared/protocol";
import { continuityModeLabel, inferContinuityMode, normalizeContinuityMode } from "../continuityMode";
import { embedReady, embedText, vecToBuf } from "../embed";
import { didTouchAnything, touchingFacts, usedExternalThisTurn } from "../factLedger";
import { clockWithoutDay, makeTodoExtractor, shouldDeferAmbientVoiceTodo } from "../judge/todoJudge";
import { decideAssignee } from "../judge/assignee";
import { type RecentTodo, contextBefore, isDirectTodoRetraction, judgeFollowUp, stillFollowing } from "../judge/todoFollowUp";
import { makeResidueJudge, worthResidue } from "../judge/residueJudge";
import { makeOwnerIntentJudge, worthGuessingIntent } from "../judge/ownerIntentJudge";
import { type TodoEcho, askedToRemember, sameThing, todoEchoLine } from "../todoLogic";
import { todoEcho } from "../state/todoEcho";
import { archiveMessage } from "../consoleActions";
import { ownerStateNow } from "../ownerNow";
import { CHAT_MODEL, dchat, judgeChat, pickerWithCloud } from "../llm";
import { acceptsReplaces, addEpisode, addFact, addOrUpdateRule, classifyRuleScope, listFacts, nearestFact, normCat, profileTracesToOwner, recallRulesHybrid, setFactVec, supersedeFact, updateFact } from "../memory";
import { embedEpisode, embedFact, embedRule } from "../memoryVec";
import { focusIsTheJob } from "../openJob";
import { eventWeight, shouldReflect } from "../reflectTrigger";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { lastWork } from "../state/recentWork";
import { reflect } from "../state/reflect";
import { cleanNoteMaybe, groundedHappenedAt, nowString } from "../timeText";
import { addTodo, closeTodo, editTodo, listTodos, mergeIntoTodo, openTodos } from "../todos";
import { addTodoUnlessSame } from "../todoMerge";
import { addChatTodoOffer } from "../screenrec/offers";
import { broadcastOffers, broadcastTodos } from "../ws/todoHandlers";
import { broadcast, broadcastEpisodes, broadcastMemory, broadcastRules, send } from "../ws/hub";
import type { ChatBox, ThreadBox } from "./boxes";
import { noteInferredGoal } from "../goals/ownerGoals";
import type { makeUpkeep } from "./upkeep";

const ENV_FRESH_MS = 2 * 60_000;
const judgeResidue = makeResidueJudge(pickerWithCloud);

const guessOwnerIntent = makeOwnerIntentJudge(pickerWithCloud, judgeChat);
let lastIntentGuessAt = 0;
let recentSpokenTodo: RecentTodo | null = null;

const extractTodo = makeTodoExtractor(pickerWithCloud, judgeChat, nowString, () => (
  envState.envUpdatedAt > 0 && Date.now() - envState.envUpdatedAt < ENV_FRESH_MS ? envState.envCategory : ""
));

export function turnTouchedSomething(): boolean { return didTouchAnything(); }

const PET_IMMEDIATE_TOOL_CMD_RE = /(?:你|请)?(?:帮我|给我|替我|去|直接)?(?:用\s*playwright|用浏览器|开一个?浏览器|打开.{0,14}(?:浏览器|网页|网站|链接|应用|软件|桌面|任务栏|客户端|窗口|界面|直播间)|(?:点一下|点击|点开|开一下|关掉|关闭|关了|最小化|最大化|切到).{0,14}(?:任务栏|窗口|界面|客户端|直播间|直播|弹窗|标签页|按钮|屏幕|屏目|投稿)|把.{0,18}(?:任务栏|窗口|界面|客户端|直播间|直播|弹窗|标签页|按钮|屏幕|屏目|投稿|网易云|B站|哔哩哔哩).{0,8}(?:关掉|关闭|关了|关一下|打开|最小化|最大化|点掉|叉掉)|看一下(?:现在|当前|那个)?(?:playwright|浏览器|屏幕|界面|页面)|在\s*playwright\s*(?:浏览器)?里?(?:找|看|读)|读一下(?:这个|当前|那个)?(?:网页|页面)|帮我(?:搜|查|截屏|截图|调亮|调暗|开灯|关灯|暂停|停下))/i;
const FUTURE_TIME_CUE_RE = /明天|后天|大后天|下周|下个月|周[一二三四五六日天]|星期[一二三四五六日天]|今晚|明早|明晚|\d{1,2}月\d{1,2}[日号]|\d{1,2}\s*点(?:半|\d{1,2}分)?|\d{1,2}:\d{2}/;

export function isImmediatePetToolCommand(text: string): boolean {
  const s = String(text ?? "").trim();
  if (!s || askedToRemember(s) || FUTURE_TIME_CUE_RE.test(s)) return false;
  return PET_IMMEDIATE_TOOL_CMD_RE.test(s);
}

export function makeMemoryExtract(ctx: { socket: WebSocket; chat: ChatBox; thread: ThreadBox; forgetMemory: ReturnType<typeof makeUpkeep>["forgetMemory"]; ENV_FACT_BOUNDARY: string; backedGist: (v: unknown) => string; consolidate: (reason: string) => Promise<void>; setContinuityMode: (mode: ContinuityMode, reason: string) => void }) {
  const { socket, chat, thread, forgetMemory, ENV_FACT_BOUNDARY, backedGist, consolidate, setContinuityMode } = ctx;

  async function extractMemory(userText: string, reply = "") {
    try {
      console.log("[记忆] 抽取检查这句：", userText);
      const facts = listFacts();
      const listStr = facts.length
        ? facts.map((f) => `#${f.id}｜${f.category}｜${f.content}`).join("\n")
        : "（还没有）";
      const recentCtx = thread.conversationRuntime.history
        .filter((m) => m.role === "user" || m.role === "assistant")
        .slice(-7)
        .map((m) => `${m.role === "user" ? "用户" : "你"}：${m.content}`)
        .join("\n") || "（无）";
      const ruleContext = [focus.currentFocus, userText, reply, envState.envTitle, envState.envCategory].filter(Boolean).join(" ");
      const ruleVec = embedReady() && ruleContext ? await embedText(ruleContext) : null;
      const similarRules = ruleContext ? recallRulesHybrid(ruleContext, ruleVec, 4, { allowShort: true, maxShort: 2 }) : [];
      const similarRuleStr = similarRules.length
        ? similarRules.map((r) => `#${r.id}｜${r.scope === "short" ? "[短期]" : "[长期]"}${r.topic}｜${r.content}`).join("\n")
        : "（暂无相似规则）";
      const r = await dchat({
        model: CHAT_MODEL,
        temperature: 0,
        max_tokens: 320,
        messages: [
          { role: "system", content: `你是"记忆抽取器"。一次做两件事：① 给这轮对话记一笔【事件】(发生过的事，带情绪，会随时间淡忘)；② 从用户这句话里抽出值得【永久记住】的、关于用户本人的稳定【画像】事实。

已有画像（每条 #后面是编号id，用来判断更新/去重）：
${listStr}

===== 一、事件 event =====
给这轮记一句话，角度是【发生了什么事】。门槛低——只要这轮有【值得以后还记得】的东西就记一笔：① 用户透露了自己的事（喜好/情绪/计划/经历/此刻在做什么）；② 或者你这轮做了【值得记的事】——查到并告知了有价值的具体信息、答应了什么、明确表了态（也就是下面 self_gist 会有内容）。
下面这些给 null：纯噪音、纯语气词、只有你附和两句；以及【用户只是问一个外部知识/事实("某术语是什么""有什么活动")、你也没查到/没给出值得记的内容、又没透露他自己 → 给 null，别记成"用户询问了X"这种查询流水账】。
【重要·别把有用的也丢了】：如果用户的问句你【查到并告知了有价值的具体信息】(如今晚的对阵、某演唱会安排、赛程结果)，这轮要记——但 content 别写"用户问了X"，写成【得知/你告知了什么】(如"得知今晚甲队对乙队赛程""帮用户查到某演出有杭州站")，要点同时放进 self_gist。
【防幻觉·过滤网】只记**用户这轮真实说的/真实发生的**。AI 回复里**编的、没核实的**东西一律不准当真记进去：虚构的共同往事（"我们一起…"其实没发生）、AI 拍脑袋的事实断言、AI 谎称的现实经历——这些都不是"发生过的事"，别记。拿不准是不是真的，就当没有、给 null。
字段：
- type：闲聊 | 分享 | 情绪 | 计划 | 经历（挑最贴切的一个）
- content：第三人称一句话，尽量短，如"和朋友打联机游戏打到凌晨"。【不要用"今天/明天/昨天/现在/刚才/下周"等相对时间词】——发生时间由系统按记录时刻自动标注；若这件事跟某个具体时间点有关（如某天的计划/约定），就按上面给的"现在时间"把它换算成【具体日期】写进去（如"6月14日打算去西湖"），绝不要写成"明天去西湖"（相对词以后再读会被当成那时的'今天'，造成时间错乱）。【看比赛/打游戏时，用户报的"N-M"(如11-12、9-7、5-8)是【当前比分】，记成比分，绝不能记成时间段("11点到12点")或年份】
- happened_at：这件事【实际发生】的 ISO 日期时间或空串。只有用户原话或最近对话明确给出具体日期/时间时才填；如果只能判断是过去但不知道具体日期，留空。
- time_note：简短时间说明。尤其是【今天只是澄清/纠正一件旧事】时，必须写清楚，如"实际是过去某天，今天只是澄清"、"指向过去某次赶火车，具体日期待确认"。不要凭空写具体月份；只有用户原话或最近对话明确给出日期时才写具体日期。如果 happened_at 已经精确，可留空或写一句解释。
- entities：涉及的人/物/地，逗号分隔关键词，没有就空串
- emotion：用户这轮的情绪 happy|sad|excited|tired|angry|calm|neutral，看不出就 neutral
- importance：重要性 1~5。普通闲聊 2~3；明显的情绪波动 / 对用户要紧的计划或经历 4~5；极琐碎 1
- self_gist：【你自己这轮值得记的要点】——只在你做了"会影响以后、需要你记住"的事时才填：答应/承诺了什么、给了明确推荐、表了态/给了观点。门槛要高：纯附和、复述、寒暄、单纯关心的话【一律留空】。第一人称、短，如"答应帮他查旅行攻略""推荐了拉面馆""说自己看了比赛回放"。没有就空串。

===== 二、画像 facts =====
可记的例子：名字、就读的学校、所在城市/地区、职业/年级、长期的喜好与讨厌、在意的人、重要日子、雷区、长期习惯等。
规则：
- 【结合语境判断玩笑】判断"认不认真 / 是不是玩笑"时，务必结合【最近对话的语气】和【你对这个人的了解（上面的已有画像）】：这几句在拌嘴打趣、或前后自相矛盾(一会儿要一会儿又不要)、或这人本就爱开玩笑 → 当玩笑、别当真、别记；只有语气认真、郑重，才当真。
- 一般情况只记长期稳定的事实；一次性闲聊、临时状态(今天累了/现在饿了)、问句、对你的夸奖、你自己说的话，都不要记进画像（这些归事件那边）。
- 【手头的任务不进画像】作业 / 小组分工 / 项目里负责哪块 / 截止时间 / 这周要交的东西 —— 这些过一阵子就结束，是【待办】不是他这个人的特点，一律不记进画像（例："我负责小组作业的序言部分，周三前交" → 画像给 []）。他长期的身份（在哪上学、学什么专业、做什么工作）才是画像。
- 【长期地点要记】：长期居住地、未来几年要待的城市/地区，属于稳定事实，要记——即使说得犹豫("应该""可能""大概")，只要意思是"长期/未来几年在某地"。例："最近应该会住杭州、可能未来三五年也在杭州" → 记 {"category":"地点","content":"未来几年住在杭州"}。（注意区分：只是"这两天去杭州玩"这种短期行程不记进画像，但可作为事件。）
- 【人生阶段/近况要带时间锚】：毕业、入学、换工作/入职离职、搬家、备考、恋爱或婚姻状态 这类【会沿时间轴推进、迟早会变】的事，照样可以记进画像，但【务必锚成绝对时间、禁用"最近/正在/准备/刚/这阵子/现在"等相对词】——相对词存进永久记忆会过期成假("最近毕业"放半年还说"最近"就错了)。按上面给的"现在时间"换算："最近毕业"→"2026年6月毕业"、"准备读研"→"2026年6月在准备读研"；说不准具体月份就写到年("2026年毕业")。【别替用户脑补没说的细节】(如没指明是本科/硕士毕业就别擅自写"本科毕业")——只记他真说了的，连不连得上别的阶段，留给聊天时自然推测。
- 【明确叫你记】：用户【认真、郑重地】要你记住某事（"记住…""记一下""帮我记着…"）就记下来，即使不算长期稳定。但这两类不记：① 没有具体内容的气话/威胁（"你给我记住！""记住你个鬼"）；② 带命令/赌气/调侃口吻的"你给我记着""给我记好了"，且内容只是当下拌嘴里随口的琐碎好恶（尤其吃的口味这种说着玩的）——多半是开玩笑，不记进画像；除非用户明显是认真、长期地要你记住。
- 【言行一致】：下面会给出"你刚才的回复"。如果你在回复里答应了要记、或说了"好的我记住了/记下啦"这类，就把用户这句里对应的内容记下来（既然嘴上答应了就别食言）；除非你的回复明显是开玩笑/调侃语气、并非真要记。
- 【更具体=新信息】：如果这句比某条已有记忆【更具体】（例：已有"喜欢吃好吃的"、这次说"喜欢吃巧克力"；已有"爱打游戏"、这次说具体某款游戏），算新信息，要【新增】记下来，不要当成重复跳过，也不用替换那条笼统的。
- 【更新/纠正】：如果这句是对某条已有记忆的改变/纠正（例：已有"本科在读"现在说"大四了"；已有"喜欢火影"现在说"不喜欢火影了"），在该项里加 "replaces": 那条的编号id（原样照抄#后的数字，不是第几个），表示用新的替换旧的那条。
- 【全新】是全新的事，不加 replaces。
- 【重复/近义】：这句和某条已有记忆是【同一个意思】（哪怕换了说法、更口语），就当重复、整条不输出。例：已有"喜欢睡觉"、这次"喜欢睡懒觉/爱睡觉" → 重复，不记；已有"讨厌吵闹"、这次"不喜欢太吵" → 重复，不记。（和【更具体=新信息】区分：只有当出现了已有记忆里【没有的、更细的具体对象】——某款具体游戏、某种具体食物——才算更具体、要新增；只是换个说法不算。）
- content 第三人称、尽量短；不要写成"用户要求记住…"。没有值得记的画像就给 []。

===== 三、环境与相似规则（给 focus/rules 判断用）=====
当前环境信号：${envState.envCategory || "（无）"}${envState.envTitle ? `｜窗口/视频标题：${envState.envTitle}` : ""}
${ENV_FACT_BOUNDARY}
已存相似规则候选（可用于“和某游戏/比赛/关系处理/协作约定一样或类似”这类迁移；只是候选，别硬套）：
${similarRuleStr}

规则迁移办法：
- 相似规则【必须先确认再迁移】。即使用户说“和X规则一样/按X那套/类似X”，这也只表示可以提出迁移候选；除非最近上下文里你已经问过“是否沿用/是否等同/哪些条款相同”，且用户明确确认，否则不要把 X 的规则复制进当前对象的 rules。
- 确认方式要自然多样：可以直接问“那是不是和X那套一样？”，也可以挑出你记得的关键条款问“也是先到几分/加时怎么判/边界怎么处理吗？”，还可以在人际关系或协作规则里问“那是不是也按之前那种处理边界/先询问再行动的方式？”不要局限在任何两个游戏例子。
- 用户确认后，才能把旧规则复制为当前新游戏/新比赛/新人际关系场景/新协作场景的 rules；必要时按用户刚说的新信息微调后，focus 写成【新对象】而不是旧对象。
- 如果用户只说“这是沙盒建造/塔防/BO3/狼人杀/朋友关系要这样处理”这类粗分类，而候选里有类似规则，只能把候选当提前量：回复里先确认，rules 暂时留空或只写用户这轮亲口说出的规则。
- focus 要尽量落到具体对象：优先从用户原话、当前窗口标题、上下文里提取游戏/比赛/关系对象/协作场景/活动名；不要只写“这个游戏/这件事”。标题只能帮你识别名称，不能补标题没写的细节。

===== 四、当前焦点 focus + 规则 rules =====
focus：用户【此刻正在做、需要你持续跟着的一件事】(如"看某场球赛"、"打某款游戏"、"玩某桌游")。它是给下一句回复当【背景锚】，让你别把正在追的事跟丢、别串台。
当前焦点（上一轮判定的）：${focus.currentFocus || "（无）"}
focus 规则：① 默认【沿用】当前焦点——哪怕这句只是"嘿嘿""11-12""他赢了"这种只言片语，只要还在这件事里就照抄；② 用户明显【换了事】→ 换新焦点；③ 用户说"看完了/结束了/不看了/睡了/不聊这个了"、或明显聊起完全无关的事 → 【清空】(给 "")；④ 只在确有"持续进行中的事"时才填，纯问答/闲聊/情绪倾诉不算。

rules：当前对象/场景的【外部规则/设定/相处原则/操作约定】，【从用户说的话里学，不是你编、绝不写死】。抽取范围要广泛、领域中立：游戏玩法、比赛赛制、桌游/活动规则、创作或协作约定、人际相处方式、沟通边界、某类场景的处理原则，都可以是 rules。
信息归属边界：① "某人是谁/用户和某人的关系/用户个人长期偏好或背景"属于长期记忆/画像，不是 rules；② "这类关系或这类场景通常怎么相处/怎么处理/有什么边界"才是 rules；③ "系统进入某状态后应该怎么持续执行任务"属于状态锚点/运行策略，不是 rules；④ 例子只做启发，不要因为例子偏游戏或偏某个用户，就漏掉别的领域。
例子：玩法赛制里的"13分才赢""这把是BO3""先到3分""半场换边""狼人杀9人局"；人际相处里的"亲近朋友可以互相帮助也可以适度调侃""谈敏感关系时先确认边界再建议"；协作约定里的"生成方案前先确认目标和限制""未经确认不自动迁移旧规则"。
当前规则（上一轮的）：${focus.focusRules || "（无）"}
rules 规则：① 累积保留之前学到的 + 加上这轮新出现/被纠正的，捋成一两句短话；② 用户【纠正】你某条规则 → 【改成正确的那条】，别再用错的；③ 焦点换了/清空 → rules 也清空(给 "")；④ 只放【相对稳定、可复用到同类对象/同类场景的规则或原则】，【别把会变的比分/临时进度/一次性情绪/个人事实/系统状态工作方式写进 rules】；一次性的干活吩咐（建某个文件、下个东西、装个包）不是 rules，你自己怎么办事（排队、先等几秒、先备份、先建目录）更不是——那是你的运行方式，不是主人教的规矩；⑤ 从相似旧规则迁移时必须先确认，未确认只当候选，不写入 rules；没有明确规则就给 ""。

mode：当前持续上下文里的【陪伴姿态】，不是规则库、不是用户命令、也不是死板流程。只在 focus 存在时选择；focus 为空时 mode 必须是 "none"。
可选值：
- "follow_live"：跟进任何正在变化的动态事件或进展，如比赛/直播结果、排队、物流、倒计时、项目进度、等待消息；要盯住最新信息，但不编数字和结果。
- "play_along"：主人正在玩、操作、创作、做任务，适合一起参与、接动作、给轻量反馈。
- "listen_along"：主人在看/听/读内容，适合共同观看/聆听/评论，但不编具体内容。
- "relationship_context"：主人在持续讨论人际关系、相处边界、沟通原则、关系处理。
- "task_watch"：主人希望你帮忙看顾、等待、提醒、持续留意某件事。
- "none"：普通闲聊、问答、纯情绪倾诉、或没有持续上下文。
mode 要领域中立，不要因为例子里有游戏/比赛就把系统理解成电竞陪看；任何需要持续跟着的生活、工作、关系、创作、等待场景都可以进入合适姿态。

===== 输出 =====
严格的 JSON 对象：{"event": {"type":"…","content":"…","happened_at":"ISO时间或空串","time_note":"时间说明或空串","entities":"…","emotion":"…","importance":1到5,"self_gist":"…或空串"} 或 null, "facts": [ {"category":"名字|喜好|雷区|在意的人|职业|学校|地点|约定|其他","content":"…","replaces":编号id或省略}, … ], "focus":"用户当前在持续做的一件事，或空串", "rules":"这件事的关键规则/设定(从用户的话学,尤其纠正)，或空串", "mode":"none|follow_live|play_along|listen_along|relationship_context|task_watch"}。
只输出 JSON，不要任何解释或代码块标记。` },
          { role: "user", content: `最近对话（按时间先后，判断语气/是否玩笑时参考）：\n${recentCtx}\n\n现在时间：${nowString()}\n【要判断的就是这句】用户刚说：${userText}${reply ? `\n（你刚才的回复：${reply}）` : ""}` },
        ],
      });
      let raw = (r.choices[0]?.message?.content ?? "").trim();
      raw = raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      let parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) parsed = { event: null, facts: parsed };

      const ev = parsed?.event;
      if (ev && typeof ev === "object" && typeof ev.content === "string" && ev.content.trim()) {
        embedEpisode(addEpisode(ev.content, {
          type: typeof ev.type === "string" ? ev.type : "闲聊",
          entities: typeof ev.entities === "string" ? ev.entities : "",
          emotion: typeof ev.emotion === "string" ? ev.emotion : "",
          importance: typeof ev.importance === "number" ? ev.importance : 3,
          happened_at: groundedHappenedAt(ev.happened_at, `${recentCtx}\n${userText}\n${reply || ""}`),
          time_note: cleanNoteMaybe(ev.time_note),
          self_gist: backedGist(ev.self_gist),
          basis: turnTouchedSomething() ? "tool" : "said",
          evidence: touchingFacts(),
        }));
        reflect.weightSinceReflect += eventWeight(ev.importance);
        if (shouldReflect(reflect.weightSinceReflect)) {
          console.log(`[记忆] 攒够分量 ${reflect.weightSinceReflect} → 复盘`);
          reflect.weightSinceReflect = 0;
          consolidate("攒够分量");
        }
      } else {
        console.log("[记忆] → 这轮没记事件");
      }

      if (typeof parsed?.focus === "string") {
        const f = parsed.focus.trim();
        const prevFocus = focus.currentFocus;
        const prevSince = focus.focusSince;
        if (f && f !== "无" && f !== "（无）") {
          focus.currentFocus = f; focus.focusAt = Date.now();
          if (!sameThing(prevFocus, f)) focus.focusSince = Date.now();
        } else { focus.currentFocus = ""; focus.focusSince = 0; }
        maybeRecordResidue(prevFocus, prevSince, focus.currentFocus, userText);
        if (!focus.currentFocus) {
          focus.focusRules = "";
          setContinuityMode("none", "focus cleared by extractor");
        }
        else if (typeof parsed?.rules === "string") {
          const fr = parsed.rules.trim();
          focus.focusRules = (fr && fr !== "无" && fr !== "（无）") ? fr : "";
        }
        if (focus.currentFocus) {
          const parsedMode = normalizeContinuityMode(parsed?.mode);
          const inferredMode = inferContinuityMode(userText, focus.currentFocus, envState.envCategory);
          const nextMode = parsedMode !== "none" ? parsedMode : inferredMode !== "none" ? inferredMode : focus.currentMode;
          setContinuityMode(nextMode, `focus=${focus.currentFocus.slice(0, 24)}`);
        }
        console.log(`[焦点] ${focus.currentFocus || "（无）"}${focus.focusRules ? ` ｜规则：${focus.focusRules}` : ""}${focus.currentMode !== "none" ? ` ｜姿态：${continuityModeLabel(focus.currentMode)}` : ""}`);
        const jobFocus = Boolean(focus.currentFocus) && focusIsTheJob(focus.currentFocus, lastWork.lastDshJob);
        const abandonedJob = jobFocus && Boolean(lastWork.lastDshJob?.stopped) && /^(?:算了|不用了|别弄了|取消|不做了)[。！!]?$/.test(userText.trim());
        if (focus.currentFocus && focus.focusRules && !abandonedJob) {
          const ruleScope = classifyRuleScope(focus.currentFocus, focus.focusRules, jobFocus);
          embedRule(addOrUpdateRule(focus.currentFocus, focus.focusRules, "focus", { scope: ruleScope }));
          broadcastRules();
        }
      }

      const arr = Array.isArray(parsed?.facts) ? parsed.facts : [];
      if (arr.length === 0) console.log("[记忆] → 这句没有值得长期记的画像");
      for (const item of arr) {
        const content = item?.content;
        if (typeof content === "string" && content.trim() && !operationalMemory(content)) {
          if (usedExternalThisTurn() && !profileTracesToOwner(content, userText)) {
            console.log(`[记忆·对账] 这轮搜过网，而这条画像主人一个字都没说过 → 不记：「${content.trim().slice(0, 60)}」`);
            continue;
          }
          const cat = normCat(item.category);
          const rep = typeof item.replaces === "number" ? Math.trunc(item.replaces) : null;
          const repTarget = rep ? facts.find((f) => f.id === rep) : undefined;
          const replaced = acceptsReplaces(repTarget, cat);
          if (rep && !replaced) {
            console.log(`[记忆·对账] 不认这次替换 #${rep}：`
              + `${repTarget ? `分类对不上（旧「${repTarget.category}」vs 新「${cat}」）` : "这个编号根本不存在"}`
              + ` → 当新增处理，老的留着`);
          }
          const nv = embedReady() ? await embedText(content.trim()) : null;
          const dup = !replaced && nv ? nearestFact(nv, cat) : null;
          if (dup) {
            console.log(`[记忆·去重] 跟 #${dup.id}「${dup.content.slice(0, 24)}」像到 ${dup.sim.toFixed(2)} → 改它，不新增`);
            updateFact(dup.id, content.trim(), cat);
            setFactVec(dup.id, vecToBuf(nv!));
            chat.lastAddedFactId = dup.id;
            send(socket, { type: "system", payload: { text: `📝 更新了：${content.trim()}` } });
            continue;
          }
          const f = addFact(content, cat);
          if (f) {
            if (nv) setFactVec(f.id, vecToBuf(nv)); else embedFact(f);
            chat.lastAddedFactId = f.id;
            if (replaced && repTarget && supersedeFact(repTarget.id, f.id)) {
              console.log(`[记忆] 更新：#${f.id}「${f.content.slice(0, 24)}」顶替 #${repTarget.id}`
                + `「${repTarget.content.slice(0, 24)}」（旧的没删，只是不再注入）`);
            }
            send(socket, { type: "system", payload: { text: `📝 ${replaced ? "更新" : "记住"}了：${f.content}` } });
          }
        }
      }
      broadcastMemory();
      broadcastEpisodes();
    } catch (e: any) {
      console.log("[记忆] 抽取出错/没解析出 JSON（忽略）：", e?.message ?? e);
    }
  }

  function retractRecentTodo(said: string): boolean {
    const now = Date.now();
    if (!stillFollowing(recentSpokenTodo, now)) { recentSpokenTodo = null; return false; }
    const recent = recentSpokenTodo;
    recentSpokenTodo = null;
    closeTodo(recent.id, "invalid", `主人紧接着澄清：「${said}」`);
    broadcastTodos();
    todoEcho.last = { at: now, said, outcome: "not_recorded" };
    if (process.env.PARTITA_TODO_ECHO !== "0") {
      const line = `已撤回刚才错记的待办「${recent.what}」`;
      archiveMessage("idle_thought", line, { meta: { source: "todo_echo" } });
      broadcast({ type: "idle_thought", payload: { text: line, emotion: "neutral" } });
    }
    return true;
  }

  function maybeRecordTodo(userText: string, opts?: { ambientVoice?: boolean }): void {
    const asked = askedToRemember(userText);
    if (isImmediatePetToolCommand(userText)) {
      console.log(`[待办·抽取] 跳过给桌宠的即时操控指令：「${userText.slice(0, 32)}」`);
      return;
    }
    const said = userText.replace(/\s+/g, " ").trim().slice(0, 40);
    const echoBack = (echo: TodoEcho) => {
      todoEcho.last = echo;
      if (process.env.PARTITA_TODO_ECHO === "0") return;
      const line = todoEchoLine(echo, asked, Date.now());
      if (!line) return;
      archiveMessage("idle_thought", line, { meta: { source: "todo_echo" } });
      broadcast({ type: "idle_thought", payload: { text: line, emotion: "neutral" } });
    };
    const notRecorded = () => echoBack({ at: Date.now(), said, outcome: "not_recorded" });
    void (async () => {
      const now = Date.now();
      if (!stillFollowing(recentSpokenTodo, now)) { recentSpokenTodo = null; return false; }
      const recent = recentSpokenTodo;
      recent.turns++;
      const plan = await judgeFollowUp(judgeChat, recent, userText, now).catch(() => null);
      if (!plan) return false;
      if (plan.cancel) return retractRecentTodo(said);
      if (decideAssignee(userText, "owner").assignee === "other") return false;
      if (plan.what && editTodo(recent.id, { what: plan.what }, "他接着补充")) recent.what = plan.what;
      mergeIntoTodo(recent.id, { note: said, ...(plan.dueAt ? { dueAt: plan.dueAt, clock: clockWithoutDay(userText, now) } : {}) }, "他接着补充");
      broadcastTodos();
      echoBack({ at: Date.now(), said, outcome: "recorded", what: recent.what, dueAt: listTodos(9999).find((t) => t.id === recent.id)?.dueAt ?? "" });
      return true;
    })().then((followed) => {
      if (followed) return;
      return extractTodo(userText, Date.now(), contextBefore(thread.conversationRuntime.history, userText)).then(async (r) => {
      if (!r.draft) {
        if (r.why && !r.why.includes("零模型前置")) console.log(`[待办·抽取] 没记：${r.why}`);
        if (r.has !== null || asked) notRecorded();
        return;
      }
      if (r.verdict !== "record") { console.log(`[待办·抽取] 没记（${r.verdict}）：${r.why}`); notRecorded(); return; }
      const call = decideAssignee(userText, "owner");
      if (call.assignee === "other") {
        console.log(`[待办·抽取] 没记：${call.why} —— ${r.draft.what}`);
        notRecorded();
        return;
      }
      const defer = shouldDeferAmbientVoiceTodo({
        text: userText,
        ambientVoice: opts?.ambientVoice === true,
        asked,
        confidence: r.confidence,
      });
      if (defer.defer) {
        const added = addChatTodoOffer(
          "一直听·待确认",
          [{ what: r.draft.what, quote: userText.slice(0, 120), mine: true, ...(r.draft.dueAt ? { dueAt: r.draft.dueAt } : {}) }],
          Date.now(),
        );
        if (added) broadcastOffers();
        console.log(`[待办·一直听] ${defer.why} → ${added ? "已进待确认清单" : "清单里已有"}：「${r.draft.what}」`);
        notRecorded();
        return;
      }
      const { id } = await addTodoUnlessSame({
        what: r.draft.what,
        dueAt: r.draft.dueAt,
        origin: "extracted",
        originNote: userText.slice(0, 80),
        confidence: r.confidence,
        discharge: r.draft.dueAt ? "at_time" : "on_say_done",
        leadMin: r.draft.leadMin,
        ownWords: said,
      });
      if (!id) { notRecorded(); return; }
      recentSpokenTodo = { id, what: r.draft.what, at: Date.now(), turns: 0 };
      broadcastTodos();
      echoBack({ at: Date.now(), said, outcome: "recorded", what: r.draft.what, dueAt: r.draft.dueAt });
      });
    }).catch(() => { if (asked) notRecorded();  });
  }

  function maybeRecordResidue(prev: string, prevSince: number, next: string, userText: string): void {
    if (!worthResidue(prev, next, prevSince, Date.now())) return;
    if (openTodos().some((t) => t.origin === "residue" && sameThing(t.what, prev))) return;
    void judgeResidue(prev, userText).then((r) => {
      if (!r.leftUnfinished) { console.log(`[待办·残留]「${prev.slice(0, 20)}」没记：${r.why}`); return; }
      addTodo({
        what: prev,
        origin: "residue",
        originNote: next,
        confidence: r.confidence,
        discharge: "on_resume",
      });
      broadcastTodos();
    }).catch(() => {  });
  }

  function maybeGuessOwnerIntent(): void {
    const clues = {
      ownerState: ownerStateNow(Date.now()),
      recentOwnerLines: thread.conversationRuntime.history
        .filter((m) => m.role === "user")
        .slice(-6)
        .map((m) => String(m.content).slice(0, 120)),
    };
    if (!worthGuessingIntent(clues, lastIntentGuessAt, Date.now())) return;
    lastIntentGuessAt = Date.now();
    void guessOwnerIntent(clues).then((r) => {
      console.log(r.guess
        ? `[意图·影子] 他像是在「${r.guess.attention}」→ 为了「${r.guess.goal}」`
          + `（把握 ${r.guess.confidence?.toFixed(2) ?? "不知道"}｜出处「${r.guess.evidence.slice(0, 24)}」）`
          + "　⚠ 影子，不参与任何决定"
        : `[意图·影子] 没猜：${r.why}`);
      if (r.guess) noteInferredGoal({ statement: r.guess.goal, evidence: r.guess.evidence, confidence: r.guess.confidence });
    }).catch(() => {  });
  }

  async function learnFromOwner(userText: string, reply = "", opts?: { ambientVoice?: boolean; skipTodo?: boolean }) {
    const said = userText.replace(/\s+/g, " ").trim().slice(0, 40);
    const retracted = isDirectTodoRetraction(userText) && retractRecentTodo(said);
    if (/忘|别记|不要记|不用记|删|去掉|抹掉|撤销/.test(userText)) {
      const deleted = await forgetMemory(userText);
      if (deleted || retracted) return;
    }
    if (!retracted && (!opts?.skipTodo || askedToRemember(userText))) maybeRecordTodo(userText, opts);
    maybeGuessOwnerIntent();
    await extractMemory(userText, reply);
  }

  return { extractMemory, learnFromOwner };
}
