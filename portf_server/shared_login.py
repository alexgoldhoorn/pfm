"""Sign in with a shared OpenID Connect server, next to username and password.

Off unless ``PORTF_OIDC_ISSUER``, ``PORTF_OIDC_CLIENT_ID``,
``PORTF_OIDC_CLIENT_SECRET`` and ``PORTF_PUBLIC_URL`` are all set. Who may sign
in is decided at that server: every login it lets through gets the shared API
key, exactly like a valid password does at ``/login-key``.

Flow: authorization code with PKCE and a client secret. The ID token comes
straight from the token endpoint over verified TLS, so its signature is not
checked again (OpenID Connect Core 3.1.3.7, item 6); issuer, audience, expiry
and nonce are. The API key never travels in a URL: the callback sets an HttpOnly
one-time ticket, which the page swaps for the key with a POST.
"""

import base64
import hashlib
import hmac
import json
import secrets
import time
import urllib.error
import urllib.request
from typing import Any, Dict, Optional, Tuple
from urllib.parse import quote, urlencode, urlsplit

FLOW_SECONDS = 600
TICKET_SECONDS = 60
TIMEOUT = 8
MAX_BYTES = 200_000
SKEW = 60


class SharedLoginError(Exception):
    """The sign-in did not work; the text is fit to show."""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def request_json(
    url: str,
    form: Optional[Dict[str, str]] = None,
    headers: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """GET (or POST a form) and return the JSON object that comes back."""
    data = urlencode(form).encode() if form is not None else None
    request = urllib.request.Request(
        url,
        data=data,
        headers={
            "accept": "application/json",
            "user-agent": "shared-login",
            **(headers or {}),
        },
    )
    try:
        with _opener.open(request, timeout=TIMEOUT) as response:
            found = json.loads(response.read(MAX_BYTES))
    except urllib.error.HTTPError as exc:
        raise SharedLoginError(
            f"The login server refused the sign-in (HTTP {exc.code})."
        ) from None
    except (OSError, ValueError):
        raise SharedLoginError("The login server does not answer.") from None
    if not isinstance(found, dict):
        raise SharedLoginError("The login server gave an unexpected answer.")
    return found


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _unb64_json(text: str) -> Optional[Dict[str, Any]]:
    try:
        found = json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)))
    except (TypeError, ValueError):
        return None
    return found if isinstance(found, dict) else None


def same(a: str, b: str) -> bool:
    """Compare two strings in constant time."""
    return hmac.compare_digest(a.encode(), b.encode())


class SharedLogin:
    """The client at the login server, plus the one-time tickets it leads to."""

    def __init__(
        self, issuer: str, client_id: str, client_secret: str, redirect_uri: str
    ) -> None:
        for url in (issuer, redirect_uri):
            if not url.startswith("https://"):
                raise ValueError("the shared login needs https addresses")
        self.issuer = issuer.rstrip("/")
        self.client_id = client_id
        self.client_secret = client_secret
        self.redirect_uri = redirect_uri
        self.host = urlsplit(redirect_uri).netloc.lower()
        self._endpoints: Optional[Dict[str, str]] = None
        # sha256(ticket) -> expiry. In memory: a restart only means signing in again.
        self._tickets: Dict[str, float] = {}

    def endpoints(self) -> Dict[str, str]:
        """The authorization and token endpoint, from the discovery document."""
        if self._endpoints is None:
            found = request_json(self.issuer + "/.well-known/openid-configuration")
            chosen = {
                name: str(found.get(name, ""))
                for name in ("authorization_endpoint", "token_endpoint")
            }
            if found.get("issuer") != self.issuer or not all(
                url.startswith(self.issuer + "/") for url in chosen.values()
            ):
                raise SharedLoginError("The login server gave an unexpected answer.")
            self._endpoints = chosen
        return self._endpoints

    def start(self) -> Tuple[str, str]:
        """The address to send the browser to, and the cookie value to keep."""
        kept = {
            "state": secrets.token_urlsafe(24),
            "nonce": secrets.token_urlsafe(24),
            "verifier": secrets.token_urlsafe(48),
        }
        query = {
            "response_type": "code",
            "client_id": self.client_id,
            "redirect_uri": self.redirect_uri,
            "scope": "openid",
            "state": kept["state"],
            "nonce": kept["nonce"],
            "code_challenge": _b64(hashlib.sha256(kept["verifier"].encode()).digest()),
            "code_challenge_method": "S256",
        }
        url = self.endpoints()["authorization_endpoint"] + "?" + urlencode(query)
        return url, _b64(json.dumps(kept).encode())

    def finish(self, code: str, state: str, cookie: str) -> str:
        """Check the callback; returns the user id at the login server."""
        kept = _unb64_json(cookie) or {}
        if not all(
            isinstance(kept.get(name), str) and kept[name]
            for name in ("state", "nonce", "verifier")
        ) or not same(state, kept["state"]):
            raise SharedLoginError("That sign-in was too old or not started here.")
        if not code:
            raise SharedLoginError("The login server did not let you in.")
        basic = base64.b64encode(
            f"{quote(self.client_id, safe='')}:"
            f"{quote(self.client_secret, safe='')}".encode()
        ).decode()
        answer = request_json(
            self.endpoints()["token_endpoint"],
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.redirect_uri,
                "code_verifier": kept["verifier"],
            },
            {"authorization": "Basic " + basic},
        )
        parts = str(answer.get("id_token", "")).split(".")
        token = (_unb64_json(parts[1]) if len(parts) == 3 else None) or {}
        audience = token.get("aud")
        expires, subject = token.get("exp"), token.get("sub")
        if not (
            token.get("iss") == self.issuer
            and self.client_id
            in (audience if isinstance(audience, list) else [audience])
            and token.get("azp", self.client_id) == self.client_id
            and isinstance(expires, (int, float))
            and expires > time.time() - SKEW
            and same(str(token.get("nonce", "")), kept["nonce"])
            and isinstance(subject, str)
            and subject
        ):
            raise SharedLoginError("The answer of the login server did not check out.")
        return subject

    def new_ticket(self) -> str:
        """A one-time ticket for the API key, good for a minute."""
        now = time.time()
        self._tickets = {k: t for k, t in self._tickets.items() if t > now}
        ticket = secrets.token_urlsafe(32)
        key = hashlib.sha256(ticket.encode()).hexdigest()
        self._tickets[key] = now + TICKET_SECONDS
        return ticket

    def use_ticket(self, ticket: str) -> bool:
        """True once, for a ticket that has not expired."""
        key = hashlib.sha256(ticket.encode()).hexdigest()
        return self._tickets.pop(key, 0.0) > time.time()


def from_settings(settings: Any, callback_path: str) -> Optional[SharedLogin]:
    """The login set in the settings, or None. Half a configuration is an error."""
    values = {
        "PORTF_OIDC_ISSUER": settings.oidc_issuer,
        "PORTF_OIDC_CLIENT_ID": settings.oidc_client_id,
        "PORTF_OIDC_CLIENT_SECRET": settings.oidc_client_secret,
        "PORTF_PUBLIC_URL": settings.public_url,
    }
    if not any(value for name, value in values.items() if "OIDC" in name):
        return None
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise ValueError(
            "the shared login is half configured, not set: " + ", ".join(missing)
        )
    return SharedLogin(
        settings.oidc_issuer,
        settings.oidc_client_id,
        settings.oidc_client_secret,
        settings.public_url.rstrip("/") + callback_path,
    )
