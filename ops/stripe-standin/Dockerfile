# The Stripe stand-in: Node and one file, no packages. Build context is ops/stripe-standin.
FROM node:26.14.0-trixie-slim
WORKDIR /app
COPY server.mjs ./
USER node
EXPOSE 12111
HEALTHCHECK --interval=2s --timeout=3s --retries=30 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:12111/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.mjs"]
