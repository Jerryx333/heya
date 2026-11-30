package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

// FeedbackDraft is feedback the AI drafted on Heya for friends (decided
//): Text is the report's words, scrubbed by heya, as the card shows them
// and the relay gets them. The `feedback` frame and GET /api/feedback list
// the ones waiting; a heya that is not the friends' build sends neither.
type FeedbackDraft struct {
	ID        int64  `json:"id"`
	CreatedAt int64  `json:"createdAt"`
	Text      string `json:"text"`
}

// FeedbackFrame is the live `feedback` frame.
type FeedbackFrame struct {
	Drafts []FeedbackDraft `json:"drafts"`
}

// SettleFeedback tells heya what became of a draft: "sent" once the relay
// took it, "dismissed" on 不发 (POST /api/feedback/<id>, 204). A draft
// already settled (409) or gone (404) needs no more word.
func (c *Client) SettleFeedback(ctx context.Context, id int64, status string) error {
	if id <= 0 || (status != "sent" && status != "dismissed") {
		return fmt.Errorf("%w: invalid feedback", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Status string `json:"status"`
	}{status})
	_, _, err := c.perform(ctx, http.MethodPost, fmt.Sprintf("/api/feedback/%d", id), body, performOptions{okStatus: map[int]bool{http.StatusNoContent: true}})
	var failure *Error
	if errors.As(err, &failure) && (failure.Status == http.StatusConflict || failure.Status == http.StatusNotFound) {
		return nil
	}
	return err
}
