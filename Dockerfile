FROM oven/bun:1

WORKDIR /app

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates curl tar \
      libogg0 libvorbis0a libvorbisenc2 libmpg123-0; \
    apt-get install -y --no-install-recommends libasound2t64 || apt-get install -y --no-install-recommends libasound2 || true; \
    apt-get install -y --no-install-recommends libflac14 || apt-get install -y --no-install-recommends libflac12 || apt-get install -y --no-install-recommends libflac8 || true; \
    rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bash scripts/install-go-librespot.sh

ENV HOST=0.0.0.0 \
    PORT=3000 \
    BROADCASTER_DIR=/data \
    LIBRESPOT_BIN=/app/.broadcast/bin/go-librespot

VOLUME /data
EXPOSE 3000

CMD ["bun", "src/server/index.ts"]
