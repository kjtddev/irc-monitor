FROM node:20-alpine
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm install
COPY . .
LABEL org.opencontainers.image.source="https://github.com/kjtddev/irc-monitor"
EXPOSE 8080
CMD ["npm", "start"]


