require("dotenv").config();
const cors = require("cors");
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const { exec } = require("child_process");
const AdmZip = require("adm-zip");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const Site = require("./models/Site");

const app = express();
app.use(cors());
app.use(express.json());

// ===================== MONGODB CONNECT =====================
mongoose
  .connect(process.env.MONGODB_URI)
  .then(() => console.log("✅ MongoDB connected"))
  .catch((err) => {
    console.error("❌ MongoDB connection error:", err.message);
    process.exit(1);
  });

// ===================== MULTER =====================
const upload = multer({ dest: "uploads/" });

// ===================== SLUG VALIDATION =====================
const isValidSlug = (slug) => /^[a-z0-9-]+$/.test(slug);

// ===================== SSH KEY =====================
const KEY_FILE = "/tmp/ec2-key.pem";

if (process.env.EC2_SSH_KEY) {
  fs.writeFileSync(KEY_FILE, process.env.EC2_SSH_KEY, { mode: 0o600 });
  console.log("✔ EC2 SSH key written");
} else {
  console.log("⚠ EC2_SSH_KEY missing!");
}

const server = "ubuntu@3.109.47.230";

const ssh = (cmd, cb) =>
  exec(`ssh -i "${KEY_FILE}" -o StrictHostKeyChecking=no ${server} "${cmd}"`, cb);

const scp = (source, dest, cb) =>
  exec(`scp -i "${KEY_FILE}" -o StrictHostKeyChecking=no -r "${source}" ${server}:${dest}`, cb);

// =====================================================================
// 🚀 DEPLOY NEW SITE
// =====================================================================
app.post("/deploy", upload.single("file"), async (req, res) => {
  const { password, slug } = req.body;

  if (!password || !slug)
    return res.status(400).json({ error: "Password and slug required" });

  if (!isValidSlug(slug))
    return res.status(400).json({ error: "Invalid slug format" });

  const exists = await Site.findOne({ siteId: slug });
  if (exists)
    return res.status(400).json({ error: "Slug already exists" });

  const siteId = slug;
  const extractPath = path.join(__dirname, "deployed", siteId);
  fs.mkdirSync(extractPath, { recursive: true });

  try {
    const zip = new AdmZip(req.file.path);
    zip.extractAllTo(extractPath, true);
  } catch {
    return res.status(500).send("Failed to unzip file");
  }

  const remotePath = `/home/ubuntu/piyucloud/frontend/${siteId}`;
  const passwordHash = await bcrypt.hash(password, 10);

  ssh(`mkdir -p ${remotePath}`, (err1) => {
    if (err1) return res.status(500).send("EC2 mkdir failed");

    scp(`${extractPath}/.`, remotePath, (err2) => {
      if (err2) return res.status(500).send("Upload failed");

      ssh(`sudo systemctl reload nginx`, async (err3) => {
        if (err3) return res.status(500).send("NGINX reload failed");

        await Site.create({
          siteId,
          url: `http://3.109.47.230/${siteId}`,
          passwordHash,
          createdAt: new Date().toISOString(),
        });

        res.json({
          success: true,
          siteId,
          url: `http://3.109.47.230/${siteId}`,
        });
      });
    });
  });
});

// =====================================================================
// 🔁 UPDATE SITE
// =====================================================================
app.post("/update/:siteId", upload.single("file"), async (req, res) => {
  const { password } = req.body;
  const siteId = req.params.siteId;

  if (!password) return res.status(400).send("Password required");
  if (!isValidSlug(siteId)) return res.status(400).send("Invalid site ID");

  const site = await Site.findOne({ siteId });
  if (!site) return res.status(404).send("Site not found");

  const ok = await bcrypt.compare(password, site.passwordHash);
  if (!ok) return res.status(401).send("Invalid password");

  const extractPath = path.join(__dirname, "deployed", siteId + "_update");
  fs.mkdirSync(extractPath, { recursive: true });

  try {
    const zip = new AdmZip(req.file.path);
    zip.extractAllTo(extractPath, true);
  } catch {
    return res.status(500).send("Failed to unzip");
  }

  const remotePath = `/home/ubuntu/piyucloud/frontend/${siteId}`;

  ssh(`sudo rm -rf ${remotePath}`, (err1) => {
    if (err1) return res.status(500).send("Delete failed");

    ssh(`mkdir -p ${remotePath}`, (err2) => {
      if (err2) return res.status(500).send("mkdir failed");

      scp(`${extractPath}/.`, remotePath, (err3) => {
        if (err3) return res.status(500).send("Upload failed");

        ssh(`sudo systemctl reload nginx`, () => {
          res.json({
            success: true,
            message: "Site updated",
            siteId,
            url: `http://3.109.47.230/${siteId}`,
          });
        });
      });
    });
  });
});

// =====================================================================
// 📄 GET ALL SITES
// =====================================================================
app.get("/sites", async (req, res) => {
  try {
    const sites = await Site.find().sort({ createdAt: -1 });
    res.json(sites);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// 🗑 DELETE SITE
// =====================================================================
app.delete("/site/:siteId", async (req, res) => {
  const { password } = req.body;
  const siteId = req.params.siteId;

  if (!password) return res.status(400).send("Password required");
  if (!isValidSlug(siteId)) return res.status(400).send("Invalid site ID");

  const site = await Site.findOne({ siteId });
  if (!site) return res.status(404).send("Site not found");

  const ok = await bcrypt.compare(password, site.passwordHash);
  if (!ok) return res.status(401).send("Invalid password");

  const remotePath = `/home/ubuntu/piyucloud/frontend/${siteId}`;

  ssh(`sudo rm -rf ${remotePath}`, async (err) => {
    if (err) return res.status(500).send("Delete failed");

    await Site.deleteOne({ siteId });
    res.json({ success: true, message: "Site deleted" });
  });
});

// ===================== TICKET SYSTEM =====================
const Ticket = require("./models/Ticket");
const { Resend } = require("resend");

const resend = new Resend(process.env.RESEND_API_KEY);

function generateTicketId() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return "SD-" + code;
}

// ===================== CREATE COMPLAINT =====================
app.post("/ticket/create", async (req, res) => {
  try {
    const { email, category, message } = req.body;

    const ticketId = generateTicketId();

    const ticket = await Ticket.create({
      ticketId,
      email,
      category,
      message,
    });

    console.log("🎫 Ticket created:", ticketId);

    res.json(ticket);

    (async () => {
      try {
        await resend.emails.send({
          from: "Sitedock Support <onboarding@resend.dev>",
          to: email,
          subject: "SiteDock Support Ticket Created",
          html: `<p><b>Ticket ID:</b> ${ticketId}</p>`,
        });
        console.log("✅ User email sent");
      } catch (err) {
        console.error("⚠ User email failed:", err.message);
      }

      try {
        await resend.emails.send({
          from: "Sitedock Support <onboarding@resend.dev>",
          to: process.env.EMAIL_USER,
          subject: "New Complaint Received",
          html: `<p><b>${ticketId}</b> - ${category}</p><p>${message}</p>`,
        });
        console.log("✅ Admin email sent");
      } catch (err) {
        console.error("⚠ Admin email failed:", err.message);
      }
    })();

  } catch (err) {
    console.error("❌ Ticket error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ===================== TRACK =====================
app.get("/ticket/track", async (req, res) => {
  try {
    const { ticketId } = req.query;
    const ticket = await Ticket.findOne({ ticketId });

    if (!ticket)
      return res.status(404).json({ error: "Not found" });

    res.json(ticket);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===================== FEEDBACK =====================
app.put("/ticket/feedback/:ticketId", async (req, res) => {
  try {
    const { stars } = req.body;

    const ticket = await Ticket.findOne({ ticketId: req.params.ticketId });

    if (!ticket) {
      return res.status(404).json({ error: "Ticket not found" });
    }

    // 🚀 Lock feedback if already submitted
    if (ticket.feedbackStars && ticket.feedbackStars > 0) {
      return res.status(400).json({
        error: "Feedback already submitted for this ticket.",
      });
    }

    ticket.feedbackStars = stars;
    await ticket.save();

    res.json(ticket);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===================== ADMIN UPDATE =====================
app.put("/admin/ticket/:ticketId", async (req, res) => {
  try {
    const { status, remarks } = req.body;

    const updated = await Ticket.findOneAndUpdate(
      { ticketId: req.params.ticketId },
      { status, remarks },
      { new: true }
    );

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/admin/tickets", async (req, res) => {
  try {
    const tickets = await Ticket.find().sort({ createdAt: -1 });
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===================== SERVER =====================
const PORT = process.env.PORT || 5000;

app.listen(PORT, () =>
  console.log(`🚀 Backend running on port ${PORT}`)
);