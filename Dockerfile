# Use Node.js base image
FROM node:20-slim

# Set working directory inside the container
WORKDIR /app

# Copy package files first (for better caching)
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy the rest of the code
COPY . .

# Copy credentials (we'll handle this better with env vars later)
# For now, we'll mount or inject these at runtime

# Run the daemon
CMD ["node", "daemon.js"]
