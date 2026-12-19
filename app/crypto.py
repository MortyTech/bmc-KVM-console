import os
from pathlib import Path
from cryptography.fernet import Fernet

DATA_DIR = Path(os.environ.get("DATA_DIR", "data"))


def _key() -> bytes:
    env = os.environ.get("BMC_SECRET_KEY")
    if env:
        return env.encode()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    p = DATA_DIR / "secret.key"
    if not p.exists():
        p.write_bytes(Fernet.generate_key())
        p.chmod(0o600)
    return p.read_bytes()


_f = Fernet(_key())


def encrypt(s: str) -> str:
    return _f.encrypt(s.encode()).decode()


def decrypt(s: str) -> str:
    return _f.decrypt(s.encode()).decode()
