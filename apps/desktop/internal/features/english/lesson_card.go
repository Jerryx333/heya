package english

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

func (p *page) lessonChoices(c *ui.Context, col features.Colors) {
	m := p.m
	s := m.Settings
	group := "own"
	var groups []Pick
	for _, course := range m.Courses {
		groups = append(groups, Pick{ID: course.ID, Name: course.Title})
		for _, l := range course.Lessons {
			if l.Pack == s.Source {
				group = course.ID
			}
		}
	}
	if len(m.Packs) > 0 {
		groups = append(groups, Pick{ID: "own", Name: t().CardsOwn})
	}
	groups = append(groups, Pick{ID: "@store", Name: t().StoreMore})
	if len(groups) > 0 {
		changed := pick(c, col, "course", t().CardsSource, &group, groups)
		if group == "@store" {
			p.openStore()
			return
		}
		var lessons []Pick
		for _, course := range m.Courses {
			if course.ID == group {
				for _, l := range course.Lessons {
					lessons = append(lessons, Pick{ID: l.Pack, Name: t().CardsLessonInfo(l.Lesson, l.Position*100/max(1, l.Count), l.Studied)})
				}
			}
		}
		if group == "own" {
			for _, pk := range m.Packs {
				lessons = append(lessons, Pick{ID: pk.ID, Name: t().CardsPackProgress(pk.Title, pk.Position*100/max(1, pk.Count), pk.Studied)})
			}
		}
		if changed && len(lessons) > 0 {
			s.Source = lessons[0].ID
		}
		pick(c, col, "source", t().CardsLesson, &s.Source, lessons)
	}
	pick(c, col, "roundSize", t().CardsSize, &s.RoundSize, []Pick{{ID: "5", Name: "5"}, {ID: "10", Name: "10"}, {ID: "20", Name: "20"}, {ID: "all", Name: t().CardsAll}, {ID: "custom", Name: t().TypingCustom}})
	if s.RoundSize == "custom" {
		ui.TextInput(c.Key("customSize"), &s.CustomSize).Label(t().CardsSize).Placeholder(t().CardsSizeHelp).FillWidth()
	}
	if s != m.Settings {
		m.SetSettings(s)
	}
}
