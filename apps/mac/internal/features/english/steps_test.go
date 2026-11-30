package english

import (
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/egoist/mygo/ui"
)

func stepItems() []Item {
	return []Item{
		{ID: "a", Text: "Please check it first", Zh: "请先检查一下", Steps: []Step{{Text: "check", Kind: "word", Zh: "检查"}, {Text: "check it", Kind: "phrase", Zh: "检查一下"}}},
		{ID: "b", Text: "Thanks", Zh: "谢谢"},
		{ID: "c", Text: "When you get there, call me first.", Zh: "到了先给我打电话。", Halves: []Step{{Text: "When you get there,", Zh: "到了"}, {Text: "call me first.", Zh: "先给我打电话"}}},
	}
}

func boxTexts(b []StepBox) (out []string) {
	for _, x := range b {
		out = append(out, x.Name())
	}
	return out
}

func boxStates(b []StepBox) (out []BoxState) {
	for _, x := range b {
		out = append(out, x.State)
	}
	return out
}

// Where the round is, as the step row and the bar one part per sentence show it.
func TestStepBoxesAndFills(t *testing.T) {
	round := Round(stepItems(), ModeWord) // word phrase sentence | sentence | half half
	eq := func(got, want any) {
		t.Helper()
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	eq(boxTexts(Boxes(round, 1, false)), []string{"单词", "短语", "整句"})
	eq(boxStates(Boxes(round, 1, false)), []BoxState{BoxDone, BoxNow, BoxAhead})
	eq(boxStates(Boxes(round, 1, true)), []BoxState{BoxDone, BoxDone, BoxAhead})
	eq(Boxes(round, 3, false), []StepBox{{Kind: BoxSentence, State: BoxNow}})
	eq(boxTexts(Boxes(round, 5, false)), []string{"前半句", "后半句"})
	eq(boxStates(Boxes(round, 5, false)), []BoxState{BoxDone, BoxNow})
	eq(len(Boxes(round, 99, false)), 0)
	eq(len(Boxes(nil, 0, false)), 0)

	eq(Fills(round, 0, false), []float32{0, 0, 0})
	eq(Fills(round, 1, false), []float32{float32(1) / 3, 0, 0})
	eq(Fills(round, 4, true), []float32{1, 1, 0.5})
	eq(len(Fills(nil, 0, false)), 0)

	only := Round(stepItems(), ModeSentence)
	eq(boxTexts(Boxes(only, 0, false)), []string{"整句"})
	eq(boxTexts(Boxes(only, 2, false)), []string{"前半句", "后半句"})
	eq(Fills(only, 1, false), []float32{1, 0, 0})
}

// TestStepShots: HEYA_SHOT=<目录> writes the step row and the split card  in the column, light and dark.
func TestStepShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	items := append(stepItems(), Item{ID: "d", Text: "She usually drinks hot coffee in the morning", Zh: "她通常早上喝热咖啡", Steps: []Step{
		{Text: "usually", Kind: "word", Zh: "通常"}, {Text: "drinks", Kind: "word", Zh: "喝"}, {Text: "coffee", Kind: "word", Zh: "咖啡"},
		{Text: "morning", Kind: "word", Zh: "早上"}, {Text: "hot coffee", Kind: "phrase", Zh: "热咖啡"}, {Text: "in the morning", Kind: "phrase", Zh: "在早上"}}})
	_, p, light := widePage()
	shot := func(name string, mode Mode, at, w int, dark, help bool) {
		m := quiet(serve(`{}`), nil)
		m.begin(items, mode, 0)
		m.Phase = Typing
		m.Settings.HideSplitHelp = !help
		m.show(at, false)
		p.m = m
		col := light
		if dark {
			col = warmDark()
		}
		tt := ui.NewTesterWith(func(c *ui.Context) {
			ui.Column(c).Fill().Background(col.Ground).Children(func() { p.View(c, col) })
		}, w, 560, ui.TesterOptions{Dark: dark})
		tt.Frame()
		tt.Frame()
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	shot("mac-first-help.png", ModeWord, 0, 420, false, true)
	shot("mac-phrase.png", ModeWord, 1, 420, false, false)
	shot("mac-sentence.png", ModeWord, 2, 420, false, false)
	shot("mac-halves.png", ModeWord, 5, 420, false, false)
	shot("mac-many.png", ModeWord, 10, 420, false, false)
	shot("mac-one-step.png", ModeWord, 3, 420, false, false)
	shot("mac-sentence-mode.png", ModeSentence, 0, 420, false, true)
	shot("mac-dark.png", ModeWord, 1, 420, true, true)
}
