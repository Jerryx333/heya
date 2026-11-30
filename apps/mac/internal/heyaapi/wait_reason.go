package heyaapi

import (
	"encoding/json"
	"strings"
)

type WaitReason struct {
	Kind        string `json:"kind"`
	MachineName string `json:"machineName,omitempty"`
	Stale       bool   `json:"stale,omitempty"`
}

func (w *WaitReason) UnmarshalJSON(data []byte) error {
	type wire WaitReason
	var next wire
	*w = WaitReason{}
	if json.Unmarshal(data, &next) != nil {
		return nil
	}
	switch next.Kind {
	case "approval", "question", "do", "error", "stuck", "external":
	case "auth":
		if strings.TrimSpace(next.MachineName) == "" {
			return nil
		}
	default:
		return nil
	}
	*w = WaitReason(next)
	return nil
}
