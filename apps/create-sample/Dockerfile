# syntax=docker/dockerfile:1
FROM app AS build
FROM workflow-tools AS tools
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS create-sample
WORKDIR /workflow
ENV NODE_ENV="production"
# quality-core links only glibc, so it needs no JRE, Python, or Perl. `bash`
# comes from the base image because `dash` has no `pipefail`.
RUN apt-get update \
    && apt-get install -y --no-install-recommends lbzip2 pigz \
    && rm -rf /var/lib/apt/lists/* \
    && apt-get clean
COPY --from=tools /usr/local/bin/quality-core /usr/local/bin/
COPY --from=build /deploy/package.json ./
COPY --from=build /deploy/node_modules ./node_modules
COPY --from=build /deploy/dist ./dist
CMD ["node", "dist/index.mjs"]
