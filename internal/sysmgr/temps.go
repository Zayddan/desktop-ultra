package sysmgr

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Temps are in °C. What the server has no sensor for is left out.
type Temps struct {
	CPU  *float64  `json:"cpu,omitempty"`
	GPUs []GPUTemp `json:"gpus"`
}

type GPUTemp struct {
	Name string  `json:"name"`
	Temp float64 `json:"temp"`
}

func ReadTemps(ctx context.Context) Temps {
	t := readTemps("/sys")
	t.GPUs = append(t.GPUs, nvidiaTemps(ctx)...)
	return t
}

// the kernel drivers of processor sensors, on Intel, AMD and ARM
var cpuSensors = map[string]bool{"coretemp": true, "k10temp": true, "zenpower": true, "cpu_thermal": true, "soc_thermal": true}

// NVIDIA's own driver isn't here: it has no sensor file, see nvidiaTemps
var gpuSensors = map[string]string{"amdgpu": "AMD", "radeon": "AMD", "nouveau": "NVIDIA", "i915": "Intel", "xe": "Intel"}

func readTemps(sys string) Temps {
	t := Temps{GPUs: []GPUTemp{}}
	hottest := func(v float64) {
		if t.CPU == nil || v > *t.CPU {
			t.CPU = &v
		}
	}
	dirs, _ := filepath.Glob(filepath.Join(sys, "class/hwmon/hwmon*"))
	for _, dir := range dirs {
		name := sysText(dir, "name")
		brand, gpu := gpuSensors[name]
		if !gpu && !cpuSensors[name] {
			continue
		}
		// reading a sleeping graphics card would wake it up
		if gpu && sysText(dir, "device/power/runtime_status") == "suspended" {
			continue
		}
		if v, ok := chipTemp(dir); ok {
			if gpu {
				t.GPUs = append(t.GPUs, GPUTemp{Name: brand, Temp: v})
			} else {
				hottest(v)
			}
		}
	}
	if t.CPU == nil {
		zones, _ := filepath.Glob(filepath.Join(sys, "class/thermal/thermal_zone*"))
		for _, dir := range zones {
			kind := strings.ReplaceAll(sysText(dir, "type"), "-", "_")
			if kind != "x86_pkg_temp" && !strings.HasPrefix(kind, "cpu") && !strings.HasPrefix(kind, "soc") {
				continue
			}
			if v, ok := milli(filepath.Join(dir, "temp")); ok {
				hottest(v)
			}
		}
	}
	return t
}

// chipTemp is the sensor for the whole chip, or the hottest of its parts.
func chipTemp(dir string) (float64, bool) {
	inputs, _ := filepath.Glob(filepath.Join(dir, "temp*_input"))
	var best float64
	found := false
	for _, in := range inputs {
		v, ok := milli(in)
		if !ok {
			continue
		}
		label := sysText(strings.TrimSuffix(in, "_input") + "_label")
		// Tctl is raised on purpose on some AMD chips: Tdie is the real one
		if label == "Tdie" || label == "edge" {
			return v, true
		}
		if !found || v > best {
			best, found = v, true
		}
	}
	return best, found
}

func sysText(path ...string) string {
	b, _ := os.ReadFile(filepath.Join(path...))
	return strings.TrimSpace(string(b))
}

func milli(path string) (float64, bool) {
	n, err := strconv.Atoi(sysText(path))
	// a sensor that isn't connected reads 0 or nonsense
	if err != nil || n <= 0 || n > 150_000 {
		return 0, false
	}
	return float64(n) / 1000, true
}

var nvidia struct {
	sync.Mutex
	at   time.Time
	last []GPUTemp
}

func nvidiaTemps(ctx context.Context) []GPUTemp {
	cards, _ := filepath.Glob("/proc/driver/nvidia/gpus/*")
	var awake []string
	for _, c := range cards {
		id := filepath.Base(c)
		if sysText("/sys/bus/pci/devices", id, "power/runtime_status") != "suspended" {
			awake = append(awake, id)
		}
	}
	if len(awake) == 0 {
		return nil
	}
	nvidia.Lock()
	defer nvidia.Unlock()
	if time.Since(nvidia.at) < 4*time.Second {
		return nvidia.last
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "nvidia-smi", "-i", strings.Join(awake, ","), "--query-gpu=temperature.gpu,name", "--format=csv,noheader,nounits").Output()
	nvidia.at, nvidia.last = time.Now(), nil
	if err == nil {
		nvidia.last = parseNvidia(string(out))
	}
	return nvidia.last
}

func parseNvidia(out string) []GPUTemp {
	var list []GPUTemp
	for _, line := range strings.Split(out, "\n") {
		temp, name, _ := strings.Cut(line, ",")
		if v, err := strconv.ParseFloat(strings.TrimSpace(temp), 64); err == nil {
			list = append(list, GPUTemp{Name: strings.TrimSpace(name), Temp: v})
		}
	}
	return list
}
