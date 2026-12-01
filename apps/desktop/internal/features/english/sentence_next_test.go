package english

import (
	"context"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Exercise both the next sentence and the final sentence's completion page.
func TestSentenceWithoutVisibleMemoryAdvances(t *testing.T) {
	for _, kind := range []string{"missing", "invalid", "disabled"} {
		for _, count := range []int{1, 2} {
			t.Run(fmt.Sprintf("%s/%d", kind, count), func(t *testing.T) {
				item := julebuItem()
				switch kind {
				case "missing":
					item.Memory = nil
				case "invalid":
					item.Memory.Blocks[0] = "wrong"
				}
				m := sentenceNextModel(item, count)
				m.Settings.ShowMemory = kind != "disabled"
				p := &page{m: m}
				tt := ui.NewTester(func(c *ui.Context) { p.View(c, warmDark()) }, 420, 700)
				// Hold jobs so the green answer can be checked before the timer runs.
				var jobs []func()
				m.fc.Run = func(fn func()) { jobs = append(jobs, fn) }
				typeText(m, item.Text)
				tt.Frame()
				tt.Frame()
				if !m.Settled || m.Index != 0 || m.Phase != Typing {
					t.Fatal("answer did not wait for the settlement timer")
				}
				if tt.HasText("空格 / 回车 下一句") {
					t.Fatal("manual continuation shown without a visible memory card")
				}
				for len(jobs) > 0 {
					fn := jobs[0]
					jobs = jobs[1:]
					fn()
				}
				assertSentenceAdvanced(t, m, count)
			})
		}
	}
}

func sentenceNextModel(item Item, count int) *Model {
	m := quiet(serve(`{}`), nil)
	items := []Item{item}
	if count == 2 {
		other := julebuItem()
		other.ID = "next"
		items = append(items, other)
	}
	m.begin(items, ModeSentence, 0)
	m.Phase = Typing
	return m
}

func assertSentenceAdvanced(t *testing.T, m *Model, count int) {
	t.Helper()
	if count == 1 {
		if m.Phase != Done || m.Result == nil || m.Result.Accuracy != 100 {
			t.Fatalf("final sentence did not finish correctly: phase=%v result=%+v", m.Phase, m.Result)
		}
	} else if m.Phase != Typing || m.Index != 1 || m.Settled || m.Combo != 1 {
		t.Fatalf("did not advance exactly one sentence: phase=%v index=%d settled=%v combo=%d", m.Phase, m.Index, m.Settled, m.Combo)
	}
}

func TestSentenceMemoryContinueControls(t *testing.T) {
	for _, locale := range []string{"zh-Hans", "en"} {
		for _, next := range []string{"space", "return", "click"} {
			for _, count := range []int{1, 2} {
				t.Run(fmt.Sprintf("%s/%s/%d", locale, next, count), func(t *testing.T) {
					if locale == "en" {
						englishLocale(t)
					}
					m := sentenceNextModel(julebuItem(), count)
					p := &page{m: m, focus: true}
					tt := ui.NewTester(func(c *ui.Context) { p.View(c, warmDark()) }, 420, 700)
					tt.SetLocale(locale)
					tt.Frame()
					tt.Frame()
					label := "空格 / 回车 下一句"
					if locale == "en" {
						label = "Space / Return: next sentence"
					}
					if tt.HasText(label) {
						t.Fatal("continuation shown before answering")
					}
					// The fake runner executes the entire real settle timer here.
					typeText(m, julebuItem().Text)
					tt.Frame()
					tt.Frame()
					if m.Phase != Typing || !m.Settled || m.Index != 0 {
						t.Fatal("visible memory card did not hold the sentence")
					}
					if r, ok := tt.Find(label); !ok || r.H < 10 || r.Y+r.H > 700 {
						t.Fatalf("continuation is not visible: %+v", r)
					}
					if next == "click" && count == 2 {
						sentenceNextShot(t, tt, locale)
					}
					switch next {
					case "space":
						tt.Key(0, ui.KeySpace)
					case "return":
						tt.Key(0, ui.KeyEnter)
					case "click":
						if err := tt.Click(label); err != nil {
							t.Fatal(err)
						}
					}
					tt.Frame()
					assertSentenceAdvanced(t, m, count)
					if tt.HasText(label) {
						t.Fatal("continuation remained on the next screen")
					}
				})
			}
		}
	}
}

func TestSentenceAutoAdvanceWaitsForReading(t *testing.T) {
	item := julebuItem()
	item.Memory = nil
	m := sentenceNextModel(item, 2)
	m.Settings.AutoRead = true
	reads := 0
	m.Voice.play = func(context.Context, string) error {
		reads++
		if reads == 1 && (m.Index != 0 || !m.Settled) {
			t.Fatal("advanced before reading the completed sentence")
		}
		return nil
	}
	typeText(m, item.Text)
	if reads == 0 {
		t.Fatal("completed sentence was not read")
	}
	assertSentenceAdvanced(t, m, 2)
}

func TestSentenceManualContinueInvalidatesTimer(t *testing.T) {
	for _, memory := range []bool{false, true} {
		m := sentenceNextModel(julebuItem(), 2)
		m.Settings.ShowMemory = memory
		var jobs []func()
		m.fc.Run = func(fn func()) { jobs = append(jobs, fn) }
		typeText(m, julebuItem().Text)
		m.Submit()
		assertSentenceAdvanced(t, m, 2)
		// An old reading/timer cannot skip the new sentence after an early Return.
		for len(jobs) > 0 {
			fn := jobs[0]
			jobs = jobs[1:]
			fn()
		}
		assertSentenceAdvanced(t, m, 2)
	}
}

func sentenceNextShot(t *testing.T, tt *ui.Tester, locale string) {
	t.Helper()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		tt.Advance(time.Second)
		f, err := os.Create(filepath.Join(dir, "english-sentence-next-"+locale+".png"))
		if err != nil {
			t.Fatal(err)
		}
		err = png.Encode(f, tt.Image())
		closeErr := f.Close()
		if err != nil {
			t.Fatal(err)
		}
		if closeErr != nil {
			t.Fatal(closeErr)
		}
	}
}
