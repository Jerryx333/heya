package english

import (
	"bytes"
	"image/png"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestKeySparkParticles(t *testing.T) {
	for _, effect := range keyEffectIDs {
		for _, strength := range []float64{1, 5} {
			for seed := range 100 {
				rng := rand.New(rand.NewPCG(uint64(seed), 57))
				particles := makeKeySparkParticles(effect, strength, 20, "a", rng.Float64)
				low, high := 0, 0
				switch effect {
				case "shockwave":
					low = 12
					if strength == 5 {
						low = 29
					}
					high = low
				case "power":
					low, high = 5, 15
					if strength == 5 {
						low, high = 8, 24
					}
				case "confetti":
					low, high = 20, 20
					if strength == 5 {
						low, high = 24, 24
					}
				case "fireworks":
					low, high = 20, 20
					if strength == 5 {
						low, high = 120, 120
					}
				}
				immediate := 0
				for _, p := range particles {
					if p.delay == 0 {
						immediate++
					}
				}
				if immediate < low || immediate > high {
					t.Fatalf("%s intensity=%v count=%d want %d..%d", effect, strength, immediate, low, high)
				}
				scale := 1 + 0.12*(strength-1)
				for _, p := range particles {
					if p.duration <= 0 || (p.duration > 1.2 && p.kind != "heat") || p.radius <= 0 || p.at(p.delay+p.duration).life != 0 {
						t.Fatalf("invalid particle: %+v", p)
					}
					switch p.kind {
					case "power":
						if math.Abs(p.vx) > scale || p.vy < -3.5*scale || p.vy > -1.5*scale || p.radius != 1.5 {
							t.Fatal(p)
						}
					case "paper":
						speed := math.Hypot(p.vx, p.vy)
						angle := math.Atan2(p.vy, p.vx) * 180 / math.Pi
						if speed < 11*scale-1e-9 || speed > 33*scale || angle < -125 || angle > -55 || p.drag != 0.9 || p.duration != 70.0/60 {
							t.Fatal(p)
						}
						found := false
						for _, color := range confettiColors {
							found = found || p.color == color
						}
						if !found {
							t.Fatal("palette", p.color)
						}
					case "firework":
						speed := math.Hypot(p.vx, p.vy)
						if p.duration < 0.8 || (p.duration > 1.2 && p.kind != "heat") || speed < 1.8*scale-1e-9 || speed > 3.6*scale+1e-9 || p.y > -28 {
							t.Fatal(p)
						}
					case "square", "streak":
						if p.gravity < 700.0/3600 || p.gravity > 980.0/3600 || p.drag < 0.984 || p.drag > 0.995 || p.vy >= 0 {
							t.Fatal(p)
						}
					}
				}
			}
		}
	}
	for _, combo := range []int{0, 9, 10, 20} {
		particles := makeKeySparkParticles("shockwave", 5, combo, "a", func() float64 { return 0.5 })
		embers, waves, ghosts := 0, 0, 0
		for _, p := range particles {
			if p.kind == "ember" {
				embers++
			}
			if p.kind == "wave" {
				waves++
			}
			if p.kind == "ghost" {
				ghosts++
			}
		}
		if embers == 0 || waves != map[bool]int{true: 1}[combo > 0 && combo%3 == 0] || ghosts != 1 {
			t.Fatal("shockwave components", combo, embers, waves, ghosts)
		}
	}
}

func TestKeySparkFramePhysics(t *testing.T) {
	// 对照三个原项目的逐帧更新，而不是复制解析公式。
	for _, kind := range []string{"power", "paper", "square", "ember", "firework"} {
		p := keySparkParticle{kind: kind, vx: 4, vy: -3, radius: 2, gravity: 0.2, drag: 0.95, duration: 1.2}
		x, y, vx, vy, alpha := 0.0, 0.0, p.vx, p.vy, 1.0
		for frame := 1; frame <= 30; frame++ {
			switch kind {
			case "power":
				vy += 0.075
				x += vx
				y += vy
				alpha *= 0.96
			case "paper":
				x += vx
				y += vy + 2.7
				vx *= p.drag
				vy *= p.drag
			default:
				vy += p.gravity
				vx *= p.drag
				vy *= p.drag
				x += vx
				y += vy
			}
			got := p.at(float64(frame) / 60)
			if math.Abs(got.x-x) > 1e-9 || math.Abs(got.y-y) > 1e-9 {
				t.Fatalf("%s frame=%d got=%+v want=%v,%v", kind, frame, got, x, y)
			}
			if kind == "power" && math.Abs(got.life-alpha) > 1e-9 {
				t.Fatal("power fade", got)
			}
		}
	}
	p := makeKeySparkParticles("confetti", 1, 0, "", func() float64 { return 0.5 })[0]
	if p.paperCorners(0.1) == p.paperCorners(0.2) {
		t.Fatal("paper has no wobble/tilt")
	}
}

func TestKeyEffectSettingsMigration(t *testing.T) {
	if DefaultSettings().KeyEffect != "confetti" {
		t.Fatal("default")
	}
	for _, value := range []string{"", "party", "explosion", "unknown", "shockwave", "power", "confetti", "fireworks", "off"} {
		path := filepath.Join(t.TempDir(), "settings.json")
		body := `{"particles":false}`
		if value != "" {
			body = `{"particles":false,"keyEffect":"` + value + `"}`
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		s := LoadSettings(path)
		want := value
		switch value {
		case "", "party", "explosion", "unknown":
			want = "confetti"
		}
		if normalizeKeyEffect(value) != want {
			t.Fatalf("normalize %q: want %s", value, want)
		}
		if s.KeyEffect != want || s.Particles {
			t.Fatalf("migration %s: %+v", value, s)
		}
		s.Save(path)
		if LoadSettings(path) != s {
			t.Fatal("round trip")
		}
	}
	m, _, _ := widePage()
	defer m.Hidden()
	m.Settings.Particles = false
	m.noteKeySpark(0)
	if len(m.keyBursts) == 0 {
		t.Fatal("reward confetti disables key effect")
	}
	m.Settings.KeyEffect = "off"
	m.noteKeySpark(0)
	if len(m.keyBursts) != 0 {
		t.Fatal("off generated particles")
	}
}

func TestKeySparkIntensity(t *testing.T) {
	for _, tc := range []struct {
		delta float64
		combo int
		want  float64
	}{
		{500, 0, 1}, {50, 20, 5}, {100, 10, 34.0 / 9}, {math.MaxFloat64, 0, 1},
		{math.Inf(1), 0, 1}, {math.NaN(), 0, 1}, {-100, 999, 5},
	} {
		if got := keySparkIntensity(tc.delta, tc.combo); math.Abs(got-tc.want) > 0.0001 || math.IsNaN(got) {
			t.Fatalf("delta %v combo %d: %v want %v", tc.delta, tc.combo, got, tc.want)
		}
	}
}

func TestKeySparkLimitAndOrigin(t *testing.T) {
	m, _, _ := widePage()
	clock := time.Unix(1000, 0)
	m.now = func() time.Time { return clock }
	m.Combo = 20
	m.sparkOrigins = map[int]keySparkPoint{0: {123, 234}}
	for key := range 100 {
		m.Keys = key
		m.noteKeySpark(0)
	}
	count := 0
	for _, burst := range m.keyBursts {
		count += len(burst.particles)
	}
	if count != 500 {
		t.Fatalf("总粒子数 %d", count)
	}
	m.sparkOrigins[0] = keySparkPoint{999, 999}
	if m.keyBursts[0].origin != (keySparkPoint{123, 234}) {
		t.Fatal("粒子跟着格子移动")
	}
	m.pruneKeySparks(clock.Add(4 * time.Second))
	if len(m.keyBursts) != 0 {
		t.Fatal("过期粒子未清空")
	}
	m.noteKeySpark(0)
	m.Hidden()
	if len(m.keyBursts) != 0 {
		t.Fatal("离开没有清空粒子")
	}
}

func TestKeySparkOverlayClipAndInput(tb *testing.T) {
	m, p, col := widePage()
	m.Start(ModeSentence)
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 480)
	m.now = tt.Now
	tt.Frame()
	tt.Frame()
	bar, ok := tt.Find(t().CardsRead)
	if !ok {
		tb.Fatal("没有工具栏")
	}
	before := append([]byte(nil), tt.Image().Pix...)
	// 圆跨过工具栏上沿，检验覆盖层的裁切，不依赖随机轨迹刚好碰边。
	m.keyBursts = []keySparkBurst{{at: tt.Now(), origin: keySparkPoint{200, float64(bar.Y) - 2},
		particles: []keySparkParticle{{kind: "ember", radius: 20, drag: 0.99, duration: 1, color: 0xf7ad31}}}}
	tt.Frame()
	after := tt.Image()
	changed := 0
	for y := 0; y < after.Bounds().Dy(); y++ {
		for x := 0; x < after.Bounds().Dx(); x++ {
			i := after.PixOffset(x, y)
			if bytes.Equal(before[i:i+4], after.Pix[i:i+4]) {
				continue
			}
			changed++
			if float32(y) >= bar.Y {
				tb.Fatalf("粒子盖住工具栏：%d,%d bar=%+v", x, y, bar)
			}
		}
	}
	if changed == 0 {
		tb.Fatal("覆盖层在格子外不可见")
	}
	if err := tt.Click(t().PageShowAnswer); err != nil {
		tb.Fatal(err)
	}
	if !m.HintShown {
		tb.Fatal("覆盖层拦截了工具栏点击")
	}
	m.Hidden()
}

func TestKeySparksStayOnTypedSlotAndExpire(t *testing.T) {
	m, _, _ := widePage()
	m.Start(ModeSentence)
	clock := time.Unix(1000, 0)
	m.now = func() time.Time { return clock }
	m.Type('i')
	clock = clock.Add(100 * time.Millisecond)
	m.Combo = 10
	m.Type('s')
	if m.Slots.Active != 1 || len(m.keyBursts) != 2 || m.keyBursts[1].slot != 0 || m.keyBursts[1].intensity <= 3 {
		t.Fatalf("active=%d bursts=%+v", m.Slots.Active, m.keyBursts)
	}
	m.Delete()
	if len(m.keyBursts) != 2 {
		t.Fatal("删除产生了火花")
	}
	clock = clock.Add(time.Hour)
	m.Type('s')
	if len(m.keyBursts) != 1 {
		t.Fatal("旧火花未清理")
	}
	m.Settings.KeyEffect = "off"
	m.Type('t')
	if len(m.keyBursts) != 0 {
		t.Fatal("关闭特效仍产生火花")
	}
	m.Hidden()
	if !m.lastSparkKey.IsZero() {
		t.Fatal("离开未重置按键时间")
	}
}

// 真实练习页、真实输入入口，固定时钟截图；无网络、无原生窗口。
func TestKeySparkShotsAndMotion(t *testing.T) {
	var images [][]byte
	for _, effect := range keyEffectIDs[:4] {
		m, p, col := widePage()
		m.Settings.KeyEffect = effect
		m.Settings.TypingCat = false // 打字小猫另有测试：这里只比火花，尾巴摆动会算成不同画面
		m.Start(ModeSentence)
		p.focus = true
		tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 720, 800)
		m.now = tt.Now
		tt.Frame()
		tt.Frame()
		m.Combo = 20
		gap := 100 * time.Millisecond
		for i, key := range []ui.Key{ui.KeyI, ui.KeyS, ui.KeyT, ui.KeyH, ui.KeyE, ui.KeyB, ui.KeyO} {
			if i > 0 {
				tt.Advance(gap)
			}
			m.Combo = 20
			tt.Key(0, key)
		}
		if m.Slots.Inputs[0] != "is" || m.Slots.Inputs[1] != "the" || m.Slots.Inputs[2] != "bo" || m.Slots.Active != 2 || len(m.keyBursts) == 0 {
			t.Fatalf("按键没有进入练习页：inputs=%v active=%d bursts=%v", m.Slots.Inputs, m.Slots.Active, m.keyBursts)
		}
		tt.Advance(150 * time.Millisecond)
		withSparks := append([]byte(nil), tt.Image().Pix...)
		var image bytes.Buffer
		if err := png.Encode(&image, tt.Image()); err != nil {
			t.Fatal(err)
		}
		images = append(images, append([]byte(nil), image.Bytes()...))
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			name := "key-effect-" + effect + ".png"
			if err := os.WriteFile(filepath.Join(dir, name), image.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
		}
		tt.SetPreferences(ui.Preferences{ReduceMotion: true})
		tt.Frame()
		reduced := append([]byte(nil), tt.Image().Pix...)
		if bytes.Equal(withSparks, reduced) {
			t.Fatal("输入后没有可见的火花")
		}
		m.Settings.KeyEffect = "off"
		tt.SetPreferences(ui.Preferences{})
		tt.Frame()
		if !bytes.Equal(reduced, tt.Image().Pix) {
			t.Fatal("减少动态效果与关闭特效的画面不一致")
		}
		m.Hidden()
	}
	if bytes.Equal(images[0], images[1]) {
		t.Fatal("不同样式画面未变化")
	}
}

// 设置预览复用真实渲染器；关闭、减少动态效果和离页都取消。
func TestKeyEffectPreview(t *testing.T) {
	m, p, _ := widePage()
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() { p.keyEffectPreview(c) })
	}, 420, 160)
	m.now = tt.Now
	tt.Frame()
	tt.Frame()
	for _, effect := range keyEffectIDs {
		p.previewKeyEffect(effect, false)
		tt.Frame()
		if (len(p.effectPreview.particles) > 0) != (effect != "off") {
			t.Fatal("preview", effect)
		}
		tt.Advance(1500 * time.Millisecond)
		if len(p.effectPreview.particles) != 0 {
			t.Fatal("preview did not expire", effect)
		}
	}
	p.previewKeyEffect("fireworks", true)
	if len(p.effectPreview.particles) != 0 {
		t.Fatal("reduced motion generated preview")
	}
	p.previewKeyEffect("power", false)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	if len(p.effectPreview.particles) != 0 {
		t.Fatal("reduced motion did not clear preview")
	}
	p.previewKeyEffect("shockwave", false)
	p.Hidden()
	if len(p.effectPreview.particles) != 0 {
		t.Fatal("hidden preview")
	}
}
