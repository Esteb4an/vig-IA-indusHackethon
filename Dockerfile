# PPE Guard dashboard.
#   CPU (default):  docker build -t ppe-guard .
#   NVIDIA GPU:     docker build -t ppe-guard --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu128 .
# Also deploys as is on Render (see render.yaml), Railway and similar hosts.
FROM python:3.12-slim

ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PPE_GUARD_DATA_DIR=/data \
    PPE_GUARD_MODELS_DIR=/models \
    YOLO_CONFIG_DIR=/tmp/ultralytics

# OpenCV runtime libraries, and time zone data so reports use local days (set TZ)
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 tzdata \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN pip install torch torchvision --index-url "${TORCH_INDEX}"

COPY pyproject.toml README.md LICENSE ./
COPY src ./src
RUN pip install .

# Bake the PPE model into the image, so a host without a disk (Render, Railway...) does
# not download it again on every restart.
RUN python -c "from pathlib import Path; from ppe_guard.weights import download; download('ppe-yolo26s', Path('/models'))"

COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh \
 && useradd --create-home --uid 1000 ppe \
 && mkdir -p /data /models \
 && chown -R ppe:ppe /data /models

# The entrypoint fixes ownership of mounted folders, then runs the server as "ppe".
VOLUME ["/data", "/models"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD python -c "import os, urllib.request; urllib.request.urlopen('http://localhost:%s/api/health' % os.environ.get('PORT', '8000'))" || exit 1

ENTRYPOINT ["/entrypoint.sh"]
# PORT is set by hosts such as Render; 8000 otherwise.
CMD ["sh", "-c", "exec ppe-guard serve --host 0.0.0.0 --port \"${PORT:-8000}\""]
