"""Vet a BLS candidate with exovetter, using the BLS and catalog ephemerides."""
import argparse
from dataclasses import asdict
from functools import lru_cache
from http.server import ThreadingHTTPServer
from importlib.metadata import version
import json
from urllib.parse import parse_qs, urlsplit

import numpy as np
from exovetter.modshift import compute_modshift_metrics
from exovetter.odd_even import calc_odd_even
from exovetter.transit_coverage import calc_coverage

import server
from bls import ROOT, TARGETS, detect, folded_days

ODD_EVEN_SIGMA = 3
SECONDARY_SIGMA = 5
TREND_WINDOW_DAYS = 1.0
MIN_COVERAGE = 0.8
MIN_EVENTS = 3  # per parity


def event_depths(time, flux, period, epoch, duration):
    """Median depth of each transit against its own local baseline."""
    phase = folded_days(time, period, epoch)
    cycle = np.rint((time - epoch) / period).astype(int)
    core = abs(phase) < duration / 4
    local = (abs(phase) > duration) & (abs(phase) < 3 * duration)
    events = []
    for n in np.unique(cycle):
        inside, outside = core & (cycle == n), local & (cycle == n)
        if inside.sum() >= 2 and outside.sum() >= 4:
            events.append((int(n), float(np.median(flux[outside]) - np.median(flux[inside])) * 1e6))
    return events


def odd_even(time, flux, period, epoch, duration):
    events = event_depths(time, flux, period, epoch, duration)
    odd = np.array([d for n, d in events if n % 2])
    even = np.array([d for n, d in events if n % 2 == 0])
    # Flux is centered on zero because exovetter returns |median flux| as the depth.
    raw_sigma, raw_odd, raw_even = calc_odd_even(time, flux, period, epoch, duration, dur_frac=0.5)
    result = {
        "events": events, "odd_events": len(odd), "even_events": len(even),
        "exovetter": {"sigma": float(raw_sigma), "depths_ppm": [raw_even[0] * 1e6, raw_odd[0] * 1e6]},
    }
    if min(len(odd), len(even)) < MIN_EVENTS:
        return result | {"status": "insufficient", "reason": f"Needs {MIN_EVENTS} usable odd and even transits."}
    error = np.hypot(odd.std(ddof=1) / len(odd) ** 0.5, even.std(ddof=1) / len(even) ** 0.5)
    sigma = float(abs(odd.mean() - even.mean()) / error)
    flagged = sigma > ODD_EVEN_SIGMA
    return result | {
        "odd_ppm": float(odd.mean()), "even_ppm": float(even.mean()), "sigma": sigma,
        "status": "review" if flagged else "pass",
        "reason": "Alternating depths. Possible eclipsing binary at twice this period." if flagged
        else f"No difference above {ODD_EVEN_SIGMA * error:,.0f} ppm.",
    }


def detrend(time, flux, period, epoch, duration):
    """Subtract a sliding quadratic fitted outside the transits, so starspots do not hide a second dip."""
    quiet = abs(folded_days(time, period, epoch)) > duration
    trend = np.zeros_like(flux)
    for i, t in enumerate(time):
        near = quiet & (abs(time - t) < TREND_WINDOW_DAYS / 2)
        if near.sum() >= 10:
            trend[i] = np.polynomial.Polynomial.fit(time[near] - t, flux[near], 2)(0)
    return flux - trend


def secondary(time, flux, period, epoch, duration):
    phase = folded_days(time, period, epoch)
    box = np.where(abs(phase) <= duration / 2, -1.0, 0.0)
    found, conv = compute_modshift_metrics(time, flux, box, period, epoch, duration * 24, show_plot=False)
    # exovetter 0.0.16 masks the scatter by bin index, not phase, so scale by the statistic's own spread.
    axis = np.linspace(0, period, len(conv), endpoint=False)
    quiet = np.ones(len(conv), dtype=bool)
    for key in ("pri", "sec"):
        quiet &= abs(folded_days(axis, period, axis[found[key]])) > 2 * duration
    center = np.median(conv[quiet])
    spread = 1.4826 * np.median(abs(conv[quiet] - center))
    score = (center - conv) / spread
    sigma, bump = float(score[found["sec"]]), float(-score[quiet].min())
    where = float(axis[found["sec"]])
    flagged = sigma > SECONDARY_SIGMA and sigma > bump
    main = np.median(flux[abs(phase) > duration]) - np.median(flux[abs(phase) < duration / 4])
    limit = SECONDARY_SIGMA * main * 1e6 / score[found["pri"]]
    return {
        "sigma": sigma, "primary_sigma": float(score[found["pri"]]), "bump_sigma": bump,
        "phase": where / period, "depth_ppm": float(limit * sigma / SECONDARY_SIGMA),
        "curve": [np.round(axis / period, 5).tolist(), np.round(score, 3).tolist()],
        "status": "review" if flagged else "pass",
        "reason": "A second dip stands out. Possible eclipse or planetary occultation." if flagged
        else f"No second dip above about {limit:,.0f} ppm.",
    }


def coverage(time, period, epoch, duration):
    fraction, histogram, _ = calc_coverage(time, period, epoch, duration * 24, ndur=2, nbins=10)
    enough = fraction >= MIN_COVERAGE
    return {
        "fraction": float(fraction), "histogram": histogram.tolist(),
        "status": "pass" if enough else "insufficient",
        "reason": "Observations cover the transit window." if enough else "Too much of the transit window is unobserved.",
    }


def vet(curve, period, epoch, duration):
    time, flux = curve.time_bkjd, curve.flux - 1
    # Count from the transit nearest mid-quarter so odd and even mean the same events in both passes.
    epoch += period * np.rint(((time[0] + time[-1]) / 2 - epoch) / period)
    # exovetter folds with fmod, so the epoch must precede the data. An even shift keeps parity.
    epoch -= 2 * period * np.ceil((epoch - time[0] + period) / (2 * period))
    signal = (time, flux, period, epoch, duration)
    odds = odd_even(*signal)
    flat = detrend(*signal)
    depths = [d for _, d in odds["events"]]
    return {
        "period_days": period, "epoch_bkjd": float(epoch), "duration_hours": duration * 24,
        "depth_ppm": float(np.mean(depths)) if depths else None,
        "phase": np.round(folded_days(time, period, epoch) / period, 5).tolist(),
        "flux_ppm": np.round(flat * 1e6, 1).tolist(),
        "checks": {
            "odd_even": odds, "secondary": secondary(time, flat, period, epoch, duration), "coverage": coverage(time, *signal[2:]),
            "centroid": {"status": "unavailable", "reason": "Needs Kepler target pixel files."},
        },
    }


@lru_cache(maxsize=16)
def report(target, position, count, seed):
    curve, removed = server.prepare_curve(position, count, target, seed)
    candidate, _, _ = detect(curve)
    settings = server.settings(target)
    reference = settings["reference"]
    # Both passes keep the BLS duration, so only the ephemeris differs.
    duration = candidate.duration_days
    return {
        "settings": settings,
        "run": {"position": position, "count": count, "seed": seed, "removed": removed},
        "candidate": asdict(candidate),
        "thresholds": {"odd_even_sigma": ODD_EVEN_SIGMA, "secondary_sigma": SECONDARY_SIGMA,
                       "trend_window_days": TREND_WINDOW_DAYS,
                       "coverage": MIN_COVERAGE, "events_per_parity": MIN_EVENTS},
        "versions": {name: version(name) for name in ("exovetter", "astropy", "numpy", "scipy")},
        "command": f"python vet.py {target} --position {position} --count {count} --seed {seed}",
        "passes": {
            "bls": vet(curve, candidate.period_days, candidate.epoch_bkjd, duration),
            "catalog": vet(curve, reference["period_days"], reference["epoch_bkjd"], duration),
        },
    }


def parse_run(position, count, seed):
    limits = {"original": (0, 0), "noise": (1, 100000), "transit": (1, 20), "between": (1, 20)}
    low, high = limits[position]
    if not low <= count <= high or not 0 <= seed < 2**32:
        raise ValueError("Invalid run settings.")
    return position, count, seed


class Handler(server.Handler):
    def do_GET(self):
        url = urlsplit(self.path)
        if url.path not in ("/", "/vet.js", "/vet"):
            return super().do_GET()
        if not self.local_request():
            return self.send_error(403)
        if url.path != "/vet":
            name, mime = ("vet.html", "text/html") if url.path == "/" else ("vet.js", "text/javascript")
            return self.send((ROOT / "web" / name).read_bytes(), mime + "; charset=utf-8")
        try:
            query = {key: values[0] for key, values in parse_qs(url.query).items()}
            run = parse_run(query["position"], int(query["count"]), int(query["seed"]))
            with server.COMPUTE:
                result = report(query["target"], *run)
            self.json(result)
        except (ValueError, KeyError, OSError) as exc:
            self.json({"error": str(exc)}, 422)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", nargs="?", choices=TARGETS, help="print a JSON report instead of serving")
    parser.add_argument("--position", default="original", choices=("original", "noise", "transit", "between"))
    parser.add_argument("--count", type=int, default=0)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--port", type=int, default=8768)
    args = parser.parse_args()
    if args.target:
        print(json.dumps(report(args.target, *parse_run(args.position, args.count, args.seed)), indent=2))
    else:
        with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as http:
            print(f"SpaceScope vetting: http://127.0.0.1:{http.server_port}/", flush=True)
            http.serve_forever()
