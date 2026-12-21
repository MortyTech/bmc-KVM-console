# The UI build output is the same for every platform: build it once, natively
FROM --platform=$BUILDPLATFORM node:22-alpine AS ui
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY frontend ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
COPY --from=ui /src/app/static/ui app/static/ui
ENV DATA_DIR=/data
VOLUME /data
CMD ["sh", "-c", "exec uvicorn app.main:app --host ${PANEL_HOST:-127.0.0.1} --port ${PANEL_PORT:-8095}"]
