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

    def close(self):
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

    def boot_once(self, target):
        if target not in BOOT_TARGETS:
            raise RedfishError(f"unknown boot target: {target}")
        enabled = "Disabled" if target == "none" else "Once"
        body = {"Boot": {"BootSourceOverrideEnabled": enabled}}
        if target != "none":
            body["Boot"]["BootSourceOverrideTarget"] = BOOT_TARGETS[target]
        self._req("PATCH", self.system_path(), json=body)
