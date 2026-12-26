FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# Nothing here needs root. The code sandbox is a second container of this image (deploy/docker-compose.server.yml).
USER node
EXPOSE 8002
CMD ["npm", "start"]
