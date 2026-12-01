package main

import (
	"os"
	"path/filepath"
	"testing"
)

// 需求屏 8: main never chosen and defaulted to an account billed by use — Settings → AI says so, with its
// name, at the top of division without a navigation button. A chosen main says nothing.
func TestAIPageSaysMainWillBeMetered(t *testing.T) {
	api := agentsFixture()
	api.agentsData().page.MainAutoMetered = true
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	want := "主 Agent 会用按量付费：还没有订阅或本地模型，自动挑了「接口工具 · 接口账号 · 接口模型 · 高」，用多少付多少。"
	mustLabel(t, tt, want)
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "ai-main-metered.png"))
	}
	if hasLabel(tt, "去分工换") {
		t.Fatal("division needs no navigation button")
	}
	h.a.openAIManagement()
	tt.Frame()
	if hasLabel(tt, want) {
		t.Fatal("note belongs to division")
	}

	chosen := agentsFixture()
	h2, t2 := readyAgents(t, chosen)
	showAgentSegment(h2.a, t2, agentSegDivision)
	if hasLabel(t2, want) {
		t.Fatalf("选过主 Agent 不该提示：%v", t2.Texts())
	}
}
