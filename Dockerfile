FROM python:3.12-slim
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
ENV DATA_DIR=/data
VOLUME /data
CMD ["sh", "-c", "exec uvicorn app.main:app --host ${PANEL_HOST:-127.0.0.1} --port ${PANEL_PORT:-8095}"]
