package english

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"heya/apps/desktop/internal/features"

	"github.com/egoist/mygo/ui"
)

// Phase is where the page is.
type Phase int

const (
	Entry Phase = iota
	Loading
	Typing
	Done
	Empty // nothing split into steps on the Mac yet
	Failed
	Outdated // the service speaks a newer format than this Heya
)

// Result is what a finished round shows (example.invalid's PracticeCompletionModal).
type Result struct {
	Accuracy, FirstTry, Screens, Seconds, Sentences, Streak int
	QuoteEn, QuoteZh                                        string
}

// Model is the practice (brought example.invalid's feel): an entry card
// (free practice at a level, carrying on where the last round
// stopped here or on the iPhone), groups of lesson sentences typed
// from their Chinese one slot per word, and a card when a round is done. A
// slot is checked as soon as it fills; a screen typed right turns green,
// plays the streak's note, is read once more and the next comes by itself.
// Everything but the jobs runs on the main thread.
type Model struct {
	Store StoreState
	BuildState
	Throws throws // 扔东西
	fc     features.Context
	now    func() time.Time
	bg     context.Context

	// Pace is how long the green stays before it is read again, and after
	// reading before the next screen (example.invalid's 300 / 500 ms).
	Settle, After   time.Duration
	Voice           *voice
	Sound           *sounds
	Settings        Settings
	settingsFile    string
	voiceStatus     *voiceStatus
	voiceCheck      int
	voiceChecking   bool // a voice refresh request is in flight
	voiceCheckAgain bool // a refresh was triggered during that flight; run one more after it ends

	Circle                      *CircleView
	CircleError, CircleSaving   bool
	CircleName, CircleSaveError string
	CircleNameDraft             string // the entry prompt's name, prefilled once
	circleDraftFilled           bool
	circleStop                  context.CancelFunc
	circleEpoch                 int
	pinged                      time.Time // last 正在练 ping (see ping)
	Phase                       Phase
	Failure                     error
	Today                       *Today
	Session                     *Session
	Mode                        Mode // the level chosen on the entry card
	Packs                       []Pack
	Courses                     []Course
	Current                     string
	CatalogLoaded               bool
	roundPack                   string
	roundFrom, roundCount       int
	LessonDone                  bool
	loaded                      bool
	// The first entry card's wait (EntryReady): which parts have answered.
	entryIn, circleIn, buildsIn, entryShown bool
	holdUntil                               time.Time

	RoundMode Mode
	Items     []Item
	Questions []Question
	Index     int
	Slots     Slots
	Combo     int
	Settled   bool // typed right; a visible sentence memory card waits for continuation
	HintShown bool
	// Counters the page watches for its sparks and shakes.
	Keys, Wrongs, Rights int
	lastSparkKey         time.Time
	keyBursts            []keySparkBurst
	sparkOrigins         map[int]keySparkPoint
	sparkLines           map[int]ui.Rect
	lastShockCombo       int
	WrongAt, RightAt     time.Time
	// 打字小猫: the paw the last key tapped with, when, which paw tapped before, each paw's tap (where it
	// set out from, where it landed, when), and the keycaps of the last keys typed (newest last, at most catKeycapsMax).
	CatPaw    CatPaw
	CatAt     time.Time
	CatKeys   []CatKeycap
	catLast   CatPaw
	catArms   [2]catArm
	Result    *Result
	SaveError string
	saveErr   error
	turn      int
	// roundEpoch is bumped by Home/Close and each new Start: a late answer
	// from a discarded round is ignored, so going home can't be undone by it.
	roundEpoch      int
	missed          map[int]bool
	done            map[int]bool // screens typed right (这句怎么记 counts them)
	roundStarted    time.Time
	sentenceStarted time.Time
	// live is the turn still allowed to read aloud: a later screen, the ✕
	// or the page leaving moves it on, so a job waiting to read gives up.
	// Kept apart from turn as the jobs read it off the main thread.
	live atomic.Int64
	// visible: the page is on screen; nothing reads aloud while it's away.
	visible bool
	// firstScreen is where this round was started or carried on from: only
	// what's typed from there is counted on the done card.
	firstScreen int
	// recorded: the sentences already noted this round.
	recorded map[string]bool

	// Calls to the Mac go one after another.
	mu   sync.Mutex
	jobs []func()
	busy bool
}

func NewModel(fc features.Context, now func() time.Time) *Model {
	if now == nil {
		now = time.Now
	}
	m := &Model{fc: fc, now: now, bg: context.Background(), Settle: 300 * time.Millisecond, After: 500 * time.Millisecond,
		Voice: newVoice(fc.Get), Sound: &sounds{}, Mode: ModeWord, HintShown: false, missed: map[int]bool{}, done: map[int]bool{}, visible: true}
	m.Settings = DefaultSettings()
	m.BuildCount = 10
	return m
}

// UseSettings reads the settings kept in file ("" keeps the defaults) and
// keeps every change there.
func (m *Model) UseSettings(file string) {
	m.settingsFile = file
	m.Settings = LoadSettings(file)
}

// SetSettings changes them and keeps them.
func (m *Model) SetSettings(s Settings) {
	m.Settings = s
	s.Save(m.settingsFile)
}

func (m *Model) Turn() int { return m.turn }

// Question is the screen being typed.
func (m *Model) Question() *Question {
	if m.Index < 0 || m.Index >= len(m.Questions) {
		return nil
	}
	return &m.Questions[m.Index]
}

// SentenceNumber and SentenceCount are 第 N/M 句.
func (m *Model) SentenceNumber() int {
	if q := m.Question(); q != nil {
		return q.Sentence + 1
	}
	return 1
}
func (m *Model) SentenceCount() int { return len(m.Items) }

// Progress is how much of the round's screens is done, 0–1.
func (m *Model) Progress() float32 {
	if len(m.Questions) == 0 {
		return 0
	}
	done := m.Index
	if m.Settled {
		done++
	}
	return float32(done) / float32(len(m.Questions))
}

// enqueue runs job off the main thread after the ones before it.
func (m *Model) enqueue(job func()) {
	m.mu.Lock()
	m.jobs = append(m.jobs, job)
	if m.busy {
		m.mu.Unlock()
		return
	}
	m.busy = true
	m.mu.Unlock()
	m.fc.Run(func() {
		for {
			m.mu.Lock()
			if len(m.jobs) == 0 {
				m.busy = false
				m.mu.Unlock()
				return
			}
			next := m.jobs[0]
			m.jobs = m.jobs[1:]
			m.mu.Unlock()
			next()
		}
	})
}

// Start fetches the selected lesson's latest position before each round.
func (m *Model) Start(mode Mode) { m.startLesson(mode, false) }
func (m *Model) Resume()         { m.Start(m.Mode) }
func (m *Model) Restart()        { m.startLesson(m.Mode, true) }

func (m *Model) batch(data []byte, err error, mode Mode, at int) {
	if err != nil {
		m.Phase, m.Failure = Failed, err
		return
	}
	b, err := decodeBatch(data)
	if err != nil {
		m.Phase, m.Failure = Failed, features.ErrBadAnswer
		return
	}
	if b.Version > knownVersion {
		m.Phase = Outdated
		return
	}
	if b.Today != nil {
		m.Today = b.Today
	}
	m.Mode = mode
	m.begin(b.Items, mode, at)
}

func (m *Model) begin(items []Item, mode Mode, at int) {
	m.pinged = time.Time{} // a new round's first key says 正在练 at once (the last round's end said it stopped)
	var keep []Item
	for _, it := range items {
		if len(Words(it.Text)) > 0 {
			keep = append(keep, it)
		}
	}
	qs := Round(keep, mode, m.Settings.Stages)
	if len(qs) == 0 {
		m.Phase = Empty
		return
	}
	m.Items, m.Questions, m.RoundMode = keep, qs, mode
	m.Combo, m.missed, m.done, m.recorded, m.Result, m.SaveError = 0, map[int]bool{}, map[int]bool{}, map[string]bool{}, nil, ""
	m.roundStarted, m.Phase = m.now(), Typing
	// The typing cat starts the round with its paws at rest and no keycaps.
	m.CatAt, m.catArms, m.CatKeys = time.Time{}, [2]catArm{}, nil
	m.sentenceStarted = m.now() // carried on from the middle of a sentence: its time starts here
	m.firstScreen = min(max(0, at), len(qs)-1)
	m.prepare()
	m.show(m.firstScreen, true)
}

// prepare asks the Mac to make the round's audio first; never waited for.
func (m *Model) prepare() {
	var texts []string
	for _, q := range m.Questions {
		texts = append(texts, q.Step.Text)
	}
	body, _ := json.Marshal(map[string]any{"texts": texts, "rate": m.Settings.Rate})
	m.fc.Run(func() { _, _ = m.fc.Post(m.bg, "/api/audio/prepare", body) })
}

// bump moves the turn on: jobs of the screen before neither read nor move.
func (m *Model) bump() {
	m.turn++
	m.live.Store(int64(m.turn))
}

func (m *Model) show(i int, read bool) {
	m.Voice.Stop()
	m.Index, m.Settled, m.HintShown = i, false, false
	m.bump()
	q := m.Question()
	m.Slots = NewSlots(q.Step.Text)
	m.lastSparkKey, m.keyBursts = time.Time{}, nil
	m.sparkOrigins, m.sparkLines = nil, nil
	if q.Position == 1 {
		m.sentenceStarted = m.now()
	}
	if i+1 < len(m.Questions) {
		m.Voice.Preload(m.Questions[i+1].Step.Text, m.Settings.Rate)
	}
	m.saveSession(false)
	if read && m.Settings.AutoRead {
		m.Read()
	}
}

// Type, Space, Delete and Select are the keys and clicks on the slots.
func (m *Model) Type(r rune) { m.edit(func(s *Slots) { s.Type(r) }, strings.ToLower(string(r)), true) }
func (m *Model) Space() {
	if m.Phase == Typing && m.Settled {
		m.Skip()
		return
	}
	m.edit(func(s *Slots) { s.Space() }, "space", false)
}
func (m *Model) Submit() {
	if m.Phase == Typing && m.Settled {
		m.Skip()
		return
	}
	m.edit(func(s *Slots) { s.Submit() }, "enter", false)
}
func (m *Model) Delete() { m.edit(func(s *Slots) { s.Delete() }, "back", false) }
func (m *Model) Select(i int) {
	if m.Phase == Typing && !m.Settled {
		m.Slots.Select(i)
	}
}

// edit preserves per-key feedback and whole-screen checking.
func (m *Model) edit(change func(*Slots), sound string, key bool) {
	if m.Phase != Typing || m.Settled {
		return
	}
	m.Sound.Key(sound, m.Settings.KeySound)
	m.noteCat(sound)
	slot := m.Slots.Active
	typed, fails := letters(m.Slots), m.Slots.Fails
	change(&m.Slots)
	if key || letters(m.Slots) > typed {
		m.Keys++
		m.noteKeySpark(slot)
	}
	if m.Slots.Fails > fails { // the screen checked and not right
		if fails < 3 && m.Slots.ShowsAnswer() {
			m.HintShown = true
		}
		m.Wrongs++
		m.WrongAt = m.now()
		m.missed[m.Index] = true
		m.Combo = 0 // a wrong word breaks the streak (example.invalid)
		m.Sound.Wrong(m.Settings.ErrorSound)
	}
	m.ping()
	if m.Slots.Done() {
		m.settle()
	}
}

// ping tells the service someone is typing, at most once a minute: a read of
// one sentence, which the service answers with 正在练 in its signal header for
// heya to pass on.
// and the circle forgets 正在练 three minutes after the last word from here.
func (m *Model) ping() {
	if now := m.now(); m.pinged.IsZero() || now.Sub(m.pinged) >= time.Minute {
		m.pinged = now
		// In the queue, so it cannot land after ✕'s 不在练了 and switch it back on.
		path := "/api/practice?limit=1&pack=" + url.QueryEscape(m.roundPack)
		if m.roundPack != "" {
			m.enqueue(func() { _, _ = m.fc.Get(m.bg, path) })
		}
	}
}

func letters(s Slots) int {
	n := 0
	for _, in := range s.Inputs {
		n += len([]rune(in))
	}
	return n
}

// ToggleHint shows or hides the floating answer card for this screen.
func (m *Model) ToggleHint() {
	if m.Phase != Typing || m.Settled { // the right screen shows its answer under the slots
		return
	}
	m.HintShown = !m.HintShown
}

// Read reads the screen's words out.
func (m *Model) Read() {
	q := m.Question()
	if q == nil || !m.visible {
		return
	}
	text, rate, times, turn := q.Step.Text, m.Settings.Rate, m.Settings.ReadTimes, int64(m.turn)
	m.fc.Run(func() {
		if m.live.Load() == turn {
			m.Voice.Say(text, rate, times)
		}
		m.fc.Update(func() {})
	})
}

// Skip goes on without typing it: not right, and the streak goes.
func (m *Model) Skip() {
	if m.Phase != Typing {
		return
	}
	if !m.Settled { // typed right and only not waited for: still right, the streak stays
		m.missed[m.Index] = true
		m.Combo = 0
	}
	m.advance()
}

// Back is the screen before (example.invalid's ↑).
func (m *Model) Back() {
	if m.Phase == Typing && m.Index > 0 {
		m.show(m.Index-1, true)
	}
}

func (m *Model) settle() {
	q := m.Question()
	m.Settled, m.HintShown = true, false // the answer is under the slots now; the card would cover the prompt
	if !m.done[m.Index] {                // one to throw for each screen, not again after ⌘←
		m.earn()
	}
	m.done[m.Index] = true
	m.Rights++
	m.RightAt = m.now()
	m.Combo++
	if m.Settings.Combo && m.Settings.RewardSound {
		m.Sound.Combo(m.Combo)
	}
	if q.Last() {
		m.offerThrow()
		if m.Settings.RewardSound {
			go func() { time.Sleep(200 * time.Millisecond); m.Sound.Success() }()
		}
		if !m.recorded[q.Item.ID] { // once, even typed again after ⌘←
			m.recorded[q.Item.ID] = true
			m.record(q.Item.ID)
			m.recordLesson(q.Sentence)
		}
	}
	turn, read, text, rate := m.turn, m.Settings.AutoRead && m.visible, q.Step.Text, m.Settings.Rate
	settle, after := m.Settle, m.After
	m.fc.Run(func() {
		time.Sleep(settle)
		if read && m.live.Load() == int64(turn) {
			m.Voice.Say(text, rate, 1)
		} else {
			after += 300 * time.Millisecond
		}
		time.Sleep(after)
		m.fc.Update(func() {
			if m.turn == turn && m.Settled && m.Phase == Typing && !m.sentenceNeedsContinue() {
				m.advance()
			}
		})
	})
}

// sentenceNeedsContinue holds a correct sentence only when there is a card to read.
// The timer and the clickable hint must agree about when continuation is needed.
func (m *Model) sentenceNeedsContinue() bool {
	q := m.Question()
	if m.Phase != Typing || !m.Settled || q == nil || !q.SentenceStep() || !m.Settings.ShowMemory {
		return false
	}
	_, ok := m.Memory()
	return ok
}

func (m *Model) advance() { m.advanceReading(true) }

func (m *Model) advanceReading(read bool) {
	if m.Index+1 < len(m.Questions) {
		m.show(m.Index+1, read)
	} else {
		m.finish()
	}
}

func (m *Model) finish() {
	m.Voice.Stop()
	m.bump()
	seconds := int(math.Round(m.now().Sub(m.roundStarted).Seconds()))
	typed := m.Questions[m.firstScreen:]
	first, sentences := len(typed), 0
	for i, q := range typed {
		if m.missed[m.firstScreen+i] {
			first--
		}
		if q.Last() {
			sentences++
		}
	}
	r := &Result{FirstTry: first, Screens: len(typed), Seconds: max(0, seconds), Sentences: sentences,
		Streak: 1}
	if len(typed) > 0 {
		r.Accuracy = int(math.Round(float64(first) * 100 / float64(len(typed))))
	}
	if m.Today != nil {
		r.Streak = max(1, m.Today.Streak)
	}
	if n := len(m.Items); n > 0 {
		r.QuoteEn, r.QuoteZh = m.Items[n-1].Text, m.Items[n-1].Zh
	}
	m.Result, m.Phase = r, Done
	m.Session = nil
	path, body := "/api/session", []byte(`{"done":true}`)
	m.enqueue(func() {
		data, err := m.fc.Post(m.bg, path, body)
		m.fc.Update(func() {
			if err != nil && m.Result == r {
				m.SaveError, m.saveErr = "failed", err
			}
			if err != nil {
				return
			}
			var got struct {
				Today *Today `json:"today"`
			}
			if json.Unmarshal(data, &got) == nil && got.Today != nil {
				m.Today = got.Today
				r.Streak = max(1, got.Today.Streak) // this round's card, even if another has begun since
			}
		})
	})
}

func (m *Model) record(id string) {
	seconds := max(0, min(3600, int(math.Round(m.now().Sub(m.sentenceStarted).Seconds()))))
	send := map[string]any{"id": id, "seconds": seconds, "completionID": completionID()}
	body, _ := json.Marshal(send)
	m.enqueue(func() {
		data, err := m.fc.Post(m.bg, "/api/typing", body)
		if err != nil && features.Status(err) == 0 {
			data, err = m.fc.Post(m.bg, "/api/typing", body)
		}
		m.fc.Update(func() {
			if err != nil {
				m.SaveError, m.saveErr = "failed", err
				return
			}
			var got struct {
				Today *Today `json:"today"`
			}
			if json.Unmarshal(data, &got) == nil && got.Today != nil {
				m.Today, m.SaveError = got.Today, ""
			}
		})
	})
}

// saveSession keeps where the round is on the Mac, for 接着练 here or on
// the iPhone. idle is ✕: the place is kept and 正在练 goes off.
func (m *Model) saveSession(idle bool) {
	if m.Phase != Typing {
		return
	}
	ids := make([]string, len(m.Items))
	for i, it := range m.Items {
		ids[i] = it.ID
	}
	m.Session = &Session{Mode: m.RoundMode, IDs: ids, Index: m.Index}
	m.postSession(idle)
}

// postSession sends m.Session, with idle when leaving. An older service
// refuses idle; the place was saved as the screen came up.
func (m *Model) postSession(idle bool) {
	send := map[string]any{"mode": m.Session.Mode, "ids": m.Session.IDs, "index": m.Session.Index}
	if idle {
		send["idle"] = true
	}
	body, _ := json.Marshal(send)
	m.enqueue(func() { _, _ = m.fc.Post(m.bg, "/api/session", body) })
}

// Close is the ✕: back to the entry card, where 接着练 carries on.
func (m *Model) Close() {
	m.roundEpoch++ // a round leaving discards any answer still in flight
	m.Voice.Stop()
	m.bump()
	// ✕ says 不在练了 with the place kept. It once said done, which also
	// cleared the place, and the next visit began again on what was typed.
	switch {
	case m.Phase == Typing:
		m.keepPlace()
	case m.Session != nil:
		m.postSession(true)
	default:
		m.enqueue(func() { _, _ = m.fc.Post(m.bg, "/api/session", []byte(`{"done":true}`)) })
	}
	m.Phase = Entry
	m.LoadEntry()
}

// Again is 再来一组 at the same level.
func (m *Model) Again() {
	mode := m.RoundMode
	m.Start(mode)
}

// Home is 回到首页 / 回到开始: also the way out of a stuck loading screen.
func (m *Model) Home() {
	m.roundEpoch++ // a late answer to the round we just left must not pull us back
	m.Phase, m.Result = Entry, nil
	m.LoadEntry()
}

// keepPlace is leaving mid-round with ✕: a screen already typed right
// counts as done, so 接着练 starts at the next one; the last one typed right
// ends the round's place (its sentence is already recorded). Either way the
// service hears 不在练了.
func (m *Model) keepPlace() {
	if !m.Settled {
		m.saveSession(true)
		return
	}
	if m.Index+1 < len(m.Questions) {
		m.Index++
		m.Settled = false
		m.saveSession(true)
	} else {
		m.Session = nil
		m.enqueue(func() { _, _ = m.fc.Post(m.bg, "/api/session", []byte(`{"done":true}`)) })
	}
}

// Hidden is the page leaving the screen: reading stops and nothing waiting
// reads; a green screen goes on to the next, silently.
func (m *Model) Hidden() {
	m.lastSparkKey, m.keyBursts = time.Time{}, nil
	m.CatAt = time.Time{}   // the typing cat doesn't tap its paw for a key typed a while ago
	m.CatKeys = nil         // nor keep its keycaps
	m.catArms = [2]catArm{} // nor leave a paw out on a key
	m.sparkOrigins, m.sparkLines = nil, nil
	m.visible = false
	m.stopBuilds()
	m.circleEpoch++
	if m.circleStop != nil {
		m.circleStop()
		m.circleStop = nil
	}
	m.Voice.Stop()
	m.bump()
	if m.Phase == Typing && m.Settled {
		m.advanceReading(false)
	}
}

// Shown is the page back on screen.
func (m *Model) Shown() { m.visible = true; m.hold(); m.startCircle(); m.startBuilds() }

func completionID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
