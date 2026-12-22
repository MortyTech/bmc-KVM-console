"""Why a server is not healthy: state of each part, active problems and the hardware event log.

Dell iDRAC 9: part states are the DellSystem *RollupStatus fields, active problems the FaultList log and the
events the SEL. HPE iLO 5: part states are AggregateHealthStatus and the events the IML. The IML keeps old
entries as "not repaired" on healthy servers, so an entry only explains a part that is not OK right now.
Times are the BMC's own clock, without its UTC offset (which is often not set correctly).
"""
import re
from concurrent.futures import ThreadPoolExecutor

from .redfish import RedfishError

DELL_PARTS = {
    "PSRollupStatus": "Power supplies", "FanRollupStatus": "Fans", "TempRollupStatus": "Temperature",
    "SysMemPrimaryStatus": "Memory", "CPURollupStatus": "CPU", "StorageRollupStatus": "Storage",
    "VoltRollupStatus": "Voltage", "CurrentRollupStatus": "Current", "BatteryRollupStatus": "Battery",
    "IntrusionRollupStatus": "Chassis intrusion", "SDCardRollupStatus": "SD card", "IDSDMRollupStatus": "SD module",
    "LicensingRollupStatus": "License", "SELRollupStatus": "Event log",
}
# AggregateHealthStatus key -> label, and the words that tie an IML entry to that part
HPE_PARTS = {
    "PowerSupplies": ("Power supplies", ("power",)), "Fans": ("Fans", ("fan", "cooling")),
    "Temperatures": ("Temperature", ("temperature", "thermal", "environment")),
    "Memory": ("Memory", ("memory", "dimm")), "Processors": ("CPU", ("processor", "cpu")),
    "Storage": ("Storage", ("drive", "storage", "volume", "smart array")),
    "SmartStorageBattery": ("Storage battery", ("battery",)), "Network": ("Network", ("network", "nic", "adapter")),
    "BiosOrHardwareHealth": ("BIOS / hardware", ("uefi", "bios", "pci", "hardware")),
}
EVENT_LOG = "Event log"
BAD = ("Critical", "Warning")   # anything else (a part can be "Unknown" while the server boots) is not a problem
# iLO 4 has no AggregateHealthStatus; the summary of its web UI has the same information
ILO4_PARTS = {
    "power_supplies_status": "PowerSupplies", "fans_status": "Fans", "temperature_status": "Temperatures",
    "mem_status": "Memory", "cpu_status": "Processors", "storage_status": "Storage",
    "battery_status": "SmartStorageBattery", "nic_status": "Network", "ext_hlth_status": "BiosOrHardwareHealth",
}
ILO4_STATUS = {"OP_STATUS_OK": "OK", "OP_STATUS_DEGRADED": "Warning", "OP_STATUS_FAILED": "Critical",
               "OP_STATUS_CRITICAL": "Critical"}
SEVERITY = {"ok": "OK", "degraded": "Warning", "warning": "Warning", "error": "Critical", "critical": "Critical"}


def _sev(v):
    return SEVERITY.get(str(v).lower(), str(v))


def _entry(e):
    hpe = (e.get("Oem") or {}).get("Hpe") or {}
    return {"id": e.get("Id"), "time": (e.get("Created") or "")[:19].replace("T", " ") or None,
            "severity": _sev(e.get("Severity")), "message": (e.get("Message") or "").strip(),
            "category": hpe.get("ClassDescription") or e.get("SensorType"),
            "action": (hpe.get("RecommendedAction") or "").strip() or None, "repaired": hpe.get("Repaired")}


def _entries(rf, service):
    """Entries of a log service, newest first."""
    path = _service(rf, service)["Entries"]["@odata.id"]
    d = rf._req("GET", path + "?$expand=." if service.endswith("IML/") else path, legacy=True)
    ms = d.get("Members", [])
    if d.get("Items"):   # iLO 4: full entries, 30 per page
        ms, total = d["Items"], d.get("Members@odata.count") or 0
        pages = range(2, -(-total // len(ms)) + 1)
        with ThreadPoolExecutor(4) as ex:
            for more in ex.map(lambda n: rf._req("GET", f"{path}?page={n}", legacy=True), pages):
                ms = ms + (more.get("Items") or [])
    out = [_entry(m) for m in ms if len(m) > 1]
    if len(out) < len(ms):
        raise RedfishError("the BMC did not return the log entries")
    return sorted(out, key=lambda e: (e["time"] or "", int(e["id"]) if str(e["id"]).isdigit() else 0), reverse=True)


def _service(rf, path):
    return rf._req("GET", path)


def _log_path(rf, sysd):
    if "Hpe" in (sysd.get("Oem") or {}):
        return sysd["@odata.id"].rstrip("/") + "/LogServices/IML/"
    if "Dell" in (sysd.get("Oem") or {}):
        return rf.manager_path() + "/LogServices/Sel"
    raise RedfishError("health details are not supported for this brand")


def _pcie_names(rf, sysd):
    """Dell: names of the PCIe devices by "bus-device" and by slot number."""
    chassis = ((sysd.get("Links") or {}).get("Chassis") or [{}])[0].get("@odata.id")
    out = {}
    for d in rf._req("GET", f"{chassis}/PCIeDevices?$expand=.").get("Members", []):
        pl = (((d.get("Slot") or {}).get("Location") or {}).get("PartLocation")) or {}
        slot = pl.get("LocationOrdinalValue")
        name = ", ".join(x for x in (f"Slot {slot}" if slot is not None else None, d.get("Name")) if x)
        out[("bus", d.get("Id"))] = name
        if slot is not None:
            out[("slot", str(slot))] = name
    return out


def _component(message, names):
    m = re.search(r"\bbus (\d+) device (\d+)", message)
    if m:
        return names.get(("bus", f"{m[1]}-{m[2]}"))
    m = re.search(r"\bcomponent at slot (\d+)", message)
    return names.get(("slot", m[1])) if m else None


def _ilo4_parts(rf):
    s = rf.ilo_json("/json/health_summary")
    agg = {part: {"Status": {"Health": ILO4_STATUS.get(s[k], "Unknown")}} for k, part in ILO4_PARTS.items() if s.get(k)}
    for k, name in (("fans_redundancy", "FanRedundancy"), ("power_supplies_redundancy", "PowerSupplyRedundancy")):
        if s.get(k):
            agg[name] = s[k].replace("_", " ").capitalize()
    return agg


def _problem(component, severity, entry, events):
    same = [e["time"] for e in events if entry and e["message"] == entry["message"] and e["time"]]
    return {"component": component, "severity": severity, "message": entry and entry["message"],
            "time": entry and entry["time"], "action": entry and entry["action"],
            "count": len(same), "first": min(same, default=None)}


def health(rf):
    rf.login()
    sysd = rf._req("GET", rf.system_path())
    log = _log_path(rf, sysd)
    errors = []

    def read(what, fn, default):   # one unreadable section must not hide the others
        try:
            return fn()
        except (RedfishError, KeyError, TypeError) as e:
            errors.append(f"{what}: {e}")
            return default

    events = read("event log", lambda: _entries(rf, log), [])
    bad_events = [e for e in events if e["severity"] in BAD and e["repaired"] is not True]
    problems = []

    if "Hpe" in sysd["Oem"]:
        agg = sysd["Oem"]["Hpe"].get("AggregateHealthStatus") or {}
        if rf.is_ilo4(sysd):
            agg = read("part states", lambda: _ilo4_parts(rf), {})
        parts = []
        for key, (label, words) in HPE_PARTS.items():
            h = ((agg.get(key) or {}).get("Status") or {}).get("Health")
            if not h:
                continue
            sev = _sev(h)
            redundancy = agg.get({"Fans": "FanRedundancy", "PowerSupplies": "PowerSupplyRedundancy"}.get(key))
            parts.append({"name": label, "health": sev, "detail": redundancy})
            if sev in BAD:
                hit = next((e for e in bad_events
                            if any(re.search(rf"\b{w}", f'{e["category"]} {e["message"]}', re.I) for w in words)), None)
                problems.append(_problem(label, sev, hit, events))
    else:
        d = ((sysd["Oem"].get("Dell") or {}).get("DellSystem")) or {}
        parts = [{"name": label, "health": _sev(d[k]), "detail": None} for k, label in DELL_PARTS.items() if d.get(k)]
        faults = read("fault list", lambda: _entries(rf, rf.manager_path() + "/LogServices/FaultList"), [])
        parts_bad = [p for p in parts if p["health"] in BAD]
        if not faults and any(p["name"] == EVENT_LOG for p in parts_bad):
            faults = bad_events[:1]   # the log alone keeps the server unhealthy: its newest bad entry
        names = {}
        if any(re.search(r"\bbus \d|at slot \d", f["message"]) for f in faults):
            names = read("PCIe devices", lambda: _pcie_names(rf, sysd), {})
        problems = [_problem(_component(f["message"], names) or f["category"], f["severity"], f, events) for f in faults]
        if not faults:
            problems = [_problem(p["name"], p["health"], None, events) for p in parts_bad]

    overall = _sev((sysd.get("Status") or {}).get("Health"))
    bad = [p["name"] for p in parts if p["health"] in BAD]
    return {"health": overall, "parts": parts, "problems": problems, "events": events, "errors": errors,
            # every part is fine now and only the recorded event keeps the server unhealthy
            "log_only": overall != "OK" and bad == [EVENT_LOG]}


def clear_log(rf):
    svc = _service(rf, _log_path(rf, rf._req("GET", rf.system_path())))
    target = ((svc.get("Actions") or {}).get("#LogService.ClearLog") or {}).get("target")
    if not target:
        raise RedfishError("this BMC does not allow clearing the event log")
    rf._req("POST", target, json={})
