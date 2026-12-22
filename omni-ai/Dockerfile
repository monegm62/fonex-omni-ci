FROM python:3.12-slim

WORKDIR /app
COPY pyproject.toml ./
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./
# OMNI_AI_EXTRAS=voice adds the local transcription engine (faster-whisper).
ARG OMNI_AI_EXTRAS=""
RUN pip install --no-cache-dir ".${OMNI_AI_EXTRAS:+[$OMNI_AI_EXTRAS]}"

EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
