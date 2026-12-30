package diagnostics

import (
	"strings"
	"testing"
	"time"
)

func TestRecordTruncatesOnUTF8Boundary(t *testing.T) {
	store := New(t.TempDir())
	prefix := strings.Repeat("abc ", (MaxMessage-1)/4) + "abc"
	message := prefix + "界rest"
	if err := store.Record("info", "unicode", message); err != nil {
		t.Fatal(err)
	}
	events, err := store.EventsSince(time.Time{}, "unicode")
	if err != nil || len(events) != 1 {
		t.Fatalf("read events: %v, %v", len(events), err)
	}
	if events[0].Message != prefix+" [truncated]" {
		t.Fatalf("unexpected truncation after %d bytes; tail: %q", len(prefix), events[0].Message[len(events[0].Message)-24:])
	}
}
