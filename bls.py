"""Kepler data access, controlled perturbations and blind BLS detection."""
from __future__ import annotations

import hashlib
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TARGETS = {"kepler-8": 6922244, "koi-1678": 5527172}
PRODUCT_HASHES = {
    6922244: "3dd9096da2753b01a1bbc2bd97b58da7526f4b98ea06c07b83c67d70abfe0224",
    5527172: "a734a01a38f988ff6a82b81edf21ad250a051ecc2e3a85c741edb710b9c32901",
}
QUARTER = 4
RELEASE = 25
BJD_ZERO = 2454833
PERIOD_RANGE_DAYS = (0.75, 8.0)
DURATIONS_HOURS = (1.5, 2, 3, 4, 6)
MAX_FITS_BYTES = 2_000_000


def archive_product(kic: int) -> tuple[str, str]:
    padded = f"{kic:09d}"
    name = f"kplr{padded}-2010078095331_llc.fits"
    url = f"https://stpubdata.s3.amazonaws.com/kepler/public/lightcurves/{padded[:4]}/{padded}/{name}"
    return name, url


def download(kic: int, cache: Path) -> Path:
    name, url = archive_product(kic)
    path = cache / name
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".fits", delete=False) as file:
        pending = Path(file.name)
    try:
        # Use the system curl's trust configuration on macOS and Linux.
        completed = subprocess.run(
            ["curl", "--fail", "--silent", "--show-error", "--proto", "=https",
             "--max-time", "30", "--max-filesize", str(MAX_FITS_BYTES),
             "--output", str(pending), url],
            capture_output=True, text=True, check=False,
        )
        if completed.returncode:
            raise OSError(f"{name}: {completed.stderr.strip()}")
        if hashlib.sha256(pending.read_bytes()).hexdigest() != PRODUCT_HASHES[kic]:
            raise ValueError(f"{name}: unexpected archive file.")
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
    return path
