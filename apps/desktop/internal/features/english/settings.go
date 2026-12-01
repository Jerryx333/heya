package english

import (
	"encoding/json"
	"os"
	"heya/apps/desktop/internal/features"
	"path/filepath"
	"slices"
)

// Settings are the page's own (example.invalid's 偏好 and 体验 tabs and its
// defaults), kept on this Mac in ~/.config/heya/english.json; the iPhone
// keeps its own.
type Settings struct {
	// KeySound is a pack's id in KeyPacks or "off"; defaults to tick.
	KeyEffect      string `json:"keyEffect"`
	KeySound       string `json:"keySound"`
	RewardSound    bool   `json:"rewardSound"`
	ErrorSound     string `json:"errorSound"` // duang, buzzer or off
	Particles      bool   `json:"particles"`
	Shake          bool   `json:"shake"`
	Combo          bool   `json:"combo"`
	AutoRead       bool   `json:"autoRead"`
	Rate           string `json:"rate"`      // 1, 0.75 or 0.5: the Mac makes the voice at that pace
	ReadTimes      int    `json:"readTimes"` // 1–3, 0.8 s apart
	ShowIPA        bool   `json:"showIpa"`
	ShowMemory     bool   `json:"showMemory"`
	ShowMeaning    bool   `json:"showMeaning"` // 兼容旧设置文件；Mac 已不再使用。
	HideVoiceGuide bool   `json:"hideVoiceGuide,omitempty"`
	// HideSplitHelp: the card saying how a sentence is cut was put away.
	HideSplitHelp bool `json:"hideSplitHelp,omitempty"`
	// TypingCat: the cat typing along at the side of the round, on unless turned off.
	TypingCat bool `json:"typingCat"`
	// Source is the course pack 自由练 takes its sentences from (	// english-use pack import); empty means no lesson is available.
	Source     string      `json:"source"`
	RoundSize  string      `json:"roundSize"`
	CustomSize string      `json:"customSize"`
	Stages     StageChoice `json:"stages"`
	// ThrowItem is what the 一起练 card throws, one of ThrowItems.
	ThrowItem string `json:"throwItem,omitempty"`
}

// Rates are the paces the voice is made at.
var Rates = []string{"1", "0.75", "0.5"}

func DefaultSettings() Settings {
	return Settings{KeyEffect: "confetti", RoundSize: "5", CustomSize: "5", Stages: StageChoice{true, true, true}, KeySound: "tick", RewardSound: true, ErrorSound: "duang", Particles: true, Shake: true, Combo: true,
		AutoRead: true, Rate: "1", ReadTimes: 1, ShowIPA: true, ShowMeaning: true, ShowMemory: true, TypingCat: true}
}

// defaultSettingsFile is ~/.config/heya/english.json, next to Heya's others.
func defaultSettingsFile() string {
	return features.ConfigFile("english.json")
}

// LoadSettings reads them; a field missing or not known keeps its default.
func LoadSettings(file string) Settings {
	s := DefaultSettings()
	if file == "" {
		return s
	}
	if data, err := os.ReadFile(file); err == nil {
		_ = json.Unmarshal(data, &s)
		// Before  the two sounds were on or off: off stays off, on takes
		// the default (a bool isn't read into the string, which keeps it).
		var old struct{ KeySound, ErrorSound any }
		if json.Unmarshal(data, &old) == nil {
			if old.KeySound == false {
				s.KeySound = "off"
			}
			if old.ErrorSound == false {
				s.ErrorSound = "off"
			}
		}
	}
	if !slices.ContainsFunc(KeyPacks(), func(p Pick) bool { return p.ID == s.KeySound }) {
		s.KeySound = DefaultSettings().KeySound
	}
	if !slices.ContainsFunc(WrongSounds(), func(p Pick) bool { return p.ID == s.ErrorSound }) {
		s.ErrorSound = DefaultSettings().ErrorSound
	}
	if !slices.Contains(Rates, s.Rate) {
		s.Rate = "1"
	}
	s.KeyEffect = normalizeKeyEffect(s.KeyEffect)
	s.ReadTimes = min(3, max(1, s.ReadTimes))
	return s
}

// Save keeps them; a failed save only means the next start has the defaults.
func (s Settings) Save(file string) {
	if file == "" {
		return
	}
	data, err := json.Marshal(s)
	if err != nil || os.MkdirAll(filepath.Dir(file), 0o700) != nil {
		return
	}
	tmp := file + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil && os.Rename(tmp, file) != nil {
		_ = os.Remove(tmp)
	}
}

// ComboTone is the colour a streak's level is drawn in.
type ComboTone int

const (
	ToneOnline ComboTone = iota
	ToneAccent
	ToneAmber
)

// ComboLevel is the streak's level (example.invalid's ComboCounter), slower than
// example.invalid's.
func ComboLevel(n int) (label string, tone ComboTone, glow bool) {
	switch {
	case n < 5:
		return "GREAT", ToneOnline, false
	case n < 10:
		return "AMAZING", ToneOnline, false
	case n < 20:
		return "UNSTOPPABLE", ToneAccent, false
	case n < 35:
		return "PERFECT", ToneAccent, true
	default:
		return "LEGENDARY", ToneAmber, true
	}
}

// ComboNote is which of the six rising notes a streak of n plays.
func ComboNote(n int) int { return (max(1, n)-1)%6 + 1 }
