package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"io"
	"strings"
)

// Decode only standard lap summaries. Ignore other records, GPS, developer fields and descriptions.
type field struct{ id, size int }
type definition struct {
	message uint16
	order   binary.ByteOrder
	fields  []field
}

func readLaps(b []byte) []M {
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
				return fit(data)
			}
		}
		return nil
	}
	return fit(b)
}
func fit(b []byte) []M {
	if len(b) < 12 || b[0] < 12 || string(b[8:12]) != ".FIT" {
		return nil
	}
	pos := int(b[0])
	end := pos + int(binary.LittleEndian.Uint32(b[4:8]))
	if end > len(b) {
		return nil
	}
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
		for _, f := range d.fields {
			if pos+f.size > end {
				return nil
			}
			data := b[pos : pos+f.size]
			pos += f.size
			if d.message != 19 || f.id < 7 || f.id > 19 {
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
				if n == 4294967295 {
					continue
				}
			default:
				continue
			}
			nums[f.id] = float64(n)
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
