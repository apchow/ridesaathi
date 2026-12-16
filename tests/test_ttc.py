from ridesaathi.hazard.ttc import run_frames, synthetic_track


def test_closing_car_alerts_once_under_two_seconds():
    alerts, _ = run_frames(synthetic_track("closing"))
    assert len(alerts) == 1 and alerts[0].ttc_s <= 2.0


def test_steady_and_next_lane_do_not_alert():
    assert run_frames(synthetic_track("steady"))[0] == []
    assert run_frames(synthetic_track("passing"))[0] == []


def test_low_confidence_pauses_instead_of_guessing():
    alerts, events = run_frames(synthetic_track("night"))
    assert alerts == []
    assert any(e["event"] == "camera_alerts_paused" for e in events)


def test_detections_csv_round_trip(tmp_path):
    from ridesaathi.hazard.ttc import load_detections_csv
    frames = synthetic_track("closing")
    p = tmp_path / "dets.csv"
    with open(p, "w") as f:
        f.write("t,track_id,x1,y1,x2,y2,score\n")
        for fr in frames:
            for d in fr:
                f.write(f"{d.t},{d.track_id},{d.x1},{d.y1},{d.x2},{d.y2},{d.score}\n")
    assert len(run_frames(load_detections_csv(p))[0]) == 1
