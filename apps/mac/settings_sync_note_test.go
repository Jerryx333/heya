package main

import (
	"strings"
	"testing"
)

// 老板: each settings page says what follows to the other computers and what stays on this one; the
// account users page (a cloud list) says nothing of it.
func TestSettingsPagesSayWhatSyncs(t *testing.T) {
	for tab, info := range settingsInfos() {
		if tab == tabCloudUsers {
			if info.sync != "" {
				t.Fatalf("users page: %q", info.sync)
			}
			continue
		}
		if !strings.Contains(info.sync, "多台同步") && !strings.HasPrefix(info.sync, "只这台") {
			t.Fatalf("%s: %q", tab, info.sync)
		}
	}
}

// Old backends can return account IDs and raw write errors in this field.
func TestAIPageHidesLegacySyncDiagnostics(t *testing.T) {
	api := agentsFixture()
	api.agentsData().page.SyncSkipped = []string{"codex-only-a/solo", "pi/free", "写不进（/private/config.json）"}
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	for _, fragment := range api.agentsData().page.SyncSkipped {
		for _, label := range tt.Texts() {
			if strings.Contains(label, fragment) {
				t.Fatalf("legacy sync diagnostic displayed: %q", label)
			}
		}
	}
	mustLabel(t, tt, "多台同步：分工、规则、工具开关和换家检查。只这台：登录、钥匙、装了哪些工具，以及「主导不动手」和「隐私遮罩」。")
}
