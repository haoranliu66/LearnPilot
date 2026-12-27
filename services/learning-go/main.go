// The local learning service owns the task and replay policy, not student scores.
package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"sync"
	"time"
)

const version = "1"
const capability = "linear.sample"

var idPattern = regexp.MustCompile("^[0-9a-f]{32}$")

type linear struct {
	K  *float64   `json:"k"`
	B  *float64   `json:"b"`
	Xs []*float64 `json:"xs"`
}

func validNumber(n *float64) bool { return n != nil && math.Abs(*n) <= 1e6 }
func (l linear) valid() bool {
	if !validNumber(l.K) || !validNumber(l.B) || len(l.Xs) < 1 || len(l.Xs) > 64 {
		return false
	}
	for _, x := range l.Xs {
		if !validNumber(x) {
			return false
		}
	}
	return true
}

type task struct {
	Session   string `json:"session_id"`
	Operation string `json:"operation_id"`
	Linear    linear `json:"linear"`
}
type point struct {
	X *float64 `json:"x"`
	Y *float64 `json:"y"`
}
type fault struct {
	Code  string `json:"code"`
	Retry bool   `json:"retryable"`
}
type result struct {
	Version      string   `json:"version"`
	ID           string   `json:"request_id"`
	Capabilities []string `json:"capabilities,omitempty"`
	Points       []point  `json:"points,omitempty"`
	Error        *fault   `json:"error,omitempty"`
}
type entry struct {
	params linear
	ready  chan struct{}
	points []point
}
type bridge struct {
	auth, computeURL, computeAuth string
	client                        *http.Client
	mu                            sync.Mutex
	history                       map[string]*entry
}

func decode(r io.Reader, v any) error {
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("extra data")
	}
	return nil
}

func (b *bridge) compute(ctx context.Context, id string, params *linear) ([]point, int, string) {
	method, path := http.MethodGet, "/health/ready"
	var body io.Reader
	if params != nil {
		method, path = http.MethodPost, "/v1/compute/sample"
		data, _ := json.Marshal(params)
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, b.computeURL+path, body)
	if err != nil {
		return nil, 503, "unavailable"
	}
	deadline, _ := ctx.Deadline()
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", b.computeAuth)
	req.Header.Set("X-Request-ID", id)
	req.Header.Set("X-Learning-Version", version)
	req.Header.Set("X-Deadline-Ms", strconv.FormatInt(deadline.UnixMilli(), 10))
	resp, err := b.client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, 504, "timeout"
		}
		if errors.Is(err, context.Canceled) {
			return nil, 499, "cancelled"
		}
		return nil, 503, "unavailable"
	}
	defer resp.Body.Close()
	var value result
	if err := decode(io.LimitReader(resp.Body, 16385), &value); err != nil || value.ID != id {
		if ctx.Err() == context.DeadlineExceeded {
			return nil, 504, "timeout"
		}
		return nil, 502, "invalid_response"
	}
	if value.Version != version || resp.StatusCode == 409 {
		return nil, 409, "incompatible_version"
	}
	if resp.StatusCode == 504 {
		return nil, 504, "timeout"
	}
	if resp.StatusCode != 200 || value.Error != nil {
		return nil, 503, "unavailable"
	}
	if params == nil {
		if !slices.Contains(value.Capabilities, capability) {
			return nil, 409, "incompatible_version"
		}
		return nil, 200, ""
	}
	if len(value.Points) != len(params.Xs) {
		return nil, 502, "invalid_response"
	}
	for i, p := range value.Points {
		if p.X == nil || p.Y == nil || *p.X != *params.Xs[i] || math.Abs(*p.Y) > 1e12+1e6 {
			return nil, 502, "invalid_response"
		}
	}
	return value.Points, 200, ""
}

// Coalesce concurrent duplicates. Failures release the operation for retry.
// No durable event ledger is needed for a read-only sample.
func (b *bridge) run(ctx context.Context, id string, t task) ([]point, int, string) {
	key := t.Session + ":" + t.Operation
	for {
		b.mu.Lock()
		if prev := b.history[key]; prev != nil {
			b.mu.Unlock()
			if !reflect.DeepEqual(prev.params, t.Linear) {
				return nil, 409, "operation_conflict"
			}
			select {
			case <-ctx.Done():
				return nil, 504, "timeout"
			case <-prev.ready:
				if prev.points != nil {
					return prev.points, 200, ""
				}
				continue
			}
		}
		if len(b.history) >= 256 {
			for k, v := range b.history {
				if v.points != nil {
					delete(b.history, k)
					break
				}
			}
			if len(b.history) >= 256 {
				b.mu.Unlock()
				return nil, 503, "unavailable"
			}
		}
		e := &entry{params: t.Linear, ready: make(chan struct{})}
		b.history[key] = e
		b.mu.Unlock()
		points, status, code := b.compute(ctx, id, &t.Linear)
		b.mu.Lock()
		if code != "" {
			delete(b.history, key)
		} else {
			e.points = points
		}
		close(e.ready)
		b.mu.Unlock()
		return points, status, code
	}
}

func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	id := r.Header.Get("X-Request-ID")
	if !idPattern.MatchString(id) {
		id = ""
	}
	out := result{Version: version, ID: id}
	send := func(status int, code string) {
		if code != "" {
			out.Error = &fault{code, status >= 500 || status == 499}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(out)
		if r.Method == "POST" {
			_ = json.NewEncoder(os.Stderr).Encode(map[string]any{"service": "go", "request_id": id, "status": status, "elapsed_us": time.Since(start).Microseconds()})
		}
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(b.auth)) != 1 {
		send(401, "unauthorized")
		return
	}
	if r.Header.Get("X-Learning-Version") != version {
		send(409, "incompatible_version")
		return
	}
	if id == "" {
		send(400, "invalid_request")
		return
	}
	until := time.Now().Add(2 * time.Second)
	if ms := r.Header.Get("X-Deadline-Ms"); ms != "" || r.Method == "POST" {
		epoch, err := strconv.ParseInt(ms, 10, 64)
		if err != nil {
			send(400, "invalid_request")
			return
		}
		if d := time.UnixMilli(epoch); d.Before(until) {
			until = d
		}
	}
	if !until.After(time.Now()) {
		send(504, "timeout")
		return
	}
	ctx, cancel := context.WithDeadline(r.Context(), until)
	defer cancel()
	switch {
	case r.Method == "GET" && r.URL.Path == "/health/ready":
		_, status, code := b.compute(ctx, id, nil)
		if status == 200 {
			out.Capabilities = []string{capability}
		}
		send(status, code)
	case r.Method == "POST" && r.URL.Path == "/v1/guide/next":
		var t task
		if decode(http.MaxBytesReader(w, r.Body, 8192), &t) != nil || !idPattern.MatchString(t.Session) || !idPattern.MatchString(t.Operation) || !t.Linear.valid() {
			send(400, "invalid_request")
			return
		}
		points, status, code := b.run(ctx, id, t)
		out.Points = points
		send(status, code)
	default:
		send(404, "unknown_operation")
	}
}

func main() {
	log.SetFlags(0)
	token, compute := os.Getenv("LEARNING_TOKEN"), os.Getenv("COMPUTE_TOKEN")
	port, err := strconv.ParseUint(os.Getenv("COMPUTE_PORT"), 10, 16)
	if len(token) < 32 || len(compute) < 32 || err != nil || port == 0 {
		log.Fatal("invalid service configuration")
	}
	local := os.Getenv("LP_PORT")
	if local == "" {
		local = "0"
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:"+local)
	if err != nil {
		log.Fatal("loopback bind failed")
	}
	if os.Getenv("LP_WATCH_STDIN") == "1" {
		go func() { _, _ = io.Copy(io.Discard, os.Stdin); os.Exit(0) }()
	}
	fmt.Printf("{\"port\":%d}\n", listener.Addr().(*net.TCPAddr).Port)
	b := &bridge{auth: "Bearer " + token, computeURL: fmt.Sprintf("http://127.0.0.1:%d", port), computeAuth: "Bearer " + compute,
		client:  &http.Client{Transport: &http.Transport{}, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }},
		history: make(map[string]*entry)}
	server := &http.Server{Handler: b, ReadTimeout: 3 * time.Second, WriteTimeout: 4 * time.Second, IdleTimeout: 10 * time.Second, MaxHeaderBytes: 8192}
	if err := server.Serve(listener); err != nil {
		log.Fatal("server closed")
	}
}
