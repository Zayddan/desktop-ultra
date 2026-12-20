//go:build linux

package server

import (
	"bufio"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"os"
	"os/user"
	"strconv"
	"strings"
	"syscall"
	"time"

	"desktop-ultra/internal/loginlink"
	"desktop-ultra/internal/sysuser"
)

// listenLinkSocket serves `desktop-ultra login`. Anyone may connect; the
// kernel tells us who they are (SO_PEERCRED) and they get a link for that
// account only.
func (s *server) listenLinkSocket(path string) (func(), error) {
	if path == "" {
		return func() {}, nil
	}
	if fi, err := os.Lstat(path); err == nil {
		if fi.Mode()&os.ModeSocket == 0 {
			return nil, fmt.Errorf("%s exists and is not a socket", path)
		}
		os.Remove(path) // stale, from a previous run
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o666); err != nil {
		ln.Close()
		return nil, err
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serveLinkConn(c.(*net.UnixConn))
		}
	}()
	return func() { ln.Close(); os.Remove(path) }, nil
}

func peerUID(c *net.UnixConn) (uint32, error) {
	raw, err := c.SyscallConn()
	if err != nil {
		return 0, err
	}
	var cred *syscall.Ucred
	var cerr error
	if err := raw.Control(func(fd uintptr) {
		cred, cerr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return 0, err
	}
	if cerr != nil {
		return 0, cerr
	}
	return cred.Uid, nil
}

func (s *server) serveLinkConn(c *net.UnixConn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	reply := func(r loginlink.Response) { json.NewEncoder(c).Encode(r) }

	uid, err := peerUID(c)
	if err != nil {
		reply(loginlink.Response{Error: "cannot identify the caller"})
		return
	}
	line, _ := bufio.NewReader(c).ReadString('\n')
	cmd := strings.Fields(line)

	pw, err := user.LookupId(strconv.FormatUint(uint64(uid), 10))
	if err != nil {
		reply(loginlink.Response{Error: "unknown user"})
		return
	}
	if len(cmd) > 0 && cmd[0] == "unlock" {
		s.unlock(uid, pw.Username, cmd[1:], reply)
		return
	}
	u, err := sysuser.Lookup(pw.Username)
	if err != nil || u.UID != strconv.FormatUint(uint64(uid), 10) {
		reply(loginlink.Response{Error: "unknown user"})
		return
	}
	if u.UID == "0" && !s.cfg.AllowRoot {
		reply(loginlink.Response{Error: "root cannot sign in to Desktop Ultra (the service was not started with -allow-root); run this as your own user"})
		return
	}
	if !u.CanLogin() {
		reply(loginlink.Response{Error: "this account has no login shell"})
		return
	}
	tok, err := s.links.issue(u)
	if err != nil {
		reply(loginlink.Response{Error: err.Error()})
		return
	}
	log.Printf("sign-in link issued for %s", u.Name)
	reply(loginlink.Response{User: u.Name, Token: tok, URL: s.linkURL(tok), ExpiresIn: int(linkTTL.Seconds())})
}

// unlock lifts the sign-in block after failed attempts. Users may only
// unlock their own name; root may unlock anyone, or everything (IPs too).
func (s *server) unlock(uid uint32, caller string, args []string, reply func(loginlink.Response)) {
	target := caller
	if len(args) > 0 {
		target = args[0]
	}
	if uid != 0 && target != caller {
		reply(loginlink.Response{Error: "only root can unlock another account; run: sudo desktop-ultra unlock " + target})
		return
	}
	if uid == 0 && len(args) == 0 {
		target = ""
	}
	n := s.limiter.reset(target)
	if target == "" {
		log.Printf("sign-in blocks cleared by %s (%d)", caller, n)
		reply(loginlink.Response{Message: fmt.Sprintf("cleared %d sign-in block(s), for every account and address", n)})
		return
	}
	log.Printf("sign-in block for %s cleared by %s", target, caller)
	if n == 0 {
		reply(loginlink.Response{User: target, Message: target + " was not blocked"})
		return
	}
	reply(loginlink.Response{User: target, Message: target + " can sign in again"})
}
