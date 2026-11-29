# syntax=docker/dockerfile:1
# The dashboard: build with Node (the version in .nvmrc), serve with nginx as a non-root user.

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY angular.json tsconfig.json tsconfig.app.json tsconfig.spec.json ./
COPY public ./public
COPY src ./src
RUN npx ng build --configuration production

FROM nginxinc/nginx-unprivileged:1.28-alpine
# nginx-unprivileged already runs as uid 101 (nginx) and listens on 8080; its entrypoint fills the template below at start.
ENV GATEWAY_UPSTREAM=http://gateway:8080 \
    STREAM_BASE_URL=http://localhost:8090 \
    MARKET_DATA_API_UPSTREAM=http://market-data-api:8080 \
    DNS_RESOLVER=127.0.0.11
COPY --chown=101:101 nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build --chown=101:101 /app/dist/dashboard/browser /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
