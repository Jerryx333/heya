package english

import "github.com/egoist/mygo/i18n"

// 「一起练」的 ICU 词条，从 texts.go 挪出来控制行数。
var circleAwayzh = i18n.MustParseMessage("离开 · {ago}")                                                                                                           // l10n:content ICU 词条
var circleSeenMinuteszh = i18n.MustParseMessage("{n, plural, other {#}} 分钟前在线")                                                                                  // l10n:content ICU 词条
var circleSeenHourszh = i18n.MustParseMessage("{n, plural, other {#}} 小时前在线")                                                                                    // l10n:content ICU 词条
var circleSeenDayszh = i18n.MustParseMessage("{n, plural, other {#}} 天前在线")                                                                                      // l10n:content ICU 词条
var circleStatszh = i18n.MustParseMessage("今天 {today, plural, other {# 句}} · 连续 {streak, plural, other {# 天}}")                                                  // l10n:content ICU 词条
var circleSummaryzh = i18n.MustParseMessage("{n, plural, other {# 人}}在线：{names}")                                                                                // l10n:content ICU 词条
var circleTruncatedzh = i18n.MustParseMessage("{names}…等 {n, plural, other {# 人}}")                                                                              // l10n:content ICU 词条
var circleAwayen = i18n.MustParseMessage("Away · {ago}")                                                                                                         // l10n:content ICU 词条
var circleSeenMinutesen = i18n.MustParseMessage("Seen {n, plural, other {#}}m ago")                                                                              // l10n:content ICU 词条
var circleSeenHoursen = i18n.MustParseMessage("Seen {n, plural, other {#}}h ago")                                                                                // l10n:content ICU 词条
var circleSeenDaysen = i18n.MustParseMessage("Seen {n, plural, one {# day} other {# days}} ago")                                                                 // l10n:content ICU 词条
var circleStatsen = i18n.MustParseMessage("{today, plural, one {# sentence} other {# sentences}} today · {streak, plural, one {# day} other {# days}} in a row") // l10n:content ICU 词条
var circleSummaryen = i18n.MustParseMessage("{n, plural, one {# person} other {# people}} online: {names}")                                                      // l10n:content ICU 词条
var circleTruncateden = i18n.MustParseMessage("{names}… ({n, plural, one {# person} other {# people}})")                                                         // l10n:content ICU 词条
