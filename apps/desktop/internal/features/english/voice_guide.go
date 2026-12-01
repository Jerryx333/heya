package english

import (
	"context"
	"encoding/json"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

const spokenContentURL = "x-apple.systempreferences:com.apple.preference.universalaccess?SpokenContent"

type voiceStatus struct {
	Voice   string `json:"voice"`
	Premium bool   `json:"premium"`
}

// RefreshVoice is optional and independent of practice/entry readiness. Even
// after dismissal it refreshes the service's installed voice and our cache.
func (m *Model) RefreshVoice() {
	// The browser demo plays fixed assets and has no macOS voice settings.
	if runtime.GOOS == "js" {
		return
	}
	// At most one check runs at a time. A trigger while one is in flight is
	// coalesced into a single follow-up after it ends, so repeated focus
	// changes cannot pile up requests (review of).
	if m.voiceChecking {
		m.voiceCheckAgain = true
		return
	}
	m.voiceChecking = true
	m.voiceCheckAgain = false
	m.voiceCheck++
	check := m.voiceCheck
	m.fc.Run(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
		defer cancel()
		data, err := m.fc.Get(ctx, "/api/audio/voice")
		var wire struct {
			Voice   string `json:"voice"`
			Premium *bool  `json:"premium"`
		}
		var status *voiceStatus
		if err == nil && json.Unmarshal(data, &wire) == nil && strings.TrimSpace(wire.Voice) != "" && wire.Premium != nil && *wire.Premium == (wire.Voice == "Ava (Premium)") {
			status = &voiceStatus{Voice: wire.Voice, Premium: *wire.Premium}
		}
		m.fc.Update(func() {
			m.voiceChecking = false
			if check == m.voiceCheck {
				m.voiceStatus = status
				if status != nil {
					m.Voice.useVoice(status.Voice)
				}
			}
			// If focus changed again while the check was running, run exactly
			// one more to pick up the latest voice, then stop.
			if m.voiceCheckAgain {
				m.voiceCheckAgain = false
				m.RefreshVoice()
			}
		})
	})
}

func (p *page) watchVoiceFocus(c *ui.Context) {
	active := c.WindowActive() && !c.WindowHidden()
	if p.voiceFocusKnown && active && !p.voiceFocused {
		p.m.RefreshVoice()
	}
	p.voiceFocusKnown, p.voiceFocused = true, active
}

func (p *page) voiceGuide(c *ui.Context, col features.Colors) {
	m := p.m
	if m.voiceStatus == nil || m.voiceStatus.Premium || m.Settings.HideVoiceGuide {
		return
	}
	ui.Column(c).FillWidth().Padding(14).Gap(10).
		Background(col.Card).Border(1, col.Line).Radius(features.BoxRadius).Children(func() {
		ui.Text(c, t().VoiceGuideTitle).FontSize(15).TextColor(col.InkStrong)
		ui.Text(c, t().VoiceGuideCurrent(m.voiceStatus.Voice)).FontSize(13).TextColor(col.Ink2).Wrap()
		ui.Text(c, t().VoiceGuideSteps).FontSize(12).TextColor(col.Ink2).Wrap()
		if wide(c, col, "voice-settings", t().VoiceGuideOpen, false).Clicked() {
			c.OpenURL(spokenContentURL)
		}
		if small(c, col, "voice-dismiss", t().VoiceGuideDismiss).Clicked() {
			s := m.Settings
			s.HideVoiceGuide = true
			m.SetSettings(s)
		}
	})
}
