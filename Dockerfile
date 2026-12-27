FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV BUDGET_DATA_DIR=/app/data
ENV HOME=/tmp

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY frontend /app/frontend
COPY brand /app/brand
COPY VERSION /app/VERSION

RUN groupadd --system --gid 10001 budget \
    && useradd --system --uid 10001 --gid budget --home-dir /tmp --shell /usr/sbin/nologin budget \
    && mkdir -p /app/data \
    && chown -R budget:budget /app/data

USER budget

EXPOSE 50100

CMD ["uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "50100"]
