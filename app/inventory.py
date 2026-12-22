"""Read-only hardware inventory over Redfish: storage (controllers, arrays, disks), network adapters
with their ports and MAC addresses, and PCIe devices.

Dell iDRAC 9 exposes everything through standard Redfish. HPE iLO 5 (Gen10) leaves the standard
Storage collection empty and keeps disks under its own SmartStorage tree, and its embedded NICs only
show up under BaseNetworkAdapters, so those vendor resources are used when present.
Every resource is fetched in parallel; a part that fails is reported in "errors" and the rest is kept.
"""
from concurrent.futures import ThreadPoolExecutor

from .redfish import RedfishError

GiB = 1024 ** 3
ILO4_PARALLEL = 2   # more parallel requests make an iLO 4 drop some of them


def _id(o):
    return o.get("@odata.id") if isinstance(o, dict) else o


def _health(o):
    st = (o or {}).get("Status") or {}
    return st.get("Health") or st.get("HealthRollup")


def _s(v):
    """strip the blank padding some BMCs put in text fields"""
    return v.strip() or None if isinstance(v, str) else v


class _Fetch:
    def __init__(self, rf, pool, ilo4=False):
        self.rf, self.pool, self.ilo4 = rf, pool, ilo4
        self.failed = []   # resources the BMC did not answer for (a missing resource is not a failure)

    def one(self, path, **kw):
        try:
            return self.rf._req("GET", path, **kw)
        except RedfishError as e:
            if str(e).startswith("unreachable"):
                self.failed.append(path)
            return None

    def many(self, paths):
        return list(self.pool.map(self.one, [p for p in paths if p]))

    def members(self, path):
        """All members of a collection. Asks for them expanded ($expand=., one request for the whole list,
        supported by iDRAC 9 and iLO 5); members that come back unexpanded are fetched one by one."""
        if not path:
            return []
        if self.ilo4:   # cannot expand, but its old format contains the members of some collections
            d = self.one(path, legacy=True) or {}
            ms = d.get("Items") or []
            if len(ms) < d.get("Members@odata.count", 0):
                ms = d.get("Members", [])
        else:
            d = self.one(path + "?$expand=.") or self.one(path)
            ms = (d or {}).get("Members", [])
        full = [m for m in ms if isinstance(m, dict) and len(m) > 1]
        if len(full) == len(ms):
            return full
        return self.many([_id(m) for m in ms])


# ---------------- storage ----------------

def _std_storage(f, sysd):
    out = []
    for st in f.members(_id(sysd.get("Storage"))):
        if not st:
            continue
        drives = [d for d in f.many([_id(x) for x in st.get("Drives", [])]) if d]
        vols = f.members(_id(st.get("Volumes"))) if st.get("Volumes") else []
        vols = [v for v in vols if v]
        if not drives and not vols:
            continue   # empty onboard SATA/AHCI controllers
        dc = ((st.get("Oem") or {}).get("Dell") or {}).get("DellController") or {}
        sc = (st.get("StorageControllers") or [{}])[0]
        names = {_id(d): d.get("Name") or d.get("Id") for d in drives}
        out.append({
            "name": st.get("Name") or st.get("Id"),
            "model": sc.get("Model"),
            "firmware": dc.get("ControllerFirmwareVersion") or sc.get("FirmwareVersion"),
            "mode": dc.get("CurrentControllerMode"),
            "cache_mb": dc.get("CacheSizeInMB"),
            "health": _health(st) or dc.get("RollupStatus"),
            "volumes": [{
                "name": v.get("DisplayName") or v.get("Name") or v.get("Id"),
                "raid": v.get("RAIDType") or v.get("VolumeType"),
                "capacity_gb": round((v.get("CapacityBytes") or 0) / GiB, 1) or None,
                "health": _health(v),
                "drives": [names.get(_id(x), _id(x).rsplit("/", 1)[-1]) for x in (v.get("Links") or {}).get("Drives", [])],
            } for v in vols],
            "drives": [{
                "name": d.get("Name") or d.get("Id"),
                "model": d.get("Model"), "manufacturer": d.get("Manufacturer"),
                "serial": d.get("SerialNumber"),
                "media": d.get("MediaType"), "protocol": d.get("Protocol"),
                "capacity_gb": round((d.get("CapacityBytes") or 0) / GiB, 1) or None,
                "speed_gbs": d.get("NegotiatedSpeedGbs") or d.get("CapableSpeedGbs"),
                "life_left": d.get("PredictedMediaLifeLeftPercent"),
                "role": d.get("HotspareType") if d.get("HotspareType") not in (None, "None") else None,
                "failure_predicted": d.get("FailurePredicted"),
                "health": _health(d),
            } for d in drives],
        })
    return out


def _hpe_smart_storage(f, sysd):
    path = sysd["@odata.id"].rstrip("/") + "/SmartStorage/ArrayControllers"
    out = []
    for c in f.members(path):
        if not c:
            continue
        links = c.get("Links") or {}
        drives = [d for d in f.members(_id(links.get("PhysicalDrives"))) if d]
        lds = [v for v in f.members(_id(links.get("LogicalDrives"))) if v]
        loc = {_id(d): d.get("Location") for d in drives}
        ld_drives = f.many([_id((v.get("Links") or {}).get("DataDrives")) for v in lds])
        vols = []
        for v, dd in zip(lds, ld_drives):
            vols.append({
                "name": v.get("LogicalDriveName") or f'Logical Drive {v.get("LogicalDriveNumber")}',
                "raid": "RAID" + str(v["Raid"]) if v.get("Raid") is not None else None,
                "capacity_gb": round((v.get("CapacityMiB") or 0) / 1024, 1) or None,
                "health": _health(v),
                "drives": [loc.get(_id(m), _id(m).rstrip("/").rsplit("/", 1)[-1]) for m in (dd or {}).get("Members", [])],
            })
        out.append({
            "name": c.get("Model") or c.get("Name"),
            "model": c.get("Model"),
            "firmware": ((c.get("FirmwareVersion") or {}).get("Current") or {}).get("VersionString"),
            "mode": c.get("CurrentOperatingMode"),
            "location": c.get("Location"),
            "health": _health(c),
            "volumes": vols,
            "drives": [{
                "name": d.get("Location"),
                "model": d.get("Model"), "serial": d.get("SerialNumber"),
                "media": d.get("MediaType"), "protocol": d.get("InterfaceType"),
                "capacity_gb": round((d.get("CapacityMiB") or 0) / 1024, 1) or None,
                "speed_gbs": (d.get("InterfaceSpeedMbps") or 0) / 1000 or None,
                "life_left": (100 - d["SSDEnduranceUtilizationPercentage"]) if d.get("SSDEnduranceUtilizationPercentage") is not None else None,
                "role": d.get("DiskDriveUse"),
                "temp_c": d.get("CurrentTemperatureCelsius"),
                "power_on_hours": d.get("PowerOnHours"),
                "health": _health(d),
            } for d in drives],
        })
    return out


# ---------------- network ----------------

def _std_network(f, sysd, chassis, pcie_names):
    # Dell: the per-port records can repeat a port number / MAC; the system's Ethernet interfaces
    # (Id NIC.Slot.4-2 or NIC.Integrated.1-1-1, i.e. port Id + optional partition) are reliable
    eth = {e.get("Id"): e for e in f.members(_id(sysd.get("EthernetInterfaces"))) if e}

    def mac_of(pid, fallback):
        e = eth.get(pid) or eth.get(f"{pid}-1")
        return (e or {}).get("PermanentMACAddress") or (e or {}).get("MACAddress") or fallback

    out = []
    for a in f.members(_id(chassis.get("NetworkAdapters"))):
        if not a:
            continue
        ports = [p for p in f.members(_id(a.get("NetworkPorts")) or _id(a.get("Ports"))) if p]
        ctl = (a.get("Controllers") or [{}])[0]
        loc = ((ctl.get("Location") or {}).get("PartLocation") or {}).get("ServiceLabel")
        pname, pslot, pfw, phealth = pcie_names.get(a.get("Id")) or (None, None, None, None)
        aid = a.get("Id") or ""

        def num(p):
            pid = p.get("Id") or ""
            return pid[len(aid) + 1:] if aid and pid.startswith(aid + "-") else (p.get("PhysicalPortNumber") or pid)
        out.append({
            "name": pname or a.get("Model") or a.get("Name"), "id": aid or None, "manufacturer": a.get("Manufacturer"),
            "location": loc or pslot or aid,
            "firmware": _s(ctl.get("FirmwarePackageVersion")) or _s(pfw),
            "health": _health(a) or phealth,
            "ports": [{
                "port": num(p),
                "type": p.get("ActiveLinkTechnology"),
                "mac": mac_of(p.get("Id"), (p.get("AssociatedNetworkAddresses") or [None])[0]),
                "link": p.get("LinkStatus"),
                "speed_mbps": p.get("CurrentLinkSpeedMbps") or None,
            } for p in sorted(ports, key=lambda p: (len(str(num(p))), str(num(p))))],
        })
    return out


def _hpe_network(f, sysd):
    out = []
    base = sysd["@odata.id"].rstrip("/")
    for a in f.members(base + "/BaseNetworkAdapters") or f.members(base + "/NetworkAdapters"):   # the latter: iLO 4
        if not a:
            continue
        ports = [{
            "port": ((p.get("Oem") or {}).get("Hpe") or {}).get("PortNumber", i + 1),
            "type": "Ethernet", "mac": (p.get("MacAddress") or "").upper() or None,
            "link": p.get("LinkStatus"), "speed_mbps": p.get("SpeedMbps") or None,
        } for i, p in enumerate(a.get("PhysicalPorts") or [])]
        ports += [{"port": p.get("PortNumber"), "type": "FibreChannel", "mac": (p.get("WWPN") or "").upper() or None,
                   "link": None, "speed_mbps": None} for p in a.get("FcPorts") or []]
        out.append({
            "name": a.get("Name"), "id": a.get("StructuredName"), "location": a.get("Location"),
            "firmware": ((a.get("Firmware") or {}).get("Current") or {}).get("VersionString"),
            "part_number": a.get("PartNumber"), "serial": a.get("SerialNumber"),
            "health": _health(a), "ports": ports,
        })
    return out


# ---------------- PCIe ----------------

def _std_pcie(f, sysd, chassis):
    devs = [d for d in f.members(_id(chassis.get("PCIeDevices"))) if d] or \
           [d for d in f.many([_id(x) for x in sysd.get("PCIeDevices") or []]) if d]
    # Dell: map NIC adapter ids (NIC.Slot.4) to the PCIe device name through the PCIe functions
    funcs = [x for x in f.many([_id(x) for x in sysd.get("PCIeFunctions") or []]) if x]
    by_dev = {_id(d): d for d in devs}
    adapter_names = {}
    for fn in funcs:
        fq = (((fn.get("Oem") or {}).get("Dell") or {}).get("DellPCIeFunction") or {}).get("Id") or ""
        dev = by_dev.get(_id((fn.get("Links") or {}).get("PCIeDevice")))
        if dev and "." in fq:
            pl = ((dev.get("Slot") or {}).get("Location") or {}).get("PartLocation") or {}
            slot = f'{pl.get("LocationType", "Slot")} {pl["LocationOrdinalValue"]}' if pl.get("LocationOrdinalValue") is not None else None
            # NIC.Integrated.1-1-1 -> NIC.Integrated.1
            adapter_names[fq.split("-")[0]] = (dev.get("Model") or dev.get("Name"), slot, dev.get("FirmwareVersion"), _health(dev))
    out = []
    for d in devs:
        slot = d.get("Slot") or {}
        pl = (slot.get("Location") or {}).get("PartLocation") or {}
        iface = d.get("PCIeInterface") or {}
        out.append({
            "name": d.get("Name"), "model": d.get("Model"), "manufacturer": d.get("Manufacturer"),
            "type": d.get("DeviceType"),
            "slot": f'{pl.get("LocationType", "Slot")} {pl["LocationOrdinalValue"]}' if pl.get("LocationOrdinalValue") is not None else None,
            "link": " x".join(str(x) for x in (iface.get("PCIeType"), iface.get("LanesInUse")) if x) or None,
            "firmware": _s(d.get("FirmwareVersion")), "serial": _s(d.get("SerialNumber")), "part_number": _s(d.get("PartNumber")),
            "health": _health(d),
        })
    out.sort(key=lambda x: (x["slot"] is None, x["slot"] or "", x["name"] or ""))
    return out, adapter_names


def _hpe_pcie(f, sysd, chassis):
    fw = {}
    for d in f.members(_id(chassis.get("PCIeDevices"))):
        if d:
            fw[d.get("Name")] = d
    seen, out = set(), []
    for d in f.members(sysd["@odata.id"].rstrip("/") + "/PCIDevices"):
        if not d:
            continue
        slot = d.get("LocationString") or d.get("DeviceLocation")   # the latter: iLO 4
        key = (d.get("Name"), slot)
        if key in seen:
            continue
        seen.add(key)
        c = fw.get(d.get("Name")) or {}
        out.append({
            "name": d.get("Name"), "type": d.get("DeviceType"), "slot": slot,
            "id": d.get("StructuredName"), "firmware": c.get("FirmwareVersion"),
            "health": _health(c),
        })
    return out


def inventory(rf):
    rf.login()
    sysd = rf._req("GET", rf.system_path())
    oem = sysd.get("Oem") or {}
    ilo4 = rf.is_ilo4(sysd)
    with ThreadPoolExecutor(ILO4_PARALLEL if ilo4 else 8) as pool:
        f = _Fetch(rf, pool, ilo4)
        chassis = f.one(_id(((sysd.get("Links") or {}).get("Chassis") or [{}])[0])) or {}
        errors = []
        try:
            if "Hpe" in oem:
                pcie = _hpe_pcie(f, sysd, chassis)
                names = {}
            else:
                pcie, names = _std_pcie(f, sysd, chassis)
        except Exception as e:   # one broken section must not hide the others
            pcie, names = [], {}
            errors.append(f"PCIe: {e}")
        try:
            storage = _std_storage(f, sysd)
            if not storage and "Hpe" in oem:
                storage = _hpe_smart_storage(f, sysd)
        except Exception as e:
            storage = []
            errors.append(f"storage: {e}")
        try:
            network = _hpe_network(f, sysd) if "Hpe" in oem else []
            if not network:
                network = _std_network(f, sysd, chassis, names)
        except Exception as e:
            network = []
            errors.append(f"network: {e}")
    if f.failed:
        errors.append(f"incomplete: the BMC did not answer {len(f.failed)} of the requests, try Refresh")
    return {"storage": storage, "network": network, "pcie": pcie, "errors": errors}
