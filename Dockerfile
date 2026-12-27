FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY serveur.js comptes.js ./
COPY jeu ./jeu
USER node
EXPOSE 3000
CMD ["node","serveur.js"]
