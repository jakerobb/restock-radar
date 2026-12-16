package push

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/json"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

func mustB64(t *testing.T, s string) []byte {
	t.Helper()
	b, err := decodeB64(strings.Join(strings.Fields(s), ""))
	if err != nil {
		t.Fatalf("decoding %q: %v", s, err)
	}
	return b
}

// TestEncryptRFC8291 checks encryption against the example in RFC 8291,
// section 5 and appendix A.
func TestEncryptRFC8291(t *testing.T) {
	asKey, err := ecdh.P256().NewPrivateKey(mustB64(t, "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := encrypt(
		[]byte("When I grow up, I want to be a watermelon"),
		mustB64(t, "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
		mustB64(t, "BTBZMqHH6r4Tts7J_aSIgg"),
		mustB64(t, "DGv6ra1nlYgDCS1FRnbzlw"),
		asKey,
	)
	if err != nil {
		t.Fatal(err)
	}
	want := `DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
		mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
		pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`
	if g, w := encodeB64(got), strings.Join(strings.Fields(want), ""); g != w {
		t.Errorf("ciphertext\n got %s\nwant %s", g, w)
	}
}

func TestEncryptRefusesOversizedPayload(t *testing.T) {
	asKey, _ := ecdh.P256().GenerateKey(nil)
	ua, _ := ecdh.P256().GenerateKey(nil)
	if _, err := encrypt(make([]byte, MaxPayload+1), ua.PublicKey().Bytes(), make([]byte, 16), make([]byte, 16), asKey); err == nil {
		t.Fatal("expected an error")
	}
	if _, err := encrypt(make([]byte, MaxPayload), ua.PublicKey().Bytes(), make([]byte, 16), make([]byte, 16), asKey); err != nil {
		t.Fatal(err)
	}
}

func TestVAPIDKeyRoundTrip(t *testing.T) {
	priv, pub, err := GenerateVAPIDKey()
	if err != nil {
		t.Fatal(err)
	}
	v, err := NewVAPID(priv, "https://restock-radar.dev")
	if err != nil {
		t.Fatal(err)
	}
	if v.PublicKey() != pub {
		t.Errorf("public key %s, want %s", v.PublicKey(), pub)
	}
	if len(mustB64(t, pub)) != 65 {
		t.Errorf("public key is %d bytes, want 65", len(mustB64(t, pub)))
	}
	for _, bad := range []string{"", "not base64!", encodeB64(make([]byte, 32)), encodeB64(make([]byte, 31))} {
		if _, err := NewVAPID(bad, "https://restock-radar.dev"); err == nil {
			t.Errorf("NewVAPID(%q) succeeded", bad)
		}
	}
}

// verifyVAPID checks an Authorization header the way a push service does and
// returns its claims.
func verifyVAPID(t *testing.T, header string, pub string) map[string]any {
	t.Helper()
	rest, ok := strings.CutPrefix(header, "vapid t=")
	if !ok {
		t.Fatalf("header %q isn't vapid", header)
	}
	token, k, ok := strings.Cut(rest, ", k=")
	if !ok || k != pub {
		t.Fatalf("header %q doesn't carry the public key", header)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("token has %d parts", len(parts))
	}
	key, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), mustB64(t, pub))
	if err != nil {
		t.Fatal(err)
	}
	sig := mustB64(t, parts[2])
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if !ecdsa.Verify(key, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("signature doesn't verify")
	}
	var head map[string]string
	if err := json.Unmarshal(mustB64(t, parts[0]), &head); err != nil || head["alg"] != "ES256" {
		t.Fatalf("header %v", head)
	}
	var claims map[string]any
	if err := json.Unmarshal(mustB64(t, parts[1]), &claims); err != nil {
		t.Fatal(err)
	}
	return claims
}

func TestVAPIDAuthorization(t *testing.T) {
	priv, pub, _ := GenerateVAPIDKey()
	v, _ := NewVAPID(priv, "mailto:alerts@example.com")
	now := time.Unix(1_800_000_000, 0)
	h, err := v.authorization("https://fcm.googleapis.com/fcm/send/abc:def", now)
	if err != nil {
		t.Fatal(err)
	}
	claims := verifyVAPID(t, h, pub)
	if claims["aud"] != "https://fcm.googleapis.com" || claims["sub"] != "mailto:alerts@example.com" ||
		claims["exp"] != float64(now.Add(vapidLifetime).Unix()) {
		t.Errorf("claims %v", claims)
	}
}

func TestAllowedEndpoint(t *testing.T) {
	for endpoint, want := range map[string]bool{
		"https://fcm.googleapis.com/fcm/send/abc":                 true,
		"https://updates.push.services.mozilla.com/wpush/v2/abc":  true,
		"https://web.push.apple.com/QGx":                          true,
		"https://wns2-by3p.notify.windows.com/w/?token=x":         true,
		"https://.notify.windows.com/w":                           false,
		"https://notify.windows.com/w":                            false,
		"http://fcm.googleapis.com/fcm/send/abc":                  false,
		"https://fcm.googleapis.com:8443/fcm/send/abc":            false,
		"https://user:pw@fcm.googleapis.com/fcm/send/abc":         false,
		"https://fcm.googleapis.com.evil.example/x":               false,
		"https://evil.example/fcm.googleapis.com":                 false,
		"https://192.168.1.1/x":                                   false,
		"https://fcm.googleapis.com/" + strings.Repeat("a", 2048): false,
	} {
		if got := AllowedEndpoint(endpoint); got != want {
			t.Errorf("AllowedEndpoint(%q) = %v, want %v", endpoint, got, want)
		}
	}
}

// browser is a web push subscriber's keys, to decrypt what is sent to it.
type browser struct {
	key  *ecdh.PrivateKey
	auth []byte
}

func newBrowser(t *testing.T) browser {
	t.Helper()
	k, err := ecdh.P256().GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return browser{key: k, auth: []byte("0123456789abcdef")}
}

func (b browser) target(endpoint string) store.PushTarget {
	return store.PushTarget{ID: "t1", Subscriber: "s1", Endpoint: endpoint,
		P256dh: encodeB64(b.key.PublicKey().Bytes()), Auth: encodeB64(b.auth)}
}

// decrypt undoes encrypt, as the browser does.
func (b browser) decrypt(t *testing.T, body []byte) []byte {
	t.Helper()
	salt, idlen := body[:16], int(body[20])
	asKey, err := ecdh.P256().NewPublicKey(body[21 : 21+idlen])
	if err != nil {
		t.Fatal(err)
	}
	shared, _ := b.key.ECDH(asKey)
	keyInfo := append(append([]byte("WebPush: info\x00"), b.key.PublicKey().Bytes()...), asKey.Bytes()...)
	ikm, _ := hkdf.Key(sha256.New, shared, b.auth, string(keyInfo), 32)
	prk, _ := hkdf.Extract(sha256.New, ikm, salt)
	cek, _ := hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16)
	nonce, _ := hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12)
	block, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(block)
	plain, err := gcm.Open(nil, nonce, body[21+idlen:], nil)
	if err != nil {
		t.Fatal(err)
	}
	if plain[len(plain)-1] != 0x02 {
		t.Fatalf("record ends with %x, not the delimiter", plain[len(plain)-1])
	}
	return plain[:len(plain)-1]
}

// pushServer stands in for a push service: endpointFor gives a URL on it that
// AllowedEndpoint accepts, rewritten to the test server by the client's transport.
type pushServer struct {
	*httptest.Server
	status int
	header http.Header
	got    []*http.Request
	bodies [][]byte
}

func newPushServer(t *testing.T, status int) *pushServer {
	t.Helper()
	ps := &pushServer{status: status, header: http.Header{}}
	ps.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		ps.got = append(ps.got, r)
		ps.bodies = append(ps.bodies, body)
		for k, v := range ps.header {
			w.Header()[k] = v
		}
		w.WriteHeader(ps.status)
	}))
	t.Cleanup(ps.Close)
	return ps
}

// sender returns a Sender whose requests to the push services reach ps.
func (ps *pushServer) sender(t *testing.T) (*Sender, string) {
	t.Helper()
	priv, pub, _ := GenerateVAPIDKey()
	v, _ := NewVAPID(priv, "https://restock-radar.dev")
	s := NewSender(v)
	s.client.Transport = redirectTo(ps.Server)
	return s, pub
}

func TestSendDelivers(t *testing.T) {
	ps := newPushServer(t, http.StatusCreated)
	s, pub := ps.sender(t)
	b := newBrowser(t)
	out, _, err := s.Send(t.Context(), Push{
		Target:  b.target("https://fcm.googleapis.com/fcm/send/abc"),
		Payload: []byte(`{"title":"hi"}`),
		TTL:     5 * time.Minute, Urgency: "high", Topic: "topic1",
	})
	if out != Delivered || err != nil {
		t.Fatalf("Send = %v, %v", out, err)
	}
	r := ps.got[0]
	if r.URL.Path != "/fcm/send/abc" || r.Header.Get("TTL") != "300" || r.Header.Get("Urgency") != "high" ||
		r.Header.Get("Topic") != "topic1" || r.Header.Get("Content-Encoding") != "aes128gcm" {
		t.Errorf("request %s %v", r.URL, r.Header)
	}
	claims := verifyVAPID(t, r.Header.Get("Authorization"), pub)
	if claims["aud"] != "https://fcm.googleapis.com" {
		t.Errorf("aud %v", claims["aud"])
	}
	if got := string(b.decrypt(t, ps.bodies[0])); got != `{"title":"hi"}` {
		t.Errorf("payload %q", got)
	}
}

func TestSendOutcomes(t *testing.T) {
	for _, tc := range []struct {
		status int
		retry  string
		want   Outcome
		after  time.Duration
	}{
		{http.StatusOK, "", Delivered, 0},
		{http.StatusNotFound, "", Gone, 0},
		{http.StatusGone, "", Gone, 0},
		{http.StatusTooManyRequests, "120", Retry, 2 * time.Minute},
		{http.StatusServiceUnavailable, "", Retry, 0},
		{http.StatusRequestTimeout, "", Retry, 0},
		{http.StatusBadRequest, "", Rejected, 0},
		{http.StatusForbidden, "", Rejected, 0},
		{http.StatusRequestEntityTooLarge, "", Rejected, 0},
		{http.StatusMovedPermanently, "", Rejected, 0},
	} {
		ps := newPushServer(t, tc.status)
		if tc.retry != "" {
			ps.header.Set("Retry-After", tc.retry)
		}
		s, _ := ps.sender(t)
		out, after, _ := s.Send(t.Context(), Push{Target: newBrowser(t).target("https://web.push.apple.com/x"), Payload: []byte("{}")})
		if out != tc.want || after != tc.after {
			t.Errorf("HTTP %d: got %v after %v, want %v after %v", tc.status, out, after, tc.want, tc.after)
		}
	}
}

func TestSendRefusesOtherHosts(t *testing.T) {
	ps := newPushServer(t, http.StatusCreated)
	s, _ := ps.sender(t)
	out, _, err := s.Send(t.Context(), Push{Target: newBrowser(t).target("https://evil.example/x"), Payload: []byte("{}")})
	if out != Gone || err == nil || len(ps.got) != 0 {
		t.Fatalf("Send = %v, %v; %d requests", out, err, len(ps.got))
	}
	bad := newBrowser(t).target("https://web.push.apple.com/x")
	bad.P256dh = encodeB64([]byte("short"))
	if out, _, _ := s.Send(t.Context(), Push{Target: bad, Payload: []byte("{}")}); out != Gone || len(ps.got) != 0 {
		t.Fatalf("bad keys: %v; %d requests", out, len(ps.got))
	}
}

// redirectTo is a transport that sends every request to srv, whatever its
// host, trusting srv's certificate.
func redirectTo(srv *httptest.Server) *http.Transport {
	tr := srv.Client().Transport.(*http.Transport).Clone()
	addr := srv.Listener.Addr().String()
	var d net.Dialer
	tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return d.DialContext(ctx, network, addr)
	}
	tr.TLSClientConfig.InsecureSkipVerify = true
	return tr
}
