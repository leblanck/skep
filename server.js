require("dotenv").config();
const express = require("express");
const session = require("express-session");
const axios = require("axios");
const cors = require("cors");

const app = express();
app.use(express.json());
app.use(cors({ origin: true, credentials: true }));
app.use(express.static("public"));
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret",
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, maxAge: 7 * 24 * 60 * 60 * 1000 },
  })
);

// ─────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────

function getTokens(req) {
  return req.session.tokens || {};
}

function setToken(req, provider, data) {
  if (!req.session.tokens) req.session.tokens = {};
  req.session.tokens[provider] = data;
}

function clearToken(req, provider) {
  if (req.session.tokens) delete req.session.tokens[provider];
}

// ─────────────────────────────────────────────────────────────
// STATUS — which providers are connected?
// ─────────────────────────────────────────────────────────────

app.get("/api/status", (req, res) => {
  const tokens = getTokens(req);
  res.json({
    google: !!tokens.google,
    dropbox: !!tokens.dropbox,
    onedrive: !!tokens.onedrive,
  });
});

// ─────────────────────────────────────────────────────────────
// DISCONNECT a provider
// ─────────────────────────────────────────────────────────────

app.post("/api/disconnect/:provider", (req, res) => {
  clearToken(req, req.params.provider);
  res.json({ ok: true });
});

// ─────────────────────────────────────────────────────────────
// GOOGLE DRIVE
// ─────────────────────────────────────────────────────────────

app.get("/auth/google", (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: process.env.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    access_type: "offline",
    prompt: "consent",
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

app.get("/auth/google/callback", async (req, res) => {
  try {
    const { data } = await axios.post(
      "https://oauth2.googleapis.com/token",
      new URLSearchParams({
        code: req.query.code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: process.env.GOOGLE_REDIRECT_URI,
        grant_type: "authorization_code",
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );
    setToken(req, "google", {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + data.expires_in * 1000,
    });
    res.redirect("/?connected=google");
  } catch (e) {
    console.error("Google auth error:", e.response?.data || e.message);
    res.redirect("/?error=google");
  }
});

async function refreshGoogle(req) {
  const t = getTokens(req).google;
  if (!t || Date.now() < t.expires_at - 60000) return;
  const { data } = await axios.post(
    "https://oauth2.googleapis.com/token",
    new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: t.refresh_token,
      grant_type: "refresh_token",
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );
  setToken(req, "google", {
    ...t,
    access_token: data.access_token,
    expires_at: Date.now() + data.expires_in * 1000,
  });
}

async function searchGoogle(req, query) {
  await refreshGoogle(req);
  const token = getTokens(req).google?.access_token;
  if (!token) return [];

  const escaped = query.replace(/'/g, "\\'");
  const { data } = await axios.get(
    "https://www.googleapis.com/drive/v3/files",
    {
      headers: { Authorization: `Bearer ${token}` },
      params: {
        q: `name contains '${escaped}' and trashed = false`,
        fields: "files(id,name,mimeType,webViewLink,size)",
        pageSize: 20,
      },
    }
  );

  return (data.files || []).map((f) => ({
    provider: "google",
    name: f.name,
    type: f.mimeType,
    link: f.webViewLink,
    size: f.size || null,
  }));
}

// ─────────────────────────────────────────────────────────────
// DROPBOX
// ─────────────────────────────────────────────────────────────

app.get("/auth/dropbox", (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.DROPBOX_CLIENT_ID,
    redirect_uri: process.env.DROPBOX_REDIRECT_URI,
    response_type: "code",
    token_access_type: "offline",
  });
  res.redirect(`https://www.dropbox.com/oauth2/authorize?${params}`);
});

app.get("/auth/dropbox/callback", async (req, res) => {
  try {
    const { data } = await axios.post(
      "https://api.dropboxapi.com/oauth2/token",
      new URLSearchParams({
        code: req.query.code,
        grant_type: "authorization_code",
        redirect_uri: process.env.DROPBOX_REDIRECT_URI,
      }),
      {
        auth: {
          username: process.env.DROPBOX_CLIENT_ID,
          password: process.env.DROPBOX_CLIENT_SECRET,
        },
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }
    );
    setToken(req, "dropbox", {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (data.expires_in || 14400) * 1000,
    });
    res.redirect("/?connected=dropbox");
  } catch (e) {
    console.error("Dropbox auth error:", e.response?.data || e.message);
    res.redirect("/?error=dropbox");
  }
});

async function refreshDropbox(req) {
  const t = getTokens(req).dropbox;
  if (!t || Date.now() < t.expires_at - 60000) return;
  const { data } = await axios.post(
    "https://api.dropboxapi.com/oauth2/token",
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    }),
    {
      auth: {
        username: process.env.DROPBOX_CLIENT_ID,
        password: process.env.DROPBOX_CLIENT_SECRET,
      },
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }
  );
  setToken(req, "dropbox", {
    ...t,
    access_token: data.access_token,
    expires_at: Date.now() + (data.expires_in || 14400) * 1000,
  });
}

async function searchDropbox(req, query) {
  await refreshDropbox(req);
  const token = getTokens(req).dropbox?.access_token;
  if (!token) return [];

  let data;
  try {
    const res = await axios.post(
      "https://api.dropboxapi.com/2/files/search_v2",
      { query, options: { max_results: 20, file_status: "active" } },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      }
    );
    data = res.data;
  } catch (e) {
    const errBody = e.response?.data;
    console.error("[Dropbox] Search failed:", JSON.stringify(errBody || e.message, null, 2));
    if (errBody?.error_summary?.includes("App folder")) {
      console.error("[Dropbox] Hint: Your app may be scoped to 'App folder' only. Switch it to 'Full Dropbox' in the Dropbox developer console.");
    }
    throw e;
  }

  return (data.matches || []).map((m) => {
    // Dropbox search_v2 nests metadata under m.metadata.metadata,
    // but handle both shapes defensively
    const meta = m.metadata?.metadata ?? m.metadata ?? {};
    const name = meta.name || "Unknown";
    const pathDisplay = meta.path_display || "";
    const link = pathDisplay
      ? `https://www.dropbox.com/home${pathDisplay}`
      : "https://www.dropbox.com/home";
    return {
      provider: "dropbox",
      name,
      type: meta[".tag"] === "folder" ? "folder" : "file",
      link,
      size: meta.size || null,
    };
  });
}

// ─────────────────────────────────────────────────────────────
// ONEDRIVE (Microsoft Graph)
// ─────────────────────────────────────────────────────────────

app.get("/auth/onedrive", (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.ONEDRIVE_CLIENT_ID,
    redirect_uri: process.env.ONEDRIVE_REDIRECT_URI,
    response_type: "code",
    scope: "Files.Read offline_access",
    response_mode: "query",
  });
  res.redirect(
    `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params}`
  );
});

app.get("/auth/onedrive/callback", async (req, res) => {
  try {
    const { data } = await axios.post(
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      new URLSearchParams({
        code: req.query.code,
        client_id: process.env.ONEDRIVE_CLIENT_ID,
        client_secret: process.env.ONEDRIVE_CLIENT_SECRET,
        redirect_uri: process.env.ONEDRIVE_REDIRECT_URI,
        grant_type: "authorization_code",
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );
    setToken(req, "onedrive", {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + data.expires_in * 1000,
    });
    res.redirect("/?connected=onedrive");
  } catch (e) {
    console.error("OneDrive auth error:", e.response?.data || e.message);
    res.redirect("/?error=onedrive");
  }
});

async function refreshOneDrive(req) {
  const t = getTokens(req).onedrive;
  if (!t || Date.now() < t.expires_at - 60000) return;
  const { data } = await axios.post(
    "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    new URLSearchParams({
      client_id: process.env.ONEDRIVE_CLIENT_ID,
      client_secret: process.env.ONEDRIVE_CLIENT_SECRET,
      refresh_token: t.refresh_token,
      grant_type: "refresh_token",
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );
  setToken(req, "onedrive", {
    ...t,
    access_token: data.access_token,
    expires_at: Date.now() + data.expires_in * 1000,
  });
}

async function searchOneDrive(req, query) {
  await refreshOneDrive(req);
  const token = getTokens(req).onedrive?.access_token;
  if (!token) return [];

  const { data } = await axios.get(
    `https://graph.microsoft.com/v1.0/me/drive/root/search(q='${encodeURIComponent(query)}')`,
    {
      headers: { Authorization: `Bearer ${token}` },
      params: { $select: "name,file,webUrl,size", $top: 20 },
    }
  );

  return (data.value || []).map((f) => ({
    provider: "onedrive",
    name: f.name,
    type: f.file?.mimeType || "file",
    link: f.webUrl,
    size: f.size || null,
  }));
}


// ─────────────────────────────────────────────────────────────
// BOX
// ─────────────────────────────────────────────────────────────

app.get("/auth/box", (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.BOX_CLIENT_ID,
    redirect_uri: process.env.BOX_REDIRECT_URI,
    response_type: "code",
  });
  res.redirect(`https://account.box.com/api/oauth2/authorize?${params}`);
});

app.get("/auth/box/callback", async (req, res) => {
  try {
    const { data } = await axios.post(
      "https://api.box.com/oauth2/token",
      new URLSearchParams({
        code: req.query.code,
        client_id: process.env.BOX_CLIENT_ID,
        client_secret: process.env.BOX_CLIENT_SECRET,
        redirect_uri: process.env.BOX_REDIRECT_URI,
        grant_type: "authorization_code",
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );
    setToken(req, "box", {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + data.expires_in * 1000,
    });
    res.redirect("/?connected=box");
  } catch (e) {
    console.error("Box auth error:", e.response?.data || e.message);
    res.redirect("/?error=box");
  }
});

async function refreshBox(req) {
  const t = getTokens(req).box;
  if (!t || Date.now() < t.expires_at - 60000) return;
  const { data } = await axios.post(
    "https://api.box.com/oauth2/token",
    new URLSearchParams({
      client_id: process.env.BOX_CLIENT_ID,
      client_secret: process.env.BOX_CLIENT_SECRET,
      refresh_token: t.refresh_token,
      grant_type: "refresh_token",
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );
  setToken(req, "box", {
    ...t,
    access_token: data.access_token,
    expires_at: Date.now() + data.expires_in * 1000,
  });
}

async function searchBox(req, query) {
  await refreshBox(req);
  const token = getTokens(req).box?.access_token;
  if (!token) return [];

  let data;
  try {
    const res = await axios.get("https://api.box.com/2.0/search", {
      headers: { Authorization: `Bearer ${token}` },
      params: {
        query,
        limit: 20,
        fields: "name,type,shared_link,size",
      },
    });
    data = res.data;
  } catch (e) {
    console.error("[Box] Search failed:", JSON.stringify(e.response?.data || e.message, null, 2));
    throw e;
  }

  return (data.entries || []).map((f) => {
    // Box shared links let files be opened in the web app.
    // If no shared link exists, fall back to the Box web UI root.
    const link = f.shared_link?.url || `https://app.box.com/folder/0`;
    return {
      provider: "box",
      name: f.name,
      type: f.type === "folder" ? "folder" : "file",
      link,
      size: f.size || null,
    };
  });
}

// ─────────────────────────────────────────────────────────────
// UNIFIED SEARCH
// ─────────────────────────────────────────────────────────────

app.get("/api/search", async (req, res) => {
  const { q } = req.query;
  if (!q || q.trim().length < 1) {
    return res.status(400).json({ error: "Query is required" });
  }

  const tokens = getTokens(req);

  // Run all connected providers in parallel.
  // Each is wrapped so one failure doesn't block the others —
  // but we log the error so it's visible in the server console.
  const providerSearches = {
    google:   tokens.google   ? searchGoogle(req, q)   : null,
    dropbox:  tokens.dropbox  ? searchDropbox(req, q)  : null,
    onedrive: tokens.onedrive ? searchOneDrive(req, q) : null,
    box:      tokens.box      ? searchBox(req, q)      : null,
  };

  const connected = Object.entries(providerSearches).filter(([, p]) => p !== null);

  if (connected.length === 0) {
    return res.json({ results: [], message: "No providers connected." });
  }

  const settled = await Promise.allSettled(connected.map(([, p]) => p));
  const errors  = [];
  const results = settled.flatMap((s, i) => {
    if (s.status === "fulfilled") return s.value;
    const name = connected[i][0];
    console.error(`[${name}] Search error:`, s.reason?.response?.data || s.reason?.message);
    errors.push(name);
    return [];
  });
  res.json({ results, errors: errors.length ? errors : undefined });
});

// ─────────────────────────────────────────────────────────────
// START
// ─────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n  Skep running → http://localhost:${PORT}\n`);
});