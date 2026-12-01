package appstate

import (
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// 2026-11-20: heya refused New task with seat-disabled and Heya only said 「Heya 没接住（400）」.
// Every refusal reads as its reason: the cells' whys (the same codes, model-device.md), a paused
// AI, and a code Heya does not know yet still names itself so a screenshot says which check it was.
func TestTaskCreateRefusalsSayWhy(t *testing.T) {
	for code, want := range map[string]string{
		"seat-disabled":      "这单要用的 AI 已暂停：换个模型再发，或到 AI 页恢复它",
		"model-missing":      "没有这个模型或尚未登录",
		"effort-unsupported": "不支持这个强度",
		"computer-old":       "那台 Heya 版本旧，先升级",
		"lock-maker":         "模型不在锁定厂商内",
		"unsupported-kind":   "跑不了选的模型",
		"metered-consent":    "只剩按量付费能跑：在「运行设备」里选那台，确认后再发",
		"frobnicate":         "Heya 没接住（400：frobnicate）",
	} {
		if got := describeTaskCreate(&heyaapi.Error{Status: 400, Code: code}); got != want {
			t.Errorf("%s: %q, want %q", code, got, want)
		}
	}
	if got := describe(&heyaapi.Error{Status: 400}); got != "Heya 没接住（400）" {
		t.Errorf("no code: %q", got)
	}
	if got := describe(&heyaapi.Error{Status: 418, Code: "teapot"}); got != "Heya 没接住（418：teapot）" {
		t.Errorf("other status: %q", got)
	}
}
