"""The current practice baseline: a spot gets fixed after it becomes an official
blackspot, which needs years of serious crashes on record.

MoRTH's working definition of a blackspot: a road stretch of about 500 m where
either 5 road crashes involving deaths or grievous injuries, or 10 deaths, took
place over the last 3 calendar years. We model only the first rule (5 serious
crashes in 3 years), which is the easier one to meet.

Each planted conflict point has an ASSUMED rate of serious crashes per year
(city.py: 0.4-1.6), plus a background rate for the rest of its 500 m stretch.
Crashes are Poisson. We ask: by the end of year 1, 2 and 3, what share of the
dangerous points has reached 5 serious crashes, and how many serious crashes
happened at them in the meantime? The answer depends entirely on the assumed
rates; the point is the shape, not the exact numbers.
"""
from __future__ import annotations

import numpy as np

THRESHOLD_CRASHES = 5
WINDOW_YEARS = 3
BACKGROUND_PER_YEAR = 0.3  # serious crashes per year on the rest of a 500 m urban stretch (assumption)


def simulate(rates_per_year, years=(1, 2, 3), runs: int = 20000, seed: int = 0) -> dict:
    rng = np.random.default_rng(seed)
    lam = np.asarray(rates_per_year, float) + BACKGROUND_PER_YEAR
    out = []
    # crashes per year per zone per run
    per_year = rng.poisson(lam[None, :, None], size=(runs, len(lam), max(years)))
    cum = per_year.cumsum(axis=2)
    zone_only = rng.binomial(per_year, (np.asarray(rates_per_year) / lam)[None, :, None]).cumsum(axis=2)
    for y in years:
        identified = cum[:, :, y - 1] >= THRESHOLD_CRASHES
        out.append({
            "year": y,
            "share_identified": round(float(identified.mean()), 3),
            "expected_serious_crashes_at_zones": round(float(zone_only[:, :, y - 1].sum(axis=1).mean()), 1),
        })
    p3 = (cum[:, :, WINDOW_YEARS - 1] >= THRESHOLD_CRASHES).mean(axis=0)
    return {"by_year": out, "p_identified_by_year3": [round(float(v), 3) for v in p3],
            "rule": f"{THRESHOLD_CRASHES} serious crashes within {WINDOW_YEARS} years on the ~500 m stretch",
            "background_per_year": BACKGROUND_PER_YEAR}
