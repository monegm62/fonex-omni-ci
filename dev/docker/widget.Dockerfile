# The built web chat, served by nginx: `vite preview` answers 403 to any real domain name.
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && find dist -type f \( -name '*.js' -o -name '*.html' \) -exec gzip -9 -k {} +

FROM nginx:1.30.9-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /srv
# Not as root, also not the first process.
RUN sed -i '/^user /d; s#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf && chown -R nginx /var/cache/nginx
USER nginx
EXPOSE 5174
