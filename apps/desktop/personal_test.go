package main

import (
	"context"
	"fmt"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"strings"
	"testing"
)

func TestPersonalGuideCanSkipAndShowsUnicodeLimit(t *testing.T) {
	a := &App{personal: personalForm{loaded: true, guide: true, habits: strings.Repeat("😀", 4001)}}
	tt := ui.NewTester(a.guidePersonal, 800, 900)
	tt.Frame()
	for _, text := range []string{"怎么称呼你", "我的做事习惯", "4001 / 4000 字"} {
		if !tt.HasText(text) {
			t.Fatalf("missing %s", text)
		}
	}
	mustClick(t, tt, "继续（未保存的项目跳过）")
	if a.personal.guide {
		t.Fatal("guide did not skip")
	}
}

// TestAdviceComesFromTheServer: the Mac reads no words for the button; the server's advice,
// set when the report has a line opening with 「要你定：」 under any configured name, is all it goes by.
func TestAdviceComesFromTheServer(t *testing.T) {
	for _, text := range []string{"要你定：继续？", "要老板决定：继续？", "需要小林决定：继续？"} {
		d := heyaapi.TaskDetail{Task: heyaapi.Task{Status: "idle", Decide: true}, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", Text: text}}}
		if askedToDecide(&d, 0) {
			t.Fatalf("words alone made the button: %s", text)
		}
		d.Task.Advice = true
		if !askedToDecide(&d, 0) || askedToDecide(&d, 1) {
			t.Fatalf("server advice or queue ignored: %s", text)
		}
	}
}

func TestPersonalManagedAndSpecificErrors(t *testing.T) {
	a := &App{personal: personalForm{loaded: true, managed: true, name: "朋友", failed: "habits-changed"}}
	tt := ui.NewTester(a.personalSettings, 800, 900)
	tt.Frame()
	for _, text := range []string{"这台电脑的称呼在私有配置里设", "习惯刚被改过，草稿已保留，请核对后再保存"} {
		if !tt.HasText(text) {
			t.Fatalf("missing %s", text)
		}
	}
	for _, code := range []string{"call-name-too-long", "call-name-invalid", "call-name-reserved", "habits-invalid", "habits-busy"} {
		a.personal.failed = code
		tt.Frame()
		if !tt.HasText(personalFailure(code)) {
			t.Fatalf("missing reason: %s", code)
		}
	}
}

func (api *testAPI) PersonalSettings(context.Context) (heyaapi.PersonalSettings, error) {
	api.mu.Lock()
	defer api.mu.Unlock()
	api.personalReads++
	return api.personalValue, nil
}
func (api *testAPI) SavePersonalSetting(_ context.Context, habits bool, value, base string) (heyaapi.PersonalSettings, error) {
	api.mu.Lock()
	defer api.mu.Unlock()
	api.personalBase = base
	if habits {
		if api.personalConflict {
			return heyaapi.PersonalSettings{}, &heyaapi.Error{Status: 409, Code: "habits-changed"}
		}
		api.personalValue.Text, api.personalValue.Base = value, "saved-base"
	} else {
		api.personalValue.CallName = value
	}
	api.personalRev++
	return api.personalValue, nil
}
func TestPersonalReloadsOnEntrySettingsRevisionAndConflict(t *testing.T) {
	api := &testAPI{personalValue: heyaapi.PersonalSettings{CallName: "朋友", Text: "old", Base: "old-base"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	a := h.a
	a.loadPersonal()
	if a.personal.habits != "old" {
		t.Fatal("initial load")
	}
	api.mu.Lock()
	api.personalValue.Text, api.personalValue.Base = "assistant addition", "new-base"
	api.mu.Unlock()
	a.selectSettings()
	if a.personal.habits != "assistant addition" {
		t.Fatal("entry did not reload")
	}
	api.mu.Lock()
	api.personalValue.Text = "settings addition"
	api.mu.Unlock()
	a.state.HandleFrame(a.context(), "settings", []byte(`{"rev":1}`))
	tt := ui.NewTester(a.personalSettings, 800, 900)
	tt.Frame()
	if a.personal.habits != "settings addition" {
		t.Fatal("settings frame did not reload")
	}
	a.personal.habits = "stale edit"
	api.mu.Lock()
	api.personalConflict = true
	api.personalValue.Text, api.personalValue.Base = "concurrent edit", "conflict-base"
	api.mu.Unlock()
	a.savePersonal(true)
	if a.personal.habits != "stale edit" || a.personal.base != "conflict-base" || a.personal.failed != "habits-changed" {
		t.Fatal("conflict did not reload", a.personal)
	}
	api.mu.Lock()
	base := api.personalBase
	api.personalConflict = false
	api.mu.Unlock()
	if base != "new-base" {
		t.Fatal("base lost", base)
	}
	a.personal.name = " 小明 "
	a.savePersonal(false)
	if a.personal.name != "小明" {
		t.Fatal("name not trimmed")
	}
}

func TestPersonalDraftSurvivesNameSaveAndSettingsRevision(t *testing.T) {
	api := &testAPI{personalValue: heyaapi.PersonalSettings{CallName: "朋友", Text: "old", Base: "old-base"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	a := h.a
	a.loadPersonal()
	a.personal.habits, a.personal.name = "draft", "新名"
	a.savePersonal(false)
	a.state.HandleFrame(a.context(), "settings", []byte(fmt.Sprintf(`{"rev":%d}`, api.personalRev)))
	tt := ui.NewTester(a.personalSettings, 800, 900)
	tt.Frame()
	if a.personal.habits != "draft" || !tt.HasText("称呼已保存") {
		t.Fatal("draft or saved notice lost", a.personal)
	}
	//  review: the habits save that follows must go through, not be taken for a change made elsewhere.
	a.savePersonal(true)
	if api.personalValue.Text != "draft" || a.personal.failed != "" {
		t.Fatal("habits save after the name save was refused", a.personal, api.personalValue)
	}
}

func TestPersonalExternalRevisionPreservesBothDraftsAndPromptsBeforeSave(t *testing.T) {
	api := &testAPI{personalValue: heyaapi.PersonalSettings{CallName: "old", Text: "old", Base: "old-base"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	a := h.a
	a.loadPersonal()
	a.personal.name, a.personal.habits = "name draft", "habit draft"
	api.personalValue = heyaapi.PersonalSettings{CallName: "external", Text: "external", Base: "new-base"}
	a.state.HandleFrame(a.context(), "settings", []byte(`{"rev":2}`))
	tt := ui.NewTester(a.personalSettings, 800, 900)
	tt.Frame()
	if a.personal.name != "name draft" || a.personal.habits != "habit draft" || a.personal.base != "new-base" || !tt.HasText("别处有更新，保存时会提示") {
		t.Fatal(a.personal)
	}
	a.savePersonal(true)
	if api.personalValue.Text != "external" || a.personal.failed != "habits-changed" {
		t.Fatal("save did not prompt", a.personal)
	}
	a.savePersonal(true)
	if api.personalValue.Text != "habit draft" || api.personalBase != "new-base" {
		t.Fatal("confirmed save failed")
	}
	a.loadPersonal() // An unrelated refresh must not erase a pending name conflict.
	a.savePersonal(false)
	if api.personalValue.CallName != "external" || a.personal.failed != "updated-confirm" {
		t.Fatal("name save did not prompt", a.personal)
	}
	a.savePersonal(false)
	if api.personalValue.CallName != "name draft" {
		t.Fatal("confirmed name save failed", a.personal)
	}
}

func TestPersonalNameDraftSurvivesHabitsSaveAndUnrelatedRevision(t *testing.T) {
	api := &testAPI{personalValue: heyaapi.PersonalSettings{CallName: "old name", Text: "old", Base: "old-base"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	a := h.a
	a.loadPersonal()
	a.personal.name, a.personal.habits = "name draft", "habit draft"
	a.savePersonal(true)
	a.state.HandleFrame(a.context(), "settings", []byte(fmt.Sprintf(`{"rev":%d}`, api.personalRev)))
	tt := ui.NewTester(a.personalSettings, 800, 900)
	tt.Frame()
	if a.personal.failed != "" || a.personal.nameBase != "old name" || !tt.HasText("习惯已保存") {
		t.Fatal("unrelated update marked conflict", a.personal)
	}
	a.loadPersonal()
	a.savePersonal(false)
	if api.personalValue.CallName != "name draft" || a.personal.failed != "" {
		t.Fatal("name draft did not save", a.personal)
	}
}
func (api *testAPI) ResetPersonalHabits(context.Context) (heyaapi.PersonalSettings, error) {
	api.mu.Lock()
	defer api.mu.Unlock()
	api.personalValue.Text, api.personalValue.Base, api.personalValue.HabitsError = "", "reset-base", ""
	api.personalRev++
	return api.personalValue, nil
}
func TestPersonalBrokenHabitsLeaveNameEditableAndCanReset(t *testing.T) {
	api := &testAPI{personalValue: heyaapi.PersonalSettings{CallName: "old", HabitsError: "habits-invalid"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	a := h.a
	a.loadPersonal()
	a.personal.name = "new"
	a.savePersonal(false)
	if api.personalValue.CallName != "new" {
		t.Fatal("name blocked by broken habits")
	}
	tt := ui.NewTester(a.personalSettings, 800, 900)
	tt.Frame()
	mustClick(t, tt, "清空重写")
	if a.personal.habitsInvalid || a.personal.base != "reset-base" {
		t.Fatal(a.personal)
	}
}
