# bmc-KVM-console

A small web panel to manage the BMCs of mixed-brand servers (Dell iDRAC 9, HPE iLO 5) from one place,
without Java, vendor login pages or per-brand tools.

![Server list](docs/screenshots/list.png)

## Features

- **Power control**: power on, graceful shutdown, graceful or force restart, force off, power cycle, with a
  confirmation for every action.
- **Boot once**: PXE, BIOS setup, disk, CD/DVD, or a **virtual CD/DVD from a URL**: give the address of an ISO
  (http, https, nfs or cifs) and the BMC mounts it itself, optionally booting from it once on the next restart.
- **Status**: model, serial number, CPU, memory, BIOS version, power state and health for every server.
- **Server page** (click a server): read live from the BMC every time, nothing cached
  - **Load** measured by the BMC from the hardware: CPU %, memory bus %, I/O %, power draw (now, avg, min, max)
  - **Storage**: RAID controllers, arrays / virtual disks (RAID level, size, member disks) and physical disks
    (model, serial, type, size, role, life left, health)
  - **Network adapters**: every port with its MAC (or WWPN for Fibre Channel), link state and a copy button
  - **PCIe devices**: slot, device, link width, firmware, health
  - **IPMI over LAN**: see whether it is enabled and turn it on or off
  - **Virtual media**: insert, replace or eject the virtual CD/DVD
- **Browser console (KVM)**: the graphical console of each server in your browser, with the same toolbar for
  every brand: power menu, F2 / F9 / F10 / F11, Ctrl+Alt+Del, an on-screen US keyboard with every key,
  **paste** (types a text into the console as key presses) and full screen.
- **Web UI button**: opens the iDRAC / iLO's own web page in a new tab, **already logged in**, through the same
  proxy (your browser does not need a route to the BMC network).

Servers are added in the web UI (address, port, user, password), not in a config file.

| Brand | Management | Console |
|---|---|---|
| Dell iDRAC 9 | Redfish | own viewer ([noVNC](https://github.com/novnc/noVNC) based) |
| HPE iLO 5 | Redfish (+ iLO SmartStorage / BaseNetworkAdapters for disks and NICs) | own viewer around the iLO's own console engine |

Tested on Dell PowerEdge R740 / R750xs (iDRAC 9) and HPE ProLiant DL380 Gen10 (iLO 5). iDRAC 8, iLO 4 and
iLO 6 are not tested. Supermicro is not supported yet.

## Screenshots

Server page: load, IPMI, virtual media, storage, network adapters and PCIe devices

![Server page (Dell)](docs/screenshots/server-dell.png)

<details><summary>Server page (HPE)</summary>

![Server page (HPE)](docs/screenshots/server-hpe.png)

</details>

Console with the power menu and the on-screen keyboard

![Console](docs/screenshots/console.png)

Virtual CD/DVD from a URL (Boot once menu)

![Virtual media](docs/screenshots/virtual-media.png)

*Screenshots use demo data.*

> **Security:** the panel has **no login** and stores BMC passwords. Run it on a trusted management network
> or behind an authenticating reverse proxy. See [SECURITY.md](SECURITY.md).

## Quick start

```bash
git clone <this repository> bmc-KVM-console && cd bmc-KVM-console
docker compose up -d --build
```

Open <http://127.0.0.1:8095>, click **Add server** and enter the BMC address, user and password.

By default everything listens on `127.0.0.1`. To use it from other machines, edit `docker-compose.yml`:

```yaml
environment:
  PANEL_HOST: 10.0.0.5            # address the panel listens on
  CONSOLE_BIND: 10.0.0.5          # address of the console listeners
  CONSOLE_PUBLIC_HOST: 10.0.0.5   # name or IP your browser uses (also goes into the certificate)
```

The container uses host networking because it must reach your BMC network and open one HTTPS port per open
console. The host running it needs a route to the BMCs.

## Settings

All settings are environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `PANEL_HOST`, `PANEL_PORT` | `127.0.0.1`, `8095` | where the panel listens |
| `CONSOLE_BIND` | `127.0.0.1` | where the console listeners listen |
| `CONSOLE_PORTS` | `26200-26299` | port range for console listeners (one per open console) |
| `CONSOLE_PUBLIC_HOST` | request host name | host name or IP used in console links |
| `CONSOLE_CERT_NAMES` | bind address | extra names/IPs for the generated certificate (comma separated) |
| `CONSOLE_TLS_CERT`, `CONSOLE_TLS_KEY` | generated | your own certificate and key for the console listeners |
| `DATA_DIR` | `/data` in the image | database, encryption key and generated certificate |
| `BMC_SECRET_KEY` | generated in `DATA_DIR` | Fernet key that encrypts the stored BMC passwords |

Back up `DATA_DIR`: without the key the stored passwords cannot be read.

## How it reads the servers

Everything goes over HTTPS through **Redfish**, the REST API built into iDRAC and iLO (no SSH, no agent on the
servers). Reads of the server page log in once with a Redfish session (logged out afterwards) and fetch whole
collections with `$expand`, so a full inventory takes a few seconds even on an iLO, which answers one request
at a time. The load figures are what the BMC measures from the hardware (iLO `SystemUsage`, iDRAC
`SystemBoard*Usage` sensors): "memory" is memory bus bandwidth, not how much RAM the OS has allocated.

## How the console works

Each console gets its own HTTPS listener (so the BMC's absolute paths keep working). The panel logs in to the
BMC itself, injects the session, and relays the page and the video stream, so your browser never talks to
the BMC and you never see the BMC login page.

- **iDRAC 9**: the video is a standard VNC (RFB) stream wrapped in a few vendor messages. The panel's viewer
  is stock noVNC behind a small adapter that answers or strips those messages and sends the iDRAC's
  heartbeat. The iDRAC allows one console at a time, so opening a console ends other console sessions on
  that iDRAC (stale ones would otherwise block the new viewer).
- **Web UI**: the same proxy serves the BMC's own web page. On iLO the session cookie is set for the page; on
  iDRAC 9 the page is opened with the proxy's session token, and the iDRAC login form (if it ever shows) logs in
  with the stored credentials whatever you type.
- **iLO 5**: the console's decoder and renderer JavaScript is loaded from the iLO at run time (it is not part of
  this repository) and runs inside the panel's own page with its own toolbar.

The consoles are served over HTTPS because the iDRAC console opens `wss://` only. The default certificate is
self-signed, so the browser warns once. Use `CONSOLE_TLS_CERT` / `CONSOLE_TLS_KEY` with a certificate your
browsers trust (for example from your internal CA) to remove the warning.

## Development

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
DATA_DIR=./data uvicorn app.main:app --reload
```

- `app/redfish.py`: Redfish client (status, power, boot-once, load, IPMI over LAN, virtual media)
- `app/inventory.py`: storage, network adapter and PCIe inventory (standard Redfish and the iLO OEM resources)
- `app/proxy.py`: per-server console proxy and the BMC logins
- `app/static/`: the web UI and the two viewers (`dell-viewer.html`, `ilo-viewer.html`), with the shared
  on-screen keyboard / paste (`osk.js`) and power menu (`power.js`)
- `app/static/novnc/`: vendored noVNC 1.5.0 (MPL-2.0, see its `LICENSE.txt`)

## License and trademarks

MIT, see [LICENSE](LICENSE). noVNC in `app/static/novnc/` is MPL-2.0.
Dell, iDRAC, HPE and iLO are trademarks of their owners. This project is not affiliated with or endorsed by them.
