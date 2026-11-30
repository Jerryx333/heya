package english

import (
	"fmt"
	"github.com/egoist/mygo/ui"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// 正常测试只验收参数；显式 HEYA_KEY_FRAMES 才输出 4×120 帧。
// 固定时钟经过真实按键入口；Combo 注入 1..25，模拟已有答对连击而不改变判分。
func TestKeyEffectFrames(t *testing.T) {
	dir := os.Getenv("HEYA_KEY_FRAMES")
	if dir == "" {
		t.Skip("HEYA_KEY_FRAMES unset")
	}
	for _, effect := range keyEffectIDs[:4] {
		m, p, col := widePage()
		m.Settings.KeyEffect = effect
		m.Start(ModeSentence)
		p.focus = true
		tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 720, 800)
		m.now = tt.Now
		tt.Frame()
		tt.Frame()
		start := tt.Now()
		keys := []rune("istheboardliveinproduction")[:25]
		next := 0
		frameDir := filepath.Join(dir, "key-effect-"+effect+"-frames")
		if err := os.MkdirAll(frameDir, 0700); err != nil {
			t.Fatal(err)
		}
		for frame := 0; frame < 120; frame++ {
			target := start.Add(time.Duration(frame) * time.Second / 30)
			for next < len(keys) {
				at := 100*time.Millisecond + time.Duration(min(next, 3))*320*time.Millisecond + time.Duration(max(0, next-3))*100*time.Millisecond
				event := start.Add(at)
				if event.After(target) {
					break
				}
				tt.Advance(event.Sub(tt.Now()))
				m.Combo = next + 1
				tt.Key(0, ui.KeyA+ui.Key(keys[next]-'a'))
				next++
			}
			tt.Advance(target.Sub(tt.Now()))
			// 保留题目与格子周围火星；不含顶栏、记法卡与工具栏。
			crop := tt.Image().SubImage(image.Rect(0, 100, 720, 400))
			path := filepath.Join(frameDir, fmt.Sprintf("%03d.png", frame))
			file, err := os.Create(path)
			if err != nil {
				t.Fatal(err)
			}
			err = png.Encode(file, crop)
			closeErr := file.Close()
			if err != nil {
				t.Fatal(err)
			}
			if closeErr != nil {
				t.Fatal(closeErr)
			}
		}
		if next != 25 || m.Keys != 25 {
			t.Fatalf("按键未完整进入页面：%d / %d", next, m.Keys)
		}
		m.Hidden()
	}
}

func TestShockwaveReference(t *testing.T) {
	for _, tc := range []struct {
		heat  float64
		color uint32
	}{{0, 0xffcc70}, {0.42, 0xff923a}, {0.74, 0xff4c26}, {1, 0xff2018}} {
		if shockHeatColor(tc.heat) != tc.color {
			t.Fatal("heat ramp", tc)
		}
	}
	count := func(ps []keySparkParticle, kind string) int {
		n := 0
		for _, p := range ps {
			if p.kind == kind {
				n++
			}
		}
		return n
	}
	for key := 1; key <= 26; key++ {
		ps := makeKeySparkParticles("shockwave", 1, key, "a", func() float64 { return 0.5 }, keySparkEmission{key: key, milestone: key == 25, line: ui.Rect{X: -250, Y: -20, W: 260, H: 30}})
		waves := 0
		if key%3 == 0 {
			waves++
		}
		if key == 25 {
			waves++
		}
		if count(ps, "wave") != waves || count(ps, "strike") != 1+map[bool]int{true: 1}[key == 25] || count(ps, "ember") == 0 {
			t.Fatal("cadence", key, ps)
		}
		for _, p := range ps {
			if p.kind == "heat" && p.line.W != 260 {
				t.Fatal("heat line", p)
			}
			if p.kind == "ghost" {
				want := uint32(0x4d93f8)
				if key >= 8 {
					want = 0xf7ad31
				}
				if key >= 20 {
					want = 0xf25a5a
				}
				if p.color != want || p.at(0).radius <= p.at(0.2).radius {
					t.Fatal("ghost", p)
				}
			}
		}
		if key == 25 && count(ps, "square") < 30 {
			t.Fatal("25 combo burst missing")
		}
	}
	p := keySparkParticle{kind: "ghost", angle: 0.08, radius: 26, power: 1, duration: 0.24}
	if math.Abs(p.at(0.2).angle) >= math.Abs(p.at(0).angle) {
		t.Fatal("ghost rotation does not settle")
	}
	m, _, _ := widePage()
	defer m.Hidden()
	m.Settings.KeyEffect = "shockwave"
	m.Combo = 25
	m.Keys = 25
	m.noteKeySpark(0)
	first := len(m.keyBursts[0].particles)
	m.Keys++
	m.noteKeySpark(0)
	if len(m.keyBursts[1].particles) >= first {
		t.Fatal("milestone repeated at unchanged Combo")
	}
}

func TestShockwaveEmberTail(t *testing.T) {
	m, _, _ := widePage()
	defer m.Hidden()
	m.Settings.KeyEffect = "shockwave"
	clock := time.Unix(1000, 0)
	m.now = func() time.Time { return clock }
	m.Combo = 20
	m.Keys = 1
	m.noteKeySpark(0)
	pending := 0
	for _, p := range m.keyBursts[0].particles {
		if p.delay > 0 {
			pending++
			if p.at(0).life != 0 || p.at(p.delay).life <= 0 {
				t.Fatal("延迟余烬出生时刻", p)
			}
		}
	}
	if pending == 0 {
		t.Fatal("热浪没有持续补余烬")
	}
	clock = clock.Add(100 * time.Millisecond)
	m.Keys = 2
	m.noteKeySpark(0)
	for _, p := range m.keyBursts[0].particles {
		if p.delay > 0.1 {
			t.Fatal("新键没有取消旧行尚未出生的余烬")
		}
	}
	m.pruneKeySparks(clock.Add(4 * time.Second))
	if len(m.keyBursts) != 0 {
		t.Fatal("余烬没有到期")
	}
}
