// Command desktop-ultra is a web desktop for driving a Linux server.
//
// The same binary runs in two roles:
//
//	desktop-ultra [flags]   the main daemon (runs as root): PAM login,
//	                        sessions, static UI and a proxy to the workers.
//	desktop-ultra worker    a per-session worker, started by the daemon with
//	                        the logged-in user's uid/gid. It serves the file
//	                        and terminal APIs with that user's permissions.
package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"time"

	"desktop-ultra/internal/admin"
	"desktop-ultra/internal/apps"
	"desktop-ultra/internal/config"
	"desktop-ultra/internal/loginlink"
	"desktop-ultra/internal/sandbox"
	"desktop-ultra/internal/selfupdate"
	"desktop-ultra/internal/server"
	"desktop-ultra/internal/spawn"
	"desktop-ultra/internal/worker"
)

var version = "0.1.0-dev"

func main() {
	worker.Version = version
	apps.Version = version
	if len(os.Args) > 1 && os.Args[1] == "worker" {
		worker.Main()
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "session" {
		spawn.SessionMain() // started by the daemon for each sign-in
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "login" {
		loginlink.Main(os.Args[2:]) // run by users, e.g. over SSH
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "unlock" {
		loginlink.Unlock(os.Args[2:])
		return
	}
	if len(os.Args) > 1 && (os.Args[1] == "app") {
		os.Exit(apps.CLI(os.Args[2:])) // tools for app authors
	}
	if len(os.Args) > 1 && os.Args[1] == "update" {
		os.Exit(selfupdate.CLI(version, os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "sandbox" {
		sandbox.Main(os.Args[2:]) // started by a worker for an app's program
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "admin" {
		admin.Main() // started by a worker through sudo
		return
	}

	cfg := server.Config{}
	flag.StringVar(&cfg.Listen, "listen", ":8443", "listen address (host:port)")
	flag.StringVar(&cfg.DataDir, "data-dir", "/var/lib/desktop-ultra", "state directory (TLS certificate, ...)")
	flag.StringVar(&cfg.RunDir, "run-dir", "/run/desktop-ultra", "runtime directory for worker sockets")
	flag.StringVar(&cfg.TLSCert, "tls-cert", "", "TLS certificate file (default: self-signed in data-dir)")
	flag.StringVar(&cfg.TLSKey, "tls-key", "", "TLS key file (default: self-signed in data-dir)")
	flag.BoolVar(&cfg.NoTLS, "no-tls", false, "serve plain HTTP (prefer -behind-proxy)")
	flag.BoolVar(&cfg.BehindProxy, "behind-proxy", false, "behind a TLS reverse proxy: plain HTTP, only proxy connections, client address from X-Forwarded-For (needs -public-url; listens on 127.0.0.1:8443 unless -listen)")
	trusted := flag.String("trusted-proxies", "127.0.0.1,::1", "with -behind-proxy: proxy addresses (IPs or CIDRs, comma-separated; \"docker\" = "+server.DockerNetworks+")")
	flag.StringVar(&cfg.PAMService, "pam-service", "desktop-ultra", "PAM service name")
	flag.BoolVar(&cfg.AllowRoot, "allow-root", false, "allow root to log in")
	flag.StringVar(&cfg.PasswordSignIn, "password-sign-in", server.PasswordSSH, "who may sign in with a password: \"ssh\" (accounts SSH accepts a password from), \"always\" or \"never\"")
	flag.DurationVar(&cfg.IdleTimeout, "idle-timeout", time.Hour, "close sessions idle for this long")
	flag.StringVar(&cfg.LinkSocket, "link-socket", loginlink.DefaultSocket, "socket for `desktop-ultra login` sign-in links (empty: disabled)")
	flag.StringVar(&cfg.PublicURL, "public-url", "", "address users open, used in sign-in links (default: https://<hostname>:<port>)")
	flag.BoolVar(&cfg.Dev, "dev", false, "development mode: no PAM, no privilege drop, current user only (NEVER in production)")
	flag.StringVar(&cfg.AppCatalog, "app-catalog", config.DefaultCatalog, "index of community apps (https URL, \"none\" to hide)")
	cfgPath := flag.String("config", config.DefaultPath, "settings file (edited from the Settings app); flags given here take precedence")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println("desktop-ultra", version)
		return
	}
	cfg.Version = version

	// fail with new, unconfirmed settings: go back to the previous ones and
	// let systemd restart us (Restart=on-failure)
	fail := func(err error) {
		if config.Pending(*cfgPath) {
			log.Printf("the new settings failed (%v): restoring the previous settings", err)
			if rerr := config.Revert(*cfgPath); rerr != nil {
				log.Printf("restore: %v", rerr)
			}
			os.Exit(1)
		}
		log.Fatal(err)
	}

	// settings file, then explicit flags on top
	set := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { set[f.Name] = true })
	file, err := config.Load(*cfgPath)
	if err != nil {
		fail(err)
	}
	if err := file.Validate(); err != nil {
		fail(fmt.Errorf("%s: %w", *cfgPath, err))
	}
	if !set["listen"] && file.Listen != "" {
		cfg.Listen = file.Listen
	}
	if !set["public-url"] && file.PublicURL != "" {
		cfg.PublicURL = file.PublicURL
	}
	if !set["behind-proxy"] && file.BehindProxy {
		cfg.BehindProxy = true
	}
	if !set["trusted-proxies"] && file.TrustedProxies != "" {
		*trusted = file.TrustedProxies
	}
	if !set["tls-cert"] && !set["tls-key"] && file.TLSCert != "" {
		cfg.TLSCert, cfg.TLSKey = file.TLSCert, file.TLSKey
	}
	if !set["idle-timeout"] && file.IdleTimeout > 0 {
		cfg.IdleTimeout = time.Duration(file.IdleTimeout) * time.Minute
	}
	if !set["allow-root"] && file.AllowRoot {
		cfg.AllowRoot = true
	}
	if !set["password-sign-in"] && file.PasswordSignIn != "" {
		cfg.PasswordSignIn = file.PasswordSignIn
	}
	if err := (config.Settings{PasswordSignIn: cfg.PasswordSignIn}).Validate(); err != nil {
		fail(err)
	}
	if !set["app-catalog"] && file.AppCatalog != "" {
		cfg.AppCatalog = file.AppCatalog
	}
	if cfg.AppCatalog == "none" {
		cfg.AppCatalog = ""
	}
	if !set["link-socket"] && file.NoSignInLinks {
		cfg.LinkSocket = ""
	}
	if cfg.BehindProxy {
		if !set["listen"] && file.Listen == "" {
			cfg.Listen = "127.0.0.1:8443"
		}
		if cfg.TrustedProxies, err = server.ParseTrustedProxies(*trusted); err != nil {
			fail(err)
		}
	}
	cfg.ConfigPath = *cfgPath
	cfg.Pending = config.Pending(*cfgPath)
	for name := range set {
		cfg.Locked = append(cfg.Locked, name)
	}

	if err := server.Run(cfg); err != nil {
		fail(err)
	}
}
