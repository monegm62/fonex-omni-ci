# omni-web for a server: production build served by vite preview (context = repo root,
# because omni-web imports ../widget/src).
FROM node:20-alpine
WORKDIR /app/omni-web
COPY omni-web/package.json omni-web/package-lock.json ./
RUN npm ci
COPY omni-web/ ./
COPY widget/src /app/widget/src
ARG VITE_OIDC_AUTHORITY
ARG VITE_OIDC_CLIENT_ID=omni-web
ARG VITE_API_BASE_URL=/api/omni/v1
RUN npx vite build
EXPOSE 5173
CMD ["npx", "vite", "preview", "--host", "0.0.0.0", "--port", "5173", "--strictPort"]
