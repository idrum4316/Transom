// Command transom serves a graphical git client for the repositories on this
// machine. The web frontend is embedded, so the binary is all there is to
// deploy.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"transom/internal/server"
	"transom/web"
)

// version is set at build time with -ldflags.
var version = "dev"

func usage() {
	fmt.Fprintf(flag.CommandLine.Output(), `transom %s — a graphical git client served over HTTP

Usage:
  transom [flags] [repository ...]

With no repository given, transom opens the one containing the current
directory. Repositories opened before are remembered.

Flags:
`, version)
	flag.PrintDefaults()
}

func main() {
	log.SetFlags(0)
	log.SetPrefix("transom: ")

	addr := flag.String("addr", "127.0.0.1:7420", "address to listen on")
	noAuth := flag.Bool("no-auth", false, "do not require the access token (only safe on a trusted, single-user machine)")
	token := flag.String("token", "", "access token to require instead of the saved one")
	allowHost := flag.String("allow-host", "", "comma-separated host names to accept with -no-auth, besides localhost and IP addresses")
	stateDir := flag.String("state-dir", "", "directory for the saved token and repository list (default: the user config directory)")
	printToken := flag.Bool("print-token", false, "print the access token and exit")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Usage = usage
	flag.Parse()

	if *showVersion {
		fmt.Println("transom", version)
		return
	}
	if _, err := exec.LookPath("git"); err != nil {
		log.Fatal("git was not found on PATH")
	}

	dir := *stateDir
	if dir == "" {
		cfg, err := os.UserConfigDir()
		if err != nil {
			log.Fatalf("locating the config directory: %v (use -state-dir)", err)
		}
		dir = filepath.Join(cfg, "transom")
	}
	state, err := server.LoadState(filepath.Join(dir, "state.json"))
	if err != nil {
		log.Fatalf("reading saved state: %v", err)
	}
	registry := server.NewRegistry(state)

	accessToken := ""
	if !*noAuth {
		accessToken = *token
		if accessToken == "" {
			if accessToken, err = state.Token(); err != nil {
				log.Fatalf("saving the access token: %v", err)
			}
		}
	}
	if *printToken {
		fmt.Println(accessToken)
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	fmt.Printf("transom %s\n", version)

	// Repositories named on the command line must open; the current
	// directory is only a convenience and may not be a repository at all.
	defaultRepo := ""
	paths, explicit := flag.Args(), true
	if len(paths) == 0 {
		paths, explicit = []string{"."}, false
	}
	for _, p := range paths {
		info, err := registry.Add(ctx, p)
		if err != nil {
			if explicit {
				log.Fatal(err)
			}
			continue
		}
		if defaultRepo == "" {
			defaultRepo = info.ID
		}
		fmt.Printf("  repository  %s\n", info.Path)
	}

	var allowed []string
	for _, h := range strings.Split(*allowHost, ",") {
		if h = strings.TrimSpace(h); h != "" {
			allowed = append(allowed, h)
		}
	}

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Handler: server.New(server.Options{
			Registry:     registry,
			Token:        accessToken,
			AllowedHosts: allowed,
			Assets:       web.Assets(),
			DefaultRepo:  defaultRepo,
			Version:      version,
		}),
		ReadHeaderTimeout: 10 * time.Second,
		// Requests end when transom is stopped, so open event streams do
		// not hold up the shutdown. Writes carry on regardless; see withRepo.
		BaseContext: func(net.Listener) context.Context { return ctx },
	}

	url := "http://" + displayAddr(ln.Addr()) + "/"
	if accessToken != "" {
		url += "?token=" + accessToken
	}
	fmt.Printf("  listening   %s\n", url)
	if tcp, ok := ln.Addr().(*net.TCPAddr); ok && tcp.IP.IsLoopback() {
		fmt.Printf("  from afar   ssh -L %d:127.0.0.1:%d <this-host>, then open the URL above\n", tcp.Port, tcp.Port)
	} else if accessToken == "" {
		fmt.Println("  warning     no access token is required: anyone who can reach this port can run git here")
	}

	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(shutdown)
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// displayAddr turns a wildcard listen address into something a browser can
// open.
func displayAddr(a net.Addr) string {
	tcp, ok := a.(*net.TCPAddr)
	if !ok {
		return a.String()
	}
	host := tcp.IP.String()
	if tcp.IP.IsUnspecified() {
		if name, err := os.Hostname(); err == nil {
			host = name
		}
	}
	return net.JoinHostPort(host, fmt.Sprint(tcp.Port))
}
