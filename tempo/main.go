package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	_ "time/tzdata"

	"net/http"
	"os"

	"strconv"
	"strings"
	"sync"

	"time"
)

//go:embed index.html
var page []byte

//go:embed lab.js explore.js exports.js lab.css performance.js history.js insights.js
var assets embed.FS

const api = "https://personal.connectapi.garmin.com"
const tokenPath = "/personalapitoken-service/personal-api/personal-api-key/token"

type M = map[string]any
type service struct {
	sync.Mutex
	client     *http.Client
	key, token string
	expires    time.Time
	ids        map[string]bool
}

func (s *service) call(path string) ([]byte, error) {
	method, auth := "GET", "Bearer "+s.token
	if path == tokenPath {
		method, auth = "POST", "ApiKey "+s.key
	}
	req, err := http.NewRequest(method, api+path, nil)
	if err != nil {
		return nil, errors.New("Invalid request.")
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("Accept", "*/*")
	res, err := s.client.Do(req)
	if err != nil {
		return nil, errors.New("Cannot reach Garmin. Check your connection and try again.")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 200, 204:
	case 401, 403:
		s.token = ""
		return nil, errors.New("Garmin declined access. Check GARMIN_API_KEY in Vercel and redeploy after changing it.")
	case 429:
		return nil, errors.New("Garmin asked Tempo to slow down. Wait a few minutes before syncing again.")
	default:
		return nil, fmt.Errorf("Garmin returned HTTP %d. Try again later.", res.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, 24<<20))
	if e != nil {
		return nil, errors.New("Incomplete Garmin response.")
	}
	return b, nil
}
func (s *service) auth() error {
	if s.token != "" && time.Now().Before(s.expires) {
		return nil
	}
	if s.key == "" {
		return errors.New("Enter your Garmin Personal API key.")
	}
	b, e := s.call(tokenPath)
	if e != nil {
		return e
	}
	t := strings.TrimSpace(string(b))
	var m M
	if json.Unmarshal(b, &m) == nil {
		t, _ = m["access_token"].(string)
	}
	if len(t) < 10 || strings.ContainsAny(t, " \t\r\n<>") {
		return errors.New("Garmin returned an unexpected access token.")
	}
	s.token = t
	s.expires = time.Now().Add(22 * time.Hour)
	return nil
}
func (s *service) list(path string) ([]M, error) {
	b, err := s.call(path)
	if err != nil {
		return nil, err
	}
	if len(b) == 0 {
		return nil, nil
	}
	var a []M
	if json.Unmarshal(b, &a) == nil {
		return a, nil
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(b, &obj) == nil {
		for _, k := range []string{"data", "hrvSummaries", "activities", "dailySleepSummaries", "dailySummaries"} {
			if v, ok := obj[k]; ok && json.Unmarshal(v, &a) == nil {
				return a, nil
			}
		}
	}
	return nil, errors.New("Unrecognized list format.")
}
func get(m M, path string) any {
	var v any = m
	for _, p := range strings.Split(path, ".") {
		obj, _ := v.(M)
		v = obj[p]
	}
	return v
}
func pick(m M, paths ...string) any {
	for _, p := range paths {
		v := get(m, p)
		if v != nil {
			return v
		}
	}
	return nil
}
func activityID(x any) string {
	var s string
	switch v := x.(type) {
	case float64:
		s = strconv.FormatFloat(v, 'f', -1, 64)
	case string:
		s = v
	}
	if _, err := strconv.ParseUint(s, 10, 64); err != nil {
		return ""
	}
	return s
}
func (s *service) load(today time.Time) (M, error) {
	return s.window(today, 84, true)
}
func (s *service) window(today time.Time, count int, current bool) (M, error) {
	if e := s.auth(); e != nil {
		return nil, e
	}
	date := func(i int) string { return today.AddDate(0, 0, -i).Format("2006-01-02") }
	days := map[string]M{}
	acts := []M{}
	warnings := []string{}
	ids := map[string]bool{}
	for i := 0; i < count; i++ {
		days[date(i)] = M{"date": date(i)}
	}
	params := func(a, b int) string { return "?startDate=" + date(a) + "&endDate=" + date(b) }
	for start := 0; start < 2000; {
		rows, e := s.list("/activitylist-service/activities/search/activities" + params(count-1, 0) + "&limit=100&start=" + strconv.Itoa(start))
		if e != nil {
			if start == 0 || !current {
				return nil, e
			}
			warnings = append(warnings, "Earlier activities unavailable. "+e.Error())
			break
		}
		if len(rows) == 0 {
			break
		}
		prior := len(acts)
		for _, r := range rows {
			id := activityID(r["activityId"])
			if id == "" || ids[id] {
				continue
			}
			when, _ := pick(r, "startTimeLocal", "startTimeGMT").(string)
			if len(when) < 10 || days[when[:10]] == nil {
				continue
			}
			ids[id] = true
			a := M{"id": id, "date": when[:10], "time": when, "name": r["activityName"], "type": pick(r, "activityType.typeKey", "activityTypeDTO.typeKey"), "parent": activityID(r["parentId"]), "event": get(r, "eventType.typeKey")}
			for _, f := range strings.Fields("distance duration elapsedDuration movingDuration fastestSplit_400 fastestSplit_1000 fastestSplit_1500 fastestSplit_1609 fastestSplit_5000 fastestSplit_10000 fastestSplit_21098 fastestSplit_42195 lactateThresholdBpm trainingStressScore averageSwolf activeLengths poolLength strokes averageSwimCadenceInStrokesPerMinute elevationGain averageHR maxHR avgPower normPower calories averageRunningCadenceInStepsPerMinute averageBikingCadenceInRevPerMinute activityTrainingLoad aerobicTrainingEffect anaerobicTrainingEffect hrTimeInZone_1 hrTimeInZone_2 hrTimeInZone_3 hrTimeInZone_4 hrTimeInZone_5") {
				if n, ok := r[f].(float64); ok {
					a[f] = n
				}
			}
			acts = append(acts, a)
		}
		start += len(rows)
		if len(acts) == prior {
			break
		}
	}
	s.ids = ids
	for _, kind := range []string{"HRV", "Sleep", "Daily stats"} {
		for i := 0; i < count; i += 28 {
			path := "/hrv-service/hrv/daily/" + date(min(i+27, count-1)) + "/" + date(i)
			if kind == "Sleep" {
				path = "/sleep-service/sleep/dailySleepSummariesByDate" + params(min(i+27, count-1), i)
			}
			if kind == "Daily stats" {
				path = "/usersummary-service/v2/dailysummaries" + params(min(i+27, count-1), i)
			}
			rows, e := s.list(path)
			if e != nil {
				if !current && (strings.Contains(e.Error(), "slow down") || strings.Contains(e.Error(), "declined access")) {
					return nil, e
				}
				warnings = append(warnings, kind+" incomplete. "+e.Error())
				break
			}
			for _, r := range rows {
				d := days[fmt.Sprint(r["calendarDate"])]
				if d == nil {
					continue
				}
				switch kind {
				case "Sleep":
					d["sleep"] = r["sleepTimeSeconds"]
					d["score"] = pick(r, "sleepScores.overall.value", "sleepScore")
				case "HRV":
					d["hrv"] = r["lastNightAvg"]
				default:
					d["rhr"] = pick(r, "heartRate.restingValue", "restingHeartRate")
					d["steps"] = pick(r, "movement.steps.value", "totalSteps")
					d["battery"] = pick(r, "bodyBattery.latestValue", "bodyBattery.endOfDayValue", "bodyBatteryMostRecentValue")
					d["stress"] = pick(r, "stress.avgLevel", "averageStressLevel")
				}
			}
		}
	}
	profiles := []M{}
	if current {
		if zones, err := s.list("/biometric-service/heartRateZones/v2?generateDefaults=false"); err == nil {
			for _, z := range zones {
				profiles = append(profiles, M{"sport": z["sport"], "max": z["maxHeartRateUsed"], "rest": z["restingHeartRateUsed"], "lt": z["lactateThresholdHeartRateUsed"]})
			}
		}
	}
	return M{"profiles": profiles, "days": days, "activities": acts, "today": date(0), "warnings": warnings}, nil
}

// One private owner per deployment. Credentials and Garmin tokens stay server-side.
const cookieName = "__Host-tempo"

type app struct {
	svc      *service
	password string
	zone     *time.Location
	attempts sync.Mutex
	failed   int
	since    time.Time
}

func (a *app) sign(scope, value string) string {
	h := hmac.New(sha256.New, []byte(a.svc.key))
	fmt.Fprintf(h, "tempo-v1\x00%s\x00%s\x00%s", a.password, scope, value)
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}
func (a *app) session(r *http.Request) bool {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 3 {
		return false
	}
	end, e := strconv.ParseInt(parts[0], 10, 64)
	return e == nil && end > time.Now().Unix() && hmac.Equal([]byte(parts[2]), []byte(a.sign("session", parts[0]+"."+parts[1])))
}
func (a *app) setSession(w http.ResponseWriter, lifetime int) {
	c := &http.Cookie{Name: cookieName, Path: "/", MaxAge: lifetime, Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode}
	if lifetime > 0 {
		b := make([]byte, 24)
		if _, err := rand.Read(b); err != nil {
			panic("Random source unavailable")
		}
		payload := strconv.FormatInt(time.Now().Unix()+int64(lifetime), 10) + "." + base64.RawURLEncoding.EncodeToString(b)
		c.Value = payload + "." + a.sign("session", payload)
	}
	http.SetCookie(w, c)
}
func (a *app) login(password string) int {
	a.attempts.Lock()
	defer a.attempts.Unlock()
	if time.Since(a.since) > time.Minute {
		a.failed = 0
		a.since = time.Now()
	}
	if a.failed >= 8 {
		return 429
	}
	got, want := sha256.Sum256([]byte(password)), sha256.Sum256([]byte(a.password))
	if subtle.ConstantTimeCompare(got[:], want[:]) != 1 {
		a.failed++
		return 401
	}
	a.failed = 0
	return 200
}
func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store, max-age=0")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data: 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	if (r.URL.Path == "/" || r.URL.Path == "/index.html") && (r.Method == "GET" || r.Method == "HEAD") {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(page)
		return
	}
	if r.Method == "GET" || r.Method == "HEAD" {
		switch r.URL.Path {
		case "/lab.js", "/explore.js", "/exports.js", "/lab.css", "/performance.js", "/history.js", "/insights.js":
			body, err := assets.ReadFile(r.URL.Path[1:])
			if err != nil {
				http.NotFound(w, r)
				return
			}
			mime := "text/javascript"
			if strings.HasSuffix(r.URL.Path, ".css") {
				mime = "text/css"
			}
			w.Header().Set("Content-Type", mime+"; charset=utf-8")
			w.Write(body)
			return
		}
	}
	if r.URL.Path != "/api/tempo" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	send := func(code int, v M) { w.WriteHeader(code); json.NewEncoder(w).Encode(v) }
	fail := func(code int, m string) { send(code, M{"error": m}) }
	// Require a custom request header and never allow cross-origin preflight.
	site := r.Header.Get("Sec-Fetch-Site")
	if r.Method != "POST" || r.Header.Get("X-Tempo") != "dashboard-v1" || r.Header.Get("Content-Type") != "application/json" || (site != "" && site != "same-origin") {
		fail(403, "Open the dashboard directly and try again.")
		return
	}
	var p struct {
		Op, Password, ID, Proof string
		Remember, Consent       bool
		Through                 string
		Count                   int
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&p) != nil {
		fail(400, "Invalid request.")
		return
	}
	if p.Op == "logout" {
		a.setSession(w, -1)
		send(200, M{})
		return
	}
	if len(a.password) < 16 || len(a.password) > 512 || a.password == a.svc.key || a.svc.key == "" {
		fail(503, "Set GARMIN_API_KEY and a different TEMPO_PASSWORD of 16–512 characters in Vercel, then redeploy.")
		return
	}
	if p.Op == "login" {
		code := a.login(p.Password)
		if code == 429 {
			fail(429, "Too many sign-in attempts. Wait a minute.")
			return
		}
		if code != 200 {
			fail(401, "Incorrect dashboard password. Use the password you set in Vercel.")
			return
		}
		age := 12 * 3600
		if p.Remember {
			age = 30 * 24 * 3600
		}
		a.setSession(w, age)
		send(200, M{"connected": true})
		return
	}
	authorized := a.session(r)
	if p.Op == "status" {
		send(200, M{"connected": authorized})
		return
	}
	if !authorized {
		fail(401, "Sign in to continue.")
		return
	}
	s := a.svc
	s.Lock()
	defer s.Unlock()
	switch p.Op {
	case "sync", "history":
		end := time.Now().In(a.zone)
		count := 84
		if p.Op == "history" {
			through, e := time.ParseInLocation("2006-01-02", p.Through, a.zone)
			if e != nil || through.After(end) || through.Year() < 2000 || p.Count < 1 || p.Count > 84 {
				fail(400, "Invalid history range.")
				return
			}
			end, count = through, p.Count
		}
		data, err := s.window(end, count, p.Op == "sync")
		if err != nil {
			fail(502, err.Error())
			return
		}
		for _, act := range data["activities"].([]M) {
			act["proof"] = a.sign("lap", act["id"].(string))
		}
		if p.Op == "sync" {
			data["cacheKey"] = a.sign("browser-cache", "history-v3")
		}
		send(200, data)
	case "laps", "stream", "terrain", "weather":
		external := p.Op == "terrain" || p.Op == "weather"
		if external && !p.Consent {
			fail(400, "Confirm the location lookup first.")
			return
		}
		if activityID(p.ID) == "" || !hmac.Equal([]byte(p.Proof), []byte(a.sign("lap", p.ID))) {
			fail(403, "Refresh your activities first.")
			return
		}
		if err := s.auth(); err != nil {
			fail(502, err.Error())
			return
		}
		b, err := s.call("/download-service/files/activity/" + p.ID)
		if err != nil {
			fail(502, err.Error())
			return
		}
		if external {
			var route []fix
			decodeRoute(b, nil, &route)
			result, e := contextLookup(r.Context(), s.client, p.Op, route)
			if e != nil {
				fail(422, e.Error())
				return
			}
			send(200, result)
			return
		}
		if p.Op == "stream" {
			points := []point{}
			decoded := decodeFile(b, &points)
			if len(points) < 2 {
				fail(422, "No usable time series in this activity. Try a different workout.")
				return
			}
			send(200, M{"points": points, "laps": decoded})
			return
		}
		laps := readLaps(b)
		if len(laps) == 0 {
			fail(422, "No readable FIT laps for this activity.")
			return
		}
		send(200, M{"laps": laps})
	default:
		fail(400, "Invalid operation.")
	}
}
func main() {
	zone, err := time.LoadLocation("Europe/Copenhagen")
	if err != nil {
		panic("Missing time zone")
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	c := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	server := http.Server{Addr: ":" + port, Handler: &app{svc: &service{key: strings.TrimSpace(os.Getenv("GARMIN_API_KEY")), client: c}, password: strings.TrimSpace(os.Getenv("TEMPO_PASSWORD")), zone: zone}, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 45 * time.Second}
	if err := server.ListenAndServe(); err != nil {
		panic(err)
	}
}
