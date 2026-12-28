"""The shared login (portf_server/shared_login.py) with a stand-in server."""

import base64
import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from portf_server import shared_login
from portf_server.routers import auth
from portf_server.settings import ServerSettings

ISSUER, PUBLIC = "https://auth.example", "https://pfm.example"
SSO = "/api/v1/auth/sso"


def _jwt(payload: dict) -> str:
    def part(data: dict) -> str:
        raw = json.dumps(data).encode()
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    return f"{part({'alg': 'RS256'})}.{part(payload)}.sig"


class _Server:
    """Stands in for the login server; ``change`` alters its ID token."""

    def __init__(self) -> None:
        self.nonce, self.change, self.down = "", {}, False

    def __call__(self, url: str, form=None, headers=None) -> dict:
        if self.down:
            raise shared_login.SharedLoginError("down")
        if form is None:
            return {
                "issuer": ISSUER,
                "authorization_endpoint": ISSUER + "/authorize",
                "token_endpoint": ISSUER + "/token",
            }
        token = {
            "iss": ISSUER,
            "aud": "client-id",
            "sub": "user-1",
            "exp": time.time() + 600,
            "nonce": self.nonce,
            **self.change,
        }
        return {"id_token": _jwt({k: v for k, v in token.items() if v is not None})}


@pytest.fixture
def server(monkeypatch):
    fake = _Server()
    monkeypatch.setattr(shared_login, "request_json", fake)
    monkeypatch.setenv("SERVER_API_KEY", "the-key")
    login = shared_login.SharedLogin(
        ISSUER, "client-id", "s", f"{PUBLIC}{SSO}/callback"
    )
    monkeypatch.setattr(auth, "get_shared_login", lambda: login)
    return fake


@pytest.fixture
def web(server):
    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1/auth")
    return TestClient(app, base_url=PUBLIC, follow_redirects=False)


def _begin(web, server) -> dict:
    r = web.get(f"{SSO}/login")
    assert r.status_code == 303
    asked = parse_qs(urlsplit(r.headers["location"]).query)
    server.nonce = asked["nonce"][0]
    return {k: v[0] for k, v in asked.items()}


def _sign_in(web, server):
    state = _begin(web, server)["state"]
    return web.get(f"{SSO}/callback", params={"code": "c", "state": state})


def test_a_sign_in_gives_the_key_once(web, server):
    asked = _begin(web, server)
    assert asked["redirect_uri"] == f"{PUBLIC}{SSO}/callback"
    assert asked["code_challenge_method"] == "S256"
    r = _sign_in(web, server)
    assert r.headers["location"] == "/?sso=done" and "the-key" not in str(r.headers)
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "secure" in cookie and "samesite=lax" in cookie
    ticket = web.cookies["pfm_ticket"]
    r = web.post(f"{SSO}/key")
    assert r.json() == {"api_key": "the-key"}
    assert r.headers["cache-control"] == "no-store"
    again = web.post(f"{SSO}/key", headers={"cookie": f"pfm_ticket={ticket}"})
    assert again.status_code == 401


@pytest.mark.parametrize(
    "change",
    [
        {"nonce": "x"},
        {"nonce": None},
        {"iss": "https://evil.example"},
        {"aud": "x"},
        {"aud": None},
        {"azp": "x"},
        {"exp": 1},
        {"exp": None},
        {"sub": None},
    ],
)
def test_a_bad_id_token_gives_nothing(web, server, change):
    server.change = change
    assert _sign_in(web, server).headers["location"] == "/?sso=failed"
    assert web.post(f"{SSO}/key").status_code == 401


def test_a_callback_not_started_here_or_refused(web, server):
    state = _begin(web, server)["state"]
    for params in ({"code": "c", "state": "other"}, {"error": "x", "state": state}):
        r = web.get(f"{SSO}/callback", params=params)
        assert r.headers["location"] == "/?sso=failed"
        web.get(f"{SSO}/login")
    assert web.post(f"{SSO}/key").status_code == 401


def test_a_ticket_expires(web, server, monkeypatch):
    _sign_in(web, server)
    later = time.time() + shared_login.TICKET_SECONDS + 1
    monkeypatch.setattr(shared_login.time, "time", lambda: later)
    assert web.post(f"{SSO}/key").status_code == 401


def test_another_address_moves_to_the_public_one(web):
    r = web.get(f"{SSO}/login", headers={"host": "192.0.2.10:8080"})
    assert r.headers["location"] == f"{PUBLIC}{SSO}/login"
    assert "set-cookie" not in r.headers


def test_login_server_down(web, server):
    server.down = True
    assert web.get(f"{SSO}/login").headers["location"] == "/?sso=failed"


def test_off_by_default(web, monkeypatch):
    monkeypatch.setattr(auth, "get_shared_login", lambda: None)
    assert web.get(SSO).json() == {"enabled": False}
    for method, path in (("GET", "login"), ("GET", "callback"), ("POST", "key")):
        assert web.request(method, f"{SSO}/{path}").status_code == 404


def test_configuration():
    def settings(**values) -> ServerSettings:
        base = dict(oidc_issuer="", oidc_client_id="", oidc_client_secret="")
        return ServerSettings(
            _env_file=None, **{**base, "public_url": PUBLIC, **values}
        )

    assert shared_login.from_settings(settings(), "/cb") is None
    with pytest.raises(ValueError, match="PORTF_OIDC_CLIENT_ID"):
        shared_login.from_settings(settings(oidc_issuer=ISSUER), "/cb")
    full = dict(oidc_client_id="a", oidc_client_secret="b")
    found = shared_login.from_settings(settings(oidc_issuer=ISSUER, **full), "/cb")
    assert found is not None and found.redirect_uri == PUBLIC + "/cb"
    with pytest.raises(ValueError, match="https"):
        shared_login.from_settings(settings(oidc_issuer="http://a.example", **full), "")
