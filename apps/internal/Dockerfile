# syntax=docker/dockerfile:1
FROM app AS build
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS internal
WORKDIR /internal
ENV NODE_ENV="production"
COPY --from=build /deploy/package.json ./
COPY --from=build /deploy/node_modules ./node_modules
COPY --from=build /deploy/dist ./dist
COPY --from=build /deploy/node_modules/@virtool/data/drizzle ./drizzle
EXPOSE 9950 9900
ENV VT_JOBS_API_HOST="0.0.0.0"
ENV VT_JOBS_API_PORT="9950"
ENV VT_TASKS_PROBE_PORT="9900"
ENTRYPOINT ["node", "--import", "@sentry/node/import", "dist/index.mjs"]
CMD ["serve"]
