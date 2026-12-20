// Package loginlink is the client side of `desktop-ultra login`: for users
// who log in to the server with an SSH key and have no password.
//
// Run over SSH, the command asks the daemon, through a local Unix socket,
// for a one-time sign-in link. The daemon identifies the caller with the
// kernel's peer credentials (SO_PEERCRED), so no password is involved: being
// able to run a command as the user on the server is the proof of identity.
package loginlink

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"os"
	"strings"
	"time"
)

// DefaultSocket is where the daemon listens for link requests. It sits
// outside the daemon's private run directory so that every user can reach it.
const DefaultSocket = "/run/desktop-ultra-login.sock"

type Response struct {
	User      string `json:"user,omitempty"`
	Token     string `json:"token,omitempty"`
	URL       string `json:"url,omitempty"`
	ExpiresIn int    `json:"expiresIn,omitempty"`
	Message   string `json:"message,omitempty"`
	Error     string `json:"error,omitempty"`
}

// ask sends one request line to the daemon and exits on any failure.
func ask(cmd, sock, request string) Response {
	conn, err := net.DialTimeout("unix", sock, 3*time.Second)
	if err != nil {
		fmt.Fprintf(os.Stderr, "desktop-ultra %s: cannot reach the Desktop Ultra service (%s).\nIs it running on this machine? Try: systemctl status desktop-ultra\n", cmd, sock)
		os.Exit(1)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(10 * time.Second))
	fmt.Fprintln(conn, request)

	var resp Response
	if err := json.NewDecoder(bufio.NewReader(conn)).Decode(&resp); err != nil {
		fmt.Fprintf(os.Stderr, "desktop-ultra %s: no answer from the service: %v\n", cmd, err)
		os.Exit(1)
	}
	if resp.Error != "" {
		fmt.Fprintf(os.Stderr, "desktop-ultra %s: %s\n", cmd, resp.Error)
		os.Exit(1)
	}
	return resp
}

// Unlock implements `desktop-ultra unlock [user]`.
func Unlock(args []string) {
	fs := flag.NewFlagSet("unlock", flag.ExitOnError)
	sock := fs.String("socket", DefaultSocket, "daemon socket")
	fs.Usage = func() {
		fmt.Fprintln(os.Stderr, "Usage: desktop-ultra unlock [user]")
		fmt.Fprintln(os.Stderr, "\nLifts the sign-in block set after too many failed attempts.")
		fmt.Fprintln(os.Stderr, "Without a user it unlocks your own account; as root, every account and address.")
		fmt.Fprintln(os.Stderr, "Root can also unlock any account: sudo desktop-ultra unlock alice")
		fs.PrintDefaults()
	}
	fs.Parse(args)
	if fs.NArg() > 1 || (fs.NArg() == 1 && strings.ContainsAny(fs.Arg(0), " \t\n")) {
		fs.Usage()
		os.Exit(2)
	}
	resp := ask("unlock", *sock, strings.TrimSpace("unlock "+fs.Arg(0)))
	fmt.Println(resp.Message)
}

// Main implements `desktop-ultra login [-url https://host:8443] [-socket path]`.
func Main(args []string) {
	fs := flag.NewFlagSet("login", flag.ExitOnError)
	base := fs.String("url", os.Getenv("DESKTOP_ULTRA_URL"), "address you open Desktop Ultra at (default: guessed by the server)")
	sock := fs.String("socket", DefaultSocket, "daemon socket")
	fs.Usage = func() {
		fmt.Fprintln(os.Stderr, "Usage: desktop-ultra login [-url https://your-server:8443]")
		fmt.Fprintln(os.Stderr, "\nPrints a one-time link that signs you in to Desktop Ultra without a password.")
		fmt.Fprintln(os.Stderr, "Run it on the server (for example over SSH), as the user you want to sign in as.")
		fs.PrintDefaults()
	}
	fs.Parse(args)

	resp := ask("login", *sock, "link")
	link := resp.URL
	if *base != "" {
		link = strings.TrimRight(*base, "/") + "/#login=" + resp.Token
	}
	fmt.Printf("\nSign-in link for %s (valid %d seconds, works once):\n\n  %s\n\n", resp.User, resp.ExpiresIn, link)
	if *base == "" {
		fmt.Println("Using another address for the server? Keep the part from \"/#login=\" and put")
		fmt.Println("your address in front, or run: desktop-ultra login -url https://your-address")
		fmt.Println()
	}
}
