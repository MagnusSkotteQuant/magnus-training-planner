package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"io"
	"strings"
)

// Standard FIT laps and optional record samples. Never include GPS or absolute timestamps.
// Relative seconds, cumulative metres, HR, watts, cadence, speed (m/s). Missing = -1.
type point [6]float64
type field struct{ id, size int }
type definition struct {
	message uint16
	order   binary.ByteOrder
	fields  []field
}

func readLaps(b []byte) []M                    { return decodeFile(b, nil) }
func decodeFile(b []byte, points *[]point) []M { return decodeRoute(b, points, nil) }
func decodeRoute(b []byte, points *[]point, route *[]fix) []M {
	if len(b) > 4 && string(b[:2]) == "PK" {
		z, e := zip.NewReader(bytes.NewReader(b), int64(len(b)))
		if e != nil {
			return nil
		}
		for _, f := range z.File {
			if strings.HasSuffix(strings.ToLower(f.Name), ".fit") {
				r, e := f.Open()
				if e != nil {
					return nil
				}
				data, e := io.ReadAll(io.LimitReader(r, 32<<20))
				r.Close()
				if e != nil {
					return nil
				}
				return fit(data, points, route)
			}
		}
		return nil
	}
	return fit(b, points, route)
}
func fit(b []byte, points *[]point, route *[]fix) []M {
	if len(b) < 12 || b[0] < 12 || string(b[8:12]) != ".FIT" {
		return nil
	}
	pos := int(b[0])
	end := pos + int(binary.LittleEndian.Uint32(b[4:8]))
	if end > len(b) {
		return nil
	}
	var previous, origin uint32
	defs := [16]definition{}
	laps := []M{}
	for pos < end {
		h := b[pos]
		pos++
		index := int(h & 15)
		if h&128 != 0 {
			index = int(h >> 5 & 3)
		}
		if h&192 == 64 {
			if pos+5 > end {
				return nil
			}
			d := definition{order: binary.LittleEndian}
			if b[pos+1] == 1 {
				d.order = binary.BigEndian
			}
			d.message = d.order.Uint16(b[pos+2:])
			pos += 4
			for j := 0; j <= int((h>>5)&1); j++ {
				if pos >= end {
					return nil
				}
				n := int(b[pos])
				pos++
				if pos+3*n > end {
					return nil
				}
				for l := 0; l < n; l++ {
					id := int(b[pos])
					if j == 1 {
						id = -1
					}
					d.fields = append(d.fields, field{id, int(b[pos+1])})
					pos += 3
				}
			}
			defs[index] = d
			continue
		}
		d := defs[index]
		if d.order == nil {
			return nil
		}
		var nums [20]float64
		sample := point{-1, -1, -1, -1, -1, -1}
		var stamp uint32
		var coords [2]float64
		var seen [2]bool
		if h&128 != 0 && previous != 0 {
			stamp = (previous &^ 31) | uint32(h&31)
			if stamp < previous {
				stamp += 32
			}
		}

		for _, f := range d.fields {
			if pos+f.size > end {
				return nil
			}
			data := b[pos : pos+f.size]
			pos += f.size
			if f.id != 253 && !(route != nil && d.message == 20 && (f.id == 0 || f.id == 1)) && !(d.message == 19 && f.id >= 7 && f.id <= 19) && !(d.message == 20 && points != nil && (f.id == 3 || f.id == 4 || f.id == 5 || f.id == 6 || f.id == 7 || f.id == 73)) {
				continue
			}
			var n uint32
			switch f.size {
			case 1:
				n = uint32(data[0])
				if n == 255 {
					continue
				}
			case 2:
				n = uint32(d.order.Uint16(data))
				if n == 65535 {
					continue
				}
			case 4:
				n = d.order.Uint32(data)
				if n == 4294967295 && !(d.message == 20 && f.id <= 1) {
					continue
				}
			default:
				continue
			}
			if f.id == 253 {
				stamp = n
				continue
			}
			if d.message == 19 {
				nums[f.id] = float64(n)
				continue
			}
			switch f.id {
			case 0, 1:
				if n != 0x7fffffff && f.size == 4 {
					coords[f.id] = float64(int32(n)) * 180 / 2147483648
					seen[f.id] = true
				}
			case 3:
				if n >= 30 && n <= 240 {
					sample[2] = float64(n)
				}
			case 4:
				sample[4] = float64(n)
			case 5:
				sample[1] = float64(n) / 100
			case 6, 73:
				sample[5] = float64(n) / 1000
			case 7:
				sample[3] = float64(n)
			}
		}
		if stamp != 0 {
			previous = stamp
		}
		if route != nil && d.message == 20 && seen[0] && seen[1] && stamp > 0 && len(*route) < 75000 && coords[0] >= -90 && coords[0] <= 90 && (coords[0] != 0 || coords[1] != 0) {
			*route = append(*route, fix{coords[0], coords[1], stamp})
		}
		if points != nil && d.message == 20 && stamp != 0 {
			if origin == 0 {
				origin = stamp
			}
			if stamp >= origin && len(*points) < 75000 {
				sample[0] = float64(stamp - origin)
				if len(*points) == 0 || sample[0] > (*points)[len(*points)-1][0] {
					*points = append(*points, sample)
				}
			}
		}
		if d.message == 19 && nums[8] > 0 {
			laps = append(laps, M{"duration": nums[8] / 1000, "distance": nums[9] / 100, "averageHR": nums[15], "maxHR": nums[16], "avgPower": nums[19]})
		}
		if len(laps) > 5000 {
			return nil
		}
	}
	return laps
}
