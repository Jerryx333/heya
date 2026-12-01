package main

import (
	"context"
	"os"
	"heya/apps/desktop/internal/cloud"
	"path/filepath"
	"strings"
	"testing"

	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Heya 预览's Settings work as Heya's (// via): the shared daemon's settings can be changed, and its own appearance and language too.
func TestSettingsPreviewEditsLikeHeya(t *testing.T) {
	for _, preview := range []bool{false, true} {
		t.Run(map[bool]string{false: "regular", true: "preview"}[preview], func(t *testing.T) {
			t.Cleanup(flavor.SetPreviewForTest(preview))
			api := &testAPI{switchesValue: heyaapi.SettingsSwitches{Machine: "Test Mac"}}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.a.settingsTab = tabAppearance
			h.a.selectSettings()
			tt := ui.NewTester(h.a.settingsView, 1040, 2400)
			tt.Frame()
			if hasLabel(tt, "完整记录") {
				t.Fatal("full record is in settings")
			}
			if box, ok := tt.AccessByRole(ui.RoleSwitch, locales.SwitchesHandsoff()); !ok || box.Bounds.X+box.Bounds.W > settingsSideWidth+1+28+624 {
				t.Fatalf("form exceeds 624px: %+v", box)
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" && preview {
				saveShot(t, tt, filepath.Join(dir, "preview-general-light.png"))
			}
			control, ok := tt.AccessByRole(ui.RoleSwitch, locales.SwitchesHandsoff())
			if !ok || control.Disabled {
				t.Fatalf("shared setting: found=%v disabled=%v preview=%v", ok, control.Disabled, preview)
			}
			tt.ClickAt(control.Bounds.X+control.Bounds.W/2, control.Bounds.Y+control.Bounds.H/2)
			tt.Frame()
			if !h.a.switches.value.Handsoff {
				t.Fatal("the setting was not written")
			}
			mustClick(t, tt, "夜紫")
			if kit.Themes[kit.ActiveTheme()].Key != "orchestra" {
				t.Fatal("preview cannot change its own theme")
			}
			mustClick(t, tt, "English")
			if h.a.language != "en" {
				t.Fatal("preview cannot change its own language")
			}
		})
	}
}

func TestPreviewDeviceNameIsDistinct(t *testing.T) {
	restore := flavor.SetPreviewForTest(false)
	normal := deviceName()
	restore()
	t.Cleanup(flavor.SetPreviewForTest(true))
	preview := deviceName()
	if preview == normal || !strings.HasPrefix(preview, "Heya 预览 · ") || len([]rune(preview)) > 40 {
		t.Fatalf("preview device is not distinguishable: %q / %q", normal, preview)
	}
}

// Seed dialogs as if they were opened before Settings gained focus: Heya 预览 shows each with its action, as Heya
// does.
func TestSettingsPreviewShowsModals(t *testing.T) {
	for _, name := range []string{"cloud", "provider", "skill-detail", "skill-confirm", "feedback", "crash", "question", "team", "merge"} {
		for _, preview := range []bool{false, true} {
			t.Run(name+map[bool]string{false: "/regular", true: "/preview"}[preview], func(t *testing.T) {
				t.Cleanup(flavor.SetPreviewForTest(preview))
				d := skillFixture()
				d.plan.Confirm = []string{"scripts"}
				h, page := readySkills(t, d)
				h.a.settingsTab = tabAppearance
				h.a.selectSettings()
				label := ""
				switch name {
				case "question":
					h.a.showQuestion(kit.Question{Title: "Test question", Yes: "Test confirm", Answer: func(bool) {}})
					label = "Test confirm"
				case "team":
					h.a.teamForm = teamForm{open: true, text: "Test rule"}
					label = locales.TeamRuleGenerate()
				case "merge":
					h.a.cloud = newCloudStateFor(nil, &cloud.MemoryBlob{}, "cn")
					h.a.cloud.merge = &cloud.MergeOffer{}
					h.a.cloud.mergeOpen = true
					label = locales.CloudMergeYes()
				case "cloud":
					h.a.cloud = newCloudStateFor(nil, &cloud.MemoryBlob{}, "cn")
					h.a.cloud.allow = &heyaapi.CloudPending{Device: "test-device", Name: "Test Mac"}
					h.a.cloud.allowOpen = true
					label = locales.CloudNotMine()
				case "provider":
					h.a.settingsTab = tabAIs
					h.a.aiAdd = aiAddForm{open: true, loaded: true, custom: true, name: "Test", anthropic: "https://example.com", key: "fake", claude: true}
					label = "试一下并添加"
				case "skill-detail":
					h.a.settingsTab = tabSkills
					openSkill(t, page, "text")
					label = locales.SkillsInstallLabel("text")
				case "skill-confirm":
					h.a.settingsTab = tabSkills
					h.a.state.PlanSkill(context.Background(), heyaapi.SkillPlanRequest{From: &heyaapi.SkillSource{Store: "text"}})
					label = locales.SkillsConfirmInstall()
				case "feedback":
					withReports(t, h)
					h.a.checkup.PreviewFeedback("Example feedback")
					label = locales.ReportSend()
				case "crash":
					withReports(t, h)
					h.a.crashOffer, h.a.crashOfferOpen = []string{"example"}, true
					label = locales.ReportSend()
				}
				tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.settingsModals(c) }, 1040, 900)
				tt.Frame()
				_, found := tt.AccessByRole(ui.RoleButton, label)
				if !found {
					t.Fatalf("dialog %s lost %q (preview=%v): %v", name, label, preview, tt.Texts())
				}
			})
		}
	}
}
