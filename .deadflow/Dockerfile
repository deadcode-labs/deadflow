# `deadflow view` with sample runs. DeadFlow itself runs only on macOS; its page needs just Node, Git and lsof.
FROM node:24-bookworm-slim
# The page looks for lsof where macOS has it. A sleep called "deadflow" stands in for a live engine.
RUN apt-get update && apt-get install -y --no-install-recommends git lsof \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s "$(command -v lsof)" /usr/sbin/lsof \
  && cp "$(command -v sleep)" /usr/local/bin/deadflow
WORKDIR /app
COPY agents/package.json agents/package-lock.json agents/
RUN cd agents && npm ci --ignore-scripts --omit=dev --omit=optional
COPY . .
ENV DEADFLOW_RUNS=/data/runs
CMD ["node", ".deadflow/start.mjs"]
