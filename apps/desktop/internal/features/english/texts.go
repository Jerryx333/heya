package english

import (
	"fmt"
	"github.com/egoist/mygo/i18n"
	"heya/apps/desktop/internal/features"
)

type texts struct {
	keyEffectTexts
	stepTexts
	VoiceGuideTitle                                    string
	VoiceGuideCurrent                                  func(voice string) string
	VoiceGuideSteps                                    string
	VoiceGuideOpen                                     string
	VoiceGuideDismiss                                  string
	StoreInstalled, StoreNew, StoreActions, StoreClose string
	CardsAnswerShortcut, CardsExitShortcut             string

	StoreMore        string
	StoreTitle       string
	StoreEmpty       string
	StoreChoose      string
	StoreDownload    string
	StoreUpdate      string
	StoreRemove      string
	StoreConfirm     string
	StoreCancel      string
	StoreBusy        string
	StoreFailed      string
	StoreUnavailable string
	StoreNone        string
	StoreInfo        func(int, int, int64) string

	CardsMemory              string
	MemoryCardUntypedTyping  func(n int) string
	MemoryCardBlockTyping    func(n int, block string) string
	MemoryCardUntyped        func(n int) string
	MemoryCardProgress       func(n int, typed int) string
	MemoryCardWait           func(block string) string
	MemoryCardTyping         string
	BuildUnavailable         string
	BuildBadOutput           string
	BuildTooLong             string
	BuildInvalid             string
	BuildDisconnected        string
	BuildQueued              string
	BuildSplitting           string
	BuildPreparing           string
	BuildOneInput            string
	BuildProgressUnavailable string
	BuildPacksUnavailable    string
	BuildPanelNew            string
	BuildPanelRetry          string
	BuildPanelClose          string
	BuildPanelUnsupported    string
	BuildPanelPaste          string
	BuildPanelSceneHelp      string
	BuildPanelScene          string
	BuildPanelSceneExample   string
	BuildPanelCount          string
	BuildPanelSubmitting     string
	BuildPanelGenerate       string
	CardsSettings            string
	CardsEmpty               string
	CardsOutdated            string
	CardsRetry               string
	CardsFree                string
	CardsSource              string
	CardsDifficulty          string
	CardsRestart             string
	CardsPractice            string
	CardsKeys                string
	CardsIntro               string
	CardsComplete            string
	CardsFirstTry            string
	CardsTime                string
	CardsStreak              string
	CardsAgain               string
	CardsHome                string
	CardsOK                  string
	CardsRead                string
	CardsAutoRead            string
	CardsRate                string
	CardsReadTimes           string
	CardsHints               string
	CardsIPA                 string
	CardsFeel                string
	CardsKeySound            string
	CardsReward              string
	CardsWrongSound          string
	CardsCombo               string
	CardsParticles           string
	CardsShake               string
	CardsTypingCat           string
	CardsShortcuts           string
	CardsToggleAnswer        string
	CardsNext                string
	CardsPrevious            string
	CardsExit                string
	CircleNobody             string
	CircleNameInvalid        string
	CircleSaveFailed         string
	CircleUnavailable        string
	CircleTitle              string
	CircleHidden             string
	CircleEmpty              string
	CircleOffline            string
	CircleSeenNow            string
	CircleOnline             string
	CircleActive             string
	CircleName               string
	CircleFirstName          string
	CircleNameTitle          string
	CircleNameWhy            string
	CircleClaim              string
	CircleConfirm            string
	CircleSaving             string
	CirclePrivacy            string
	CircleHide               string
	CircleNotify             string
	CircleOnlineToast        string
	MemoryCardTitle          string
	MemoryCardChinese        string
	MemoryCardEnglish        string
	MemoryCardNotes          string
	TypingCustom             string
	TypingCustomHelp         string
	CardsOwn                 string
	CardsLesson              string
	CardsSize                string
	CardsAll                 string
	CardsSizeHelp            string
	CardsLessonDone          string
	CardsWords               string
	CardsPhrases             string
	CardsSentences           string
	CardsLessonInfo          func(int, int, int) string
	CardsPackProgress        func(string, int, int) string
	PageVoiceUnavailable     string
	PageExit                 string
	PageReading              string
	PageHideAnswer           string
	PageShowAnswer           string
	PageNextSentence         string
	TypingWord               string
	TypingMixed              string
	TypingSentence           string
	TypingWordHelp           string
	TypingMixedHelp          string
	TypingSentenceHelp       string
	SoundOff                 string
	SoundClick               string
	SoundTypewriter          string
	SoundBubble              string
	SoundTick                string
	SoundBuzzer              string
	SoundBlueABS             string
	SoundBluePBT             string
	SoundBlackABS            string
	SoundBlackPBT            string
	SoundBrownABS            string
	SoundBrownPBT            string
	SoundRedABS              string
	SoundRedPBT              string
	SoundBlueFull            string
	SoundBlackFull           string
	SoundBrownFull           string
	SoundCreamFull           string
	SoundCream               string
	SoundPandas              string
	SoundTopre               string
	SoundCrystal             string
	SoundOreo                string
	SoundTurquoise           string
	BuildFilling             func(done int, total int) string
	CardsRound               func(n int) string
	CardsPack                func(name string, n int) string
	CardsResume              func() string
	CardsDays                func(n int) string
	CardsSummary             func(sentences int, screens int, first int) string
	CardsSeconds             func(n int) string
	CircleStats              func(today int, streak int) string
	CircleSummary            func(n int, names string) string
	CircleSeenMinutes        func(n int) string
	CircleSeenHours          func(n int) string
	CircleSeenDays           func(n int) string
	CircleAway               func(ago string) string
	MemoryCardAll            func(n int) string
	MemoryCardZhPart         func(text string, n int) string
	PageSentenceLabel        func(at int, n int) string
	PageSentence             func(at int, n int) string
	PageCombo                func(n int, label string) string
	PageAnswer               func(n int) string
	PageWordLetters          func(at int, n int) string
	PageWordWrong            func(at int, word string) string
	PageWordRight            func(at int, word string) string
	BuildDone                func(title string) string
	CardsStats               func(n int, minutes int) string
	CardsStatsStreak         func(n int, minutes int, streak int) string
	CircleTruncated          func(names string, n int) string
	MemoryCardZhLabel        func(parts string) string
	MemoryCardBlock          func(n int, block string) string
	PageWordCorrection       func(at int, input string, word string) string
	PagePractice             string
	PageDetail               string
	PageLoading              string
	PageBackHome             string
	PageGreat                string
	PageAmazing              string
	PageUnstoppable          string
	PagePerfect              string
	PageLegendary            string
	SoundDuang               string
	CardsReturn              string
	CardsEsc                 string
	ModelSaveFailed          func(error string) string
	CircleSeparator          string
	MemoryCardSeparator      string
	ModelErrorDown           string
	ModelErrorTimeout        string
	ModelErrorMissing        string
	ModelErrorCode           func(code string) string
	ModelErrorUnreachable    string
	ModelErrorBadAnswer      string
	ModelErrorUnknown        string
}

func t() *texts {
	if features.Lang() == "en" {
		return &en
	}
	return &zh
}

var zh = texts{
	StoreInstalled: "已下载", StoreNew: "有新版", StoreActions: "更多操作", StoreClose: "关闭",
	CardsAnswerShortcut: "显示/隐藏答案", CardsExitShortcut: "退出",

	keyEffectTexts:  keyEffectZh,
	stepTexts:       stepZh,
	VoiceGuideTitle: "让英语朗读更自然", // l10n:content 功能模块的zh词条
	VoiceGuideCurrent: func(voice string) string {
		return fmt.Sprintf("现在使用 %s。安装 Ava（高级 / Premium），朗读会自然很多。", voice)
	}, // l10n:content 功能模块的zh词条
	VoiceGuideSteps:         "1. 打开系统设置 → 辅助功能 → 阅读与朗读（旧版叫朗读内容）。\n2. 点系统声音旁的 ⓘ，打开管理声音。\n3. 在 English（英语）中找到 Ava (Premium)，点下载。\n4. 下载完成后回到 Heya，会自动切换。", // l10n:content 功能模块的zh词条
	VoiceGuideOpen:          "打开阅读与朗读设置",                                                                                                                // l10n:content 功能模块的zh词条
	VoiceGuideDismiss:       "不再提示",                                                                                                                     // l10n:content 功能模块的zh词条
	CardsMemory:             "显示「这句怎么记」",                                                                                                                // l10n:content 功能模块的zh词条
	MemoryCardUntypedTyping: func(n int) string { return memoryCardUntypedTypingzh.Format("zh-Hans", map[string]any{"n": n}) },                          // l10n:content 功能模块的zh词条
	StoreMore:               "更多课程…",
	StoreTitle:              "课程商店",
	StoreEmpty:              "还没有课程，先挑一门开始练吧。",
	StoreChoose:             "去挑一门课",
	StoreDownload:           "下载",
	StoreUpdate:             "更新",
	StoreRemove:             "删除",
	StoreConfirm:            "删除这门课？进度会保留，重新下载能接着练。",
	StoreCancel:             "取消",
	StoreBusy:               "正在处理…",
	StoreFailed:             "没能完成，请重试。",
	StoreUnavailable:        "暂时读不到最新课程，请重试。",
	StoreNone:               "暂时没有可下载的课程。",
	StoreInfo: func(l, s int, b int64) string {
		return fmt.Sprintf("%d 课 · %d 句 · %.1f MB", l, s, float64(b)/1000000)
	},
	MemoryCardBlockTyping: func(n int, block string) string {
		return memoryCardBlockTypingzh.Format("zh-Hans", map[string]any{"n": n, "block": block})
	}, // l10n:content 功能模块的zh词条
	MemoryCardUntyped: func(n int) string { return memoryCardUntypedzh.Format("zh-Hans", map[string]any{"n": n}) }, // l10n:content 功能模块的zh词条
	MemoryCardProgress: func(n int, typed int) string {
		return memoryCardProgresszh.Format("zh-Hans", map[string]any{"n": n, "typed": typed})
	}, // l10n:content 功能模块的zh词条
	MemoryCardWait:   func(block string) string { return memoryCardWaitzh.Format("zh-Hans", map[string]any{"block": block}) }, // l10n:content 功能模块的zh词条
	MemoryCardTyping: "正在打",                                                                                                   // l10n:content 功能模块的zh词条
	CardsPackProgress: func(title string, percent, studied int) string {
		return fmt.Sprintf("%s · %d%% · 已学%d次", title, percent, studied)
	},
	TypingCustom: "自定义", TypingCustomHelp: "选择单词、短语、整句，至少一样", CardsOwn: "自己做的", CardsLesson: "课",
	CardsSize: "一组几句", CardsAll: "整课", CardsSizeHelp: "填 1 到本课句数", CardsLessonDone: "这课学完一次", CardsWords: "单词", CardsPhrases: "短语", CardsSentences: "整句",
	CardsLessonInfo: func(lesson, percent, studied int) string {
		return fmt.Sprintf("第%d课 · %d%% · 已学%d次", lesson, percent, studied)
	},
	BuildUnavailable:         "连不上你配的 AI，看看设置里的 AI 能不能用",            // l10n:content 功能模块的zh词条
	BuildBadOutput:           "AI 这次没按格式回，点重试再来一次",                  // l10n:content 功能模块的zh词条
	BuildTooLong:             "太长了，先贴一段 4000 字以内的",                  // l10n:content 功能模块的zh词条
	BuildInvalid:             "内容不对，换一段再试",                          // l10n:content 功能模块的zh词条
	BuildDisconnected:        "暂时连不上，点重试再试一次",                       // l10n:content 功能模块的zh词条
	BuildQueued:              "正在排队…",                               // l10n:content 功能模块的zh词条
	BuildSplitting:           "正在拆句…",                               // l10n:content 功能模块的zh词条
	BuildPreparing:           "正在准备…",                               // l10n:content 功能模块的zh词条
	BuildOneInput:            "贴英文和写场景只用一个",                         // l10n:content 功能模块的zh词条
	BuildProgressUnavailable: "课程进度暂时连不上，稍后再试",                      // l10n:content 功能模块的zh词条
	BuildPacksUnavailable:    "课程列表暂时连不上，稍后再试",                      // l10n:content 功能模块的zh词条
	BuildPanelNew:            "新建课程",                                // l10n:content 功能模块的zh词条
	BuildPanelRetry:          "重试",                                  // l10n:content 功能模块的zh词条
	BuildPanelClose:          "关闭",                                  // l10n:content 功能模块的zh词条
	BuildPanelUnsupported:    "这台 Mac 暂不支持新建课程",                     // l10n:content 功能模块的zh词条
	BuildPanelPaste:          "贴一段英文",                               // l10n:content 功能模块的zh词条
	BuildPanelSceneHelp:      "或者写个场景，比如：出差点咖啡",                     // l10n:content 功能模块的zh词条
	BuildPanelScene:          "写个场景",                                // l10n:content 功能模块的zh词条
	BuildPanelSceneExample:   "出差点咖啡",                               // l10n:content 功能模块的zh词条
	BuildPanelCount:          "句数",                                  // l10n:content 功能模块的zh词条
	BuildPanelSubmitting:     "正在提交…",                               // l10n:content 功能模块的zh词条
	BuildPanelGenerate:       "开始生成",                                // l10n:content 功能模块的zh词条
	CardsSettings:            "练习设置",                                // l10n:content 功能模块的zh词条
	CardsEmpty:               "还没有课程，请先添加一课。",                       // l10n:content 功能模块的zh词条
	CardsOutdated:            "Mac 上的 English 比这个 Heya 新，先更新 Heya。", // l10n:content 功能模块的zh词条
	CardsRetry:               "再试一次",                                // l10n:content 功能模块的zh词条
	CardsFree:                "自由练",                                 // l10n:content 功能模块的zh词条
	CardsSource:              "课程",                                  // l10n:content 功能模块的zh词条
	CardsDifficulty:          "难度",                                  // l10n:content 功能模块的zh词条
	CardsRestart:             "重新开始",                                // l10n:content 功能模块的zh词条
	CardsPractice:            "开始练习",                                // l10n:content 功能模块的zh词条
	CardsKeys:                "点一下这一栏再打字。",                          // l10n:content 功能模块的zh词条
	CardsIntro:               "看中文，按课练英语",                           // l10n:content 功能模块的zh词条
	CardsComplete:            "这组完成",                                // l10n:content 功能模块的zh词条
	CardsFirstTry:            "一次打对",                                // l10n:content 功能模块的zh词条
	CardsTime:                "用时",                                  // l10n:content 功能模块的zh词条
	CardsStreak:              "连续",                                  // l10n:content 功能模块的zh词条
	CardsAgain:               "再来一组",                                // l10n:content 功能模块的zh词条
	CardsHome:                "回到开始",                                // l10n:content 功能模块的zh词条
	CardsOK:                  "好",                                   // l10n:content 功能模块的zh词条
	CardsRead:                "朗读",                                  // l10n:content 功能模块的zh词条
	CardsAutoRead:            "每题自动朗读",                              // l10n:content 功能模块的zh词条
	CardsRate:                "语速",                                  // l10n:content 功能模块的zh词条
	CardsReadTimes:           "每次读几遍",                               // l10n:content 功能模块的zh词条
	CardsHints:               "提示",                                  // l10n:content 功能模块的zh词条
	CardsIPA:                 "显示音标",                                // l10n:content 功能模块的zh词条
	CardsFeel:                "手感",                                  // l10n:content 功能模块的zh词条
	CardsKeySound:            "按键音",                                 // l10n:content 功能模块的zh词条
	CardsReward:              "答对音效",                                // l10n:content 功能模块的zh词条
	CardsWrongSound:          "打错音效",                                // l10n:content 功能模块的zh词条
	CardsCombo:               "连击",                                  // l10n:content 功能模块的zh词条
	CardsParticles:           "彩纸",                                  // l10n:content 功能模块的zh词条
	CardsShake:               "打错轻晃",                                // l10n:content 功能模块的zh词条
	CardsTypingCat:           "打字小猫",                                // l10n:content 功能模块的zh词条
	CardsShortcuts:           "快捷键",                                 // l10n:content 功能模块的zh词条
	CardsToggleAnswer:        "显示或隐藏答案",                             // l10n:content 功能模块的zh词条
	CardsNext:                "下一题",                                 // l10n:content 功能模块的zh词条
	CardsPrevious:            "上一题",                                 // l10n:content 功能模块的zh词条
	CardsExit:                "退出这组",                                // l10n:content 功能模块的zh词条
	CircleNobody:             "现在没人在线",                              // l10n:content 功能模块的zh词条
	CircleNameInvalid:        "名字请填 1 到 20 个字，不要换行",                 // l10n:content 功能模块的zh词条
	CircleSaveFailed:         "没保存成功，请再试一次",                         // l10n:content 功能模块的zh词条
	CircleUnavailable:        "同伴暂时连不上",                             // l10n:content 功能模块的zh词条
	CircleTitle:              "一起练",                                 // l10n:content 功能模块的zh词条
	CircleHidden:             "你现在对别人隐身",                            // l10n:content 功能模块的zh词条
	CircleEmpty:              "还没有其他人",                              // l10n:content 功能模块的zh词条
	CircleOffline:            "离线",                                  // l10n:content 功能模块的zh词条
	CircleSeenNow:            "刚刚在线",                                // l10n:content 功能模块的zh词条
	CircleOnline:             "在线",                                  // l10n:content 功能模块的zh词条
	CircleActive:             "正在练",                                 // l10n:content 功能模块的zh词条
	CircleName:               "我的名字",                                // l10n:content 功能模块的zh词条
	CircleFirstName:          "起个名字，让一起练的人认出你",                      // l10n:content 功能模块的zh词条
	CircleNameTitle:          "起个名字，朋友才看得到你",                        // l10n:content 功能模块的zh词条
	CircleNameWhy:            "同伴只看到你练了几句、连续几天。",                    // l10n:content 功能模块的zh词条
	CircleClaim:              "就叫这个",                                // l10n:content 功能模块的zh词条
	CircleConfirm:            "确定",                                  // l10n:content 功能模块的zh词条
	CircleSaving:             "正在保存…",                               // l10n:content 功能模块的zh词条
	CirclePrivacy:            "邀请码用户能看到你的练习数字和在线状态，课程内容不会给别人看",      // l10n:content 功能模块的zh词条
	CircleHide:               "不让别人看到我",                             // l10n:content 功能模块的zh词条
	CircleNotify:             "别人开始练时提醒我",                           // l10n:content 功能模块的zh词条
	CircleOnlineToast:        "有人上线时在顶上提示",                          // l10n:content 功能模块的zh词条
	MemoryCardTitle:          "这句怎么记",                               // l10n:content 功能模块的zh词条
	MemoryCardChinese:        "中",                                   // l10n:content 功能模块的zh词条
	MemoryCardEnglish:        "英",                                   // l10n:content 功能模块的zh词条
	MemoryCardNotes:          "记法",                                  // l10n:content 功能模块的zh词条
	PageVoiceUnavailable:     "Mac 上的朗读暂时拿不到",                       // l10n:content 功能模块的zh词条
	PageExit:                 "退出这组 (Esc)",                          // l10n:content 功能模块的zh词条
	PageReading:              "在读",                                  // l10n:content 功能模块的zh词条
	PageHideAnswer:           "隐藏答案",                                // l10n:content 功能模块的zh词条
	PageShowAnswer:           "显示答案",                                // l10n:content 功能模块的zh词条
	PageNextSentence:         "空格 / 回车 下一句",                         // l10n:content 功能模块的zh词条
	TypingWord:               "初级",                                  // l10n:content 功能模块的zh词条
	TypingMixed:              "中级",                                  // l10n:content 功能模块的zh词条
	TypingSentence:           "高级",                                  // l10n:content 功能模块的zh词条
	TypingWordHelp:           "先打词，再打短语，最后整句",                       // l10n:content 功能模块的zh词条
	TypingMixedHelp:          "短语和整句混着练",                            // l10n:content 功能模块的zh词条
	TypingSentenceHelp:       "只打整句",                                // l10n:content 功能模块的zh词条
	SoundOff:                 "关",                                   // l10n:content 功能模块的zh词条
	SoundClick:               "咔嗒",                                  // l10n:content 功能模块的zh词条
	SoundTypewriter:          "打字机",                                 // l10n:content 功能模块的zh词条
	SoundBubble:              "气泡",                                  // l10n:content 功能模块的zh词条
	SoundTick:                "轻点",                                  // l10n:content 功能模块的zh词条
	SoundBuzzer:              "蜂鸣",                                  // l10n:content 功能模块的zh词条
	SoundBlueABS:             "Cherry 青轴 (ABS)",                     // l10n:content 功能模块的zh词条
	SoundBluePBT:             "Cherry 青轴 (PBT)",                     // l10n:content 功能模块的zh词条
	SoundBlackABS:            "Cherry 黑轴 (ABS)",                     // l10n:content 功能模块的zh词条
	SoundBlackPBT:            "Cherry 黑轴 (PBT)",                     // l10n:content 功能模块的zh词条
	SoundBrownABS:            "Cherry 茶轴 (ABS)",                     // l10n:content 功能模块的zh词条
	SoundBrownPBT:            "Cherry 茶轴 (PBT)",                     // l10n:content 功能模块的zh词条
	SoundRedABS:              "Cherry 红轴 (ABS)",                     // l10n:content 功能模块的zh词条
	SoundRedPBT:              "Cherry 红轴 (PBT)",                     // l10n:content 功能模块的zh词条
	SoundBlueFull:            "Cherry 青轴 (完整版)",                     // l10n:content 功能模块的zh词条
	SoundBlackFull:           "Cherry 黑轴 (完整版)",                     // l10n:content 功能模块的zh词条
	SoundBrownFull:           "Cherry 茶轴 (完整版)",                     // l10n:content 功能模块的zh词条
	SoundCreamFull:           "奶油轴 (完整版)",                           // l10n:content 功能模块的zh词条
	SoundCream:               "NK 奶油轴",                              // l10n:content 功能模块的zh词条
	SoundPandas:              "圣熊猫轴",                                // l10n:content 功能模块的zh词条
	SoundTopre:               "Topre 静电容紫轴 (PBT)",                   // l10n:content 功能模块的zh词条
	SoundCrystal:             "EG 水晶紫轴",                             // l10n:content 功能模块的zh词条
	SoundOreo:                "EG 奥利奥轴",                             // l10n:content 功能模块的zh词条
	SoundTurquoise:           "蒂芙尼轴 (绿松石)",                          // l10n:content 功能模块的zh词条
	BuildFilling: func(done int, total int) string {
		return buildFillingzh.Format("zh-Hans", map[string]any{"done": done, "total": total})
	}, // l10n:content 功能模块的zh词条
	CardsRound: func(n int) string { return cardsRoundzh.Format("zh-Hans", map[string]any{"n": n}) }, // l10n:content 功能模块的zh词条
	CardsPack: func(name string, n int) string {
		return cardsPackzh.Format("zh-Hans", map[string]any{"name": name, "n": n})
	}, // l10n:content 功能模块的zh词条
	CardsResume: func() string { return "接着练" },                                                      // l10n:content 功能模块的zh词条
	CardsDays:   func(n int) string { return cardsDayszh.Format("zh-Hans", map[string]any{"n": n}) }, // l10n:content 功能模块的zh词条
	CardsSummary: func(sentences int, screens int, first int) string {
		return cardsSummaryzh.Format("zh-Hans", map[string]any{"sentences": sentences, "screens": screens, "first": first})
	}, // l10n:content 功能模块的zh词条
	CardsSeconds: func(n int) string { return cardsSecondszh.Format("zh-Hans", map[string]any{"n": n}) }, // l10n:content 功能模块的zh词条
	CircleStats: func(today int, streak int) string {
		return circleStatszh.Format("zh-Hans", map[string]any{"today": today, "streak": streak})
	}, // l10n:content 功能模块的zh词条
	CircleSummary: func(n int, names string) string {
		return circleSummaryzh.Format("zh-Hans", map[string]any{"n": n, "names": names})
	}, // l10n:content 功能模块的zh词条
	CircleSeenMinutes: func(n int) string { return circleSeenMinuteszh.Format("zh-Hans", map[string]any{"n": n}) },   // l10n:content 功能模块的zh词条
	CircleSeenHours:   func(n int) string { return circleSeenHourszh.Format("zh-Hans", map[string]any{"n": n}) },     // l10n:content 功能模块的zh词条
	CircleSeenDays:    func(n int) string { return circleSeenDayszh.Format("zh-Hans", map[string]any{"n": n}) },      // l10n:content 功能模块的zh词条
	CircleAway:        func(ago string) string { return circleAwayzh.Format("zh-Hans", map[string]any{"ago": ago}) }, // l10n:content 功能模块的zh词条
	MemoryCardAll:     func(n int) string { return memoryCardAllzh.Format("zh-Hans", map[string]any{"n": n}) },       // l10n:content 功能模块的zh词条
	MemoryCardZhPart: func(text string, n int) string {
		return memoryCardZhPartzh.Format("zh-Hans", map[string]any{"text": text, "n": n})
	}, // l10n:content 功能模块的zh词条
	PageSentenceLabel: func(at int, n int) string {
		return pageSentenceLabelzh.Format("zh-Hans", map[string]any{"at": at, "n": n})
	}, // l10n:content 功能模块的zh词条
	PageSentence: func(at int, n int) string { return pageSentencezh.Format("zh-Hans", map[string]any{"at": at, "n": n}) }, // l10n:content 功能模块的zh词条
	PageCombo: func(n int, label string) string {
		return pageCombozh.Format("zh-Hans", map[string]any{"n": n, "label": label})
	}, // l10n:content 功能模块的zh词条
	PageAnswer: func(n int) string { return pageAnswerzh.Format("zh-Hans", map[string]any{"n": n}) }, // l10n:content 功能模块的zh词条
	PageWordLetters: func(at int, n int) string {
		return pageWordLetterszh.Format("zh-Hans", map[string]any{"at": at, "n": n})
	}, // l10n:content 功能模块的zh词条
	PageWordWrong: func(at int, word string) string {
		return pageWordWrongzh.Format("zh-Hans", map[string]any{"at": at, "word": word})
	}, // l10n:content 功能模块的zh词条
	PageWordRight: func(at int, word string) string {
		return pageWordRightzh.Format("zh-Hans", map[string]any{"at": at, "word": word})
	}, // l10n:content 功能模块的zh词条
	BuildDone: func(title string) string { return buildDonezh.Format("zh-Hans", map[string]any{"title": title}) }, // l10n:content 功能模块的zh词条
	CardsStats: func(n int, minutes int) string {
		return cardsStatszh.Format("zh-Hans", map[string]any{"n": n, "minutes": minutes})
	}, // l10n:content 功能模块的zh词条
	CardsStatsStreak: func(n int, minutes int, streak int) string {
		return cardsStatsStreakzh.Format("zh-Hans", map[string]any{"n": n, "minutes": minutes, "streak": streak})
	}, // l10n:content 功能模块的zh词条
	CircleTruncated: func(names string, n int) string {
		return circleTruncatedzh.Format("zh-Hans", map[string]any{"names": names, "n": n})
	}, // l10n:content 功能模块的zh词条
	MemoryCardZhLabel: func(parts string) string {
		return memoryCardZhLabelzh.Format("zh-Hans", map[string]any{"parts": parts})
	}, // l10n:content 功能模块的zh词条
	MemoryCardBlock: func(n int, block string) string {
		return memoryCardBlockzh.Format("zh-Hans", map[string]any{"n": n, "block": block})
	}, // l10n:content 功能模块的zh词条
	PageWordCorrection: func(at int, input string, word string) string {
		return pageWordCorrectionzh.Format("zh-Hans", map[string]any{"at": at, "input": input, "word": word})
	}, // l10n:content 功能模块的zh词条
	PagePractice:          "English 练习",                                                                                             // l10n:content 功能模块的zh词条
	PageDetail:            "边玩边练英语",                                                                                                 // l10n:content 功能模块的zh词条
	PageLoading:           "读取中…",                                                                                                   // l10n:content 功能模块的zh词条
	PageBackHome:          "回到首页",                                                                                                   // l10n:content 功能模块的zh词条
	PageGreat:             "GREAT",                                                                                                  // l10n:content 功能模块的zh词条 combo 照 example.invalid 用英文
	PageAmazing:           "AMAZING",                                                                                                // l10n:content 功能模块的zh词条 combo 照 example.invalid 用英文
	PageUnstoppable:       "UNSTOPPABLE",                                                                                            // l10n:content 功能模块的zh词条 combo 照 example.invalid 用英文
	PagePerfect:           "PERFECT",                                                                                                // l10n:content 功能模块的zh词条 combo 照 example.invalid 用英文
	PageLegendary:         "LEGENDARY",                                                                                              // l10n:content 功能模块的zh词条 combo 照 example.invalid 用英文
	SoundDuang:            "Duang",                                                                                                  // l10n:content 功能模块的zh词条
	CardsReturn:           "回车",                                                                                                     // l10n:content 功能模块的zh词条
	CardsEsc:              "Esc",                                                                                                    // l10n:content 功能模块的zh词条
	ModelSaveFailed:       func(error string) string { return modelSaveFailedzh.Format("zh-Hans", map[string]any{"error": error}) }, // l10n:content 功能模块的zh词条
	CircleSeparator:       "、",                                                                                                      // l10n:content 功能模块的zh词条
	MemoryCardSeparator:   "，",                                                                                                      // l10n:content 功能模块的zh词条
	ModelErrorDown:        "Mac 上的服务没在运行。",                                                                                          // l10n:content 功能模块的zh词条
	ModelErrorTimeout:     "Mac 上的服务响应超时。",                                                                                          // l10n:content 功能模块的zh词条
	ModelErrorMissing:     "Heya 还没配置这个功能。",                                                                                         // l10n:content 功能模块的zh词条
	ModelErrorCode:        func(code string) string { return modelErrorCodezh.Format("zh-Hans", map[string]any{"code": code}) },     // l10n:content 功能模块的zh词条
	ModelErrorUnreachable: "连不上 Mac。",                                                                                               // l10n:content 功能模块的zh词条
	ModelErrorBadAnswer:   "Mac 的回复格式 Heya 还不认识。",                                                                                   // l10n:content 功能模块的zh词条
	ModelErrorUnknown:     "出了点问题。",                                                                                                 // l10n:content 功能模块的zh词条
}
var buildFillingzh = i18n.MustParseMessage("正在补材料 {done}/{total}")                                                                                 // l10n:content ICU 词条
var cardsRoundzh = i18n.MustParseMessage("一组 {n, plural, other {# 句}}，按本课顺序练。")                                                                    // l10n:content ICU 词条
var cardsPackzh = i18n.MustParseMessage("{name} · {n, plural, other {# 句}}")                                                                       // l10n:content ICU 词条
var cardsDayszh = i18n.MustParseMessage("{n, plural, other {# 天}}")                                                                                // l10n:content ICU 词条
var cardsSummaryzh = i18n.MustParseMessage("{sentences, plural, other {# 句}} · {screens, plural, other {# 步}}里 {first, plural, other {# 步}}一次打对")  // l10n:content ICU 词条
var cardsSecondszh = i18n.MustParseMessage("{n, plural, other {# 秒}}")                                                                             // l10n:content ICU 词条
var memoryCardAllzh = i18n.MustParseMessage("{n, plural, other {# 块}} · 都打过了")                                                                     // l10n:content ICU 词条
var memoryCardZhPartzh = i18n.MustParseMessage("「{text}」第 {n} 块")                                                                                  // l10n:content ICU 词条
var pageSentenceLabelzh = i18n.MustParseMessage("第 {at} 句，共 {n, plural, other {# 句}}")                                                             // l10n:content ICU 词条
var pageSentencezh = i18n.MustParseMessage("第 {at}/{n} 句")                                                                                         // l10n:content ICU 词条
var pageCombozh = i18n.MustParseMessage("连对 {n, plural, other {# 次}}，{label}")                                                                     // l10n:content ICU 词条
var pageAnswerzh = i18n.MustParseMessage("你的答案，{n, plural, other {# 个词}}")                                                                         // l10n:content ICU 词条
var pageWordLetterszh = i18n.MustParseMessage("第 {at} 个词，{n, plural, other {# 个字母}}")                                                              // l10n:content ICU 词条
var pageWordWrongzh = i18n.MustParseMessage("第 {at} 个词，{word}，不对")                                                                                 // l10n:content ICU 词条
var pageWordRightzh = i18n.MustParseMessage("第 {at} 个词，{word}")                                                                                    // l10n:content ICU 词条
var buildDonezh = i18n.MustParseMessage("做好了：{title}")                                                                                             // l10n:content ICU 词条
var cardsStatszh = i18n.MustParseMessage("今天 {n, plural, other {# 句}} · {minutes, plural, other {# 分钟}}")                                          // l10n:content ICU 词条
var cardsStatsStreakzh = i18n.MustParseMessage("今天 {n, plural, other {# 句}} · {minutes, plural, other {# 分钟}} · 连续 {streak, plural, other {# 天}}") // l10n:content ICU 词条
var memoryCardZhLabelzh = i18n.MustParseMessage("中文：{parts}")                                                                                      // l10n:content ICU 词条
var memoryCardBlockzh = i18n.MustParseMessage("第 {n} 块，{block}")                                                                                   // l10n:content ICU 词条
var pageWordCorrectionzh = i18n.MustParseMessage("第 {at} 个词，{input}，不对，答案是 {word}")                                                                // l10n:content ICU 词条
var modelSaveFailedzh = i18n.MustParseMessage("没保存到 Mac：{error}")                                                                                  // l10n:content ICU 词条
var modelErrorCodezh = i18n.MustParseMessage("Mac 返回了 {code}。")                                                                                    // l10n:content ICU 词条
var en = texts{
	StoreInstalled: "Downloaded", StoreNew: "New version", StoreActions: "More actions", StoreClose: "Close",
	CardsAnswerShortcut: "Show/Hide Answer", CardsExitShortcut: "Exit",

	keyEffectTexts:  keyEffectEn,
	stepTexts:       stepEn,
	VoiceGuideTitle: "Make English sound more natural", // l10n:content 功能模块的en词条
	VoiceGuideCurrent: func(voice string) string {
		return fmt.Sprintf("Currently using %s. Install Ava (Premium) for much more natural speech.", voice)
	}, // l10n:content 功能模块的en词条
	VoiceGuideSteps:         "1. Open System Settings → Accessibility → Read & Speak (Spoken Content on older macOS).\n2. Click ⓘ beside System voice to manage voices.\n3. Under English, find Ava (Premium) and download it.\n4. Return to Heya after the download. It switches automatically.", // l10n:content 功能模块的en词条
	VoiceGuideOpen:          "Open speech settings",                                                                                                                                                                                                                                               // l10n:content 功能模块的en词条
	VoiceGuideDismiss:       "Don’t show again",                                                                                                                                                                                                                                                   // l10n:content 功能模块的en词条
	CardsMemory:             "Show “Remember this sentence”",                                                                                                                                                                                                                                      // l10n:content 功能模块的en词条
	MemoryCardUntypedTyping: func(n int) string { return memoryCardUntypedTypingen.Format("en", map[string]any{"n": n}) },                                                                                                                                                                         // l10n:content 功能模块的en词条
	StoreMore:               "More courses…",
	StoreTitle:              "Course store",
	StoreEmpty:              "Choose a course to start practicing.",
	StoreChoose:             "Choose a course",
	StoreDownload:           "Download",
	StoreUpdate:             "Update",
	StoreRemove:             "Delete",
	StoreConfirm:            "Delete this course? Your progress is kept, so you can resume after downloading it again.",
	StoreCancel:             "Cancel",
	StoreBusy:               "Working…",
	StoreFailed:             "Couldn’t finish. Please try again.",
	StoreUnavailable:        "Couldn’t load the latest courses. Please try again.",
	StoreNone:               "No courses available yet.",
	StoreInfo: func(l, s int, b int64) string {
		return fmt.Sprintf("%d lessons · %d sentences · %.1f MB", l, s, float64(b)/1000000)
	},
	MemoryCardBlockTyping: func(n int, block string) string {
		return memoryCardBlockTypingen.Format("en", map[string]any{"n": n, "block": block})
	}, // l10n:content 功能模块的en词条
	MemoryCardUntyped: func(n int) string { return memoryCardUntypeden.Format("en", map[string]any{"n": n}) }, // l10n:content 功能模块的en词条
	MemoryCardProgress: func(n int, typed int) string {
		return memoryCardProgressen.Format("en", map[string]any{"n": n, "typed": typed})
	}, // l10n:content 功能模块的en词条
	MemoryCardWait:   func(block string) string { return memoryCardWaiten.Format("en", map[string]any{"block": block}) }, // l10n:content 功能模块的en词条
	MemoryCardTyping: "Typing",                                                                                           // l10n:content 功能模块的en词条
	CardsPackProgress: func(title string, percent, studied int) string {
		return fmt.Sprintf("%s · %d%% · Studied %d times", title, percent, studied)
	},
	TypingCustom: "Custom", TypingCustomHelp: "Choose at least one: words, phrases, sentences", CardsOwn: "Made by you", CardsLesson: "Lesson",
	CardsSize: "Sentences per round", CardsAll: "Whole lesson", CardsSizeHelp: "Enter 1 to the lesson's sentence count", CardsLessonDone: "Lesson completed once", CardsWords: "Words", CardsPhrases: "Phrases", CardsSentences: "Sentences",
	CardsLessonInfo: func(lesson, percent, studied int) string {
		return fmt.Sprintf("Lesson %d · %d%% · Studied %d times", lesson, percent, studied)
	},
	BuildUnavailable:         "Can’t reach your AI. Check your AI settings.",                                                    // l10n:content 功能模块的en词条
	BuildBadOutput:           "The AI’s response wasn’t in the right format. Click Retry to try again.",                         // l10n:content 功能模块的en词条
	BuildTooLong:             "That’s too long. Paste up to 4,000 characters.",                                                  // l10n:content 功能模块的en词条
	BuildInvalid:             "This content isn’t valid. Try something else.",                                                   // l10n:content 功能模块的en词条
	BuildDisconnected:        "Can’t connect right now. Click Retry to try again.",                                              // l10n:content 功能模块的en词条
	BuildQueued:              "Queued…",                                                                                         // l10n:content 功能模块的en词条
	BuildSplitting:           "Splitting sentences…",                                                                            // l10n:content 功能模块的en词条
	BuildPreparing:           "Preparing…",                                                                                      // l10n:content 功能模块的en词条
	BuildOneInput:            "Paste English or describe a scene, using just one field.",                                        // l10n:content 功能模块的en词条
	BuildProgressUnavailable: "Can’t load course progress right now. Try again later.",                                          // l10n:content 功能模块的en词条
	BuildPacksUnavailable:    "Can’t load courses right now. Try again later.",                                                  // l10n:content 功能模块的en词条
	BuildPanelNew:            "New course",                                                                                      // l10n:content 功能模块的en词条
	BuildPanelRetry:          "Retry",                                                                                           // l10n:content 功能模块的en词条
	BuildPanelClose:          "Close",                                                                                           // l10n:content 功能模块的en词条
	BuildPanelUnsupported:    "This Mac doesn’t support creating courses yet.",                                                  // l10n:content 功能模块的en词条
	BuildPanelPaste:          "Paste some English",                                                                              // l10n:content 功能模块的en词条
	BuildPanelSceneHelp:      "Or describe a scene, such as ordering coffee on a business trip",                                 // l10n:content 功能模块的en词条
	BuildPanelScene:          "Describe a scene",                                                                                // l10n:content 功能模块的en词条
	BuildPanelSceneExample:   "Ordering coffee on a business trip",                                                              // l10n:content 功能模块的en词条
	BuildPanelCount:          "Number of sentences",                                                                             // l10n:content 功能模块的en词条
	BuildPanelSubmitting:     "Submitting…",                                                                                     // l10n:content 功能模块的en词条
	BuildPanelGenerate:       "Generate",                                                                                        // l10n:content 功能模块的en词条
	CardsSettings:            "Practice settings",                                                                               // l10n:content 功能模块的en词条
	CardsEmpty:               "No lessons yet. Add a lesson to begin.",                                                          // l10n:content 功能模块的en词条
	CardsOutdated:            "English on the Mac is newer than this Heya. Update Heya first.",                                  // l10n:content 功能模块的en词条
	CardsRetry:               "Try again",                                                                                       // l10n:content 功能模块的en词条
	CardsFree:                "Free practice",                                                                                   // l10n:content 功能模块的en词条
	CardsSource:              "Course",                                                                                          // l10n:content 功能模块的en词条
	CardsDifficulty:          "Level",                                                                                           // l10n:content 功能模块的en词条
	CardsRestart:             "Start over",                                                                                      // l10n:content 功能模块的en词条
	CardsPractice:            "Start practice",                                                                                  // l10n:content 功能模块的en词条
	CardsKeys:                "Click this column to type.",                                                                      // l10n:content 功能模块的en词条
	CardsIntro:               "Practice your lesson from Chinese prompts",                                                       // l10n:content 功能模块的en词条
	CardsComplete:            "Round complete",                                                                                  // l10n:content 功能模块的en词条
	CardsFirstTry:            "First try",                                                                                       // l10n:content 功能模块的en词条
	CardsTime:                "Time",                                                                                            // l10n:content 功能模块的en词条
	CardsStreak:              "Streak",                                                                                          // l10n:content 功能模块的en词条
	CardsAgain:               "Another round",                                                                                   // l10n:content 功能模块的en词条
	CardsHome:                "Back to start",                                                                                   // l10n:content 功能模块的en词条
	CardsOK:                  "OK",                                                                                              // l10n:content 功能模块的en词条
	CardsRead:                "Read aloud",                                                                                      // l10n:content 功能模块的en词条
	CardsAutoRead:            "Read each question automatically",                                                                // l10n:content 功能模块的en词条
	CardsRate:                "Speech rate",                                                                                     // l10n:content 功能模块的en词条
	CardsReadTimes:           "Repetitions",                                                                                     // l10n:content 功能模块的en词条
	CardsHints:               "Hints",                                                                                           // l10n:content 功能模块的en词条
	CardsIPA:                 "Show pronunciation",                                                                              // l10n:content 功能模块的en词条
	CardsFeel:                "Typing feel",                                                                                     // l10n:content 功能模块的en词条
	CardsKeySound:            "Key sound",                                                                                       // l10n:content 功能模块的en词条
	CardsReward:              "Correct answer sound",                                                                            // l10n:content 功能模块的en词条
	CardsWrongSound:          "Wrong answer sound",                                                                              // l10n:content 功能模块的en词条
	CardsCombo:               "Streak effects",                                                                                  // l10n:content 功能模块的en词条
	CardsParticles:           "Confetti",                                                                                        // l10n:content 功能模块的en词条
	CardsShake:               "Shake on mistakes",                                                                               // l10n:content 功能模块的en词条
	CardsTypingCat:           "Typing cat",                                                                                      // l10n:content 功能模块的en词条
	CardsShortcuts:           "Keyboard shortcuts",                                                                              // l10n:content 功能模块的en词条
	CardsToggleAnswer:        "Show or hide answer",                                                                             // l10n:content 功能模块的en词条
	CardsNext:                "Next question",                                                                                   // l10n:content 功能模块的en词条
	CardsPrevious:            "Previous question",                                                                               // l10n:content 功能模块的en词条
	CardsExit:                "Exit round",                                                                                      // l10n:content 功能模块的en词条
	CircleNobody:             "No one is online right now",                                                                      // l10n:content 功能模块的en词条
	CircleNameInvalid:        "Use 1–20 characters for your name, with no line breaks.",                                         // l10n:content 功能模块的en词条
	CircleSaveFailed:         "Couldn’t save. Try again.",                                                                       // l10n:content 功能模块的en词条
	CircleUnavailable:        "Can’t reach your practice companions right now",                                                  // l10n:content 功能模块的en词条
	CircleTitle:              "Practice together",                                                                               // l10n:content 功能模块的en词条
	CircleHidden:             "You’re hidden from others",                                                                       // l10n:content 功能模块的en词条
	CircleEmpty:              "No one else yet",                                                                                 // l10n:content 功能模块的en词条
	CircleOffline:            "Offline",                                                                                         // l10n:content 功能模块的en词条
	CircleSeenNow:            "Seen just now",                                                                                   // l10n:content 功能模块的en词条
	CircleOnline:             "Online",                                                                                          // l10n:content 功能模块的en词条
	CircleActive:             "Practicing",                                                                                      // l10n:content 功能模块的en词条
	CircleName:               "My name",                                                                                         // l10n:content 功能模块的en词条
	CircleFirstName:          "Choose a name so your practice companions can recognize you",                                     // l10n:content 功能模块的en词条
	CircleNameTitle:          "Choose a name so friends can see you",                                                            // l10n:content 功能模块的en词条
	CircleNameWhy:            "Companions see only your practice count and streak.",                                             // l10n:content 功能模块的en词条
	CircleClaim:              "Use this name",                                                                                   // l10n:content 功能模块的en词条
	CircleConfirm:            "Confirm",                                                                                         // l10n:content 功能模块的en词条
	CircleSaving:             "Saving…",                                                                                         // l10n:content 功能模块的en词条
	CirclePrivacy:            "Invited users can see your practice stats and online status. Your course content stays private.", // l10n:content 功能模块的en词条
	CircleHide:               "Hide me from others",                                                                             // l10n:content 功能模块的en词条
	CircleNotify:             "Notify me when someone starts practicing",                                                        // l10n:content 功能模块的en词条
	CircleOnlineToast:        "Show when someone comes online",                                                                  // l10n:content 功能模块的en词条
	MemoryCardTitle:          "Remember this sentence",                                                                          // l10n:content 功能模块的en词条
	MemoryCardChinese:        "ZH",                                                                                              // l10n:content 功能模块的en词条
	MemoryCardEnglish:        "EN",                                                                                              // l10n:content 功能模块的en词条
	MemoryCardNotes:          "Memory tips",                                                                                     // l10n:content 功能模块的en词条
	PageVoiceUnavailable:     "Speech on the Mac is unavailable right now",                                                      // l10n:content 功能模块的en词条
	PageExit:                 "Exit round (Esc)",                                                                                // l10n:content 功能模块的en词条
	PageReading:              "Reading",                                                                                         // l10n:content 功能模块的en词条
	PageHideAnswer:           "Hide answer",                                                                                     // l10n:content 功能模块的en词条
	PageShowAnswer:           "Show answer",                                                                                     // l10n:content 功能模块的en词条
	PageNextSentence:         "Space / Return: next sentence",                                                                   // l10n:content 功能模块的en词条
	TypingWord:               "Beginner",                                                                                        // l10n:content 功能模块的en词条
	TypingMixed:              "Intermediate",                                                                                    // l10n:content 功能模块的en词条
	TypingSentence:           "Advanced",                                                                                        // l10n:content 功能模块的en词条
	TypingWordHelp:           "Type words, then phrases, then the whole sentence",                                               // l10n:content 功能模块的en词条
	TypingMixedHelp:          "Practice phrases and whole sentences",                                                            // l10n:content 功能模块的en词条
	TypingSentenceHelp:       "Type whole sentences only",                                                                       // l10n:content 功能模块的en词条
	SoundOff:                 "Off",                                                                                             // l10n:content 功能模块的en词条
	SoundClick:               "Click",                                                                                           // l10n:content 功能模块的en词条
	SoundTypewriter:          "Typewriter",                                                                                      // l10n:content 功能模块的en词条
	SoundBubble:              "Bubble",                                                                                          // l10n:content 功能模块的en词条
	SoundTick:                "Tick",                                                                                            // l10n:content 功能模块的en词条
	SoundBuzzer:              "Buzzer",                                                                                          // l10n:content 功能模块的en词条
	SoundBlueABS:             "Cherry Blue (ABS)",                                                                               // l10n:content 功能模块的en词条
	SoundBluePBT:             "Cherry Blue (PBT)",                                                                               // l10n:content 功能模块的en词条
	SoundBlackABS:            "Cherry Black (ABS)",                                                                              // l10n:content 功能模块的en词条
	SoundBlackPBT:            "Cherry Black (PBT)",                                                                              // l10n:content 功能模块的en词条
	SoundBrownABS:            "Cherry Brown (ABS)",                                                                              // l10n:content 功能模块的en词条
	SoundBrownPBT:            "Cherry Brown (PBT)",                                                                              // l10n:content 功能模块的en词条
	SoundRedABS:              "Cherry Red (ABS)",                                                                                // l10n:content 功能模块的en词条
	SoundRedPBT:              "Cherry Red (PBT)",                                                                                // l10n:content 功能模块的en词条
	SoundBlueFull:            "Cherry Blue (Full)",                                                                              // l10n:content 功能模块的en词条
	SoundBlackFull:           "Cherry Black (Full)",                                                                             // l10n:content 功能模块的en词条
	SoundBrownFull:           "Cherry Brown (Full)",                                                                             // l10n:content 功能模块的en词条
	SoundCreamFull:           "Cream (Full)",                                                                                    // l10n:content 功能模块的en词条
	SoundCream:               "NK Cream",                                                                                        // l10n:content 功能模块的en词条
	SoundPandas:              "Holy Pandas",                                                                                     // l10n:content 功能模块的en词条
	SoundTopre:               "Topre Purple Hybrid (PBT)",                                                                       // l10n:content 功能模块的en词条
	SoundCrystal:             "EG Crystal Purple",                                                                               // l10n:content 功能模块的en词条
	SoundOreo:                "EG Oreo",                                                                                         // l10n:content 功能模块的en词条
	SoundTurquoise:           "Turquoise",                                                                                       // l10n:content 功能模块的en词条
	BuildFilling: func(done int, total int) string {
		return buildFillingen.Format("en", map[string]any{"done": done, "total": total})
	}, // l10n:content 功能模块的en词条
	CardsRound:  func(n int) string { return cardsRounden.Format("en", map[string]any{"n": n}) },                           // l10n:content 功能模块的en词条
	CardsPack:   func(name string, n int) string { return cardsPacken.Format("en", map[string]any{"name": name, "n": n}) }, // l10n:content 功能模块的en词条
	CardsResume: func() string { return "Continue" },                                                                       // l10n:content 功能模块的en词条
	CardsDays:   func(n int) string { return cardsDaysen.Format("en", map[string]any{"n": n}) },                            // l10n:content 功能模块的en词条
	CardsSummary: func(sentences int, screens int, first int) string {
		return cardsSummaryen.Format("en", map[string]any{"sentences": sentences, "screens": screens, "first": first})
	}, // l10n:content 功能模块的en词条
	CardsSeconds: func(n int) string { return cardsSecondsen.Format("en", map[string]any{"n": n}) }, // l10n:content 功能模块的en词条
	CircleStats: func(today int, streak int) string {
		return circleStatsen.Format("en", map[string]any{"today": today, "streak": streak})
	}, // l10n:content 功能模块的en词条
	CircleSummary: func(n int, names string) string {
		return circleSummaryen.Format("en", map[string]any{"n": n, "names": names})
	}, // l10n:content 功能模块的en词条
	CircleSeenMinutes: func(n int) string { return circleSeenMinutesen.Format("en", map[string]any{"n": n}) },   // l10n:content 功能模块的en词条
	CircleSeenHours:   func(n int) string { return circleSeenHoursen.Format("en", map[string]any{"n": n}) },     // l10n:content 功能模块的en词条
	CircleSeenDays:    func(n int) string { return circleSeenDaysen.Format("en", map[string]any{"n": n}) },      // l10n:content 功能模块的en词条
	CircleAway:        func(ago string) string { return circleAwayen.Format("en", map[string]any{"ago": ago}) }, // l10n:content 功能模块的en词条
	MemoryCardAll:     func(n int) string { return memoryCardAllen.Format("en", map[string]any{"n": n}) },       // l10n:content 功能模块的en词条
	MemoryCardZhPart: func(text string, n int) string {
		return memoryCardZhParten.Format("en", map[string]any{"text": text, "n": n})
	}, // l10n:content 功能模块的en词条
	PageSentenceLabel: func(at int, n int) string { return pageSentenceLabelen.Format("en", map[string]any{"at": at, "n": n}) }, // l10n:content 功能模块的en词条
	PageSentence:      func(at int, n int) string { return pageSentenceen.Format("en", map[string]any{"at": at, "n": n}) },      // l10n:content 功能模块的en词条
	PageCombo: func(n int, label string) string {
		return pageComboen.Format("en", map[string]any{"n": n, "label": label})
	}, // l10n:content 功能模块的en词条
	PageAnswer:      func(n int) string { return pageAnsweren.Format("en", map[string]any{"n": n}) },                        // l10n:content 功能模块的en词条
	PageWordLetters: func(at int, n int) string { return pageWordLettersen.Format("en", map[string]any{"at": at, "n": n}) }, // l10n:content 功能模块的en词条
	PageWordWrong: func(at int, word string) string {
		return pageWordWrongen.Format("en", map[string]any{"at": at, "word": word})
	}, // l10n:content 功能模块的en词条
	PageWordRight: func(at int, word string) string {
		return pageWordRighten.Format("en", map[string]any{"at": at, "word": word})
	}, // l10n:content 功能模块的en词条
	BuildDone: func(title string) string { return buildDoneen.Format("en", map[string]any{"title": title}) }, // l10n:content 功能模块的en词条
	CardsStats: func(n int, minutes int) string {
		return cardsStatsen.Format("en", map[string]any{"n": n, "minutes": minutes})
	}, // l10n:content 功能模块的en词条
	CardsStatsStreak: func(n int, minutes int, streak int) string {
		return cardsStatsStreaken.Format("en", map[string]any{"n": n, "minutes": minutes, "streak": streak})
	}, // l10n:content 功能模块的en词条
	CircleTruncated: func(names string, n int) string {
		return circleTruncateden.Format("en", map[string]any{"names": names, "n": n})
	}, // l10n:content 功能模块的en词条
	MemoryCardZhLabel: func(parts string) string { return memoryCardZhLabelen.Format("en", map[string]any{"parts": parts}) }, // l10n:content 功能模块的en词条
	MemoryCardBlock: func(n int, block string) string {
		return memoryCardBlocken.Format("en", map[string]any{"n": n, "block": block})
	}, // l10n:content 功能模块的en词条
	PageWordCorrection: func(at int, input string, word string) string {
		return pageWordCorrectionen.Format("en", map[string]any{"at": at, "input": input, "word": word})
	}, // l10n:content 功能模块的en词条
	PagePractice:          "English practice",                                                                                  // l10n:content 功能模块的en词条
	PageDetail:            "Learn English by playing",                                                                          // l10n:content 功能模块的en词条
	PageLoading:           "Loading…",                                                                                          // l10n:content 功能模块的en词条
	PageBackHome:          "Back to Home",                                                                                      // l10n:content 功能模块的en词条
	PageGreat:             "GREAT",                                                                                             // l10n:content 功能模块的en词条
	PageAmazing:           "AMAZING",                                                                                           // l10n:content 功能模块的en词条
	PageUnstoppable:       "UNSTOPPABLE",                                                                                       // l10n:content 功能模块的en词条
	PagePerfect:           "PERFECT",                                                                                           // l10n:content 功能模块的en词条
	PageLegendary:         "LEGENDARY",                                                                                         // l10n:content 功能模块的en词条
	SoundDuang:            "Duang",                                                                                             // l10n:content 功能模块的en词条
	CardsReturn:           "Return",                                                                                            // l10n:content 功能模块的en词条
	CardsEsc:              "Esc",                                                                                               // l10n:content 功能模块的en词条
	ModelSaveFailed:       func(error string) string { return modelSaveFaileden.Format("en", map[string]any{"error": error}) }, // l10n:content 功能模块的en词条
	CircleSeparator:       ", ",                                                                                                // l10n:content 功能模块的en词条
	MemoryCardSeparator:   ", ",                                                                                                // l10n:content 功能模块的en词条
	ModelErrorDown:        "Its service on the Mac isn't running.",                                                             // l10n:content 功能模块的en词条
	ModelErrorTimeout:     "Its service on the Mac took too long to answer.",                                                   // l10n:content 功能模块的en词条
	ModelErrorMissing:     "Heya doesn't have this one set up yet.",                                                            // l10n:content 功能模块的en词条
	ModelErrorCode:        func(code string) string { return modelErrorCodeen.Format("en", map[string]any{"code": code}) },     // l10n:content 功能模块的en词条
	ModelErrorUnreachable: "Can't reach the Mac.",                                                                              // l10n:content 功能模块的en词条
	ModelErrorBadAnswer:   "The Mac's answer wasn't in a shape Heya knows.",                                                    // l10n:content 功能模块的en词条
	ModelErrorUnknown:     "Something went wrong.",                                                                             // l10n:content 功能模块的en词条
}
var buildFillingen = i18n.MustParseMessage("Adding details {done}/{total}")                                                                                                                                             // l10n:content ICU 词条
var cardsRounden = i18n.MustParseMessage("{n, plural, one {# sentence} other {# sentences}} per round, in lesson order.")                                                                                               // l10n:content ICU 词条
var cardsPacken = i18n.MustParseMessage("{name} · {n, plural, one {# sentence} other {# sentences}}")                                                                                                                   // l10n:content ICU 词条
var cardsDaysen = i18n.MustParseMessage("{n, plural, one {# day} other {# days}}")                                                                                                                                      // l10n:content ICU 词条
var cardsSummaryen = i18n.MustParseMessage("{sentences, plural, one {# sentence} other {# sentences}} · {first} of {screens, plural, one {# step} other {# steps}} right on the first try")                             // l10n:content ICU 词条
var cardsSecondsen = i18n.MustParseMessage("{n, plural, one {# second} other {# seconds}}")                                                                                                                             // l10n:content ICU 词条
var memoryCardAllen = i18n.MustParseMessage("{n, plural, one {# block} other {# blocks}} · All typed")                                                                                                                  // l10n:content ICU 词条
var memoryCardZhParten = i18n.MustParseMessage("“{text}”, block {n}")                                                                                                                                                   // l10n:content ICU 词条
var pageSentenceLabelen = i18n.MustParseMessage("Sentence {at} of {n}")                                                                                                                                                 // l10n:content ICU 词条
var pageSentenceen = i18n.MustParseMessage("Sentence {at}/{n}")                                                                                                                                                         // l10n:content ICU 词条
var pageComboen = i18n.MustParseMessage("{n, plural, one {# correct answer} other {# correct answers}} in a row, {label}")                                                                                              // l10n:content ICU 词条
var pageAnsweren = i18n.MustParseMessage("Your answer, {n, plural, one {# word} other {# words}}")                                                                                                                      // l10n:content ICU 词条
var pageWordLettersen = i18n.MustParseMessage("word {at}, {n, plural, one {# letter} other {# letters}}")                                                                                                               // l10n:content ICU 词条
var pageWordWrongen = i18n.MustParseMessage("word {at}, {word}, wrong")                                                                                                                                                 // l10n:content ICU 词条
var pageWordRighten = i18n.MustParseMessage("word {at}, {word}")                                                                                                                                                        // l10n:content ICU 词条
var buildDoneen = i18n.MustParseMessage("Ready: {title}")                                                                                                                                                               // l10n:content ICU 词条
var cardsStatsen = i18n.MustParseMessage("{n, plural, one {# sentence} other {# sentences}} today · {minutes, plural, one {# minute} other {# minutes}}")                                                               // l10n:content ICU 词条
var cardsStatsStreaken = i18n.MustParseMessage("{n, plural, one {# sentence} other {# sentences}} today · {minutes, plural, one {# minute} other {# minutes}} · {streak, plural, one {# day} other {# days}} in a row") // l10n:content ICU 词条
var memoryCardZhLabelen = i18n.MustParseMessage("Chinese: {parts}")                                                                                                                                                     // l10n:content ICU 词条
var memoryCardBlocken = i18n.MustParseMessage("block {n}, {block}")                                                                                                                                                     // l10n:content ICU 词条
var pageWordCorrectionen = i18n.MustParseMessage("word {at}, {input}, wrong, it's {word}")                                                                                                                              // l10n:content ICU 词条
var modelSaveFaileden = i18n.MustParseMessage("Not saved on the Mac: {error}")                                                                                                                                          // l10n:content ICU 词条
var modelErrorCodeen = i18n.MustParseMessage("The Mac said {code}.")                                                                                                                                                    // l10n:content ICU 词条

var memoryCardWaitzh = i18n.MustParseMessage("打完「{block}」这块再看这条") // l10n:content ICU 词条

var memoryCardWaiten = i18n.MustParseMessage("Type “{block}” to see this tip") // l10n:content ICU 词条

var memoryCardProgresszh = i18n.MustParseMessage("{n, plural, other {# 块}} · 打过 {typed, plural, other {# 块}}") // l10n:content ICU 词条

var memoryCardProgressen = i18n.MustParseMessage("{n, plural, one {# block} other {# blocks}} · {typed} typed") // l10n:content ICU 词条

var memoryCardUntypedzh = i18n.MustParseMessage("第 {n} 块，还没打") // l10n:content ICU 词条

var memoryCardUntypeden = i18n.MustParseMessage("block {n}, not typed yet") // l10n:content ICU 词条

var memoryCardBlockTypingzh = i18n.MustParseMessage("第 {n} 块，{block}, 正在打")               // l10n:content ICU 词条
var memoryCardBlockTypingen = i18n.MustParseMessage("block {n}, {block}, typing")         // l10n:content ICU 词条
var memoryCardUntypedTypingzh = i18n.MustParseMessage("第 {n} 块，还没打, 正在打")                 // l10n:content ICU 词条
var memoryCardUntypedTypingen = i18n.MustParseMessage("block {n}, not typed yet, typing") // l10n:content ICU 词条
