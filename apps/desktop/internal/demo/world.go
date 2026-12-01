//go:build js && wasm

package demo

import (
	"fmt"
	"sort"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// world is everything the demo's heya knows. Only the Server changes it,
// under its lock; reads are projections of it, so what the lists say and
// what the stream says never disagree.
type world struct {
	personal heyaapi.PersonalSettings
	switches heyaapi.SettingsSwitches
	agents   *heyaapi.AgentsPage
	// seatModels are the model and tier the Agent page wrote, kept in memory only.
	seatModels map[string]seatModel
	version    int64
	tasks      map[int64]*task
	nextID     int64
	cards      []*card
	events     []heyaapi.Event
	fresh      []frame // events made since the last push
	files      map[string]string
	digests    []heyaapi.HighlightItem
	alerts     []heyaapi.HighlightItem
	records    []heyaapi.HighlightItem
	circle     *circle
	pausedAt   time.Time
	clock      func() time.Time
}

// seatModel is one seat's model and tier as the demo's Agent page set them.
type seatModel struct {
	model, effort string
}

// task is one task and its story: beats run in time, each for the turn it
// was planned in. The visitor stopping, writing to or reopening it starts a
// new turn, and the beats of the old one are dropped, so a story never
// writes over what the visitor did.
type task struct {
	t        heyaapi.Task
	timeline []heyaapi.TaskTimelineEntry
	turn     int
	beats    []beat
	outputs  []heyaapi.Output
	seen     string
}

type beat struct {
	at   time.Time
	turn int
	do   func(w *world, t *task, now time.Time)
}

// card is a question waiting on the visitor; answering it plays then.
type card struct {
	item heyaapi.PendingItem
	task int64
	then func(w *world, t *task, now time.Time, answer string)
}

func (w *world) add(t *task) {
	w.tasks[t.t.ID] = t
	if t.t.ID >= w.nextID {
		w.nextID = t.t.ID + 1
	}
}

// after plans do for t's current turn, d from now.
func (t *task) after(now time.Time, d time.Duration, do func(w *world, t *task, now time.Time)) {
	t.beats = append(t.beats, beat{at: now.Add(d), turn: t.turn, do: do})
}

// newTurn ends the story so far: what was planned for it no longer happens.
func (t *task) newTurn() { t.turn++; t.beats = nil }

// tick runs every beat that is due; true when one ran.
func (w *world) tick(now time.Time) bool {
	ran := false
	ids := make([]int64, 0, len(w.tasks))
	for id := range w.tasks {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		t := w.tasks[id]
		for {
			i := t.due(now)
			if i < 0 {
				break
			}
			b := t.beats[i]
			t.beats = append(t.beats[:i], t.beats[i+1:]...)
			if b.turn != t.turn {
				continue
			}
			b.do(w, t, now)
			ran = true
		}
	}
	return ran
}

func (t *task) due(now time.Time) int {
	best := -1
	for i, b := range t.beats {
		if !b.at.After(now) && (best < 0 || b.at.Before(t.beats[best].at)) {
			best = i
		}
	}
	return best
}

// shift moves every beat on by the time the page was hidden.
func (w *world) shift(now time.Time) {
	if w.pausedAt.IsZero() {
		return
	}
	d := now.Sub(w.pausedAt)
	for _, t := range w.tasks {
		for i := range t.beats {
			t.beats[i].at = t.beats[i].at.Add(d)
		}
	}
}

// --- projections ---

func (w *world) list() heyaapi.TaskList {
	out := heyaapi.TaskList{Tasks: []heyaapi.Task{}}
	for _, t := range w.tasks {
		v := t.view()
		if v.Plan != nil {
			v.Plan = &heyaapi.TaskPlan{Done: v.Plan.Done, Total: v.Plan.Total}
		}
		out.Tasks = append(out.Tasks, v)
	}
	sort.Slice(out.Tasks, func(i, j int) bool { return out.Tasks[i].ID > out.Tasks[j].ID })
	return out
}

// view is the task as heya presents it (taskPresentation in src/channels/app/tasks.ts).
func (t *task) view() heyaapi.Task {
	v := t.t
	switch {
	case v.Status == "stopped" || v.Status == "closed":
		v.DisplayState = "done"
	case v.Status == "idle":
		v.DisplayState = "done"
	default:
		v.DisplayState = "working"
	}
	v.Unseen = v.Status == "idle" && v.LatestReport != "" && v.LatestReport != t.seen
	if v.Status != "running" {
		v.Step = nil
	}
	return v
}

func (w *world) detail(id int64) (heyaapi.TaskDetail, bool) {
	t, ok := w.tasks[id]
	if !ok {
		return heyaapi.TaskDetail{}, false
	}
	tl := append([]heyaapi.TaskTimelineEntry{}, t.timeline...)
	return heyaapi.TaskDetail{Task: t.view(), Timeline: tl}, true
}

func (w *world) pending() heyaapi.PendingList {
	out := heyaapi.PendingList{Items: []heyaapi.PendingItem{}}
	for _, c := range w.cards {
		out.Items = append(out.Items, c.item)
	}
	return out
}

func (w *world) outputs() []heyaapi.Output {
	out := []heyaapi.Output{}
	for _, t := range w.tasks {
		out = append(out, t.outputs...)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out
}

func (w *world) frames() []frame {
	return []frame{
		{name: "tasks", data: mustJSON(w.list())},
		{name: "pending", data: mustJSON(map[string]int{"count": len(w.cards)})},
	}
}

func (w *world) lastEvent() int64 {
	if len(w.events) == 0 {
		return 0
	}
	return w.events[len(w.events)-1].ID
}

func (w *world) takeEvents() []frame {
	out := w.fresh
	w.fresh = nil
	return out
}

// event adds one to the conversation and to the next push.
func (w *world) event(e heyaapi.Event) heyaapi.Event {
	e.ID = w.lastEvent() + 1
	w.events = append(w.events, e)
	w.fresh = append(w.fresh, frame{name: "event", id: e.ID, data: mustJSON(e)})
	return e
}

// --- what happens to a task ---

func ms(t time.Time) int64 { return t.UnixMilli() }

func (t *task) say(now time.Time, kind, text string) {
	t.timeline = append(t.timeline, heyaapi.TaskTimelineEntry{Kind: kind, At: ms(now), Text: text, ID: int64(len(t.timeline) + 1)})
}

func (t *task) step(now time.Time, summary string) {
	t.t.Step = &heyaapi.TaskStep{Summary: summary, At: ms(now)}
}

func (t *task) tick(n int) {
	if t.t.Plan == nil {
		return
	}
	for i := range t.t.Plan.Steps {
		if i < n {
			t.t.Plan.Steps[i].Done = true
		}
	}
	t.t.Plan.Done = min(n, t.t.Plan.Total)
}

func (t *task) plan(steps ...string) {
	p := &heyaapi.TaskPlan{Total: len(steps)}
	for _, s := range steps {
		p.Steps = append(p.Steps, heyaapi.PlanStep{Text: s})
	}
	t.t.Plan = p
}

// report ends the turn: the task is idle with an unseen report.
func (t *task) report(now time.Time, text string, outputs int) {
	ref := fmt.Sprintf("r%d-%d", t.t.ID, len(t.timeline)+1)
	t.timeline = append(t.timeline, heyaapi.TaskTimelineEntry{Kind: "report", At: ms(now), Text: text, ID: int64(len(t.timeline) + 1), Ref: ref, Outputs: outputs})
	t.t.Status = "idle"
	t.t.LatestReport = ref
	t.t.ReportedAt = ms(now)
	t.t.Step = nil
}

func (t *task) output(now time.Time, path, title string) {
	size := int64(len(path) * 100)
	at := ms(now)
	name := path[len(dirOf(path))+1:]
	t.outputs = append(t.outputs, heyaapi.Output{Task: t.t.ID, Title: t.t.Title, Ref: t.t.LatestReport, At: at, Path: path, Name: name, Size: &size, ModifiedAt: &at})
	_ = title
}

func dirOf(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			return p[:i]
		}
	}
	return ""
}
