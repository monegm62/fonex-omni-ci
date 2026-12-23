FROM node:22-alpine
WORKDIR /app
# User code runs only inside bubblewrap in production (design 8.6).
RUN apk add --no-cache bubblewrap
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# Nothing here needs root, and bubblewrap makes its own user namespace.
USER node
EXPOSE 8002
CMD ["npm", "start"]
