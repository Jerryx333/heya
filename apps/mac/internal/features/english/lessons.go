package english

import (
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strconv"
)

type StageChoice struct{ Word, Phrase, Sentence bool }

func (s StageChoice) valid() StageChoice {
	if !s.Word && !s.Phrase && !s.Sentence {
		s.Sentence = true
	}
	return s
}

type Lesson struct {
	Pack     string `json:"pack"`
	Lesson   int    `json:"lesson"`
	Title    string `json:"title"`
	Count    int    `json:"count"`
	Position int    `json:"position"`
	Studied  int    `json:"studied"`
}
type Course struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Lessons []Lesson `json:"lessons"`
}
type Catalog struct {
	Courses []Course `json:"courses"`
	Packs   []Pack   `json:"packs"`
	Current string   `json:"current"`
}

func (m *Model) applyCatalog(c Catalog, current bool) {
	m.CatalogLoaded = true
	m.Courses, m.Packs, m.Current = c.Courses, c.Packs, c.Current
	for i := range m.Courses {
		slices.SortStableFunc(m.Courses[i].Lessons, func(a, b Lesson) int {
			if a.Pack == c.Current && b.Pack != c.Current {
				return -1
			}
			if b.Pack == c.Current && a.Pack != c.Current {
				return 1
			}
			return a.Lesson - b.Lesson
		})
	}
	if current || m.selectedPack() == nil {
		m.Settings.Source = c.Current
	}
	if m.selectedPack() == nil {
		if len(m.Courses) > 0 && len(m.Courses[0].Lessons) > 0 {
			m.Settings.Source = m.Courses[0].Lessons[0].Pack
		} else if len(m.Packs) > 0 {
			m.Settings.Source = m.Packs[0].ID
		} else {
			m.Settings.Source = ""
		}
	}
}
func (m *Model) selectedPack() *Pack {
	for _, course := range m.Courses {
		for _, l := range course.Lessons {
			if l.Pack == m.Settings.Source {
				return &Pack{ID: l.Pack, Title: l.Title, Count: l.Count, Position: l.Position, Studied: l.Studied}
			}
		}
	}
	for _, p := range m.Packs {
		if p.ID == m.Settings.Source {
			return &p
		}
	}
	return nil
}
func (s Settings) lessonLimit(count int) (int, bool) {
	switch s.RoundSize {
	case "all":
		return 0, true
	case "custom":
		n, e := strconv.Atoi(s.CustomSize)
		return n, e == nil && n >= 1 && n <= count
	case "10":
		return 10, true
	case "20":
		return 20, true
	default:
		return 5, true
	}
}
func (m *Model) startLesson(mode Mode, restart bool) {
	m.Mode, m.Phase = mode, Loading
	// A round that is sent home (or replaced by a new Start) must not have
	// its late answers apply when they come back.
	m.roundEpoch++
	epoch := m.roundEpoch
	selected := m.Settings.Source
	m.enqueue(func() {
		data, err := m.fc.Get(m.bg, "/api/packs")
		var c Catalog
		if err == nil {
			err = json.Unmarshal(data, &c)
		}
		m.fc.Update(func() {
			if epoch != m.roundEpoch {
				return
			}
			if err != nil {
				m.Phase, m.Failure = Failed, err
				return
			}
			m.Settings.Source = selected
			m.applyCatalog(c, false)
			p := m.selectedPack()
			if p == nil || p.Count == 0 {
				m.Phase = Empty
				return
			}
			limit, ok := m.Settings.lessonLimit(p.Count)
			if !ok {
				m.Phase, m.Failure = Entry, nil
				return
			}
			m.roundPack, m.roundFrom, m.roundCount, m.LessonDone = p.ID, p.Position, p.Count, false
			m.enqueue(func() {
				if restart {
					body, _ := json.Marshal(map[string]any{"pack": p.ID, "restart": true})
					_, err = m.fc.Post(m.bg, "/api/lesson", body)
					if err != nil {
						m.fc.Update(func() {
							if epoch != m.roundEpoch {
								return
							}
							m.Phase, m.Failure = Failed, err
						})
						return
					}
					p.Position = 0
				}
				path := fmt.Sprintf("/api/practice?pack=%s&from=%d&limit=%d", url.QueryEscape(p.ID), p.Position, limit)
				data, err := m.fc.Get(m.bg, path)
				m.fc.Update(func() {
					if epoch != m.roundEpoch {
						return
					}
					m.roundFrom = p.Position
					m.batch(data, err, mode, 0)
				})
			})
		})
	})
}
func (m *Model) recordLesson(sentence int) {
	if m.roundPack == "" {
		return
	}
	pack, position := m.roundPack, m.roundFrom+sentence+1
	done := position >= m.roundCount
	send := map[string]any{"pack": pack, "position": position}
	if done {
		send = map[string]any{"pack": pack, "done": true}
	}
	body, _ := json.Marshal(send)
	m.enqueue(func() {
		_, err := m.fc.Post(m.bg, "/api/lesson", body)
		m.fc.Update(func() {
			if err != nil {
				m.SaveError, m.saveErr = "failed", err
				return
			}
			if m.roundPack == pack && done {
				m.LessonDone = true
			}
		})
	})
}
