FROM node:22-bookworm-slim

WORKDIR /app
COPY server.mjs server-maps.mjs invite.html ./
COPY public/ ./public/

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8765
USER node
EXPOSE 8765

CMD ["node", "server.mjs"]
