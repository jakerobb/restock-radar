// Package push sends public subscribers their alerts as web push
// notifications. It keeps a copy of the subscriber service's delivery targets
// and subscriptions (sync.go), matches events against them (match.go), and
// sends through the browsers' push services (this file), with an outbox per
// target in the database.
package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/util"
)

// recordSize is the aes128gcm record size the body declares. A push carries
// one record, and push services accept 4096 bytes of body at most.
const recordSize = 4096

// MaxPayload is the most plaintext one push can carry: 4096 bytes less the
// 86-byte header, the padding delimiter and the 16-byte tag.
const MaxPayload = recordSize - 86 - 1 - 16

// VAPID identifies this server to push services (RFC 8292). Devices subscribe
// with its public key, and push services refuse pushes signed by another.
type VAPID struct {
	key     *ecdsa.PrivateKey
	public  string
	subject string
}

func decodeB64(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(strings.TrimSpace(s), "="))
}

func encodeB64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// NewVAPID reads a private key as GenerateVAPIDKey makes them: the P-256
// scalar, base64url. subject is an https URL or a mailto: address.
func NewVAPID(privateKey, subject string) (*VAPID, error) {
	raw, err := decodeB64(privateKey)
	if err != nil {
		return nil, errors.New("the VAPID private key isn't base64url")
	}
	key, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), raw)
	if err != nil {
		return nil, fmt.Errorf("the VAPID private key isn't a P-256 key: %w", err)
	}
	pub, err := key.PublicKey.Bytes()
	if err != nil {
		return nil, err
	}
	return &VAPID{key: key, public: encodeB64(pub), subject: subject}, nil
}

// PublicKey is what the web app passes to pushManager.subscribe as its
// applicationServerKey: the uncompressed P-256 point, base64url.
func (v *VAPID) PublicKey() string { return v.public }

// GenerateVAPIDKey makes a new key pair, base64url.
func GenerateVAPIDKey() (privateKey, publicKey string, err error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", "", err
	}
	priv, err := key.Bytes()
	if err != nil {
		return "", "", err
	}
	pub, err := key.PublicKey.Bytes()
	if err != nil {
		return "", "", err
	}
	return encodeB64(priv), encodeB64(pub), nil
}

// vapidLifetime is how long a signed token is good for; RFC 8292 allows 24 hours.
const vapidLifetime = 12 * time.Hour

// authorization is the Authorization header for a push to endpoint: a JWT
// for the endpoint's origin, signed with the private key, and the public key.
func (v *VAPID) authorization(endpoint string, now time.Time) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	claims, err := json.Marshal(map[string]any{
		"aud": u.Scheme + "://" + u.Host,
		"exp": now.Add(vapidLifetime).Unix(),
		"sub": v.subject,
	})
	if err != nil {
		return "", err
	}
	unsigned := encodeB64([]byte(`{"typ":"JWT","alg":"ES256"}`)) + "." + encodeB64(claims)
	digest := sha256.Sum256([]byte(unsigned))
	r, s, err := ecdsa.Sign(rand.Reader, v.key, digest[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return "vapid t=" + unsigned + "." + encodeB64(sig) + ", k=" + v.public, nil
}

// encrypt encrypts plaintext for one browser (RFC 8291, aes128gcm): uaPublic
// and authSecret are its p256dh and auth keys, salt is 16 random bytes and
// asKey a new key pair, both fresh for every push.
func encrypt(plaintext, uaPublic, authSecret, salt []byte, asKey *ecdh.PrivateKey) ([]byte, error) {
	if len(plaintext) > MaxPayload {
		return nil, fmt.Errorf("payload is %d bytes; at most %d fit", len(plaintext), MaxPayload)
	}
	if len(authSecret) != 16 {
		return nil, errors.New("the auth secret isn't 16 bytes")
	}
	uaKey, err := ecdh.P256().NewPublicKey(uaPublic)
	if err != nil {
		return nil, fmt.Errorf("the p256dh key isn't a P-256 point: %w", err)
	}
	shared, err := asKey.ECDH(uaKey)
	if err != nil {
		return nil, err
	}
	asPublic := asKey.PublicKey().Bytes()

	keyInfo := append(append([]byte("WebPush: info\x00"), uaPublic...), asPublic...)
	ikm, err := hkdf.Key(sha256.New, shared, authSecret, string(keyInfo), 32)
	if err != nil {
		return nil, err
	}
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		return nil, err
	}
	cek, err := hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}

	header := make([]byte, 0, 86)
	header = append(header, salt...)
	header = binary.BigEndian.AppendUint32(header, recordSize)
	header = append(header, byte(len(asPublic)))
	header = append(header, asPublic...)
	// The last (and only) record ends with the delimiter 0x02 and no padding.
	record := append(append(make([]byte, 0, len(plaintext)+1), plaintext...), 0x02)
	return gcm.Seal(header, nonce, record, nil), nil
}

// allowedHosts are the push services this server sends to, as the subscriber
// service allows them (worker/src/validate.ts). An endpoint is a URL the home
// server POSTs to from the home network, so it is checked again here.
var (
	allowedHosts        = []string{"fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"}
	allowedHostSuffixes = []string{".notify.windows.com"}
)

// AllowedEndpoint says whether endpoint is an https URL of a browser's push service.
func AllowedEndpoint(endpoint string) bool {
	if len(endpoint) > 2048 {
		return false
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || u.Opaque != "" {
		return false
	}
	host := u.Hostname()
	for _, h := range allowedHosts {
		if host == h {
			return true
		}
	}
	for _, s := range allowedHostSuffixes {
		if strings.HasSuffix(host, s) && len(host) > len(s) {
			return true
		}
	}
	return false
}

// Outcome is what became of one push.
type Outcome int

const (
	// Delivered: the push service took it.
	Delivered Outcome = iota
	// Gone: the target no longer exists (404 or 410), or isn't one this server
	// sends to. Delete it.
	Gone
	// Retry: a network error, a rate limit or a server error. Try again later.
	Retry
	// Rejected: the push service refused this push. Sending it again can't help.
	Rejected
)

// Push is one push to send.
type Push struct {
	Target  store.PushTarget
	Payload []byte
	// TTL is how long the push service keeps it for a device that is offline.
	TTL     time.Duration
	Urgency string
	// Topic replaces an undelivered push with the same topic: at most 32
	// characters of the base64url alphabet.
	Topic string
}

// Sender sends pushes.
type Sender struct {
	vapid  *VAPID
	client *http.Client
	now    func() time.Time
}

// NewSender returns a Sender that signs with vapid. Redirects aren't
// followed: a push goes to its endpoint and nowhere else.
func NewSender(vapid *VAPID) *Sender {
	return &Sender{
		vapid: vapid,
		client: &http.Client{
			Timeout:       15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now: time.Now,
	}
}

// Send encrypts and sends one push. retryAfter is how long the push service
// asked to be left alone, if it did.
func (s *Sender) Send(ctx context.Context, p Push) (outcome Outcome, retryAfter time.Duration, err error) {
	if !AllowedEndpoint(p.Target.Endpoint) {
		return Gone, 0, errors.New("the endpoint isn't a push service this server sends to")
	}
	if len(p.Payload) > MaxPayload {
		return Rejected, 0, fmt.Errorf("payload is %d bytes; at most %d fit", len(p.Payload), MaxPayload)
	}
	uaPublic, err := decodeB64(p.Target.P256dh)
	if err != nil {
		return Gone, 0, errors.New("the p256dh key isn't base64url")
	}
	authSecret, err := decodeB64(p.Target.Auth)
	if err != nil {
		return Gone, 0, errors.New("the auth secret isn't base64url")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return Retry, 0, err
	}
	asKey, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return Retry, 0, err
	}
	body, err := encrypt(p.Payload, uaPublic, authSecret, salt, asKey)
	if err != nil {
		// Bad keys from the browser won't get better.
		return Gone, 0, err
	}
	auth, err := s.vapid.authorization(p.Target.Endpoint, s.now())
	if err != nil {
		return Retry, 0, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.Target.Endpoint, bytes.NewReader(body))
	if err != nil {
		return Gone, 0, err
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", strconv.Itoa(max(int(p.TTL/time.Second), 0)))
	if p.Urgency != "" {
		req.Header.Set("Urgency", p.Urgency)
	}
	if p.Topic != "" {
		req.Header.Set("Topic", p.Topic)
	}

	resp, err := s.client.Do(req)
	if err != nil {
		return Retry, 0, err
	}
	defer util.CloseCleanly(resp.Body)
	if resp.StatusCode/100 == 2 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return Delivered, 0, nil
	}
	detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	err = fmt.Errorf("push service returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(detail)))
	switch {
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		return Gone, 0, err
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusRequestTimeout || resp.StatusCode/100 == 5:
		return Retry, retryAfterHeader(resp.Header.Get("Retry-After"), s.now()), err
	}
	return Rejected, 0, err
}

// retryAfterHeader reads a Retry-After header: seconds, or an HTTP date.
func retryAfterHeader(v string, now time.Time) time.Duration {
	if v == "" {
		return 0
	}
	if secs, err := strconv.Atoi(v); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	if t, err := http.ParseTime(v); err == nil && t.After(now) {
		return t.Sub(now)
	}
	return 0
}
