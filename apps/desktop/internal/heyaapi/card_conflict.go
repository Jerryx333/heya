package heyaapi

import (
	"errors"
	"fmt"
)

// cardConflict reads the contract's 409 {"error":"decided","status",…} body.
func cardConflict(data []byte) (CardResult, error) {
	var response struct {
		Status string `json:"status"`
		Text   string `json:"text"`
		Error  string `json:"error"`
	}
	if err := decode(data, &response); err != nil {
		return CardResult{}, err
	}
	if response.Error == "attachment" { // an answer's picture is gone or used
		return CardResult{}, errors.New("an attached file can no longer be sent: remove it and attach it again")
	}
	if response.Status == "" {
		return CardResult{}, fmt.Errorf("%w: decided reply has no status", ErrBadResponse)
	}
	return CardResult{Status: response.Status, Text: response.Text, Conflict: true}, nil
}
