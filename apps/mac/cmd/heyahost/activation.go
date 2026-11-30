package main

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"strings"
	"time"
)

func deferTrial(a activation, now time.Time) (activation, error) {
	if a.RetryCount+1 >= trialAttempts {
		return finishTrial(a, false)
	}
	a.Testing, a.TrialSnapshot = false, false
	a.RetryCount++
	a.RetryAfter = now.Add(time.Duration(a.RetryCount) * 5 * time.Minute).Unix()
	return a, nil
}

func pendingID(a activation) string {
	var id string
	_ = json.Unmarshal(a.Pending, &id)
	return id
}

func finishTrial(a activation, healthy bool) (activation, error) {
	id := pendingID(a)
	if !a.Testing || !validVersion(id) || strings.EqualFold(id, a.Active) || a.Generation == nil {
		return a, fmt.Errorf("invalid pending activation")
	}
	if healthy {
		if *a.Generation >= 1<<53-1 {
			return a, fmt.Errorf("activation generation exhausted")
		}
		a.Previous, _ = json.Marshal(a.Active)
		a.Active = id
		generation := *a.Generation + 1
		a.Generation = &generation
	} else {
		a.Failed = append(a.Failed, id)
		if len(a.Failed) > 64 {
			a.Failed = a.Failed[len(a.Failed)-64:]
		}
	}
	a.Testing, a.TrialSnapshot = false, false
	a.RetryCount, a.RetryAfter = 0, 0
	a.Pending = jsontext.Value("null")
	return a, nil
}

func retainVersion(a activation, id string) bool {
	var previous string
	_ = json.Unmarshal(a.Previous, &previous)
	return strings.EqualFold(a.Active, id) || strings.EqualFold(previous, id) || strings.EqualFold(pendingID(a), id)
}
