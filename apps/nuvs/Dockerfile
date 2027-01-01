# syntax=docker/dockerfile:1
FROM app AS build
FROM workflow-tools AS tools
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS nuvs
WORKDIR /workflow
ENV NODE_ENV="production"
# Perl is for the bowtie2 wrapper. Python is for bowtie2-build and spades.py.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libbz2-1.0 libgomp1 perl pigz python3 \
    && rm -rf /var/lib/apt/lists/* \
    && apt-get clean
COPY --from=tools /usr/local/bin/ /usr/local/bin/
COPY --from=tools /opt/hmmer /opt/hmmer
COPY --from=tools /opt/spades /opt/spades
ENV PATH="/opt/hmmer/bin:/opt/spades/bin:${PATH}"
COPY --from=build /deploy/package.json ./
COPY --from=build /deploy/node_modules ./node_modules
COPY --from=build /deploy/dist ./dist
CMD ["node", "dist/index.mjs"]
