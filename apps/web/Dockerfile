# syntax=docker/dockerfile:1
FROM app AS build
# Tooling outside this repository targets the `dist` stage by name.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS dist
WORKDIR /ui
ENV NODE_ENV="production"
COPY --from=build /repo/apps/web/.output ./.output
COPY --from=build /repo/apps/web/package.json ./package.json
EXPOSE 9900
ENV HOST="0.0.0.0"
ENV PORT="9900"
CMD ["npm", "start"]
