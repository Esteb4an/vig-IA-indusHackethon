"""Colour check that overrules a wrong "no vest" from the model."""

import cv2
import numpy as np

from ppe_guard.compliance import Detection
from ppe_guard.detector import check_vest_colour, hivis_share

BOX = (100.0, 100.0, 300.0, 400.0)


def frame_with_torso(bgr):
    img = np.full((480, 640, 3), (200, 200, 200), np.uint8)  # grey wall
    cv2.rectangle(img, (100, 100), (300, 400), bgr, -1)
    return img


def test_orange_hivis_vest_is_recognised():
    img = frame_with_torso((40, 120, 245))  # fluorescent orange (BGR)
    assert hivis_share(img, BOX) > 0.9
    out = check_vest_colour(img, [Detection("NO-Safety Vest", 0.9, BOX, 3)])
    assert out[0].cls == "Safety Vest" and out[0].track_id == 3


def test_yellow_hivis_vest_is_recognised():
    img = frame_with_torso((40, 240, 220))  # lime / fluorescent yellow
    assert check_vest_colour(img, [Detection("NO-Safety Vest", 0.9, BOX)])[0].cls == "Safety Vest"


def test_ordinary_clothes_stay_no_vest():
    for bgr in ((60, 60, 60), (150, 80, 30), (110, 140, 175)):  # black, dark blue, skin-like
        img = frame_with_torso(bgr)
        assert check_vest_colour(img, [Detection("NO-Safety Vest", 0.9, BOX)])[0].cls == "NO-Safety Vest"


def test_other_classes_untouched():
    img = frame_with_torso((40, 120, 245))
    dets = [Detection("NO-Hardhat", 0.8, BOX), Detection("Person", 0.9, BOX)]
    assert check_vest_colour(img, dets) == dets
