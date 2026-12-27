package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const testID = "11111111111111111111111111111111"

func server(t *testing.T, h http.HandlerFunc) *bridge {
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return &bridge{auth: "Bearer go", computeURL: s.URL, computeAuth: "Bearer compute", client: s.Client(), history: make(map[string]*entry)}
}

func TestReplayConflictAndIsolation(t *testing.T) {
	var calls atomic.Int32
	b := server(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer compute" || r.Header.Get("X-Deadline-Ms") == "" || r.URL.Path != "/v1/compute/sample" {
			t.Error("bad hop")
		}
		var payload map[string]any
		if json.NewDecoder(r.Body).Decode(&payload) != nil || len(payload) != 3 || payload["session_id"] != nil {
			t.Error("unexpected fields")
		}
		fmt.Fprintf(w, `{"version":"1","request_id":"%s","points":[{"x":3,"y":8}]}`, testID)
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	k, offset, x := 2., 2., 3.
	req := task{testID, testID, linear{&k, &offset, []*float64{&x}}}
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, status, _ := b.run(ctx, testID, req)
			if status != 200 {
				t.Error(status)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Errorf("calls %d", calls.Load())
	}
	alt := 8.
	req.Linear.K = &alt
	if _, status, code := b.run(ctx, testID, req); status != 409 || code != "operation_conflict" {
		t.Fatal(code)
	}
	req.Session = strings.Repeat("2", 32)
	if _, status, _ := b.run(ctx, testID, req); status != 200 || calls.Load() != 2 {
		t.Fatal("session isolation")
	}
}

func TestDownstreamCancellationAndRetry(t *testing.T) {
	done := make(chan struct{})
	started := make(chan struct{})
	var count atomic.Int32
	b := server(t, func(w http.ResponseWriter, r *http.Request) {
		if count.Add(1) == 1 {
			var input linear
			_ = json.NewDecoder(r.Body).Decode(&input)
			close(started)
			select {
			case <-r.Context().Done():
				close(done)
			case <-time.After(2 * time.Second):
			}
			return
		}
		fmt.Fprintf(w, `{"version":"1","request_id":"%s","points":[{"x":0,"y":0}]}`, testID)
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	zero := 0.
	task := task{testID, testID, linear{&zero, &zero, []*float64{&zero}}}
	go func() { <-started; cancel() }()
	if _, status, _ := b.run(ctx, testID, task); status != 499 {
		t.Errorf("status %d", status)
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Error("cancellation not propagated")
	}
	next, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	if _, status, _ := b.run(next, testID, task); status != 200 {
		t.Error("failed retry")
	}
}

func TestUpstreamTrustBoundary(t *testing.T) {
	for _, tc := range []struct {
		body   string
		status int
	}{
		{`{"version":"2","request_id":"` + testID + `"}`, 409},
		{`{"version":"1","request_id":"wrong"}`, 502},
		{`{"version":"1","request_id":"` + testID + `","points":[{"x":2}]}`, 502},
	} {
		b := server(t, func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, tc.body) })
		ctx, stop := context.WithTimeout(context.Background(), time.Second)
		x := 2.
		_, status, _ := b.compute(ctx, testID, &linear{&x, &x, []*float64{&x}})
		stop()
		if status != tc.status {
			t.Errorf("status %d", status)
		}
	}
}
