import json
import unittest

import httpx

from app.redfish import Redfish, RedfishError

S = "/redfish/v1/Systems/1/"
CD = "/redfish/v1/Managers/1/VirtualMedia/2/"


class Ilo4:
    """Answers like an iLO 4: redirects paths without a final slash, vendor data under Hp."""

    def __init__(self, power="On", inserted=False):
        self.log = []
        self.pages = {
            "/redfish/v1/Systems/": {"Members": [{"@odata.id": S}]},
            S: {"@odata.id": S, "Manufacturer": "HPE", "PowerState": power, "Oem": {"Hp": {}}},
            "/redfish/v1/Managers/": {"Members": [{"@odata.id": "/redfish/v1/Managers/1/"}]},
            "/redfish/v1/Managers/1/": {"NetworkProtocol": {"@odata.id": "/redfish/v1/Managers/1/NetworkService/"}},
            "/redfish/v1/Managers/1/NetworkService/": {"IPMI": {"ProtocolEnabled": True, "Port": 623}},
            "/redfish/v1/Managers/1/VirtualMedia/": {"Members": [{"@odata.id": CD}]},
            CD: {"@odata.id": CD, "MediaTypes": ["CD", "DVD"], "Inserted": inserted, "Oem": {"Hp": {}}},
        }

    def __call__(self, req):
        path = req.url.path
        self.log.append((req.method, path, json.loads(req.content) if req.content else None))
        if not path.endswith("/"):
            return httpx.Response(308, headers={"Location": f"https://evil.example{path}/"})
        if req.url.host != "bmc":
            raise AssertionError("credentials sent to another host")
        if req.method != "GET":
            return httpx.Response(200, json={})
        return httpx.Response(200, json=self.pages[path]) if path in self.pages else httpx.Response(404, json={})

    def changes(self):
        return [x for x in self.log if x[0] != "GET"]


def client(bmc, **kw):
    rf = Redfish("bmc", 443, "u", "p", **kw)
    rf.c = httpx.Client(transport=httpx.MockTransport(bmc))
    return rf


class Ilo4Test(unittest.TestCase):
    def test_redirect_is_learned_once_and_never_leaves_the_host(self):
        b = Ilo4()
        self.assertEqual((client(b).status()["brand"], client(b).status()["ilo4"]), ("HPE", True))
        b.log.clear()
        client(b, system_path=S).status()
        self.assertEqual([x[1] for x in b.log], [S])

    def test_power(self):
        for action, change in (("shutdown", (S + "Actions/ComputerSystem.Reset/", "PushPowerButton")),
                               ("cycle", (S + "Actions/Oem/Hp/ComputerSystemExt.SystemReset/", "ColdBoot")),
                               ("off", (S + "Actions/ComputerSystem.Reset/", "ForceOff"))):
            b = Ilo4()
            client(b).power(action)
            (_, path, body), = b.changes()
            self.assertEqual((path, body["ResetType"]), change)

    def test_shutdown_never_turns_a_stopped_server_on(self):
        b = Ilo4(power="Off")
        self.assertRaises(RedfishError, client(b).power, "shutdown")
        self.assertRaises(RedfishError, client(b).power, "restart")
        self.assertEqual(b.changes(), [])

    def test_ipmi_follows_the_link(self):
        self.assertEqual(client(Ilo4()).ipmi(), {"enabled": True, "port": 623})

    def test_media(self):
        b = Ilo4(inserted=True)
        client(b).insert_media("http://h/a.iso", True)
        act = CD + "Actions/Oem/Hp/HpiLOVirtualMedia."
        self.assertEqual(b.changes(), [("POST", act + "EjectVirtualMedia/", {}),
                                       ("POST", act + "InsertVirtualMedia/", {"Image": "http://h/a.iso"}),
                                       ("PATCH", CD, {"Oem": {"Hp": {"BootOnNextServerReset": True}}})])


if __name__ == "__main__":
    unittest.main()
