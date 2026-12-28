const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");
const twilio = require("twilio");
const webpush = require("web-push");
const { Pool } = require("pg");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.json());
app.use(express.static("public"));

const users = new Map();       // Cache for signed-in accounts; PostgreSQL is the source of truth.
const online = new Map();
const presenceStates = new Map();
const groupCallRooms = new Map();
const privateCallRooms = new Map();
const pendingPrivateCallInvites = new Map();

const sessions = new Map();
function isWorldCallDeveloperSocket(socket){
  const number=sessions.get(socket.id);
  const user=number?users.get(String(number)):null;
  return Boolean(user&&normaliseEmail(user.email)===DEVELOPER_EMAIL);
}

const env = process.env;
const pushConfigured = Boolean(env.WORLDCALL_VAPID_PUBLIC_KEY && env.WORLDCALL_VAPID_PRIVATE_KEY && env.WORLDCALL_VAPID_SUBJECT);
if (pushConfigured) webpush.setVapidDetails(env.WORLDCALL_VAPID_SUBJECT, env.WORLDCALL_VAPID_PUBLIC_KEY, env.WORLDCALL_VAPID_PRIVATE_KEY);
const DEVELOPER_EMAIL = "tyagiraghav.1212@gmail.com";
let maintenanceMode = false;
const pstnReady = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_API_KEY_SID &&
  env.TWILIO_API_KEY_SECRET && env.TWILIO_TWIML_APP_SID);

function makeNumber() {
  let n;
  do { n = String(10000000 + crypto.randomInt(0, 90000000)); } while (users.has(n));
  return n;
}
function publicUser(number) {
  const id=String(number||"").trim(),u=users.get(id);
  return u ? {
    number:id,name:u.name,username:u.username||("player_"+id),
    role:normaliseEmail(u.email)===DEVELOPER_EMAIL?"developer":"customer",
    isDeveloper:normaliseEmail(u.email)===DEVELOPER_EMAIL,
    avatarData:u.avatarData||null,theme:u.theme||"aurora",
    profileComplete:u.profileComplete===true
  } : null;
}
function passwordHash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

// Persistent account storage and email verification.
const pool = env.DATABASE_URL ? new Pool({
  connectionString: env.DATABASE_URL,
  ssl: env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } :
       env.DATABASE_SSL === "false" ? false : undefined,
  max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
}) : null;
let databaseReady = false;
async function initialiseAccountTables() {
  if (!pool) return;
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_users (" +
    "number CHAR(8) PRIMARY KEY, name VARCHAR(30) NOT NULL, email VARCHAR(254) NOT NULL UNIQUE, " +
    "password_salt VARCHAR(64) NOT NULL, password_hash VARCHAR(128) NOT NULL, age_band VARCHAR(12) NOT NULL, " +
    "account_type VARCHAR(20) NOT NULL DEFAULT 'personal', email_verified_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("ALTER TABLE worldcall_users ADD COLUMN IF NOT EXISTS username VARCHAR(24)");
  await pool.query("ALTER TABLE worldcall_users ADD COLUMN IF NOT EXISTS avatar_data TEXT");
  await pool.query("ALTER TABLE worldcall_users ADD COLUMN IF NOT EXISTS theme VARCHAR(16) NOT NULL DEFAULT 'aurora'");
  await pool.query("ALTER TABLE worldcall_users ADD COLUMN IF NOT EXISTS profile_complete BOOLEAN NOT NULL DEFAULT FALSE");
  await pool.query("UPDATE worldcall_users SET username='player_' || BTRIM(number) WHERE username IS NULL OR BTRIM(username)=''");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS worldcall_users_username_lower_unique_idx ON worldcall_users (LOWER(username))");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_contact_nicknames (owner_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,friend_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,nickname VARCHAR(30) NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(owner_number,friend_number),CHECK(owner_number<>friend_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_contact_nicknames_friend_idx ON worldcall_contact_nicknames(friend_number)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_password_resets (user_number CHAR(8) PRIMARY KEY REFERENCES worldcall_users(number) ON DELETE CASCADE, token_hash CHAR(64) NOT NULL, expires_at TIMESTAMPTZ NOT NULL, last_sent_at TIMESTAMPTZ NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_password_resets_expiry_idx ON worldcall_password_resets(expires_at)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_pending_signups (" +
    "email VARCHAR(254) PRIMARY KEY, name VARCHAR(30) NOT NULL, password_salt VARCHAR(64) NOT NULL, " +
    "password_hash VARCHAR(128) NOT NULL, age_band VARCHAR(12) NOT NULL, verification_hash VARCHAR(64) NOT NULL, " +
    "expires_at TIMESTAMPTZ NOT NULL, last_sent_at TIMESTAMPTZ NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_sessions (token_hash CHAR(64) PRIMARY KEY, user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("ALTER TABLE worldcall_sessions ALTER COLUMN expires_at DROP NOT NULL");
  await pool.query("UPDATE worldcall_sessions SET expires_at=NULL");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_sessions_user_idx ON worldcall_sessions (user_number)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_push_subscriptions (id BIGSERIAL PRIMARY KEY,user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,endpoint TEXT NOT NULL UNIQUE,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_push_subscriptions_user_idx ON worldcall_push_subscriptions(user_number)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_call_invites (invite_id VARCHAR(64) PRIMARY KEY,room_id VARCHAR(80) NOT NULL,from_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,to_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,status VARCHAR(12) NOT NULL DEFAULT 'pending',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),expires_at TIMESTAMPTZ NOT NULL)");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_call_invites_inbox_idx ON worldcall_call_invites(to_number,status,expires_at)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_messages (" +
    "id BIGSERIAL PRIMARY KEY, sender CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "recipient CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "body VARCHAR(1000) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_messages_pair_time_idx ON worldcall_messages (sender, recipient, created_at DESC)");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_messages_recipient_time_idx ON worldcall_messages (recipient, sender, created_at DESC)");
  await pool.query("ALTER TABLE worldcall_messages ADD COLUMN IF NOT EXISTS reply_to_id BIGINT REFERENCES worldcall_messages(id) ON DELETE SET NULL");
  await pool.query("ALTER TABLE worldcall_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE worldcall_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE worldcall_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_messages_unread_idx ON worldcall_messages (recipient, sender, read_at) WHERE read_at IS NULL");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_messages_reply_idx ON worldcall_messages (reply_to_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_message_reactions (" +
    "message_id BIGINT NOT NULL REFERENCES worldcall_messages(id) ON DELETE CASCADE, " +
    "user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "reaction VARCHAR(8) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), " +
    "PRIMARY KEY (message_id,user_number,reaction))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_message_reactions_message_idx ON worldcall_message_reactions (message_id)");

  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_groups (" +
    "id BIGSERIAL PRIMARY KEY, name VARCHAR(60) NOT NULL, owner CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_group_members (" +
    "group_id BIGINT NOT NULL REFERENCES worldcall_groups(id) ON DELETE CASCADE, " +
    "user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "role VARCHAR(12) NOT NULL DEFAULT 'member', joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), " +
    "PRIMARY KEY (group_id,user_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_group_members_user_idx ON worldcall_group_members (user_number,group_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_group_messages (" +
    "id BIGSERIAL PRIMARY KEY, group_id BIGINT NOT NULL REFERENCES worldcall_groups(id) ON DELETE CASCADE, " +
    "sender CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "body VARCHAR(1000) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), edited_at TIMESTAMPTZ, deleted_at TIMESTAMPTZ)");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_group_messages_recent_idx ON worldcall_group_messages (group_id,created_at DESC,id DESC)");
  await pool.query("ALTER TABLE worldcall_group_messages ADD COLUMN IF NOT EXISTS reply_to_id BIGINT REFERENCES worldcall_group_messages(id) ON DELETE SET NULL");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_group_messages_reply_idx ON worldcall_group_messages (reply_to_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_group_message_reactions (" +
    "message_id BIGINT NOT NULL REFERENCES worldcall_group_messages(id) ON DELETE CASCADE, " +
    "user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "reaction VARCHAR(8) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), " +
    "PRIMARY KEY (message_id,user_number,reaction))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_group_message_reactions_message_idx ON worldcall_group_message_reactions (message_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_group_message_reads (" +
    "message_id BIGINT NOT NULL REFERENCES worldcall_group_messages(id) ON DELETE CASCADE, " +
    "user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE, " +
    "read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (message_id,user_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_group_message_reads_user_idx ON worldcall_group_message_reads (user_number,message_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_spaces (id BIGSERIAL PRIMARY KEY,name VARCHAR(60) NOT NULL,owner CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_space_members (space_id BIGINT NOT NULL REFERENCES worldcall_spaces(id) ON DELETE CASCADE,user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,role VARCHAR(12) NOT NULL DEFAULT 'member',joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(space_id,user_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_space_members_user_idx ON worldcall_space_members(user_number,space_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_space_channels (id BIGSERIAL PRIMARY KEY,space_id BIGINT NOT NULL REFERENCES worldcall_spaces(id) ON DELETE CASCADE,name VARCHAR(40) NOT NULL,created_by CHAR(8) NOT NULL REFERENCES worldcall_users(number),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(space_id,name))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_space_channels_space_idx ON worldcall_space_channels(space_id,id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_space_messages (id BIGSERIAL PRIMARY KEY,channel_id BIGINT NOT NULL REFERENCES worldcall_space_channels(id) ON DELETE CASCADE,sender CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,body VARCHAR(1000) NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_space_messages_recent_idx ON worldcall_space_messages(channel_id,created_at DESC,id DESC)");

  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_profiles (user_number CHAR(8) PRIMARY KEY REFERENCES worldcall_users(number) ON DELETE CASCADE,gamer_tag VARCHAR(24) NOT NULL DEFAULT '',preferred_game VARCHAR(60) NOT NULL DEFAULT '',platform VARCHAR(20) NOT NULL DEFAULT 'PC',status VARCHAR(24) NOT NULL DEFAULT 'Online',updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("ALTER TABLE worldcall_game_profiles ADD COLUMN IF NOT EXISTS discoverable BOOLEAN NOT NULL DEFAULT FALSE");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_profiles_discoverable_idx ON worldcall_game_profiles(discoverable,preferred_game,gamer_tag) WHERE discoverable=TRUE");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_parties (id BIGSERIAL PRIMARY KEY,name VARCHAR(50) NOT NULL,game VARCHAR(60) NOT NULL,platform VARCHAR(20) NOT NULL,invite_code CHAR(8) NOT NULL UNIQUE,owner CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,status VARCHAR(12) NOT NULL DEFAULT 'open',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_members (party_id BIGINT NOT NULL REFERENCES worldcall_game_parties(id) ON DELETE CASCADE,user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,role VARCHAR(12) NOT NULL DEFAULT 'member',joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(party_id,user_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_members_user_idx ON worldcall_game_party_members(user_number,party_id)");
  await pool.query("ALTER TABLE worldcall_game_party_members ADD COLUMN IF NOT EXISTS is_ready BOOLEAN NOT NULL DEFAULT FALSE");
  await pool.query("ALTER TABLE worldcall_game_parties ADD COLUMN IF NOT EXISTS launch_at TIMESTAMPTZ");

  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_invites (id BIGSERIAL PRIMARY KEY,party_id BIGINT NOT NULL REFERENCES worldcall_game_parties(id) ON DELETE CASCADE,invitee CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,inviter CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,status VARCHAR(12) NOT NULL DEFAULT 'pending',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(party_id,invitee))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_invites_inbox_idx ON worldcall_game_party_invites(invitee,status,created_at DESC)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_messages (id BIGSERIAL PRIMARY KEY,party_id BIGINT NOT NULL REFERENCES worldcall_game_parties(id) ON DELETE CASCADE,sender CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,body VARCHAR(500) NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_messages_recent_idx ON worldcall_game_party_messages(party_id,created_at DESC,id DESC)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_events (id BIGSERIAL PRIMARY KEY,party_id BIGINT NOT NULL REFERENCES worldcall_game_parties(id) ON DELETE CASCADE,title VARCHAR(60) NOT NULL,starts_at TIMESTAMPTZ NOT NULL,created_by CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_events_upcoming_idx ON worldcall_game_party_events(party_id,starts_at)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_event_rsvps (event_id BIGINT NOT NULL REFERENCES worldcall_game_party_events(id) ON DELETE CASCADE,user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,response VARCHAR(12) NOT NULL CHECK(response IN ('going','maybe','not_going')),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(event_id,user_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_event_rsvps_user_idx ON worldcall_game_party_event_rsvps(user_number,event_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_polls (id BIGSERIAL PRIMARY KEY,party_id BIGINT NOT NULL REFERENCES worldcall_game_parties(id) ON DELETE CASCADE,question VARCHAR(120) NOT NULL,created_by CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),closed_at TIMESTAMPTZ)");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_polls_recent_idx ON worldcall_game_party_polls(party_id,created_at DESC) WHERE closed_at IS NULL");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_poll_options (id BIGSERIAL PRIMARY KEY,poll_id BIGINT NOT NULL REFERENCES worldcall_game_party_polls(id) ON DELETE CASCADE,label VARCHAR(40) NOT NULL,position SMALLINT NOT NULL,UNIQUE(poll_id,position),UNIQUE(poll_id,label))");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_game_party_poll_votes (poll_id BIGINT NOT NULL REFERENCES worldcall_game_party_polls(id) ON DELETE CASCADE,option_id BIGINT NOT NULL REFERENCES worldcall_game_party_poll_options(id) ON DELETE CASCADE,user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(poll_id,user_number))");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_game_party_poll_votes_option_idx ON worldcall_game_party_poll_votes(option_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_productivity_items (id BIGSERIAL PRIMARY KEY,owner CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,kind VARCHAR(12) NOT NULL,title VARCHAR(120) NOT NULL,body VARCHAR(5000) NOT NULL DEFAULT '',due_at TIMESTAMPTZ,completed BOOLEAN NOT NULL DEFAULT FALSE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_productivity_owner_kind_due_idx ON worldcall_productivity_items(owner,kind,completed,due_at,updated_at DESC)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_app_settings (setting_key VARCHAR(60) PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_subscriptions (user_number CHAR(8) PRIMARY KEY REFERENCES worldcall_users(number) ON DELETE CASCADE,plan VARCHAR(12) NOT NULL CHECK(plan IN ('pro','ultimate')),status VARCHAR(12) NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','revoked')),starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),ends_at TIMESTAMPTZ,source VARCHAR(20) NOT NULL DEFAULT 'developer_grant',granted_by CHAR(8) REFERENCES worldcall_users(number) ON DELETE SET NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_subscriptions_expiry_idx ON worldcall_subscriptions(status,ends_at)");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_subscription_audit (id BIGSERIAL PRIMARY KEY,user_number CHAR(8) NOT NULL REFERENCES worldcall_users(number) ON DELETE CASCADE,actor_number CHAR(8) NOT NULL REFERENCES worldcall_users(number),action VARCHAR(20) NOT NULL,plan VARCHAR(12),ends_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS worldcall_support_access_events (id BIGSERIAL PRIMARY KEY,actor_number CHAR(8) NOT NULL,enabled BOOLEAN NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS worldcall_support_access_events_recent_idx ON worldcall_support_access_events(created_at DESC)");
  const maintenanceSetting = await pool.query("SELECT setting_value FROM worldcall_app_settings WHERE setting_key=$1",["maintenance_mode"]);
  maintenanceMode = maintenanceSetting.rows[0]?.setting_value === "true";
  databaseReady = true;
  console.log("WorldCall account database is ready.");
}
const databaseInit = pool ? initialiseAccountTables().catch(error => {
  databaseReady = false;
  console.error("WorldCall account database is unavailable:", error.message);
}) : Promise.resolve();
async function databaseSetupError() {
  await databaseInit;
  if (!pool) return "Permanent accounts are not configured yet. The WorldCall database must be connected in Render.";
  if (!databaseReady) return "The WorldCall account database is unavailable. Check the Render database connection.";
  return null;
}
function emailSetupError() {
  if (!env.BREVO_API_KEY || !env.EMAIL_FROM) return "Email verification is not configured yet. Add BREVO_API_KEY and EMAIL_FROM in Render.";
  if (!env.EMAIL_OTP_SECRET || env.EMAIL_OTP_SECRET.length < 32) return "Email verification needs a private EMAIL_OTP_SECRET of at least 32 characters in Render.";
  return null;
}
function normaliseEmail(value) { return String(value || "").trim().toLowerCase(); }
function ageBandFromDob(value) {
  const dob = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const date = new Date(dob + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== dob) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - date.getUTCFullYear();
  if (now.getUTCMonth() < date.getUTCMonth() ||
      (now.getUTCMonth() === date.getUTCMonth() && now.getUTCDate() < date.getUTCDate())) age--;
  if (age < 13 || age > 120) return null;
  if (age <= 15) return "13-15";
  if (age <= 17) return "16-17";
  if (age <= 24) return "18-24";
  return "25+";
}
function verificationDigest(email, code) {
  return crypto.createHmac("sha256", env.EMAIL_OTP_SECRET).update(email + ":" + code).digest("hex");
}
function secureStringEqual(left, right) {
  const a = Buffer.from(String(left || ""), "hex"), b = Buffer.from(String(right || ""), "hex");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a,b);
}
function escapeEmailHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  })[character]);
}
async function sendVerificationCode(email,name,code) {
  const safeName = escapeEmailHtml(name);
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "accept": "application/json",
      "api-key": env.BREVO_API_KEY,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sender: { name: "WorldCall", email: env.EMAIL_FROM },
      to: [{ email }],
      subject: "Your WorldCall email verification code",
      textContent: "Hi " + name + ", your WorldCall verification code is " + code + ". It expires in 10 minutes.",
      htmlContent: "<div style='font-family:Arial,sans-serif;background:#0b0d0b;color:#f1f3eb;padding:28px'>" +
        "<h2 style='color:#c6ed69'>Verify your WorldCall email</h2><p>Hi " + safeName + ", enter this code:</p>" +
        "<div style='font-size:32px;font-weight:700;letter-spacing:8px;padding:18px;background:#191d17;border-radius:12px;color:#c6ed69'>" + code + "</div>" +
        "<p>This code expires in 10 minutes. If you did not request it, ignore this email.</p></div>"
    })
  });

  if (!response.ok) {
    const details = await response.text();
    console.error("Brevo email API error:", response.status, details.slice(0, 1000));
    throw new Error("Brevo email API request failed with status " + response.status);
  }
}
async function sendPasswordResetLink(email,name,token) {
  const safeName=escapeEmailHtml(name);
  const base=String(env.PUBLIC_APP_URL||"https://worldcall.onrender.com").replace(/\/$/,"");
  const link=base+"/reset-password.html?token="+encodeURIComponent(token);
  const response=await fetch("https://api.brevo.com/v3/smtp/email",{
    method:"POST",
    headers:{"accept":"application/json","api-key":env.BREVO_API_KEY,"content-type":"application/json"},
    body:JSON.stringify({
      sender:{name:"WorldCall",email:env.EMAIL_FROM},
      to:[{email}],
      subject:"Reset your WorldCall password",
      textContent:"Hi "+name+", use this link to reset your WorldCall password: "+link+" . It expires in 20 minutes. If you did not request this, ignore this email.",
      htmlContent:"<div style='font-family:Arial,sans-serif;background:#0b0d0b;color:#f1f3eb;padding:28px'><h2 style='color:#c6ed69'>Reset your WorldCall password</h2><p>Hi "+safeName+",</p><p>We received a request to change your WorldCall password.</p><p><a href='"+link+"' style='display:inline-block;padding:14px 20px;background:#c6ed69;color:#10140d;text-decoration:none;border-radius:10px;font-weight:bold'>Accept & create new password</a></p><p>This secure link expires in 20 minutes and can be used only once.</p><p>If you did not request this, ignore this email. Your password will remain unchanged.</p></div>"
    })
  });
  if(!response.ok){
    const details=await response.text();
    console.error("Brevo password reset email error:",response.status,details.slice(0,1000));
    throw new Error("Password reset email delivery failed.");
  }
}
async function generateUniqueWorldCallNumber() {
  for (let i=0;i<25;i++) {
    const number=String(10000000+crypto.randomInt(0,90000000));
    const found=await pool.query("SELECT 1 FROM worldcall_users WHERE number=$1",[number]);
    if(!found.rowCount)return number;
  }
  throw new Error("Could not allocate a unique WorldCall ID.");
}
async function loadUserByNumber(number) {
  const id=String(number||"").trim();
  if(!/^\d{8}$/.test(id))return null;
  if(users.has(id))return users.get(id);
  if(!pool||!databaseReady)return null;
  const result=await pool.query("SELECT number,name,email,password_salt,password_hash,age_band,account_type,username,avatar_data,theme,profile_complete FROM worldcall_users WHERE number=$1",[id]);
  if(!result.rowCount)return null;
  const row=result.rows[0];
  const user={name:row.name,email:row.email,salt:row.password_salt,hash:row.password_hash,ageBand:row.age_band,accountType:row.account_type||"personal",username:row.username||("player_"+id),avatarData:row.avatar_data||null,theme:row.theme||"aurora",profileComplete:row.profile_complete===true};
  users.set(id,user);return user;
}
async function findUserByLoginIdentifier(identifier) {
  const value=String(identifier||"").trim();
  if(/^\d{8}$/.test(value))return loadUserByNumber(value);
  if(!pool||!databaseReady)return null;
  const result=await pool.query("SELECT number,name,email,password_salt,password_hash,age_band,account_type,username,avatar_data,theme,profile_complete FROM worldcall_users WHERE email=$1 OR LOWER(username)=LOWER($2)",[normaliseEmail(value),value]);
  if(!result.rowCount)return null;
  const row=result.rows[0];
  const id=String(row.number).trim();
  const user={name:row.name,email:row.email,salt:row.password_salt,hash:row.password_hash,ageBand:row.age_band,accountType:row.account_type||"personal",username:row.username||("player_"+id),avatarData:row.avatar_data||null,theme:row.theme||"aurora",profileComplete:row.profile_complete===true};
  users.set(id,user);return user;
}
function sessionTokenHash(token) { return crypto.createHash("sha256").update(String(token||"")).digest("hex"); }
async function createRememberSession(number) {
  const token=crypto.randomBytes(32).toString("base64url");
  await pool.query("INSERT INTO worldcall_sessions (token_hash,user_number,expires_at) VALUES ($1,$2,NULL)",[sessionTokenHash(token),number]);
  return token;
}
function verifyPassword(password,user) {
  try {
    const actual=Buffer.from(passwordHash(String(password||""),user.salt),"hex");
    const expected=Buffer.from(user.hash,"hex");
    return actual.length===expected.length&&actual.length>0&&crypto.timingSafeEqual(actual,expected);
  } catch (_) { return false; }
}
async function markGroupMessagesRead(groupId,reader) {
  const inserted=await pool.query(
    "INSERT INTO worldcall_group_message_reads (message_id,user_number) " +
    "SELECT m.id,$2 FROM worldcall_group_messages m " +
    "WHERE m.group_id=$1 AND m.sender<>$2 AND m.deleted_at IS NULL " +
    "ON CONFLICT (message_id,user_number) DO NOTHING RETURNING message_id",
    [groupId,reader]);
  if(!inserted.rowCount)return [];
  const ids=inserted.rows.map(row=>String(row.message_id));
  const counts=await pool.query(
    "SELECT r.message_id,COUNT(*)::int AS count FROM worldcall_group_message_reads r " +
    "JOIN worldcall_group_messages m ON m.id=r.message_id " +
    "WHERE m.group_id=$1 AND r.message_id=ANY($2::bigint[]) GROUP BY r.message_id",
    [groupId,ids]);
  const reads=counts.rows.map(row=>({messageId:String(row.message_id),count:Number(row.count)||0}));
  const recipients=await pool.query(
    "SELECT user_number FROM worldcall_group_members WHERE group_id=$1 AND user_number<>$2",
    [groupId,reader]);
  const payload={groupId:String(groupId),reader,name:publicUser(reader)?.name||"Group member",reads};
  for(const member of recipients.rows){
    const target=online.get(String(member.user_number).trim());
    if(target)io.to(target).emit("group-messages-read",payload);
  }
  return reads;
}

app.post("/api/password-reset/request", async (req,res)=>{
  try{
    const dbError=await databaseSetupError();
    if(dbError)return res.status(503).json({ok:false,error:dbError});
    const identifier=String(req.body?.identifier||"").trim();
    if(!identifier||identifier.length>254)return res.status(400).json({ok:false,error:"Enter your WorldCall ID, username or registered email."});
    const user=await findUserByLoginIdentifier(identifier);
    // Always return the same public response so account existence is not disclosed.
    const generic={ok:true,message:"If an account matches those details, a password reset link will be sent to its registered email."};
    if(!user)return res.json(generic);
    const number=String((await pool.query("SELECT number FROM worldcall_users WHERE email=$1",[normaliseEmail(user.email)])).rows[0]?.number||"").trim();
    if(!/^\d{8}$/.test(number))return res.json(generic);
    const prior=await pool.query("SELECT last_sent_at FROM worldcall_password_resets WHERE user_number=$1",[number]);
    if(prior.rowCount&&Date.now()-new Date(prior.rows[0].last_sent_at).getTime()<60000)return res.json(generic);
    const token=crypto.randomBytes(32).toString("base64url");
    await pool.query("INSERT INTO worldcall_password_resets(user_number,token_hash,expires_at,last_sent_at,attempts) VALUES($1,$2,NOW()+INTERVAL '20 minutes',NOW(),0) ON CONFLICT(user_number) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,last_sent_at=EXCLUDED.last_sent_at,attempts=0",[number,sessionTokenHash(token)]);
    try{await sendPasswordResetLink(user.email,user.name,token);}
    catch(error){
      await pool.query("DELETE FROM worldcall_password_resets WHERE user_number=$1",[number]);
      console.error("WorldCall password reset email failed:",error.message);
      return res.status(503).json({ok:false,error:"WorldCall could not send the reset email. Please try again later."});
    }
    return res.json(generic);
  }catch(error){
    console.error("WorldCall password reset request error:",error.message);
    return res.status(500).json({ok:false,error:"Could not start password recovery. Please try again."});
  }
});
app.post("/api/password-reset/confirm",async(req,res)=>{
  const client=pool?await pool.connect():null;
  try{
    const dbError=await databaseSetupError();
    if(dbError)return res.status(503).json({ok:false,error:dbError});
    const token=String(req.body?.token||"");
    const password=String(req.body?.password||"");
    if(!/^[A-Za-z0-9_-]{40,60}$/.test(token))return res.status(400).json({ok:false,error:"This reset link is invalid or has expired. Request a new one."});
    if(password.length<8||password.length>128)return res.status(400).json({ok:false,error:"Use a password between 8 and 128 characters."});
    await client.query("BEGIN");
    const found=await client.query("SELECT user_number FROM worldcall_password_resets WHERE token_hash=$1 AND expires_at>NOW() FOR UPDATE",[sessionTokenHash(token)]);
    if(!found.rowCount){
      await client.query("ROLLBACK");
      return res.status(400).json({ok:false,error:"This reset link is invalid or has expired. Request a new one."});
    }
    const number=String(found.rows[0].user_number).trim();
    const salt=crypto.randomBytes(16).toString("hex");
    const hash=passwordHash(password,salt);
    await client.query("UPDATE worldcall_users SET password_salt=$2,password_hash=$3 WHERE number=$1",[number,salt,hash]);
    await client.query("DELETE FROM worldcall_password_resets WHERE user_number=$1",[number]);
    await client.query("DELETE FROM worldcall_sessions WHERE user_number=$1",[number]);
    await client.query("COMMIT");
    const user=await loadUserByNumber(number);
    if(user){user.salt=salt;user.hash=hash;users.set(number,user);}
    const activeSocket=online.get(number);
    if(activeSocket)io.to(activeSocket).emit("session-ended");
    return res.json({ok:true,message:"Your WorldCall password has been changed. Please log in with your new password."});
  }catch(error){
    if(client)try{await client.query("ROLLBACK");}catch(_){}
    console.error("WorldCall password reset confirmation error:",error.message);
    return res.status(500).json({ok:false,error:"The password could not be changed. Please request a new link and try again."});
  }finally{client?.release();}
});
app.get("/api/config", (_req, res) => res.json({ pstnReady }));
app.get("/api/push-config", (_req,res)=>res.set("Cache-Control","no-store").json({enabled:pushConfigured,publicKey:pushConfigured?env.WORLDCALL_VAPID_PUBLIC_KEY:null}));
app.get("/api/maintenance", (_req, res) => res.set("Cache-Control","no-store").json({enabled:maintenanceMode,message:"WorldCall is currently under development."}));
app.post("/api/voice-token", (req, res) => {
  if (maintenanceMode) return res.status(503).json({error:"WorldCall is currently under development."});
  if (!pstnReady) return res.status(503).json({
    error: "Calling ordinary phone numbers is not configured yet. A telecom provider account, paid voice service, and verified phone number are required."
  });
  const identity = String(req.body.identity || "");
  if (!/^[a-zA-Z0-9_-]{1,50}$/.test(identity)) return res.status(400).json({error:"Invalid identity"});
  const AccessToken = twilio.jwt.AccessToken;
  const VoiceGrant = AccessToken.VoiceGrant;
  const token = new AccessToken(env.TWILIO_ACCOUNT_SID, env.TWILIO_API_KEY_SID,
    env.TWILIO_API_KEY_SECRET, { identity, ttl: 3600 });
  token.addGrant(new VoiceGrant({ outgoingApplicationSid: env.TWILIO_TWIML_APP_SID }));
  res.json({ token: token.toJwt() });
});

// Twilio Voice webhook: configure your TwiML App voice URL as https://YOUR-DOMAIN/voice/outbound
app.post("/voice/outbound", express.urlencoded({ extended: false }), (req, res) => {
  if (!env.TWILIO_PHONE_NUMBER) return res.status(503).send("Voice provider is not configured.");
  const to = String(req.body.To || "");
  if (!/^\\+[1-9]\d{7,14}$/.test(to)) return res.status(400).send("Use international format, e.g. +14155550123");
  const response = new twilio.twiml.VoiceResponse();
  const dial = response.dial({ callerId: env.TWILIO_PHONE_NUMBER });
  dial.number(to);
  res.type("text/xml").send(response.toString());
});

io.on("connection", socket => {
  socket.use((packet,next)=>{
    if(maintenanceMode && sessions.has(socket.id) && packet[0]!=="restore-session" && !isWorldCallDeveloperSocket(socket)) return next(new Error("WorldCall is currently under development."));
    next();
  });
  socket.on("rtc-config",(_payload={},reply=()=>{})=>{
    const from=sessions.get(socket.id);
    if(!from)return reply({ok:false,error:"Sign in first."});
    const iceServers=[
      {urls:"stun:stun.l.google.com:19302"},
      {urls:"stun:stun.cloudflare.com:3478"}
    ];
    const turnUrls=String(env.WORLDCALL_TURN_URLS||"").split(",").map(value=>value.trim()).filter(Boolean);
    const turnUsername=String(env.WORLDCALL_TURN_USERNAME||"").trim();
    const turnCredential=String(env.WORLDCALL_TURN_CREDENTIAL||"");
    if(turnUrls.length&&turnUsername&&turnCredential)iceServers.push({urls:turnUrls,username:turnUsername,credential:turnCredential});
    reply({ok:true,iceServers});
  });
  const presenceRoom = "worldcall-presence";
  const publishPresence = number => {
    const user = publicUser(number);
    if (user) io.to(presenceRoom).emit("presence-update", {...user, status: presenceStates.get(String(number)) || "Available"});
  };
  async function deliverPendingCallInvites(number) {
    if (!pool || !databaseReady) return;
    try {
      const result = await pool.query("SELECT i.invite_id,i.room_id,i.from_number,u.name,u.username,u.avatar_data,u.theme,u.profile_complete FROM worldcall_call_invites i JOIN worldcall_users u ON u.number=i.from_number WHERE i.to_number=$1 AND i.status='pending' AND i.expires_at>NOW() ORDER BY i.created_at DESC LIMIT 20",[number]);
      for (const row of result.rows) {
        const callerNumber=String(row.from_number).trim();
        if (String(row.room_id).startsWith("direct:")) {
          socket.emit("incoming-call",{from:publicUser(callerNumber),inviteId:row.invite_id,expiresIn:600000});
          continue;
        }
        const room=privateCallRooms.get(row.room_id);
        if (!room) { await pool.query("UPDATE worldcall_call_invites SET status='expired' WHERE invite_id=$1",[row.invite_id]); continue; }
        pendingPrivateCallInvites.set(row.invite_id,{inviteId:row.invite_id,roomId:row.room_id,from:callerNumber,to:String(number),toSocketId:socket.id,createdAt:Date.now()});
        socket.emit("private-call-invitation",{inviteId:row.invite_id,roomId:row.room_id,from:publicUser(callerNumber),expiresIn:600000});
      }
    } catch(error) { console.error("WorldCall pending call delivery failed:",error.message); }
  }
  const joinPresence = number => {
    socket.join(presenceRoom);
    socket.emit("presence-snapshot", [...online.keys()].map(id => ({...publicUser(id), status: presenceStates.get(String(id)) || "Available"})).filter(user => user && user.number !== String(number)));
    presenceStates.set(String(number), presenceStates.get(String(number)) || "Available");
    publishPresence(number);
  };
  socket.on("register-push-subscription",async ({subscription}={},reply=()=>{})=>{
    try {
      const from=sessions.get(socket.id);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!pushConfigured)return reply({ok:false,error:"Push notifications are not configured on the WorldCall server yet."});
      const endpoint=String(subscription?.endpoint||"");
      const p256dh=String(subscription?.keys?.p256dh||""),auth=String(subscription?.keys?.auth||"");
      if(!endpoint.startsWith("https://")||endpoint.length>2048||!p256dh||!auth)return reply({ok:false,error:"The browser returned an invalid notification subscription."});
      await pool.query("INSERT INTO worldcall_push_subscriptions(user_number,endpoint,p256dh,auth,updated_at) VALUES($1,$2,$3,$4,NOW()) ON CONFLICT(endpoint) DO UPDATE SET user_number=EXCLUDED.user_number,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,updated_at=NOW()",[from,endpoint,p256dh,auth]);
      reply({ok:true});
    } catch(error){console.error("WorldCall push subscription error:",error.message);reply({ok:false,error:"This device could not be registered for call notifications."});}
  });
  socket.on("load-pending-call-invites",async (_payload={},reply=()=>{})=>{
    const from=sessions.get(socket.id);
    if(!from)return reply({ok:false,error:"Sign in first."});
    await deliverPendingCallInvites(from);reply({ok:true});
  });
  socket.on("load-presence", () => {
    const from = sessions.get(socket.id);
    if (!from) return;
    socket.join(presenceRoom);
    socket.emit("presence-snapshot", [...online.keys()].map(id => ({...publicUser(id), status: presenceStates.get(String(id)) || "Available"})).filter(user => user && user.number !== String(from)));
  });
  socket.on("set-presence", ({status} = {}, reply = () => {}) => {
    const from = sessions.get(socket.id);
    if (!from) return reply({ok:false, error:"Sign in first."});
    if (!["Available","Busy","Away","Gaming"].includes(status)) return reply({ok:false, error:"Choose a valid presence status."});
    presenceStates.set(String(from), status);
    publishPresence(from);
    reply({ok:true, status});
  });

  socket.on("register", async (payload = {}, reply = () => {}) => {
    try {
      const dbError=await databaseSetupError(); if(dbError)return reply({ok:false,error:dbError});
      const mailError=emailSetupError(); if(mailError)return reply({ok:false,error:mailError});
      const requestedEmail=normaliseEmail(payload.email);
      if(maintenanceMode && requestedEmail!==DEVELOPER_EMAIL)return reply({ok:false,error:"WorldCall is currently under development. Please check back later."});
      const name=String(payload.name||"").trim().slice(0,30);
      const email=normaliseEmail(payload.email);
      const password=String(payload.password||"");
      const ageBand=ageBandFromDob(payload.dob);
      if(name.length<2)return reply({ok:false,error:"Enter a display name with at least 2 characters."});
      if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({ok:false,error:"Enter a valid email address."});
      if(password.length<8||password.length>128)return reply({ok:false,error:"Use a password between 8 and 128 characters."});
      if(!ageBand)return reply({ok:false,error:"Enter a valid date of birth. Personal accounts are available from age 13."});
      const existing=await pool.query("SELECT 1 FROM worldcall_users WHERE email=$1",[email]);
      if(existing.rowCount)return reply({ok:false,error:"An account already uses this email. Choose Log in instead."});
      const previous=await pool.query("SELECT last_sent_at FROM worldcall_pending_signups WHERE email=$1",[email]);
      if(previous.rowCount&&Date.now()-new Date(previous.rows[0].last_sent_at).getTime()<60000)
        return reply({ok:false,error:"A verification email was just sent. Wait one minute before requesting another."});
      const salt=crypto.randomBytes(16).toString("hex");
      const code=String(crypto.randomInt(0,1000000)).padStart(6,"0");
      const digest=verificationDigest(email,code);
      await pool.query(
        "INSERT INTO worldcall_pending_signups (email,name,password_salt,password_hash,age_band,verification_hash,expires_at,last_sent_at,attempts) "+
        "VALUES ($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '10 minutes',NOW(),0) "+
        "ON CONFLICT (email) DO UPDATE SET name=EXCLUDED.name,password_salt=EXCLUDED.password_salt,password_hash=EXCLUDED.password_hash,age_band=EXCLUDED.age_band,verification_hash=EXCLUDED.verification_hash,expires_at=EXCLUDED.expires_at,last_sent_at=EXCLUDED.last_sent_at,attempts=0",
        [email,name,salt,passwordHash(password,salt),ageBand,digest]
      );
      try { await sendVerificationCode(email,name,code); }
      catch(mailError) {
        await pool.query("DELETE FROM worldcall_pending_signups WHERE email=$1",[email]);
        console.error("WorldCall verification email failed:",mailError.message);
        return reply({ok:false,error:"WorldCall could not send the verification email. Check the mail settings and try again."});
      }
      reply({ok:true,pending:true,email});
    } catch(error) {
      console.error("WorldCall registration error:",error.message);
      reply({ok:false,error:"Account creation could not be started. Please try again."});
    }
  });

  socket.on("verify-email", async (payload = {}, reply = () => {}) => {
    try {
      const dbError=await databaseSetupError(); if(dbError)return reply({ok:false,error:dbError});
      const mailError=emailSetupError(); if(mailError)return reply({ok:false,error:mailError});
      const email=normaliseEmail(payload.email);
      if(maintenanceMode && email!==DEVELOPER_EMAIL)return reply({ok:false,error:"WorldCall is currently under development. Please check back later."});
      const code=String(payload.code||"").trim();
      if(!/^[0-9]{6}$/.test(code))return reply({ok:false,error:"Enter the 6-digit verification code from your email."});
      const result=await pool.query("SELECT * FROM worldcall_pending_signups WHERE email=$1",[email]);
      if(!result.rowCount)return reply({ok:false,error:"No pending signup was found. Start registration again."});
      const pending=result.rows[0];
      if(new Date(pending.expires_at).getTime()<=Date.now()) {
        await pool.query("DELETE FROM worldcall_pending_signups WHERE email=$1",[email]);
        return reply({ok:false,error:"That code expired. Start registration again to receive a new one."});
      }
      if(Number(pending.attempts)>=5) {
        await pool.query("DELETE FROM worldcall_pending_signups WHERE email=$1",[email]);
        return reply({ok:false,error:"Too many incorrect attempts. Start registration again."});
      }
      if(!secureStringEqual(verificationDigest(email,code),pending.verification_hash)) {
        const attempts=Number(pending.attempts||0)+1;
        await pool.query("UPDATE worldcall_pending_signups SET attempts=$2 WHERE email=$1",[email,attempts]);
        if(attempts>=5)await pool.query("DELETE FROM worldcall_pending_signups WHERE email=$1",[email]);
        return reply({ok:false,error:attempts>=5?"Too many incorrect attempts. Start registration again.":"That code is not correct. Check your email and try again."});
      }
      let accountNumber=null,insertedUser=null;
      for(let i=0;i<10;i++) {
        const candidate=await generateUniqueWorldCallNumber();
        try {
          await pool.query(
            "INSERT INTO worldcall_users (number,name,email,password_salt,password_hash,age_band,account_type,email_verified_at,username,theme) VALUES ($1,$2,$3,$4,$5,$6,'personal',NOW(),$7,'aurora')",
            [candidate,pending.name,email,pending.password_salt,pending.password_hash,pending.age_band,"player_"+candidate]
          );
          accountNumber=candidate;
          insertedUser={name:pending.name,email,salt:pending.password_salt,hash:pending.password_hash,ageBand:pending.age_band,accountType:"personal",username:"player_"+candidate,avatarData:null,theme:"aurora",profileComplete:false};
          break;
        } catch(insertError) {
          if(insertError.code==="23505"&&String(insertError.constraint||"").includes("number"))continue;
          if(insertError.code==="23505")return reply({ok:false,error:"An account already uses this email. Please log in."});
          throw insertError;
        }
      }
      if(!accountNumber)throw new Error("Could not create a unique WorldCall ID.");
      await pool.query("DELETE FROM worldcall_pending_signups WHERE email=$1",[email]);
      users.set(accountNumber,insertedUser);
      const old=online.get(accountNumber); if(old&&old!==socket.id)io.to(old).emit("session-ended");
      online.set(accountNumber,socket.id);sessions.set(socket.id,accountNumber);joinPresence(accountNumber);
      reply({ok:true,user:publicUser(accountNumber)});
      deliverPendingCallInvites(accountNumber);
    } catch(error) {
      console.error("WorldCall email verification error:",error.message);
      reply({ok:false,error:"Email verification could not be completed. Please try again."});
    }
  });

  socket.on("resend-verification", async (payload = {}, reply = () => {}) => {
    try {
      const dbError=await databaseSetupError(); if(dbError)return reply({ok:false,error:dbError});
      const mailError=emailSetupError(); if(mailError)return reply({ok:false,error:mailError});
      const email=normaliseEmail(payload.email);
      const result=await pool.query("SELECT name,last_sent_at FROM worldcall_pending_signups WHERE email=$1",[email]);
      if(!result.rowCount)return reply({ok:false,error:"No pending signup was found. Start registration again."});
      const pending=result.rows[0];
      if(Date.now()-new Date(pending.last_sent_at).getTime()<60000)
        return reply({ok:false,error:"Please wait one minute before requesting another code."});
      const code=String(crypto.randomInt(0,1000000)).padStart(6,"0");
      await sendVerificationCode(email,pending.name,code);
      await pool.query(
        "UPDATE worldcall_pending_signups SET verification_hash=$2,expires_at=NOW()+INTERVAL '10 minutes',last_sent_at=NOW(),attempts=0 WHERE email=$1",
        [email,verificationDigest(email,code)]
      );
      reply({ok:true,message:"A new verification code was sent."});
    } catch(error) {
      console.error("WorldCall resend error:",error.message);
      reply({ok:false,error:"A new verification email could not be sent. Please try again."});
    }
  });

  socket.on("restore-session", async (payload = {}, reply = () => {}) => {
    try {
      const dbError=await databaseSetupError(); if(dbError)return reply({ok:false,error:dbError});
      const token=String(payload.token||"");
      if(token.length<40||token.length>100)return reply({ok:false,error:"Saved login expired. Please sign in again."});
      const found=await pool.query("SELECT user_number FROM worldcall_sessions WHERE token_hash=$1 AND (expires_at IS NULL OR expires_at>NOW())",[sessionTokenHash(token)]);
      if(!found.rowCount)return reply({ok:false,error:"Saved login expired. Please sign in again."});
      const number=String(found.rows[0].user_number).trim(), user=await loadUserByNumber(number);
      if(!user)return reply({ok:false,error:"This account could not be restored. Please sign in again."});
      const old=online.get(number); if(old&&old!==socket.id)io.to(old).emit("session-ended");
      users.set(number,user);online.set(number,socket.id);sessions.set(socket.id,number);joinPresence(number);
      reply({ok:true,user:publicUser(number)});
      deliverPendingCallInvites(number);
    } catch(error) {
      console.error("WorldCall saved-session restore error:",error.message);
      reply({ok:false,error:"Saved login could not be restored. Please sign in again."});
    }
  });

  socket.on("logout", async (payload = {}, reply = () => {}) => {
    try {
      const token=String(payload.token||"");
      if(token.length>=40&&token.length<=100&&pool&&databaseReady)
        await pool.query("DELETE FROM worldcall_sessions WHERE token_hash=$1",[sessionTokenHash(token)]);
      const number=sessions.get(socket.id);
      if(number&&online.get(number)===socket.id){
        online.delete(number);presenceStates.delete(number);
        io.to(presenceRoom).emit("presence-update",{number,status:"Offline"});
      }
      socket.leave(presenceRoom);
      sessions.delete(socket.id);
      reply({ok:true});
    } catch(error) {
      console.error("WorldCall logout error:",error.message);
      reply({ok:false,error:"Could not finish signing out on the server."});
    }
  });

  socket.on("login", async (payload = {}, reply = () => {}) => {
    try {
      const dbError=await databaseSetupError(); if(dbError)return reply({ok:false,error:dbError});
      const identifier=String(payload.identifier||payload.number||"").trim();
      const user=await findUserByLoginIdentifier(identifier);
      if(!user||!verifyPassword(payload.password,user))
        return reply({ok:false,error:"WorldCall ID or email, or password, is incorrect."});
      if(maintenanceMode && normaliseEmail(user.email)!==DEVELOPER_EMAIL)return reply({ok:false,error:"WorldCall is currently under development. Please check back later."});
      let number=identifier;
      if(!/^[0-9]{8}$/.test(identifier)) {
        const found=await pool.query("SELECT number FROM worldcall_users WHERE email=$1 OR LOWER(username)=LOWER($2)",[normaliseEmail(identifier),identifier]);
        number=found.rows[0]?.number;
      }
      if(!number)return reply({ok:false,error:"This account could not be found. Please try again."});
      number=String(number).trim();
      const old=online.get(number); if(old&&old!==socket.id)io.to(old).emit("session-ended");
      users.set(number,user);online.set(number,socket.id);sessions.set(socket.id,number);joinPresence(number);
      const sessionToken=payload.remember===true?await createRememberSession(number):null;
      reply({ok:true,user:publicUser(number),sessionToken});
      deliverPendingCallInvites(number);
    } catch(error) {
      console.error("WorldCall login error:",error.message);
      reply({ok:false,error:"Login could not be completed. Please try again."});
    }
  });
  socket.on("save-profile",async ({name,username,avatarData,theme}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);
      if(!from)return reply({ok:false,error:"Sign in first."});
      const cleanName=String(name||"").trim().replace(/\s+/g," ").slice(0,30);
      const cleanUsername=String(username||"").trim().toLowerCase();
      const cleanTheme=String(theme||"aurora");
      const image=avatarData==null||avatarData===""?null:String(avatarData);
      if(cleanName.length<2)return reply({ok:false,error:"Display name must have at least 2 characters."});
      if(!/^[a-z0-9_]{3,20}$/.test(cleanUsername))return reply({ok:false,error:"Username must be 3–20 characters using lowercase letters, numbers or underscores."});
      if(!["aurora","violet","cyber","emerald"].includes(cleanTheme))return reply({ok:false,error:"Choose one of the available themes."});
      if(image&&(image.length>380000||!["data:image/jpeg;base64,","data:image/png;base64,","data:image/webp;base64,"].some(prefix=>image.startsWith(prefix))||!/^[A-Za-z0-9+/]+={0,2}$/.test(image.slice(image.indexOf(",")+1))))
        return reply({ok:false,error:"Profile photo must be a small JPG, PNG or WebP image."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const updated=await pool.query(
        "UPDATE worldcall_users SET name=$2,username=$3,avatar_data=$4,theme=$5,profile_complete=TRUE WHERE number=$1 RETURNING number,name,username,avatar_data,theme,profile_complete",
        [from,cleanName,cleanUsername,image,cleanTheme]
      );
      if(!updated.rowCount)return reply({ok:false,error:"Your account could not be found."});
      const row=updated.rows[0],cached=users.get(from);
      if(cached){cached.name=row.name;cached.username=row.username;cached.avatarData=row.avatar_data||null;cached.theme=row.theme;cached.profileComplete=true;}
      reply({ok:true,user:publicUser(from)});
    }catch(error){
      if(error.code==="23505")return reply({ok:false,error:"That username is already taken. Try another one."});
      console.error("WorldCall profile update error:",error.message);
      reply({ok:false,error:"Your profile could not be saved. Please try again."});
    }
  });

  socket.on("load-friend-nicknames",async (_payload={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);
      if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const result=await pool.query("SELECT friend_number,nickname FROM worldcall_contact_nicknames WHERE owner_number=$1 ORDER BY updated_at DESC",[from]);
      reply({ok:true,nicknames:result.rows.map(row=>({number:String(row.friend_number).trim(),nickname:row.nickname}))});
    }catch(error){
      console.error("WorldCall nickname list error:",error.message);
      reply({ok:false,error:"Friend nicknames could not be loaded."});
    }
  });

  socket.on("set-friend-nickname",async ({number,nickname}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),friend=String(number||"").trim(),name=String(nickname||"").trim().replace(/\s+/g," ").slice(0,30);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[0-9]{8}$/.test(friend)||friend===from)return reply({ok:false,error:"Choose a valid friend."});
      if(String(nickname||"").trim().length>30)return reply({ok:false,error:"Nicknames can be up to 30 characters."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const exists=await pool.query("SELECT 1 FROM worldcall_users WHERE number=$1",[friend]);
      if(!exists.rowCount)return reply({ok:false,error:"That WorldCall account was not found."});
      if(!name){
        await pool.query("DELETE FROM worldcall_contact_nicknames WHERE owner_number=$1 AND friend_number=$2",[from,friend]);
        return reply({ok:true,number:friend,nickname:null});
      }
      await pool.query("INSERT INTO worldcall_contact_nicknames(owner_number,friend_number,nickname) VALUES($1,$2,$3) ON CONFLICT(owner_number,friend_number) DO UPDATE SET nickname=EXCLUDED.nickname,updated_at=NOW()",[from,friend,name]);
      reply({ok:true,number:friend,nickname:name});
    }catch(error){
      console.error("WorldCall nickname update error:",error.message);
      reply({ok:false,error:"That nickname could not be saved."});
    }
  });

  socket.on("lookup-user",async ({number},reply=()=>{})=>{
    try {
      const from=sessions.get(socket.id),id=String(number||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^\d{8}$/.test(id))return reply({ok:false,error:"Enter a valid 8-digit WorldCall ID."});
      if(id===from)return reply({ok:false,error:"You cannot add yourself."});
      const user=await loadUserByNumber(id);
      if(!user)return reply({ok:false,error:"No WorldCall account exists with that ID."});
      reply({ok:true,user:publicUser(id)});
    } catch(error) {
      console.error("WorldCall contact lookup failed:",error.message);
      reply({ok:false,error:"Could not look up that WorldCall ID. Try again."});
    }
  });
  socket.on("call-user",async ({to},reply=()=>{})=>{
    try {
      const from=sessions.get(socket.id);to=String(to||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      const targetUser=await loadUserByNumber(to);
      if(!targetUser)return reply({ok:false,error:"WorldCall ID not found."});
      if(to===from)return reply({ok:false,error:"You cannot call yourself."});
      const target=online.get(to);
      if(!target){
        if(!pool||!databaseReady)return reply({ok:false,error:"Offline call invitations need the WorldCall database to be ready."});
        const inviteId=crypto.randomUUID();
        await pool.query("INSERT INTO worldcall_call_invites(invite_id,room_id,from_number,to_number,expires_at) VALUES($1,$2,$3,$4,NOW()+INTERVAL '10 minutes')",[inviteId,"direct:"+inviteId,from,to]);
        const pushResult=await sendWorldCallPush(to,{title:"Incoming WorldCall call",body:(publicUser(from)?.name||"A WorldCall member")+" is calling. Open WorldCall to answer.",url:"/?incoming=call&inviteId="+encodeURIComponent(inviteId),tag:"worldcall-direct-"+inviteId,inviteId});
        return reply({ok:true,pending:true,inviteId,to:publicUser(to),pushSent:pushResult?.sent||0});
      }
      io.to(target).emit("incoming-call",{from:publicUser(from)});
      reply({ok:true,to:publicUser(to)});
    } catch(error) {
      console.error("WorldCall call lookup failed:",error.message);
      reply({ok:false,error:"Could not start the call. Please try again."});
    }
  });
  socket.on("respond-direct-call-invite",async({inviteId,accepted}={},reply=()=>{})=>{
    try{
      const recipient=sessions.get(socket.id),id=String(inviteId||"");
      if(!recipient||!id)return reply({ok:false,error:"Sign in first."});
      const found=await pool.query("SELECT invite_id,from_number,to_number FROM worldcall_call_invites WHERE invite_id=$1 AND room_id=$2 AND status='pending' AND expires_at>NOW()",[id,"direct:"+id]);
      const invite=found.rows[0];
      if(!invite||String(invite.to_number).trim()!==recipient)return reply({ok:false,error:"This call invitation has expired."});
      await pool.query("UPDATE worldcall_call_invites SET status=$2 WHERE invite_id=$1 AND status='pending'",[id,accepted===true?"answered":"declined"]);
      const callerNumber=String(invite.from_number).trim(),callerSocket=online.get(callerNumber);
      if(callerSocket)io.to(callerSocket).emit(accepted===true?"direct-call-accepted":"direct-call-declined",{inviteId:id,from:publicUser(recipient)});
      reply({ok:true,accepted:accepted===true});
    }catch(error){console.error("WorldCall direct call response failed:",error.message);reply({ok:false,error:"Could not respond to this call. Try again."});}
  });
  socket.on("signal",({to,data})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(from && target) io.to(target).emit("signal",{from,data});
  });
  socket.on("screen-share-state",({to,active,kind})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(!from||!target||!users.has(String(to||"")))return;
    io.to(target).emit("screen-share-state",{from,active:active===true,kind:kind==="camera"?"camera":"screen"});
  });
  socket.on("page-control-request",({to},reply=()=>{})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(!from)return reply({ok:false,error:"Sign in again before requesting access."});
    if(!target)return reply({ok:false,error:"The other participant is offline."});
    io.to(target).emit("page-control-request",{from});
    reply({ok:true});
  });
  socket.on("page-control-response",({to,approved},reply=()=>{})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(!from)return reply({ok:false,error:"Sign in again before responding."});
    if(!target)return reply({ok:false,error:"The other participant is offline."});
    io.to(target).emit("page-control-response",{from,approved:approved===true});
    reply({ok:true});
  });
  socket.on("page-control-revoke",({to},reply=()=>{})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(!from)return reply({ok:false,error:"Sign in again before revoking access."});
    if(!target)return reply({ok:false,error:"The other participant is offline."});
    io.to(target).emit("page-control-revoke",{from});
    reply({ok:true});
  });
  socket.on("page-control-pointer",({to,x,y})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(!from||!target||!Number.isFinite(x)||!Number.isFinite(y))return;
    io.to(target).volatile.emit("page-control-pointer",{from,x:Math.max(0,Math.min(1,x)),y:Math.max(0,Math.min(1,y))});
  });
  socket.on("page-control-pointer-hide",({to})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(from&&target)io.to(target).emit("page-control-pointer-hide",{from});
  });
  socket.on("meeting-hand",({to,raised})=>{
    const from=sessions.get(socket.id),target=online.get(String(to||""));
    if(from&&target)io.to(target).emit("meeting-hand",{from,raised:raised===true});
  });
  socket.on("meeting-poll",({to,poll})=>{
    const from=sessions.get(socket.id),target=online.get(String(to||""));
    if(!from||!target||!poll||typeof poll.question!=="string"||!Array.isArray(poll.options)||poll.options.length<2||poll.options.length>4)return;
    const safe={id:String(poll.id||"").slice(0,40),question:poll.question.trim().slice(0,120),options:poll.options.map(x=>String(x).trim().slice(0,50))};
    if(!safe.question||safe.options.some(x=>!x))return;
    io.to(target).emit("meeting-poll",{from,poll:safe});
  });
  socket.on("meeting-poll-vote",({to,pollId,index})=>{
    const from=sessions.get(socket.id),target=online.get(String(to||""));
    if(from&&target&&typeof pollId==="string"&&pollId.length<=40&&Number.isInteger(index)&&index>=0&&index<4)
      io.to(target).emit("meeting-poll-vote",{from,pollId,index});
  });
  socket.on("meeting-timer-start",({to,seconds})=>{
    const from=sessions.get(socket.id),target=online.get(String(to||""));
    if(from&&target&&Number.isFinite(seconds))io.to(target).emit("meeting-timer-start",{from,seconds:Math.max(30,Math.min(3600,Math.round(seconds)))});
  });
  socket.on("meeting-timer-stop",({to})=>{
    const from=sessions.get(socket.id),target=online.get(String(to||""));
    if(from&&target)io.to(target).emit("meeting-timer-stop",{from});
  });
  socket.on("board-stroke",({to,a,b,color,width})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(!from||!target||!a||!b||![a.x,a.y,b.x,b.y].every(Number.isFinite))return;
    const point=p=>({x:Math.max(0,Math.min(1,p.x)),y:Math.max(0,Math.min(1,p.y))});
    const safeColor=/^#[0-9a-f]{6}$/i.test(String(color||""))?color:"#7c6cff";
    io.to(target).emit("board-stroke",{from,a:point(a),b:point(b),color:safeColor,width:Math.max(2,Math.min(14,Number(width)||4))});
  });
  socket.on("board-clear",({to})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(from&&target)io.to(target).emit("board-clear",{from});
  });
  socket.on("hangup",({to})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    if(from && target) io.to(target).emit("peer-hangup",{from});
  });


  // Small-room group calling. Membership is checked before a socket joins a room.
  function leaveGroupCallsForSocket(){
    for(const [groupId,room] of groupCallRooms){
      const participant=[...room.values()].find(item=>item.socketId===socket.id);
      if(!participant)continue;
      room.delete(participant.number);
      for(const other of room.values())io.to(other.socketId).emit("group-call-peer-left",{groupId,number:participant.number});
      if(room.size===0)groupCallRooms.delete(groupId);
    }
  }

  // Private Personal calls use LiveKit SFU; separate from saved Group Calls.
  async function issuePrivateCallToken(roomId, number) {
    const { AccessToken } = require("livekit-server-sdk");
    const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
      identity: String(number), name: publicUser(number)?.name || "WorldCall member"
    });
    token.addGrant({ roomJoin:true, room:roomId, canPublish:true, canSubscribe:true, canPublishData:true });
    return token.toJwt();
  }
  function privateCallRoster(room) {
    return [...room.participants.values()].map(p => ({ number:p.number, name:p.name }));
  }
  function broadcastPrivateCallRoster(room) {
    const participants=privateCallRoster(room);
    for(const p of room.participants.values()) if(p.socketId) io.to(p.socketId).emit("private-call-roster",{roomId:room.id,participants});
  }
  function leavePrivateCallSocket(socketToLeave,roomId) {
    const room=privateCallRooms.get(String(roomId||""));if(!room)return;
    const number=[...room.participants.values()].find(p=>p.socketId===socketToLeave.id)?.number;if(!number)return;
    room.participants.delete(number);socketToLeave.leave("worldcall-private-call:"+room.id);
    if(room.participants.size===0){
      privateCallRooms.delete(room.id);
      for(const [inviteId,invite] of pendingPrivateCallInvites)if(invite.roomId===room.id)pendingPrivateCallInvites.delete(inviteId);
      if(pool&&databaseReady)pool.query("UPDATE worldcall_call_invites SET status='cancelled' WHERE room_id=$1 AND status='pending'",[room.id]).catch(()=>{});
      return;
    }
    broadcastPrivateCallRoster(room);
    if(room.owner===number)for(const p of room.participants.values())io.to(p.socketId).emit("private-call-host-left",{roomId:room.id});
  }
  function leaveAllPrivateCallsForSocket(socketToLeave) {
    for(const roomId of [...privateCallRooms.keys()])leavePrivateCallSocket(socketToLeave,roomId);

  }
  async function sendWorldCallPush(number,payload) {
    if(!pushConfigured||!pool||!databaseReady)return;
    const result=await pool.query("SELECT id,endpoint,p256dh,auth FROM worldcall_push_subscriptions WHERE user_number=$1",[number]);
    let sent=0;
    await Promise.all(result.rows.map(async row=>{
      try { await webpush.sendNotification({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},JSON.stringify(payload),{TTL:600,urgency:"high"}); sent++; }
      catch(error){ if(error.statusCode===404||error.statusCode===410)await pool.query("DELETE FROM worldcall_push_subscriptions WHERE id=$1",[row.id]); else console.warn("WorldCall push delivery failed:",error.statusCode||error.message); }
    }));
    return {sent,registered:result.rows.length};
  }
  socket.on("private-call-start",async ({ids}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!env.LIVEKIT_URL||!env.LIVEKIT_API_KEY||!env.LIVEKIT_API_SECRET)return reply({ok:false,error:"LiveKit is not configured on the WorldCall server yet."});
      const raw=Array.isArray(ids)?ids.map(x=>String(x).trim()):[],targets=[...new Set(raw)];
      if(!targets.length||targets.length>99||targets.some(id=>!/^\d{8}$/.test(id)||id===from))return reply({ok:false,error:"Enter 1–99 other unique 8-digit WorldCall IDs."});
      if([...privateCallRooms.values()].some(room=>room.participants.has(from)))return reply({ok:false,error:"Leave your current private call first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const found=await pool.query("SELECT number FROM worldcall_users WHERE number=ANY($1::char(8)[])",[targets]);
      if(found.rows.length!==targets.length)return reply({ok:false,error:"One or more WorldCall IDs were not found. Check the IDs."});

      const roomId="wc-"+crypto.randomUUID(),room={id:roomId,owner:from,participants:new Map(),createdAt:Date.now()};
      room.participants.set(from,{number:from,name:publicUser(from)?.name||"WorldCall member",socketId:socket.id});privateCallRooms.set(roomId,room);
      try{
        for(const to of targets){
          const inviteId=crypto.randomUUID(),targetSocket=online.get(to)||null;
          pendingPrivateCallInvites.set(inviteId,{inviteId,roomId,from,to,toSocketId:targetSocket,createdAt:Date.now()});
          await pool.query("INSERT INTO worldcall_call_invites(invite_id,room_id,from_number,to_number,expires_at) VALUES($1,$2,$3,$4,NOW()+INTERVAL '10 minutes')",[inviteId,roomId,from,to]);
          const pushPayload={title:"Incoming WorldCall group call",body:(publicUser(from)?.name||"A WorldCall member")+" invited you to a WorldCall call.",url:"/?incoming=call",tag:"worldcall-call-"+inviteId,inviteId};
          if(targetSocket)io.to(targetSocket).emit("private-call-invitation",{inviteId,roomId,from:publicUser(from),expiresIn:600000});
          await sendWorldCallPush(to,pushPayload);
        }
        const token=await issuePrivateCallToken(roomId,from);socket.join("worldcall-private-call:"+roomId);
        reply({ok:true,roomId,roomName:"Personal call",url:env.LIVEKIT_URL,token,participants:privateCallRoster(room)});
      }catch(error){
        privateCallRooms.delete(roomId);
        for(const [inviteId,invite] of pendingPrivateCallInvites)if(invite.roomId===roomId)pendingPrivateCallInvites.delete(inviteId);
        throw error;
      }
    }catch(error){console.error("WorldCall private call start failed:",error.message);reply({ok:false,error:"Could not start the private call. Check LiveKit configuration and try again."});}
  });
  socket.on("private-call-respond",async ({inviteId,accepted}={},reply=()=>{})=>{
    const from=sessions.get(socket.id),invite=pendingPrivateCallInvites.get(String(inviteId||""));
    if(!from||!invite||invite.to!==from)return reply({ok:false,error:"This invitation is no longer available."});
    pendingPrivateCallInvites.delete(invite.inviteId);
    await pool.query("UPDATE worldcall_call_invites SET status='answered' WHERE invite_id=$1 AND status='pending'",[invite.inviteId]).catch(()=>{});
    if(Date.now()-invite.createdAt>600000)return reply({ok:false,error:"This invitation has expired."});
    const room=privateCallRooms.get(invite.roomId);if(!room)return reply({ok:false,error:"The caller has ended this call."});
    if(accepted!==true){const caller=room.participants.get(invite.from);if(caller?.socketId)io.to(caller.socketId).emit("private-call-invite-status",{number:from,status:"declined"});return reply({ok:true,declined:true});}
    if(room.participants.size>=100)return reply({ok:false,error:"This private call has reached its 100-participant limit."});
    if([...privateCallRooms.values()].some(other=>other!==room&&other.participants.has(from)))return reply({ok:false,error:"Leave your current call before accepting this invitation."});
    try{
      room.participants.set(from,{number:from,name:publicUser(from)?.name||"WorldCall member",socketId:socket.id});
      const token=await issuePrivateCallToken(room.id,from);socket.join("worldcall-private-call:"+room.id);broadcastPrivateCallRoster(room);
      reply({ok:true,roomId:room.id,roomName:"Personal call",url:env.LIVEKIT_URL,token,participants:privateCallRoster(room)});
    }catch(error){room.participants.delete(from);console.error("WorldCall private call accept failed:",error.message);reply({ok:false,error:"Could not join the private call. Please try again."});}
  });
  socket.on("private-call-leave",({roomId}={})=>leavePrivateCallSocket(socket,roomId));

  socket.on("group-call-join",async ({groupId}={},reply=()=>{})=>{
    const from=sessions.get(socket.id),id=String(groupId||"");
    if(!from)return reply({ok:false,error:"Sign in first."});
    if(!/^(?:[1-9][0-9]{0,17}|party:[1-9][0-9]{0,17})$/.test(id))return reply({ok:false,error:"Choose a valid group or gaming party."});
    try{
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const partyMatch=/^party:([1-9][0-9]{0,17})$/.exec(id);
      const rawId=partyMatch?partyMatch[1]:id;
      const access=partyMatch
        ? await pool.query("SELECT p.name FROM worldcall_game_parties p JOIN worldcall_game_party_members m ON m.party_id=p.id WHERE p.id=$1 AND m.user_number=$2 AND p.status='open'",[rawId,from])
        : await pool.query("SELECT g.name FROM worldcall_groups g JOIN worldcall_group_members m ON m.group_id=g.id WHERE g.id=$1 AND m.user_number=$2",[rawId,from]);
      if(!access.rowCount)return reply({ok:false,error:partyMatch?"You are not a member of this active gaming party.":"You are not a member of this group."});
      let room=groupCallRooms.get(id);
      if(!room){room=new Map();groupCallRooms.set(id,room);}
      if(!room.has(from)&&room.size>=4)return reply({ok:false,error:"This group call is full. The current limit is 4 participants."});
      if(room.has(from))room.delete(from);
      const participant={number:from,name:publicUser(from)?.name||"WorldCall user",socketId:socket.id};
      const existing=[...room.values()].map(item=>({number:item.number,name:item.name}));
      room.set(from,participant);
      socket.join("worldcall-group-call:"+id);
      for(const other of room.values()){
        if(other.number!==from)io.to(other.socketId).emit("group-call-peer-joined",{groupId:id,participant:{number:from,name:participant.name}});
      }
      reply({ok:true,group:{id,name:access.rows[0].name},participants:[{number:from,name:participant.name},...existing],peers:existing});
    }catch(error){
      console.error("WorldCall group call join error:",error.message);
      reply({ok:false,error:"Could not join this group call. Please try again."});
    }
  });
  socket.on("group-call-signal",({groupId,to,data}={})=>{
    const from=sessions.get(socket.id),id=String(groupId||""),targetNumber=String(to||"");
    const room=groupCallRooms.get(id),sender=room?.get(from),target=room?.get(targetNumber);
    if(!from||!sender||sender.socketId!==socket.id||!target||!data)return;
    let size=0;try{size=JSON.stringify(data).length;}catch(_){return;}
    if(size>120000)return;
    io.to(target.socketId).emit("group-call-signal",{groupId:id,from,data});
  });
  socket.on("group-call-leave",({groupId}={})=>{
    const from=sessions.get(socket.id),id=String(groupId||""),room=groupCallRooms.get(id);
    const participant=room?.get(from);
    if(!from||!participant||participant.socketId!==socket.id)return;
    room.delete(from);socket.leave("worldcall-group-call:"+id);
    for(const other of room.values())io.to(other.socketId).emit("group-call-peer-left",{groupId:id,number:from});
    if(room.size===0)groupCallRooms.delete(id);
  });

  socket.on("load-groups",async (_payload={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);
      if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const result=await pool.query(
        "SELECT g.id,g.name,g.owner,g.created_at, " +
        "(SELECT COUNT(*)::int FROM worldcall_group_members gm WHERE gm.group_id=g.id) AS member_count, " +
        "(SELECT CASE WHEN gm.deleted_at IS NOT NULL THEN 'Message deleted' ELSE gm.body END FROM worldcall_group_messages gm WHERE gm.group_id=g.id ORDER BY gm.created_at DESC,gm.id DESC LIMIT 1) AS last_message, " +
        "(SELECT gm.created_at FROM worldcall_group_messages gm WHERE gm.group_id=g.id ORDER BY gm.created_at DESC,gm.id DESC LIMIT 1) AS last_at " +
        "FROM worldcall_groups g JOIN worldcall_group_members mine ON mine.group_id=g.id " +
        "WHERE mine.user_number=$1 " +
        "ORDER BY COALESCE((SELECT MAX(gm.created_at) FROM worldcall_group_messages gm WHERE gm.group_id=g.id),g.created_at) DESC,g.id DESC",
        [from]);
      reply({ok:true,groups:result.rows.map(row=>({
        id:String(row.id),name:row.name,owner:String(row.owner).trim(),
        memberCount:Number(row.member_count)||1,lastMessage:row.last_message||"Group created",
        at:new Date(row.last_at||row.created_at).getTime()
      }))});
    }catch(error){
      console.error("WorldCall group list error:",error.message);
      reply({ok:false,error:"Your group chats could not be loaded."});
    }
  });
  socket.on("create-group",async ({name,members}={},reply=()=>{})=>{
    const from=sessions.get(socket.id);
    if(!from)return reply({ok:false,error:"Sign in first."});
    const cleanName=String(name||"").trim().replace(/\s+/g," ").slice(0,60);
    if(cleanName.length<2)return reply({ok:false,error:"Enter a group name with at least 2 characters."});
    if(!Array.isArray(members)||members.length<1||members.length>49)
      return reply({ok:false,error:"Add between 1 and 49 other WorldCall IDs."});
    const ids=[...new Set(members.map(value=>String(value||"").trim()))];
    if(ids.length!==members.length||ids.some(id=>!/^[0-9]{8}$/.test(id)||id===from))
      return reply({ok:false,error:"Check the member IDs. Use unique 8-digit IDs other than your own."});
    const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
    let client;
    try{
      const found=await pool.query("SELECT number FROM worldcall_users WHERE number = ANY($1::char(8)[])",[ids]);
      if(found.rowCount!==ids.length)return reply({ok:false,error:"One or more WorldCall IDs were not found."});
      client=await pool.connect();
      await client.query("BEGIN");
      const created=await client.query(
        "INSERT INTO worldcall_groups (name,owner) VALUES ($1,$2) RETURNING id,name,owner,created_at",
        [cleanName,from]);
      const group=created.rows[0],groupId=String(group.id);
      await client.query("INSERT INTO worldcall_group_members (group_id,user_number,role) VALUES ($1,$2,'admin')",[groupId,from]);
      for(const member of ids)await client.query(
        "INSERT INTO worldcall_group_members (group_id,user_number,role) VALUES ($1,$2,'member')",
        [groupId,member]);
      await client.query("COMMIT");
      const result={id:groupId,name:group.name,owner:from,memberCount:ids.length+1,lastMessage:"Group created",at:new Date(group.created_at).getTime()};
      for(const member of ids){
        const target=online.get(member);
        if(target)io.to(target).emit("group-added",{group:result});
      }
      reply({ok:true,group:result});
    }catch(error){
      if(client)try{await client.query("ROLLBACK");}catch(_){}
      console.error("WorldCall group creation error:",error.message);
      reply({ok:false,error:"The group could not be created. Please try again."});
    }finally{client?.release();}
  });
  socket.on("add-group-members",async ({groupId,members}={},reply=()=>{})=>{
    const from=sessions.get(socket.id),id=String(groupId||"");
    if(!from)return reply({ok:false,error:"Sign in first."});
    if(!/^[1-9]\d{0,17}$/.test(id)||!Array.isArray(members)||members.length<1||members.length>49)
      return reply({ok:false,error:"Choose a group and valid member IDs."});
    const ids=[...new Set(members.map(value=>String(value||"").trim()))];
    if(ids.length!==members.length||ids.some(member=>!/^[0-9]{8}$/.test(member)||member===from))
      return reply({ok:false,error:"Check the member IDs. Use unique 8-digit IDs other than your own."});
    const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
    let client;
    try{
      client=await pool.connect();
      await client.query("BEGIN");
      const membership=await client.query(
        "SELECT gm.role FROM worldcall_group_members gm JOIN worldcall_groups g ON g.id=gm.group_id " +
        "WHERE gm.group_id=$1 AND gm.user_number=$2 FOR UPDATE OF g",[id,from]);
      if(!membership.rowCount||membership.rows[0].role!=="admin"){
        await client.query("ROLLBACK");
        return reply({ok:false,error:"Only group admins can add people."});
      }
      const found=await client.query("SELECT number FROM worldcall_users WHERE number = ANY($1::char(8)[])",[ids]);
      if(found.rowCount!==ids.length){
        await client.query("ROLLBACK");
        return reply({ok:false,error:"One or more WorldCall IDs were not found."});
      }
      const current=await client.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1",[id]);
      const currentIds=new Set(current.rows.map(row=>String(row.user_number).trim()));
      const newIds=ids.filter(member=>!currentIds.has(member));
      if(currentIds.size+newIds.length>50){
        await client.query("ROLLBACK");
        return reply({ok:false,error:"A WorldCall group can have up to 50 members."});
      }
      for(const member of newIds)await client.query(
        "INSERT INTO worldcall_group_members (group_id,user_number,role) VALUES ($1,$2,'member')",
        [id,member]);
      await client.query("COMMIT");
      const groupResult=await pool.query("SELECT id,name,owner FROM worldcall_groups WHERE id=$1",[id]);
      const group={id,name:groupResult.rows[0].name,owner:String(groupResult.rows[0].owner).trim(),memberCount:currentIds.size+newIds.length};
      for(const member of newIds){
        const target=online.get(member);
        if(target)io.to(target).emit("group-added",{group});
      }
      const allMembers=await pool.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1",[id]);
      for(const row of allMembers.rows){
        const target=online.get(String(row.user_number).trim());
        if(target)io.to(target).emit("group-members-updated",{groupId:id,memberCount:group.memberCount});
      }
      reply({ok:true,group,addedCount:newIds.length});
    }catch(error){
      if(client)try{await client.query("ROLLBACK");}catch(_){}
      console.error("WorldCall add group members error:",error.message);
      reply({ok:false,error:"People could not be added to this group."});
    }finally{client?.release();}
  });
  socket.on("load-group-history",async ({groupId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(groupId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid group."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query(
        "SELECT g.id,g.name,g.owner,gm.role FROM worldcall_groups g JOIN worldcall_group_members gm ON gm.group_id=g.id " +
        "WHERE g.id=$1 AND gm.user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You are not a member of this group."});
      await markGroupMessagesRead(id,from);
      const [members,messages]=await Promise.all([
        pool.query(
          "SELECT gm.user_number,u.name,gm.role FROM worldcall_group_members gm JOIN worldcall_users u ON u.number=gm.user_number " +
          "WHERE gm.group_id=$1 ORDER BY CASE WHEN gm.role='admin' THEN 0 ELSE 1 END,gm.joined_at ASC",[id]),
        pool.query(
          "SELECT m.id,m.sender,u.name,m.body,m.created_at,m.edited_at,m.deleted_at,m.reply_to_id, " +
          "quoted.sender AS reply_sender,quoted.deleted_at AS reply_deleted_at,quoted.body AS reply_body, " +
          "(SELECT COUNT(*)::int FROM worldcall_group_message_reads gr WHERE gr.message_id=m.id AND gr.user_number<>m.sender) AS read_count, " +
          "COALESCE((SELECT json_agg(json_build_object('emoji',r.reaction,'count',r.total,'reactedByMe',r.mine) ORDER BY r.reaction) " +
          "FROM (SELECT reaction,COUNT(*)::int AS total,BOOL_OR(user_number=$2) AS mine " +
          "FROM worldcall_group_message_reactions WHERE message_id=m.id GROUP BY reaction) r),'[]'::json) AS reactions " +
          "FROM worldcall_group_messages m JOIN worldcall_users u ON u.number=m.sender " +
          "LEFT JOIN worldcall_group_messages quoted ON quoted.id=m.reply_to_id " +
          "WHERE m.group_id=$1 ORDER BY m.created_at DESC,m.id DESC LIMIT 50",[id,from])
      ]);
      reply({ok:true,group:{id,name:access.rows[0].name,owner:String(access.rows[0].owner).trim(),role:access.rows[0].role,
        members:members.rows.map(row=>({number:String(row.user_number).trim(),name:row.name,role:row.role}))},
        messages:messages.rows.reverse().map(row=>{
          const sender=String(row.sender).trim(),quotedSender=row.reply_sender?String(row.reply_sender).trim():null;
          return {id:String(row.id),from:sender,name:row.name,
            text:row.deleted_at?"This message was deleted.":row.body,at:new Date(row.created_at).getTime(),
            editedAt:row.edited_at?new Date(row.edited_at).getTime():null,deleted:Boolean(row.deleted_at),
            readCount:Number(row.read_count)||0,
            replyTo:row.reply_to_id?{id:String(row.reply_to_id),from:quotedSender,
              name:quotedSender?(publicUser(quotedSender)?.name||"Group member"):"Group member",
              text:row.reply_deleted_at?"This message was deleted.":(row.reply_body||"")}:null,
            reactions:row.deleted_at?[]:(row.reactions||[])};
        })});
    }catch(error){
      console.error("WorldCall group history error:",error.message);
      reply({ok:false,error:"Group history could not be loaded."});
    }
  });
  socket.on("mark-group-read",async ({groupId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(groupId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid group."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT 1 FROM worldcall_group_members WHERE group_id=$1 AND user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You are not a member of this group."});
      const reads=await markGroupMessagesRead(id,from);
      reply({ok:true,reads});
    }catch(error){
      console.error("WorldCall group read receipt error:",error.message);
      reply({ok:false,error:"Group read status could not be updated."});
    }
  });
  socket.on("group-chat",async ({groupId,text,replyToId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(groupId||""),clean=String(text||"").trim();
      const quotedId=replyToId==null?"":String(replyToId);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!clean||clean.length>1000)return reply({ok:false,error:"Enter a message of 1–1,000 characters."});
      if(quotedId&&!/^[1-9]\d{0,17}$/.test(quotedId))return reply({ok:false,error:"That reply reference is invalid."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT 1 FROM worldcall_group_members WHERE group_id=$1 AND user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You are not a member of this group."});
      let quoted=null;
      if(quotedId){
        const original=await pool.query(
          "SELECT m.id,m.sender,m.body,m.deleted_at FROM worldcall_group_messages m WHERE m.id=$1 AND m.group_id=$2",
          [quotedId,id]);
        if(!original.rowCount)return reply({ok:false,error:"The message you are replying to is not in this group."});
        quoted=original.rows[0];
      }
      const saved=await pool.query(
        "INSERT INTO worldcall_group_messages (group_id,sender,body,reply_to_id) VALUES ($1,$2,$3,$4) RETURNING id,created_at",
        [id,from,clean,quoted?quoted.id:null]);
      const quoteSender=quoted?String(quoted.sender).trim():null;
      const message={id:String(saved.rows[0].id),groupId:id,from,name:publicUser(from)?.name||"WorldCall user",
        text:clean,at:new Date(saved.rows[0].created_at).getTime(),readCount:0,reactions:[],
        replyTo:quoted?{id:String(quoted.id),from:quoteSender,name:publicUser(quoteSender)?.name||"Group member",
          text:quoted.deleted_at?"This message was deleted.":quoted.body}:null};
      const recipients=await pool.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1 AND user_number<>$2",[id,from]);
      for(const member of recipients.rows){
        const target=online.get(String(member.user_number).trim());
        if(target)io.to(target).emit("group-room-chat",message);
      }
      reply({ok:true,message});
    }catch(error){
      console.error("WorldCall group message error:",error.message);
      reply({ok:false,error:"The group message could not be saved."});
    }
  });
  socket.on("edit-group-message",async ({groupId,messageId,text}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),group=String(groupId||""),id=String(messageId||""),clean=String(text||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(group)||!/^[1-9]\d{0,17}$/.test(id)||!clean||clean.length>1000)
        return reply({ok:false,error:"Use a valid group message and text of 1–1,000 characters."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const updated=await pool.query(
        "UPDATE worldcall_group_messages m SET body=$3,edited_at=NOW() " +
        "WHERE m.id=$1 AND m.group_id=$2 AND m.sender=$4 AND m.deleted_at IS NULL " +
        "AND EXISTS (SELECT 1 FROM worldcall_group_members gm WHERE gm.group_id=$2 AND gm.user_number=$4) " +
        "RETURNING m.id,m.group_id,m.body,m.edited_at",
        [id,group,clean,from]);
      if(!updated.rowCount)return reply({ok:false,error:"Only your own active messages in this group can be edited."});
      const row=updated.rows[0],update={id:String(row.id),groupId:String(row.group_id),text:row.body,editedAt:new Date(row.edited_at).getTime()};
      const recipients=await pool.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1 AND user_number<>$2",[group,from]);
      for(const member of recipients.rows){const target=online.get(String(member.user_number).trim());if(target)io.to(target).emit("group-message-updated",update);}
      reply({ok:true,update});
    }catch(error){
      console.error("WorldCall group message edit error:",error.message);
      reply({ok:false,error:"The group message could not be edited. Please try again."});
    }
  });
  socket.on("delete-group-message",async ({groupId,messageId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),group=String(groupId||""),id=String(messageId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(group)||!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid group message."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const deleted=await pool.query(
        "UPDATE worldcall_group_messages m SET body='This message was deleted.',deleted_at=NOW(),edited_at=NULL " +
        "WHERE m.id=$1 AND m.group_id=$2 AND m.sender=$3 AND m.deleted_at IS NULL " +
        "AND EXISTS (SELECT 1 FROM worldcall_group_members gm WHERE gm.group_id=$2 AND gm.user_number=$3) " +
        "RETURNING m.id,m.group_id,m.deleted_at",
        [id,group,from]);
      if(!deleted.rowCount)return reply({ok:false,error:"Only your own active messages in this group can be deleted."});
      await pool.query("DELETE FROM worldcall_group_message_reactions WHERE message_id=$1",[id]);
      const row=deleted.rows[0],update={id:String(row.id),groupId:String(row.group_id),deleted:true,deletedAt:new Date(row.deleted_at).getTime()};
      const recipients=await pool.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1 AND user_number<>$2",[group,from]);
      for(const member of recipients.rows){const target=online.get(String(member.user_number).trim());if(target)io.to(target).emit("group-message-deleted",update);}
      reply({ok:true,update});
    }catch(error){
      console.error("WorldCall group message delete error:",error.message);
      reply({ok:false,error:"The group message could not be deleted. Please try again."});
    }
  });
  socket.on("group-message-reaction",async ({groupId,messageId,reaction}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),group=String(groupId||""),id=String(messageId||"");
      const allowed=["👏","❤️","😂","👍","🎉","✨"];
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(group)||!/^[1-9]\d{0,17}$/.test(id)||!allowed.includes(reaction))
        return reply({ok:false,error:"Choose a valid group message reaction."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const found=await pool.query(
        "SELECT m.id FROM worldcall_group_messages m JOIN worldcall_group_members gm ON gm.group_id=m.group_id " +
        "WHERE m.id=$1 AND m.group_id=$2 AND gm.user_number=$3 AND m.deleted_at IS NULL",
        [id,group,from]);
      if(!found.rowCount)return reply({ok:false,error:"That message is not available in this group."});
      const existing=await pool.query(
        "DELETE FROM worldcall_group_message_reactions WHERE message_id=$1 AND user_number=$2 AND reaction=$3 RETURNING message_id",
        [id,from,reaction]);
      if(!existing.rowCount)await pool.query(
        "INSERT INTO worldcall_group_message_reactions (message_id,user_number,reaction) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [id,from,reaction]);
      async function reactionsFor(viewer){
        const result=await pool.query(
          "SELECT reaction,COUNT(*)::int AS total,BOOL_OR(user_number=$2) AS mine " +
          "FROM worldcall_group_message_reactions WHERE message_id=$1 GROUP BY reaction ORDER BY reaction",
          [id,viewer]);
        return result.rows.map(item=>({emoji:item.reaction,count:item.total,reactedByMe:item.mine===true}));
      }
      const mine=await reactionsFor(from);
      const recipients=await pool.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1 AND user_number<>$2",[group,from]);
      for(const member of recipients.rows){
        const viewer=String(member.user_number).trim(),target=online.get(viewer);
        if(target)io.to(target).emit("group-message-reaction-update",{
          groupId:group,messageId:id,reactions:await reactionsFor(viewer)
        });
      }
      reply({ok:true,groupId:group,messageId:id,reactions:mine});
    }catch(error){
      console.error("WorldCall group message reaction error:",error.message);
      reply({ok:false,error:"The group reaction could not be saved. Please try again."});
    }
  });
  socket.on("group-typing",async ({groupId,typing}={})=>{
    try{
      const from=sessions.get(socket.id),id=String(groupId||"");
      if(!from||!/^[1-9]\d{0,17}$/.test(id))return;
      const membership=await pool.query("SELECT 1 FROM worldcall_group_members WHERE group_id=$1 AND user_number=$2",[id,from]);
      if(!membership.rowCount)return;
      const members=await pool.query("SELECT user_number FROM worldcall_group_members WHERE group_id=$1 AND user_number<>$2",[id,from]);
      for(const member of members.rows){
        const target=online.get(String(member.user_number).trim());
        if(target)io.to(target).volatile.emit("group-typing",{groupId:id,from,name:publicUser(from)?.name||"WorldCall user",typing:typing===true});
      }
    }catch(error){console.warn("WorldCall group typing event failed:",error.message);}
  });
  socket.on("load-spaces",async (_payload={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const result=await pool.query("SELECT s.id,s.name,s.owner,sm.role,(SELECT COUNT(*)::int FROM worldcall_space_members x WHERE x.space_id=s.id) AS member_count FROM worldcall_spaces s JOIN worldcall_space_members sm ON sm.space_id=s.id WHERE sm.user_number=$1 ORDER BY s.created_at DESC,s.id DESC",[from]);
      reply({ok:true,spaces:result.rows.map(r=>({id:String(r.id),name:r.name,owner:String(r.owner).trim(),role:r.role,memberCount:Number(r.member_count)||1}))});
    }catch(error){console.error("WorldCall spaces list error:",error.message);reply({ok:false,error:"Spaces could not be loaded."});}
  });
  socket.on("create-space",async ({name}={},reply=()=>{})=>{
    const from=sessions.get(socket.id),clean=String(name||"").trim().replace(/\s+/g," ").slice(0,60);
    if(!from)return reply({ok:false,error:"Sign in first."});
    if(clean.length<2)return reply({ok:false,error:"Space names need at least 2 characters."});
    const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const created=await client.query("INSERT INTO worldcall_spaces(name,owner) VALUES($1,$2) RETURNING id,name,owner",[clean,from]);
      const space=created.rows[0],id=String(space.id);
      await client.query("INSERT INTO worldcall_space_members(space_id,user_number,role) VALUES($1,$2,'owner')",[id,from]);
      await client.query("INSERT INTO worldcall_space_channels(space_id,name,created_by) VALUES($1,'general',$2)",[id,from]);
      await client.query("COMMIT");
      reply({ok:true,space:{id,name:space.name,owner:from,role:"owner",memberCount:1}});
    }catch(error){if(client)try{await client.query("ROLLBACK");}catch(_){};console.error("WorldCall space create error:",error.message);reply({ok:false,error:"The space could not be created."});}
    finally{client?.release();}
  });
  socket.on("load-space-channels",async ({spaceId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(spaceId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid space."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You are not a member of this space."});
      const channels=await pool.query("SELECT id,name FROM worldcall_space_channels WHERE space_id=$1 ORDER BY id",[id]);
      const space=await pool.query("SELECT name FROM worldcall_spaces WHERE id=$1",[id]);
      reply({ok:true,space:{id,name:space.rows[0].name,role:access.rows[0].role},channels:channels.rows.map(c=>({id:String(c.id),name:c.name}))});
    }catch(error){console.error("WorldCall channel list error:",error.message);reply({ok:false,error:"Channels could not be loaded."});}
  });
  socket.on("load-space-members",async ({spaceId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(spaceId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid space."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You are not a member of this space."});
      const result=await pool.query("SELECT m.user_number,m.role,u.name FROM worldcall_space_members m JOIN worldcall_users u ON u.number=m.user_number WHERE m.space_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,u.name",[id]);
      reply({ok:true,members:result.rows.map(r=>({number:String(r.user_number).trim(),name:r.name,role:r.role})),myRole:access.rows[0].role});
    }catch(error){console.error("WorldCall space members error:",error.message);reply({ok:false,error:"Members could not be loaded."});}
  });
  socket.on("add-space-members",async ({spaceId,members}={},reply=()=>{})=>{
    let client;
    try{
      const from=sessions.get(socket.id),id=String(spaceId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid space."});
      const ids=[...new Set((Array.isArray(members)?members:[]).map(x=>String(x).trim()).filter(x=>/^[0-9]{8}$/.test(x)&&x!==from))].slice(0,50);
      if(!ids.length)return reply({ok:false,error:"Enter at least one valid WorldCall ID."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      client=await pool.connect();await client.query("BEGIN");
      const access=await client.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2 FOR UPDATE",[id,from]);
      if(!access.rowCount||!["owner","admin"].includes(access.rows[0].role)){await client.query("ROLLBACK");return reply({ok:false,error:"Only owners and admins can invite members."});}
      const count=await client.query("SELECT COUNT(*)::int AS total FROM worldcall_space_members WHERE space_id=$1",[id]);
      if(Number(count.rows[0].total)+ids.length>500){await client.query("ROLLBACK");return reply({ok:false,error:"A space can have up to 500 members."});}
      const found=await client.query("SELECT number FROM worldcall_users WHERE number=ANY($1::char(8)[])",[ids]);
      const foundIds=found.rows.map(r=>String(r.number).trim());
      if(foundIds.length!==ids.length){await client.query("ROLLBACK");return reply({ok:false,error:"One or more WorldCall IDs were not found. Check the IDs and try again."});}
      let added=0;
      for(const target of ids){
        const saved=await client.query("INSERT INTO worldcall_space_members(space_id,user_number,role) VALUES($1,$2,'member') ON CONFLICT(space_id,user_number) DO NOTHING",[id,target]);
        added+=saved.rowCount;
      }
      await client.query("COMMIT");
      const membersResult=await pool.query("SELECT m.user_number,m.role,u.name FROM worldcall_space_members m JOIN worldcall_users u ON u.number=m.user_number WHERE m.space_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,u.name",[id]);
      reply({ok:true,added,members:membersResult.rows.map(r=>({number:String(r.user_number).trim(),name:r.name,role:r.role}))});
    }catch(error){if(client)try{await client.query("ROLLBACK");}catch(_){};console.error("WorldCall invite members error:",error.message);reply({ok:false,error:"Members could not be added."});}
    finally{client?.release();}
  });
  socket.on("set-space-member-role",async ({spaceId,memberNumber,role}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(spaceId||""),target=String(memberNumber||"").trim(),nextRole=role==="admin"?"admin":"member";
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!/^[0-9]{8}$/.test(target))return reply({ok:false,error:"Invalid member details."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const owner=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[id,from]);
      if(!owner.rowCount||owner.rows[0].role!=="owner")return reply({ok:false,error:"Only the space owner can change admin roles."});
      if(target===from)return reply({ok:false,error:"The owner role cannot be changed here."});
      const changed=await pool.query("UPDATE worldcall_space_members SET role=$3 WHERE space_id=$1 AND user_number=$2 AND role<>'owner' RETURNING user_number",[id,target,nextRole]);
      if(!changed.rowCount)return reply({ok:false,error:"Member not found."});
      reply({ok:true});
    }catch(error){console.error("WorldCall role update error:",error.message);reply({ok:false,error:"The member role could not be updated."});}
  });
  socket.on("remove-space-member",async ({spaceId,memberNumber}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(spaceId||""),target=String(memberNumber||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!/^[0-9]{8}$/.test(target))return reply({ok:false,error:"Invalid member details."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[id,from]);
      if(!access.rowCount||!["owner","admin"].includes(access.rows[0].role))return reply({ok:false,error:"Only owners and admins can remove members."});
      if(target===from)return reply({ok:false,error:"You cannot remove yourself from here."});
      if(access.rows[0].role!=="owner"){
        const targetRole=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[id,target]);
        if(targetRole.rows[0]?.role!=="member")return reply({ok:false,error:"Admins cannot remove the owner or another admin."});
      }
      const removed=await pool.query("DELETE FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2 AND role<>'owner' RETURNING user_number",[id,target]);
      if(!removed.rowCount)return reply({ok:false,error:"Member not found or cannot be removed."});
      reply({ok:true});
    }catch(error){console.error("WorldCall member removal error:",error.message);reply({ok:false,error:"The member could not be removed."});}
  });
  socket.on("rename-space-channel",async ({spaceId,channelId,name}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),space=String(spaceId||""),channel=String(channelId||"");
      const clean=String(name||"").trim().toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/-+/g,"-").replace(/^-|-$/g,"").slice(0,40);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(space)||!/^[1-9]\d{0,17}$/.test(channel)||clean.length<2)return reply({ok:false,error:"Enter a valid channel name."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[space,from]);
      if(!access.rowCount||!["owner","admin"].includes(access.rows[0].role))return reply({ok:false,error:"Only owners and admins can rename channels."});
      const changed=await pool.query("UPDATE worldcall_space_channels SET name=$3 WHERE id=$1 AND space_id=$2 AND name<>'general' RETURNING id,name",[channel,space,clean]);
      if(!changed.rowCount)return reply({ok:false,error:"The default #general channel cannot be renamed, or the channel was not found."});
      reply({ok:true,channel:{id:String(changed.rows[0].id),name:changed.rows[0].name}});
    }catch(error){console.error("WorldCall channel rename error:",error.message);reply({ok:false,error:"The channel could not be renamed. Check that the name is not already used."});}
  });
  socket.on("delete-space-channel",async ({spaceId,channelId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),space=String(spaceId||""),channel=String(channelId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(space)||!/^[1-9]\d{0,17}$/.test(channel))return reply({ok:false,error:"Invalid channel details."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[space,from]);
      if(!access.rowCount||!["owner","admin"].includes(access.rows[0].role))return reply({ok:false,error:"Only owners and admins can delete channels."});
      const removed=await pool.query("DELETE FROM worldcall_space_channels WHERE id=$1 AND space_id=$2 AND name<>'general' RETURNING id",[channel,space]);
      if(!removed.rowCount)return reply({ok:false,error:"The default #general channel cannot be deleted, or the channel was not found."});
      reply({ok:true});
    }catch(error){console.error("WorldCall channel delete error:",error.message);reply({ok:false,error:"The channel could not be deleted."});}
  });
  socket.on("leave-space",async ({spaceId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),space=String(spaceId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(space))return reply({ok:false,error:"Choose a valid space."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const member=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[space,from]);
      if(!member.rowCount)return reply({ok:false,error:"You are not a member of this space."});
      if(member.rows[0].role==="owner")return reply({ok:false,error:"The owner must transfer ownership before leaving this space."});
      await pool.query("DELETE FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[space,from]);
      reply({ok:true});
    }catch(error){console.error("WorldCall leave space error:",error.message);reply({ok:false,error:"You could not leave this space."});}
  });
  socket.on("moderate-space-message",async ({channelId,messageId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),channel=String(channelId||""),message=String(messageId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(channel)||!/^[1-9]\d{0,17}$/.test(message))return reply({ok:false,error:"Invalid message details."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT c.space_id,m.role FROM worldcall_space_channels c JOIN worldcall_space_members m ON m.space_id=c.space_id WHERE c.id=$1 AND m.user_number=$2",[channel,from]);
      if(!access.rowCount||!["owner","admin"].includes(access.rows[0].role))return reply({ok:false,error:"Only owners and admins can moderate channel messages."});
      const removed=await pool.query("DELETE FROM worldcall_space_messages WHERE id=$1 AND channel_id=$2 RETURNING id",[message,channel]);
      if(!removed.rowCount)return reply({ok:false,error:"Message not found."});
      const members=await pool.query("SELECT user_number FROM worldcall_space_members WHERE space_id=$1",[access.rows[0].space_id]);
      for(const member of members.rows){const target=online.get(String(member.user_number).trim());if(target)io.to(target).emit("space-message-removed",{channelId:channel,messageId:message});}
      reply({ok:true});
    }catch(error){console.error("WorldCall message moderation error:",error.message);reply({ok:false,error:"The message could not be removed."});}
  });
  socket.on("create-space-channel",async ({spaceId,name}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(spaceId||""),clean=String(name||"").trim().toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/-+/g,"-").replace(/^-|-$/g,"").slice(0,40);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||clean.length<2)return reply({ok:false,error:"Use a channel name with at least 2 letters or numbers."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[id,from]);
      if(!access.rowCount||!["owner","admin"].includes(access.rows[0].role))return reply({ok:false,error:"Only space owners and admins can create channels."});
      const saved=await pool.query("INSERT INTO worldcall_space_channels(space_id,name,created_by) VALUES($1,$2,$3) ON CONFLICT(space_id,name) DO NOTHING RETURNING id,name",[id,clean,from]);
      if(!saved.rowCount)return reply({ok:false,error:"That channel already exists."});
      reply({ok:true,channel:{id:String(saved.rows[0].id),name:saved.rows[0].name}});
    }catch(error){console.error("WorldCall channel create error:",error.message);reply({ok:false,error:"The channel could not be created."});}
  });
  socket.on("load-space-history",async ({channelId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(channelId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid channel."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT c.id,c.name,c.space_id,s.name AS space_name FROM worldcall_space_channels c JOIN worldcall_spaces s ON s.id=c.space_id JOIN worldcall_space_members m ON m.space_id=s.id WHERE c.id=$1 AND m.user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You cannot access this channel."});
      const rows=await pool.query("SELECT m.id,m.sender,m.body,m.created_at,u.name FROM worldcall_space_messages m JOIN worldcall_users u ON u.number=m.sender WHERE m.channel_id=$1 ORDER BY m.created_at DESC,m.id DESC LIMIT 50",[id]);
      reply({ok:true,myRole:(await pool.query("SELECT role FROM worldcall_space_members WHERE space_id=$1 AND user_number=$2",[access.rows[0].space_id,from])).rows[0]?.role||"member",channel:{id, name:access.rows[0].name,spaceId:String(access.rows[0].space_id),spaceName:access.rows[0].space_name},messages:rows.rows.reverse().map(m=>({id:String(m.id),from:String(m.sender).trim(),name:m.name,text:m.body,at:new Date(m.created_at).getTime()}))});
    }catch(error){console.error("WorldCall channel history error:",error.message);reply({ok:false,error:"Channel history could not be loaded."});}
  });
  socket.on("space-chat",async ({channelId,text}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(channelId||""),clean=String(text||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!clean||clean.length>1000)return reply({ok:false,error:"Enter a message of 1–1,000 characters."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const access=await pool.query("SELECT c.space_id FROM worldcall_space_channels c JOIN worldcall_space_members m ON m.space_id=c.space_id WHERE c.id=$1 AND m.user_number=$2",[id,from]);
      if(!access.rowCount)return reply({ok:false,error:"You cannot send messages in this channel."});
      const saved=await pool.query("INSERT INTO worldcall_space_messages(channel_id,sender,body) VALUES($1,$2,$3) RETURNING id,created_at",[id,from,clean]);
      const message={id:String(saved.rows[0].id),channelId:id,from,name:publicUser(from)?.name||"WorldCall user",text:clean,at:new Date(saved.rows[0].created_at).getTime()};
      const members=await pool.query("SELECT user_number FROM worldcall_space_members WHERE space_id=$1 AND user_number<>$2",[access.rows[0].space_id,from]);
      for(const member of members.rows){const target=online.get(String(member.user_number).trim());if(target)io.to(target).emit("space-room-chat",message);}
      reply({ok:true,message});
    }catch(error){console.error("WorldCall space message error:",error.message);reply({ok:false,error:"The channel message could not be saved."});}
  });
  socket.on("load-conversations",async (_payload={},reply=()=>{})=>{
    try {
      const from=sessions.get(socket.id);
      if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const result=await pool.query(
        "SELECT DISTINCT ON (m.other_number) m.other_number,u.name,m.body,m.created_at " +
        "FROM (SELECT CASE WHEN sender=$1 THEN recipient ELSE sender END AS other_number,body,created_at,id " +
        "FROM worldcall_messages WHERE sender=$1 OR recipient=$1) m " +
        "JOIN worldcall_users u ON u.number=m.other_number " +
        "ORDER BY m.other_number,m.created_at DESC,m.id DESC",[from]);
      const conversations=result.rows
        .sort((a,b)=>new Date(b.created_at)-new Date(a.created_at))
        .map(row=>({number:String(row.other_number).trim(),name:row.name,lastMessage:row.body,
          at:new Date(row.created_at).getTime()}));
      reply({ok:true,conversations});
    } catch(error) {
      console.error("WorldCall conversation list error:",error.message);
      reply({ok:false,error:"Your conversations could not be loaded."});
    }
  });
  socket.on("load-room-history",async ({with:other},reply=()=>{})=>{
    try {
      const from=sessions.get(socket.id), to=String(other||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^\d{8}$/.test(to)||to===from)return reply({ok:false,error:"Choose a valid conversation."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const newlyRead=await pool.query(
        "UPDATE worldcall_messages SET read_at=NOW() WHERE sender=$1 AND recipient=$2 AND read_at IS NULL RETURNING id",
        [to,from]);
      if(newlyRead.rowCount){
        const senderSocket=online.get(to);
        if(senderSocket)io.to(senderSocket).emit("messages-read",{with:from,messageIds:newlyRead.rows.map(row=>String(row.id))});
      }
      const result=await pool.query(
        "SELECT m.id,m.sender,m.recipient,m.body,m.created_at,m.reply_to_id,m.edited_at,m.deleted_at,m.read_at, " +
        "quoted.sender AS reply_sender,quoted.body AS reply_body,quoted.deleted_at AS reply_deleted_at, " +
        "COALESCE((SELECT json_agg(json_build_object('emoji',r.reaction,'count',r.total,'reactedByMe',r.mine) ORDER BY r.reaction) " +
        "FROM (SELECT reaction,COUNT(*)::int AS total,BOOL_OR(user_number=$1) AS mine " +
        "FROM worldcall_message_reactions WHERE message_id=m.id GROUP BY reaction) r),'[]'::json) AS reactions " +
        "FROM worldcall_messages m LEFT JOIN worldcall_messages quoted ON quoted.id=m.reply_to_id " +
        "WHERE (m.sender=$1 AND m.recipient=$2) OR (m.sender=$2 AND m.recipient=$1) " +
        "ORDER BY m.created_at DESC,m.id DESC LIMIT 50",[from,to]);
      const messages=result.rows.reverse().map(row=>{
        const sender=String(row.sender).trim();
        const quotedSender=row.reply_sender?String(row.reply_sender).trim():null;
        return {id:String(row.id),from:sender,name:publicUser(sender)?.name||"WorldCall user",
          text:row.deleted_at?"":row.body,at:new Date(row.created_at).getTime(),
          editedAt:row.edited_at?new Date(row.edited_at).getTime():null,deleted:Boolean(row.deleted_at),
          readAt:row.read_at?new Date(row.read_at).getTime():null,
          replyTo:row.reply_to_id?{id:String(row.reply_to_id),from:quotedSender,
            name:publicUser(quotedSender)?.name||"WorldCall user",
            text:row.reply_deleted_at?"This message was deleted.":(row.reply_body||"")}:null,
          reactions:row.deleted_at?[]:(row.reactions||[])};
      });
      reply({ok:true,messages});
    } catch(error) {
      console.error("WorldCall message history error:",error.message);
      reply({ok:false,error:"Message history could not be loaded."});
    }
  });
  socket.on("mark-chat-read",async ({with:other}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),to=String(other||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^\d{8}$/.test(to)||to===from)return reply({ok:false,error:"Choose a valid conversation."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const updated=await pool.query(
        "UPDATE worldcall_messages SET read_at=NOW() WHERE sender=$1 AND recipient=$2 AND read_at IS NULL RETURNING id",
        [to,from]);
      if(updated.rowCount){
        const senderSocket=online.get(to);
        if(senderSocket)io.to(senderSocket).emit("messages-read",{with:from,messageIds:updated.rows.map(row=>String(row.id))});
      }
      reply({ok:true,count:updated.rowCount});
    }catch(error){
      console.error("WorldCall mark-read error:",error.message);
      reply({ok:false,error:"Read status could not be updated."});
    }
  });
  socket.on("chat-typing",({to,typing}={})=>{
    const from=sessions.get(socket.id),recipient=String(to||"").trim();
    if(!from||!/^\d{8}$/.test(recipient)||recipient===from)return;
    const target=online.get(recipient);
    if(target)io.to(target).volatile.emit("chat-typing",{from,typing:typing===true});
  });
  socket.on("room-chat",async ({to,text,replyToId},reply=()=>{})=>{
    try {
      const from=sessions.get(socket.id), recipient=String(to||"").trim();
      const clean=String(text||"").trim().slice(0,1000);
      const quotedId=replyToId==null?"":String(replyToId);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^\d{8}$/.test(recipient)||recipient===from||!clean)return reply({ok:false,error:"Invalid message."});
      if(quotedId&&!/^[1-9]\d{0,17}$/.test(quotedId))return reply({ok:false,error:"That reply reference is invalid."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const targetUser=await loadUserByNumber(recipient);
      if(!targetUser)return reply({ok:false,error:"That WorldCall account was not found."});
      let quoted=null;
      if(quotedId){
        const original=await pool.query(
          "SELECT id,sender,body FROM worldcall_messages WHERE id=$1 AND " +
          "((sender=$2 AND recipient=$3) OR (sender=$3 AND recipient=$2))",
          [quotedId,from,recipient]);
        if(!original.rowCount)return reply({ok:false,error:"The message you are replying to is not in this conversation."});
        quoted=original.rows[0];
      }
      const saved=await pool.query(
        "INSERT INTO worldcall_messages (sender,recipient,body,reply_to_id) VALUES ($1,$2,$3,$4) RETURNING id,created_at",
        [from,recipient,clean,quoted?quoted.id:null]);
      const message={id:String(saved.rows[0].id),from,name:publicUser(from)?.name||"WorldCall user",
        text:clean,at:new Date(saved.rows[0].created_at).getTime(),
        replyTo:quoted?{id:String(quoted.id),from:String(quoted.sender).trim(),
          name:publicUser(String(quoted.sender).trim())?.name||"WorldCall user",text:quoted.body}:null,
        reactions:[]};
      const target=online.get(recipient);
      if(target)io.to(target).emit("room-chat",message);
      reply({ok:true,message,delivered:Boolean(target)});
    } catch(error) {
      console.error("WorldCall message send error:",error.message);
      reply({ok:false,error:"Message could not be saved. Please try again."});
    }
  });
  socket.on("edit-message",async ({messageId,text}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(messageId||""),clean=String(text||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!clean||clean.length>1000)
        return reply({ok:false,error:"Use a valid message and text of 1–1,000 characters."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const updated=await pool.query(
        "UPDATE worldcall_messages SET body=$3,edited_at=NOW() " +
        "WHERE id=$1 AND sender=$2 AND deleted_at IS NULL " +
        "RETURNING id,sender,recipient,body,edited_at",
        [id,from,clean]);
      if(!updated.rowCount)return reply({ok:false,error:"Only your own active messages can be edited."});
      const row=updated.rows[0],recipient=String(row.recipient).trim();
      const update={id:String(row.id),text:row.body,editedAt:new Date(row.edited_at).getTime()};
      const target=online.get(recipient);
      if(target)io.to(target).emit("message-updated",update);
      reply({ok:true,update});
    }catch(error){
      console.error("WorldCall message edit error:",error.message);
      reply({ok:false,error:"The message could not be edited. Please try again."});
    }
  });
  socket.on("delete-message",async ({messageId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(messageId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid message."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const deleted=await pool.query(
        "UPDATE worldcall_messages SET body='This message was deleted.',deleted_at=NOW(),edited_at=NULL " +
        "WHERE id=$1 AND sender=$2 AND deleted_at IS NULL " +
        "RETURNING id,recipient,deleted_at",
        [id,from]);
      if(!deleted.rowCount)return reply({ok:false,error:"Only your own active messages can be deleted."});
      await pool.query("DELETE FROM worldcall_message_reactions WHERE message_id=$1",[id]);
      const row=deleted.rows[0],recipient=String(row.recipient).trim();
      const update={id:String(row.id),deleted:true,deletedAt:new Date(row.deleted_at).getTime()};
      const target=online.get(recipient);
      if(target)io.to(target).emit("message-deleted",update);
      reply({ok:true,update});
    }catch(error){
      console.error("WorldCall message delete error:",error.message);
      reply({ok:false,error:"The message could not be deleted. Please try again."});
    }
  });
  socket.on("message-reaction",async ({messageId,reaction}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(messageId||"");
      const allowed=["👏","❤️","😂","👍","🎉","✨"];
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!allowed.includes(reaction))
        return reply({ok:false,error:"Choose a valid message reaction."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const found=await pool.query(
        "SELECT sender,recipient FROM worldcall_messages WHERE id=$1 AND (sender=$2 OR recipient=$2)",
        [id,from]);
      if(!found.rowCount)return reply({ok:false,error:"That message is not part of your conversations."});
      const row=found.rows[0],sender=String(row.sender).trim(),recipient=String(row.recipient).trim();
      const other=sender===from?recipient:sender;
      const existing=await pool.query(
        "DELETE FROM worldcall_message_reactions WHERE message_id=$1 AND user_number=$2 AND reaction=$3 RETURNING message_id",
        [id,from,reaction]);
      if(!existing.rowCount){
        await pool.query(
          "INSERT INTO worldcall_message_reactions (message_id,user_number,reaction) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
          [id,from,reaction]);
      }
      async function reactionsFor(viewer){
        const result=await pool.query(
          "SELECT reaction,COUNT(*)::int AS total,BOOL_OR(user_number=$2) AS mine " +
          "FROM worldcall_message_reactions WHERE message_id=$1 GROUP BY reaction ORDER BY reaction",
          [id,viewer]);
        return result.rows.map(item=>({emoji:item.reaction,count:item.total,reactedByMe:item.mine===true}));
      }
      const [mine,theirs]=await Promise.all([reactionsFor(from),reactionsFor(other)]);
      const target=online.get(other);
      if(target)io.to(target).emit("message-reaction-update",{messageId:id,reactions:theirs});
      reply({ok:true,messageId:id,reactions:mine});
    }catch(error){
      console.error("WorldCall message reaction error:",error.message);
      reply({ok:false,error:"The reaction could not be saved. Please try again."});
    }
  });
  socket.on("voice-note",({to,audio,type,duration})=>{
    const from=sessions.get(socket.id),target=online.get(String(to||""));
    if(!from||!target||!Buffer.isBuffer(audio)||audio.length>2*1024*1024)return;
    const safeType=["audio/webm","audio/webm;codecs=opus","audio/mp4","audio/ogg"].includes(String(type||""))?String(type):"audio/webm";
    io.to(target).emit("voice-note",{from,name:publicUser(from)?.name||"Guest",audio,type:safeType,duration:Math.max(1,Math.min(30,Math.round(Number(duration)||1))),at:Date.now()});
  });
  socket.on("room-reaction",({to,reaction})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    const allowed=["👏","❤️","😂","👍","🎉","✨"];
    if(!from||!target||!allowed.includes(reaction))return;
    io.to(target).emit("room-reaction",{from,name:publicUser(from)?.name||"Guest",reaction});
  });

  // WorldCall PlayTogether: persistent gamer profiles and invite-code parties.
  socket.on("load-playtogether",async (_payload={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const profile=await pool.query("SELECT gamer_tag,preferred_game,platform,status,discoverable FROM worldcall_game_profiles WHERE user_number=$1",[from]);
      const parties=await pool.query("SELECT p.id,p.name,p.game,p.platform,p.invite_code,p.owner,p.launch_at,(SELECT COUNT(*)::int FROM worldcall_game_party_members x WHERE x.party_id=p.id) AS member_count FROM worldcall_game_parties p JOIN worldcall_game_party_members m ON m.party_id=p.id WHERE m.user_number=$1 AND p.status='open' ORDER BY p.created_at DESC LIMIT 30",[from]);
      const ids=parties.rows.map(p=>p.id);
      const members=await pool.query("SELECT m.party_id,m.user_number,u.name,m.role,m.is_ready FROM worldcall_game_party_members m JOIN worldcall_users u ON u.number=m.user_number WHERE m.party_id=ANY($1::bigint[]) ORDER BY m.joined_at",[ids]);
      const chats=await pool.query("SELECT q.id,q.party_id,q.sender,u.name,q.body,q.created_at FROM (SELECT id,party_id,sender,body,created_at,ROW_NUMBER() OVER(PARTITION BY party_id ORDER BY created_at DESC,id DESC) AS rn FROM worldcall_game_party_messages WHERE party_id=ANY($1::bigint[])) q JOIN worldcall_users u ON u.number=q.sender WHERE q.rn<=30 ORDER BY q.party_id,q.created_at",[ids]);
      const invites=await pool.query("SELECT i.id,i.party_id,p.name AS party_name,p.game,p.platform,u.name AS inviter_name,i.inviter FROM worldcall_game_party_invites i JOIN worldcall_game_parties p ON p.id=i.party_id JOIN worldcall_users u ON u.number=i.inviter WHERE i.invitee=$1 AND i.status='pending' AND p.status='open' ORDER BY i.created_at DESC LIMIT 20",[from]);
      const events=await pool.query("SELECT e.id,e.party_id,e.title,e.starts_at,e.created_by,u.name AS creator_name,(SELECT COUNT(*)::int FROM worldcall_game_party_event_rsvps r WHERE r.event_id=e.id AND r.response='going') AS going_count,(SELECT COUNT(*)::int FROM worldcall_game_party_event_rsvps r WHERE r.event_id=e.id AND r.response='maybe') AS maybe_count,(SELECT r.response FROM worldcall_game_party_event_rsvps r WHERE r.event_id=e.id AND r.user_number=$2) AS my_response FROM worldcall_game_party_events e JOIN worldcall_users u ON u.number=e.created_by WHERE e.party_id=ANY($1::bigint[]) AND e.starts_at>NOW()-INTERVAL '1 day' ORDER BY e.starts_at ASC LIMIT 60",[ids,from]);
      const polls=await pool.query("SELECT p.id,p.party_id,p.question,p.created_by,(SELECT COUNT(*)::int FROM worldcall_game_party_poll_votes v WHERE v.poll_id=p.id) AS total_votes,(SELECT v.option_id FROM worldcall_game_party_poll_votes v WHERE v.poll_id=p.id AND v.user_number=$2) AS my_option FROM worldcall_game_party_polls p WHERE p.party_id=ANY($1::bigint[]) AND p.closed_at IS NULL ORDER BY p.created_at DESC LIMIT 60",[ids,from]);
      const pollIds=polls.rows.map(p=>p.id);
      const pollOptions=await pool.query("SELECT o.id,o.poll_id,o.label,o.position,COUNT(v.user_number)::int AS vote_count FROM worldcall_game_party_poll_options o LEFT JOIN worldcall_game_party_poll_votes v ON v.option_id=o.id WHERE o.poll_id=ANY($1::bigint[]) GROUP BY o.id,o.poll_id,o.label,o.position ORDER BY o.poll_id,o.position",[pollIds]);
      const map={},chatMap={},eventMap={},pollMap={};for(const m of members.rows){const id=String(m.party_id);(map[id]||(map[id]=[])).push({number:String(m.user_number).trim(),name:m.name,role:m.role,ready:m.is_ready===true});}
      for(const m of chats.rows){const id=String(m.party_id);(chatMap[id]||(chatMap[id]=[])).push({id:String(m.id),sender:String(m.sender).trim(),name:m.name,body:m.body,createdAt:m.created_at});}
      for(const e of events.rows){const id=String(e.party_id);(eventMap[id]||(eventMap[id]=[])).push({id:String(e.id),title:e.title,startsAt:e.starts_at,createdBy:String(e.created_by).trim(),creatorName:e.creator_name,goingCount:Number(e.going_count)||0,maybeCount:Number(e.maybe_count)||0,myResponse:e.my_response||null});}
      for(const p of polls.rows){const id=String(p.party_id);(pollMap[id]||(pollMap[id]=[])).push({id:String(p.id),question:p.question,createdBy:String(p.created_by).trim(),totalVotes:Number(p.total_votes)||0,myOption:p.my_option?String(p.my_option):null,options:[]});}
      for(const o of pollOptions.rows){const parent=polls.rows.find(p=>String(p.id)===String(o.poll_id));if(!parent)continue;const target=(pollMap[String(parent.party_id)]||[]).find(p=>p.id===String(o.poll_id));if(target)target.options.push({id:String(o.id),label:o.label,votes:Number(o.vote_count)||0});}
      reply({ok:true,profile:profile.rows[0]||{gamer_tag:"",preferred_game:"",platform:"PC",status:"Online",discoverable:false},
        parties:parties.rows.map(p=>({id:String(p.id),name:p.name,game:p.game,platform:p.platform,inviteCode:p.invite_code,owner:String(p.owner).trim(),memberCount:Number(p.member_count)||1,launchAt:p.launch_at||null,members:map[String(p.id)]||[],messages:chatMap[String(p.id)]||[],events:eventMap[String(p.id)]||[],polls:pollMap[String(p.id)]||[]})),
        invitations:invites.rows.map(i=>({id:String(i.id),partyId:String(i.party_id),partyName:i.party_name,game:i.game,platform:i.platform,inviter:i.inviter,inviterName:i.inviter_name}))});
    }catch(e){console.error("PlayTogether load error:",e.message);reply({ok:false,error:"PlayTogether could not be loaded."});}
  });
  socket.on("save-game-profile",async ({gamerTag="",game="",platform="PC",status="Online",discoverable=false}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const tag=String(gamerTag||"").trim().replace(/\s+/g," ").slice(0,24),preferred=String(game||"").trim().replace(/\s+/g," ").slice(0,60);
      if(tag.length<2)return reply({ok:false,error:"Your gamer tag must contain at least 2 characters."});
      if(!["PC","PlayStation","Xbox","Mobile","Cross-platform"].includes(platform)||!["Online","Looking for players","In game"].includes(status))return reply({ok:false,error:"Choose a valid platform and status."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const isDiscoverable=discoverable===true;
      await pool.query("INSERT INTO worldcall_game_profiles(user_number,gamer_tag,preferred_game,platform,status,discoverable) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_number) DO UPDATE SET gamer_tag=EXCLUDED.gamer_tag,preferred_game=EXCLUDED.preferred_game,platform=EXCLUDED.platform,status=EXCLUDED.status,discoverable=EXCLUDED.discoverable,updated_at=NOW()",[from,tag,preferred,platform,status,isDiscoverable]);
      reply({ok:true,profile:{gamer_tag:tag,preferred_game:preferred,platform,status,discoverable:isDiscoverable}});
    }catch(e){console.error("PlayTogether profile error:",e.message);reply({ok:false,error:"Gaming profile could not be saved."});}
  });
  socket.on("search-game-players",async ({query=""}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const term=String(query||"").trim().replace(/\s+/g," ").slice(0,60);
      if(term.length<2)return reply({ok:false,error:"Enter at least 2 characters to search."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const found=await pool.query("SELECT g.user_number,g.gamer_tag,g.preferred_game,g.platform,g.status FROM worldcall_game_profiles g WHERE g.discoverable=TRUE AND g.user_number<>$1 AND (g.gamer_tag ILIKE $2 OR g.preferred_game ILIKE $2) ORDER BY CASE WHEN g.gamer_tag ILIKE $2 THEN 0 ELSE 1 END,g.updated_at DESC LIMIT 20",[from,"%"+term+"%"]);
      reply({ok:true,players:found.rows.map(p=>({number:String(p.user_number).trim(),gamerTag:p.gamer_tag,game:p.preferred_game,platform:p.platform,status:p.status}))});
    }catch(e){console.error("PlayTogether player search error:",e.message);reply({ok:false,error:"Player search could not be completed."});}
  });
  socket.on("create-game-party",async ({name,game,platform="PC"}={},reply=()=>{})=>{
    const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
    const n=String(name||"").trim().replace(/\s+/g," ").slice(0,50),g=String(game||"").trim().replace(/\s+/g," ").slice(0,60);
    if(n.length<2||g.length<2)return reply({ok:false,error:"Enter a party name and game title."});
    if(!["PC","PlayStation","Xbox","Mobile","Cross-platform"].includes(platform))return reply({ok:false,error:"Choose a valid platform."});
    const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      let code="",taken=true;for(let i=0;i<8&&taken;i++){code=crypto.randomBytes(4).toString("hex").toUpperCase();const q=await client.query("SELECT 1 FROM worldcall_game_parties WHERE invite_code=$1",[code]);taken=q.rowCount>0;}
      if(taken)throw new Error("Invite code allocation failed");
      const made=await client.query("INSERT INTO worldcall_game_parties(name,game,platform,invite_code,owner) VALUES($1,$2,$3,$4,$5) RETURNING id,name,game,platform,invite_code,owner",[n,g,platform,code,from]);
      const p=made.rows[0];await client.query("INSERT INTO worldcall_game_party_members(party_id,user_number,role) VALUES($1,$2,'owner')",[p.id,from]);await client.query("COMMIT");
      reply({ok:true,party:{id:String(p.id),name:p.name,game:p.game,platform:p.platform,inviteCode:p.invite_code,owner:from,memberCount:1,members:[{number:from,name:publicUser(from)?.name||"You",role:"owner"}]}});
    }catch(e){if(client)try{await client.query("ROLLBACK");}catch(_){};console.error("PlayTogether create party error:",e.message);reply({ok:false,error:"Gaming party could not be created."});}finally{client?.release();}
  });
  socket.on("join-game-party",async ({inviteCode}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const code=String(inviteCode||"").trim().toUpperCase();if(!/^[A-F0-9]{8}$/.test(code))return reply({ok:false,error:"Enter the 8-character invite code."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const found=await pool.query("SELECT id,name,game,platform,invite_code,owner FROM worldcall_game_parties WHERE invite_code=$1 AND status='open'",[code]);if(!found.rowCount)return reply({ok:false,error:"That invite code is invalid or the party has closed."});
      const p=found.rows[0],existing=await pool.query("SELECT 1 FROM worldcall_game_party_members WHERE party_id=$1 AND user_number=$2",[p.id,from]);
      const count=await pool.query("SELECT COUNT(*)::int AS count FROM worldcall_game_party_members WHERE party_id=$1",[p.id]);
      if(!existing.rowCount&&Number(count.rows[0].count)>=8)return reply({ok:false,error:"This party is full (maximum 8 players)."});
      await pool.query("INSERT INTO worldcall_game_party_members(party_id,user_number,role) VALUES($1,$2,'member') ON CONFLICT(party_id,user_number) DO NOTHING",[p.id,from]);
      const others=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1 AND user_number<>$2",[p.id,from]);for(const row of others.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-updated",{partyId:String(p.id)});}
      reply({ok:true,party:{id:String(p.id),name:p.name}});
    }catch(e){console.error("PlayTogether join party error:",e.message);reply({ok:false,error:"Could not join that party."});}
  });
  socket.on("invite-game-party-member",async ({partyId,number}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(partyId||""),target=String(number||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!/^\d{8}$/.test(target)||target===from)return reply({ok:false,error:"Enter a valid friend's 8-digit WorldCall ID."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const p=await pool.query("SELECT id FROM worldcall_game_parties WHERE id=$1 AND owner=$2 AND status='open'",[id,from]);if(!p.rowCount)return reply({ok:false,error:"Only the party owner can invite players."});
      const user=await pool.query("SELECT 1 FROM worldcall_users WHERE number=$1",[target]);if(!user.rowCount)return reply({ok:false,error:"No WorldCall account has that ID."});
      const exists=await pool.query("SELECT 1 FROM worldcall_game_party_members WHERE party_id=$1 AND user_number=$2",[id,target]);
      if(exists.rowCount)return reply({ok:false,error:"That player is already in the party."});
      const count=await pool.query("SELECT COUNT(*)::int AS count FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      if(Number(count.rows[0].count)>=8)return reply({ok:false,error:"This party is full (maximum 8 players)."});
      await pool.query("INSERT INTO worldcall_game_party_invites(party_id,invitee,inviter,status) VALUES($1,$2,$3,'pending') ON CONFLICT(party_id,invitee) DO UPDATE SET inviter=EXCLUDED.inviter,status='pending',created_at=NOW()",[id,target,from]);
      const sid=online.get(target);if(sid)io.to(sid).emit("play-party-invited",{partyId:id});
      reply({ok:true,message:"Invitation sent. They must accept before joining."});
    }catch(e){console.error("PlayTogether invite player error:",e.message);reply({ok:false,error:"Could not invite that player."});}
  });
  socket.on("leave-game-party",async ({partyId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(partyId||"");if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid party."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const p=await pool.query("SELECT owner FROM worldcall_game_parties WHERE id=$1 AND status='open'",[id]);if(!p.rowCount)return reply({ok:false,error:"This party has already closed."});
      const member=await pool.query("SELECT 1 FROM worldcall_game_party_members WHERE party_id=$1 AND user_number=$2",[id,from]);if(!member.rowCount)return reply({ok:false,error:"You are not in this party."});
      const owner=String(p.rows[0].owner).trim()===from;if(owner)await pool.query("UPDATE worldcall_game_parties SET status='closed' WHERE id=$1",[id]);else await pool.query("DELETE FROM worldcall_game_party_members WHERE party_id=$1 AND user_number=$2",[id,from]);
      const others=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1 AND user_number<>$2",[id,from]);for(const row of others.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-updated",{partyId:id,closed:owner});}
      reply({ok:true,closed:owner});
    }catch(e){console.error("PlayTogether leave party error:",e.message);reply({ok:false,error:"Could not update this party."});}
  });


  socket.on("respond-game-party-invite",async ({inviteId,accept=false}={},reply=()=>{})=>{
    let client;
    try{
      const from=sessions.get(socket.id),id=String(inviteId||"");if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Invalid invitation."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      client=await pool.connect();await client.query("BEGIN");
      const found=await client.query("SELECT i.party_id,p.status FROM worldcall_game_party_invites i JOIN worldcall_game_parties p ON p.id=i.party_id WHERE i.id=$1 AND i.invitee=$2 AND i.status='pending' FOR UPDATE",[id,from]);
      if(!found.rowCount){await client.query("ROLLBACK");return reply({ok:false,error:"This invitation is no longer available."});}
      const partyId=found.rows[0].party_id;
      if(found.rows[0].status!=="open"){await client.query("UPDATE worldcall_game_party_invites SET status='declined' WHERE id=$1",[id]);await client.query("COMMIT");return reply({ok:false,error:"This party has closed."});}
      if(accept){
        const count=await client.query("SELECT COUNT(*)::int AS count FROM worldcall_game_party_members WHERE party_id=$1",[partyId]);
        if(Number(count.rows[0].count)>=8){await client.query("ROLLBACK");return reply({ok:false,error:"This party is full."});}
        await client.query("INSERT INTO worldcall_game_party_members(party_id,user_number,role) VALUES($1,$2,'member') ON CONFLICT(party_id,user_number) DO NOTHING",[partyId,from]);
        await client.query("UPDATE worldcall_game_party_invites SET status='accepted' WHERE id=$1",[id]);
      }else await client.query("UPDATE worldcall_game_party_invites SET status='declined' WHERE id=$1",[id]);
      await client.query("COMMIT");
      const partyMembers=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[partyId]);
      for(const row of partyMembers.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-updated",{partyId:String(partyId)});}
      reply({ok:true,accepted:!!accept});
    }catch(e){if(client)try{await client.query("ROLLBACK");}catch(_){};console.error("PlayTogether invite response error:",e.message);reply({ok:false,error:"Could not respond to this invitation."});}
    finally{client?.release();}
  });
  socket.on("create-game-party-event",async ({partyId,title,startsAt}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(partyId||""),name=String(title||"").trim().replace(/\s+/g," ").slice(0,60),time=Date.parse(startsAt);
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||name.length<3||!Number.isFinite(time))return reply({ok:false,error:"Enter an event title and valid date/time."});
      if(time<Date.now()+2*60*1000||time>Date.now()+365*24*60*60*1000)return reply({ok:false,error:"Choose a time at least 2 minutes from now and within the next year."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const party=await pool.query("SELECT owner FROM worldcall_game_parties WHERE id=$1 AND status='open'",[id]);
      if(!party.rowCount||String(party.rows[0].owner).trim()!==from)return reply({ok:false,error:"Only the party host can schedule a session."});
      const inserted=await pool.query("INSERT INTO worldcall_game_party_events(party_id,title,starts_at,created_by) VALUES($1,$2,$3,$4) RETURNING id,title,starts_at,created_by",[id,name,new Date(time).toISOString(),from]);
      const event={id:String(inserted.rows[0].id),partyId:id,title:inserted.rows[0].title,startsAt:inserted.rows[0].starts_at,createdBy:from,creatorName:publicUser(from)?.name||"Host",goingCount:0,maybeCount:0,myResponse:null};
      const members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-event-updated",{partyId:id});}
      reply({ok:true,event});
    }catch(e){console.error("PlayTogether event creation error:",e.message);reply({ok:false,error:"Could not schedule this session."});}
  });
  socket.on("respond-game-party-event",async ({eventId,response}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(eventId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!["going","maybe","not_going"].includes(response))return reply({ok:false,error:"Choose a valid event response."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const event=await pool.query("SELECT e.party_id FROM worldcall_game_party_events e JOIN worldcall_game_parties p ON p.id=e.party_id JOIN worldcall_game_party_members m ON m.party_id=e.party_id WHERE e.id=$1 AND p.status='open' AND m.user_number=$2",[id,from]);
      if(!event.rowCount)return reply({ok:false,error:"Only current party members can RSVP to this event."});
      await pool.query("INSERT INTO worldcall_game_party_event_rsvps(event_id,user_number,response) VALUES($1,$2,$3) ON CONFLICT(event_id,user_number) DO UPDATE SET response=EXCLUDED.response,updated_at=NOW()",[id,from,response]);
      const partyId=String(event.rows[0].party_id),members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[partyId]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-event-updated",{partyId});}
      reply({ok:true,response});
    }catch(e){console.error("PlayTogether event RSVP error:",e.message);reply({ok:false,error:"Could not save your RSVP."});}
  });
  socket.on("cancel-game-party-event",async ({eventId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(eventId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid event."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const removed=await pool.query("DELETE FROM worldcall_game_party_events e USING worldcall_game_parties p WHERE e.id=$1 AND p.id=e.party_id AND p.owner=$2 AND p.status='open' RETURNING e.party_id",[id,from]);
      if(!removed.rowCount)return reply({ok:false,error:"Only the party host can cancel this event."});
      const partyId=String(removed.rows[0].party_id),members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[partyId]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-event-updated",{partyId});}
      reply({ok:true});
    }catch(e){console.error("PlayTogether event cancellation error:",e.message);reply({ok:false,error:"Could not cancel this session."});}
  });

  socket.on("create-game-party-poll",async ({partyId,question,options}={},reply=()=>{})=>{
    let client;
    try{
      const from=sessions.get(socket.id),id=String(partyId||""),prompt=String(question||"").trim().slice(0,120);
      const choices=Array.isArray(options)?options.map(v=>String(v||"").trim().slice(0,40)).filter(Boolean):[];
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9][0-9]{0,17}$/.test(id)||prompt.length<5||choices.length<2||choices.length>6||new Set(choices.map(v=>v.toLowerCase())).size!==choices.length)return reply({ok:false,error:"Add a question and 2–6 different options."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const member=await pool.query("SELECT 1 FROM worldcall_game_party_members m JOIN worldcall_game_parties p ON p.id=m.party_id WHERE m.party_id=$1 AND m.user_number=$2 AND p.status='open'",[id,from]);
      if(!member.rowCount)return reply({ok:false,error:"Only current party members can create polls."});
      client=await pool.connect();await client.query("BEGIN");
      const inserted=await client.query("INSERT INTO worldcall_game_party_polls(party_id,question,created_by) VALUES($1,$2,$3) RETURNING id",[id,prompt,from]);
      const pollId=inserted.rows[0].id;
      for(let i=0;i<choices.length;i++)await client.query("INSERT INTO worldcall_game_party_poll_options(poll_id,label,position) VALUES($1,$2,$3)",[pollId,choices[i],i]);
      await client.query("COMMIT");
      const members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-poll-updated",{partyId:id});}
      reply({ok:true,pollId:String(pollId)});
    }catch(e){if(client)try{await client.query("ROLLBACK");}catch(_){};console.error("PlayTogether poll creation error:",e.message);reply({ok:false,error:"Could not create this poll."});}
    finally{client?.release();}
  });
  socket.on("vote-game-party-poll",async ({pollId,optionId}={},reply=()=>{})=>{
    let client;
    try{
      const from=sessions.get(socket.id),id=String(pollId||""),choice=String(optionId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9][0-9]{0,17}$/.test(id)||!/^[1-9][0-9]{0,17}$/.test(choice))return reply({ok:false,error:"Choose a valid poll option."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      client=await pool.connect();await client.query("BEGIN");
      const poll=await client.query("SELECT p.party_id FROM worldcall_game_party_polls p JOIN worldcall_game_parties g ON g.id=p.party_id JOIN worldcall_game_party_members m ON m.party_id=p.party_id WHERE p.id=$1 AND p.closed_at IS NULL AND g.status='open' AND m.user_number=$2 FOR UPDATE OF p",[id,from]);
      if(!poll.rowCount){await client.query("ROLLBACK");return reply({ok:false,error:"This poll is closed or you are no longer a party member."});}
      const option=await client.query("SELECT 1 FROM worldcall_game_party_poll_options WHERE id=$1 AND poll_id=$2",[choice,id]);
      if(!option.rowCount){await client.query("ROLLBACK");return reply({ok:false,error:"That option does not belong to this poll."});}
      await client.query("INSERT INTO worldcall_game_party_poll_votes(poll_id,option_id,user_number) VALUES($1,$2,$3) ON CONFLICT(poll_id,user_number) DO UPDATE SET option_id=EXCLUDED.option_id,updated_at=NOW()",[id,choice,from]);
      await client.query("COMMIT");
      const partyId=String(poll.rows[0].party_id),members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[partyId]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-poll-updated",{partyId});}
      reply({ok:true});
    }catch(e){if(client)try{await client.query("ROLLBACK");}catch(_){};console.error("PlayTogether poll vote error:",e.message);reply({ok:false,error:"Could not save your vote."});}
    finally{client?.release();}
  });

  socket.on("set-game-party-ready",async ({partyId,ready=false}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(partyId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid party."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const changed=await pool.query("UPDATE worldcall_game_party_members m SET is_ready=$3 FROM worldcall_game_parties p WHERE m.party_id=$1 AND m.user_number=$2 AND p.id=m.party_id AND p.status='open' RETURNING p.id",[id,from,ready===true]);
      if(!changed.rowCount)return reply({ok:false,error:"Only current party members can change readiness."});
      await pool.query("UPDATE worldcall_game_parties SET launch_at=NULL WHERE id=$1",[id]);
      const members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-updated",{partyId:id});}
      reply({ok:true,ready:ready===true});
    }catch(error){console.error("PlayTogether ready status error:",error.message);reply({ok:false,error:"Your ready status could not be saved."});}
  });
  socket.on("start-game-party-match",async ({partyId}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(partyId||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id))return reply({ok:false,error:"Choose a valid party."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const party=await pool.query("SELECT owner FROM worldcall_game_parties WHERE id=$1 AND status='open'",[id]);
      if(!party.rowCount||String(party.rows[0].owner).trim()!==from)return reply({ok:false,error:"Only the party host can start the match countdown."});
      const readiness=await pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE is_ready=TRUE)::int AS ready FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      const total=Number(readiness.rows[0].total)||0,ready=Number(readiness.rows[0].ready)||0;
      if(total<2)return reply({ok:false,error:"Invite at least one friend before starting a match."});
      if(ready!==total)return reply({ok:false,error:"Everyone must be ready before the host can start."});
      const saved=await pool.query("UPDATE worldcall_game_parties SET launch_at=NOW()+INTERVAL '8 seconds' WHERE id=$1 RETURNING launch_at",[id]);
      const launchAt=saved.rows[0].launch_at,members=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      for(const row of members.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-launch-countdown",{partyId:id,launchAt});}
      reply({ok:true,launchAt});
    }catch(error){console.error("PlayTogether party launch error:",error.message);reply({ok:false,error:"The party countdown could not be started."});}
  });
  socket.on("send-game-party-message",async ({partyId,body}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),id=String(partyId||""),message=String(body||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(id)||!message||message.length>500)return reply({ok:false,error:"Messages must be 1–500 characters."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const member=await pool.query("SELECT 1 FROM worldcall_game_party_members m JOIN worldcall_game_parties p ON p.id=m.party_id WHERE m.party_id=$1 AND m.user_number=$2 AND p.status='open'",[id,from]);
      if(!member.rowCount)return reply({ok:false,error:"Only current party members can chat."});
      const inserted=await pool.query("INSERT INTO worldcall_game_party_messages(party_id,sender,body) VALUES($1,$2,$3) RETURNING id,created_at",[id,from,message]);
      const user=publicUser(from),payload={id:String(inserted.rows[0].id),partyId:id,sender:from,name:user?.name||"Player",body:message,createdAt:inserted.rows[0].created_at};
      const recipients=await pool.query("SELECT user_number FROM worldcall_game_party_members WHERE party_id=$1",[id]);
      for(const row of recipients.rows){const sid=online.get(String(row.user_number).trim());if(sid)io.to(sid).emit("play-party-message",payload);}
      reply({ok:true,message:payload});
    }catch(e){console.error("PlayTogether party message error:",e.message);reply({ok:false,error:"Could not send party message."});}
  });

  // Personal productivity items: private, account-scoped tasks, notes and calendar events.
  socket.on("productivity:load",async (_payload={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const result=await pool.query(
        "SELECT id,kind,title,body,due_at,completed,created_at,updated_at FROM worldcall_productivity_items WHERE owner=$1 ORDER BY CASE kind WHEN 'task' THEN 0 WHEN 'event' THEN 1 ELSE 2 END,completed ASC,due_at ASC NULLS LAST,updated_at DESC LIMIT 200",
        [from]);
      reply({ok:true,items:result.rows.map(row=>({id:String(row.id),kind:row.kind,title:row.title,body:row.body,dueAt:row.due_at,completed:row.completed===true,createdAt:row.created_at,updatedAt:row.updated_at}))});
    }catch(error){console.error("WorldCall productivity load error:",error.message);reply({ok:false,error:"Your productivity workspace could not be loaded."});}
  });
  socket.on("productivity:save",async ({id,kind,title,body="",dueAt=null,completed=false}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const cleanKind=String(kind||"");
      const cleanTitle=String(title||"").trim().replace(/\s+/g," ").slice(0,120);
      const cleanBody=String(body||"").trim().slice(0,5000);
      if(!["task","note","event"].includes(cleanKind)||cleanTitle.length<1)return reply({ok:false,error:"Choose a valid item type and enter a title."});
      let parsedDue=null;
      if(dueAt!==null&&dueAt!==undefined&&String(dueAt).trim()!==""){
        const date=new Date(dueAt);
        if(!Number.isFinite(date.getTime()))return reply({ok:false,error:"Choose a valid date and time."});
        parsedDue=date.toISOString();
      }
      const done=cleanKind==="task"&&completed===true;
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      let saved;
      if(id!==undefined&&id!==null&&String(id)!==""){
        const itemId=String(id);
        if(!/^[1-9]\d{0,17}$/.test(itemId))return reply({ok:false,error:"Choose a valid item."});
        saved=await pool.query(
          "UPDATE worldcall_productivity_items SET kind=$3,title=$4,body=$5,due_at=$6,completed=$7,updated_at=NOW() WHERE id=$1 AND owner=$2 RETURNING id,kind,title,body,due_at,completed,created_at,updated_at",
          [itemId,from,cleanKind,cleanTitle,cleanBody,parsedDue,done]);
      }else{
        const count=await pool.query("SELECT COUNT(*)::int AS count FROM worldcall_productivity_items WHERE owner=$1",[from]);
        if(Number(count.rows[0]?.count)>=200)return reply({ok:false,error:"Your workspace has reached its 200-item limit. Delete an old item to make room."});
        saved=await pool.query(
          "INSERT INTO worldcall_productivity_items(owner,kind,title,body,due_at,completed) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,kind,title,body,due_at,completed,created_at,updated_at",
          [from,cleanKind,cleanTitle,cleanBody,parsedDue,done]);
      }
      if(!saved.rowCount)return reply({ok:false,error:"That item could not be found in your account."});
      const row=saved.rows[0];
      reply({ok:true,item:{id:String(row.id),kind:row.kind,title:row.title,body:row.body,dueAt:row.due_at,completed:row.completed===true,createdAt:row.created_at,updatedAt:row.updated_at}});
    }catch(error){console.error("WorldCall productivity save error:",error.message);reply({ok:false,error:"Your item could not be saved."});}
  });
  socket.on("productivity:delete",async ({id}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),itemId=String(id||"");
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^[1-9]\d{0,17}$/.test(itemId))return reply({ok:false,error:"Choose a valid item."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const removed=await pool.query("DELETE FROM worldcall_productivity_items WHERE id=$1 AND owner=$2 RETURNING id",[itemId,from]);
      if(!removed.rowCount)return reply({ok:false,error:"That item was not found in your account."});
      reply({ok:true,id:itemId});
    }catch(error){console.error("WorldCall productivity delete error:",error.message);reply({ok:false,error:"Your item could not be deleted."});}
  });

  socket.on("global-search", async ({query} = {}, reply = () => {}) => {
    try {
      const from = sessions.get(socket.id);
      if (!from) return reply({ok:false,error:"Sign in first."});
      const term = String(query || "").trim().slice(0,80);
      if (term.length < 2) return reply({ok:true,results:[]});
      const dbError = await databaseSetupError();
      if (dbError) return reply({ok:false,error:dbError});
      const pattern = "%" + term + "%";
      const found = await pool.query(
        "SELECT * FROM (" +
        "SELECT 'direct'::text AS kind, CASE WHEN m.sender=$1 THEN BTRIM(m.recipient) ELSE BTRIM(m.sender) END AS target_id, " +
        "u.name AS title, 'Direct message'::text AS subtitle, LEFT(m.body,220) AS snippet, m.created_at, " +
        "NULL::text AS channel_id, NULL::text AS space_role, 0::int AS member_count " +
        "FROM worldcall_messages m JOIN worldcall_users u ON u.number=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END " +
        "WHERE (m.sender=$1 OR m.recipient=$1) AND m.deleted_at IS NULL AND (m.body ILIKE $2 OR u.name ILIKE $2 OR u.username ILIKE $2) " +
        "UNION ALL " +
        "SELECT 'group'::text, g.id::text, g.name, 'Group message'::text, LEFT(m.body,220), m.created_at, NULL::text, NULL::text, " +
        "(SELECT COUNT(*)::int FROM worldcall_group_members gm2 WHERE gm2.group_id=g.id) " +
        "FROM worldcall_group_messages m JOIN worldcall_groups g ON g.id=m.group_id " +
        "JOIN worldcall_group_members gm ON gm.group_id=g.id AND gm.user_number=$1 " +
        "WHERE m.deleted_at IS NULL AND (m.body ILIKE $2 OR g.name ILIKE $2) " +
        "UNION ALL " +
        "SELECT 'space'::text, s.id::text, s.name, '#' || c.name, LEFT(m.body,220), m.created_at, c.id::text, sm.role, 0::int " +
        "FROM worldcall_space_messages m JOIN worldcall_space_channels c ON c.id=m.channel_id " +
        "JOIN worldcall_spaces s ON s.id=c.space_id JOIN worldcall_space_members sm ON sm.space_id=s.id AND sm.user_number=$1 " +
        "WHERE (m.body ILIKE $2 OR s.name ILIKE $2 OR c.name ILIKE $2)" +
        ") results ORDER BY created_at DESC LIMIT 40", [from,pattern]);
      reply({ok:true,results:found.rows.map(row=>({
        kind:row.kind,targetId:String(row.target_id),title:row.title,subtitle:row.subtitle,snippet:row.snippet,
        at:new Date(row.created_at).getTime(),channelId:row.channel_id?String(row.channel_id):null,
        spaceRole:row.space_role||null,memberCount:Number(row.member_count)||0
      }))});
    } catch(error) {
      console.error("WorldCall global search error:",error.message);
      reply({ok:false,error:"Search could not be completed. Please try again."});
    }
  });

  socket.on("owner:maintenance:get",(_payload={},reply=()=>{})=>{
    if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
    reply({ok:true,enabled:maintenanceMode});
  });
  socket.on("owner:maintenance:set",async ({enabled}={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const next=enabled===true;
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      await pool.query("INSERT INTO worldcall_app_settings (setting_key,setting_value,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()",["maintenance_mode",String(next)]);
      maintenanceMode=next;
      io.emit("maintenance-mode",{enabled:maintenanceMode,message:"WorldCall is currently under development."});
      reply({ok:true,enabled:maintenanceMode});
    }catch(error){console.error("WorldCall maintenance mode update error:",error.message);reply({ok:false,error:"Maintenance mode could not be updated."});}
  });
  socket.on("owner:support-access:get",async (_payload={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const setting=await pool.query("SELECT setting_value FROM worldcall_app_settings WHERE setting_key=$1",["support_diagnostics_enabled"]);
      const history=await pool.query("SELECT enabled,created_at FROM worldcall_support_access_events ORDER BY created_at DESC LIMIT 8");
      reply({ok:true,enabled:setting.rows[0]?.setting_value==="true",history:history.rows.map(row=>({enabled:row.enabled,at:row.created_at}))});
    }catch(error){console.error("WorldCall support access read error:",error.message);reply({ok:false,error:"Support access settings could not be loaded."});}
  });
  socket.on("owner:support-access:set",async ({enabled}={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const next=enabled===true;
      await pool.query("INSERT INTO worldcall_app_settings (setting_key,setting_value,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=EXCLUDED.updated_at",["support_diagnostics_enabled",String(next)]);
      const actor=String(sessions.get(socket.id)||"").trim();
      await pool.query("INSERT INTO worldcall_support_access_events (actor_number,enabled) VALUES ($1,$2)",[actor,next]);
      reply({ok:true,enabled:next});
    }catch(error){console.error("WorldCall support access update error:",error.message);reply({ok:false,error:"Support access setting could not be updated."});}
  });
  socket.on("owner:support-access:report",async (_payload={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const setting=await pool.query("SELECT setting_value FROM worldcall_app_settings WHERE setting_key=$1",["support_diagnostics_enabled"]);
      if(setting.rows[0]?.setting_value!=="true")return reply({ok:false,error:"Enable support diagnostics first."});
      const activeRooms=[...groupCallRooms.values()].filter(room=>room.size>0);
      reply({ok:true,report:{
        product:"WorldCall",generatedAt:new Date().toISOString(),
        runtime:{node:process.version,platform:process.platform,architecture:process.arch,uptimeSeconds:Math.floor(process.uptime()),memoryRssMb:Math.round(process.memoryUsage().rss/1024/1024)},
        services:{database:databaseReady?"connected":"unavailable",aiConfigured:Boolean(env.WORLDCALL_AI_BASE_URL&&env.WORLDCALL_AI_MODEL),emailConfigured:Boolean(env.BREVO_API_KEY&&env.EMAIL_FROM),voiceConfigured:pstnReady,turnRelayConfigured:Boolean(env.WORLDCALL_TURN_URLS&&env.WORLDCALL_TURN_USERNAME&&env.WORLDCALL_TURN_CREDENTIAL)},
        calls:{activeGroupRooms:activeRooms.length,activeGroupParticipants:activeRooms.reduce((total,room)=>total+room.size,0)}
      }});
    }catch(error){console.error("WorldCall support diagnostics report error:",error.message);reply({ok:false,error:"Diagnostics report could not be generated."});}
  });
  socket.on("owner:subscription:grant",async ({number,plan,days=30}={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const target=String(number||"").trim(),cleanPlan=String(plan||"").toLowerCase(),duration=Number(days);
      if(!/^[0-9]{8}$/.test(target))return reply({ok:false,error:"Enter a valid 8-digit WorldCall ID."});
      if(!["pro","ultimate"].includes(cleanPlan))return reply({ok:false,error:"Choose Pro or Ultimate."});
      if(![30,180,365,0].includes(duration))return reply({ok:false,error:"Choose 30 days, 6 months, 1 year, or lifetime."});
      const exists=await pool.query("SELECT number FROM worldcall_users WHERE number=$1",[target]);
      if(!exists.rowCount)return reply({ok:false,error:"That WorldCall account was not found."});
      const actor=String(sessions.get(socket.id)||"").trim(),endsAt=duration===0?null:new Date(Date.now()+duration*86400000);
      await pool.query("INSERT INTO worldcall_subscriptions(user_number,plan,status,starts_at,ends_at,source,granted_by,updated_at) VALUES($1,$2,'active',NOW(),$3,'developer_grant',$4,NOW()) ON CONFLICT(user_number) DO UPDATE SET plan=EXCLUDED.plan,status='active',starts_at=NOW(),ends_at=EXCLUDED.ends_at,source='developer_grant',granted_by=EXCLUDED.granted_by,updated_at=NOW()",[target,cleanPlan,endsAt,actor]);
      await pool.query("INSERT INTO worldcall_subscription_audit(user_number,actor_number,action,plan,ends_at) VALUES($1,$2,'granted',$3,$4)",[target,actor,cleanPlan,endsAt]);
      reply({ok:true,number:target,plan:cleanPlan,days:duration,endsAt});
    }catch(error){console.error("WorldCall developer subscription grant error:",error.message);reply({ok:false,error:"The free subscription could not be granted."});}
  });
  socket.on("owner:subscription:revoke",async ({number}={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const target=String(number||"").trim(),actor=String(sessions.get(socket.id)||"").trim();
      if(!/^[0-9]{8}$/.test(target))return reply({ok:false,error:"Enter a valid WorldCall ID."});
      const current=await pool.query("SELECT plan FROM worldcall_subscriptions WHERE user_number=$1 AND status='active'",[target]);
      if(!current.rowCount)return reply({ok:false,error:"This account has no active subscription to revoke."});
      await pool.query("UPDATE worldcall_subscriptions SET status='revoked',updated_at=NOW() WHERE user_number=$1",[target]);
      await pool.query("INSERT INTO worldcall_subscription_audit(user_number,actor_number,action,plan) VALUES($1,$2,'revoked',$3)",[target,actor,current.rows[0].plan]);
      reply({ok:true,number:target});
    }catch(error){console.error("WorldCall developer subscription revoke error:",error.message);reply({ok:false,error:"The subscription could not be revoked."});}
  });
  socket.on("subscription:status",async (_payload={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id);if(!from)return reply({ok:false,error:"Sign in first."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const result=await pool.query("SELECT plan,status,ends_at,source FROM worldcall_subscriptions WHERE user_number=$1",[from]),row=result.rows[0];
      const active=Boolean(row&&row.status==="active"&&(!row.ends_at||new Date(row.ends_at).getTime()>Date.now()));
      if(row&&row.status==="active"&&!active)await pool.query("UPDATE worldcall_subscriptions SET status='expired',updated_at=NOW() WHERE user_number=$1",[from]);
      reply({ok:true,plan:active?row.plan:"free",status:active?"active":(row?.status||"free"),endsAt:active?row.ends_at:null,source:active?row.source:null});
    }catch(error){console.error("WorldCall subscription status error:",error.message);reply({ok:false,error:"Subscription details could not be loaded."});}
  });
  socket.on("owner:overview",async (_payload={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const [accounts,verified,created]=await Promise.all([
        pool.query("SELECT COUNT(*)::int AS count FROM worldcall_users"),
        pool.query("SELECT COUNT(*)::int AS count FROM worldcall_users WHERE email_verified_at IS NOT NULL"),
        pool.query("SELECT COUNT(*)::int AS count FROM worldcall_users WHERE created_at >= NOW()-INTERVAL '7 days'")
      ]);
      const activeRooms=[...groupCallRooms.values()].filter(room=>room.size>0);
      const activeParticipants=activeRooms.reduce((total,room)=>total+room.size,0);
      const rssMb=Math.round(process.memoryUsage().rss/1024/1024);
      reply({ok:true,stats:{
        accounts:Number(accounts.rows[0]?.count)||0,
        verified:Number(verified.rows[0]?.count)||0,
        newThisWeek:Number(created.rows[0]?.count)||0,
        online:online.size,
        activeGroupCalls:activeRooms.length,
        callParticipants:activeParticipants,
        uptimeSeconds:Math.floor(process.uptime()),
        memoryRssMb:rssMb
      },environment:{
        database:databaseReady?"connected":"unavailable",
        ai:Boolean(env.WORLDCALL_AI_BASE_URL&&env.WORLDCALL_AI_MODEL),
        email:Boolean(env.BREVO_API_KEY&&env.EMAIL_FROM),
        voice:pstnReady,
        turnRelay:Boolean(env.WORLDCALL_TURN_URLS&&env.WORLDCALL_TURN_USERNAME&&env.WORLDCALL_TURN_CREDENTIAL)
      }});
    }catch(error){console.error("WorldCall owner overview error:",error.message);reply({ok:false,error:"Owner overview could not be loaded."});}
  });
  socket.on("owner:users",async ({query=""}={},reply=()=>{})=>{
    try{
      if(!isWorldCallDeveloperSocket(socket))return reply({ok:false,error:"Developer access required."});
      const dbError=await databaseSetupError();if(dbError)return reply({ok:false,error:dbError});
      const term=String(query||"").trim().slice(0,80);
      const result=await pool.query(
        "SELECT u.number,u.name,u.email,u.username,u.email_verified_at,u.created_at,s.plan AS subscription_plan,s.status AS subscription_status,s.ends_at AS subscription_ends_at FROM worldcall_users u LEFT JOIN worldcall_subscriptions s ON s.user_number=u.number "+
        "WHERE ($1='' OR u.number ILIKE '%'||$1||'%' OR u.name ILIKE '%'||$1||'%' OR u.email ILIKE '%'||$1||'%' OR u.username ILIKE '%'||$1||'%') "+
        "ORDER BY u.created_at DESC LIMIT 100",[term]);
      reply({ok:true,users:result.rows.map(row=>({number:String(row.number).trim(),name:row.name,email:row.email,username:row.username,verified:Boolean(row.email_verified_at),createdAt:row.created_at,plan:row.subscription_status==="active"&&(!row.subscription_ends_at||new Date(row.subscription_ends_at).getTime()>Date.now())?row.subscription_plan:"free",planEndsAt:row.subscription_ends_at}))});
    }catch(error){console.error("WorldCall owner users error:",error.message);reply({ok:false,error:"Customer accounts could not be loaded."});}
  });

  // Shared WorldCall AI gateway. It talks to any self-hosted OpenAI-compatible
  // inference server (for example, an Ollama server exposing /v1/chat/completions).
  async function requestWorldCallAI(messages,{maxTokens=1800,temperature=0.7}={}) {
    const base=String(env.WORLDCALL_AI_BASE_URL||"").trim().replace(/\/+$/,"");
    const model=String(env.WORLDCALL_AI_MODEL||"").trim();
    if(!base||!model) throw new Error("WorldCall AI engine is not connected. Configure WORLDCALL_AI_BASE_URL and WORLDCALL_AI_MODEL.");
    const endpoint=/\/v1\/chat\/completions$/i.test(base)?base:base+"/v1/chat/completions";
    const headers={"Content-Type":"application/json"};
    if(env.WORLDCALL_AI_API_KEY)headers.Authorization="Bearer "+env.WORLDCALL_AI_API_KEY;
    const response=await fetch(endpoint,{
      method:"POST",headers,
      body:JSON.stringify({model,messages,max_tokens:maxTokens,temperature,stream:false}),
      signal:AbortSignal.timeout(120000)
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok){
      console.error("WorldCall AI engine error:",response.status,data?.error?.message||data?.error||"unknown");
      if(response.status===401||response.status===403)throw new Error("WorldCall AI engine authentication failed. Check its server-side access key.");
      if(response.status===429)throw new Error("WorldCall AI engine is busy or has reached its usage limit. Try again later.");
      throw new Error("WorldCall AI engine is temporarily unavailable. Check the model server.");
    }
    const answer=String(data?.choices?.[0]?.message?.content||"").trim();
    if(!answer)throw new Error("The WorldCall AI engine returned an empty response.");
    return answer;
  }

  socket.on("standalone-ai-ask",async ({question,history=[]}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),prompt=String(question||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!prompt||prompt.length>8000)return reply({ok:false,error:"Write a message up to 8,000 characters."});
      const safeHistory=Array.isArray(history)?history.slice(-12).filter(item=>item&&["user","assistant"].includes(item.role)&&typeof item.text==="string"&&item.text.length<=8000):[];
      const messages=[
        {role:"system",content:"You are WorldCall AI, a local generative assistant. Create original answers using your trained model knowledge and relevant retrieved notes; do not restrict yourself to the FAQ. Be clear, useful and honest about uncertainty. Never invent citations, live search results, current scores, or actions. You have no live internet access. Keep responses age-appropriate and safe for a teen. You receive only text the user submits, never microphone audio or call recordings."},
        ...safeHistory.map(item=>({role:item.role==="assistant"?"assistant":"user",content:item.text})),
        {role:"user",content:prompt}
      ];
      const answer=await requestWorldCallAI(messages,{maxTokens:2400});
      reply({ok:true,answer});
    }catch(error){
      console.error("WorldCall standalone AI error:",error.message);
      reply({ok:false,error:error.message.startsWith("WorldCall AI")||error.message.startsWith("The WorldCall")?error.message:"WorldCall AI could not respond right now. Please try again."});
    }
  });

  socket.on("call-ai-ask",async ({to,question,shareWithFriend=true}={},reply=()=>{})=>{
    try{
      const from=sessions.get(socket.id),targetNumber=String(to||"").trim(),prompt=String(question||"").trim();
      if(!from)return reply({ok:false,error:"Sign in first."});
      if(!/^\d{8}$/.test(targetNumber)||targetNumber===from)return reply({ok:false,error:"This AI feature needs an active call with a friend."});
      if(!prompt||prompt.length>500)return reply({ok:false,error:"Ask a question between 1 and 500 characters."});
      if(!online.get(targetNumber))return reply({ok:false,error:"Your friend is no longer online."});
      const answer=await requestWorldCallAI([
        {role:"system",content:"You are WorldCall AI, a local generative assistant invited into a live call. Answer in your own words using your trained model knowledge and relevant retrieved notes. Be concise, admit uncertainty, and never invent facts or pretend to access the call. You have no live internet access. You only receive the text the user types into the AI panel; you cannot hear, watch, record, or infer the call. Keep responses age-appropriate and safe for a teen."},
        {role:"user",content:prompt}
      ],{maxTokens:1200});
      const payload={question:prompt,answer,sender:from,senderName:publicUser(from)?.name||"Your friend"};
      socket.emit("call-ai-answer",payload);
      if(shareWithFriend===true){const targetSocket=online.get(targetNumber);if(targetSocket)io.to(targetSocket).emit("call-ai-answer",payload);}
      reply({ok:true});
    }catch(error){
      console.error("WorldCall call AI request failed:",error.message);
      reply({ok:false,error:error.message.startsWith("WorldCall AI")||error.message.startsWith("The WorldCall")?error.message:"WorldCall AI could not respond right now. Please try again."});
    }
  });

  socket.on("disconnect",()=>{
    leaveAllPrivateCallsForSocket(socket);
    leaveGroupCallsForSocket();
    const n=sessions.get(socket.id);
    if(n && online.get(n)===socket.id){
      online.delete(n);presenceStates.delete(n);
      io.to(presenceRoom).emit("presence-update",{number:n,status:"Offline"});
    }
    sessions.delete(socket.id);
  });
});
const port=process.env.PORT||3000;
server.listen(port,()=>console.log("WorldCall listening on "+port));