# Skep

A lightweight self-hosted web app that lets you search for files across all your connected cloud storage providers simultaneously.

**Supported providers:** Google Drive, Dropbox, OneDrive, Box

![screenshot](/assets/screenshot.png)

---

## Project Structure

```
skep/
├── public/
│   ├── index.html          # Frontend — structure and JS
│   └── styles.css          # All styling
├── sessions/               # Persisted session data (created at runtime)
├── .dockerignore           # Keeps secrets and noise out of the Docker image
├── .env                    # Your credentials — never commit this
├── .gitignore
├── Caddyfile               # Reverse proxy config — HTTPS + basic auth
├── Dockerfile              # Two-stage Node build
├── docker-compose.yml      # Orchestrates Skep + Caddy
├── package.json
└── server.js               # Express backend — OAuth flows + search API
```

---

## Local Development

**1. Install dependencies**

```bash
npm install
```

**2. Fill in your `.env`**

```env
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:3000/auth/google/callback

DROPBOX_CLIENT_ID=
DROPBOX_CLIENT_SECRET=
DROPBOX_REDIRECT_URI=http://localhost:3000/auth/dropbox/callback

ONEDRIVE_CLIENT_ID=
ONEDRIVE_CLIENT_SECRET=
ONEDRIVE_REDIRECT_URI=http://localhost:3000/auth/onedrive/callback

BOX_CLIENT_ID=
BOX_CLIENT_SECRET=
BOX_REDIRECT_URI=http://localhost:3000/auth/box/callback

SESSION_SECRET=your_long_random_string
PORT=3000
```

You can generate a session secret with:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**3. Start the dev server**

```bash
npm start
# or for auto-reload:
npm run dev
```

Open `http://localhost:3000`.

---

## Setting Up OAuth Apps

You need to create a developer app for each provider to get a client ID and secret.

| Provider | Developer Console | Notes |
|----------|------------------|-------|
| Google Drive | [console.cloud.google.com](https://console.cloud.google.com) | Enable the Drive API, create OAuth credentials |
| Dropbox | [dropbox.com/developers](https://www.dropbox.com/developers) | Set permission type to **Full Dropbox**, enable `files.metadata.read` scope |
| OneDrive | [portal.azure.com](https://portal.azure.com) | App registrations → add redirect URI, grant `Files.Read` + `offline_access` |
| Box | [developer.box.com](https://developer.box.com) | Custom App → Standard OAuth 2.0 |

---

## Deployment (Docker + Caddy)

### Prerequisites

- A server with Docker and Docker Compose installed
- A domain pointed at your server
- Ports 80 and 443 open

### 1. Update your OAuth redirect URIs

In each provider's developer console, add your production redirect URI alongside the localhost one:

```
https://skep.yourdomain.com/auth/google/callback
https://skep.yourdomain.com/auth/dropbox/callback
https://skep.yourdomain.com/auth/onedrive/callback
https://skep.yourdomain.com/auth/box/callback
```

### 2. Update the Caddyfile

Replace `skep.yourdomain.com` with your actual domain.

Generate a basic auth password hash:
```bash
docker run caddy:2-alpine caddy hash-password --plaintext 'yourpassword'
```

Paste the output into `Caddyfile` in place of `HASHED_PASSWORD_HERE`.

### 3. Copy files to your server

```bash
scp -r ./skep user@yourserver:/srv/skep
```

Copy your `.env` separately — never let it into version control:
```bash
scp .env user@yourserver:/srv/skep/.env
```

### 4. Create the sessions directory

```bash
ssh user@yourserver "mkdir -p /srv/skep/sessions"
```

### 5. Deploy

```bash
ssh user@yourserver
cd /srv/skep
docker compose up -d
```

Caddy will automatically obtain and renew an SSL certificate from Let's Encrypt.

### Useful commands

```bash
# View logs
docker compose logs -f

# Restart
docker compose restart

# Rebuild after code changes
docker compose up -d --build

# Stop
docker compose down
```

---

## How It Works

1. You connect providers once via OAuth — tokens are stored in a session file on disk and survive server restarts
2. When you search, the backend fans out the query to all connected providers simultaneously
3. Results are normalized into a common format and returned together
4. The frontend merges and displays them with provider labels and filter chips


---

## CI/CD via GitHub Actions

Every push to `main` automatically builds a new Docker image, pushes it to GitHub Container Registry (GHCR), and deploys it to your server — with zero downtime since Caddy keeps running throughout.

### Workflow

```
Push to main → build image → push to GHCR → SSH into server → pull & restart
```

### One-time setup

**1. Update `docker-compose.yml`**

Replace `your-github-username` with your actual GitHub username:
```yaml
image: ghcr.io/your-github-username/skep:latest
```

**2. Add secrets to your GitHub repo**

Go to your repo → Settings → Secrets and variables → Actions:

| Secret | Value |
|--------|-------|
| `SSH_HOST` | Your server IP or domain |
| `SSH_USER` | SSH username on your server |
| `SSH_PRIVATE_KEY` | Contents of your SSH private key (`~/.ssh/id_ed25519`) |

**3. Allow your server to pull from GHCR**

On your server, log in to GHCR once with a Personal Access Token (PAT):
```bash
echo YOUR_GITHUB_PAT | docker login ghcr.io -u your-github-username --password-stdin
```
Generate a PAT at GitHub → Settings → Developer settings → Personal access tokens → with `read:packages` scope.

**4. Initial server setup**

The first deploy needs the compose file and your `.env` on the server. After that, GitHub Actions handles everything:
```bash
scp docker-compose.yml user@yourserver:/srv/skep/docker-compose.yml
scp Caddyfile user@yourserver:/srv/skep/Caddyfile
scp .env user@yourserver:/srv/skep/.env
ssh user@yourserver "mkdir -p /srv/skep/sessions"
ssh user@yourserver "cd /srv/skep && docker compose up -d"
```

After this, every `git push` to `main` deploys automatically.

### Rolling back

Each build is also tagged with its commit SHA (e.g. `sha-a1b2c3d`). To roll back:
```bash
# On your server
docker compose down skep
# Edit docker-compose.yml to pin the image to a specific SHA tag
docker compose up -d skep
```

---

## Environment Variables

| Variable | Description |
|----------|-------------|
| `*_CLIENT_ID` | OAuth client ID from the provider's developer console |
| `*_CLIENT_SECRET` | OAuth client secret |
| `*_REDIRECT_URI` | Must exactly match what's registered in the provider console |
| `SESSION_SECRET` | Long random string used to sign session cookies |
| `PORT` | Port the Express server listens on (default: 3000) |

---

