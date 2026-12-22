from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Optional

import os
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import asyncio
import httpx
import sqlite3

from . import db
from .crypto import encrypt, decrypt
from .redfish import Redfish, RedfishError
from .health import health, clear_log
from .inventory import inventory
from .proxy import Manager, BmcSession, LoginError

db.init()
app = FastAPI(title="bmc-console")
STATIC = Path(__file__).parent / "static"
_lo, _hi = (int(x) for x in os.environ.get("CONSOLE_PORTS", "26200-26299").split("-"))
consoles = Manager(os.environ.get("CONSOLE_BIND", "127.0.0.1"), range(_lo, _hi + 1))


class ServerIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    address: str = Field(min_length=1)
    port: int = 443
    username: str
    password: Optional[str] = None  # empty on update = keep current
    notes: str = ""


class PowerIn(BaseModel):
    action: str


class BootIn(BaseModel):
    target: str


def _row(sid):
    with db.conn() as c:
        r = c.execute("SELECT * FROM servers WHERE id=?", (sid,)).fetchone()
    if not r:
        raise HTTPException(404, "server not found")
    return r


def _public(r):
    return {k: r[k] for k in ("id", "name", "address", "port", "username", "notes")}


_system_paths: dict[int, str] = {}   # saves one Redfish request per status refresh


def _client(r):
    return Redfish(r["address"], r["port"], r["username"], decrypt(r["password_enc"]),
                   system_path=_system_paths.get(r["id"]))


def _live(r):
    out = _public(r)
    rf = _client(r)
    try:
        out.update(rf.status())
        _system_paths[r["id"]] = rf._system
        out["error"] = None
    except RedfishError as e:
        out["error"] = str(e)
    finally:
        rf.close()
    return out


@app.get("/api/servers")
def list_servers():
    with db.conn() as c:
        rows = c.execute("SELECT * FROM servers ORDER BY name").fetchall()
    return [_public(r) for r in rows]


@app.get("/api/servers/status")
def all_status():
    with db.conn() as c:
        rows = c.execute("SELECT * FROM servers ORDER BY name").fetchall()
    with ThreadPoolExecutor(max_workers=16) as ex:
        return list(ex.map(_live, rows))


@app.post("/api/servers", status_code=201)
def add_server(s: ServerIn):
    if not s.password:
        raise HTTPException(422, "password required")
    try:
        with db.conn() as c:
            cur = c.execute(
                "INSERT INTO servers(name,address,port,username,password_enc,notes) VALUES(?,?,?,?,?,?)",
                (s.name, s.address, s.port, s.username, encrypt(s.password), s.notes))
            sid = cur.lastrowid
    except sqlite3.IntegrityError:
        raise HTTPException(409, "a server with this name already exists")
    return _public(_row(sid))


@app.put("/api/servers/{sid}")
def update_server(sid: int, s: ServerIn):
    r = _row(sid)
    pw = encrypt(s.password) if s.password else r["password_enc"]
    try:
        with db.conn() as c:
            c.execute("UPDATE servers SET name=?,address=?,port=?,username=?,password_enc=?,notes=? WHERE id=?",
                      (s.name, s.address, s.port, s.username, pw, s.notes, sid))
    except sqlite3.IntegrityError:
        raise HTTPException(409, "a server with this name already exists")
    return _public(_row(sid))


@app.delete("/api/servers/{sid}", status_code=204)
def delete_server(sid: int):
    _row(sid)
    with db.conn() as c:
        c.execute("DELETE FROM servers WHERE id=?", (sid,))


@app.get("/api/servers/{sid}/status")
def server_status(sid: int):
    return _live(_row(sid))


def _do(sid, fn):
    rf = _client(_row(sid))
    try:
        fn(rf)
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()
    return {"ok": True}


@app.post("/api/servers/{sid}/power")
def power(sid: int, p: PowerIn):
    return _do(sid, lambda rf: rf.power(p.action))


class IpmiIn(BaseModel):
    enabled: bool


@app.get("/api/servers/{sid}/inventory")
def server_inventory(sid: int):
    rf = _client(_row(sid))
    rf.c.timeout = httpx.Timeout(25.0, connect=3.0)   # some BMC pages (drives, PCIe) answer slowly
    try:
        return inventory(rf)
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()


@app.get("/api/servers/{sid}/load")
def server_load(sid: int):
    rf = _client(_row(sid))
    try:
        return rf.load()
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()


class MediaIn(BaseModel):
    url: str = Field(min_length=8, max_length=1024, pattern=r"^(https?|nfs|cifs)://")
    boot_once: bool = False


def _with_client(sid, fn, timeout=30.0):
    rf = _client(_row(sid))
    rf.c.timeout = httpx.Timeout(timeout, connect=3.0)   # inserting media waits for the BMC to reach the URL
    try:
        return fn(rf)
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()


@app.get("/api/servers/{sid}/vmedia")
def get_vmedia(sid: int):
    return _with_client(sid, lambda rf: rf.vmedia())


@app.post("/api/servers/{sid}/vmedia")
def insert_vmedia(sid: int, m: MediaIn):
    return _with_client(sid, lambda rf: (rf.insert_media(m.url.strip(), m.boot_once), rf.vmedia())[1], timeout=90.0)


@app.delete("/api/servers/{sid}/vmedia")
def eject_vmedia(sid: int):
    return _with_client(sid, lambda rf: (rf.eject_media(), rf.vmedia())[1])


@app.get("/api/servers/{sid}/health")
def get_health(sid: int):
    return _with_client(sid, health)


@app.delete("/api/servers/{sid}/log", status_code=204)
def delete_log(sid: int):
    _with_client(sid, clear_log)


@app.get("/api/servers/{sid}/ipmi")
def get_ipmi(sid: int):
    rf = _client(_row(sid))
    try:
        return rf.ipmi()
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()


@app.put("/api/servers/{sid}/ipmi")
def put_ipmi(sid: int, b: IpmiIn):
    rf = _client(_row(sid))
    try:
        rf.set_ipmi(b.enabled)
        return rf.ipmi()
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()


@app.post("/api/servers/{sid}/boot")
def boot(sid: int, b: BootIn):
    return _do(sid, lambda rf: rf.boot_once(b.target))


@app.post("/api/servers/{sid}/console")
async def open_console(sid: int, request: Request, web: bool = False):
    r = _row(sid)
    rf = _client(r)
    try:
        st = await asyncio.to_thread(rf.status)
        brand = st["brand"]
    except RedfishError as e:
        raise HTTPException(502, str(e))
    finally:
        rf.close()
    if brand not in ("Dell", "HPE"):
        raise HTTPException(400, f"console not supported for {brand}")
    sess = BmcSession(brand, r["address"], r["port"], r["username"], decrypt(r["password_enc"]))
    try:
        p = await consoles.open(sid, sess)
    except LoginError as e:
        await sess.http.aclose()
        raise HTTPException(502, str(e))
    host = os.environ.get("CONSOLE_PUBLIC_HOST") or request.url.hostname
    from urllib.parse import quote
    if web:   # the BMC's own web UI, logged in through the same proxy
        return {"url": f"https://{host}:{p.port}/__bmc_web"}
    q = f"?name={quote(r['name'])}" + ("&ilo=4" if st["ilo4"] else "") if sess.entry == "/__viewer" else ""
    return {"url": f"https://{host}:{p.port}{sess.entry}{q}"}


@app.delete("/api/servers/{sid}/console", status_code=204)
async def close_console(sid: int):
    await consoles.close(sid)


@app.get("/")
def index():
    return FileResponse(STATIC / "ui" / "index.html", headers={"Cache-Control": "no-cache"})   # always the deployed page


app.mount("/static", StaticFiles(directory=STATIC), name="static")
