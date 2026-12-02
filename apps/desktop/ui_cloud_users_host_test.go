package main

import (
	"fmt"
	"net/http"
	"testing"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/pages/cloudusers"
)

func TestCloudUserDeleteOutcome(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want cloudusers.DeleteOutcome
	}{
		{"success", nil, cloudusers.DeleteSucceeded},
		{"forbidden", &cloud.Error{Status: http.StatusForbidden}, cloudusers.DeleteForbidden},
		{"not found", &cloud.Error{Status: http.StatusNotFound}, cloudusers.DeleteNotFound},
		{"invalid", &cloud.Error{Status: http.StatusBadRequest}, cloudusers.DeleteInvalid},
		{"other status", &cloud.Error{Status: http.StatusTooManyRequests}, cloudusers.DeleteFailed},
		{"unknown", fmt.Errorf("delete: %w", cloud.ErrDeleteUnknown), cloudusers.DeleteUnknown},
		{"unreachable", cloud.ErrUnreachable, cloudusers.DeleteFailed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := cloudUserDeleteOutcome(tc.err); got != tc.want {
				t.Fatalf("cloudUserDeleteOutcome(%v) = %v, want %v", tc.err, got, tc.want)
			}
		})
	}
}
