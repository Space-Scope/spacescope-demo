# SpaceScope · Transit detection

Run Box Least Squares on Kepler-8 or KOI-1678 and compare the results after adding white noise or gaps.

## Run locally

Use Python 3.13 and curl. From the repository root on macOS or Linux, run

```sh
python3.13 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python server.py
```

Open [the lab](http://127.0.0.1:8767/). Each target downloads once to `data/raw/` on first use. Select **Run BLS**, change a condition and run again. **Save** exports the experiment as JSON. **Open** replays it.

Data from [MAST Kepler DR25, Quarter 4](https://archive.stsci.edu/missions-and-data/kepler) and the [NASA Exoplanet Archive KOI catalog](https://exoplanetarchive.ipac.caltech.edu/docs/Kepler_KOI_docs.html).
