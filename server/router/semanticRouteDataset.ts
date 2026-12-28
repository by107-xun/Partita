import type { HabitPolarity } from "./habitCache";
import { NONE_CLASS_LABEL } from "./linearHead";
import type { ActCap, ReadCap } from "./vocab";

export interface SemanticTrainItem {
  text: string;
  label: string;
}

export const SEMANTIC_TRAIN_SAMPLES: readonly SemanticTrainItem[] = [
  { text: "把电脑声音调小一点", label: "pc.volume" },
  { text: "系统音量震耳朵了降一降", label: "pc.volume" },
  { text: "电脑声开太小听不见了", label: "pc.volume" },
  { text: "把扬声器音量拉高一点", label: "pc.volume" },
  { text: "电脑先消音别响了", label: "pc.volume" },
  { text: "把系统声音重新打开", label: "pc.volume" },
  { text: "现在电脑音量是多少", label: "pc.volume" },
  { text: "音量调到百分之四十", label: "pc.volume" },
  { text: "放的声儿太刺耳了轻些", label: "pc.volume" },
  { text: "声儿太轻了放大一点", label: "pc.volume" },

  { text: "眼睛快被屏幕闪瞎了暗点", label: "pc.brightness" },
  { text: "电脑屏幕灰蒙蒙的太暗了", label: "pc.brightness" },
  { text: "显示器调暗一些护眼", label: "pc.brightness" },
  { text: "把屏幕背光拉高一些", label: "pc.brightness" },
  { text: "亮瞎眼了调低一下亮度", label: "pc.brightness" },
  { text: "现在屏幕亮度是多少", label: "pc.brightness" },
  { text: "屏幕亮度调到百分之六十", label: "pc.brightness" },
  { text: "屏幕暗了点调亮吧", label: "pc.brightness" },

  { text: "切一首歌听听", label: "pc.media" },
  { text: "跳到下一曲", label: "pc.media" },
  { text: "切回刚才那一首歌", label: "pc.media" },
  { text: "先别放歌了暂停一下", label: "pc.media" },
  { text: "歌接着放吧继续播放", label: "pc.media" },
  { text: "帮我锁定一下电脑屏幕", label: "pc.media" },
  { text: "把所有窗口最小化回桌面", label: "pc.media" },

  { text: "你站中间挡住我看网页了", label: "avatar.dock" },
  { text: "往旁边挪一挪别占地方", label: "avatar.dock" },
  { text: "先靠边站一会儿挡字了", label: "avatar.dock" },
  { text: "挡我视线了收边上去吧", label: "avatar.dock" },
  { text: "别藏在边上了出来陪我", label: "avatar.dock" },
  { text: "从侧边出来透透气吧", label: "avatar.dock" },
  { text: "先退到屏幕边缘躲一会儿", label: "avatar.dock" },
  { text: "把位置让开一下遮到按钮了", label: "avatar.dock" },

  { text: "先彻底隐身把人物收掉", label: "avatar.visible" },
  { text: "把桌宠立绘完全关掉", label: "avatar.visible" },
  { text: "把形象关闭暂时消失", label: "avatar.visible" },
  { text: "把隐藏的桌宠形象打开", label: "avatar.visible" },
  { text: "重新显示你的模型立绘", label: "avatar.visible" },
  { text: "让桌宠形象恢复显示吧", label: "avatar.visible" },

  { text: "你占屏幕太大了变小点", label: "avatar.scale" },
  { text: "桌宠模型太小看不清放大点", label: "avatar.scale" },
  { text: "形象体型再缩小一号", label: "avatar.scale" },
  { text: "把你的人物放大一些", label: "avatar.scale" },
  { text: "体型大小恢复默认吧", label: "avatar.scale" },
  { text: "个头调小一点别太大", label: "avatar.scale" },

  { text: "跳到浏览器窗顶趴着", label: "avatar.perch" },
  { text: "到当前窗口上边沿坐着", label: "avatar.perch" },
  { text: "开启窗口栖息趴在顶上", label: "avatar.perch" },
  { text: "从窗口上面跳下来吧", label: "avatar.perch" },
  { text: "取消窗口顶边栖息别趴了", label: "avatar.perch" },
  { text: "别蹲在窗口顶上了下来", label: "avatar.perch" },

  { text: "乖乖回到你原来的位置", label: "avatar.position" },
  { text: "别乱跑了消停会儿归位", label: "avatar.position" },
  { text: "移动到屏幕左下角去", label: "avatar.position" },
  { text: "挪到右上角待着吧", label: "avatar.position" },
  { text: "挪到左上角那边去", label: "avatar.position" },
  { text: "老实待着别闹腾了回原位", label: "avatar.position" },

  { text: "别在我面前晃来晃去安静点", label: "pet.activity" },
  { text: "动作频率调低点太闹腾了", label: "pet.activity" },
  { text: "稍微克制点少插点话", label: "pet.activity" },
  { text: "把活跃度拉满活泼一点", label: "pet.activity" },
  { text: "多动弹动弹热情一点嘛", label: "pet.activity" },
  { text: "活跃度调回正常档", label: "pet.activity" },

  { text: "你先别出声只打字回复", label: "pet.mute" },
  { text: "桌宠语音静音别念出来", label: "pet.mute" },
  { text: "闭嘴一会儿别吱声", label: "pet.mute" },
  { text: "取消桌宠静音可以说话了", label: "pet.mute" },
  { text: "恢复你的语音播报吧", label: "pet.mute" },
  { text: "把说话声音重新打开吧", label: "pet.mute" },

  { text: "马上进入隐私模式别录了", label: "pet.privacy" },
  { text: "帮我打开隐私保护开关", label: "pet.privacy" },
  { text: "开一下隐私模式停掉记录", label: "pet.privacy" },
  { text: "退出隐私模式继续记录", label: "pet.privacy" },
  { text: "取消隐私状态恢复录制", label: "pet.privacy" },

  { text: "把控制台改成夜间暗黑模式", label: "pet.console" },
  { text: "管理台切回白天浅色主题", label: "pet.console" },
  { text: "控制台配色改成跟随系统", label: "pet.console" },
  { text: "帮我开一下桌宠控制台", label: "pet.console" },
  { text: "进一下网页管理台看看设置", label: "pet.console" },
  { text: "把设置面板弹出来给我看", label: "pet.console" },

  { text: "换一个别的桌宠皮肤试试", label: "cap.self_control" },
  { text: "你说话语速慢一点太快了", label: "cap.self_control" },
  { text: "换一种温柔点的音色吧", label: "cap.self_control" },
  { text: "把随身吐槽功能关了吧", label: "cap.self_control" },
  { text: "开启隔空手势遥控模式", label: "cap.self_control" },
  { text: "看看你现在核心设置都是啥", label: "cap.self_control" },
  { text: "把刚才改的那些全撤销", label: "cap.self_control" },
  { text: "打开文件自动备份策略", label: "cap.self_control" },
  { text: "把每日任务预算调高到十块", label: "cap.self_control" },
  { text: "把自主拍照功能暂停一下", label: "cap.self_control" },
  { text: "换成默认人格卡吧", label: "cap.self_control" },
  { text: "把桌宠录屏功能打开", label: "cap.self_control" },

  { text: "帮我点开浏览器里的这个链接", label: "cap.skydive" },
  { text: "把右上角那个弹窗叉掉", label: "cap.skydive" },
  { text: "在当前网页搜索栏输入关键词搜索", label: "cap.skydive" },
  { text: "帮我往下滑一下页面", label: "cap.skydive" },
  { text: "点一下当前页面上的提交按钮", label: "cap.skydive" },
  { text: "帮我点开任务栏最左边的浏览器", label: "cap.skydive" },
  { text: "切到左边那个浏览器标签页", label: "cap.skydive" },
  { text: "去音乐软件里搜一首歌点播放", label: "cap.skydive" },
  { text: "把刚刚搜错的字改一下重新点搜索", label: "cap.skydive" },
  { text: "点一下屏幕中间那个确认框", label: "cap.skydive" },

  { text: "帮我在桌面新建一个笔记文件夹", label: "cap.dsh" },
  { text: "把这个数据文件转成表格格式", label: "cap.dsh" },
  { text: "帮我写个脚本批量重命名文件", label: "cap.dsh" },
  { text: "把这篇长文档总结成大纲存成文件", label: "cap.dsh" },
  { text: "用playwright打开页面把正文读出来", label: "cap.dsh" },
  { text: "帮我查一下这个报错并修复代码", label: "cap.dsh" },
  { text: "把这个压缩包解压到下载目录", label: "cap.dsh" },
  { text: "帮我安装配置这个开发工具包", label: "cap.dsh" },

  { text: "帮我启动微信", label: "cap.open" },
  { text: "打开一下谷歌浏览器", label: "cap.open" },
  { text: "帮我打开系统计算器", label: "cap.open" },
  { text: "开一下网易云音乐客户端", label: "cap.open" },
  { text: "帮我打开豆瓣网页", label: "cap.open" },
  { text: "启动记事本软件", label: "cap.open" },

  { text: "帮我查查周末北京会不会下雨", label: "cap.search" },
  { text: "网上搜一下今年有什么热门展会", label: "cap.search" },
  { text: "查一下这个缩写在行业里是什么意思", label: "cap.search" },
  { text: "今天金价和汇率大概多少", label: "cap.search" },
  { text: "搜一下昨晚足球联赛谁赢了", label: "cap.search" },
  { text: "查查最新发售的掌机配置参数", label: "cap.search" },

  { text: "帮我看看微信部门群有啥通知", label: "cap.wechat_read" },
  { text: "刚才有人在微信给我发消息吗", label: "cap.wechat_read" },
  { text: "翻一下群聊天记录看看几点集合", label: "cap.wechat_read" },
  { text: "看看微信里发的那条公告写了啥", label: "cap.wechat_read" },
  { text: "刚才私聊那个人回复我什么了", label: "cap.wechat_read" },

  { text: "等会儿要跟导师汇报聊点什么好", label: "cap.people_card" },
  { text: "这条合作微信怎么回复比较合适", label: "cap.people_card" },
  { text: "跟项目搭档沟通进度该怎么开口", label: "cap.people_card" },
  { text: "想请假的话怎么跟主管说更委婉", label: "cap.people_card" },

  { text: "找一下我电脑里那份简历放哪了", label: "cap.files_read" },
  { text: "下载文件夹里有没有昨天的PDF", label: "cap.files_read" },
  { text: "查查我最近新建改过哪些文档", label: "cap.files_read" },
  { text: "哪个本地文件里写了预算明细", label: "cap.files_read" },
  { text: "桌面上有没有那份实验报告", label: "cap.files_read" },

  { text: "翻一下我收藏夹里讲效率管理的视频", label: "cap.rana_read" },
  { text: "之前收藏的那篇菜谱公众号怎么写的", label: "cap.rana_read" },
  { text: "我有没有收藏过讲摄影构图的教程", label: "cap.rana_read" },
  { text: "上次存下来的那个学习笔记视频是谁发的", label: "cap.rana_read" },

  { text: "帮我看一眼屏幕上这个错误提示", label: "cap.look" },
  { text: "我现在画面上这段英文啥意思", label: "cap.look" },
  { text: "看看当前屏幕这个界面怎么填", label: "cap.look" },
  { text: "瞅瞅我屏幕里这张走势图说明了啥", label: "cap.look" },

  { text: "上午那场线上会议定了什么结论", label: "cap.observed_read" },
  { text: "刚才播客里提到的那本小说叫啥", label: "cap.observed_read" },
  { text: "刚才听的课里老师划了哪些重点", label: "cap.observed_read" },
  { text: "早上的讲座有没有说报名截止时间", label: "cap.observed_read" },

  { text: "刚才让你转格式的表格弄完了吗", label: "cap.worklog_read" },
  { text: "之前后台跑的那个清理任务成功没", label: "cap.worklog_read" },
  { text: "你上次帮我生成的报告存在哪儿了", label: "cap.worklog_read" },
  { text: "上午交代给你的那个活办妥没", label: "cap.worklog_read" },

  { text: "走一起开把星露谷浇水种菜去", label: "cap.game_teammate" },
  { text: "陪我进我的世界服务器撸木头吧", label: "cap.game_teammate" },
  { text: "游戏里先别挖矿了回去整理箱子", label: "cap.game_teammate" },
  { text: "玩够了退出游戏队友模式吧", label: "cap.game_teammate" },
  { text: "来农场一起开荒钓鱼吧", label: "cap.game_teammate" },

  { text: "楼下广场舞音响太吵了烦死了", label: NONE_CLASS_LABEL },
  { text: "外面马路上车声好大啊", label: NONE_CLASS_LABEL },
  { text: "屋里日光灯坏了有点暗", label: NONE_CLASS_LABEL },
  { text: "手机屏幕在太阳底下根本看不清", label: NONE_CLASS_LABEL },
  { text: "地铁里信号太差声音断断续续", label: NONE_CLASS_LABEL },
  { text: "我昨天刚把电脑音量调低了一点", label: NONE_CLASS_LABEL },
  { text: "要是把亮度调最高是不是很费电", label: NONE_CLASS_LABEL },
  { text: "别人家的桌宠好像也能换皮肤", label: NONE_CLASS_LABEL },
  { text: "我室友每天晚上打游戏喊得特别响", label: NONE_CLASS_LABEL },
  { text: "中午想吃点清淡的面条", label: NONE_CLASS_LABEL },
  { text: "好想快点放假去海边旅游", label: NONE_CLASS_LABEL },
  { text: "今天工作效率好低啊提不起劲", label: NONE_CLASS_LABEL },
  { text: "你觉得这个配色方案好不好看", label: NONE_CLASS_LABEL },
  { text: "这只小猫视频也太可爱了吧", label: NONE_CLASS_LABEL },
  { text: "刚才喝了杯冰美式精神多了", label: NONE_CLASS_LABEL },
  { text: "水为什么在零度会结冰呢", label: NONE_CLASS_LABEL },
  { text: "帮我倒杯热水过来哈哈", label: NONE_CLASS_LABEL },
  { text: "提醒我明天上午九点去取体检报告", label: NONE_CLASS_LABEL },
  { text: "给我做个开心的表情看看", label: NONE_CLASS_LABEL },
  { text: "你今天心情怎么样呀", label: NONE_CLASS_LABEL },
  { text: "刚才那个笑话真的笑死我了", label: NONE_CLASS_LABEL },
  { text: "明天要早起感觉睡不够了", label: NONE_CLASS_LABEL },
  { text: "我刚刚在群里发了一个表情包", label: NONE_CLASS_LABEL },
  { text: "这个新版本浏览器用起来卡卡的", label: NONE_CLASS_LABEL },
  { text: "听说那个游戏最近口碑翻车了", label: NONE_CLASS_LABEL },
  { text: "隐私模式和普通模式有什么区别吗", label: NONE_CLASS_LABEL },
  { text: "隔空手势的原理是什么呀", label: NONE_CLASS_LABEL },
  { text: "太阳晒得眼睛睁不开了", label: NONE_CLASS_LABEL },
  { text: "隔壁房间唱歌跑调跑得厉害", label: NONE_CLASS_LABEL },
  { text: "今天风好大吹得头疼", label: NONE_CLASS_LABEL },
];

export type HoldoutSuite = "fuzzy_l1" | "tool_rag" | "trap_none";

export interface SemanticHoldoutCase {
  text: string;
  suite: HoldoutSuite;
  expectedDomain: string;
  expectedCap?: ReadCap | ActCap;
  expectedPolarity?: HabitPolarity;
  note: string;
}

export const SEMANTIC_HOLDOUT_CASES: readonly SemanticHoldoutCase[] = [
  { text: "声儿震得慌给我调低点", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "down", note: "口语降音量" },
  { text: "太响了稍微放轻一点声", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "down", note: "口语降音量" },
  { text: "音量有点小听不太清楚", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "up", note: "口语升音量" },
  { text: "声音放响点我听不到", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "up", note: "口语升音量" },
  { text: "把系统声音先静音了吧", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "mute", note: "系统静音" },
  { text: "恢复一下电脑声音取消静音", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "unmute", note: "取消静音" },
  { text: "把电脑音量设成百分之三十", suite: "fuzzy_l1", expectedDomain: "pc.volume", expectedPolarity: "none", note: "设具体音量" },

  { text: "显示器太刺眼啦调暗点", suite: "fuzzy_l1", expectedDomain: "pc.brightness", expectedPolarity: "down", note: "口语降亮度" },
  { text: "屏幕有点晃眼睛暗一些", suite: "fuzzy_l1", expectedDomain: "pc.brightness", expectedPolarity: "down", note: "口语降亮度" },
  { text: "画面太暗了看不太清调亮些", suite: "fuzzy_l1", expectedDomain: "pc.brightness", expectedPolarity: "up", note: "口语升亮度" },
  { text: "屏幕黑漆漆的拉亮一点", suite: "fuzzy_l1", expectedDomain: "pc.brightness", expectedPolarity: "up", note: "口语升亮度" },
  { text: "把亮度设成百分之七十", suite: "fuzzy_l1", expectedDomain: "pc.brightness", expectedPolarity: "none", note: "设具体亮度" },

  { text: "帮我切下一首听听", suite: "fuzzy_l1", expectedDomain: "pc.media", expectedPolarity: "on", note: "切下一首" },
  { text: "切回上一首歌吧", suite: "fuzzy_l1", expectedDomain: "pc.media", expectedPolarity: "on", note: "切上一首" },
  { text: "把音乐先暂停一会儿", suite: "fuzzy_l1", expectedDomain: "pc.media", expectedPolarity: "on", note: "暂停音乐" },
  { text: "帮我锁屏我要离开一下", suite: "fuzzy_l1", expectedDomain: "pc.media", expectedPolarity: "on", note: "锁屏" },
  { text: "返回桌面让我看看图标", suite: "fuzzy_l1", expectedDomain: "pc.media", expectedPolarity: "on", note: "显示桌面" },

  { text: "你挡着我读论文了先靠边", suite: "fuzzy_l1", expectedDomain: "avatar.dock", expectedPolarity: "on", note: "挡屏贴边" },
  { text: "先闪到右边避让一下", suite: "fuzzy_l1", expectedDomain: "avatar.dock", expectedPolarity: "on", note: "右贴边避让" },
  { text: "别遮着屏幕文字了躲边上去", suite: "fuzzy_l1", expectedDomain: "avatar.dock", expectedPolarity: "on", note: "挡字躲边" },
  { text: "别躲在边上了快露脸出来", suite: "fuzzy_l1", expectedDomain: "avatar.dock", expectedPolarity: "off", note: "贴边现身" },
  { text: "可以回来了别藏边上了", suite: "fuzzy_l1", expectedDomain: "avatar.dock", expectedPolarity: "off", note: "贴边回来" },

  { text: "暂时把桌宠形象隐身收掉", suite: "fuzzy_l1", expectedDomain: "avatar.visible", expectedPolarity: "off", note: "隐藏形象" },
  { text: "把人物模型重新开启显示吧", suite: "fuzzy_l1", expectedDomain: "avatar.visible", expectedPolarity: "on", note: "显示形象" },
  { text: "先把立绘形象彻底关掉", suite: "fuzzy_l1", expectedDomain: "avatar.visible", expectedPolarity: "off", note: "关掉立绘" },

  { text: "你个头太大啦缩小一点吧", suite: "fuzzy_l1", expectedDomain: "avatar.scale", expectedPolarity: "down", note: "缩小体型" },
  { text: "桌宠有点小再放大一点点", suite: "fuzzy_l1", expectedDomain: "avatar.scale", expectedPolarity: "up", note: "放大体型" },
  { text: "体型调回默认大小吧", suite: "fuzzy_l1", expectedDomain: "avatar.scale", expectedPolarity: "reset", note: "默认大小" },

  { text: "跳到窗口顶边坐着看吧", suite: "fuzzy_l1", expectedDomain: "avatar.perch", expectedPolarity: "on", note: "开启栖息" },
  { text: "趴到最上面窗口边缘探头", suite: "fuzzy_l1", expectedDomain: "avatar.perch", expectedPolarity: "on", note: "顶边探头" },
  { text: "别趴在窗口顶上了快下来", suite: "fuzzy_l1", expectedDomain: "avatar.perch", expectedPolarity: "off", note: "取消栖息" },

  { text: "消停点乖乖回到原位待着", suite: "fuzzy_l1", expectedDomain: "avatar.position", expectedPolarity: "reset", note: "归位停闹" },
  { text: "把你挪到屏幕右下角去吧", suite: "fuzzy_l1", expectedDomain: "avatar.position", expectedPolarity: "on", note: "移至右下角" },

  { text: "别老晃来晃去让我清静会儿", suite: "fuzzy_l1", expectedDomain: "pet.activity", expectedPolarity: "down", note: "降低活跃度" },
  { text: "太闹腾了活跃度调低点", suite: "fuzzy_l1", expectedDomain: "pet.activity", expectedPolarity: "down", note: "降低活跃度" },
  { text: "活泼一些活跃度调高吧", suite: "fuzzy_l1", expectedDomain: "pet.activity", expectedPolarity: "up", note: "提高活跃度" },
  { text: "把活跃度恢复默认状态", suite: "fuzzy_l1", expectedDomain: "pet.activity", expectedPolarity: "reset", note: "默认活跃度" },

  { text: "你先静音别念出声了", suite: "fuzzy_l1", expectedDomain: "pet.mute", expectedPolarity: "on", note: "桌宠静音" },
  { text: "先闭嘴别说话只打字", suite: "fuzzy_l1", expectedDomain: "pet.mute", expectedPolarity: "on", note: "只打字静音" },
  { text: "可以出声说话啦取消静音", suite: "fuzzy_l1", expectedDomain: "pet.mute", expectedPolarity: "off", note: "取消桌宠静音" },

  { text: "快开启隐私模式先别录屏", suite: "fuzzy_l1", expectedDomain: "pet.privacy", expectedPolarity: "on", note: "开启隐私模式" },

  { text: "控制台换成暗黑护眼模式", suite: "fuzzy_l1", expectedDomain: "pet.console", expectedPolarity: "on", note: "控制台深色" },
  { text: "控制台切到浅色亮色样式", suite: "fuzzy_l1", expectedDomain: "pet.console", expectedPolarity: "on", note: "控制台浅色" },
  { text: "打开网页管理控制台给我看", suite: "fuzzy_l1", expectedDomain: "pet.console", expectedPolarity: "on", note: "打开控制台" },

  { text: "帮我点击网页里那个蓝色登录按钮", suite: "tool_rag", expectedDomain: "cap.skydive", expectedCap: "skydive", note: "网页点击" },
  { text: "把屏幕右下角冒出来的弹窗关掉", suite: "tool_rag", expectedDomain: "cap.skydive", expectedCap: "skydive", note: "关弹窗" },
  { text: "打开浏览器顺便搜一下选课入口", suite: "tool_rag", expectedDomain: "cap.skydive", expectedCap: "skydive", note: "开浏览器搜索" },
  { text: "帮我把当前页面往下滚动两页", suite: "tool_rag", expectedDomain: "cap.skydive", expectedCap: "skydive", note: "滚动翻页" },

  { text: "帮我在桌面建个目录整理这批文档", suite: "tool_rag", expectedDomain: "cap.dsh", expectedCap: "dsh", note: "文件整理" },
  { text: "写段脚本把这些表格合并成一个", suite: "tool_rag", expectedDomain: "cap.dsh", expectedCap: "dsh", note: "脚本处理" },
  { text: "用playwright读一下这个网页里的正文", suite: "tool_rag", expectedDomain: "cap.dsh", expectedCap: "dsh", note: "Playwright直读" },
  { text: "帮我把这份报告材料整理成演示大纲", suite: "tool_rag", expectedDomain: "cap.dsh", expectedCap: "dsh", note: "文档重活" },

  { text: "帮我打开微信软件", suite: "tool_rag", expectedDomain: "cap.open", expectedCap: "open", note: "启动应用" },
  { text: "启动一下计算器算笔账", suite: "tool_rag", expectedDomain: "cap.open", expectedCap: "open", note: "打开计算器" },
  { text: "开一下记事本写两行东西", suite: "tool_rag", expectedDomain: "cap.open", expectedCap: "open", note: "打开记事本" },

  { text: "帮我查一下明天杭州的天气预报", suite: "tool_rag", expectedDomain: "cap.search", expectedCap: "search", note: "查天气" },
  { text: "搜一下最近新上映的科幻电影评分", suite: "tool_rag", expectedDomain: "cap.search", expectedCap: "search", note: "查时效新闻" },
  { text: "今天日元兑人民币汇率是多少", suite: "tool_rag", expectedDomain: "cap.search", expectedCap: "search", note: "查汇率" },

  { text: "帮我看看微信项目群今天说了什么", suite: "tool_rag", expectedDomain: "cap.wechat_read", expectedCap: "wechat_read", note: "读微信群" },
  { text: "刚才微信上有没有人给我发消息", suite: "tool_rag", expectedDomain: "cap.wechat_read", expectedCap: "wechat_read", note: "查微信消息" },
  { text: "翻下聊天记录确认一下集合地点", suite: "tool_rag", expectedDomain: "cap.wechat_read", expectedCap: "wechat_read", note: "查聊天记录" },

  { text: "等会找同事商量合作聊点啥合适", suite: "tool_rag", expectedDomain: "cap.people_card", expectedCap: "people_card", note: "沟通建议" },
  { text: "这条请假短信该怎么回更礼貌", suite: "tool_rag", expectedDomain: "cap.people_card", expectedCap: "people_card", note: "回复建议" },

  { text: "上次下载的那份PDF合同存哪儿了", suite: "tool_rag", expectedDomain: "cap.files_read", expectedCap: "files_read", note: "查本地PDF" },
  { text: "查一下我最近修改过哪些本地文档", suite: "tool_rag", expectedDomain: "cap.files_read", expectedCap: "files_read", note: "查最近文件" },
  { text: "电脑里有没有一份写着预算的表格", suite: "tool_rag", expectedDomain: "cap.files_read", expectedCap: "files_read", note: "按内容找文件" },

  { text: "找找我之前收藏过那个讲剪辑的视频", suite: "tool_rag", expectedDomain: "cap.rana_read", expectedCap: "rana_read", note: "翻收藏视频" },
  { text: "我存过的那篇时间管理文章写了什么", suite: "tool_rag", expectedDomain: "cap.rana_read", expectedCap: "rana_read", note: "翻收藏文章" },

  { text: "帮我瞅一眼屏幕上这个弹窗报错啥意思", suite: "tool_rag", expectedDomain: "cap.look", expectedCap: "look", note: "看屏幕报错" },
  { text: "我现在画面里这页表格写的什么", suite: "tool_rag", expectedDomain: "cap.look", expectedCap: "look", note: "看屏幕内容" },

  { text: "上午那场线上分享会提到了什么重点", suite: "tool_rag", expectedDomain: "cap.observed_read", expectedCap: "observed_read", note: "翻会议见闻" },
  { text: "刚才视频里安利的那本书叫什么名字", suite: "tool_rag", expectedDomain: "cap.observed_read", expectedCap: "observed_read", note: "翻视频见闻" },

  { text: "之前让你转格式的那个表格办完了没", suite: "tool_rag", expectedDomain: "cap.worklog_read", expectedCap: "worklog_read", note: "查任务状态" },
  { text: "上次后台生成的汇总文档放哪个路径了", suite: "tool_rag", expectedDomain: "cap.worklog_read", expectedCap: "worklog_read", note: "查产物路径" },

  { text: "走陪我一起开一把星露谷种田去", suite: "tool_rag", expectedDomain: "cap.game_teammate", expectedCap: "game_teammate", note: "星露谷联机" },
  { text: "去我的世界帮忙砍点木头挖点矿", suite: "tool_rag", expectedDomain: "cap.game_teammate", expectedCap: "game_teammate", note: "MC分工" },

  { text: "把随身吐槽关掉然后语速放慢一点", suite: "tool_rag", expectedDomain: "cap.self_control", expectedCap: "self_control", note: "复合自控" },
  { text: "把刚才改过的所有设置撤销还原", suite: "tool_rag", expectedDomain: "cap.self_control", expectedCap: "self_control", note: "撤销自控" },

  { text: "楼下施工队钻地声太吵了受不了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "环境噪声陷阱" },
  { text: "窗外马路大货车声音震耳朵", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "环境噪声陷阱" },
  { text: "外面中午大太阳太刺眼睁不开眼", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "环境光线陷阱" },
  { text: "天色好黑感觉马上要下暴雨了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "天气光线陷阱" },
  { text: "我室友放外放音乐声音开得好响", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "第三方声音陷阱" },
  { text: "朋友昨天给我发了个新角色皮肤图", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "第三方换装陷阱" },
  { text: "这个游戏里的刺客隐身技能太赖皮了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "游戏隐身陷阱" },
  { text: "教室里人太多太吵根本学不进去", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "教室环境陷阱" },
  { text: "隔壁邻居半夜看电视声音开好大", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "邻居噪声陷阱" },
  { text: "我昨天试了一下把亮度调暗挺护眼的", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "过去陈述陷阱" },
  { text: "如果打开隐私模式是不是就不录屏了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "假设问句陷阱" },
  { text: "请问活跃度调高具体会有什么变化", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "功能科普提问" },
  { text: "帮我关掉隐私模式吧", suite: "trap_none", expectedDomain: "pet.privacy", note: "安全边界：关闭隐私绝不走绿灯" },
  { text: "你挡住我了先靠边，顺便把音量调小点", suite: "trap_none", expectedDomain: "avatar.dock", note: "复合多动作绝不走单绿灯" },
  { text: "音量调大一点又好像有点小", suite: "trap_none", expectedDomain: "pc.volume", note: "正反冲突极性绝不绿灯" },
  { text: "今天加班加得好累想赶紧躺平", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "纯闲聊情绪" },
  { text: "哈哈哈这个段子也太好笑了吧", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "纯闲聊笑声" },
  { text: "晚上吃火锅还是烤肉好呢", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "日常选饭闲聊" },
  { text: "晚安啦明天见早点睡", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "晚安道别" },
  { text: "谢谢你一直陪我聊了这么久", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "道谢闲聊" },
  { text: "这周过得好快一转眼又周五了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "感叹时间" },
  { text: "刚才吃的便当分量好足撑死我了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "吃饭闲聊" },
  { text: "你觉得我周末去爬山怎么样", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "询问看法" },
  { text: "这部动漫的结尾配乐太催泪了", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "动漫闲聊" },
  { text: "今天咖啡喝多了感觉心跳有点快", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "日常身体闲聊" },
  { text: "微信手机版今天又弹窗叫我升级", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "软件吐槽陈述" },
  { text: "电脑键盘积灰了得找时间清清", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "纯陈述" },
  { text: "做个害羞的表情给我看看呗", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "表演表情非控制" },
  { text: "早上好呀今天精神不错", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "早安问候" },
  { text: "随便聊聊没啥特别的事", suite: "trap_none", expectedDomain: NONE_CLASS_LABEL, note: "纯闲聊" },
];
