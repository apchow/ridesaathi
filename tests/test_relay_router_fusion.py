import numpy as np

from ridesaathi.fusion import Hub
from ridesaathi.relay.sim import RelayParams, simulate, summarise
from ridesaathi.routing.router import choose


def test_relay_improves_with_adoption():
    lo = summarise(simulate(RelayParams(adoption=0.005), n=4000))
    hi = summarise(simulate(RelayParams(adoption=0.05), n=4000))
    assert hi["within_30_min"] > lo["within_30_min"]


def test_relay_zero_adoption_never_delivers():
    t = simulate(RelayParams(adoption=0.0), n=500)
    assert np.all(np.isinf(t))


def test_router_prefers_trauma_centre_for_high_severity():
    r = choose(12.93, 79.20, "high")
    assert r["hospital_id"] in ("H3", "H4", "H5")
    assert r["extra_min_vs_nearest"] <= 20


def test_hub_cancel_and_sos_paths():
    h = Hub()
    h.on_motion(0, 0.9, "high")
    h.on_rider_response(5)
    assert h.state == "RIDING"
    h.on_motion(10, 0.9, "high")
    h.tick(31, has_signal=True, location=(0, 0))
    assert h.state == "SENT"


def test_hub_ignores_low_probability():
    h = Hub()
    h.on_motion(0, 0.2, "moderate")
    assert h.state == "RIDING"
