const recentRequests = new Map();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 3;

function getAllowedOrigins() {
  return [
    process.env.APP_ORIGIN,
    process.env.VERCEL_URL && `https://${process.env.VERCEL_URL}`,
    process.env.VERCEL_PROJECT_PRODUCTION_URL &&
      `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  ]
    .filter(Boolean)
    .map(origin => origin.replace(/\/$/, ""));
}

function encodeBase64Url(value) {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function isValidEmail(value) {
  return typeof value === "string" &&
    /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value);
}

function isRateLimited(ip) {
  const now = Date.now();
  const entry = recentRequests.get(ip);

  if (!entry || now - entry.startedAt >= RATE_LIMIT_WINDOW_MS) {
    recentRequests.set(ip, { startedAt: now, count: 1 });
    return false;
  }

  entry.count += 1;
  return entry.count > RATE_LIMIT_MAX_REQUESTS;
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  const allowedOrigins = getAllowedOrigins();

  if (!origin || !allowedOrigins.includes(origin.replace(/\/$/, ""))) {
    return res.status(403).json({ error: "Origin tidak diizinkan." });
  }

  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method tidak diperbolehkan." });
  }

  const forwardedFor = req.headers["x-forwarded-for"];
  const forwardedIp = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
  const ip = req.headers["x-real-ip"] ||
    forwardedIp?.split(",")[0]?.trim() ||
    "unknown";
  if (isRateLimited(ip)) {
    return res.status(429).json({ error: "Terlalu banyak permintaan." });
  }

  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, EMAIL_FROM, EMAIL_TO } =
    process.env;
  if (
    !GMAIL_CLIENT_ID ||
    !GMAIL_CLIENT_SECRET ||
    !GMAIL_REFRESH_TOKEN ||
    !isValidEmail(EMAIL_FROM) ||
    !isValidEmail(EMAIL_TO)
  ) {
    console.error("Gmail API environment configuration is incomplete.");
    return res.status(500).json({ error: "Konfigurasi email server belum lengkap." });
  }

  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: GMAIL_CLIENT_ID,
        client_secret: GMAIL_CLIENT_SECRET,
        refresh_token: GMAIL_REFRESH_TOKEN,
        grant_type: "refresh_token"
      })
    });

    if (!tokenResponse.ok) {
      console.error("Google OAuth token request failed:", tokenResponse.status);
      return res.status(502).json({ error: "Autentikasi Gmail API gagal." });
    }

    const { access_token: accessToken } = await tokenResponse.json();
    const subject = "Kabar bahagia: tombol MAU diklik";
    const body = [
      "Dia baru saja menekan tombol MAU di website rahasia.",
      `Waktu: ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB`
    ].join("\r\n");
    const rawMessage = [
      `From: ${EMAIL_FROM}`,
      `To: ${EMAIL_TO}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      body
    ].join("\r\n");

    const sendResponse = await fetch(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ raw: encodeBase64Url(rawMessage) })
      }
    );

    if (!sendResponse.ok) {
      console.error("Gmail API send request failed:", sendResponse.status);
      return res.status(502).json({ error: "Gmail API gagal mengirim email." });
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Gmail API request failed:", error.message);
    return res.status(502).json({ error: "Terjadi kesalahan saat mengirim email." });
  }
};
