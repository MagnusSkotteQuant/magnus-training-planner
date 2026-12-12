package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDashboardAccess(t *testing.T) {
	a := app{svc: &service{key: "fake-garmin-key", client: &http.Client{Transport: mock(func(r *http.Request) (*http.Response, error) {
		body := "[]"
		if r.URL.Path == tokenPath {
			body = "synthetic.access.token"
		}
		if strings.HasPrefix(r.URL.Path, "/activitylist-") && r.URL.Query().Get("start") == "0" {
			body = fmt.Sprintf(`[{"activityId":12987654321,"startTimeLocal":"%s 12:00:00","distance":10000,"duration":2320,"activityType":{"typeKey":"running"}}]`, time.Now().UTC().Format("2006-01-02"))
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}, password: "test-only-credential", zone: time.UTC}
	request := func(body string, cookie *http.Cookie, site string, code int) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "https://example.test/api/tempo", strings.NewReader(body))
		r.Header.Set("X-Tempo", "dashboard-v1")
		r.Header.Set("Sec-Fetch-Site", site)
		r.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("cache header missing")
		}
		for _, key := range []string{a.svc.key, "synthetic.access.token", a.password} {
			if strings.Contains(w.Body.String(), key) {
				t.Fatal("unexpected response data")
			}
		}
		return w
	}
	request(`{"op":"sync"}`, nil, "same-origin", 401)
	request(`{"op":"laps"}`, nil, "same-origin", 401)
	request(`{"op":"stream"}`, nil, "same-origin", 401)
	request(`{"op":"login","password":"incorrect"}`, nil, "same-origin", 401)
	for _, op := range []string{"history", "weather", "terrain"} {
		request(fmt.Sprintf(`{"op":"%s"}`, op), nil, "same-origin", 401)
	}
	login := request(`{"op":"login","password":"test-only-credential","remember":true}`, nil, "same-origin", 200)
	cookie := login.Result().Cookies()[0]
	if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode || cookie.MaxAge != 30*86400 {
		t.Fatal("cookie properties")
	}
	request(`{"op":"sync"}`, cookie, "cross-site", 403)
	request(`{"op":"laps","id":"12987654321","proof":"invalid"}`, cookie, "same-origin", 403)
	request(`{"op":"stream","id":"12987654321","proof":"invalid"}`, cookie, "same-origin", 403)
	request(`{"op":"history","count":85,"through":"2024-02-29"}`, cookie, "same-origin", 400)
	request(`{"op":"history","count":29,"through":"2024-02-29"}`, cookie, "same-origin", 200)
	request(`{"op":"weather"}`, cookie, "same-origin", 400)
	request(`{"op":"terrain","consent":true,"id":"1","proof":"invalid"}`, cookie, "same-origin", 403)
	data := request(`{"op":"sync"}`, cookie, "same-origin", 200)
	var v struct{ Activities []struct{ ID, Proof string } }
	if json.Unmarshal(data.Body.Bytes(), &v) != nil || len(v.Activities) != 1 || v.Activities[0].Proof != a.sign("lap", "12987654321") {
		t.Fatal("activity unavailable")
	}
	out := request(`{"op":"logout"}`, cookie, "same-origin", 200)
	if out.Result().Cookies()[0].MaxAge != -1 {
		t.Fatal("logout cookie missing")
	}
	cookie.Value += "x"
	request(`{"op":"sync"}`, cookie, "same-origin", 401)
	a.password = "short"
	request(`{"op":"login","password":"short"}`, nil, "same-origin", 503)
}
