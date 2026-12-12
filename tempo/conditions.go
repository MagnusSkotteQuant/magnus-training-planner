package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"
)

// Only explicit lookups decode coordinates. No Garmin headers on these requests.
type fix struct {
	lat, lon float64
	stamp    uint32
}

var serviceError = errors.New("Open-Meteo did not return usable data. Try another session or retry later.")

func lookup(ctx context.Context, c *http.Client, link string, out any) error {
	req, e := http.NewRequestWithContext(ctx, "GET", link, nil)
	if e != nil {
		return serviceError
	}
	r, e := c.Do(req)
	if e != nil {
		return serviceError
	}
	defer r.Body.Close()
	if r.StatusCode == 429 {
		return errors.New("Open-Meteo asked Tempo to slow down. Try later.")
	}
	if r.StatusCode != 200 || json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(out) != nil {
		return serviceError
	}
	return nil
}
func contextLookup(parent context.Context, c *http.Client, kind string, route []fix) (M, error) {
	if len(route) < 2 {
		return nil, errors.New("No usable GPS track. Choose an outdoor activity with GPS.")
	}
	ctx, cancel := context.WithTimeout(parent, 24*time.Second)
	defer cancel()
	if kind == "weather" {
		mid := route[len(route)/2]
		when := time.Unix(631065600+int64(mid.stamp), 0).UTC()
		day := when.Format("2006-01-02")
		host := "https://archive-api.open-meteo.com/v1/archive"
		if time.Since(when) < 7*24*time.Hour {
			host = "https://api.open-meteo.com/v1/forecast"
		}
		link := fmt.Sprintf("%s?latitude=%.2f&longitude=%.2f&start_date=%s&end_date=%s&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m&wind_speed_unit=ms", host, mid.lat, mid.lon, day, day)
		var data struct{ Hourly map[string][]*float64 }
		if e := lookup(ctx, c, link, &data); e != nil {
			return nil, e
		}
		out := M{}
		for k, j := range map[string]string{"temp": "temperature_2m", "humidity": "relative_humidity_2m", "wind": "wind_speed_10m"} {
			values := data.Hourly[j]
			if len(values) <= when.Hour() || values[when.Hour()] == nil {
				return nil, serviceError
			}
			out[k] = *values[when.Hour()]
		}
		return out, nil
	}
	// Accumulate horizontal track length, rejecting impossible GPS jumps.
	dist := make([]float64, len(route))
	for i := 1; i < len(route); i++ {
		a, b := route[i-1], route[i]
		dx := math.Remainder(b.lon-a.lon, 360) * math.Cos((b.lat+a.lat)*math.Pi/360)
		metres := 111195 * math.Hypot(b.lat-a.lat, dx)
		if metres > math.Max(100, 45*(float64(b.stamp)-float64(a.stamp))) || metres > 1000 {
			return nil, errors.New("GPS track has a large jump. Ascent would be unreliable.")
		}
		dist[i] = dist[i-1] + metres
	}
	total := dist[len(route)-1]
	if total < 300 {
		return nil, errors.New("At least 300 m of GPS track is needed.")
	}
	n := min(300, len(route), int(total/90)+1)
	profile := make([]float64, 0, n)
	for i, j := 0, 0; i < n; {
		var lat, lon []string
		for len(lat) < 100 && i < n {
			target := total * float64(i) / float64(n-1)
			for j < len(route)-1 && dist[j] < target {
				j++
			}
			lat = append(lat, fmt.Sprintf("%.3f", route[j].lat))
			lon = append(lon, fmt.Sprintf("%.3f", route[j].lon))
			i++
		}
		var data struct{ Elevation []*float64 }
		link := "https://api.open-meteo.com/v1/elevation?latitude=" + strings.Join(lat, ",") + "&longitude=" + strings.Join(lon, ",")
		if e := lookup(ctx, c, link, &data); e != nil {
			return nil, e
		}
		if len(data.Elevation) != len(lat) {
			return nil, serviceError
		}
		for _, v := range data.Elevation {
			if v == nil || *v < -500 || *v > 9000 {
				return nil, serviceError
			}
			profile = append(profile, *v)
		}
	}
	// Smooth single-cell spikes and use a 3 m dead band to reduce noise.
	smooth := append([]float64{}, profile...)
	for i := 1; i < n-1; i++ {
		smooth[i] = (profile[i-1] + 2*profile[i] + profile[i+1]) / 4
	}
	gain, base := 0., smooth[0]
	for _, v := range smooth[1:] {
		if v >= base+3 {
			gain += v - base
			base = v
		} else if v < base {
			base = v
		}
	}
	return M{"gain": math.Round(gain), "profile": smooth, "metres": math.Round(total)}, nil
}
