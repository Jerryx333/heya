package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Exercise rendered buttons and keyboard input, including conflicting danger/Return flags.
func TestQuestionVariants(t *testing.T) {
	for _, tc := range []struct {
		name string
		q    kit.Question
	}{
		{"close-task", kit.Question{Title: locales.TasksCloseTitle(), Message: locales.TasksCloseQuestion(), Detail: locales.TasksCloseDetail(), Yes: locales.TasksClose(), ReturnYes: true}},
		{"delete-rule", kit.Question{Title: locales.TeamDeleteTitle(), Message: locales.TeamDeleteQuestion("调研"), Yes: locales.TeamDeleteButton(), Danger: true, ReturnYes: true}},
		{"metered", kit.Question{Title: locales.TaskMeteredTitle(), Message: locales.TaskOptionsMetered(), Yes: locales.CommonContinue(), ReturnYes: true}},
		{"ordinary-cancel", kit.Question{Message: "Fallback title", Yes: "Continue"}},
	} {
		for _, dark := range []bool{false, true} {
			t.Run(tc.name+map[bool]string{false: "-light", true: "-dark"}[dark], func(t *testing.T) {
				a := &App{}
				answered, answer := false, false
				q := tc.q
				q.Answer = func(yes bool) { answered, answer = true, yes }
				a.showQuestion(q)
				tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.questionModal(c) }, 900, 600)
				tt.SetDark(dark)
				tt.Frame()
				tt.Frame()
				wantYes := q.ReturnYes && !q.Danger
				focus := locales.CommonCancel()
				if wantYes {
					focus = q.Yes
				}
				info, ok := tt.AccessByRole(ui.RoleButton, focus)
				if !ok || !info.Focused {
					t.Fatalf("focus on %q: %+v", focus, info)
				}
				title := q.Title
				if title == "" {
					title = q.Message
				}
				mustLabel(t, tt, title)
				button, ok := tt.AccessByRole(ui.RoleButton, q.Yes)
				if !ok {
					t.Fatal("action missing")
				}
				p := kit.Colors(dark)
				want := p.Accent
				if q.Danger {
					want = p.Danger
				}
				// Sample the solid interior away from text, rounded corners and focus ring.
				pixel := tt.Image().RGBAAt(int(button.Bounds.X+7), int(button.Bounds.Y+button.Bounds.H/2))
				if pixel.R != want.R || pixel.G != want.G || pixel.B != want.B {
					t.Fatalf("button pixel %v, want %v", pixel, want)
				}
				if dir := os.Getenv("HEYA_SHOT"); dir != "" {
					saveShot(t, tt, filepath.Join(dir, tc.name+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
				}
				tt.Key(0, ui.KeyEnter)
				tt.Frame()
				if !answered || answer != wantYes {
					t.Fatalf("Return: answered=%v yes=%v want=%v", answered, answer, wantYes)
				}
			})
		}
	}
}

func TestDangerQuestionLocalized(t *testing.T) {
	for _, outer := range []bool{false, true} {
		a := &App{}
		answered, answer := false, false
		a.showQuestion(kit.Question{Danger: outer, ReturnYes: true, Text: func() kit.Question {
			return kit.Question{Danger: !outer, Title: locales.MainUnpair(), Message: locales.MainUnpairQuestion(), Yes: locales.MainUnpair()}
		}, Answer: func(yes bool) { answered, answer = true, yes }})
		tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.questionModal(c) }, 900, 600)
		tt.Frame()
		tt.Frame()
		info, ok := tt.AccessByRole(ui.RoleButton, locales.CommonCancel())
		if !ok || !info.Focused {
			t.Fatal("localized danger did not focus Cancel")
		}
		tt.Key(0, ui.KeyEnter)
		tt.Frame()
		if !answered || answer {
			t.Fatal("localized danger accepted Return")
		}
	}
}

// The actual close-task command still closes the task after the dialog receives Return.
func TestCloseTaskReturnClosesTask(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.confirm = func(title, message, detail, yes string) bool {
		accepted := false
		h.a.showQuestion(kit.Question{Title: title, Message: message, Detail: detail, Yes: yes, ReturnYes: true,
			Answer: func(yes bool) { accepted = yes }})
		tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.questionModal(c) }, 900, 600)
		tt.Frame()
		tt.Frame()
		tt.Key(0, ui.KeyEnter)
		tt.Frame()
		return accepted
	}
	h.a.confirmClose(7, 0)
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.closedTasks) != 1 || api.closedTasks[0] != 7 {
		t.Fatalf("closed tasks: %v", api.closedTasks)
	}
}
