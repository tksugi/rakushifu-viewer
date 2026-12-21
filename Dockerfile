FROM node:24-bookworm-slim AS build
ENV PATH="/root/.cargo/bin:${PATH}"
WORKDIR /app
COPY . .
RUN --mount=type=secret,id=ca_bundle \
    if [ -f /run/secrets/ca_bundle ]; then export CURL_CA_BUNDLE=/run/secrets/ca_bundle SSL_CERT_FILE=/run/secrets/ca_bundle NODE_EXTRA_CA_CERTS=/run/secrets/ca_bundle CARGO_HTTP_CAINFO=/run/secrets/ca_bundle; fi; \
    apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gcc libc6-dev \
 && curl -fsSL https://sh.rustup.rs -o /tmp/rustup.sh \
 && sh /tmp/rustup.sh -y --profile minimal --default-toolchain 1.100.1 --target wasm32-unknown-unknown --component clippy,rustfmt \
 && name=wasm-bindgen-0.2.114-$(uname -m)-unknown-linux-musl \
 && curl -fsSL "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.114/$name.tar.gz" -o /tmp/bindgen.tar.gz \
 && tar xzf /tmp/bindgen.tar.gz -C /usr/local/bin --strip-components=1 "$name/wasm-bindgen" \
 && npm ci && npm run prepare-app \
 && mkdir /runtime && mv node_modules public worker templates package-lock.json package.json cloudflare.config.ts vite.config.mts /runtime/
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /runtime/ ./
EXPOSE 5173
CMD ["node_modules/.bin/cf","dev","--","--host","0.0.0.0","--port","5173","--strictPort"]
