package english

import (
	"github.com/egoist/mygo/audio"
	"math"
	"math/rand/v2"
)

type throwTone struct {
	f0, f1, duration, volume, delay float64
	filter                          string
}

// The demo's exponential frequency and gain ramps, including each noise
// filter. Generated in memory using sound.go's existing audio path.
func makeThrowSounds(rate int) map[string]*audio.Sound {
	specs := map[string][]throwTone{
		"whoosh": {{500, 2200, .24, .07, 0, "band"}},
		"egg":    {{3000, 5000, .05, .22, 0, "high"}, {170, 60, .13, .35, 0, ""}, {900, 300, .2, .22, .02, "low"}},
		"tomato": {{130, 42, .18, .5, 0, ""}, {700, 180, .28, .4, 0, "low"}},
		"leaf":   {{1800, 900, .09, .3, 0, "band"}, {220, 120, .06, .12, 0, ""}},
		"coffee": {{523, 523, .35, .09, 0, ""}, {784, 784, .5, .07, .1, ""}},
		"flower": {{988, 988, .5, .1, 0, ""}, {1319, 1319, .6, .08, .09, ""}, {1568, 1568, .7, .06, .18, ""}},
	}
	out := map[string]*audio.Sound{}
	for item, parts := range specs {
		samples := make([]float32, rate)
		for _, p := range parts {
			x1, x2, y1, y2 := 0.0, 0.0, 0.0, 0.0
			for i := 0; i < int(p.duration*float64(rate)); i++ {
				t := float64(i) / float64(rate)
				q := t / p.duration
				f := p.f0 * math.Pow(p.f1/p.f0, q)
				cycles := p.f0 * t
				if p.f0 != p.f1 {
					cycles = p.f0 * p.duration / math.Log(p.f1/p.f0) * (math.Pow(p.f1/p.f0, q) - 1)
				}
				v := math.Sin(2 * math.Pi * cycles)
				if p.filter != "" {
					x := rand.Float64()*2 - 1
					w := 2 * math.Pi * f / float64(rate)
					cs := math.Cos(w)
					alpha := math.Sin(w) / (2 * math.Pow(10, 1.0/20))
					a0 := 1 + alpha
					b0, b1, b2 := (1-cs)/2, 1-cs, (1-cs)/2
					if p.filter == "high" {
						b0, b1, b2 = (1+cs)/2, -(1 + cs), (1+cs)/2
					}
					if p.filter == "band" {
						b0, b1, b2 = alpha, 0, -alpha
					}
					v = (b0*x + b1*x1 + b2*x2 + 2*cs*y1 - (1-alpha)*y2) / a0
					x2, x1, y2, y1 = x1, x, y1, v
				}
				at := int(p.delay*float64(rate)) + i
				if at < len(samples) {
					samples[at] += float32(v * p.volume * math.Pow(.001/p.volume, q))
				}
			}
		}
		out[item] = audio.NewSound(rate, 1, samples)
	}
	return out
}
