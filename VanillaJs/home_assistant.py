"""Talking to Home Assistant: its sign-in (an OAuth2 code flow that needs no app registration) and its websocket API.

How "Sign in with Home Assistant" gets a token without anyone copying one:
  1. The browser is sent to HA's /auth/authorize. The app's own address is its client_id, and the redirect_uri is on
     the same host, so HA accepts it without any setup on the HA side.
  2. HA sends the browser back with a code, which is traded at /auth/token for a short-lived access token (30 min)
     and a refresh token.
  3. That access token asks HA's websocket for a long-lived access token named "Highlight Calendar". It's listed in
     HA under Profile › Security, where it can be revoked.
  4. The refresh token from step 2 is revoked, so the only login left is the long-lived one.
"""
import json
from urllib.parse import urlencode, urlsplit

import requests
import websocket

TOKEN_NAME = "Highlight Calendar"  # how the token is listed in HA (Profile › Security › Long-lived access tokens)
TOKEN_LIFESPAN_DAYS = 3650  # what HA's own "Create token" button uses
TIMEOUT = 10  # seconds, for each call to HA


class HomeAssistantError(Exception):
    """Something went wrong talking to Home Assistant. The message is fit to show on screen."""


class ConnectionLost(HomeAssistantError):
    """The websocket closed partway through a command."""


def normalize_url(raw):
    """The address typed in Settings as scheme://host[:port], or None when it isn't an http(s) address. A missing
    scheme means http (HA serves plain http on the home network unless set up otherwise)."""
    raw = (raw or "").strip()
    if not raw:
        return None
    if "://" not in raw:
        raw = "http://" + raw
    try:
        parts = urlsplit(raw)
        parts.port  # raises ValueError on a bad port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        return None
    return f"{parts.scheme}://{parts.netloc}".lower()


def authorize_url(base_url, client_id, redirect_uri, state):
    query = urlencode({"response_type": "code", "client_id": client_id, "redirect_uri": redirect_uri, "state": state})
    return f"{base_url}/auth/authorize?{query}"


def exchange_code(base_url, client_id, code):
    """The code from HA's redirect, traded for {"access_token", "refresh_token", ...}."""
    try:
        r = requests.post(
            f"{base_url}/auth/token",
            data={"grant_type": "authorization_code", "code": code, "client_id": client_id},
            timeout=TIMEOUT,
        )
    except requests.RequestException as exc:
        raise HomeAssistantError(f"Couldn't reach Home Assistant at {base_url}.") from exc
    if r.status_code != 200:
        raise HomeAssistantError("Home Assistant didn't accept the sign-in. Please try again.")
    try:
        tokens = r.json()
    except ValueError:
        tokens = None
    if not isinstance(tokens, dict) or not tokens.get("access_token"):
        raise HomeAssistantError("Home Assistant didn't send a login back. Please try again.")
    return tokens


def revoke_refresh_token(base_url, refresh_token):
    """Signs the short-lived login out. Best effort: a failure leaves a login that HA expires by itself."""
    try:
        requests.post(f"{base_url}/auth/revoke", data={"token": refresh_token}, timeout=TIMEOUT)
    except requests.RequestException:
        pass


def get_image(base_url, token, entity_id):
    """An image entity's picture, as bytes."""
    try:
        r = requests.get(
            f"{base_url}/api/image_proxy/{entity_id}", headers={"Authorization": f"Bearer {token}"}, timeout=30
        )
    except requests.RequestException as exc:
        raise HomeAssistantError(f"Couldn't reach Home Assistant at {base_url}.") from exc
    if r.status_code != 200:
        raise HomeAssistantError(f"Home Assistant didn't send the picture ({r.status_code}).")
    return r.content


def _ws_url(base_url):
    return ("wss://" if base_url.startswith("https://") else "ws://") + base_url.split("://", 1)[1] + "/api/websocket"


class Connection:
    """A websocket connection to HA, signed in with the given token. Use it in a `with` block."""

    def __init__(self, base_url, token):
        self._next_id = 1
        try:
            self._ws = websocket.create_connection(_ws_url(base_url), timeout=TIMEOUT)
            self._ws.recv()  # {"type": "auth_required"}
            self._ws.send(json.dumps({"type": "auth", "access_token": token}))
            reply = json.loads(self._ws.recv())
        except (OSError, websocket.WebSocketException, ValueError) as exc:
            raise HomeAssistantError(f"Couldn't reach Home Assistant at {base_url}.") from exc
        if reply.get("type") != "auth_ok":
            self.close()
            raise HomeAssistantError("Home Assistant refused the login. Please sign in again.")

    def call(self, message_type, **fields):
        """Sends a command and returns its result, raising HomeAssistantError when it fails."""
        message_id = self._next_id
        self._next_id += 1
        try:
            self._ws.send(json.dumps({"id": message_id, "type": message_type, **fields}))
            while True:
                reply = json.loads(self._ws.recv())
                if reply.get("id") == message_id and reply.get("type") == "result":
                    break
        except (OSError, websocket.WebSocketException, ValueError) as exc:
            raise ConnectionLost("The connection to Home Assistant was lost.") from exc
        if not reply.get("success"):
            message = (reply.get("error") or {}).get("message") or "unknown error"
            raise HomeAssistantError(f"Home Assistant said no ({message}).")
        return reply.get("result")

    def call_service(self, domain, service, entity_id, data=None, response=False):
        """Runs a Home Assistant action on one entity. With response, returns what the action answered."""
        result = self.call(
            "call_service",
            domain=domain,
            service=service,
            service_data=data or {},
            target={"entity_id": entity_id},
            **({"return_response": True} if response else {}),
        )
        return (result or {}).get("response") if response else None

    def close(self):
        try:
            self._ws.close()
        except Exception:
            pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def create_long_lived_token(base_url, access_token):
    """Makes the calendar's own long-lived token, and returns it with who it belongs to and the home's name."""
    with Connection(base_url, access_token) as ha:
        token = ha.call("auth/long_lived_access_token", client_name=TOKEN_NAME, lifespan=TOKEN_LIFESPAN_DAYS)
        user = ha.call("auth/current_user") or {}
        config = ha.call("get_config") or {}
    if not isinstance(token, str) or not token:
        raise HomeAssistantError("Home Assistant didn't make a token. Please try again.")
    return {"token": token, "user": user.get("name") or "", "home": config.get("location_name") or ""}


def delete_own_token(base_url, token):
    """Deletes the calendar's long-lived token in HA (the one this connection signed in with). Best effort: returns
    False when HA couldn't be reached or refused, and the token is then left for deleting in HA by hand."""
    try:
        with Connection(base_url, token) as ha:
            tokens = ha.call("auth/refresh_tokens") or []
            current = next((t for t in tokens if t.get("is_current")), None)
            if not current:
                return False
            try:
                ha.call("auth/delete_refresh_token", refresh_token_id=current["id"])
            except ConnectionLost:
                pass  # HA closes the connections a deleted token had open, sometimes before sending the result
            return True
    except HomeAssistantError:
        return False
