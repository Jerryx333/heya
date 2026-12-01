package appstate

import (
	"slices"

	"heya/apps/desktop/internal/heyaapi"
)

// keptMax is how many tasks' records are kept, a few KB each.
const keptMax = 30

// keptTasks is the last record read of the tasks opened lately, newest
// last: opening one again shows it at once while heya is read (// 「主要还是要解决慢的问题」), as the phone does. Reads are numbered
// (State.taskReads) so that one answered late does not put back an older record.
type keptTasks struct {
	records []keptTask
}

type keptTask struct {
	detail *heyaapi.TaskDetail
	read   int64
}

// get is the record kept of task id, nil if none.
func (k *keptTasks) get(id int64) *heyaapi.TaskDetail {
	for _, r := range k.records {
		if r.detail.Task.ID == id {
			return r.detail
		}
	}
	return nil
}

// keep keeps d, from read, as its task's record unless a later read's is
// kept, dropping the oldest past keptMax.
func (k *keptTasks) keep(d *heyaapi.TaskDetail, read int64) {
	for _, r := range k.records {
		if r.detail.Task.ID == d.Task.ID && r.read > read {
			return
		}
	}
	k.records = slices.DeleteFunc(k.records, func(r keptTask) bool { return r.detail.Task.ID == d.Task.ID })
	k.records = append(k.records, keptTask{d, read})
	if n := len(k.records) - keptMax; n > 0 {
		k.records = slices.Delete(k.records, 0, n)
	}
}
