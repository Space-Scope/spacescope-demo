"""Serve the Kepler transit demo on loopback."""
import argparse
from dataclasses import asdict
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Lock
from urllib.parse import parse_qs, urlsplit

import numpy as np

from bls import (
    DURATIONS_HOURS, PERIOD_RANGE_DAYS, PRODUCT_HASHES, ROOT, TARGETS,
    add_noise, detect, download, folded_days, load_fits, remove_gap, timing_error_minutes,
)

COMPUTE = Lock()


@lru_cache(maxsize=len(TARGETS))
def load(target):
    kic = TARGETS[target]
    return load_fits(download(kic, ROOT / "data" / "raw"), kic)


def spectrum_display(period, power):
    """Retain the maximum in each display bucket, preserving narrow peaks."""
    indices = [
        int(chunk[np.argmax(power[chunk])])
        for chunk in np.array_split(np.arange(len(period)), min(1600, len(period)))
    ]
    return [np.round(period[indices], 6).tolist(), np.round(power[indices], 5).tolist()]


REFERENCES = json.loads((ROOT / "data/references.json").read_text())


def settings(target):
    kic = TARGETS[target]
    reference = REFERENCES[str(kic)]
    cycle = {"kepler-8": 76, "koi-1678": 82}[target]
    return {
        "experiment": "kepler-lab-v2",
        "target": target,
        "sha256": PRODUCT_HASHES[kic],
        "reference": reference,
        "center_bkjd": reference["epoch_bkjd"] + cycle * reference["period_days"],
        "period_days": list(PERIOD_RANGE_DAYS),
        "durations_hours": list(DURATIONS_HOURS),
    }


def prepare_curve(position, count, target="kepler-8", seed=42):
    config = settings(target)
    reference = config["reference"]
    period = reference["period_days"]
    event = config["center_bkjd"]
    original = load(target)
    if position == "noise":
        return add_noise(original, count, seed), []
    if position in ("transit", "between"):
        center = event if position == "transit" else event + period / 2
        return remove_gap(original, center, count)
    return original, []


def calculate(position, count, target="kepler-8", seed=42):
    curve, removed = prepare_curve(position, count, target, seed)
    candidate, spectrum, model = detect(curve)
    config = settings(target)
    reference = config["reference"]
    period = reference["period_days"]
    event = config["center_bkjd"]
    original = load(target)
    offset = timing_error_minutes(candidate, reference, original.time_bkjd)
    phase = folded_days(curve.time_bkjd, period, event)
    inside = abs(phase) <= reference["duration_hours"] / 48
    events = np.rint((curve.time_bkjd[inside] - event) / period)
    return {
        "position": position, "count": count, "seed": seed,
        "removed": removed,
        "events": len(np.unique(events)), "inTransit": int(inside.sum()),
        "candidate": asdict(candidate),
        "offset": offset,
        "spectrum": spectrum_display(spectrum.period, spectrum.power),
        "time": curve.time_bkjd.tolist(),
        "flux": (curve.flux * 100).tolist(),
        "hours": (24 * folded_days(curve.time_bkjd, candidate.period_days, candidate.epoch_bkjd)).tolist(),
        "model": (model * 100).tolist(),
    }


class Handler(BaseHTTPRequestHandler):
    def send(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def json(self, data, status=200):
        self.send(json.dumps(data, allow_nan=False).encode(), "application/json", status)

    def local_request(self):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        return self.headers.get("Host") in hosts and self.headers.get("Origin") in (
            None, *(f"http://{host}" for host in hosts)
        )

    def do_GET(self):
        if not self.local_request():
            return self.send_error(403)
        url = urlsplit(self.path)
        if url.path == "/":
            return self.send((ROOT / "web/index.html").read_bytes(), "text/html; charset=utf-8")
        if url.path in ("/app.js", "/style.css"):
            mime = "text/javascript" if url.path.endswith(".js") else "text/css"
            return self.send((ROOT / "web" / url.path[1:]).read_bytes(), mime)
        if url.path not in ("/run", "/preview"):
            return self.send_error(404)
        try:
            query = parse_qs(url.query)
            target = query.get("target", ["kepler-8"])[0]
            config = settings(target)
            if url.path == "/preview":
                curve = load(target)
                return self.json({"settings": config, "time": curve.time_bkjd.tolist(),
                                  "flux": (curve.flux * 100).tolist()})
            seed = int(query.get("seed", ["42"])[0])
            if not 0 <= seed <= 2**32 - 1:
                raise ValueError("Invalid seed.")
            position = query["position"][0]
            count = int(query["count"][0])
            if position == "noise":
                if not 1 <= count <= 100000:
                    raise ValueError("Invalid noise amplitude.")
            elif (position, count) != ("original", 0):
                if position not in ("transit", "between") or not 1 <= count <= 20:
                    raise ValueError("Invalid gap settings.")
            with COMPUTE:
                result = calculate(position, count, target, seed)
            self.json({"settings": config, "run": result})
        except (ValueError, KeyError, OSError) as exc:
            self.json({"error": str(exc)}, 422)

    def do_POST(self):
        self.send_error(405)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"SpaceScope demo: http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()
