package sysmgr

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadTemps(t *testing.T) {
	for name, c := range map[string]struct {
		files map[string]string
		cpu   float64 // 0: none
		gpus  []GPUTemp
	}{
		"Intel, two sockets": {map[string]string{
			"class/hwmon/hwmon0/name": "coretemp", "class/hwmon/hwmon0/temp1_input": "51000", "class/hwmon/hwmon0/temp1_label": "Package id 0", "class/hwmon/hwmon0/temp2_input": "48000",
			"class/hwmon/hwmon1/name": "coretemp", "class/hwmon/hwmon1/temp1_input": "57000",
			"class/hwmon/hwmon2/name": "nvme", "class/hwmon/hwmon2/temp1_input": "70000",
		}, 57, nil},
		"AMD": {map[string]string{
			"class/hwmon/hwmon0/name": "k10temp", "class/hwmon/hwmon0/temp1_input": "72500", "class/hwmon/hwmon0/temp1_label": "Tctl", "class/hwmon/hwmon0/temp2_input": "62500", "class/hwmon/hwmon0/temp2_label": "Tdie",
			"class/hwmon/hwmon1/name": "amdgpu", "class/hwmon/hwmon1/temp1_input": "44000", "class/hwmon/hwmon1/temp1_label": "edge", "class/hwmon/hwmon1/temp2_input": "55000", "class/hwmon/hwmon1/temp2_label": "junction",
		}, 62.5, []GPUTemp{{"AMD", 44}}},
		"graphics card asleep": {map[string]string{
			"class/hwmon/hwmon0/name": "amdgpu", "class/hwmon/hwmon0/temp1_input": "44000", "class/hwmon/hwmon0/device/power/runtime_status": "suspended",
		}, 0, nil},
		"ARM board": {map[string]string{
			"class/thermal/thermal_zone0/type": "gpu-thermal", "class/thermal/thermal_zone0/temp": "60000",
			"class/thermal/thermal_zone1/type": "cpu-thermal", "class/thermal/thermal_zone1/temp": "49000",
		}, 49, nil},
		"virtual machine": {nil, 0, nil},
	} {
		dir := t.TempDir()
		for f, text := range c.files {
			p := filepath.Join(dir, f)
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(text+"\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		got := readTemps(dir)
		if (got.CPU == nil) != (c.cpu == 0) || got.CPU != nil && *got.CPU != c.cpu {
			t.Errorf("%s: CPU %v", name, got.CPU)
		}
		if len(got.GPUs) != len(c.gpus) || len(c.gpus) > 0 && got.GPUs[0] != c.gpus[0] {
			t.Errorf("%s: GPUs %v", name, got.GPUs)
		}
	}
}

func TestParseNvidia(t *testing.T) {
	got := parseNvidia("61, NVIDIA GeForce RTX 3060\n[N/A], Tesla K80\n")
	if len(got) != 1 || got[0] != (GPUTemp{"NVIDIA GeForce RTX 3060", 61}) {
		t.Errorf("%v", got)
	}
}
