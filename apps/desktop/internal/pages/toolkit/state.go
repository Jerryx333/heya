package toolkit

import "github.com/egoist/mygo/ui"

type Host interface {
	Title(c *ui.Context, title, note string)             // UI thread.
	OpenAll()                                            // UI thread.
	OpenTask(id int64)                                   // UI thread.
	StartUpgrade(prompt string, done func(int64, error)) // UI thread, calls done on UI after background work.
}

type Page struct {
	host       Host
	toolkitAsk toolkitAsk
}

func New(host Host) *Page { return &Page{host: host} }

// Left retains the current check's upgrade task so it can be reopened later.
func (p *Page) Left() {}
