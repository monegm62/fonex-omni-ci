# What the server runs is made in the first stage, so its tools (gcc, curl) and what they threw away are not shipped.
FROM python:3.12-slim AS packages
WORKDIR /build
# Exactly the packages that CI tested (tests/test_locked_packages.py says how to renew them).
# OMNI_AI_EXTRAS=voice adds the local transcription engines (faster-whisper, Midad, Cohere Nano).
ARG OMNI_AI_EXTRAS=""
COPY requirements*.lock scripts/drop_gpl_encoders.sh ./
RUN pip install --no-cache-dir --prefix=/install --no-deps --only-binary=:all: --require-hashes -r "requirements${OMNI_AI_EXTRAS:+-$OMNI_AI_EXTRAS}.lock"

# Pin transcribe.cpp v0.6.0 native runtime (MIT) with SHA-256 verification for Cohere Transcribe 2 Nano.
ARG TRANSCRIBE_CPP_VERSION="0.6.0"
ARG TRANSCRIBE_CPP_ASSET="transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz"
ARG TRANSCRIBE_CPP_SHA256="6c5825c73f98f7413c66450fabb31e9c3213434f9491356aa78e09ea8964da6d"
RUN mkdir -p /opt/transcribe-cpp && if echo ",${OMNI_AI_EXTRAS}," | grep -q ",voice,"; then \
      apt-get update && apt-get install -y --no-install-recommends curl ca-certificates gcc libc6-dev binutils \
      && sh drop_gpl_encoders.sh /install/lib/python3.12/site-packages \
      && curl -fsSL "https://github.com/handy-computer/transcribe.cpp/releases/download/v${TRANSCRIBE_CPP_VERSION}/${TRANSCRIBE_CPP_ASSET}" -o /tmp/transcribe.tar.gz \
      && echo "${TRANSCRIBE_CPP_SHA256}  /tmp/transcribe.tar.gz" | sha256sum -c - \
      && tar -xzf /tmp/transcribe.tar.gz --strip-components=1 -C /opt/transcribe-cpp; \
    fi

FROM python:3.12-slim
WORKDIR /app
ARG OMNI_AI_EXTRAS=""
RUN if [ "$OMNI_AI_EXTRAS" = voice ]; then \
      apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*; \
    fi
COPY --from=packages /install /usr/local
COPY --from=packages /opt/transcribe-cpp /opt/transcribe-cpp
ENV OMNI_AI_TRANSCRIBE_LIB_DIR="/opt/transcribe-cpp" \
    PYTHONPATH=/app \
    APP_VOLUMES="/app/data /app/models"
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini docker-entrypoint.sh ./
RUN useradd --uid 1000 --create-home app && mkdir -p data models && chown app:app data models
ENTRYPOINT ["/app/docker-entrypoint.sh"]

EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
