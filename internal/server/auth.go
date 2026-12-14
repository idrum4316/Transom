package server

import (
	"crypto/subtle"
	"html"
	"net"
	"net/http"
	"net/url"
	"strings"
)

const cookieName = "transom_token"

func (s *server) validToken(t string) bool {
	return subtle.ConstantTimeCompare([]byte(t), []byte(s.opts.Token)) == 1
}

func (s *server) setCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    s.opts.Token,
		Path:     "/",
		MaxAge:   60 * 60 * 24 * 90,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

// authenticate requires the access token on every request. The token arrives
// once as ?token=… (the URL printed at startup) or through the login form and
// is then kept in a cookie.
func (s *server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.opts.Token == "" {
			// Without a token the only thing between a web page and this
			// API is the browser's same-origin policy, which DNS rebinding
			// defeats. Refusing unknown Host names closes that hole.
			if !s.hostAllowed(r.Host) {
				http.Error(w, "transom: host "+r.Host+" is not allowed; start transom with -allow-host", http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
			return
		}

		isAPI := strings.HasPrefix(r.URL.Path, "/api/")
		if t := r.URL.Query().Get("token"); t != "" && r.Method == http.MethodGet && !isAPI && s.validToken(t) {
			s.setCookie(w)
			// Drop the token from the address bar and history.
			q := r.URL.Query()
			q.Del("token")
			clean := url.URL{Path: r.URL.Path, RawQuery: q.Encode()}
			http.Redirect(w, r, clean.String(), http.StatusSeeOther)
			return
		}
		if c, err := r.Cookie(cookieName); err == nil && s.validToken(c.Value) {
			next.ServeHTTP(w, r)
			return
		}
		if t, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && s.validToken(t) {
			next.ServeHTTP(w, r)
			return
		}

		switch {
		case isAPI:
			s.fail(w, r, http.StatusUnauthorized, "authentication required")
		case r.Method == http.MethodPost && r.URL.Path == "/login":
			if s.validToken(strings.TrimSpace(r.FormValue("token"))) {
				s.setCookie(w)
				http.Redirect(w, r, "/", http.StatusSeeOther)
				return
			}
			loginPage(w, "That token was not accepted.")
		default:
			loginPage(w, "")
		}
	})
}

func (s *server) hostAllowed(hostport string) bool {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.ToLower(strings.Trim(host, "[]"))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || net.ParseIP(host) != nil {
		return true
	}
	for _, allowed := range s.opts.AllowedHosts {
		if strings.EqualFold(allowed, host) {
			return true
		}
	}
	return false
}

func loginPage(w http.ResponseWriter, problem string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusUnauthorized)
	note := ""
	if problem != "" {
		note = `<p class="err">` + html.EscapeString(problem) + `</p>`
	}
	w.Write([]byte(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>transom — sign in</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0E0E0F;color:#ECECEE;font:14px/1.5 system-ui,sans-serif}
form{width:min(420px,calc(100vw - 32px));padding:24px;border:1px solid #2A2A2D;border-radius:14px;background:#18181A;box-sizing:border-box}
h1{margin:0 0 6px;font-size:18px}
p{margin:0 0 16px;color:#9B9BA1}
code{font-family:ui-monospace,monospace;color:#ECECEE}
label{display:block;margin-bottom:6px;font-size:12px;font-weight:600;color:#9B9BA1}
input{width:100%;height:38px;padding:0 12px;box-sizing:border-box;border:1px solid #2A2A2D;border-radius:8px;background:#0E0E0F;color:#ECECEE;font:13px ui-monospace,monospace}
button{margin-top:14px;width:100%;height:38px;border:0;border-radius:8px;background:#ECECEE;color:#0E0E0F;font:600 13px system-ui,sans-serif;cursor:pointer}
.err{color:#F87171}
</style>
</head>
<body>
<form method="post" action="/login">
<h1>transom</h1>
<p>Open the URL printed when transom started, or paste its access token. Run <code>transom -print-token</code> on the server to see it again.</p>
` + note + `
<label for="token">Access token</label>
<input id="token" name="token" type="password" autocomplete="current-password" autofocus required>
<button type="submit">Sign in</button>
</form>
</body>
</html>
`))
}
