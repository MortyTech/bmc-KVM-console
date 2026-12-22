import unittest

from app.health import clear_log, health
from app.redfish import Redfish, RedfishError

SYS = "/redfish/v1/Systems/1"
MGR = "/redfish/v1/Managers/1"


class FakeBmc:
    def __init__(self, pages):
        self.pages, self.posts = pages, []

    is_ilo4 = staticmethod(Redfish.is_ilo4)

    def login(self): pass
    def ilo_json(self, path): return self.pages[path]
    def system_path(self): return SYS
    def manager_path(self): return MGR

    def _req(self, method, path, **kw):
        if method == "POST":
            self.posts.append(path)
            return {}
        if path not in self.pages:
            raise RedfishError(f"HTTP 404: {path}")
        return self.pages[path]


def entry(i, sev, msg, time="2026-11-10T13:17:31-06:00", **hpe):
    return {"Id": str(i), "Created": time, "Severity": sev, "Message": msg, "Oem": {"Hpe": hpe} if hpe else {}}


def dell(health_, rollup, faults, sel):
    logs = MGR + "/LogServices"
    svc = lambda n: {"Entries": {"@odata.id": f"{logs}/{n}/Entries"}, "Actions": {"#LogService.ClearLog": {"target": f"{logs}/{n}/clear"}}}
    return FakeBmc({
        SYS: {"@odata.id": SYS, "Status": {"Health": health_}, "Links": {"Chassis": [{"@odata.id": "/c"}]},
              "Oem": {"Dell": {"DellSystem": {"PSRollupStatus": "OK", "SDCardRollupStatus": None, **rollup}}}},
        logs + "/Sel": svc("Sel"), logs + "/FaultList": svc("FaultList"),
        logs + "/Sel/Entries": {"Members": sel}, logs + "/FaultList/Entries": {"Members": faults},
        "/c/PCIeDevices?$expand=.": {"Members": [{"Id": "1-0", "Name": "X710", "Slot": {"Location": {"PartLocation": {"LocationOrdinalValue": 2}}}}]},
    })


def hpe(health_, agg, iml):
    log = SYS + "/LogServices/IML/"
    return FakeBmc({
        SYS: {"@odata.id": SYS + "/", "Status": {"Health": health_},
              "Oem": {"Hpe": {"AggregateHealthStatus": {k: {"Status": {"Health": v}} for k, v in agg.items()}}}},
        log: {"Entries": {"@odata.id": log + "Entries/"}}, log + "Entries/?$expand=.": {"Members": iml},
    })


PCI = "A fatal error was detected on a component at bus 1 device 0 function 0."
VOLUME = entry(1, "Critical", "Slot 1 Storage - Volume 1 status changed to failed", "2026-06-07T07:23:35Z",
               ClassDescription="Drive Array", Repaired=False, RecommendedAction="Replace failed drive")


class HealthTest(unittest.TestCase):
    def test_dell_fault_names_the_part_and_counts_repeats(self):
        h = health(dell("Critical", {"SELRollupStatus": "Error"}, [entry("Fault_1", "Critical", PCI)],
                        [entry(1, "Critical", PCI, "2026-04-28T08:36:42-05:00"), entry(2, "Critical", PCI)]))
        p, = h["problems"]
        self.assertEqual((p["component"], p["count"], p["first"]), ("Slot 2, X710", 2, "2026-04-28 08:36:42"))
        self.assertTrue(h["log_only"])
        self.assertEqual([e["id"] for e in h["events"]], ["2", "1"])

    def test_dell_bad_part_is_not_log_only(self):
        h = health(dell("Critical", {"PSRollupStatus": "Error", "SELRollupStatus": "Error"}, [entry("F", "Critical", "PSU 2 lost")], []))
        self.assertFalse(h["log_only"])

    def test_dell_without_faults_uses_log_then_parts(self):
        h = health(dell("Critical", {"SELRollupStatus": "Error"}, [], [entry(1, "OK", "fine"), entry(2, "Critical", "bad")]))
        self.assertEqual(h["problems"][0]["message"], "bad")
        h = health(dell("Warning", {"FanRollupStatus": "Degraded"}, [], []))
        self.assertEqual((h["problems"][0]["component"], h["problems"][0]["severity"]), ("Fans", "Warning"))

    def test_hpe_healthy_server_ignores_old_unrepaired_entries(self):
        h = health(hpe("OK", {"Storage": "OK"}, [VOLUME]))
        self.assertEqual((h["problems"], len(h["events"])), ([], 1))

    def test_hpe_explains_only_the_bad_part(self):
        h = health(hpe("Critical", {"Storage": "Critical", "Fans": "OK"}, [VOLUME]))
        self.assertEqual((h["problems"][0]["component"], h["problems"][0]["action"]), ("Storage", "Replace failed drive"))
        h = health(hpe("Warning", {"Storage": "OK", "Fans": "Warning"}, [VOLUME]))
        self.assertEqual((h["problems"][0]["component"], h["problems"][0]["message"]), ("Fans", None))

    def test_unknown_state_is_not_a_problem(self):
        h = health(hpe("OK", {"Network": "Unknown"}, []))
        self.assertEqual((h["problems"], h["parts"][0]["health"]), ([], "Unknown"))

    def test_ilo4_pages_and_summary(self):
        log = SYS + "/LogServices/IML/"
        page = lambda a, b: {"Items": [entry(i, "Critical", "Fan 3 failed" if i == 3 else f"m{i}", f"2026-01-0{i}T00:00:00Z", Repaired=False)
                                       for i in range(a, b)], "Members": [{}] * (b - a), "Members@odata.count": 5}
        b = FakeBmc({SYS: {"@odata.id": SYS + "/", "Status": {"Health": "Critical"}, "Oem": {"Hp": {}, "Hpe": {}}},
                     log: {"Entries": {"@odata.id": log + "Entries/"}}, log + "Entries/?$expand=.": page(1, 3),
                     log + "Entries/?page=2": page(3, 5), log + "Entries/?page=3": page(5, 6),
                     "/json/health_summary": {"fans_status": "OP_STATUS_FAILED", "cpu_status": "OP_STATUS_OK", "fans_redundancy": "NOT_REDUNDANT"}})
        h = health(b)
        self.assertEqual([e["id"] for e in h["events"]], ["5", "4", "3", "2", "1"])
        self.assertEqual((len(h["problems"]), h["problems"][0]["message"], h["parts"][0]["detail"]), (1, "Fan 3 failed", "Not redundant"))

    def test_unreadable_log_is_reported_not_hidden(self):
        b = dell("Critical", {"SELRollupStatus": "Error"}, [entry("F", "Critical", PCI)], [])
        del b.pages[MGR + "/LogServices/Sel/Entries"]
        h = health(b)
        self.assertEqual((len(h["problems"]), h["errors"][0][:9]), (1, "event log"))

    def test_clear_only_touches_the_event_log(self):
        b = dell("OK", {}, [], [])
        clear_log(b)
        self.assertEqual(b.posts, [MGR + "/LogServices/Sel/clear"])


if __name__ == "__main__":
    unittest.main()
