"""Kepler data access, controlled perturbations and blind BLS detection."""
from __future__ import annotations

import hashlib
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.timeseries import BoxLeastSquares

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


@dataclass(frozen=True)
class LightCurve:
    time_bkjd: np.ndarray
    flux: np.ndarray
    flux_error: np.ndarray
    raw_rows: int


@dataclass(frozen=True)
class Candidate:
    period_days: float
    epoch_bkjd: float
    duration_days: float
    depth_ppm: float
    depth_snr: float
    log_likelihood_gain: float
    sampled_transits: int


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


def load_fits(path: Path, kic: int) -> LightCurve:
    if hashlib.sha256(path.read_bytes()).hexdigest() != PRODUCT_HASHES[kic]:
        raise ValueError(f"{path.name}: bytes differ from the pinned archive copy.")
    # The archive copies have stale CHECKSUM cards in the extensions.
    # The pinned SHA-256 above verifies the bytes before reading the metadata.
    with fits.open(path) as hdus:
        primary = hdus[0].header
        identity = tuple(primary[key] for key in ("KEPLERID", "QUARTER", "DATA_REL", "OBSMODE"))
        if identity != (kic, QUARTER, RELEASE, "long cadence"):
            raise ValueError(f"{path.name}: unexpected Kepler product metadata {identity}")
        lightcurve = hdus["LIGHTCURVE"]
        header = lightcurve.header
        if (header["BJDREFI"], header["BJDREFF"], header["TIMESYS"], header["TIMEUNIT"]) != (
            BJD_ZERO, 0.0, "TDB", "d"
        ):
            raise ValueError(f"{path.name}: expected BKJD (BJD_TDB − {BJD_ZERO})")
        table = lightcurve.data
        time = np.asarray(table["TIME"], dtype=float)
        flux = np.asarray(table["PDCSAP_FLUX"], dtype=float)
        error = np.asarray(table["PDCSAP_FLUX_ERR"], dtype=float)
        good = np.isfinite(time) & np.isfinite(flux) & np.isfinite(error)
        good &= (error > 0) & (table["SAP_QUALITY"] == 0)
        raw_rows = len(table)

    time, flux, error = time[good], flux[good], error[good]
    if len(time) < 100 or np.any(np.diff(time) <= 0):
        raise ValueError("Expected at least 100 valid samples with strictly increasing times.")
    scale = np.median(flux)
    if scale <= 0:
        raise ValueError("Expected positive median PDCSAP flux.")
    return LightCurve(time, flux / scale, error / scale, raw_rows)


def add_noise(curve: LightCurve, ppm: int, seed: int) -> LightCurve:
    """Keep the original demo's white-noise stream for saved experiments."""
    rng = np.random.default_rng(np.random.SeedSequence(seed).spawn(1)[0])
    flux = curve.flux + rng.standard_normal(len(curve.flux)) * ppm * 1e-6
    error = np.hypot(curve.flux_error, ppm * 1e-6)
    return LightCurve(curve.time_bkjd, flux, error, curve.raw_rows)


def remove_gap(curve: LightCurve, center: float, count: int) -> tuple[LightCurve, list[int]]:
    """Remove the nearest retained samples without shifting timestamps."""
    keep = np.ones(len(curve.time_bkjd), dtype=bool)
    keep[np.argsort(abs(curve.time_bkjd - center))[:count]] = False
    masked = LightCurve(curve.time_bkjd[keep], curve.flux[keep], curve.flux_error[keep], curve.raw_rows)
    return masked, np.flatnonzero(~keep).tolist()


def detect(curve: LightCurve):
    """Fit the same predeclared search grid independently in each arm."""
    time = curve.time_bkjd - curve.time_bkjd[0]
    search = BoxLeastSquares(time, curve.flux, curve.flux_error)
    periodogram = search.autopower(
        np.array(DURATIONS_HOURS) / 24,
        objective="likelihood",
        minimum_period=PERIOD_RANGE_DAYS[0],
        maximum_period=PERIOD_RANGE_DAYS[1],
    )
    best = int(np.nanargmax(periodogram.power))
    period = float(periodogram.period[best])
    epoch = float(periodogram.transit_time[best])
    duration = float(periodogram.duration[best])
    stats = search.compute_stats(period, duration, epoch)
    model = search.model(time, period, duration, epoch)
    candidate = Candidate(
        period, float(epoch + curve.time_bkjd[0]), duration,
        float(periodogram.depth[best] * 1e6),
        float(periodogram.depth_snr[best]),
        float(periodogram.power[best]),
        int(np.count_nonzero(stats["per_transit_count"])),
    )
    return candidate, periodogram, model


def folded_days(time: np.ndarray, period: float, epoch: float) -> np.ndarray:
    return (time - epoch + period / 2) % period - period / 2


def timing_error_minutes(candidate: Candidate, reference: dict, time: np.ndarray) -> float:
    """Compare only after the search is complete."""
    expected_period = reference["period_days"]
    expected_epoch = reference["epoch_bkjd"]
    midpoint = (time[0] + time[-1]) / 2
    reference_event = expected_epoch + round((midpoint - expected_epoch) / expected_period) * expected_period
    offset = float(folded_days(reference_event, candidate.period_days, candidate.epoch_bkjd))
    return abs(offset) * 1440
