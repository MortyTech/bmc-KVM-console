"""Self-signed certificate for the console listeners (the iDRAC console app hardcodes wss://)."""
import datetime
import ipaddress
import os

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from .crypto import DATA_DIR


def ensure_cert(names: list[str]):
    # A certificate you provide (for example one signed by your own CA) wins over the generated one
    if os.environ.get("CONSOLE_TLS_CERT") and os.environ.get("CONSOLE_TLS_KEY"):
        return os.environ["CONSOLE_TLS_CERT"], os.environ["CONSOLE_TLS_KEY"]
    crt, key = DATA_DIR / "console.crt", DATA_DIR / "console.key"
    sans_file = DATA_DIR / "console.sans"
    want = ",".join(sorted(set(names)))
    if crt.exists() and key.exists() and sans_file.exists() and sans_file.read_text() == want:
        return str(crt), str(key)
    k = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "bmc-console")])
    alt = []
    for n in sorted(set(names)):
        try:
            alt.append(x509.IPAddress(ipaddress.ip_address(n)))
        except ValueError:
            alt.append(x509.DNSName(n))
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(k.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=3650))
            .add_extension(x509.SubjectAlternativeName(alt), critical=False)
            .sign(k, hashes.SHA256()))
    crt.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key.write_bytes(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                    serialization.NoEncryption()))
    key.chmod(0o600)
    sans_file.write_text(want)
    return str(crt), str(key)


def cert_names(bind_host: str):
    names = [n for n in os.environ.get("CONSOLE_CERT_NAMES", "").split(",") if n]
    if bind_host not in ("0.0.0.0", "::"):
        names.append(bind_host)
    else:
        names += local_ipv4()   # listening on every address: put all of this host's addresses in the cert
    return names or ["localhost"]


def local_ipv4():
    """IPv4 addresses of this host (the container runs with the host network), from /proc/net/fib_trie."""
    out, last = set(), None
    try:
        for line in open("/proc/net/fib_trie"):
            line = line.strip()
            if line.startswith("|-- "):
                last = line[4:]
            elif line.startswith("/32 host LOCAL") and last and not last.startswith("127."):
                out.add(last)
    except OSError:
        pass
    return sorted(out)
