"""Per-server reverse proxy for the vendor HTML5 console (iDRAC 9 / iLO 5).

Each console session gets its own listener (own origin, so the BMC's absolute
paths keep working). The proxy logs in to the BMC itself and injects the
session, so the user never sees the BMC login page.
"""
import asyncio
import json
import time

import httpx
import uvicorn
import websockets
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import Response, StreamingResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

from pathlib import Path

STATIC_DIR = Path(__file__).parent / "static"
VIEWERS = {"Dell": STATIC_DIR / "dell-viewer.html", "HPE": STATIC_DIR / "ilo-viewer.html"}
IDLE_SECONDS = 900
HOP = {"connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade",
       "proxy-authorization", "proxy-authenticate", "content-length", "host"}
DROP_RESP = {"x-frame-options", "content-security-policy", "strict-transport-security", "set-cookie"}


class LoginError(Exception):
    pass


class BmcSession:
    """Logs in to a BMC and keeps its cookies / extra headers."""

    def __init__(self, brand, address, port, user, password):
        self.brand, self.user, self.password = brand, user, password
        self.host = f"{address}:{port}"
        self.base = f"https://{self.host}"
        self.cookies: dict[str, str] = {}
        self.extra: dict[str, str] = {}
        self.http = httpx.AsyncClient(verify=False, timeout=20, follow_redirects=False)

    @property
    def entry(self):
        return "/__viewer"

    async def login(self):
        self.cookies, self.extra = {}, {}
        try:
            if self.brand == "Dell":
                r = await self.http.post(self.base + "/sysmgmt/2015/bmc/session",
                                         headers={"user": f'"{self.user}"', "password": f'"{self.password}"'})
                try:
                    ok = r.status_code < 300 and json.loads(r.text).get("authResult") == 0
                except ValueError:
                    ok = False
                if not ok:
                    raise LoginError(f"iDRAC login failed (HTTP {r.status_code})")
                for k, v in r.cookies.items():
                    self.cookies[k] = v
                if "xsrf-token" in r.headers:
                    self.extra["XSRF-TOKEN"] = r.headers["xsrf-token"]
            else:
                # The iLO 5 Redfish session token doubles as the console's sessionKey cookie.
                # (/json/login_session rejects some accounts with JS_ERR_NO_PRIV.)
                r = await self.http.post(self.base + "/redfish/v1/SessionService/Sessions/",
                                         json={"UserName": self.user, "Password": self.password})
                if r.status_code >= 300 or "x-auth-token" not in r.headers:
                    raise LoginError(f"iLO login failed (HTTP {r.status_code})")
                self.cookies["sessionKey"] = r.headers["x-auth-token"]
                loc = r.headers.get("location", "")
                self.logout_url = loc if loc.startswith("http") else self.base + loc
        except httpx.HTTPError as e:
            raise LoginError(f"BMC unreachable: {type(e).__name__}")

    async def kill_console_sessions(self):
        """Dell: end every virtual-console session on the iDRAC (they show up as SessionType OEM).

        The iDRAC keeps console sessions of closed browsers around and then makes a new viewer wait for the
        dead one to approve sharing, so we clear them ourselves. Web UI sessions are left alone."""
        if self.brand != "Dell":
            return 0
        auth = (self.user, self.password)
        n = 0
        try:
            r = await self.http.get(self.base + "/redfish/v1/SessionService/Sessions", auth=auth)
            for m in r.json().get("Members", []):
                uri = m["@odata.id"]
                j = (await self.http.get(self.base + uri, auth=auth)).json()
                if j.get("SessionType") == "OEM":
                    if (await self.http.delete(self.base + uri, auth=auth)).status_code < 300:
                        n += 1
        except (httpx.HTTPError, ValueError, KeyError):
            pass
        return n

    async def logout(self):
        try:
            if self.brand == "Dell":
                await self.http.delete(self.base + "/sysmgmt/2015/bmc/session",
                                       headers={"Cookie": self._cookie(), **self.extra})
            else:
                if getattr(self, "logout_url", None):
                    await self.http.delete(self.logout_url, headers={"X-Auth-Token": self.cookies.get("sessionKey", "")})
        except Exception:
            pass
        await self.http.aclose()

    def _cookie(self):
        return "; ".join(f"{k}={v}" for k, v in self.cookies.items())

    def upstream_headers(self, req_headers):
        h = {k: v for k, v in req_headers.items() if k.lower() not in HOP | {"cookie", "origin", "referer",
                                                                            "sec-websocket-key",
                                                                            "sec-websocket-version",
                                                                            "sec-websocket-extensions"}}
        h["host"] = self.host
        h["cookie"] = self._cookie()
        h.update(self.extra)
        return h


class ConsoleProxy:
    def __init__(self, sess: BmcSession, host: str, port: int):
        self.sess, self.bind_host, self.port = sess, host, port
        self.last = time.time()
        self.active_ws = 0
        self.server: uvicorn.Server | None = None
        self.task: asyncio.Task | None = None
        self.app = Starlette(routes=[
            WebSocketRoute("/{path:path}", self.ws),
            Route("/{path:path}", self.http, methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
        ])

    def touch(self):
        self.last = time.time()

    async def http(self, request: Request):
        self.touch()
        s = self.sess
        if request.url.path == "/__takeover" and request.method == "POST":
            return Response(json.dumps({"closed": await s.kill_console_sessions()}), media_type="application/json")
        if request.url.path == "/favicon.ico":
            return Response(status_code=204)  # never show the BMC vendor's icon
        if request.url.path == "/__viewer":
            return Response(VIEWERS.get(s.brand, VIEWERS["HPE"]).read_text(), media_type="text/html",
                            headers={"Cache-Control": "no-store"})
        if request.url.path.startswith("/__static/novnc/") and ".." not in request.url.path:
            f = STATIC_DIR / request.url.path[len("/__static/"):]
            if f.is_file():
                mt = "text/javascript" if f.suffix == ".js" else "text/plain"
                return Response(f.read_bytes(), media_type=mt, headers={"Cache-Control": "max-age=3600"})
            return Response("not found", status_code=404)
        if request.url.path == "/__bmc_launch" and s.brand == "Dell":
            return await self.launch_dell(request)
        url = s.base + request.url.path + (("?" + request.url.query) if request.url.query else "")
        body = await request.body()
        for attempt in (0, 1):
            req = s.http.build_request(request.method, url, content=body, headers=s.upstream_headers(request.headers))
            try:
                r = await s.http.send(req, stream=True)
            except httpx.HTTPError as e:
                return Response(f"BMC unreachable: {type(e).__name__}", status_code=502)
            if r.status_code in (401, 403) and attempt == 0 and not request.url.path.startswith("/json/login"):
                await r.aclose()
                try:
                    await s.login()
                except LoginError as e:
                    return Response(str(e), status_code=502)
                continue
            break
        for k, v in r.cookies.items():
            s.cookies[k] = v
        if "xsrf-token" in r.headers:
            s.extra["XSRF-TOKEN"] = r.headers["xsrf-token"]
        headers = {}
        for k, v in r.headers.multi_items():
            kl = k.lower()
            if kl in HOP or kl in DROP_RESP:
                continue
            if kl == "location":
                v = v.replace(s.base, "")
            headers[k] = v
        # Hand the XSRF token to the SPA the same way the BMC login would
        if "xsrf-token" in r.headers:
            headers["XSRF-TOKEN"] = r.headers["xsrf-token"]

        resp_cookies = []
        if s.brand != "Dell" and "sessionKey" in s.cookies:
            # iLO's console script reads the session key from document.cookie
            resp_cookies.append(f"sessionKey={s.cookies['sessionKey']}; Path=/; Secure; SameSite=Lax")

        async def gen():
            try:
                async for chunk in r.aiter_raw():
                    yield chunk
            finally:
                await r.aclose()
        resp = StreamingResponse(gen(), status_code=r.status_code, headers=headers)
        for c in resp_cookies:
            resp.headers.append("set-cookie", c)
        return resp

    async def launch_dell(self, request: Request):
        """Ask the iDRAC for the virtual console URL and point it at this proxy."""
        s = self.sess
        from urllib.parse import urlsplit, parse_qsl, urlencode
        for attempt in (0, 1):
            r = await s.http.get(s.base + "/sysmgmt/2015/server/vconsole",
                                 headers={"Cookie": s._cookie(), **s.extra})
            if r.status_code == 200:
                break
            if attempt == 0:
                try:
                    await s.login()
                except LoginError as e:
                    return Response(str(e), status_code=502)
        else:
            return Response(f"iDRAC refused the console request (HTTP {r.status_code})", status_code=502)
        loc = urlsplit(r.json()["Location"])
        q = dict(parse_qsl(loc.query, keep_blank_values=True))
        host_hdr = request.headers.get("host", f"{self.bind_host}:{self.port}")
        q["ip"] = host_hdr.rsplit(":", 1)[0]
        q["kvmport"] = str(self.port)
        # urlencode would turn the spaces in the title into "+"; the console app expects %20
        query = urlencode(q, safe=",", quote_via=__import__("urllib.parse").parse.quote)
        return Response(status_code=302, headers={"Location": f"{loc.path}?{query}", "Cache-Control": "no-store"})

    async def ws(self, ws: WebSocket):
        self.touch()
        s = self.sess
        path = ws.url.path + (("?" + ws.url.query) if ws.url.query else "")
        sub = [p.strip() for p in ws.headers.get("sec-websocket-protocol", "").split(",") if p.strip()]
        extra = {"Cookie": s._cookie(), "Origin": s.base, **s.extra}
        import ssl
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        try:
            up = await websockets.connect(f"wss://{s.host}{path}", additional_headers=extra, subprotocols=sub or None,
                                          ssl=ctx, max_size=None, open_timeout=15, compression=None,
                                          ping_interval=None)
        except Exception as e:
            print(f"console ws upstream failed for {s.host}{ws.url.path}: {type(e).__name__}: {e}", flush=True)
            await ws.close(code=1011)
            return
        await ws.accept(subprotocol=up.subprotocol)
        self.active_ws += 1

        async def c2u():
            try:
                while True:
                    m = await ws.receive()
                    self.touch()
                    if m["type"] == "websocket.disconnect":
                        break
                    if m.get("bytes") is not None:
                        await up.send(m["bytes"])
                    elif m.get("text") is not None:
                        await up.send(m["text"])
            except (WebSocketDisconnect, websockets.ConnectionClosed):
                pass

        async def u2c():
            try:
                async for m in up:
                    self.touch()
                    if isinstance(m, bytes):
                        await ws.send_bytes(m)
                    else:
                        await ws.send_text(m)
            except (websockets.ConnectionClosed, RuntimeError):
                pass

        try:
            done, pend = await asyncio.wait([asyncio.create_task(c2u()), asyncio.create_task(u2c())],
                                            return_when=asyncio.FIRST_COMPLETED)
            for t in pend:
                t.cancel()
        finally:
            self.active_ws -= 1
            await up.close()
            try:
                await ws.close()
            except Exception:
                pass

    async def start(self):
        from .certs import ensure_cert, cert_names
        crt, key = ensure_cert(cert_names(self.bind_host))
        cfg = uvicorn.Config(self.app, host=self.bind_host, port=self.port, log_level="warning", ws="websockets",
                             ssl_certfile=crt, ssl_keyfile=key)
        self.server = uvicorn.Server(cfg)
        self.server.install_signal_handlers = lambda: None
        self.task = asyncio.create_task(self.server.serve())
        for _ in range(50):
            if self.server.started:
                return
            await asyncio.sleep(0.1)
        raise RuntimeError("proxy listener failed to start")

    async def stop(self):
        if self.server:
            self.server.should_exit = True
        if self.task:
            try:
                await asyncio.wait_for(self.task, 5)
            except Exception:
                self.task.cancel()
        await self.sess.kill_console_sessions()
        await self.sess.logout()


class Manager:
    def __init__(self, bind_host, port_range):
        self.bind_host, self.ports = bind_host, port_range
        self.by_server: dict[int, ConsoleProxy] = {}
        self._watch: asyncio.Task | None = None

    def _free_port(self):
        used = {p.port for p in self.by_server.values()}
        import socket
        for p in self.ports:
            if p in used:
                continue
            s = socket.socket()
            try:
                s.bind((self.bind_host, p))
                return p
            except OSError:
                continue
            finally:
                s.close()
        raise RuntimeError("no free console port")

    async def open(self, sid, sess: BmcSession):
        old = self.by_server.pop(sid, None)
        if old:
            await old.stop()
        await sess.kill_console_sessions()
        await sess.login()
        p = ConsoleProxy(sess, self.bind_host, self._free_port())
        await p.start()
        self.by_server[sid] = p
        if not self._watch:
            self._watch = asyncio.create_task(self._reaper())
        return p

    async def close(self, sid):
        p = self.by_server.pop(sid, None)
        if p:
            await p.stop()

    async def _reaper(self):
        while True:
            await asyncio.sleep(30)
            for sid, p in list(self.by_server.items()):
                if p.active_ws == 0 and time.time() - p.last > IDLE_SECONDS:
                    await self.close(sid)
