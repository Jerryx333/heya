package appstate

import "time"

// How often the connection loop polls and how long it waits before a retry; tests shorten both.
func (s *State) pollInterval() time.Duration {
	if s.deps.PollInterval > 0 {
		return s.deps.PollInterval
	}
	return 2 * time.Second
}

func (s *State) retryWait() time.Duration {
	if s.deps.RetryWait > 0 {
		return s.deps.RetryWait
	}
	return time.Second
}
