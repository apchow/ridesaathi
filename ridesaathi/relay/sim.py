"""Store-and-forward SOS relay in mobile dead zones: a Monte Carlo model.

Setting: a crash happens inside a stretch of highway with no mobile signal. The
victim's phone keeps advertising the SOS bundle over Bluetooth Low Energy. Any
passing vehicle whose rider or driver has the app picks it up and hands it to the
network as soon as that phone gets signal again.

Delivery time = wait for the first successful pick-up
             + time for the carrier to drive out of the dead zone.

Assumptions (all of them are knobs, and all are guesses until field-tested):
  * traffic is Poisson, q vehicles/hour in each direction,
  * a share p of vehicles carry the app (adoption),
  * a single pass hands over the small bundle (~2 kB) with probability 0.7
    (BLE range ~30-60 m, a few seconds of contact at highway speed),
  * carriers drive at 50 km/h and post the SOS the moment they reach signal,
  * dead zones are 2-12 km long and the crash is anywhere inside one.
These numbers are NOT measured. The point is the shape: how delivery time falls
with adoption and traffic, and where relay stops helping (very low traffic).

Run: python -m ridesaathi.relay.sim   (writes outputs/relay_sweep.json and .png)
"""
from __future__ import annotations

import json
from dataclasses import dataclass, asdict
from pathlib import Path

import numpy as np


@dataclass
class RelayParams:
    traffic_vph: float = 300.0  # each direction
    adoption: float = 0.02
    p_handover: float = 0.7
    carrier_kmh: float = 50.0
    zone_km: tuple[float, float] = (2.0, 12.0)
    horizon_min: float = 180.0  # give up after 3 h (the honest failure case)


def simulate(params: RelayParams, n: int = 20000, seed: int = 0) -> np.ndarray:
    """Return delivery times in minutes (np.inf where not delivered within the horizon)."""
    rng = np.random.default_rng(seed)
    L = rng.uniform(*params.zone_km, n)
    x = rng.uniform(0, 1, n) * L  # crash position, km from the zone's west edge
    rate_per_dir = params.traffic_vph * params.adoption * params.p_handover / 60.0  # per minute
    # first successful pick-up in each direction
    t_east = rng.exponential(1 / rate_per_dir, n) if rate_per_dir > 0 else np.full(n, np.inf)
    t_west = rng.exponential(1 / rate_per_dir, n) if rate_per_dir > 0 else np.full(n, np.inf)
    v = params.carrier_kmh / 60.0  # km per minute
    d_east = (L - x) / v + t_east  # eastbound carrier exits at the east edge
    d_west = x / v + t_west
    t = np.minimum(d_east, d_west)
    t[t > params.horizon_min] = np.inf
    return t


def summarise(t: np.ndarray) -> dict:
    ok = np.isfinite(t)
    return {
        "delivered_within_horizon": float(ok.mean()),
        "within_10_min": float((t <= 10).mean()),
        "within_30_min": float((t <= 30).mean()),
        "within_60_min": float((t <= 60).mean()),
        "median_min": float(np.median(t[ok])) if ok.any() else None,
        "p90_min": float(np.percentile(t[ok], 90)) if ok.any() else None,
    }


def sweep(adoptions=(0.005, 0.01, 0.02, 0.05, 0.10), traffic=(60, 300, 1000), seed: int = 0) -> list[dict]:
    rows = []
    for q in traffic:
        for a in adoptions:
            p = RelayParams(traffic_vph=q, adoption=a)
            rows.append({"traffic_vph": q, "adoption": a, **summarise(simulate(p, seed=seed))})
    return rows


def main(out_dir: str = "outputs") -> list[dict]:
    rows = sweep()
    out = Path(out_dir)
    out.mkdir(exist_ok=True)
    (out / "relay_sweep.json").write_text(json.dumps({"params": asdict(RelayParams()), "rows": rows}, indent=2))
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(6.4, 4))
        for q in sorted({r["traffic_vph"] for r in rows}):
            rr = [r for r in rows if r["traffic_vph"] == q]
            ax.plot([r["adoption"] * 100 for r in rr], [r["within_30_min"] * 100 for r in rr], marker="o",
                    label=f"{q} vehicles/h each way")
        ax.set_xlabel("Share of passing vehicles with the app (%)")
        ax.set_ylabel("SOS delivered within 30 min (%)")
        ax.set_title("Dead-zone relay (simulated, assumptions in relay/sim.py)")
        ax.set_ylim(0, 100)
        ax.grid(alpha=0.3)
        ax.legend()
        fig.tight_layout()
        fig.savefig(out / "relay_sweep.png", dpi=150)
    except ImportError:
        pass
    print(f"{'veh/h':>6} {'adopt':>6} {'<=10m':>6} {'<=30m':>6} {'<=60m':>6} {'median':>7}")
    for r in rows:
        med = f"{r['median_min']:.1f}" if r["median_min"] is not None else "-"
        print(f"{r['traffic_vph']:>6} {r['adoption']*100:>5.1f}% {r['within_10_min']*100:>5.0f}% "
              f"{r['within_30_min']*100:>5.0f}% {r['within_60_min']*100:>5.0f}% {med:>7}")
    return rows


if __name__ == "__main__":
    main()
