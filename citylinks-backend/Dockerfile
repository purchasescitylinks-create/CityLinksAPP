# The server of the app and the website, with everything it needs. Started by docker-compose.yml in the website's repository.
FROM node:24-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma.config.ts tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
# Prisma asks for an address here but does not use it.
RUN export DATABASE_URL=postgresql://unused && npm run build && npm prune --omit=dev && npx prisma generate

FROM node:24-slim
# Prisma's tool for creating the tables needs openssl.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=5001
WORKDIR /app
COPY --from=build /app/package.json /app/prisma.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/dist ./dist
USER node
EXPOSE 5001
CMD ["node", "dist/src/server.js"]
