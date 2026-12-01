package heyaapi

import (
	"encoding/json"
	"testing"
)

func TestTaskWaitReasonDecode(t *testing.T) {
	for _, shape := range []string{"", `,"waitReason":null`, `,"waitReason":{"kind":"new"}`, `,"waitReason":[]`, `,"waitReason":{"kind":5}`, `,"waitReason":{"kind":"auth"}`, `,"waitReason":{"kind":"auth","machineName":"B","stale":"yes"}`, `,"waitReason":{"kind":"auth","machineName":"B","stale":true,"future":1}`} {
		data := []byte(`{"tasks":[{"id":42,"columnReason":"stuck"` + shape + `}]}`)
		var snapshot struct{ Tasks []Task }
		if err := json.Unmarshal(data, &snapshot); err != nil {
			t.Fatal(err)
		}
		task := snapshot.Tasks[0]
		if task.ID != 42 || task.ColumnReason != "stuck" {
			t.Fatal(task)
		}
		valid := shape == `,"waitReason":{"kind":"auth","machineName":"B","stale":true,"future":1}`
		if valid {
			if task.WaitReason == nil || task.WaitReason.Kind != "auth" || task.WaitReason.MachineName != "B" || !task.WaitReason.Stale {
				t.Fatalf("valid reason lost: %+v", task.WaitReason)
			}
		} else if task.WaitReason != nil && task.WaitReason.Kind != "" {
			t.Fatalf("bad reason accepted: %+v", task.WaitReason)
		}
		var old struct{ Tasks []struct{ ID int } }
		if err := json.Unmarshal(data, &old); err != nil || old.Tasks[0].ID != 42 {
			t.Fatalf("old decoder: %+v, %v", old, err)
		}
	}
}
