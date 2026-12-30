FROM node:24.11.1-bookworm-slim AS browser
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY contracts/index.ts /app/contracts/index.ts
COPY web/ ./
ARG VITE_INKLING_PREVIEW=on
RUN npm run build

FROM nginx:alpine
COPY gateway.conf /etc/nginx/conf.d/default.conf
COPY --from=browser /app/web/dist/ /usr/share/nginx/html/
RUN chmod -R a+rX /usr/share/nginx/html && chmod 644 /etc/nginx/conf.d/default.conf
