"""
Captures a still frame from the Raspberry Pi Camera and runs light
OpenCV preprocessing to improve text legibility for the vision LLM
(useful for flyers, posters, handwritten notes, whiteboards, etc.).

Requires on the Pi:
    sudo apt install -y python3-picamera2
    pip install opencv-python-headless
"""

import time
from pathlib import Path

import cv2
import numpy as np
from picamera2 import Picamera2

CAPTURE_DIR = Path("/home/pi/calendar-app/captures")
CAPTURE_DIR.mkdir(parents=True, exist_ok=True)


def capture_raw_frame() -> Path:
    """Take one still photo with the Pi Camera and save it to disk."""
    picam2 = Picamera2()
    config = picam2.create_still_configuration(
        main={"size": (1920, 1080)}
    )
    picam2.configure(config)
    picam2.start()
    time.sleep(1.0)  # let auto-exposure/focus settle

    timestamp = int(time.time())
    raw_path = CAPTURE_DIR / f"raw_{timestamp}.jpg"
    picam2.capture_file(str(raw_path))
    picam2.stop()
    picam2.close()

    return raw_path


def preprocess_for_vision_llm(raw_path: Path) -> Path:
    """
    Light preprocessing to help the vision model read text:
    - resize down (LLaVA doesn't need 1920x1080, and smaller = faster)
    - denoise
    - contrast boost via CLAHE (helps with uneven lighting on flyers/whiteboards)

    Deliberately NOT doing hard thresholding/binarization here — that
    tends to help OCR engines more than it helps a vision LLM, which
    still wants grayscale/color context.
    """
    img = cv2.imread(str(raw_path))

    max_width = 1600
    h, w = img.shape[:2]
    if w > max_width:
        scale = max_width / w
        img = cv2.resize(img, (max_width, int(h * scale)), interpolation=cv2.INTER_AREA)

    img = cv2.fastNlMeansDenoisingColored(img, None, 5, 5, 7, 21)

    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    l = clahe.apply(l)
    img = cv2.cvtColor(cv2.merge((l, a, b)), cv2.COLOR_LAB2BGR)

    processed_path = raw_path.with_name(raw_path.name.replace("raw_", "processed_"))
    cv2.imwrite(str(processed_path), img, [cv2.IMWRITE_JPEG_QUALITY, 90])

    raw_path.unlink(missing_ok=True)  # keep the captures dir from filling up

    return processed_path


def capture_and_preprocess() -> Path:
    """Convenience entry point: capture + preprocess, return final image path."""
    raw = capture_raw_frame()
    return preprocess_for_vision_llm(raw)


if __name__ == "__main__":
    result_path = capture_and_preprocess()
    print(f"Saved preprocessed capture to: {result_path}")