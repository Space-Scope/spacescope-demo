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

# SpaceScope · Candidate vetting

Check whether a dip found by BLS could come from something other than a planet, such as an eclipsing binary.

```sh
python -m pip install -r requirements-vetting.txt
python vet.py
```

Open [the vetting page](http://127.0.0.1:8768/), pick a run or **Open** a JSON saved in the Transit lab, then select **Vet candidate**. For a JSON report without the page, run `python vet.py koi-1678 --position noise --count 15000 --seed 42`.

Checks cover odd/even depths, a secondary dip and transit coverage, each with the BLS and the catalog ephemeris. Phase coverage and ModShift come from [exovetter](https://github.com/spacetelescope/exovetter) (BSD 3-Clause). ModShift expects a detrended curve, so a sliding one-day quadratic fitted outside the transits removes starspot variation first. Without it the variability of KOI-1678 hides its secondary eclipse. The flag depends on that window. With the 5σ threshold it appears for 1 to 1.5 days (5.9 to 8.2σ) and falls just below at 0.8 and 2 days (4.9 and 4.5σ), always at phase 0.5. Two exovetter 0.0.16 outputs are recalculated in `vet.py`. ModShift scatter is measured on the statistic itself because exovetter masks by bin index instead of phase. Odd/even significance uses the scatter between transits, and the original exovetter value stays in the report. ExoMiner was not used because it needs mission diagnostics that would have to be regenerated for every changed signal. Centroid checks need pixel files and are marked unavailable. Passing the checks does not confirm a planet.
