FROM node:20-alpine
WORKDIR /usr/src/app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY . .
LABEL org.opencontainers.image.source="https://github.com/kjtddev/irc-monitor"
EXPOSE 8080
CMD ["npm", "start"]
