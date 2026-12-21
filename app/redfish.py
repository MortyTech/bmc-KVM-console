"""Minimal Redfish client for Dell iDRAC and HPE iLO."""
import time

import httpx

POWER_ACTIONS = {
    "on": "On",
    "shutdown": "GracefulShutdown",
    "off": "ForceOff",
    "restart": "GracefulRestart",
    "reset": "ForceRestart",
    "cycle": "PowerCycle",
}
BOOT_TARGETS = {"pxe": "Pxe", "bios": "BiosSetup", "hdd": "Hdd", "cd": "Cd", "none": "None"}


class RedfishError(Exception):
    pass


def brand_of(manufacturer: str) -> str:
    m = (manufacturer or "").lower()
    if "dell" in m:
        return "Dell"
    if "hp" in m or "hewlett" in m:
        return "HPE"
    return manufacturer or "Unknown"


class Redfish:
    def __init__(self, address, port, user, password, timeout=8.0, system_path=None):
        self.base = f"https://{address}:{port}"
        self.c = httpx.Client(verify=False, auth=(user, password), timeout=httpx.Timeout(timeout, connect=3.0),
                              headers={"Accept": "application/json", "Connection": "close"})
        self._system = system_path
        self._user, self._password, self._session = user, password, None

    def login(self):
        """Switch to a Redfish session token: each request is then 30-50% faster than with basic auth,
        which pays off for reads of many resources. Falls back to basic auth if the BMC refuses."""
        try:
            r = self.c.post(self.base + "/redfish/v1/SessionService/Sessions", auth=None,
                            json={"UserName": self._user, "Password": self._password})
        except httpx.HTTPError as e:
            raise RedfishError(f"unreachable: {type(e).__name__}") from e
        tok = r.headers.get("X-Auth-Token")
        if r.status_code < 300 and tok:
            self.c.headers["X-Auth-Token"] = tok
            self.c.auth = None
            loc = r.headers.get("Location") or (r.json() if r.content else {}).get("@odata.id")
            self._session = loc if not loc or loc.startswith("http") else self.base + loc

    def close(self):
        if self._session:   # BMCs allow only a few sessions: always log out
            try:
                self.c.delete(self._session)
            except httpx.HTTPError:
                pass
        self.c.close()

    def _req(self, method, path, **kw):
        # iLO occasionally drops a connection mid-request; retry transport errors
        for attempt in range(3):
            try:
                r = self.c.request(method, self.base + path, **kw)
                break
            except httpx.TransportError as e:
                if attempt == 2 or method != "GET" or isinstance(e, (httpx.ConnectTimeout, httpx.ConnectError)):
                    raise RedfishError(f"unreachable: {type(e).__name__}") from e
                time.sleep(0.7)
            except httpx.HTTPError as e:
                raise RedfishError(f"unreachable: {type(e).__name__}") from e
        if r.status_code == 401:
            raise RedfishError("authentication failed")
        if r.status_code >= 400:
            try:
                msg = r.json()["error"]["message"]
            except Exception:
                msg = r.text[:200]
            raise RedfishError(f"HTTP {r.status_code}: {msg}")
        return r.json() if r.content else {}

    def system_path(self):
        if not self._system:
            members = self._req("GET", "/redfish/v1/Systems").get("Members", [])
            if not members:
                raise RedfishError("no ComputerSystem found")
            self._system = members[0]["@odata.id"]
        return self._system

    def status(self):
        s = self._req("GET", self.system_path())
        mem = s.get("MemorySummary", {}) or {}
        cpu = s.get("ProcessorSummary", {}) or {}
        boot = s.get("Boot", {}) or {}
        return {
            "brand": brand_of(s.get("Manufacturer")),
            "model": s.get("Model"),
            "serial": s.get("SerialNumber"),
            "power": s.get("PowerState"),
            "health": (s.get("Status") or {}).get("Health"),
            "bios": s.get("BiosVersion"),
            "memory_gib": mem.get("TotalSystemMemoryGiB"),
            "cpu": f'{cpu.get("Count", "?")}x {cpu.get("Model", "")}'.strip(),
            "boot_override": boot.get("BootSourceOverrideTarget"),
            "boot_override_enabled": boot.get("BootSourceOverrideEnabled"),
        }

    def power(self, action):
        if action not in POWER_ACTIONS:
            raise RedfishError(f"unknown power action: {action}")
        sp = self.system_path()
        self._req("POST", f"{sp}/Actions/ComputerSystem.Reset",
                  json={"ResetType": POWER_ACTIONS[action]})

    def load(self):
        """Utilization as the BMC measures it from the hardware (not from the OS) and power draw.
        HPE iLO 5: SystemUsage in the system resource. Dell iDRAC 9: the SystemBoard*Usage sensors.
        "memory" is memory bus bandwidth use, not how much RAM is allocated."""
        from concurrent.futures import ThreadPoolExecutor
        sp = self.system_path()
        s = self._req("GET", sp)
        chassis = ((s.get("Links") or {}).get("Chassis") or [{}])[0].get("@odata.id")
        out = {"cpu": None, "memory": None, "io": None, "system": None}
        hpe = ((s.get("Oem") or {}).get("Hpe") or {}).get("SystemUsage")

        def get(p):
            try:
                return self._req("GET", p)
            except RedfishError:
                return None
        paths = [chassis + "/Power"] if chassis else []
        if not hpe and chassis:
            names = {"cpu": "CPUUsage", "memory": "MEMUsage", "io": "IOUsage", "system": "SYSUsage"}
            paths += [f"{chassis}/Sensors/SystemBoard{v}" for v in names.values()]
        with ThreadPoolExecutor(5) as ex:
            res = list(ex.map(get, paths))
        if hpe:
            out.update(cpu=hpe.get("CPUUtil"), memory=hpe.get("MemoryBusUtil"), io=hpe.get("IOBusUtil"),
                       cpu_freq=[hpe.get(k) for k in ("AvgCPU0Freq", "AvgCPU1Freq") if hpe.get(k) is not None],
                       cpu_power_w=[hpe.get(k) for k in ("CPU0Power", "CPU1Power") if hpe.get(k) is not None])
        elif chassis:
            for k, d in zip(("cpu", "memory", "io", "system"), res[1:]):
                out[k] = (d or {}).get("Reading")
        pw = res[0] if res else None
        pc = ((pw or {}).get("PowerControl") or [{}])[0]
        m = pc.get("PowerMetrics") or {}
        out["power"] = {"now": pc.get("PowerConsumedWatts"), "avg": m.get("AverageConsumedWatts"),
                        "min": m.get("MinConsumedWatts"), "max": m.get("MaxConsumedWatts"),
                        "interval_min": m.get("IntervalInMin"), "capacity": pc.get("PowerCapacityWatts")}
        out["source"] = "iLO SystemUsage" if hpe else "iDRAC sensors"
        return out

    def _cd_media(self):
        """The virtual CD/DVD drive: Dell iDRAC 9 (6.x) lists it under the system, iLO 5 under the manager."""
        for coll in (self.system_path() + "/VirtualMedia", self.manager_path() + "/VirtualMedia"):
            try:
                d = self._req("GET", coll + "?$expand=.")
            except RedfishError:
                continue
            ms = d.get("Members", [])
            if ms and len(ms[0]) <= 1:   # not expanded
                ms = [self._req("GET", m["@odata.id"]) for m in ms]
            for m in ms:
                if {"CD", "DVD"} & set(m.get("MediaTypes") or []):
                    return m
        raise RedfishError("this BMC has no virtual CD/DVD drive")

    def vmedia(self):
        m = self._cd_media()
        hpe = (m.get("Oem") or {}).get("Hpe") or {}
        return {"inserted": bool(m.get("Inserted")), "image": m.get("Image") or None,
                "image_name": m.get("ImageName"), "connected_via": m.get("ConnectedVia"),
                "boot_on_next_reset": hpe.get("BootOnNextServerReset")}

    def insert_media(self, url: str, boot_once: bool):
        m = self._cd_media()
        path = m["@odata.id"]
        if m.get("Inserted"):   # replace whatever is mounted
            self._req("POST", path + "/Actions/VirtualMedia.EjectMedia", json={})
        self._req("POST", path + "/Actions/VirtualMedia.InsertMedia",
                  json={"Image": url, "Inserted": True, "WriteProtected": True})
        if boot_once:
            if "Hpe" in (m.get("Oem") or {}):
                # iLO: boot from the virtual CD once, at the next server reset
                self._req("PATCH", path, json={"Oem": {"Hpe": {"BootOnNextServerReset": True}}})
            else:
                self.boot_once("cd")

    def eject_media(self):
        m = self._cd_media()
        if m.get("Inserted"):
            self._req("POST", m["@odata.id"] + "/Actions/VirtualMedia.EjectMedia", json={})

    def manager_path(self):
        members = self._req("GET", "/redfish/v1/Managers").get("Members", [])
        if not members:
            raise RedfishError("no Manager found")
        return members[0]["@odata.id"]

    def ipmi(self):
        """IPMI over LAN state, from the BMC's network protocol settings."""
        ipmi = self._req("GET", self.manager_path() + "/NetworkProtocol").get("IPMI")
        if ipmi is None:
            raise RedfishError("this BMC does not report IPMI over LAN")
        return {"enabled": ipmi.get("ProtocolEnabled"), "port": ipmi.get("Port")}

    def set_ipmi(self, enabled: bool):
        self._req("PATCH", self.manager_path() + "/NetworkProtocol", json={"IPMI": {"ProtocolEnabled": bool(enabled)}})

    def boot_once(self, target):
        if target not in BOOT_TARGETS:
            raise RedfishError(f"unknown boot target: {target}")
        enabled = "Disabled" if target == "none" else "Once"
        body = {"Boot": {"BootSourceOverrideEnabled": enabled}}
        if target != "none":
            body["Boot"]["BootSourceOverrideTarget"] = BOOT_TARGETS[target]
        self._req("PATCH", self.system_path(), json=body)
