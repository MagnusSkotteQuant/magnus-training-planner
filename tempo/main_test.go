package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type mock func(*http.Request) (*http.Response, error)

func (f mock) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestSync(t *testing.T) {
	counts := map[string]int{}
	s := service{key: "fake", client: &http.Client{Transport: mock(func(r *http.Request) (*http.Response, error) {
		path := r.URL.Path
		var body string
		if r.Host != "personal.connectapi.garmin.com" || r.Header.Get("Accept") != "*/*" {
			t.Fatal("Unexpected request")
		}
		if path != tokenPath && r.Header.Get("Authorization") != "Bearer mock.access.token" {
			t.Fatal("Incorrect token")
		}
		switch {
		case path == tokenPath:
			if r.Method != "POST" || r.Header.Get("Authorization") != "ApiKey fake" {
				t.Fatal("Incorrect API key exchange")
			}
			counts["auth"]++
			body = "mock.access.token"
		case strings.HasPrefix(path, "/biometric-"):
			body = `[{"sport":"RUNNING","maxHeartRateUsed":190,"lactateThresholdHeartRateUsed":173}]`
		case strings.HasPrefix(path, "/activitylist-"):
			counts["activities"]++
			body = `[{"activityId":12987654321,"startTimeLocal":"2026-12-11 12:00:00","activityName":"Test run","distance":10000,"duration":2320,"fastestSplit_1000":220,"activeLengths":15,"activityType":{"typeKey":"running"},"startLatitude":55.0}]`
			if r.URL.Query().Get("start") != "0" {
				body = "[]"
			}
		case strings.HasPrefix(path, "/sleep-"):
			counts["sleep"]++
			body = `[{"calendarDate":"2026-12-11","sleepTimeSeconds":28800,"sleepScores":{"overall":{"value":80}}}]`
		case strings.HasPrefix(path, "/usersummary-"):
			counts["daily"]++
			body = `{"data":[{"calendarDate":"2026-12-11","heartRate":{"restingValue":45},"movement":{"steps":{"value":9500}},"bodyBattery":{"latestValue":68}}]}`
		case strings.HasPrefix(path, "/hrv-"):
			counts["hrv"]++
			body = `{"hrvSummaries":[{"calendarDate":"2026-12-11","lastNightAvg":78}]}`
		default:
			t.Fatal("unexpected endpoint")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	data, e := s.load(time.Date(2026, 12, 12, 13, 0, 0, 0, time.UTC))
	if e != nil {
		t.Fatal(e)
	}
	if !s.ids["12987654321"] || counts["activities"] != 2 || counts["auth"] != 1 || counts["hrv"] != 3 || counts["sleep"] != 3 || counts["daily"] != 3 {
		t.Fatal(counts)
	}
	if data["profiles"].([]M)[0]["max"] != 190.0 || data["activities"].([]M)[0]["fastestSplit_1000"] != 220.0 || data["activities"].([]M)[0]["activeLengths"] != 15.0 {
		t.Fatal("missing extended data")
	}
	days := data["days"].(map[string]M)
	d := days["2026-12-11"]
	if len(days) != 84 || d["steps"] != 9500.0 || d["rhr"] != 45.0 || d["hrv"] != 78.0 || d["battery"] != 68.0 || d["score"] != 80.0 || d["sleep"] != 28800.0 {
		t.Fatal(d)
	}
	b, _ := json.Marshal(data)
	for _, v := range []string{"fake", "mock.access", "Latitude"} {
		if bytes.Contains(b, []byte(v)) {
			t.Fatal("unexpected data")
		}
	}
}
func TestFit(t *testing.T) {
	b := []byte{12, 16, 0, 0, 0, 0, 0, 0, '.', 'F', 'I', 'T', 64, 0, 0, 19, 0, 3, 8, 4, 134, 9, 4, 134, 15, 1, 2, 0, 64, 13, 3, 0, 160, 134, 1, 0, 172}
	b[4] = byte(len(b) - 12)
	var archive bytes.Buffer
	w := zip.NewWriter(&archive)
	f, _ := w.Create("test.fit")
	f.Write(b)
	w.Close()
	for _, input := range [][]byte{b, archive.Bytes()} {
		l := readLaps(input)
		if len(l) != 1 || l[0]["duration"] != 200.0 || l[0]["averageHR"] != 172.0 || l[0]["distance"] != 1000.0 {
			t.Fatal(l)
		}
	}
	for i := range b {
		if readLaps(b[:i]) != nil {
			t.Fatal("unexpected partial file")
		}
	}
}
func TestExternalSample(t *testing.T) {
	if os.Getenv("TEST_FIT") == "" {
		t.Skip("Optional Garmin sample")
	}
	b, e := os.ReadFile(os.Getenv("TEST_FIT"))
	if e != nil {
		t.Fatal(e)
	}
	var samples []point
	l := decodeFile(b, &samples)
	if len(samples) == 0 {
		t.Fatal("no samples")
	}
	t.Log("samples", len(samples), samples[0], samples[len(samples)-1])
	if len(l) == 0 {
		t.Fatal("no laps")
	}
	t.Log(len(l), l[0])
}

func TestRecordSamples(t *testing.T) {
	b := []byte{12, 16, 0, 0, 0, 0, 0, 0, '.', 'F', 'I', 'T', 64, 0, 0, 20, 0, 5, 253, 4, 134, 3, 1, 2, 5, 4, 134, 7, 2, 132, 0, 4, 133}
	b = append(b, 0, 100, 1, 1, 1, 166, 160, 134, 1, 0, 184, 0, 1, 2, 3, 4)
	b = append(b, 0, 102, 1, 1, 1, 255, 36, 138, 1, 0, 255, 255, 1, 2, 3, 4)
	b[4] = byte(len(b) - 12)
	var p []point
	decodeFile(b, &p)
	if len(p) != 2 || p[0] != (point{0, 1000, 166, 184, -1, -1}) || p[1] != (point{2, 1009, -1, -1, -1, -1}) {
		t.Fatal(p)
	}
}
