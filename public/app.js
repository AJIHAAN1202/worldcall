const socket=io();
const $=id=>document.getElementById(id);
let mode="register", me=null, peer=null, pc=null, localStream=null, incoming=null, muted=false, twilioDevice=null, twilioCall=null;
const rtcConfig={iceServers:[{urls:"stun:stun.l.google.com:19302"}]};
socket.on("connect",()=>$("net").textContent="Connected");
socket.on("disconnect",()=>$("net").textContent="Reconnecting…");
function showMessage(t){$("authMsg").textContent=t||""}
document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{
  mode=b.dataset.mode;
  document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));
  $("nameLabel").classList.toggle("hidden",mode==="login"); $("name").classList.toggle("hidden",mode==="login");
  $("numberLabel").classList.toggle("hidden",mode!=="login"); $("number").classList.toggle("hidden",mode!=="login");
  $("authSubmit").textContent=mode==="login"?"Log in":"Create my number"; showMessage("");
});
$("authForm").onsubmit=e=>{
 e.preventDefault(); showMessage("Please wait…");
 const event=mode==="register"?"register":"login";
 socket.emit(event,mode==="register"?{name:$("name").value,password:$("password").value}:{number:$("number").value,password:$("password").value},r=>{
  if(!r.ok)return showMessage(r.error);
  me=r.user; $("auth").classList.add("hidden"); $("app").classList.remove("hidden");
  $("welcome").textContent="Hello, "+me.name; $("myNumber").textContent=me.number; checkPstn();
 });
};
async function checkPstn(){
 const r=await fetch("/api/config").then(x=>x.json()).catch(()=>({pstnReady:false}));
 $("pstn").disabled=!r.pstnReady;
 $("pstnInfo").textContent=r.pstnReady?"Provider configured. International calling may incur charges.":"Not enabled: requires adult-managed telecom provider setup, paid service, and a verified number.";
}
$("copy").onclick=()=>navigator.clipboard?.writeText(me.number);
$("call").onclick=()=>startCall($("dial").value.trim());
async function getMic(){return await navigator.mediaDevices.getUserMedia({audio:true,video:false});}
function setState(t){$("callState").textContent=t;}
function controls(active){$("hangup").disabled=!active;$("mute").disabled=!active;}
async function startCall(to){
 if(!/^\d{8}$/.test(to))return setState("Enter a valid 8-digit WorldCall number.");
 peer=to; setState("Calling "+to+"…");
 socket.emit("call-user",{to},async r=>{
  if(!r.ok){setState(r.error);peer=null;return;}
  try{
   localStream=await getMic(); pc=new RTCPeerConnection(rtcConfig);
   localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));
   pc.ontrack=e=>$("remoteAudio").srcObject=e.streams[0];
   pc.onicecandidate=e=>{if(e.candidate)socket.emit("signal",{to:peer,data:{candidate:e.candidate}})};
   const offer=await pc.createOffer(); await pc.setLocalDescription(offer);
   socket.emit("signal",{to:peer,data:{description:pc.localDescription}});
   setState("Ringing… waiting for answer."); controls(true);
  }catch(e){setState("Microphone/call setup failed: "+e.message);cleanup();}
 });
}
socket.on("incoming-call",async({from})=>{
 if(peer||incoming){socket.emit("hangup",{to:from.number});return;}
 incoming=from; setState("Incoming call from "+from.name+" ("+from.number+").");
 const accept=confirm("WorldCall incoming call from "+from.name+" ("+from.number+"). Accept?");
 if(!accept){socket.emit("hangup",{to:from.number});incoming=null;setState("Call declined.");return;}
 peer=from.number;
 try{
  localStream=await getMic(); pc=new RTCPeerConnection(rtcConfig);
  localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));
  pc.ontrack=e=>$("remoteAudio").srcObject=e.streams[0];
  pc.onicecandidate=e=>{if(e.candidate)socket.emit("signal",{to:peer,data:{candidate:e.candidate}})};
  controls(true);setState("Connecting…");
 }catch(e){setState("Microphone permission is needed: "+e.message);cleanup();}
 incoming=null;
});
socket.on("signal",async({from,data})=>{
 if(!peer)peer=from;
 if(peer!==from)return;
 try{
  if(data.description){
   if(data.description.type==="offer"&&!pc){
    localStream=await getMic();pc=new RTCPeerConnection(rtcConfig);
    localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));
    pc.ontrack=e=>$("remoteAudio").srcObject=e.streams[0];
    pc.onicecandidate=e=>{if(e.candidate)socket.emit("signal",{to:peer,data:{candidate:e.candidate}})};
   }
   await pc.setRemoteDescription(data.description);
   if(data.description.type==="offer"){
    const answer=await pc.createAnswer();await pc.setLocalDescription(answer);
    socket.emit("signal",{to:peer,data:{description:pc.localDescription}});
   }else setState("Connected. You are on a WorldCall call.");
  }else if(data.candidate&&pc)await pc.addIceCandidate(data.candidate);
 }catch(e){setState("Connection error: "+e.message);}
});
socket.on("peer-hangup",()=>{setState("The other person ended the call.");cleanup();});
socket.on("session-ended",()=>{alert("Your account was signed in on another device.");location.reload();});
function cleanup(){
 if(pc){pc.close();pc=null;} if(localStream){localStream.getTracks().forEach(t=>t.stop());localStream=null;}
 $("remoteAudio").srcObject=null;peer=null;incoming=null;controls(false);
}
$("hangup").onclick=()=>{if(peer)socket.emit("hangup",{to:peer});if(twilioCall)twilioCall.disconnect();cleanup();setState("Call ended.");};
$("mute").onclick=()=>{muted=!muted;if(localStream)localStream.getAudioTracks().forEach(t=>t.enabled=!muted);$("mute").textContent=muted?"Unmute":"Mute";};
$("pstn").onclick=async()=>{
 const to=$("phone").value.trim();
 if(!/^\+[1-9]\d{7,14}$/.test(to))return setState("Enter a phone number in international format, e.g. +14155550123.");
 if(!window.Twilio?.Device)return setState("Phone-call SDK did not load. Check your internet connection.");
 try{
  const tokenRes=await fetch("/api/voice-token",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({identity:"wc_"+me.number})});
  const token=await tokenRes.json();if(!tokenRes.ok)throw new Error(token.error||"Could not get calling token.");
  twilioDevice=new Twilio.Device(token.token);await twilioDevice.register();
  twilioCall=await twilioDevice.connect({params:{To:to}});
  twilioCall.on("accept",()=>{setState("Connected to "+to);controls(true);});
  twilioCall.on("disconnect",()=>{setState("Phone call ended.");twilioCall=null;controls(false);});
  twilioCall.on("error",e=>setState("Phone call error: "+e.message));
  setState("Starting phone call…");controls(true);
 }catch(e){setState(e.message);}
};
$("logout").onclick=()=>location.reload();