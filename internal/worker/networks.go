package worker

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"desktop-ultra/internal/docker"
)

type networkMember struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	IP      string `json:"ip,omitempty"`
	Running bool   `json:"running"`
	Project string `json:"project,omitempty"`
}

type networkItem struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Driver     string          `json:"driver"`
	Subnets    []string        `json:"subnets"`
	Gateways   []string        `json:"gateways"`
	Internal   bool            `json:"internal"`
	Builtin    bool            `json:"builtin"`
	Project    string          `json:"project,omitempty"`
	Containers []networkMember `json:"containers"`
}

type rawNetwork struct {
	ID       string `json:"Id"`
	Name     string
	Driver   string
	Internal bool
	Ingress  bool
	Labels   map[string]string
	IPAM     struct {
		Config []struct{ Subnet, Gateway string }
	}
}

type rawMember struct {
	ID              string `json:"Id"`
	Names           []string
	State           string
	Labels          map[string]string
	NetworkSettings struct {
		Networks map[string]struct{ NetworkID, IPAddress string }
	}
}

// joinNetworks puts each container under its networks. Docker only counts the
// running ones, but a stopped one can't start again without its network.
func joinNetworks(nets []rawNetwork, containers []rawMember) []networkItem {
	list := make([]networkItem, 0, len(nets))
	for _, n := range nets {
		it := networkItem{
			ID: n.ID, Name: n.Name, Driver: n.Driver, Internal: n.Internal,
			Builtin: docker.BuiltinNetwork(n.Name) || n.Ingress || n.Name == "docker_gwbridge",
			Project: n.Labels["com.docker.compose.project"],
			Subnets: []string{}, Gateways: []string{}, Containers: []networkMember{},
		}
		for _, c := range n.IPAM.Config {
			if c.Subnet != "" {
				it.Subnets = append(it.Subnets, c.Subnet)
			}
			if c.Gateway != "" {
				it.Gateways = append(it.Gateways, c.Gateway)
			}
		}
		for _, c := range containers {
			for name, e := range c.NetworkSettings.Networks {
				if e.NetworkID != n.ID && (e.NetworkID != "" || name != n.Name) {
					continue
				}
				m := networkMember{ID: c.ID, IP: e.IPAddress, Running: c.State == "running", Project: c.Labels["com.docker.compose.project"]}
				if len(c.Names) > 0 {
					m.Name = strings.TrimPrefix(c.Names[0], "/")
				}
				it.Containers = append(it.Containers, m)
			}
		}
		sort.Slice(it.Containers, func(i, j int) bool { return it.Containers[i].Name < it.Containers[j].Name })
		list = append(list, it)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Builtin != list[j].Builtin {
			return !list[i].Builtin
		}
		return list[i].Name < list[j].Name
	})
	return list
}

func (h *handler) listNetworks(ctx context.Context) ([]networkItem, error) {
	var nets []rawNetwork
	if err := h.dockerJSON(ctx, "/networks", nil, &nets); err != nil {
		return nil, err
	}
	var containers []rawMember
	if err := h.dockerJSON(ctx, "/containers/json", url.Values{"all": {"1"}}, &containers); err != nil {
		return nil, err
	}
	return joinNetworks(nets, containers), nil
}

func (h *handler) networks(w http.ResponseWriter, r *http.Request) {
	list, err := h.listNetworks(r.Context())
	if err != nil {
		dockerErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"networks": list})
}

// createNetwork: POST /api/docker/networks {name, subnet, gateway, internal}
func (h *handler) createNetwork(w http.ResponseWriter, r *http.Request) {
	var spec docker.NetworkSpec
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&spec); err != nil {
		writeErr(w, badRequest("invalid JSON"))
		return
	}
	err := spec.CheckHere()
	if err == nil {
		if h.directDocker(r.Context()) {
			err = docker.CreateNetwork(r.Context(), spec)
		} else {
			err = h.adminCall(r.Context(), "docker-network-create", spec, nil)
		}
	}
	h.networkDone(w, err)
}

// linkNetwork: POST /api/docker/networks/{id}/{connect|disconnect} {container}
func (h *handler) linkNetwork(connect bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Container string `json:"container"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
			writeErr(w, badRequest("invalid JSON"))
			return
		}
		link := docker.NetworkLink{Network: r.PathValue("id"), Container: body.Container, Connect: connect}
		if err := link.Check(); err != nil {
			writeErr(w, badRequest(err.Error()))
			return
		}
		var err error
		if h.directDocker(r.Context()) {
			err = docker.LinkNetwork(r.Context(), link)
		} else {
			err = h.adminCall(r.Context(), "docker-network-link", link, nil)
		}
		h.networkDone(w, err)
	}
}

func (h *handler) removeNetwork(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	list, err := h.listNetworks(r.Context())
	if err != nil {
		dockerErr(w, err)
		return
	}
	for _, n := range list {
		if n.ID != id {
			continue
		}
		if len(n.Containers) > 0 {
			writeErr(w, httpError{status: http.StatusConflict, msg: "a container uses this network", code: "network_in_use"})
			return
		}
		_, err := h.dockerDo(r.Context(), docker.Request{Method: "DELETE", Path: "/networks/" + n.ID})
		h.networkDone(w, err)
		return
	}
	writeErr(w, httpError{status: http.StatusNotFound, msg: "this network is gone"})
}

func (h *handler) networkDone(w http.ResponseWriter, err error) {
	var ne *docker.NetworkError
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.As(err, &ne):
		writeErr(w, badCode(ne.Code, ne.Message, "iface", ne.Iface))
	default:
		dockerErr(w, err)
	}
}
