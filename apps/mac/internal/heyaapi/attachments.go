package heyaapi

import (
	"context"
	"errors"
	"net/http"
)

const MaxAttachmentBytes = 8 << 20
const MaxAttachments = 20

func validAttachmentID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, ch := range id {
		if !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'f') {
			return false
		}
	}
	return true
}

func validAttachments(ids []string) bool {
	if len(ids) > MaxAttachments {
		return false
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !validAttachmentID(id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

// UploadAttachment signs the original bytes, with the image Content-Type.
func (c *Client) UploadAttachment(ctx context.Context, mime string, body []byte) (Attachment, error) {
	if len(body) == 0 || len(body) > MaxAttachmentBytes {
		return Attachment{}, ErrBadRequest
	}
	switch mime {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
	default:
		return Attachment{}, ErrBadRequest
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/attachments", body, performOptions{
		contentType: mime, retryBusy: true, okStatus: map[int]bool{http.StatusCreated: true},
	})
	if err != nil {
		return Attachment{}, err
	}
	var result Attachment
	if err := decode(data, &result); err != nil {
		return Attachment{}, err
	}
	if !validAttachmentID(result.ID) || result.Mime != mime || result.Size != int64(len(body)) {
		return Attachment{}, ErrBadResponse
	}
	return result, nil
}

// DownloadAttachment fetches the authenticated original image bytes.
func (c *Client) DownloadAttachment(ctx context.Context, id string) ([]byte, error) {
	if !validAttachmentID(id) {
		return nil, ErrBadRequest
	}
	_, body, err := c.perform(ctx, http.MethodGet, "/api/attachments/"+id, nil, performOptions{accept: "image/*"})
	return body, err
}

// SendImages uploads already prepared JPEGs in order and sends one message.
// An unavailable attachment causes exactly one fresh upload of every image;
// the clientId stays the same, including after an uncertain network outcome.
func (c *Client) SendImages(ctx context.Context, clientID, text string, images [][]byte) (SendResponse, error) {
	if !validClientID(clientID) || len(images) == 0 || len(images) > MaxAttachments {
		return SendResponse{}, ErrBadRequest
	}
	for _, body := range images {
		if len(body) == 0 || len(body) > MaxAttachmentBytes {
			return SendResponse{}, ErrBadRequest
		}
	}
	for attempt := 0; attempt < 2; attempt++ {
		ids := make([]string, 0, len(images))
		for _, body := range images {
			attachment, err := c.UploadAttachment(ctx, "image/jpeg", body)
			if err != nil {
				return SendResponse{}, err
			}
			ids = append(ids, attachment.ID)
		}
		result, err := c.SendMessage(ctx, clientID, text, ids...)
		var failure *Error
		if attempt == 0 && errors.As(err, &failure) && failure.Status == http.StatusConflict && failure.Code == "attachment" {
			continue
		}
		return result, err
	}
	panic("unreachable")
}
