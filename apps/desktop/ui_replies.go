package main

import (
	"heya/apps/desktop/locales"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// Replies written for the owner to send back sit in what heya and the tasks
// say: heya's 「你两分钟内能做的：回『上线』」, 「回『只拦密钥』或『保持现状』」, a
// report's 「直接回『按方案改』就行」. Each becomes a button in that message,
// and a click sends the words as if typed in the box below: to the task in a
// task, to heya in the main chat (老板 「你回复的时候，里面加一个
// 按钮，点了后就类似我在会话窗口回复」).
var (
	// 回 (or 回一句, 回个:  under
	// 「你回一句『它来开』就行」), a colon at most, then the words in 「」 or 『』 on that line.
	replyQuote = regexp.MustCompile(`回(?:一句|句|一个|个)?[：:]?[ \t]*[「『]([^「」『』\n]{1,80})[」』]`) // l10n:content 匹配服务端发来的文字
	// One more choice right after: 「…」或「…」, 「…」、「…」.
	replyAlso = regexp.MustCompile(`^[ \t]*(?:或者|或|、|/|／)[ \t]*[「『]([^「」『』\n]{1,80})[」』]`) // l10n:content 匹配服务端发来的文字
	// Words before 回 that leave it the verb, as heya writes them: 你回、直接回、
	// 可以回、在这里回、登录完回、然后回、对的话回、21:00 前回、或者回、推荐回.
	replyLeads = []string{"直接", "就", "你", "可以", "请", "里", "只需", "要", "再", "后", "完", "时", "前", "的话", "页面", "或者", "或", "推荐", "比如", "例如"} // l10n:content 匹配服务端发来的文字
	// Ones that tell what was said, or not to say it: 你之前回「…」,
	// 当时回「…」, 不要回「…」; and what something else answers: 命令会回「…」,
	// 不再回「…」, 仍回「…」 (: 手机那头的「没执行」「结果未知」成了按钮).
	replyNotLeads = []string{"之前", "以前", "此前", "先前", "当时", "那时", "不要", "不再", "不会", "会", "仍", "仍然", "依然", "照旧", "照样"} // l10n:content 匹配服务端发来的文字
	// What may follow a reply that only a bold label leads, as in
	// 「- **：** 回『重发』」: the clause ends, 「…」就行, 「…」我就…;
	// 「**还没发出去就断了**：回『没执行』（守卫不可用）」 tells what something answers.
	replyEnds = []string{"就", "即可", "我", "便"} // l10n:content 匹配服务端发来的文字
)

const (
	replyChoicesMax = 4
	replyLabelRunes = 24
)

// replyChoices are the replies a message offers, in order, each once, where 回
// can start a reply (replyLead): 返回「…」, 已改回「…」, 老板还没回「…」 and
// 写成「回「……」」 offer nothing. Quoted lines (>) and code blocks are what
// someone else said or wrote, not a reply to send.
func replyChoices(text string) []string {
	var choices []string
	seen := map[string]bool{}
	add := func(words string) bool {
		words = strings.TrimSpace(strings.Trim(strings.TrimSpace(words), "*`"))
		// 回「……」 is a reply's shape, not a reply.
		if strings.TrimFunc(words, unicode.IsPunct) != "" && !seen[words] {
			seen[words] = true
			choices = append(choices, words)
		}
		return len(choices) == replyChoicesMax
	}
	fenced := false
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			fenced = !fenced
			continue
		}
		if fenced || strings.HasPrefix(trimmed, ">") {
			continue
		}
		for _, m := range replyQuote.FindAllStringSubmatchIndex(line, -1) {
			lead, byMark := replyLead(line[:m[0]])
			if !lead {
				continue
			}
			words := []string{line[m[2]:m[3]]}
			rest := line[m[1]:]
			for {
				also := replyAlso.FindStringSubmatchIndex(rest)
				if also == nil {
					break
				}
				words = append(words, rest[also[2]:also[3]])
				rest = rest[also[1]:]
			}
			if byMark && !replyEnd(rest) {
				continue
			}
			for _, w := range words {
				if add(w) {
					return choices
				}
			}
		}
	}
	return choices
}

// replyLead says whether what comes before 回 lets it start a reply, and
// whether only a bold label does (then replyEnd must hold too).
func replyLead(before string) (lead, byMark bool) {
	trimmed := strings.TrimRight(before, " \t")
	if trimmed == "" {
		return true, false
	}
	for _, not := range replyNotLeads {
		if strings.HasSuffix(trimmed, not) {
			return false, false
		}
	}
	for _, lead := range replyLeads {
		if strings.HasSuffix(trimmed, lead) {
			return true, false
		}
	}
	r, _ := utf8.DecodeLastRuneInString(trimmed)
	switch {
	case strings.ContainsRune("「『“‘\"'", r):
		return false, false
	case trimmed != before && r < utf8.RuneSelf && (unicode.IsLetter(r) || unicode.IsDigit(r)):
		// 在 Main chat 回「…」 says where to reply; Alex 回「…」 and
		// 老板 01:55 回「…」 say what someone said.
		clause := trimmed
		if i := strings.LastIndexAny(trimmed, "。；！？，：;!?,:"); i >= 0 {
			_, size := utf8.DecodeRuneInString(trimmed[i:])
			clause = trimmed[i+size:]
		}
		return strings.Contains(clause, "在") || strings.Contains(clause, "到"), false // l10n:content 匹配服务端发来的文字
	}
	mark := unicode.IsPunct(r) || unicode.IsSymbol(r)
	return mark, mark && replyLabeled(trimmed)
}

// replyLabeled: a bold label before 回, as in 「- **还没发出去就断了**：回『没执行』」,
// often tells what something answers in that case.
func replyLabeled(before string) bool {
	for _, end := range []string{"**：", "**:", "：**", ":**"} {
		if strings.HasSuffix(before, end) {
			return true
		}
	}
	return false
}

// replyEnd says whether what follows the replies ends the clause.
func replyEnd(after string) bool {
	after = strings.TrimLeft(after, " \t*`")
	if after == "" {
		return true
	}
	for _, end := range replyEnds {
		if strings.HasPrefix(after, end) {
			return true
		}
	}
	r, _ := utf8.DecodeRuneInString(after)
	return strings.ContainsRune("。！？；，、.!?;,", r)
}

// replyOffer lets a message offer its replies: send is the box's own send,
// held while busy with one already on its way.
type replyOffer struct {
	send func(text string)
	busy bool
}

// replyButtons draws the replies text offers under it, the words on each
// (cut short past replyLabelRunes, whole in the tooltip).
func replyButtons(c *ui.Context, text string, offer *replyOffer) {
	if offer == nil {
		return
	}
	choices := replyChoices(text)
	if len(choices) == 0 {
		return
	}
	ui.Row(c).Gap(8).Wrap().Padding(2, 0, 0, 0).Children(func() {
		for _, words := range choices {
			if kit.OutlineButton(c, truncateRunes(words, replyLabelRunes)).Disabled(offer.busy).
				Tooltip(locales.RepliesSend(words)).Clicked() {
				offer.send(words)
			}
		}
	})
}
