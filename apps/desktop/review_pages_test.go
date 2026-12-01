package main

import (
	"slices"
	"testing"

	"heya/apps/desktop/internal/appstate"
)

// The Review group has the pages beside the core's own only when heya says it
// has them: none on a heya Heya set up for a friend, all of them from a
// heya before, which says nothing.
func TestReviewPagesHeyaHas(t *testing.T) {
	// 要事 · 成果's tabs ( 第 1 批; 待办 is 要处理's, 工具箱 Settings';
	// the work records are searched from ⌘K).
	core := []string{"项目"}
	optional := map[string]string{selResearch: "调研", selGitHub: "精选"}
	for _, item := range []struct {
		name  string
		pages []string
		want  []string
	}{
		{"missing declaration", nil, nil},
		{"friend", []string{}, nil},
		{"some", []string{"github", "later-page"}, []string{selGitHub}},
	} {
		api := &testAPI{review: testReview{local: true, pages: item.pages}}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
		tt := h.main(t)
		h.a.selectAchievements(h.a.state.Snapshot())
		tt.Frame()
		// With 项目 alone there are no tabs: 成果 is that page.
		if len(item.want) > 0 {
			for _, label := range core {
				mustLabel(t, tt, label)
			}
		} else {
			mustLabel(t, tt, "0 个项目")
		}
		for sel, label := range optional {
			if got := tt.HasText(label); got != slices.Contains(item.want, sel) {
				t.Errorf("%s: %s shown %v", item.name, label, got)
			}
		}
		pages := achievementsShown(h.a.state.Snapshot())
		for sel := range optional {
			if slices.Contains(pages, sel) != slices.Contains(item.want, sel) {
				t.Errorf("%s: %s among 成果's pages: %v", item.name, sel, pages)
			}
		}
		if slices.Contains(h.a.navOrder(h.a.state.Snapshot()), selToolkit) {
			t.Errorf("%s: 工具箱 still in the column", item.name)
		}
	}
}

// Macs is the owner's scripts: with neither heya-standby nor the xhz pool on
// this Mac, as on a friend's, Settings has no Macs tab. AI 账号
// is always first.
func TestSettingsTabsWithoutOwnerScripts(t *testing.T) {
	for _, missing := range []bool{false, true} {
		for _, cloud := range []bool{false, true} {
			var s appstate.Snapshot
			s.Standby.Missing = missing
			s.XhzPool.Missing = missing
			want := []string{tabAIs, tabSkills, tabDevices}
			if cloud {
				want = append(want, tabCloudUsers)
			}
			want = append(want, tabPermissions, tabAppearance)
			if tabs := settingsTabs(s, cloud); !slices.Equal(tabs, want) {
				t.Fatal(tabs)
			}
		}
	}
}
