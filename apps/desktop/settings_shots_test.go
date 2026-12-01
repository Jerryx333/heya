package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// TestSettingsPagesShots draws every Settings page in light and dark, with data
// made to look like the design: a permission that is missing, a check
// that found something, a skill with a newer version and a few devices.
func TestSettingsPagesShots(t *testing.T) {
	api := divisionFixture()
	skills := skillRichFixture()
	skillsOf.Store(api, skills)
	t.Cleanup(func() { skillsOf.Delete(api) })
	api.mu.Lock()
	api.review.local = true
	api.review.pages = []string{"toolkit"}
	api.review.toolkit = toolkitSample
	api.cloudUsers = &heyaapi.CloudUsers{At: testNow.UnixMilli(), Ops: 22, Sync: "两个节点记录一致，各 22 条", Accounts: []heyaapi.CloudUser{
		{ID: "u_a", Region: "intl", Created: testNow.Add(-40 * time.Hour), Identities: []string{"a***@example.com"}, Devices: []heyaapi.CloudUserDevice{
			{ID: "d_1", Kind: "client", Platform: "mac", Name: "我的 MacBook", Added: testNow.Add(-40 * time.Hour), LastSeen: timePtr(testNow.Add(-time.Minute))},
			{ID: "d_2", Kind: "client", Platform: "ios", Name: "我的 iPhone", Added: testNow.Add(-38 * time.Hour), LastSeen: timePtr(testNow.Add(-20 * time.Minute))},
		}},
	}}
	api.mu.Unlock()

	h := newTestApp(t, api, true)
	h.waitReady(t)
	withReports(t, h)
	withDoctor(h.api)
	h.standby.status = `{"this":"mac-b","peer":"mac-a","main":"mac-b","thisRuns":true,"peerReachable":true,"peerRuns":false,"syncedAt":"2026-11-03 15:00:01 WIB"}`

	for name, body := range map[string]string{
		"herdr-core.json": `{"responsible":"/Users/example/.local/bin/herdr-core","checkedAt":1793776917038,"permissions":{"fullDiskAccess":"denied","screenRecording":"granted","accessibility":"granted"}}`,
		"node.json":       `{"responsible":"/opt/homebrew/bin/node","checkedAt":1793776917038,"permissions":{"fullDiskAccess":"granted","screenRecording":"denied","accessibility":"granted"}}`,
	} {
		if err := os.WriteFile(filepath.Join(h.privacy, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	cn := newFakeNode(t, "cn", "email")
	cn.mu.Lock()
	cn.identity = "a***@example.com"
	cn.devices = []cloud.Device{
		{ID: "d_old", Kind: "client", Platform: "mac", Name: "mac-b", Added: testNow.Add(-72 * time.Hour).UnixMilli()},
		{ID: "d_phone", Kind: "client", Platform: "ios", Name: "我的 iPhone", Added: testNow.Add(-30 * time.Hour).UnixMilli()},
	}
	cn.mu.Unlock()
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	h.waitUntil(t, "登录方式", func(appstate.Snapshot) bool { return len(h.a.cloud.methods) > 0 })
	h.a.cloud.email = "ann@example.com"
	h.a.sendCode()
	h.waitUntil(t, "验证码", func(appstate.Snapshot) bool { return h.a.cloud.flow != nil })
	h.a.cloud.code = "123456"
	h.a.finishCode()
	h.waitUntil(t, "登录", func(appstate.Snapshot) bool { return h.a.cloud.session != nil })

	h.a.selectSettings()
	h.waitUntil(t, "所有用户", func(appstate.Snapshot) bool { return h.a.cloudUsers.Shown() })

	for _, page := range []struct{ tab, name, title string }{
		{tabAppearance, "general", ""},
		{tabSkills, "skills", ""},
		{tabDevices, "devices", ""},
		{tabCloudUsers, "users", ""},
		{tabPermissions, "permissions", ""},
		{tabFeedback, "checkup", ""},
	} {
		if page.tab == tabCloudUsers && !h.a.cloudUsers.Shown() {
			continue
		}
		h.a.settingsTab = page.tab
		h.a.selectSettings()
		tt := ui.NewTester(h.a.settingsView, 1040, 900)
		for range 8 {
			tt.Frame()
		}
		if page.tab == tabSkills {
			mustClick(t, tt, "在用")
			tt.Frame()
		}
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				name := page.name + map[bool]string{false: "-light", true: "-dark"}[dark] + ".png"
				saveShot(t, tt, filepath.Join(dir, name))
			}
		}
		// The whole of 通用 in one picture ( 细节普查 第 5 批: its sections).
		if dir := os.Getenv("HEYA_SHOT"); dir != "" && page.tab == tabAppearance {
			full := ui.NewTester(h.a.settingsView, 1040, 2400)
			for range 8 {
				full.Frame()
			}
			saveShot(t, full, filepath.Join(dir, "general-full-light.png"))
		}
		if footer, ok := tt.Find("体检和反馈"); !ok || footer.Y < 780 {
			t.Fatalf("settings footer is not pinned to the bottom: %+v", footer)
		}
		tt.SetDark(false)
		tt.Frame()
		for _, label := range []string{"干活", "账号和设备", "偏好", "体检和反馈"} {
			mustLabel(t, tt, label)
		}
		switch page.tab {
		case tabAppearance:
			scrollTo(tt, "改快捷键")
			tt.Frame()
			mustLabel(t, tt, "快捷键")
			mustLabel(t, tt, "改快捷键")
		case tabFeedback:
			mustLabel(t, tt, "体检和反馈")
			mustLabel(t, tt, "工具箱")
			mustLabel(t, tt, "打开日志文件夹")
		case tabPermissions:
			mustLabel(t, tt, "重新读一次")
			mustLabel(t, tt, "没给")
		}
		if page.tab == tabAppearance || page.tab == tabFeedback {
			target := "改快捷键"
			if page.tab == tabFeedback {
				target = "反馈"
			}
			scrollTo(tt, target)
			tt.Frame()
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				for _, dark := range []bool{false, true} {
					tt.SetDark(dark)
					tt.Frame()
					saveShot(t, tt, filepath.Join(dir, page.name+"-bottom"+map[bool]string{false: "-light.png", true: "-dark.png"}[dark]))
				}
			}
		}
	}
}

func timePtr(t time.Time) *time.Time { return &t }

// All given, the banner says so with a check, not the amber ! it uses for
// what is missing or not read yet ( 实机).
func TestPermissionsBannerAllGivenHasACheck(t *testing.T) {
	h := newTestApp(t, seatsAPI(), true)
	h.waitReady(t)
	for _, c := range []struct {
		missing, unread int
		bang            bool
	}{{0, 0, false}, {1, 0, true}, {0, 1, true}} {
		tt := ui.NewTester(func(ctx *ui.Context) {
			kit.UsePalette(ctx)
			ui.Column(ctx).Fill().Padding(20).Children(func() { h.a.permissions.PermissionsBanner(ctx, c.missing, c.unread, testNow.Unix()) })
		}, 700, 120)
		tt.Frame()
		if hasText(tt, "!") != c.bang {
			t.Errorf("missing %d unread %d: ! shown = %v", c.missing, c.unread, !c.bang)
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" && !c.bang {
			saveShot(t, tt, filepath.Join(dir, "permissions-banner-all-given.png"))
		}
	}
}
