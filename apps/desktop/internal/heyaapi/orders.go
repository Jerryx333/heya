package heyaapi

// TaskOrder is the current version of one work order, supplied in task detail.
type TaskOrder struct {
	ID      int64  `json:"id"`
	Version int    `json:"version"`
	Doing   string `json:"doing"`
	Risk    string `json:"risk"`
	Body    string `json:"body"`
	// Seat/Status/Review are the short state for the folded line. Old
	// daemons omit them; an empty field just leaves that part of the line out.
	Seat   string         `json:"seat"`
	Status string         `json:"status"`
	Review string         `json:"review"`
	Runs   []TaskOrderRun `json:"runs"`
}

type TaskOrderRun struct {
	Version         int    `json:"version"`
	Seat            string `json:"seat"`
	Review          int    `json:"review"`
	Result          string `json:"result"`
	ArtifactVersion string `json:"artifactVersion"`
	ArtifactReason  string `json:"artifactReason"`
}

type HandsOffEvent struct {
	At     int64  `json:"at"`
	Reason string `json:"reason"`
	Detail string `json:"detail"`
}
