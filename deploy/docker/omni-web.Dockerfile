# omni-web for a server: a production build, served by nginx (context = repo root,
# because omni-web imports ../widget/src).
FROM node:24-alpine AS build
WORKDIR /app/omni-web
COPY omni-web/package.json omni-web/package-lock.json ./
RUN npm ci
COPY omni-web/ ./
COPY widget/src /app/widget/src
ARG VITE_OIDC_AUTHORITY
ARG VITE_OIDC_CLIENT_ID=omni-web
ARG VITE_API_BASE_URL=/api/omni/v1
RUN npx vite build && node scripts/licences.mjs dist/third-party-licences.txt && find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' \) -exec gzip -9 -k {} +

FROM nginx:1.30.9-alpine
COPY deploy/docker/omni-web.nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/omni-web/dist /srv/app
# Not as root, also not the first process.
RUN sed -i '/^user /d; s#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf && chown -R nginx /var/cache/nginx
USER nginx
EXPOSE 5173
