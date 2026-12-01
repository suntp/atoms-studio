FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4317 DATA_DIR=/data
COPY --from=build /app/package.json /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/dist ./dist
RUN command -v setpriv && mkdir /data && chown node:node /data
EXPOSE 4317
CMD ["sh","-ec","if [ \"$(id -u)\" = 0 ]; then chown node:node \"$DATA_DIR\"; exec setpriv --reuid=node --regid=node --init-groups node --import tsx server/index.ts; fi; exec node --import tsx server/index.ts"]
