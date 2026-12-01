//go:build js && wasm

package demo

import (
	"strings"
	"time"
	"unicode/utf8"

	"heya/apps/desktop/internal/heyaapi"
)

// beat is how long each plan step of a new task takes.
const beatGap = 3500 * time.Millisecond

func pick(prompt string) story {
	for _, s := range stories {
		for _, word := range s.words {
			if strings.Contains(prompt, word) {
				return s
			}
		}
	}
	return general
}

// titleOf is the task's title as heya's AI would sum it up: here its first
// sentence, cut short.
func titleOf(prompt string) string {
	line := strings.TrimSpace(strings.SplitN(prompt, "\n", 2)[0])
	for _, stop := range []string{"。", "，", "？", "！", ". ", "?"} {
		if i := strings.Index(line, stop); i > 0 {
			line = line[:i]
		}
	}
	if utf8.RuneCountInString(line) > 18 {
		line = string([]rune(line)[:18]) + "…"
	}
	return line
}

// start is a new task: it lists a plan, does it a step at a time and
// reports, the way a real one shows on the task page.
func (w *world) start(now time.Time, r heyaapi.CreateTaskRequest) *task {
	s := pick(r.Prompt)
	seat := r.Seat
	if seat == "" {
		seat = "claude"
	}
	t := &task{t: heyaapi.Task{ID: w.nextID, Title: titleOf(r.Prompt), Status: "running", Seat: &seat, Kind: seat, CreatedAt: ms(now), Dir: "Documents"}}
	if s.title != "" && t.t.Title == "" {
		t.t.Title = s.title
	}
	t.say(now, "owner", r.Prompt)
	t.step(now, "在读任务") // l10n:content 演示数据
	w.add(t)
	t.after(now, 1500*time.Millisecond, func(w *world, t *task, now time.Time) {
		t.say(now, "heya", texts.gotIt)
		t.plan(s.plan...)
		t.step(now, s.steps[0])
	})
	for i := range s.plan {
		i := i
		t.after(now, 1500*time.Millisecond+time.Duration(i+1)*beatGap, func(w *world, t *task, now time.Time) {
			t.tick(i + 1)
			if i+1 < len(s.steps) {
				t.step(now, s.steps[i+1])
				return
			}
			t.report(now, s.report, boolInt(s.file != ""))
			t.t.Decide = strings.Contains(s.report, "要你定：") // l10n:content 演示数据
			if s.file != "" {
				path := demoHome + "/Documents/" + s.file
				w.files[path] = s.body
				t.output(now, path, "")
			}
		})
	}
	return t
}

// follow is the visitor writing to a task: a new turn that answers in a
// few seconds.
func (w *world) follow(now time.Time, t *task, text string) {
	t.newTurn()
	decided := t.t.Decide
	t.t.Decide = false
	t.t.Status = "running"
	t.say(now, "owner", text)
	t.step(now, texts.onIt)
	t.after(now, 2500*time.Millisecond, func(w *world, t *task, now time.Time) { t.step(now, "在改") }) // l10n:content 演示数据
	t.after(now, 5*time.Second, func(w *world, t *task, now time.Time) {
		if decided && t.t.ID == 24 {
			t.tick(3)
			t.report(now, texts.okSuggest, 1)
			path := demoHome + "/Documents/报销单.md"                                                                                                                                                                                                                      // l10n:content 演示数据
			w.files[path] = "# 报销单\n\n| 日期 | 项目 | 金额 |\n|---|---|---|\n| 11-03 | 打车 | 46.00 |\n| 11-05 | 午餐 | 88.00 |\n| 11-08 | 高铁 | 354.50 |\n| 11-09 | 打车 | 39.00 |\n| 11-11 | 酒店 | 520.00 |\n| 11-12 | 午餐 | 72.00 |\n| 11-12 | 打车 | 31.00 |\n\n退回重开：2 张（抬头写成了个人）\n" // l10n:content 演示数据
			t.output(now, path, "")
			return
		}
		if t.t.Plan != nil {
			t.tick(t.t.Plan.Total)
		}
		t.report(now, texts.followDone, 0)
	})
}

// chat is the main conversation: one fixed reply.
func (w *world) chat(now time.Time, clientID, text string) {
	w.event(heyaapi.Event{Kind: "in", Via: "app", ClientID: clientID, Text: text, CreatedAt: ms(now)})
	w.event(heyaapi.Event{Kind: "out", Type: "reply", Text: texts.chatReply, CreatedAt: ms(now.Add(time.Second))})
}

func (w *world) answer(now time.Time, id string, a heyaapi.QuestionAnswer) bool {
	for i, c := range w.cards {
		if c.item.ID == id {
			w.cards = append(w.cards[:i], w.cards[i+1:]...)
			if t := w.tasks[c.task]; t != nil && c.then != nil {
				c.then(w, t, now, a.Text)
			}
			return true
		}
	}
	return false
}

func (w *world) dropCards(task int64) {
	kept := w.cards[:0]
	for _, c := range w.cards {
		if c.task != task {
			kept = append(kept, c)
		}
	}
	w.cards = kept
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
