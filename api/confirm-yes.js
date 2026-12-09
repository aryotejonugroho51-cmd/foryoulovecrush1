const nodemailer = require("nodemailer");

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

  const smtpUser = process.env.SMTP_USER;
  const smtpPassword = process.env.SMTP_PASSWORD;
  const recipient = process.env.EMAIL_RECIPIENT;

  if (!isValidEmail(smtpUser) || !smtpPassword || !isValidEmail(recipient)) {
    console.error("Gmail SMTP environment configuration is incomplete.");
    return res.status(500).json({ error: "Konfigurasi email server belum lengkap." });
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port,
    secure: port === 465,
    auth: {
      user: smtpUser,
      pass: smtpPassword
    }
  });

  try {
    const delivery = await transporter.sendMail({
      from: smtpUser,
      to: recipient,
      subject: "Kabar bahagia: tombol MAU diklik",
      text: [
        "Dia baru saja menekan tombol MAU di website rahasia.",
        `Waktu: ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB`
      ].join("\n")
    });

    const accepted = Array.isArray(delivery.accepted) ? delivery.accepted : [];
    const recipientAccepted = accepted.some(address =>
      String(address).toLowerCase() === recipient.trim().toLowerCase()
    );

    if (!recipientAccepted) {
      console.error("SMTP did not accept the configured recipient.", {
        messageId: delivery.messageId,
        acceptedCount: accepted.length,
        rejectedCount: Array.isArray(delivery.rejected) ? delivery.rejected.length : 0
      });
      return res.status(502).json({ error: "Server email menolak alamat tujuan." });
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Gmail SMTP send failed:", error.message);
    return res.status(502).json({ error: "Pengiriman email melalui Gmail SMTP gagal." });
  }
};
