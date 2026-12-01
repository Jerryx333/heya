package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

//: what stops heya shows over the window, reason and fix, until heya takes it down.
func TestAlertBarsOverTheWindow(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	if tt.HasText("Claude 登录失效：Login expired") {
		t.Fatal("没有告警时也画了红条")
	}
	h.a.state.HandleFrame(context.Background(), "alerts", json.RawMessage(
		`{"alerts":[{"key":"claude-auth","level":"error","title":"Claude 登录失效：Login expired","fix":"在终端运行 claude setup-token","since":1},`+
			`{"key":"claude-token","level":"warn","title":"Claude 令牌 10 天后到期","fix":"换一个","since":1}]}`))
	tt.Frame()
	for _, text := range []string{"Claude 登录失效：Login expired", "在终端运行 claude setup-token", "Claude 令牌 10 天后到期"} {
		if !tt.HasText(text) {
			t.Fatalf("红条里没有 %q：%q", text, tt.Texts())
		}
	}
	h.a.state.HandleFrame(context.Background(), "alerts", json.RawMessage(`{"alerts":[]}`))
	tt.Frame()
	if tt.HasText("Claude 登录失效：Login expired") {
		t.Fatal("恢复后红条还在")
	}
}

// Acknowledging an incident hides only its banner, including repeated stream frames.
func TestAlertBarAcknowledgedIncidentStaysQuiet(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	frame := json.RawMessage(`{"alerts":[{"key":"claude-quota","level":"error","title":"额度用完","fix":"等待恢复","since":1}]}`)
	h.a.state.HandleFrame(context.Background(), "alerts", frame)
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "claude-alert-acknowledge.png"))
	}
	mustClick(t, tt, "知道了")
	tt.Frame()
	if tt.HasText("额度用完") {
		t.Fatal("确认后横幅仍在")
	}
	h.a.state.HandleFrame(context.Background(), "alerts", frame)
	tt.Frame()
	if tt.HasText("额度用完") {
		t.Fatal("同一故障再次出现")
	}
	// Wording/model updates do not turn the same incident into another warning.
	h.a.state.HandleFrame(context.Background(), "alerts", json.RawMessage(`{"alerts":[{"key":"claude-quota","level":"error","title":"额度用完，使用新模型","since":1}]}`))
	tt.Frame()
	if tt.HasText("额度用完，使用新模型") {
		t.Fatal("同次故障更新文案后重新弹出")
	}
	// Restarting the UI reads the saved acknowledgement.
	h.a.dismissedAlerts = nil
	tt.Frame()
	if tt.HasText("额度用完") {
		t.Fatal("重新载入后确认丢失")
	}
	h.a.state.HandleFrame(context.Background(), "alerts", json.RawMessage(`{"alerts":[]}`))
	tt.Frame()
	h.a.state.HandleFrame(context.Background(), "alerts", json.RawMessage(`{"alerts":[{"key":"claude-quota","level":"error","title":"额度用完","since":2}]}`))
	tt.Frame()
	if !tt.HasText("额度用完") {
		t.Fatal("新故障没有重新提示")
	}
}

func TestTokenExpiryBannerCannotBeAcknowledged(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.HandleFrame(context.Background(), "alerts", json.RawMessage(`{"alerts":[{"key":"claude-token","level":"warn","title":"令牌快到期","since":1}]}`))
	tt.Frame()
	if !tt.HasText("令牌快到期") || tt.HasText("知道了") {
		t.Fatal("令牌到期提醒不应被故障确认隐藏")
	}
}
