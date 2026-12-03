package notify

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/util"
)

// Ntfy publishes to a topic on an ntfy server.
type Ntfy struct {
	endpoint string
	token    string
	client   *http.Client
}

func NewNtfy(baseURL, topic, token string) *Ntfy {
	return &Ntfy{
		endpoint: strings.TrimRight(baseURL, "/") + "/" + url.PathEscape(topic),
		token:    token,
		client:   &http.Client{Timeout: 15 * time.Second},
	}
}

func (n *Ntfy) Send(ctx context.Context, m Message) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.endpoint, strings.NewReader(m.Body))
	if err != nil {
		return err
	}
	// Titles come from the store, so they're untrusted: a control character in
	// a header value makes the whole request fail before it's sent.
	if m.Title != "" {
		req.Header.Set("Title", headerValue(m.Title))
	}
	if m.Click != "" {
		req.Header.Set("Click", headerValue(m.Click))
	}
	if m.Priority != 0 {
		req.Header.Set("Priority", strconv.Itoa(m.Priority))
	}
	if len(m.Tags) > 0 {
		req.Header.Set("Tags", strings.Join(m.Tags, ","))
	}
	if n.token != "" {
		req.Header.Set("Authorization", "Bearer "+n.token)
	}

	resp, err := n.client.Do(req)
	if err != nil {
		return err
	}
	defer util.CloseCleanly(resp.Body)
	if resp.StatusCode/100 != 2 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		err := fmt.Errorf("ntfy returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
		if permanent(resp.StatusCode) {
			return &PermanentError{Err: err}
		}
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			return fmt.Errorf("%w (check ntfy.token and the topic's access)", err)
		}
		return err
	}
	return nil
}

// permanent says whether ntfy refused the message itself, so sending it again
// can't succeed: a 4xx other than a timeout, rate limit or auth failure. A 401
// or 403 means the token or the topic's access is wrong, which is fixed in
// configuration, not by dropping the message: retrying holds the queue, and
// the pending-events alert says so, until it is put right.
func permanent(status int) bool {
	switch status {
	case http.StatusRequestTimeout, http.StatusTooManyRequests, http.StatusUnauthorized, http.StatusForbidden:
		return false
	}
	return status/100 == 4
}

const maxHeaderValue = 250

// headerValue strips control characters and caps the length of a value that
// will be sent as an HTTP header.
func headerValue(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	if len(s) > maxHeaderValue {
		s = strings.ToValidUTF8(s[:maxHeaderValue], "")
	}
	return s
}
