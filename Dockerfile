# The Passky web vault, served by nginx. Published as rabbitcompany/passky-client.

# The web vault is the same static files on every platform, so it is built once on the runner's own platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5-alpine AS build

WORKDIR /app

COPY package.json bun.lock bunfig.toml tsconfig.json ./
RUN bun install --frozen-lockfile

COPY scripts/ ./scripts/
COPY src/ ./src/
RUN bun run build --web

# nginx sends the same headers as the _headers file that Cloudflare Pages and Netlify read, so both stay in step.
RUN awk '/^  [A-Za-z-]+: /{ name = $1; sub(/:$/, "", name); value = substr($0, length($1) + 4); printf "add_header %s \"%s\" always;\n", name, value }' dist/web/_headers > headers.conf \
	&& rm dist/web/_headers

FROM nginx:1.31-alpine

LABEL maintainer="Rabbit Company (info@rabbit-company.com)"

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/headers.conf /etc/nginx/passky-headers.conf
COPY --from=build /app/dist/web/ /usr/share/nginx/html/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
	CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
