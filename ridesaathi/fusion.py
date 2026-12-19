"""The phone hub's decision loop: one state machine that joins the dashcam,
the phone's motion sensors, the helmet pod and the network.

States
  RIDING -> (crash probability >= threshold) -> CHECKING
  CHECKING: play "Are you okay?" in the helmet, 20 s to cancel by voice or button
  CHECKING -> (rider answers) -> CANCELLED -> RIDING
  CHECKING -> (no answer) -> SOS
  SOS: build the bundle (location, time, severity, 10 s clip id, suggested hospital)
       signal? send to emergency contacts + 108/112 gateway  -> SENT
       no signal? advertise over Bluetooth for passing app phones -> QUEUED_RELAY -> SENT
Camera alerts (vehicle closing ahead) run alongside in RIDING and never block SOS.

Everything here runs on the phone. Only the SOS uses the network.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .crash.model import THRESHOLD

CHECK_WINDOW_S = 20.0


@dataclass
class Event:
    t: float
    kind: str
    detail: dict = field(default_factory=dict)


@dataclass
class Hub:
    crash_threshold: float = THRESHOLD
    state: str = "RIDING"
    log: list[Event] = field(default_factory=list)
    _check_started: float | None = None

    def emit(self, t, kind, **detail):
        self.log.append(Event(round(t, 2), kind, detail))

    def on_camera_alert(self, t, ttc_s):
        if self.state == "RIDING":
            self.emit(t, "helmet_audio", prompt="vehicle_ahead", ttc_s=ttc_s)

    def on_camera_paused(self, t):
        self.emit(t, "helmet_audio", prompt="camera_paused")

    def on_motion(self, t, crash_prob, severity):
        if self.state != "RIDING":
            return
        self.emit(t, "motion_event", crash_prob=round(crash_prob, 3), severity=severity)
        if crash_prob >= self.crash_threshold:
            self.state = "CHECKING"
            self._check_started = t
            self._severity = severity
            self.emit(t, "helmet_audio", prompt="check", window_s=CHECK_WINDOW_S)

    def on_rider_response(self, t):
        if self.state == "CHECKING" and t - self._check_started <= CHECK_WINDOW_S:
            self.state = "RIDING"
            self.emit(t, "cancelled_by_rider")
            self.emit(t, "helmet_audio", prompt="cancelled")

    def tick(self, t, has_signal: bool, location: tuple[float, float], hospital: dict | None = None,
             relay_delay_min: float | None = None):
        if self.state == "CHECKING" and t - self._check_started > CHECK_WINDOW_S:
            self.state = "SOS"
            bundle = {"lat": location[0], "lon": location[1], "severity": self._severity,
                      "clip": "last_10s_dashcam.mp4", "suggested_hospital": hospital}
            self.emit(t, "sos_built", **bundle)
            self.emit(t, "helmet_audio", prompt="sos_sent")
            if has_signal:
                self.state = "SENT"
                self.emit(t, "sos_sent", route="mobile network")
            else:
                self.state = "QUEUED_RELAY"
                self.emit(t, "sos_queued_bluetooth_relay")
                if relay_delay_min is not None and relay_delay_min != float("inf"):
                    self.state = "SENT"
                    self.emit(t + relay_delay_min * 60, "sos_sent", route="relayed by a passing app phone",
                              relay_delay_min=round(relay_delay_min, 1))
                else:
                    self.emit(t, "relay_not_delivered_within_horizon")
