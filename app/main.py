from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Optional

import os
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import asyncio
import sqlite3

from . import db
from .crypto import encrypt, decrypt
from .redfish import Redfish, RedfishError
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


@app.post("/api/servers/{sid}/boot")
def boot(sid: int, b: BootIn):
    return _do(sid, lambda rf: rf.boot_once(b.target))


@app.post("/api/servers/{sid}/console")
async def open_console(sid: int, request: Request):
    r = _row(sid)
    rf = _client(r)
    try:
        brand = await asyncio.to_thread(lambda: rf.status()["brand"])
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
    q = f"?name={quote(r['name'])}" if sess.entry == "/__viewer" else ""
    return {"url": f"https://{host}:{p.port}{sess.entry}{q}"}


@app.delete("/api/servers/{sid}/console", status_code=204)
async def close_console(sid: int):
    await consoles.close(sid)


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


app.mount("/static", StaticFiles(directory=STATIC), name="static")
