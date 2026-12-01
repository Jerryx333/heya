package english

import (
	"encoding/json"
	"slices"
	"sync"
	"time"
)

// LoadEntry reads where the last round stopped and available packs.
func (m *Model) LoadEntry() {
	m.loaded = true
	m.enqueue(func() {
		// Fetch independent entry data concurrently.
		var s, p []byte
		var serr, perr error
		var wg sync.WaitGroup
		wg.Add(2)
		go func() { defer wg.Done(); s, serr = m.fc.Get(m.bg, "/api/session") }()
		go func() { defer wg.Done(); p, perr = m.fc.Get(m.bg, "/api/packs") }()
		wg.Wait()
		m.fc.Update(func() {
			m.entryIn = true
			var packs Catalog
			if perr == nil {
				perr = json.Unmarshal(p, &packs)
			}
			if perr != nil {
				m.CatalogLoaded = false
				m.Phase, m.Failure = Failed, perr
				return
			}
			m.applyCatalog(packs, true)

			if serr == nil {
				var got struct {
					Version int      `json:"version"`
					Session *Session `json:"session"`
					Today   *Today   `json:"today"`
				}
				if json.Unmarshal(s, &got) == nil {
					if got.Version > knownVersion {
						m.Phase = Outdated
						return
					}
					m.Session = got.Session
					if m.Session != nil && !slices.Contains(Modes, m.Session.Mode) {
						m.Session = nil // kept by an older Heya in the retired 今天的 3 句 mode
					}
					if got.Today != nil {
						m.Today = got.Today
					}
				}
			} else if m.Phase == Entry {
				m.Phase, m.Failure = Failed, serr
			}
		})
	})
}

// Loaded says the entry card was read once.
func (m *Model) Loaded() bool { return m.loaded }

// firstHold is the longest the entry card waits, the first time, for the
// companions' and the builds' first answers (the cloud may be slow).
const firstHold = 1500 * time.Millisecond

// EntryReady says the entry card may be drawn: the first time only once its
// parts have answered, so it comes in whole instead of card by card, each
// pushing the ones below. Later
// reads change it in place.
func (m *Model) EntryReady() bool {
	if m.Phase == Failed || m.Phase == Outdated || m.entryShown {
		return true
	}
	if !m.entryIn {
		return false
	}
	if (m.circleIn && m.buildsIn) || (!m.holdUntil.IsZero() && !m.now().Before(m.holdUntil)) {
		m.entryShown = true
	}
	return m.entryShown
}

// hold starts the first wait's clock and wakes the page when it runs out.
func (m *Model) hold() {
	if !m.holdUntil.IsZero() {
		return
	}
	m.holdUntil = m.now().Add(firstHold)
	go func() {
		time.Sleep(firstHold)
		m.fc.Update(func() {})
	}()
}
