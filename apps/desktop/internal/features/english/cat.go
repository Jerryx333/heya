package english

import (
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// 打字小猫: the black cat that types along at the foot of the round, in
// the version the boss approved from the web sample (「现在这版非常好，上线
// 吧」). Its upper body is the sample's own bust picture, five faces (base,
// blink, happy, surprised, sleep) packed with go:embed; the rest is drawn: a
// real 60% keyboard over the picture's cut, two thick front arms with white
// paws, and the keycaps that pop out of the keys it taps.
//
// Every key typed: the hand that types it on QWERTY drops its paw on that key
// (70 ms), the key sinks and fills with the theme's green for 250 ms, a star
// rises and a little white keycap with the letter pops up over the key (340 ms
// up, 700 ms resting, 300 ms fading); the paw waits on the key 60 ms, then
// rises back to the board's top edge in 160 ms. Typing on while a paw is still
// out sends it from where it is straight to the next key. Space takes the
// nearer paw, backspace and enter the right one.
//
// It blinks now and then (every 2.5–6 s), is happy for a whole sentence typed
// right, surprised at a wrong word, and eight seconds without a key, a wrong
// word or a right screen it falls asleep on the sleep picture. Then it sits
// still (moving false) and the page asks for no frame until the next key wakes
// it. With Reduce Motion it changes its face but nothing moves.
//
// It keeps a lane of its own under the memory card (catLane), so it covers
// neither a word nor a tool: at 420 points wide that lane is the old cat's 136
// points, and the picture and its keyboard draw at that height. Only a window
// tall enough to show 这句怎么记 in full lets it grow (up to catLaneMax).

// CatPaw is which paw a key taps with. Left is the paw on the left of the screen, as the cat is seen from the front.
type CatPaw int

const (
	CatLeft CatPaw = iota
	CatRight
)

func (p CatPaw) other() CatPaw {
	if p == CatLeft {
		return CatRight
	}
	return CatLeft
}

// The keys each hand types on QWERTY: the left hand's on the left of the board, the right hand's on the right.
const (
	catLeftKeys  = "12345qwertasdfgzxcvb"
	catRightKeys = "67890yuiophjklnm"
)

// CatPawFor is the hand a key belongs to: the left hand's letters and digits on
// the left of the board, the right hand's on the right, and the right paw for
// backspace and enter. ok is false for a tool's key ("") — it types nothing, so
// nothing taps. Space and the punctuation take the nearer paw instead: noteCat
// decides them, this returns the other paw than last for a caller without
// positions.
func CatPawFor(key string, last CatPaw) (paw CatPaw, ok bool) {
	switch {
	case key == "":
		return last, false
	case key == "back" || key == "enter":
		return CatRight, true
	case len(key) == 1 && strings.ContainsRune(catLeftKeys, rune(key[0])):
		return CatLeft, true
	case len(key) == 1 && strings.ContainsRune(catRightKeys, rune(key[0])):
		return CatRight, true
	}
	return last.other(), true
}

// catPawKey reports whether a key is one the board puts on a fixed hand: a
// letter or a digit (the two hands), or backspace and enter (the right one).
// Space and the punctuation go to the nearer paw.
func catPawKey(key string) bool {
	if key == "back" || key == "enter" {
		return true
	}
	return len(key) == 1 && (strings.ContainsRune(catLeftKeys, rune(key[0])) || strings.ContainsRune(catRightKeys, rune(key[0])))
}

// CatKeycap is a key typed: the keycap that popped out of its key, and whether
// it was the wrong letter. The model keeps the last catKeycapsMax, newest last.
type CatKeycap struct {
	Key   string
	At    time.Time
	Wrong bool
}

// catKeycapsMax is how many keycaps the cat keeps about: older ones have faded.
const catKeycapsMax = 6

func catKeycapsAdd(keys []CatKeycap, key string, at time.Time, wrong bool) []CatKeycap {
	if key == "" {
		return keys
	}
	keys = append(keys, CatKeycap{Key: key, At: at, Wrong: wrong})
	if len(keys) > catKeycapsMax {
		keys = append([]CatKeycap(nil), keys[len(keys)-catKeycapsMax:]...)
	}
	return keys
}

// catKeyWrong is whether key, typed at the cursor, is not the letter to type
// there — the key the board turns red. Space, delete, enter and the punctuation
// aren't judged; a key on a full word types nothing and isn't wrong.
func catKeyWrong(key string, s Slots) bool {
	if len(key) != 1 || s.Active < 0 || s.Active >= len(s.Answer) {
		return false
	}
	answer, input := []rune(s.Answer[s.Active]), []rune(s.Inputs[s.Active])
	if !strings.ContainsRune(string(input), '\'') {
		answer = []rune(strings.ReplaceAll(string(answer), "'", ""))
	}
	if s.Wrong[s.Active] { // a key on a wrong word empties it first: the first letter is the one to type
		input = nil
	}
	if len(input) >= len(answer) {
		return false
	}
	return answer[len(input)] != []rune(key)[0]
}

// The cat's timing, as the approved sample has it: a paw drops in 70 ms, waits
// 60 ms on the key, rises in 160 ms; the key stays green 250 ms, its star rises
// 700 ms, and its keycap pops up for 340 ms, rests 700 ms and fades in 300 ms.
// A happy hop is 480 ms, the surprised shake 440 ms.
const (
	catDropTime    = 70 * time.Millisecond
	catHoldTime    = 60 * time.Millisecond
	catRetractTime = 160 * time.Millisecond
	catPawTime     = catDropTime + catHoldTime + catRetractTime // a tap, start to back at rest
	catSquashTime  = 150 * time.Millisecond
	catPressTime   = 180 * time.Millisecond
	catHitTime     = 250 * time.Millisecond
	catStarTime    = 700 * time.Millisecond
	catCapPop      = 340 * time.Millisecond
	catCapHold     = 700 * time.Millisecond
	catCapFade     = 300 * time.Millisecond
	catCapTime     = catCapPop + catCapHold + catCapFade
	catHopTime     = 480 * time.Millisecond
	catShakeTime   = 440 * time.Millisecond
	catHappyTime   = 900 * time.Millisecond
	catWrongTime   = 450 * time.Millisecond
	catBlinkTime   = 120 * time.Millisecond
	// catStillAfter is how long after the round starts, the last key, a wrong
	// word or a right screen the cat stays awake. Then it sleeps (moving false)
	// and the page asks for no more frames until the next key wakes it.
	catStillAfter = 8 * time.Second
	// catLane is the cat's lane at a 420 point wide page, as the old cat's lane
	// was ( v6): the picture and keyboard scale to that height, so the
	// card above keeps the lines it showed before. A narrower page gets a
	// smaller lane, down to catLaneMin; wider pages keep catLane.
	catLane    float32 = 136
	catLaneMax float32 = 200
	catLaneMin float32 = 110
	catLaneFor float32 = 420
	// catTallFrom is the window height at which a 420 point wide page shows
	// 这句怎么记 in full with the cat at catLane; the room above that goes half
	// to the cat, up to catLaneMax, so it only grows into surplus ( v6).
	catTallFrom float32 = 838
	catGrowPart float32 = 0.5
)

// catArm is one front paw's tap: where it set out from, where it drops, and
// when. A new tap replaces it, its from being where the paw was at that moment,
// so typing on sends the paw straight to the next key.
type catArm struct {
	key    string
	from   catPoint
	target catPoint
	at     time.Time
}

// catPoint is a point of the picture's units.
type catPoint struct{ x, y float32 }

// catState is what the pose needs: when the round started (the cat sleeps eight
// seconds after it if nothing is typed), the last wrong word and right screen,
// and each paw's tap.
type catState struct {
	since time.Time
	wrong time.Time
	right time.Time
	arms  [2]catArm
}

func (s catState) arm(p CatPaw) catArm { return s.arms[p] }

// lastAction is the latest of the round's start, the last key, the last wrong
// word and the last right screen: the cat's eight seconds count from it.
func (s catState) lastAction() time.Time {
	last := s.since
	for _, t := range []time.Time{s.wrong, s.right, s.arms[CatLeft].at, s.arms[CatRight].at} {
		if t.After(last) {
			last = t
		}
	}
	return last
}

// catState is the model's cat at now: the paw taps, the round's start, and the
// wrong word and right screen the faces come from.
func (m *Model) catState() catState {
	return catState{since: m.roundStarted, wrong: m.WrongAt, right: m.RightAt, arms: m.catArms}
}

// catAsleep is whether the cat is asleep at now: eight seconds after the round
// started or the last key, wrong word or right screen.
func (m *Model) catAsleep(now time.Time) bool {
	last := m.catState().lastAction()
	return !last.IsZero() && now.Sub(last) >= catStillAfter
}

// catPose is how the cat looks at a moment. Paws are in the picture's units;
// shake, hop and press are too; the squash scales the paws.
type catPose struct {
	face             catFace
	left, right      catPoint
	leftSX, leftSY   float32
	rightSX, rightSY float32
	press            float32 // how far down the whole picture is pressed, in units
	hop              float32 // lifted off the board, in units
	shake            float32 // side to side, in units
	asleep           bool
	moving           bool
}

// catPoseAt is the cat at now: its two paws where their taps are, its face from
// the last right screen, wrong word, blink or sleep. With the cat asleep, and
// with Reduce Motion, it sits still: no paw moves, no press, hop or shake, and
// moving is false so the page asks for no frame.
func catPoseAt(now time.Time, st catState, reduceMotion bool) catPose {
	pose := catPose{
		left: catPawHome(CatLeft), right: catPawHome(CatRight),
		leftSX: 1, leftSY: 1, rightSX: 1, rightSY: 1,
	}
	last := st.lastAction()
	pose.asleep = !last.IsZero() && now.Sub(last) >= catStillAfter
	pose.face = catFaceBase
	if pose.asleep {
		pose.left, pose.right = catPawSleep(CatLeft), catPawSleep(CatRight)
		pose.face = catFaceSleep
		return pose
	}
	for _, p := range []CatPaw{CatLeft, CatRight} {
		arm := st.arm(p)
		pos := catPawAtPaw(now, arm, p, false)
		sx, sy := catSquashAt(now, arm)
		if reduceMotion {
			pos, sx, sy = catPawHome(p), 1, 1
		}
		if p == CatLeft {
			pose.left, pose.leftSX, pose.leftSY = pos, sx, sy
		} else {
			pose.right, pose.rightSX, pose.rightSY = pos, sx, sy
		}
	}
	pose.face = catFaceAt(now, st)
	if reduceMotion {
		return pose
	}
	pose.moving = true
	pose.press = catPressAt(now, st)
	pose.hop = catHopAt(now, st)
	pose.shake = catShakeAt(now, st)
	return pose
}

// catPawAtPaw is where a paw is at now: from where it set out, down on the key
// in 70 ms (ease-in), on it 60 ms, then back to the board's top edge in 160 ms
// (ease-out). A sleepy cat keeps its paws in the middle of the top edge.
func catPawAtPaw(now time.Time, arm catArm, p CatPaw, asleep bool) catPoint {
	if asleep {
		return catPawSleep(p)
	}
	if arm.key == "" || arm.at.IsZero() {
		return catPawHome(p)
	}
	age := now.Sub(arm.at)
	rest := catPawHome(p)
	switch {
	case age < 0:
		return arm.from
	case age < catDropTime:
		return catLerp(arm.from, arm.target, catEaseIn(float64(age)/float64(catDropTime)))
	case age < catDropTime+catHoldTime:
		return arm.target
	case age < catPawTime:
		u := float64(age-catDropTime-catHoldTime) / float64(catRetractTime)
		return catLerp(arm.target, rest, catEaseOut(u))
	}
	return rest
}

// catSquashAt is the paw's squash and stretch a moment after it lands: pressed
// 8% flatter and a little wider, back in 150 ms.
func catSquashAt(now time.Time, arm catArm) (sx, sy float32) {
	if arm.key == "" || arm.at.IsZero() {
		return 1, 1
	}
	age := now.Sub(arm.at.Add(catDropTime))
	if age < 0 || age >= catSquashTime {
		return 1, 1
	}
	u := float32(age) / float32(catSquashTime)
	k := float32(math.Cos(float64(u)*math.Pi*1.5)) * (1 - u)
	return 1 + 0.07*k, 1 - 0.08*k
}

// catPressAt is the whole picture's press when a paw lands: 2 page pixels down,
// back up in 180 ms (ease-out).
func catPressAt(now time.Time, st catState) float32 {
	land, ok := catLastLand(st)
	if !ok {
		return 0
	}
	age := now.Sub(land)
	if age < 0 || age >= catPressTime {
		return 0
	}
	u := float32(age) / float32(catPressTime)
	return 2 * (1 - u) * (1 - u) * catRefW / catCatPX
}

// catHopAt is the little jump after a whole sentence typed right: up 8 page
// pixels, down a whisker, back, in 480 ms.
func catHopAt(now time.Time, st catState) float32 {
	if st.right.IsZero() {
		return 0
	}
	age := now.Sub(st.right)
	if age < 0 || age >= catHopTime {
		return 0
	}
	u := float32(age) / float32(catHopTime)
	var px float32
	switch {
	case u < 0.38:
		px = -8 * (u / 0.38)
	case u < 0.72:
		px = -8 + 9*(u-0.38)/0.34
	default:
		px = 1 - (u-0.72)/0.28
	}
	return -px * catRefW / catCatPX // up is positive: hop lifts the picture
}

// catShakeAt is the side-to-side shake after a wrong word, ±3 page pixels in
// 440 ms.
func catShakeAt(now time.Time, st catState) float32 {
	if st.wrong.IsZero() {
		return 0
	}
	age := now.Sub(st.wrong)
	if age < 0 || age >= catShakeTime {
		return 0
	}
	u := float32(age) / float32(catShakeTime)
	keys := []struct{ at, x float32 }{
		{0, 0}, {0.12, -3}, {0.30, 3}, {0.48, -2.6}, {0.66, 2.2}, {0.84, -1}, {1, 0},
	}
	for i := 1; i < len(keys); i++ {
		if u <= keys[i].at {
			k := (u - keys[i-1].at) / (keys[i].at - keys[i-1].at)
			return catLerp(catPoint{keys[i-1].x, 0}, catPoint{keys[i].x, 0}, catEaseInOut(float64(k))).x * catRefW / catCatPX
		}
	}
	return 0
}

// catLastLand is when the cat's picture was last pressed down: 70 ms after the
// latest tap of either paw.
func catLastLand(st catState) (time.Time, bool) {
	var land time.Time
	for _, arm := range st.arms {
		if arm.key == "" || arm.at.IsZero() {
			continue
		}
		if at := arm.at.Add(catDropTime); at.After(land) {
			land = at
		}
	}
	return land, !land.IsZero()
}

// catFaceAt picks the face: the sleep picture when it's asleep, the surprised
// one for 450 ms after a wrong word, the happy one for 900 ms after a right
// screen, the blink picture a moment now and then, and the base picture else.
func catFaceAt(now time.Time, st catState) catFace {
	if !st.wrong.IsZero() {
		if age := now.Sub(st.wrong); age >= 0 && age < catWrongTime {
			return catFaceSurprised
		}
	}
	if !st.right.IsZero() {
		if age := now.Sub(st.right); age >= 0 && age < catHappyTime {
			return catFaceHappy
		}
	}
	if catBlinksAt(now, st.since) {
		return catFaceBlink
	}
	return catFaceBase
}

// catBlinkGap is the wait before the next blink: 2.5 to 6 seconds, from the
// moment it starts waiting.
func catBlinkGap(from time.Time) time.Duration {
	n := uint64(from.UnixNano())
	n *= 0x9E3779B97F4A7C15
	n ^= n >> 29
	return 2500*time.Millisecond + time.Duration(n%3501)*time.Millisecond
}

// catBlinksAt is whether the eyes are shut a moment now: the blinks start 2.5 to
// 6 seconds apart from the round's start, each 120 ms long.
func catBlinksAt(now, since time.Time) bool {
	if since.IsZero() || now.Before(since) {
		return false
	}
	t := since
	// At least an hour of round is walked even at the longest gaps.
	for i := 0; i < 1200; i++ {
		t = t.Add(catBlinkGap(t))
		if t.After(now) {
			return false
		}
		if now.Before(t.Add(catBlinkTime)) {
			return true
		}
	}
	return false
}

// noteCat taps the typing cat for a key: the paw that key takes, from
// where that paw is, the moment, the keycap it sends flying, and whether it was
// the wrong letter. Space takes the nearer paw, backspace and enter the right;
// a tool's key ("") taps nothing.
func (m *Model) noteCat(key string) {
	if !m.Settings.TypingCat {
		return
	}
	if _, ok := catKeyBoxFor(key); !ok {
		return
	}
	now := m.now()
	paw := m.catPawFor(key, now)
	from := catPawAtPaw(now, m.catArms[paw], paw, m.catAsleep(now))
	box, _ := catKeyBoxFor(key)
	target := catDropPoint(box)
	m.catArms[paw] = catArm{key: key, from: from, target: target, at: now}
	m.catLast, m.CatPaw, m.CatAt = paw, paw, now
	m.CatKeys = catKeycapsAdd(m.CatKeys, key, now, catKeyWrong(key, m.Slots))
}

// catPawFor is the paw a key takes: the hand QWERTY gives it, the right paw for
// backspace and enter, and the nearer one for space and the punctuation.
func (m *Model) catPawFor(key string, now time.Time) CatPaw {
	if catPawKey(key) {
		paw, _ := CatPawFor(key, m.catLast)
		return paw
	}
	center, ok := catKeyCenter(key)
	if !ok {
		return m.catLast.other()
	}
	asleep := m.catAsleep(now)
	left := catPawAtPaw(now, m.catArms[CatLeft], CatLeft, asleep)
	right := catPawAtPaw(now, m.catArms[CatRight], CatRight, asleep)
	dl := catDistance2(left, center)
	dr := catDistance2(right, center)
	if dl <= dr {
		return CatLeft
	}
	return CatRight
}

func catDistance2(a, b catPoint) float32 {
	dx, dy := a.x-b.x, a.y-b.y
	return dx*dx + dy*dy
}

// catHeight is the lane the cat keeps: none when it's turned off, so the memory
// card takes the room back. At 420 points wide it is the old cat's 136 points,
// narrower pages scale it down to catLaneMin, and only once the window is tall
// enough for 这句怎么记 to show in full does it grow into the room above, up to
// catLaneMax; a short window gives it less, so the card keeps its place above
// the toolbar.
func (p *page) catHeight() float32 {
	if !p.m.Settings.TypingCat {
		return 0
	}
	if p.h < 640 {
		if p.roomy() {
			return 74
		}
		return 96
	}
	w := p.w
	if w <= 0 {
		w = catLaneFor
	}
	lane := min(catLane, max(catLaneMin, w*catLane/catLaneFor))
	if surplus := (p.h - catTallFrom) * catGrowPart; surplus > 0 {
		lane = min(catLaneMax, lane+surplus)
	}
	return lane
}

// cat draws the typing cat with its keyboard in its lane, at the right, and the
// keycaps that popped out of it. It takes no input and is left out of what the
// screen reader says: it's a picture of the round, not a control.
func (p *page) cat(c *ui.Context, col features.Colors) {
	if p.catHeight() <= 0 {
		return
	}
	ui.Box(c.Key("typing-cat")).FillWidth().Height(p.catHeight()).Shrink(0).
		IgnoreInput(true).AccessHidden(true).Label(t().CardsTypingCat).
		Draw(func(pt *ui.Painter, r ui.Rect) {
			now := pt.Now()
			reduceMotion := c.Preferences().ReduceMotion
			pose := catPoseAt(now, p.m.catState(), reduceMotion)
			drawCat(pt, r, pose, p.m.CatKeys, col, now)
			if !pose.moving {
				return
			}
			if catBusy(now, p.m, pose) {
				pt.AnimationFrameRate(30)
			} else {
				pt.AnimationFrameRate(12)
			}
		})
}

// catBusy is whether something wants more than the calm frame rate: a paw on
// its way, the press, a hop or shake, a star or a keycap.
func catBusy(now time.Time, m *Model, pose catPose) bool {
	if pose.press > 0 || pose.hop != 0 || pose.shake != 0 {
		return true
	}
	for _, arm := range m.catArms {
		if arm.key != "" && now.Sub(arm.at) < catPawTime+catHitTime {
			return true
		}
	}
	for _, kc := range m.CatKeys {
		if age := now.Sub(kc.At); age >= 0 && age < catCapTime+catDropTime {
			return true
		}
	}
	return false
}

// catLerp is the point u of the way from a to b.
func catLerp(a, b catPoint, u float64) catPoint {
	return catPoint{a.x + (b.x-a.x)*float32(u), a.y + (b.y-a.y)*float32(u)}
}

func catEaseIn(u float64) float64  { return u * u }
func catEaseOut(u float64) float64 { return 1 - (1-u)*(1-u) }
func catEaseInOut(u float64) float64 {
	if u < 0.5 {
		return 2 * u * u
	}
	return 1 - math.Pow(-2*u+2, 2)/2
}
