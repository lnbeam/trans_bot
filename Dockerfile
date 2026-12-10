# Build: TypeScript -> dist/cli.cjs
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsdown.config.mts ./
COPY src ./src
RUN npm run build

# Run
FROM node:22-bookworm-slim
# bzip2: `trans-bot model download` unpacks a .tar.bz2
RUN apt-get update \
  && apt-get install -y --no-install-recommends bzip2 ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts: husky is a dev tool; voice decoding falls back to opusscript
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN printf '#!/bin/sh\nexec node /app/dist/cli.cjs "$@"\n' > /usr/local/bin/trans-bot \
  && chmod +x /usr/local/bin/trans-bot

# Settings, model and meetings
ENV TRANS_BOT_HOME=/data
VOLUME /data
ENTRYPOINT ["trans-bot"]
CMD ["start"]
