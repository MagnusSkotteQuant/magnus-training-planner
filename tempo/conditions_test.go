package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestHistoryWindow(t *testing.T) {
	dates := []string{}
	s := service{key: "fake", client: &http.Client{Transport: mock(func(r *http.Request) (*http.Response, error) {
		body := "[]"
		switch {
		case r.URL.Path == tokenPath:
			body = "mock.access.token"
		case strings.HasPrefix(r.URL.Path, "/activitylist-"):
			if r.URL.Query().Get("startDate") != "2024-02-01" || r.URL.Query().Get("endDate") != "2024-02-29" {
				t.Fatal("incorrect dates")
			}
			if r.URL.Query().Get("start") == "0" {
				body = `[{"activityId":51,"startTimeLocal":"2024-02-01 11:00:00"},{"activityId":99,"startTimeLocal":"2024-01-31 12:00:00"}]`
			}
		case strings.HasPrefix(r.URL.Path, "/sleep-"):
			dates = append(dates, r.URL.Query().Get("startDate"))
		case strings.HasPrefix(r.URL.Path, "/biometric-"):
			t.Fatal("historical batch should skip profile")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	data, e := s.window(time.Date(2024, 2, 29, 0, 0, 0, 0, time.UTC), 29, false)
	if e != nil || len(data["days"].(map[string]M)) != 29 || len(data["activities"].([]M)) != 1 || strings.Join(dates, ",") != "2024-02-02,2024-02-01" {
		t.Fatal(e, dates)
	}
}
func TestRouteLookup(t *testing.T) {
	// Public synthetic route with signed FIT coordinates.
	b := []byte{12, 16, 0, 0, 0, 0, 0, 0, '.', 'F', 'I', 'T', 64, 0, 0, 20, 0, 3, 253, 4, 134, 0, 4, 133, 1, 4, 133}
	for i := 0; i < 30; i++ {
		b = append(b, 0)
		b = binary.LittleEndian.AppendUint32(b, 1000000000+uint32(i*10))
		b = binary.LittleEndian.AppendUint32(b, uint32(int32((52.52+.0004*float64(i))*2147483648/180)))
		lon := -1.32456
		b = binary.LittleEndian.AppendUint32(b, uint32(int32(lon*2147483648/180)))
	}
	binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-12))
	var route []fix
	decodeRoute(b, nil, &route)
	if len(route) != 30 || math.Abs(route[0].lon+1.32456) > .00001 {
		t.Fatal("coordinates")
	}
	calls := 0
	c := &http.Client{Transport: mock(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || !strings.HasSuffix(r.Host, ".open-meteo.com") {
			t.Fatal("external request")
		}
		q := r.URL.Query()
		var body []byte
		if r.URL.Path == "/v1/elevation" {
			n := len(strings.Split(q.Get("latitude"), ","))
			if n > 100 || !strings.HasPrefix(q.Get("longitude"), "-1.325,") {
				t.Fatal("wrong rounding")
			}
			heights := make([]float64, n)
			for i := range heights {
				heights[i] = float64(i * 4)
			}
			body, _ = json.Marshal(M{"elevation": heights})
		} else {
			if q.Get("longitude") != "-1.32" || q.Get("start_date") != time.Unix(1631065750, 0).UTC().Format("2006-01-02") {
				t.Fatal("incorrect date or location")
			}
			values := make([]int, 24)
			for i := range values {
				values[i] = i
			}
			body, _ = json.Marshal(M{"hourly": M{"temperature_2m": values, "relative_humidity_2m": values, "wind_speed_10m": values}})
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})}
	for _, kind := range []string{"weather", "terrain"} {
		v, e := contextLookup(context.Background(), c, kind, route)
		if e != nil || strings.Contains(fmt.Sprint(v), "-1.32") {
			t.Fatal(e)
		}
		if kind == "terrain" && v["gain"].(float64) < 30 {
			t.Fatal(v)
		}
		if kind == "weather" && int(v["temp"].(float64)) != time.Unix(1631065750, 0).UTC().Hour() {
			t.Fatal(v)
		}
	}
	if _, e := contextLookup(context.Background(), c, "terrain", nil); e == nil || calls != 2 {
		t.Fatal("lookup when no GPS")
	}
}
