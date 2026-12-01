package english

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"unicode"

	"github.com/egoist/mygo/audio"
	_ "github.com/egoist/mygo/audio/vorbis" // the sounds/ files are Ogg Vorbis
)

// Built-in keyboard and error sounds are synthesized. Optional recordings
// are read from the embedded sounds directory and absent files play silently.
//
//go:embed sounds
var soundFiles embed.FS

// Pick is a choice in a picker: its id, kept in the settings, and its name.
type Pick struct{ ID, Name string }

// KeyPacks lists the sound names used by both desktop and phone settings.
func KeyPacks() []Pick {
	return []Pick{
		{"off", t().SoundOff}, {"click", t().SoundClick}, {"typewriter", t().SoundTypewriter}, {"bubble", t().SoundBubble},
		{"tick", t().SoundTick},
		{"cherrymx-blue-abs", t().SoundBlueABS}, {"cherrymx-blue-pbt", t().SoundBluePBT},
		{"cherrymx-black-abs", t().SoundBlackABS}, {"cherrymx-black-pbt", t().SoundBlackPBT},
		{"cherrymx-brown-abs", t().SoundBrownABS}, {"cherrymx-brown-pbt", t().SoundBrownPBT},
		{"cherrymx-red-abs", t().SoundRedABS}, {"cherrymx-red-pbt", t().SoundRedPBT},
		{"mxblue-travel", t().SoundBlueFull}, {"mxblack-travel", t().SoundBlackFull},
		{"mxbrown-travel", t().SoundBrownFull}, {"cream-travel", t().SoundCreamFull}, {"nk-cream", t().SoundCream},
		{"holy-pandas", t().SoundPandas}, {"topre-purple-hybrid-pbt", t().SoundTopre},
		{"eg-crystal-purple", t().SoundCrystal}, {"eg-oreo", t().SoundOreo}, {"turquoise", t().SoundTurquoise},
	}

}

// WrongSounds are the wrong sounds.
func WrongSounds() []Pick {
	return []Pick{{"duang", t().SoundDuang}, {"buzzer", t().SoundBuzzer}, {"off", t().SoundOff}}

}

func synth(id string) bool {
	return id == "off" || id == "click" || id == "typewriter" || id == "bubble" || id == "tick"
}

// keyPack is a pack read in: its clips and which clip each key plays (a–z,
// back, enter, space, some punctuation).
type keyPack struct {
	clips []*audio.Sound
	keys  map[string]int
}

// clip is the one a key plays: its own, or a letter's at random.
func (p *keyPack) clip(key string) *audio.Sound {
	if i, ok := p.keys[key]; ok && i < len(p.clips) {
		return p.clips[i]
	}
	var letters []int
	for k, i := range p.keys {
		if r := []rune(k); len(r) == 1 && unicode.IsLetter(r[0]) {
			letters = append(letters, i)
		}
	}
	if len(letters) == 0 {
		return nil
	}
	return p.clips[letters[rand.IntN(len(letters))]]
}

// readPack cuts a pack's sound (mono at 44.1 kHz, as the script writes it)
// into its clips by english-keys.json.
func readPack(id string) (*keyPack, error) {
	data, err := soundFiles.ReadFile("sounds/keys/english-keys.json")
	if err != nil {
		return nil, err
	}
	var index map[string]struct {
		Clips [][2]int       `json:"clips"`
		Keys  map[string]int `json:"keys"`
	}
	if err := json.Unmarshal(data, &index); err != nil {
		return nil, err
	}
	entry, ok := index[id]
	if !ok {
		return nil, fmt.Errorf("english: no key pack %q", id)
	}
	ogg, err := soundFiles.ReadFile("sounds/keys/keys-" + id + ".ogg")
	if err != nil {
		return nil, err
	}
	pcm, err := decodeMono(ogg, 44100)
	if err != nil {
		return nil, fmt.Errorf("english: key pack %q: %w", id, err)
	}
	p := &keyPack{keys: entry.Keys}
	for _, span := range entry.Clips {
		start, n := span[0], span[1]
		if start < 0 || n <= 0 || start+n > len(pcm) {
			return nil, fmt.Errorf("english: key pack %q has a clip past its end", id)
		}
		// The clips share the decoded samples; nothing writes to them.
		p.clips = append(p.clips, audio.NewSound(44100, 1, pcm[start:start+n:start+n]))
	}
	for k, i := range p.keys {
		if i < 0 || i >= len(p.clips) {
			return nil, fmt.Errorf("english: key pack %q plays a clip it hasn't for %q", id, k)
		}
	}
	return p, nil
}

// decodeMono decodes a mono sound at rate into its samples.
func decodeMono(data []byte, rate int) ([]float32, error) {
	d, _, err := audio.NewDecoder(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if d.Channels() != 1 || d.SampleRate() != rate {
		return nil, fmt.Errorf("not mono at %d Hz (%d channels at %d Hz)", rate, d.Channels(), d.SampleRate())
	}
	var pcm []float32
	if n := d.Len(); n > 0 {
		pcm = make([]float32, 0, n)
	}
	buf := make([]float32, 4096)
	for {
		n, err := d.Read(buf)
		pcm = append(pcm, buf[:n]...)
		if errors.Is(err, io.EOF) {
			return pcm, nil
		}
		if err != nil {
			return nil, err
		}
		if n == 0 {
			return nil, io.ErrNoProgress
		}
	}
}

type sounds struct {
	once                                          sync.Once
	click, typewriter, bubble, tick, bonk, buzzer *audio.Sound
	throws                                        map[string]*audio.Sound
	packMu                                        sync.Mutex
	packID                                        string
	pack                                          *keyPack
	notes                                         [7]*audio.Sound
	chime                                         *audio.Sound
	// mute turns them all off (tests, and the page leaving the screen).
	mute atomic.Bool // read off the main thread too (the chime comes 200 ms late)
	// quiet is the tests': Hit ignores mute (the page need not be open).
	quiet atomic.Bool
}

func (s *sounds) load() {
	s.once.Do(func() {
		const rate = 44100
		// example.invalid's click: sine 800 → 600 Hz over 50 ms, gain 0.15 → 0.01 over 80 ms.
		s.click = tone(rate, 0.08, func(t float64) (float64, float64) {
			f := 800 - 200*math.Min(1, t/0.05)
			return math.Sin(2 * math.Pi * f * t), 0.15 * math.Pow(0.01/0.15, math.Min(1, t/0.08))
		})
		// Its typewriter: white noise through a 1 kHz low-pass, gain 0.15 →
		// 0.01 over 50 ms, 0.1 s of it.
		low := newLowPass(1000, rate)
		s.typewriter = tone(rate, 0.1, func(t float64) (float64, float64) {
			return low.next(rand.Float64()*2 - 1), 0.15 * math.Pow(0.01/0.15, math.Min(1, t/0.05))
		})
		// Its bubble: sine 400 → 1200 Hz (exponential) over 0.1 s, gain 0.1 → 0.01.
		s.bubble = tone(rate, 0.1, func(t float64) (float64, float64) {
			cycles := 400 * 0.1 / math.Log(3) * (math.Pow(3, t/0.1) - 1)
			return math.Sin(2 * math.Pi * cycles), 0.1 * math.Pow(0.1, t/0.1)
		})
		// Tick: after the key sound in a video the owner liked, a dull ~150 Hz knock (98% of its energy under 300 Hz over 21 keys, 93% for the first alone) with a faint 1.5 kHz ring.
		// 30 ms 缓冲：150 Hz 闷咚（衰减 5 ms）+ 0.25 倍 1500 Hz 泛音（3 ms）+ 0.15 倍噪声（0.4 ms）。
		// 起音 0.8 ms、末尾 3 ms 淡出、总增益 0.5；与 iPhone 同样从种子 1 逐样本推进 UInt32 LCG。
		// LCG: x = x * 1664525 + 1013904223（模 2^32），n = x / 2^32 * 2 - 1。
		var tickNoise uint32 = 1
		s.tick = tone(rate, 0.03, func(t float64) (float64, float64) {
			tickNoise = tickNoise*1664525 + 1013904223
			noise := float64(tickNoise)/4294967296*2 - 1
			attack := math.Min(1, t/0.0008)
			release := math.Min(1, math.Max(0, (0.03-t)/0.003))
			body := math.Sin(2*math.Pi*150*t) * math.Exp(-t/0.005)
			ring := 0.25 * math.Sin(2*math.Pi*1500*t) * math.Exp(-t/0.003)
			click := 0.15 * noise * math.Exp(-t/0.0004)
			return body + ring + click, 0.5 * attack * release
		})
		// Its buzzer: sawtooth 100 → 50 Hz over 0.3 s, gain 0.2 → 0.01.
		s.buzzer = tone(rate, 0.3, func(t float64) (float64, float64) {
			cycles := 100*t - 50/0.6*t*t
			return 2*math.Mod(cycles, 1) - 1, 0.2 * math.Pow(0.05, t/0.3)
		})
		s.bonk = tone(rate, 0.3, duang)
		s.throws = makeThrowSounds(rate)
		for n := 1; n <= 6; n++ {
			s.notes[n] = file(fmt.Sprintf("sounds/sfx_combo_%d.ogg", n))
		}
		s.chime = file("sounds/sfx_milestone_1.ogg")
	})
}

// Key plays a key in the picked sound: key is a–z, a digit or punctuation,
// back, enter or space; another plays a letter's.
func (s *sounds) Key(key, sound string) {
	switch sound {
	case "off":
	case "click":
		s.play(func() *audio.Sound { return s.click }, 1)
	case "typewriter":
		s.play(func() *audio.Sound { return s.typewriter }, 1)
	case "bubble":
		s.play(func() *audio.Sound { return s.bubble }, 1)
	case "tick":
		s.play(func() *audio.Sound { return s.tick }, 1)
	default:
		s.play(func() *audio.Sound {
			if p := s.Load(sound); p != nil {
				return p.clip(key)
			}
			return nil
		}, 1)
	}
}

func (s *sounds) Wrong(sound string) {
	switch sound {
	case "off":
	case "buzzer":
		s.play(func() *audio.Sound { return s.buzzer }, 1)
	default:
		s.play(func() *audio.Sound { return s.bonk }, 1)
	}
}

// Load reads a pack in, before its first key (the page calls it as it opens
// and as the pick changes); nil for a made sound or a pack not here.
func (s *sounds) Load(id string) *keyPack {
	s.load() // the made sounds and the streak's too, off the first key
	s.packMu.Lock()
	defer s.packMu.Unlock()
	if s.packID == id {
		return s.pack
	}
	s.packID, s.pack = id, nil
	if !synth(id) {
		s.pack, _ = readPack(id)
	}
	return s.pack
}

// Combo is the streak's note, up one with each screen typed right (0.5, as example.invalid).
func (s *sounds) Combo(n int) { s.play(func() *audio.Sound { return s.notes[ComboNote(n)] }, 0.5) }

// Hit is something thrown at me landing: a thud, a flower's chime.
// It plays whichever page is open, as it hits the whole window.
func (s *sounds) Hit(item string) {
	if s.quiet.Load() {
		return
	}
	s.load()
	if snd := s.throws[item]; snd != nil {
		snd.NewPlayer().SetVolume(1).Play()
	}
}

// Success is the whole sentence done (example.invalid's chime, quiet at 0.18).
func (s *sounds) Success() { s.play(func() *audio.Sound { return s.chime }, 0.18) }

func (s *sounds) play(pick func() *audio.Sound, volume float64) {
	if s.mute.Load() {
		return
	}
	s.load()
	if snd := pick(); snd != nil {
		snd.NewPlayer().SetVolume(volume).Play()
	}
}

func tone(rate int, seconds float64, sample func(t float64) (wave, gain float64)) *audio.Sound {
	n := int(seconds * float64(rate))
	out := make([]float32, n)
	for i := range out {
		w, g := sample(float64(i) / float64(rate))
		out[i] = float32(w * g)
	}
	return audio.NewSound(rate, 1, out)
}

func file(name string) *audio.Sound {
	data, err := soundFiles.ReadFile(name)
	if err != nil {
		return nil
	}
	snd, err := audio.DecodeSound(data)
	if err != nil {
		return nil
	}
	return snd
}

// duang is example.invalid's bonk: a triangle falling 150 → 100 Hz (exponential)
// over 0.2 s with a sine at 215 Hz, gain 0.2 → 0.01 over 0.25 s, 0.3 s of it
// (: the one before fell too far and too soon).
func duang(t float64) (float64, float64) {
	k := 0.2 / math.Log(1.5) // the cycles of a 150 Hz fall to 100 Hz over 0.2 s
	cycles := 150 * k * (1 - math.Pow(2.0/3, math.Min(t, 0.2)/0.2))
	if t > 0.2 {
		cycles += 100 * (t - 0.2)
	}
	triangle := 4*math.Abs(math.Mod(cycles, 1)-0.5) - 1
	return triangle + math.Sin(2*math.Pi*215*t), 0.2 * math.Pow(0.05, math.Min(t, 0.25)/0.25)
}

// lowPass is Web Audio's default low-pass (a biquad, Q 1 dB), for the
// typewriter's noise.
type lowPass struct{ b0, b1, b2, a1, a2, x1, x2, y1, y2 float64 }

func newLowPass(cutoff, rate float64) *lowPass {
	w := 2 * math.Pi * cutoff / rate
	alpha := math.Sin(w) / (2 * math.Pow(10, 1.0/20))
	a0 := 1 + alpha
	b0 := (1 - math.Cos(w)) / 2 / a0
	return &lowPass{b0: b0, b1: 2 * b0, b2: b0, a1: -2 * math.Cos(w) / a0, a2: (1 - alpha) / a0}
}

func (f *lowPass) next(x float64) float64 {
	y := f.b0*x + f.b1*f.x1 + f.b2*f.x2 - f.a1*f.y1 - f.a2*f.y2
	f.x2, f.x1, f.y2, f.y1 = f.x1, x, f.y1, y
	return y
}
