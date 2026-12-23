package monitor

import (
	"testing"
	"time"

	"desktop-ultra/internal/sysmgr"
)

func TestHeatAlerts(t *testing.T) {
	h := heatWatch{}
	r := Rule{On: true, Threshold: 90, Minutes: 5}
	start := time.Now()
	at := func(min int, cpu float64, gpus ...sysmgr.GPUTemp) []Alert {
		return h.alerts(sysmgr.Temps{CPU: &cpu, GPUs: gpus}, r, start.Add(time.Duration(min)*time.Minute))
	}
	if got := at(0, 93); len(got) != 0 {
		t.Errorf("a peak: %+v", got)
	}
	if got := at(2, 80); len(got) != 0 {
		t.Errorf("cooled down: %+v", got)
	}
	if got := at(4, 92); len(got) != 0 {
		t.Errorf("hot again, the time starts over: %+v", got)
	}
	if got := at(8, 92); len(got) != 0 {
		t.Errorf("4 minutes: %+v", got)
	}
	if got := at(10, 87); len(got) != 1 || got[0].ID != "temp:cpu" || got[0].Critical {
		t.Errorf("6 minutes, just below: %+v", got)
	}
	if got := at(12, 84); len(got) != 0 {
		t.Errorf("cooled down: %+v", got)
	}

	gpu := sysmgr.GPUTemp{Name: "RTX", Temp: 97}
	at(20, 50, gpu)
	if got := at(26, 50, gpu); len(got) != 1 || !got[0].Critical || got[0].Args["name"] != "RTX" || !DefaultRules().rule(got[0].ID).On {
		t.Errorf("graphics card: %+v", got)
	}
	at(28, 50)
	if got := at(30, 50, gpu); len(got) != 0 {
		t.Errorf("asleep in between: %+v", got)
	}
}
