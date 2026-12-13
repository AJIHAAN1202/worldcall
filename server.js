const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");
const twilio = require("twilio");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.json());
app.use(express.static("public"));

const users = new Map();       // Demo-only memory store; use a database for production.
const online = new Map();
const sessions = new Map();

const env = process.env;
const pstnReady = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_API_KEY_SID &&
  env.TWILIO_API_KEY_SECRET && env.TWILIO_TWIML_APP_SID);

function makeNumber() {
  let n;
  do { n = String(10000000 + crypto.randomInt(0, 90000000)); } while (users.has(n));
  return n;
}
function publicUser(number) {
  const u = users.get(number);
  return u ? { number, name: u.name } : null;
}
function passwordHash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

app.get("/api/config", (_req, res) => res.json({ pstnReady }));
app.post("/api/voice-token", (req, res) => {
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
  if (!/^\\+[1-9]\\d{7,14}$/.test(to)) return res.status(400).send("Use international format, e.g. +14155550123");
  const response = new twilio.twiml.VoiceResponse();
  const dial = response.dial({ callerId: env.TWILIO_PHONE_NUMBER });
  dial.number(to);
  res.type("text/xml").send(response.toString());
});

io.on("connection", socket => {
  socket.on("register", ({name,password}, reply=()=>{}) => {
    name = String(name||"").trim().slice(0,30);
    password = String(password||"");
    if (name.length < 2 || password.length < 8) return reply({ok:false,error:"Enter a name and a password of at least 8 characters."});
    const number = makeNumber(), salt = crypto.randomBytes(16).toString("hex");
    users.set(number,{name,salt,hash:passwordHash(password,salt)});
    online.set(number,socket.id); sessions.set(socket.id,number);
    reply({ok:true,user:publicUser(number)});
  });
  socket.on("login", ({number,password}, reply=()=>{}) => {
    number=String(number||"").trim(); const u=users.get(number);
    if(!u || passwordHash(String(password||""),u.salt)!==u.hash) return reply({ok:false,error:"Number or password is incorrect. Demo accounts reset when the server restarts."});
    const old=online.get(number); if(old && old!==socket.id) io.to(old).emit("session-ended");
    online.set(number,socket.id); sessions.set(socket.id,number);
    reply({ok:true,user:publicUser(number)});
  });
  socket.on("lookup-user",({number},reply=()=>{})=>{
    const from=sessions.get(socket.id);
    const id=String(number||"").trim();
    if(!from)return reply({ok:false,error:"Sign in first."});
    if(!/^\d{8}$/.test(id))return reply({ok:false,error:"Enter a valid 8-digit WorldCall ID."});
    if(id===from)return reply({ok:false,error:"You cannot add yourself."});
    const user=publicUser(id);
    if(!user)return reply({ok:false,error:"No WorldCall account exists with that ID."});
    reply({ok:true,user});
  });
  socket.on("call-user",({to},reply=()=>{})=>{
    const from=sessions.get(socket.id); to=String(to||"").trim();
    if(!from) return reply({ok:false,error:"Sign in first."});
    if(!users.has(to)) return reply({ok:false,error:"WorldCall number not found."});
    if(to===from) return reply({ok:false,error:"You cannot call yourself."});
    const target=online.get(to); if(!target) return reply({ok:false,error:"That user is offline."});
    io.to(target).emit("incoming-call",{from:publicUser(from)});
    reply({ok:true,to:publicUser(to)});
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
  socket.on("room-chat",({to,text})=>{
    const from=sessions.get(socket.id), target=online.get(String(to||""));
    const clean=String(text||"").trim().slice(0,1000);
    if(!from||!target||!clean)return;
    io.to(target).emit("room-chat",{from,name:publicUser(from)?.name||"Guest",text:clean,at:Date.now()});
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
  socket.on("disconnect",()=>{
    const n=sessions.get(socket.id); if(n && online.get(n)===socket.id) online.delete(n);
    sessions.delete(socket.id);
  });
});
const port=process.env.PORT||3000;
server.listen(port,()=>console.log("WorldCall listening on "+port));