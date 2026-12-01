package main

import (
	"encoding/json"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

func TestTaskUsageDecodesAndReads(t *testing.T) {
	var task heyaapi.Task
	raw := `{"id":430,"title":"t","status":"idle","usage":{"tokens":3210000,"input":1200,"output":85000,"cacheRead":3000000,"cacheWrite":123800,
		"activeMs":3900000,"unknown":2,"context":272281,"parts":[
		{"kind":"task","seat":"claude-opus","model":"claude-opus-5-5","runs":1,"unknown":0,"tokens":3100000,"input":1,"output":2,"cacheRead":3,"cacheWrite":4,"activeMs":3600000},
		{"kind":"dispatch","seat":"codex-sol","model":null,"runs":2,"unknown":2,"tokens":null,"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"activeMs":300000}]}}`
	if err := json.Unmarshal([]byte(raw), &task); err != nil {
		t.Fatal(err)
	}
	u := task.Usage
	if u == nil || len(u.Parts) != 2 || u.CacheRead != 3000000 {
		t.Fatalf("usage = %+v", u)
	}
	if got := usageSummary(*u); got != "共 3.2M token · 1小时 05分 · 2 次用量未知" {
		t.Fatalf("summary = %q", got)
	}
	if text, over := usageContext(*u); text != "上下文 272K" || over {
		t.Fatalf("上下文 = %q %v", text, over)
	}
	if got := usagePartName(u.Parts[0]); got != "任务 · claude-opus · Opus 5.5" {
		t.Fatalf("name = %q", got)
	}
	if got := usagePartTotal(u.Parts[1]); got != "未知 · 5分" {
		t.Fatalf("total = %q", got)
	}
	if got := usagePartName(u.Parts[1]); got != "转活 · codex-sol（2 次运行）" {
		t.Fatalf("name = %q", got)
	}
	if got := usagePartDetail(u.Parts[1]); got != "运行的地方没记录用量" {
		t.Fatalf("detail = %q", got)
	}
}

func TestTaskUsageUnknownIsNotZero(t *testing.T) {
	var task heyaapi.Task
	if err := json.Unmarshal([]byte(`{"id":1,"usage":{"tokens":null,"activeMs":0,"unknown":1,"parts":[]}}`), &task); err != nil {
		t.Fatal(err)
	}
	if got := usageSummary(*task.Usage); got != "token 用量未知" {
		t.Fatalf("summary = %q", got)
	}
	// An older server: no usage, nothing shown.
	var old heyaapi.Task
	if err := json.Unmarshal([]byte(`{"id":1}`), &old); err != nil || old.Usage != nil {
		t.Fatalf("old = %+v %v", old.Usage, err)
	}
}

// The 上下文 goes red only past 300,000 (老板后来改成 30 万); none before the session's first call.
func TestTaskUsageContextRedAbove(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	for _, tc := range []struct {
		context *int64
		text    string
		over    bool
	}{
		{n(300_000), "上下文 300K", false},
		{n(300_001), "上下文 300K", true},
		{n(272_000), "上下文 272K", false},
		{n(120_000), "上下文 120K", false},
		{nil, "", false},
	} {
		text, over := usageContext(heyaapi.TaskUsage{Context: tc.context})
		if text != tc.text || over != tc.over {
			t.Errorf("usageContext(%v) = %q %v, want %q %v", tc.context, text, over, tc.text, tc.over)
		}
	}
}

//: no note unless something is unknown.
func TestTaskUsageFootnoteOnlyForUnknown(t *testing.T) {
	if got := usageFootnote(heyaapi.TaskUsage{}); got != "" {
		t.Fatalf("footnote = %q", got)
	}
	if got := usageFootnote(heyaapi.TaskUsage{Unknown: 1}); !strings.HasSuffix(got, "使用了不记录 token 的 Agent。") {
		t.Fatalf("footnote = %q", got)
	}
}

func TestTokenCountAndSpentTime(t *testing.T) {
	for n, want := range map[int64]string{980: "980", 1234: "1.2K", 12345: "12K", 3_210_000: "3.2M", 210_400_678: "210M"} {
		if got := tokenCount(n); got != want {
			t.Errorf("tokenCount(%d) = %q, want %q", n, got, want)
		}
	}
	for ms, want := range map[int64]string{35_000: "35秒", 2_520_000: "42分", 3_900_000: "1小时 05分"} {
		if got := spentTime(ms); got != want {
			t.Errorf("spentTime(%d) = %q, want %q", ms, got, want)
		}
	}
}

func TestTaskUsageCost(t *testing.T) {
	var u heyaapi.TaskUsage
	raw := `{"tokens":3000,"activeMs":0,"unknown":0,"costUsd":12.3456,"unpriced":1500,"parts":[
		{"kind":"task","seat":"claude-opus","model":"claude-opus-5-5","runs":1,"tokens":1000,"activeMs":60000,"costUsd":12.3456,"costFrom":"model"},
		{"kind":"dispatch","seat":"codex-sol","model":null,"runs":1,"tokens":500,"activeMs":null,"costUsd":0.004,"costFrom":"seat"},
		{"kind":"dispatch","seat":"qoder","model":"qwen","runs":1,"tokens":1500,"activeMs":null,"costUsd":null,"costFrom":null}]}`
	if err := json.Unmarshal([]byte(raw), &u); err != nil {
		t.Fatal(err)
	}
	if got := usageCost(u); got != "按 API 标价约 $12.35 · 1.5K token 未计价" {
		t.Fatalf("cost = %q", got)
	}
	if got := usagePartTotal(u.Parts[0]); got != "1.0K · 1分 · $12.35" {
		t.Fatalf("total = %q", got)
	}
	if got := usagePartTotal(u.Parts[1]); got != "500 · <$0.01" {
		t.Fatalf("total = %q", got)
	}
	if got := usagePartTotal(u.Parts[2]); got != "1.5K" {
		t.Fatalf("total = %q", got)
	}
	if note := usageFootnote(u); !strings.Contains(note, "不是实际付费金额") || !strings.Contains(note, "配置的模型") {
		t.Fatalf("note = %q", note)
	}
	if got := usd(1234.4); got != "$1,234" {
		t.Fatalf("usd = %q", got)
	}
	u.CostUsd = nil
	if usageCost(u) != "" || strings.Contains(usageFootnote(u), "价格：") {
		t.Fatal("no cost, no line")
	}
}
