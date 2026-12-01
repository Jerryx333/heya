package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/report"
)

// What the fake heya heard of drafts (POST /api/feedback/<id>), by API.
var settledFeedback sync.Map // *testAPI -> *[]string

// settleFails makes an API's POST /api/feedback/<id> fail.
var settleFails sync.Map // *testAPI -> bool

func (f *testAPI) SettleFeedback(_ context.Context, id int64, status string) error {
	if fail, _ := settleFails.Load(f); fail == true {
		return errors.New("heya is down")
	}
	list, _ := settledFeedback.LoadOrStore(f, &[]string{})
	*list.(*[]string) = append(*list.(*[]string), fmt.Sprintf("%s:%d", status, id))
	return nil
}

func settled(api *testAPI) []string {
	list, ok := settledFeedback.Load(api)
	if !ok {
		return nil
	}
	return *list.(*[]string)
}

const draftText = "这份反馈是 Heya 里的 AI 起草的，用户看过全文后点了发送。\n\n发生了什么：\n点发送没反应，打开 /Users/xiaoming/Desktop 报错\n\n用户原话：\n「这个不好用」"

func draftFrame(t *testing.T, ids ...int64) json.RawMessage {
	t.Helper()
	type draft struct {
		ID        int64  `json:"id"`
		CreatedAt int64  `json:"createdAt"`
		Text      string `json:"text"`
	}
	drafts := []draft{}
	for _, id := range ids {
		drafts = append(drafts, draft{id, 1, draftText})
	}
	data, err := json.Marshal(map[string]any{"drafts": drafts})
	if err != nil {
		t.Fatal(err)
	}
	return data
}

//: a draft heya's AI made shows on a card with everything that would go;
// 发给开发者 sends exactly that and tells heya; 不发 sends nothing.
func TestTheAIDraftedFeedbackCardSendsOnlyWhatItShows(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	f := withReports(t, h)
	logLines := ""
	for i := range 60 {
		logLines += "time=2026-11-07T08:00:" + string(rune('0'+i%10)) + "Z level=INFO msg=frame request=/api/events status=200 secret=hush\n"
	}
	if err := os.WriteFile(filepath.Join(h.a.logDir, "heya.log"), []byte(logLines), 0o600); err != nil {
		t.Fatal(err)
	}
	tt := h.main(t)
	h.a.state.HandleFrame(context.Background(), "feedback", draftFrame(t, 7, 8))
	tt.Frame()
	mustLabel(t, tt, "发给开发者")
	mustLabel(t, tt, "不发")
	var shown string
	for _, text := range tt.Texts() {
		if strings.HasPrefix(text, "这份反馈是 Heya 里的 AI 起草的") {
			shown = text
		}
	}
	if shown == "" || strings.Contains(shown, "xiaoming") || strings.Contains(shown, "hush") || !strings.Contains(shown, "~/Desktop") ||
		!strings.Contains(shown, "最近的运行记录（40 行）") || !strings.Contains(shown, "msg=frame request=/api/events status=200") {
		t.Fatalf("卡片上的全文不对：%q", shown)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			saveShot(t, tt, filepath.Join(dir, "ai-feedback"+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
		}
		tt.SetDark(false)
		tt.Frame()
	}
	// The relay fails first: the card stays, says why, nothing settled.
	f.err = report.ErrBusy
	mustClick(t, tt, "发给开发者")
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("服务器这会儿收不了，过一会儿再试。") })
	if len(settled(api)) != 0 {
		t.Fatalf("没发出去却告诉了 heya：%v", settled(api))
	}
	f.err = nil
	mustClick(t, tt, "发给开发者")
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("发出去了，谢谢！") })
	if len(f.sent) != 1 {
		t.Fatalf("sent %d", len(f.sent))
	}
	sent := f.sent[0]
	if sent.Kind != "feedback" || aiCardText(sent) != shown {
		t.Fatalf("发出去的和卡片上的不一样：\n%q\n%q", aiCardText(sent), shown)
	}
	waitFor(t, func() bool { return strings.Join(settled(api), ",") == "sent:7" })
	mustClick(t, tt, "好")
	tt.Frame()
	// The next draft; 不发 sends nothing more.
	mustLabel(t, tt, "发给开发者")
	mustClick(t, tt, "不发")
	waitFor(t, func() bool { return strings.Join(settled(api), ",") == "sent:7,dismissed:8" })
	tt.Frame()
	if hasLabel(tt, "发给开发者") || len(f.sent) != 1 {
		t.Fatalf("不发之后：卡片 %v，发了 %d 份", hasLabel(tt, "发给开发者"), len(f.sent))
	}
	// heya's next frame still lists them until it took the word: no card again.
	h.a.state.HandleFrame(context.Background(), "feedback", draftFrame(t, 7, 8))
	tt.Frame()
	if hasLabel(tt, "发给开发者") {
		t.Fatal("处理过的草稿又弹了出来")
	}
}

// Sent, but heya did not hear of it: after a restart the card does not come
// back (nothing is sent twice) and heya is told then (codex-sol).
func TestASentDraftHeyaDidNotHearOfStaysSentAfterARestart(t *testing.T) {
	api := &testAPI{}
	settleFails.Store(api, true)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	f := withReports(t, h)
	tt := h.main(t)
	h.a.state.HandleFrame(context.Background(), "feedback", draftFrame(t, 5))
	tt.Frame()
	mustClick(t, tt, "发给开发者")
	owed := filepath.Join(filepath.Dir(h.a.crashChoiceFile), "feedback-owed")
	waitFor(t, func() bool { data, _ := os.ReadFile(owed); return string(data) == "5 sent\n" })

	settleFails.Store(api, false)
	again := newTestApp(t, api, true)
	again.waitReady(t)
	g := withReports(t, again)
	again.a.crashChoiceFile = h.a.crashChoiceFile
	tt2 := again.main(t)
	again.a.state.HandleFrame(context.Background(), "feedback", draftFrame(t, 5))
	tt2.Frame()
	if hasLabel(tt2, "发给开发者") {
		t.Fatal("发过的草稿重启后又弹了出来")
	}
	waitFor(t, func() bool { return strings.Join(settled(api), ",") == "sent:5" })
	waitFor(t, func() bool { tt2.Frame(); _, err := os.Stat(owed); return os.IsNotExist(err) })
	if len(f.sent)+len(g.sent) != 1 {
		t.Fatalf("发了 %d 份", len(f.sent)+len(g.sent))
	}
}

// The owner's builds have no reportURL: a draft never shows.
func TestNoAIFeedbackCardOnTheOwnersBuild(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.HandleFrame(context.Background(), "feedback", draftFrame(t, 1))
	tt.Frame()
	if hasLabel(tt, "发给开发者") || tt.HasText("替你起草了一份反馈") {
		t.Fatal("老板的构建弹了反馈卡")
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal(errors.New("等不到"))
		}
		time.Sleep(10 * time.Millisecond)
	}
}
