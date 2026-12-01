package english

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// 打字小猫: the paw each key taps with, the 60% key table, the tap's
// timing, the keycaps and the lit key, the faces (blink, happy, surprised,
// sleep), the eight seconds after which it sits still, Reduce Motion, and the
// lane it keeps. The drawing is the sample the boss approved (「现在这版
// 非常好，上线吧」).

// The five faces are the sample's busts, packed with go:embed and decoded once.
func TestCatArt(tb *testing.T) {
	for _, f := range []catFace{catFaceBase, catFaceBlink, catFaceHappy, catFaceSurprised, catFaceSleep} {
		b := catFaceBitmap(f)
		if b == nil {
			tb.Fatalf("face %d: %v", f, catBitmaps.err)
		}
		if w, h := b.Size(); w != 512 || h != 512 {
			tb.Fatalf("face %d is %dx%d, not 512x512", f, w, h)
		}
	}
}

// A key typed with the left hand of QWERTY taps with the left paw, one with the
// right hand with the right; backspace and enter always the right one. Space
// and the punctuation take the nearer paw, which noteCat decides.
func TestCatPaws(tb *testing.T) {
	for _, tc := range []struct {
		key  string
		want CatPaw
	}{
		{"q", CatLeft}, {"w", CatLeft}, {"e", CatLeft}, {"r", CatLeft}, {"t", CatLeft},
		{"a", CatLeft}, {"s", CatLeft}, {"d", CatLeft}, {"f", CatLeft}, {"g", CatLeft},
		{"z", CatLeft}, {"x", CatLeft}, {"c", CatLeft}, {"v", CatLeft}, {"b", CatLeft},
		{"1", CatLeft}, {"2", CatLeft}, {"3", CatLeft}, {"4", CatLeft}, {"5", CatLeft},
		{"y", CatRight}, {"u", CatRight}, {"i", CatRight}, {"o", CatRight}, {"p", CatRight},
		{"h", CatRight}, {"j", CatRight}, {"k", CatRight}, {"l", CatRight},
		{"n", CatRight}, {"m", CatRight},
		{"6", CatRight}, {"7", CatRight}, {"8", CatRight}, {"9", CatRight}, {"0", CatRight},
	} {
		// Whichever paw went last, a letter belongs to its hand.
		for _, last := range []CatPaw{CatLeft, CatRight} {
			if paw, ok := CatPawFor(tc.key, last); !ok || paw != tc.want {
				tb.Fatalf("%q after %v: %v %v", tc.key, last, paw, ok)
			}
		}
	}
	for _, key := range []string{"back", "enter"} {
		for _, last := range []CatPaw{CatLeft, CatRight} {
			if paw, ok := CatPawFor(key, last); !ok || paw != CatRight {
				tb.Fatalf("%q after %v: %v %v", key, last, paw, ok)
			}
		}
	}
	if _, ok := CatPawFor("", CatLeft); ok {
		tb.Fatal("a tool tapped a paw")
	}

	// Space takes the nearer paw: in the middle of the board's top edge both
	// rest paws are the same distance away, and the right one is a whisker
	// nearer; while the left paw is out on a left-hand key it takes the space.
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	m := &Model{Settings: DefaultSettings(), now: func() time.Time { return now }}
	m.catLast = CatRight
	if paw := m.catPawFor("space", now); paw != CatLeft {
		tb.Fatalf("space from the rest: %v", paw) // the board's space bar is left of the middle
	}
	if paw := m.catPawFor("'", now); paw == CatPaw(-1) {
		tb.Fatal("apostrophe took no paw")
	}
	m.catArms[CatLeft] = catArm{key: "a", from: catPawHome(CatLeft), target: catDropPoint(catKeyBoxOf("a")), at: now}
	if paw := m.catPawFor("space", now.Add(catDropTime)); paw != CatLeft {
		tb.Fatalf("space while the left paw is out: %v", paw)
	}
	m.catArms[CatLeft] = catArm{}
	m.catArms[CatRight] = catArm{key: "p", from: catPawHome(CatRight), target: catDropPoint(catKeyBoxOf("p")), at: now}
	if paw := m.catPawFor("space", now.Add(catDropTime)); paw != CatRight {
		tb.Fatalf("space while the right paw is out: %v", paw)
	}
}

func catKeyBoxOf(key string) catKeyBox {
	b, _ := catKeyBoxFor(key)
	return b
}

// The cat is on by default, stays off when turned off, and an old settings file
// without the field keeps it on.
func TestCatSetting(tb *testing.T) {
	if !DefaultSettings().TypingCat {
		tb.Fatal("the typing cat is off by default")
	}
	file := filepath.Join(tb.TempDir(), "english.json")
	if err := os.WriteFile(file, []byte(`{"keySound":"tick","typingCat":false}`), 0o600); err != nil {
		tb.Fatal(err)
	}
	if LoadSettings(file).TypingCat {
		tb.Fatal("off was not kept")
	}
	if err := os.WriteFile(file, []byte(`{"keySound":"tick","rate":"1","particles":true}`), 0o600); err != nil {
		tb.Fatal(err)
	}
	if !LoadSettings(file).TypingCat {
		tb.Fatal("a file without typingCat lost the default")
	}
	if !LoadSettings("").TypingCat {
		tb.Fatal("no file at all: not on")
	}
	s := DefaultSettings()
	s.TypingCat = false
	s.Save(file)
	if LoadSettings(file).TypingCat {
		tb.Fatal("off was not saved")
	}
}

// The board is a real 60% keyboard: five rows, each 15 letter keys wide, every
// letter and digit on its own key in its real place, the left hand's keys left
// of the right hand's, space a long key in the middle of the bottom row, Esc and
// Enter orange, and the caps carrying the letters.
func TestCatKeyboard(tb *testing.T) {
	if len(catKeyboard) != 5 {
		tb.Fatalf("the board has %d rows", len(catKeyboard))
	}
	for row, defs := range catKeyboard {
		var width float32
		for _, d := range defs {
			width += d.w
		}
		if width != 15 {
			tb.Fatalf("row %d is %v u wide, not 15", row, width)
		}
	}
	// Every key's middle is inside its own cap, the caps don't overlap, and
	// they are all inside the case.
	for i, b := range catKeys {
		c := b.center()
		if c.x <= b.x0 || c.x >= b.x1 || c.y <= b.y0 || c.y >= b.y1 {
			tb.Fatalf("%q's middle %v is outside its cap %+v", b.def.id, c, b)
		}
		if b.x0 < catKBX || b.x1 > catKBX+catKBW || b.y0 < catCaseTop || b.y1 > catCaseTop+catCaseH {
			tb.Fatalf("%q at %+v is off the case", b.def.id, b)
		}
		for _, o := range catKeys[i+1:] {
			if b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1 {
				tb.Fatalf("%q and %q overlap", b.def.id, o.def.id)
			}
		}
	}
	// The three letter rows in their real QWERTY order, the left hand's keys
	// left of the right hand's, and q over a over z.
	for _, row := range []string{"qwertyuiop", "asdfghjkl", "zxcvbnm"} {
		var left, right []catPoint
		for _, r := range row {
			b, ok := catKeyBoxFor(string(r))
			if !ok {
				tb.Fatalf("%q is not on the board", string(r))
			}
			if b.def.label != string(r) {
				tb.Fatalf("%q's cap says %q", string(r), b.def.label)
			}
			if containsRune(catLeftKeys, r) {
				left = append(left, b.center())
			} else {
				right = append(right, b.center())
			}
		}
		for _, l := range left {
			for _, r := range right {
				if l.x >= r.x {
					tb.Fatalf("a left-hand key at %v is not left of a right-hand one at %v", l, r)
				}
			}
		}
	}
	q, _ := catKeyCenter("q")
	a, _ := catKeyCenter("a")
	z, _ := catKeyCenter("z")
	if !(q.y < a.y && a.y < z.y) || !(q.x < a.x && a.x < z.x) {
		tb.Fatalf("q, a, z: %v %v %v", q, a, z)
	}
	// Space: the bottom row's long key in the middle.
	space, ok := catKeyBoxFor("space")
	if !ok || space.def.w != 6.25 || space.row != 4 {
		tb.Fatalf("space: %+v %v", space, ok)
	}
	if c := space.center(); c.x < catKBX+catKBW*0.3 || c.x > catKBX+catKBW*0.7 {
		tb.Fatalf("space is not in the middle: %v", c)
	}
	// Esc and Enter are the orange ones, at the top left and the home row's end.
	esc, _ := catKeyBoxFor("esc")
	enter, _ := catKeyBoxFor("enter")
	if !esc.def.orange || !enter.def.orange || esc.def.sub != "`" || enter.def.icon != "enter" {
		tb.Fatalf("esc %+v, enter %+v", esc.def, enter.def)
	}
	if esc.row != 0 || enter.row != 2 {
		tb.Fatalf("esc on row %d, enter on row %d", esc.row, enter.row)
	}
	if back, _ := catKeyBoxFor("back"); back.def.icon != "backspace" || back.def.w != 2 {
		tb.Fatalf("backspace: %+v", back.def)
	}
	// The page's keys land on the board's keys: back is backspace, and every
	// punctuation the practice types has its key.
	for _, key := range []string{"back", "enter", "space", "'", ",", ".", "/", "-", "=", ";", "[", "]", "\\"} {
		if _, ok := catKeyCenter(key); !ok {
			tb.Fatalf("%q has no key", key)
		}
	}
	if _, ok := catKeyCenter("f13"); ok {
		tb.Fatal("a key the board hasn't got is on it")
	}
	if _, ok := catKeyCenter(""); ok {
		tb.Fatal("a tool's key is on the board")
	}
	// At rest both paws stand on the board's dark top edge, their feet on the
	// number row's caps' top, so they cover no key; asleep they move to the middle.
	for _, p := range []CatPaw{CatLeft, CatRight} {
		home := catPawHome(p)
		if home.y+catPawR > catKeyBoxOf("4").y0 {
			tb.Fatalf("%v paw at %v covers a key", p, home)
		}
		if home.x < catKBX || home.x > catKBX+catKBW {
			tb.Fatalf("%v paw at %v is off the board", p, home)
		}
		if sleep := catPawSleep(p); sleep.y != home.y || sleep.x < catKBX || sleep.x > catKBX+catKBW {
			tb.Fatalf("%v paw asleep at %v", p, sleep)
		}
	}
	if catPawHome(CatLeft).x >= catPawHome(CatRight).x || catPawSleep(CatLeft).x >= catPawSleep(CatRight).x {
		tb.Fatal("the paws are on the wrong sides")
	}

	// A key's paw lands on the key's middle, a fifth of a key up.
	drop := catDropPoint(catKeyBoxOf("q"))
	if c := catKeyBoxOf("q").center(); drop.x != c.x || drop.y >= c.y || drop.y <= catKeyBoxOf("q").y0 {
		tb.Fatalf("q's drop point %v, key %+v", drop, catKeyBoxOf("q"))
	}
}

func containsRune(s string, r rune) bool {
	for _, c := range s {
		if c == r {
			return true
		}
	}
	return false
}

// A tap's timing: 70 ms down, 60 ms on the key, 160 ms back on the board's top
// edge; the paw squashes as it lands; a key typed while a paw is still out sends
// that paw from where it is straight to the new key.
func TestCatTapTiming(tb *testing.T) {
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	box := catKeyBoxOf("q")
	home := catPawHome(CatLeft)
	drop := catDropPoint(box)
	arm := catArm{key: "q", from: home, target: drop, at: now}
	st := catState{since: now.Add(-time.Second), arms: [2]catArm{arm, {}}}
	pawAt := func(d time.Duration) catPoint {
		return catPoseAt(now.Add(d), st, false).left
	}
	if p := pawAt(0); p != home {
		tb.Fatalf("at the tap: %v, not home %v", p, home)
	}
	if p := pawAt(catDropTime); p != drop {
		tb.Fatalf("after the drop: %v, not on q %v", p, drop)
	}
	if p := pawAt(catDropTime + catHoldTime - time.Millisecond); p != drop {
		tb.Fatalf("before the hold is over: %v", p)
	}
	// The retract starts right after the 60 ms hold: a moment later the paw is
	// on its way, nearer home than the key.
	early := pawAt(catDropTime + catHoldTime + time.Millisecond)
	later := pawAt(catDropTime + catHoldTime + catRetractTime/2)
	dist := func(a, b catPoint) float32 { return catDistance2(a, b) }
	if dist(early, home) >= dist(drop, home) || dist(later, home) >= dist(early, home) {
		tb.Fatalf("the paw isn't coming back: %v, %v", early, later)
	}
	if p := pawAt(catPawTime); p != home {
		tb.Fatalf("after the retract: %v, not home %v", p, home)
	}
	if p := pawAt(time.Second); p != home {
		tb.Fatalf("long after: %v", p)
	}
	// The squash: wider and flatter when it lands, back after 150 ms.
	press := catPoseAt(now.Add(catDropTime), st, false)
	if press.leftSX <= 1 || press.leftSY >= 1 {
		tb.Fatalf("the paw didn't squash: %v %v", press.leftSX, press.leftSY)
	}
	if done := catPoseAt(now.Add(catDropTime+catSquashTime), st, false); done.leftSX != 1 || done.leftSY != 1 {
		tb.Fatalf("the paw is still squashed: %v %v", done.leftSX, done.leftSY)
	}
	// The whole picture presses down as the paw lands, and is back in 180 ms.
	if p := catPoseAt(now.Add(catDropTime), st, false).press; p <= 0 {
		tb.Fatalf("no press: %v", p)
	}
	if p := catPoseAt(now.Add(catDropTime+catPressTime), st, false).press; p != 0 {
		tb.Fatalf("still pressed: %v", p)
	}

	// Typing on while the paw is on its way back: the new tap starts from where
	// the paw is, not from home, and is on the next key 70 ms later.
	again := now.Add(catDropTime + catHoldTime + catRetractTime/2)
	m := &Model{Settings: DefaultSettings(), now: func() time.Time { return again }}
	m.roundStarted = now.Add(-time.Second)
	m.catArms = st.arms
	m.noteCat("w")
	moved := m.catArms[CatLeft]
	if moved.key != "w" || moved.from != later {
		tb.Fatalf("the second tap: %+v, from %v, want %v", moved, moved.from, later)
	}
	next := catPoseAt(again.Add(catDropTime), m.catState(), false)
	if want := catDropPoint(catKeyBoxOf("w")); next.left != want {
		tb.Fatalf("the paw on w: %v, want %v", next.left, want)
	}
}

// The keycaps: at most six, the newest last; the letter uppercased on a cap, ⌫
// and ↵ for backspace and enter, a bar on the space bar's; each comes to rest
// above the board over its own key and stays 340 + 700 + 300 ms.
func TestCatKeycaps(tb *testing.T) {
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	var keys []CatKeycap
	for i, key := range []string{"a", "s", "d", "f", "g", "h", "j", "k"} {
		keys = catKeycapsAdd(keys, key, now.Add(time.Duration(i)*100*time.Millisecond), false)
	}
	if catKeycapsMax != 6 || len(keys) != 6 || keys[0].Key != "d" || keys[5].Key != "k" {
		tb.Fatalf("the six: %+v", keys)
	}
	if catKeycapsAdd(nil, "", now, false) != nil {
		tb.Fatal("a tool's key sent a keycap flying")
	}
	if wrong := catKeycapsAdd(nil, "x", now, true); len(wrong) != 1 || !wrong[0].Wrong {
		tb.Fatalf("a wrong keycap: %+v", wrong)
	}
	for key, want := range map[string]string{"q": "Q", "1": "1", "back": "⌫", "enter": "↵", "space": "", "'": "'"} {
		if got := catKeycapText(key); got != want {
			tb.Fatalf("%q's keycap says %q, want %q", key, got, want)
		}
	}
	// Every cap of the page's keys comes to rest above the board, inside the picture.
	for _, key := range []string{"q", "a", "z", "1", "0", "p", "l", "m", "space", "'", "."} {
		b, _ := catKeyBoxFor(key)
		to := catCapTarget(b)
		if bottom := to.y + catCapSize/2; bottom >= catCaseTop {
			tb.Fatalf("%q's keycap at %v is down on the board (top %v)", key, to, catCaseTop)
		}
		if to.x < 0 || to.x > catRefW || to.y < 0 {
			tb.Fatalf("%q's keycap at %v is off the picture", key, to)
		}
	}
	if catCapWidth("space") <= catCapWidth("q") {
		tb.Fatal("the space bar's keycap is not wider")
	}
	// A key lights as the paw lands and stays 250 ms; its keycap lives 340+700+300 ms.
	tap := now
	hits := func(d time.Duration) bool {
		_, ok := catHits(now.Add(d), []CatKeycap{{Key: "q", At: tap}})[catKeyID("q")]
		return ok
	}
	if hits(catDropTime - time.Millisecond) {
		tb.Fatal("the key lit before the paw landed")
	}
	if !hits(catDropTime) || !hits(catDropTime+catHitTime-time.Millisecond) {
		tb.Fatal("the key isn't lit while it should be")
	}
	if hits(catDropTime + catHitTime) {
		tb.Fatal("the key is still lit")
	}
	if catCapTime != catCapPop+catCapHold+catCapFade {
		tb.Fatalf("a keycap lives %v", catCapTime)
	}
	if catCapTime != 1340*time.Millisecond {
		tb.Fatalf("a keycap lives %v", catCapTime)
	}
	if catDropTime != 70*time.Millisecond || catHoldTime != 60*time.Millisecond || catRetractTime != 160*time.Millisecond {
		tb.Fatalf("a tap: %v %v %v", catDropTime, catHoldTime, catRetractTime)
	}
	if catPawTime != 290*time.Millisecond {
		tb.Fatalf("a tap takes %v: 70 down + 60 on the key + 160 back", catPawTime)
	}
}

// The faces: surprised for 450 ms at a wrong word, happy for 900 ms at a right
// screen, a blink now and then 2.5 to 6 seconds apart, and the sleep picture
// eight seconds after the last of them; the round's start counts too.
func TestCatFaces(tb *testing.T) {
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	base := catState{since: now.Add(-time.Second)}
	if f := catPoseAt(now, base, false).face; f != catFaceBase {
		tb.Fatalf("nothing happened: %v", f)
	}
	wrong := base
	wrong.wrong = now.Add(-catWrongTime / 2)
	if f := catPoseAt(now, wrong, false).face; f != catFaceSurprised {
		tb.Fatalf("a wrong word: %v", f)
	}
	wrong.wrong = now.Add(-catWrongTime)
	if f := catPoseAt(now, wrong, false).face; f != catFaceBase {
		tb.Fatalf("a wrong word 450 ms ago: %v", f)
	}
	right := base
	right.right = now.Add(-catHappyTime / 2)
	if f := catPoseAt(now, right, false).face; f != catFaceHappy {
		tb.Fatalf("a right screen: %v", f)
	}
	// The hop lifts the picture and comes back.
	if h := catPoseAt(right.right.Add(200*time.Millisecond), right, false).hop; h <= 0 {
		tb.Fatalf("the happy hop: %v", h)
	}
	if h := catPoseAt(right.right.Add(catHopTime), right, false).hop; h != 0 {
		tb.Fatalf("the hop is still up: %v", h)
	}
	// The wrong word shakes it side to side.
	shaken := base
	shaken.wrong = now.Add(-100 * time.Millisecond)
	if s := catPoseAt(now, shaken, false).shake; s == 0 {
		tb.Fatal("the wrong word didn't shake")
	}

	// Blinks: each wait is 2.5 to 6 seconds, the eyes shut 120 ms.
	anchor := now
	at := anchor
	for i := 0; i < 8; i++ {
		gap := catBlinkGap(at)
		if gap < 2500*time.Millisecond || gap > 6*time.Second {
			tb.Fatalf("blink %d waits %v", i, gap)
		}
		at = at.Add(gap)
		if !catBlinksAt(at.Add(catBlinkTime/2), anchor) {
			tb.Fatalf("blink %d at %v is not shut", i, at)
		}
		if at.After(anchor.Add(catStillAfter - time.Second)) {
			break // past the eight seconds the cat sleeps, not blinks
		}
	}
	if catBlinkTime != 120*time.Millisecond {
		tb.Fatalf("a blink is %v", catBlinkTime)
	}

	// Eight seconds after the round's start with nothing typed: asleep.
	sleepy := catState{since: now.Add(-catStillAfter)}
	pose := catPoseAt(now, sleepy, false)
	if !pose.asleep || pose.face != catFaceSleep || pose.moving {
		tb.Fatalf("eight seconds after the start: %+v", pose)
	}
	if pose.left != catPawSleep(CatLeft) || pose.right != catPawSleep(CatRight) {
		tb.Fatalf("a sleeping cat's paws: %v %v", pose.left, pose.right)
	}
}

// The cat sits still eight seconds after the last key, wrong word or right
// screen, and the page asks for no frame until the next key; before that it
// moves. Reduce Motion changes the face but nothing moves.
func TestCatSitsStillWhenIdle(tb *testing.T) {
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	arm := catArm{key: "a", from: catPawHome(CatLeft), target: catDropPoint(catKeyBoxOf("a")), at: now.Add(-time.Millisecond)}
	for _, tc := range []struct {
		st     catState
		moving bool
	}{
		{catState{since: now.Add(-time.Second)}, true},
		{catState{since: now.Add(-catStillAfter + time.Millisecond)}, true},
		{catState{since: now.Add(-catStillAfter)}, false},
		{catState{since: now.Add(-time.Minute)}, false},
		{catState{since: now.Add(-time.Minute), arms: [2]catArm{arm, {}}}, true},
		{catState{since: now.Add(-time.Minute), wrong: now.Add(-time.Second)}, true},
		{catState{since: now.Add(-time.Minute), right: now.Add(-time.Second)}, true},
		{catState{since: now.Add(-time.Minute), wrong: now.Add(-catStillAfter)}, false},
		{catState{since: now.Add(-time.Minute), right: now.Add(-catStillAfter)}, false},
		{catState{}, true},
	} {
		pose := catPoseAt(now, tc.st, false)
		if pose.moving != tc.moving {
			tb.Fatalf("%+v: moving %v, want %v", tc.st, pose.moving, tc.moving)
		}
		if !tc.moving && !pose.asleep {
			tb.Fatalf("%+v: still but not asleep", tc.st)
		}
	}
	if catStillAfter != 8*time.Second {
		tb.Fatalf("the cat rests after %v, not eight seconds", catStillAfter)
	}

	// Reduce Motion: no paw, press, hop or shake, but the face still changes.
	tapped := catState{since: now.Add(-time.Second), arms: [2]catArm{arm, {}}}
	motionless := catPoseAt(now, tapped, true)
	if motionless.moving || motionless.press != 0 || motionless.hop != 0 || motionless.shake != 0 {
		tb.Fatalf("Reduce Motion moves: %+v", motionless)
	}
	if motionless.left != catPawHome(CatLeft) || motionless.right != catPawHome(CatRight) {
		tb.Fatalf("Reduce Motion moved a paw: %v %v", motionless.left, motionless.right)
	}
	if motionless.leftSX != 1 || motionless.leftSY != 1 {
		tb.Fatalf("Reduce Motion squashed a paw: %v %v", motionless.leftSX, motionless.leftSY)
	}
	surprised := tapped
	surprised.wrong = now.Add(-time.Millisecond)
	if f := catPoseAt(now, surprised, true).face; f != catFaceSurprised {
		tb.Fatalf("Reduce Motion hid the surprised face: %v", f)
	}
	if f := catPoseAt(now, catState{since: now.Add(-catStillAfter)}, true).face; f != catFaceSleep {
		tb.Fatalf("Reduce Motion hid the sleep face: %v", f)
	}
}

// A key that isn't the letter to type is the one the board turns red; space,
// delete and the rest aren't judged, and a key on a full word types nothing.
func TestCatWrongKey(tb *testing.T) {
	s := NewSlots("is")
	if !catKeyWrong("x", s) {
		tb.Fatal("x on is is not wrong")
	}
	if catKeyWrong("i", s) {
		tb.Fatal("i on is is wrong")
	}
	if catKeyWrong("space", s) || catKeyWrong("back", s) || catKeyWrong("enter", s) {
		tb.Fatal("a key that types no letter was judged")
	}
	s.Type('i')
	if catKeyWrong("s", s) || !catKeyWrong("a", s) {
		tb.Fatalf("after i: s and a")
	}
	full := NewSlots("is")
	full.Type('i')
	full.Type('s')
	if catKeyWrong("x", full) {
		tb.Fatal("a key on a full word was judged wrong")
	}
	marked := NewSlots("is")
	marked.Type('x')
	marked.check()
	if !marked.Wrong[0] || !catKeyWrong("a", marked) || catKeyWrong("i", marked) {
		tb.Fatal("a key on a wrong word: the word's first letter is the one to type")
	}
	colors := features.Colors{Online: ui.Hex("#5F8A6A"), Danger: ui.Hex("#B33A3A")}
	if catLit(true, colors) != colors.Danger || catLit(false, colors) != colors.Online {
		tb.Fatal("the flash colors")
	}
}

// The cat's lane is the old cat's 136 points at 420 wide, the picture scaling
// with it, so 这句怎么记 keeps the lines it showed before ( v6); the slots
// give up exactly what they gave up then, and only a window tall enough to show
// the card in full lets the cat grow, up to 200 points.
func TestCatLaneInTheOldHeight(tb *testing.T) {
	m, p, col := widePage()
	m.Settings.HideSplitHelp = true
	m.Start(ModeWord)
	p.focus = true
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 700)
	m.now = tt.Now

	// The old page: a short window gave 96 (74 roomy), otherwise catLane 136;
	// the slots gave up at most 74 points of the cat's lane.
	oldSlots := func(w, h int) float32 {
		rows := float32(300)
		if w >= roomyFrom {
			rows = max(180, float32(h)*0.28)
		}
		oldLane := float32(136)
		if h < 640 {
			oldLane = 96
			if w >= roomyFrom {
				oldLane = 74
			}
		}
		return max(150, rows-min(oldLane, 74))
	}

	for _, size := range [][2]int{{420, 480}, {420, 700}, {420, 760}, {760, 700}, {1100, 900}} {
		tt.SetSize(size[0], size[1])
		tt.Frame()
		tt.Frame()
		cat, ok := tt.Find(t().CardsTypingCat)
		if !ok {
			tb.Fatalf("%dx%d: no cat", size[0], size[1])
		}
		if want := oldSlots(size[0], size[1]); p.slotsHeight() != want {
			tb.Fatalf("%dx%d: the slots keep %v points, the old page kept %v", size[0], size[1], p.slotsHeight(), want)
		}
		if size[0] == 420 && size[1] == 700 {
			if cat.H > 140 {
				tb.Fatalf("the cat keeps %v points at 420x700, more than the old lane's 136", cat.H)
			}
			if head := catHeadW * min(cat.H/catSceneH, cat.W/catSceneW); head < 70 || head > 80 {
				tb.Fatalf("the head is %v points at 420x700 (lane %v)", head, cat.H)
			}
		}
		if size[0] == 760 && size[1] == 700 && cat.H != catLane {
			tb.Fatalf("a wide page grew the cat to %v without the height for it", cat.H)
		}
	}

	// A window tall enough for the card to show in full has room over for the
	// cat, up to catLaneMax.
	tt.SetSize(420, 1024)
	tt.Frame()
	tt.Frame()
	cat, ok := tt.Find(t().CardsTypingCat)
	if !ok || cat.H != catLaneMax {
		tb.Fatalf("at 420x1024 the cat has %v points, want %v", cat.H, catLaneMax)
	}

	// Narrower than 420 the lane scales down, not up.
	tt.SetSize(380, 700)
	tt.Frame()
	tt.Frame()
	cat, _ = tt.Find(t().CardsTypingCat)
	if want := 380 * catLane / catLaneFor; cat.H > catLane || cat.H > want+0.5 {
		tb.Fatalf("at 380 wide the cat has %v points, want about %v", cat.H, want)
	}
}

// A key typed on the page taps the cat's paw for it, sends its keycap up (red
// for the wrong letter), and the cat keeps its own lane under the memory card,
// in a narrow window too, and none at all when it's turned off.
func TestCatTapsAndKeepsItsLane(tb *testing.T) {
	m, p, col := widePage()
	m.Settings.HideSplitHelp = true
	m.Start(ModeWord)
	p.focus = true
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 700)
	m.now = tt.Now
	tt.Frame()
	tt.Frame()
	// The first screen types "Is": x is the wrong letter, i the right one.
	tt.Key(0, ui.KeyX)
	if len(m.CatKeys) == 0 || !m.CatKeys[len(m.CatKeys)-1].Wrong || m.CatKeys[len(m.CatKeys)-1].Key != "x" {
		tb.Fatalf("after x: %+v", m.CatKeys)
	}
	if m.CatPaw != CatLeft {
		tb.Fatalf("x took the %v paw", m.CatPaw)
	}
	tt.Key(0, ui.KeyBackspace) // take the wrong letter back first
	if m.CatPaw != CatRight {
		tb.Fatalf("backspace took the %v paw", m.CatPaw)
	}
	tt.Key(0, ui.KeyI)
	if last := m.CatKeys[len(m.CatKeys)-1]; last.Wrong || last.Key != "i" {
		tb.Fatalf("after i: %+v", last)
	}
	if m.CatAt.IsZero() {
		tb.Fatal("the cat didn't tap")
	}
	tt.Key(0, ui.KeyP)
	if m.CatPaw != CatRight {
		tb.Fatalf("after p: %v", m.CatPaw)
	}
	tt.Key(0, ui.KeySpace)
	if m.CatPaw != CatRight && m.CatPaw != CatLeft { // the nearer paw
		tb.Fatalf("after space: %v", m.CatPaw)
	}
	// Six keycaps about the cat, the newest last.
	m.CatKeys = nil
	for _, key := range []string{"a", "s", "d", "f", "g", "h", "j"} {
		m.noteCat(key)
	}
	if len(m.CatKeys) != catKeycapsMax || m.CatKeys[len(m.CatKeys)-1].Key != "j" || m.CatKeys[0].Key != "s" {
		tb.Fatalf("the keycaps after seven keys: %+v", m.CatKeys)
	}

	for _, size := range [][2]int{{420, 480}, {420, 700}, {760, 700}} {
		tt.SetSize(size[0], size[1])
		tt.Frame()
		tt.Frame()
		cat, ok := tt.Find(t().CardsTypingCat)
		if !ok {
			tb.Fatalf("%dx%d: no cat", size[0], size[1])
		}
		if cat.H <= 0 || cat.W <= 0 || cat.Y+cat.H > float32(size[1])+1 {
			tb.Fatalf("%dx%d: cat at %v", size[0], size[1], cat)
		}
		slots, ok := tt.Find(t().PageAnswer(len(m.Slots.Answer)))
		if !ok {
			tb.Fatalf("%dx%d: no slots", size[0], size[1])
		}
		if cat.Y < slots.Y+slots.H-1 {
			tb.Fatalf("%dx%d: the cat at %v covers the slots at %v", size[0], size[1], cat, slots)
		}
	}

	m.Settings.TypingCat = false
	tt.Frame()
	tt.Frame()
	if _, ok := tt.Find(t().CardsTypingCat); ok {
		tb.Fatal("the cat is still drawn when turned off")
	}
	if p.catHeight() != 0 {
		tb.Fatal("the cat keeps its lane when turned off")
	}
}
