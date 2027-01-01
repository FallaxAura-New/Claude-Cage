package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTokenUsageCollector(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
	}
	if err != nil {
		t.Skip("Python unavailable")
	}
	cmd := exec.Command(python, "-I", "token_usage_test.py")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("collector: %v\n%s", err, output)
	}
}

func TestTokenUsagePreservesUnreadableProfile(t *testing.T) {
	for _, tc := range []struct{ name, raw string }{
		{"null", "null"},
		{"invalid history", "{\"snapshot\":{\"days\":[{\"model\":\"a\xff\"}]}}"},
		// Lossy decoding would merge both prices under the same model.
		{"unpaired surrogate", `{"prices":{"a\ud800":{"input":3},"a\ufffd":{"input":5}}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			path := s.usage().file
			if err := os.WriteFile(path, []byte(tc.raw), 0600); err != nil {
				t.Fatal(err)
			}
			if got := request(s, "GET", "/api/token-usage", s.origin, "", true); got.Code != 400 {
				t.Error("unreadable statistics treated as available", got.Code)
			}
			got := request(s, "POST", "/api/token-usage", s.origin, `{"action":"configure","enabled":false}`, true)
			if got.Code != 400 {
				t.Error("reconfigured unreadable statistics", got.Code)
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != tc.raw {
				t.Fatalf("original statistics not preserved: %q, %v", data, err)
			}
		})
	}
}

func TestTokenUsagePreservesDanglingLink(t *testing.T) {
	s := testServer(t)
	path := s.usage().file
	target := filepath.Join(t.TempDir(), "offline.json")
	if err := os.Symlink(target, path); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	got := request(s, "POST", "/api/token-usage", s.origin, `{"action":"configure","enabled":false}`, true)
	if got.Code != 400 {
		t.Error("missing target treated as a new profile", got.Code)
	}
	if link, err := os.Readlink(path); err != nil || link != target {
		t.Fatalf("statistics link lost: %q, %v", link, err)
	}
}

func TestTokenUsagePriceKeepsHistory(t *testing.T) {
	s := testServer(t)
	const raw = `{"cutoff":42,"snapshot":{"version":1,"days":[{"date":"2026-11-16","model":"\ud83d\udcda","source":"default","requests":3}]}}`
	if err := os.WriteFile(s.usage().file, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	const price = `{"action":"price","model":"provider/a","price":{"input":0,"output":15,"read":0.3,"write_5m":3.75,"write_1h":6}}`
	if got := request(s, "POST", "/api/token-usage", s.origin, price, true); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	state, err := s.usage().load()
	if err != nil || !state.Enabled || state.Cutoff != 42 || len(state.Snapshot.Days) != 1 {
		t.Fatal(state, err)
	}
	if day := state.Snapshot.Days[0]; day.Model != "📚" || day.Requests != 3 {
		t.Fatal("history changed", day)
	}
	if rate := state.Prices["provider/a"]["input"]; rate == nil || *rate != 0 {
		t.Fatal("zero price not saved")
	}
}

func TestTokenUsagePrivacyPersistenceAndControls(t *testing.T) {
	s := testServer(t)
	s.ready = true
	calls := 0
	s.usage().probe = func(ctx context.Context, cutoff float64, scan bool) (tokenUsageSnapshot, error) {
		calls++
		if ctx.Err() != nil {
			return tokenUsageSnapshot{}, ctx.Err()
		}
		days := []tokenUsageDay{}
		if scan {
			days = append(days, tokenUsageDay{Date: "2026-11-16", Model: "claude-sonnet-4-6", Source: "default", Input: 10, Output: 20, Read: 30, Write: 40, Requests: 1})
		}
		return tokenUsageSnapshot{Version: 1, UpdatedAt: time.Now().Unix(), Timezone: "UTC", Today: "2026-11-16", Days: days}, nil
	}
	read := request(s, "GET", "/api/token-usage", s.origin, "", true)
	if read.Code != 200 || calls != 0 {
		t.Fatal("passive read started collection", read.Code, calls)
	}
	refresh := request(s, "POST", "/api/token-usage", s.origin, `{"action":"refresh"}`, true)
	if refresh.Code != 200 || calls != 1 || !strings.Contains(refresh.Body.String(), `"cache_read_input_tokens":30`) {
		t.Fatal(refresh.Code, refresh.Body)
	}
	state, err := s.usage().load()
	if err != nil || state.Snapshot.Days[0].Write != 40 {
		t.Fatal("snapshot not persisted", state, err)
	}
	info, _ := os.Stat(filepath.Join(s.profile, "token-usage.json"))
	if info == nil {
		t.Fatal("missing snapshot")
	}
	disable := request(s, "POST", "/api/token-usage", s.origin, `{"action":"configure","enabled":false}`, true)
	if disable.Code != 200 {
		t.Fatal(disable.Body)
	}
	if request(s, "POST", "/api/token-usage", s.origin, `{"action":"refresh"}`, true).Code == 200 || calls != 1 {
		t.Fatal("disabled collector ran")
	}
	clear := request(s, "POST", "/api/token-usage", s.origin, `{"action":"clear"}`, true)
	if clear.Code != 200 || calls != 2 {
		t.Fatal(clear.Code, clear.Body)
	}
	state, _ = s.usage().load()
	if state.Enabled || state.Cutoff <= 0 || len(state.Snapshot.Days) != 0 {
		t.Fatal("clear did not preserve disabled state and cutoff", state)
	}
	if request(s, "POST", "/api/token-usage", s.origin, `{"action":"clear"}`, false).Code == 200 {
		t.Fatal("unauthenticated mutation admitted")
	}
	s.account.lock()
	if request(s, "GET", "/api/token-usage", s.origin, "", true).Code != 423 {
		t.Fatal("locked statistics exposed")
	}
}

func TestTokenUsageFailureRetainsSnapshotAndClearCutoff(t *testing.T) {
	s := testServer(t)
	s.ready = true
	before := tokenUsageState{Enabled: true, Snapshot: tokenUsageSnapshot{Version: 1, Days: []tokenUsageDay{{Date: "2026-11-16", Source: "default", Output: 20}}}}
	if err := writePrivate(filepath.Join(s.profile, "token-usage.json"), before); err != nil {
		t.Fatal(err)
	}
	s.usage().probe = func(context.Context, float64, bool) (tokenUsageSnapshot, error) {
		return tokenUsageSnapshot{}, errors.New("private secret raw log")
	}
	response := request(s, "POST", "/api/token-usage", s.origin, `{"action":"refresh"}`, true)
	if response.Code == 200 || strings.Contains(response.Body.String(), "private secret") {
		t.Fatal("raw failure leaked", response.Body)
	}
	after, _ := s.usage().load()
	if len(after.Snapshot.Days) != 1 {
		t.Fatal("failure lost snapshot")
	}
	response = request(s, "POST", "/api/token-usage", s.origin, `{"action":"clear"}`, true)
	if response.Code == 200 {
		t.Fatal("failed guest clear reported success")
	}
	after, _ = s.usage().load()
	if after.Cutoff <= 0 || len(after.Snapshot.Days) != 0 {
		t.Fatal("failed clear lost durable cutoff")
	}
	data, _ := json.Marshal(after)
	if strings.Contains(string(data), "secret") {
		t.Fatal("private error persisted")
	}
}

func TestTokenUsageRejectsInvalidSnapshotAndFitsWindowsCommand(t *testing.T) {
	s := testServer(t)
	s.ready = true
	s.usage().probe = func(context.Context, float64, bool) (tokenUsageSnapshot, error) {
		return tokenUsageSnapshot{Version: 1, Days: []tokenUsageDay{{Date: "not-a-date", Source: "../secret", Input: -1}}}, nil
	}
	response := request(s, "POST", "/api/token-usage", s.origin, `{"action":"refresh"}`, true)
	if response.Code == 200 {
		t.Fatal("invalid snapshot admitted")
	}
	if len(tokenUsageCommand()) > 16000 {
		t.Fatal("statistics command exceeds SSH Windows budget")
	}
}

func TestTokenPricesAreLocalAndSavedOneModelAtATime(t *testing.T) {
	s := testServer(t)
	s.usage().probe = func(context.Context, float64, bool) (tokenUsageSnapshot, error) {
		t.Fatal("editing a price must not connect to the environment")
		return tokenUsageSnapshot{}, nil
	}
	const rates = `{"input":3,"output":15,"read":0.3,"write_5m":3.75,"write_1h":6}`
	post := func(body string, code int) {
		t.Helper()
		r := request(s, "POST", "/api/token-usage", s.origin, body, true)
		if r.Code != code {
			t.Fatalf("got %d %s for %s", r.Code, r.Body, body)
		}
	}
	post(`{"action":"price","model":"provider/a","price":`+rates+`}`, 200)
	post(`{"action":"price","model":"provider/b","price":`+rates+`}`, 200)
	post(`{"action":"price","model":"provider/a","price":{"input":9}}`, 400)
	post(`{"action":"price","model":"provider/a","price":`+strings.Replace(rates, ":3,", ":-1,", 1)+`}`, 400)
	post(`{"action":"price","model":"bad name","price":`+rates+`}`, 400)
	post(`{"action":"configure","enabled":false}`, 200)
	post(`{"action":"reset-price","model":"provider/b"}`, 409)
	post(`{"action":"reset-price","model":"provider/b","previous":`+rates+`}`, 200)
	r := request(s, "GET", "/api/token-usage", s.origin, "", true)
	var result struct {
		Prices  map[string]map[string]float64 `json:"prices"`
		Enabled bool                          `json:"enabled"`
	}
	if json.Unmarshal(r.Body.Bytes(), &result) != nil || result.Enabled || len(result.Prices) != 1 ||
		result.Prices["provider/a"]["write_1h"] != 6 || result.Prices["provider/a"]["read"] != .3 {
		t.Fatal(r.Body)
	}
}
